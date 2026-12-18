// SPDX-License-Identifier: GPL-3.0-or-later
#define _GNU_SOURCE
#include "web/api_handlers_recording_preview.h"
#include "web/api_handlers_settings.h"
#include "web/httpd_utils.h"
#include "web/recording_policy.h"
#include "core/authorization.h"
#include "database/db_core.h"
#include "database/db_streams.h"
#include "database/recording_expiry.h"
#include "storage/nas_storage.h"
#include "storage/recording_capacity.h"
#include <ftw.h>
#include <sqlite3.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <time.h>
#define LOG_COMPONENT "RecordingPreviewAPI"
#include "core/logger.h"

#define RATE_WINDOW (7 * 86400)
#define LOCAL_FILE "file_path LIKE '/%' AND file_path NOT GLOB '" NAS_BACKUP_DIR "/*'" \
    " AND file_path NOT GLOB '" NAS_RECORDINGS_DIR "/*'"

typedef struct {
    int from, to;              // effective retention days
    uint64_t limit, used, recent, clips, bytes, held;
    time_t first;              // oldest clip inside the rate window
} impact_t;

typedef struct {
    int days;                  // proposed server default
    uint64_t limit;            // proposed server quota
    int reserve_pct;
    int segment_seconds;
    const char *camera;        // NULL: the server settings are changing
    const cJSON *camera_draft;  // optional recording enablement overrides
    stream_config_t *streams;
    impact_t *impact;
    int count;
    uint64_t total, on_volume, held, held_on_volume; // quota and physical drive usage
} preview_t;

static __thread uint64_t tree_bytes;

static int add_file(const char *path, const struct stat *st, int type, struct FTW *ftw) {
    (void)path;
    (void)ftw;
    if (type == FTW_F) tree_bytes += (uint64_t)st->st_blocks * 512;
    return 0;
}

static uint64_t tree_size(const char *path) {
    tree_bytes = 0;
    nftw(path, add_file, 16, FTW_PHYS | FTW_MOUNT);
    return tree_bytes;
}

static uint64_t file_size(const char *path, const char *suffix, dev_t device) {
    char file[MAX_PATH_LENGTH + 8];
    struct stat st;
    snprintf(file, sizeof(file), "%s%s", path, suffix);
    return stat(file, &st) || st.st_dev != device ? 0 : (uint64_t)st.st_blocks * 512;
}

static bool same_volume(const char *a, const char *b) {
    struct stat first, second;
    return !stat(a, &first) && !stat(b, &second) && first.st_dev == second.st_dev;
}

static impact_t *find(preview_t *preview, const char *key, bool by_name) {
    for (int i = 0; key && i < preview->count; i++)
        if (!strcmp(by_name ? preview->streams[i].name : preview->streams[i].camera_uuid, key))
            return &preview->impact[i];
    return NULL;
}

static bool records(const stream_config_t *stream);

// Files are counted once. Quota usage follows catalog sizes; the drive usage
// uses allocated blocks on the actual filesystem, including old paths there.
static int load_usage(sqlite3 *db, preview_t *preview, const char *root, time_t now) {
    struct stat volume;
    bool mounted = !stat(root, &volume);
    sqlite3_stmt *stmt = NULL;
    int rc = sqlite3_prepare_v2(db,
        "SELECT camera_uuid,file_path,max(size_bytes),min(start_time),min(is_complete),"
        " max(protected<>0 OR is_complete<>1 OR estimated_end<>0 OR playback_issue<>''"
        " OR deletion_pending<>0 OR retention_override_days=0"
        " OR typeof(start_time)<>'integer' OR typeof(end_time)<>'integer'"
        " OR start_time<=0 OR end_time<=start_time"
        " OR EXISTS(SELECT 1 FROM storage_migration_jobs j WHERE j.recording_id=r.id"
        " AND j.state NOT IN ('completed','failed','cancelled'))"
        " OR EXISTS(SELECT 1 FROM storage_recording_policies p WHERE p.recording_id=r.id"
        " AND (p.required_copy_count>1 OR (p.migration_target_uuid IS NOT NULL"
        " AND (p.archive_after_seconds>=0 OR p.archive_protected=1 OR p.archive_on_pressure=1"
        " OR p.migration_after_days>0))))"
        " OR removed_camera_days IS NOT NULL) FROM recordings r"
        " WHERE " LOCAL_FILE " GROUP BY file_path", -1, &stmt, NULL);
    if (rc != SQLITE_OK) return rc;
    while ((rc = sqlite3_step(stmt)) == SQLITE_ROW) {
        const char *path = (const char *)sqlite3_column_text(stmt, 1);
        uint64_t bytes = sqlite3_column_int64(stmt, 2);
        time_t start = sqlite3_column_int64(stmt, 3);
        bool complete = sqlite3_column_int(stmt, 4);
        struct stat st;
        bool exists = path && !stat(path, &st);
        if (!complete && exists) bytes = st.st_size;
        uint64_t physical = mounted && exists && st.st_dev == volume.st_dev
            ? (uint64_t)st.st_blocks * 512 : 0;
        preview->total += bytes;
        preview->on_volume += physical;
        impact_t *impact = find(preview, (const char *)sqlite3_column_text(stmt, 0), false);
        bool held = sqlite3_column_int(stmt, 5) || !impact;
        if (impact) {
            const stream_config_t *stream = &preview->streams[impact - preview->impact];
            // Existing inactive and indefinite archives cannot support a
            // steady-state estimate for active finite-retention writers.
            held |= !records(stream) || impact->to == RETENTION_FOREVER;
            impact->used += bytes;
            if (start >= now - RATE_WINDOW && start <= now) {
                impact->recent += bytes;
                if (!impact->first || start < impact->first) impact->first = start;
            }
            if (held) impact->held += bytes;
        }
        if (held) {
            preview->held += bytes;
            preview->held_on_volume += physical;
        }
    }
    sqlite3_finalize(stmt);
    return rc == SQLITE_DONE ? SQLITE_OK : rc;
}

// The same test that authorizes automatic deletion, with the proposed days.
static int load_expiry(sqlite3 *db, preview_t *preview, int camera_days) {
    sqlite3_stmt *stmt = NULL;
    int rc = sqlite3_prepare_v2(db,
        "SELECT s.name,count(*),sum(r.size_bytes) FROM recordings r"
        " JOIN streams s ON s.name=r.stream_name WHERE r.removed_camera_days IS NULL AND "
        LOCAL_CLIP_EXPIRED("CASE WHEN s.name=?2 THEN ?3 WHEN s.retention_days=-1 THEN ?1"
                           " ELSE camera_retention_days(s.retention_days) END")
        "AND NOT EXISTS(SELECT 1 FROM storage_recording_policies p WHERE p.recording_id=r.id AND "
        LOCAL_POLICY_HOLD ") GROUP BY s.name", -1, &stmt, NULL);
    if (rc != SQLITE_OK) return rc;
    sqlite3_bind_int(stmt, 1, preview->days);
    if (preview->camera) sqlite3_bind_text(stmt, 2, preview->camera, -1, SQLITE_STATIC);
    sqlite3_bind_int(stmt, 3, camera_days);
    while ((rc = sqlite3_step(stmt)) == SQLITE_ROW) {
        impact_t *impact = find(preview, (const char *)sqlite3_column_text(stmt, 0), true);
        if (!impact) continue;
        impact->clips = sqlite3_column_int64(stmt, 1);
        impact->bytes = sqlite3_column_int64(stmt, 2);
    }
    sqlite3_finalize(stmt);
    return rc == SQLITE_DONE ? SQLITE_OK : rc;
}

// Average per calendar day, so hours outside the schedule lower it. Less than
// an hour of history is too little to project from.
static double daily_bytes(const impact_t *impact, time_t now) {
    double seconds = impact->first ? difftime(now, impact->first) : 0;
    return seconds >= 3600 ? (double)impact->recent * 86400 / seconds : 0;
}

static void add_days(cJSON *object, double days) {
    if (days < 0) cJSON_AddNullToObject(object, "capacity_days");
    else cJSON_AddNumberToObject(object, "capacity_days", days);
}

static bool records(const stream_config_t *stream) {
    return stream->enabled && (stream->record || stream->detection_based_recording);
}

static cJSON *build(preview_t *preview, const char *root) {
    time_t now = time(NULL);
    struct statvfs fs;
    bool mounted = !statvfs(root, &fs);
    double total = mounted ? (double)fs.f_blocks * fs.f_frsize : 0;
    double free_bytes = mounted ? (double)fs.f_bavail * fs.f_frsize : 0;
    double reserve = total * preview->reserve_pct / 100;

    double rate = 0;
    for (int i = 0; i < preview->count; i++)
        if (records(&preview->streams[i]))
            rate += daily_bytes(&preview->impact[i], now);
    double room = free_bytes > reserve ? free_bytes - reserve : 0;
    double capacity = (double)(preview->on_volume - preview->held_on_volume) + room;
    if (preview->limit) {
        double quota_capacity = preview->limit > preview->held ? (double)(preview->limit - preview->held) : 0;
        if (quota_capacity < capacity) capacity = quota_capacity;
    }
    double server_days = rate > 0 && mounted ? capacity / rate : -1;

    cJSON *json = cJSON_CreateObject();
    cJSON *cameras = cJSON_AddArrayToObject(json, "cameras");
    bool shortened = !preview->camera &&
        retention_shortened(effective_retention_days(RETENTION_INHERIT, g_config.retention_days),
                            preview->days);
    uint64_t clips = 0, bytes = 0;
    for (int i = 0; i < preview->count; i++) {
        const stream_config_t *stream = &preview->streams[i];
        impact_t *impact = &preview->impact[i];
        if (preview->camera && strcmp(preview->camera, stream->name)) continue;
        bool recording = records(stream);
        bool affected = retention_shortened(impact->from, impact->to);
        double daily = daily_bytes(impact, now);
        double days = server_days;
        if (impact->limit && daily > 0) {
            double quota_days = impact->limit > impact->held
                ? (double)(impact->limit - impact->held) / daily : 0;
            if (days < 0 || quota_days < days) days = quota_days;
        }
        int seconds = stream->record ? preview->segment_seconds : 0;
        if (stream->detection_based_recording) {
            int detection_seconds = g_config.mp4_segment_duration > 0 ? g_config.mp4_segment_duration : 900;
            if (detection_seconds > seconds) seconds = detection_seconds;
        }
        const char *pause = recording ? recording_quota_pause_estimate(stream->camera_uuid,
            impact->limit, preview->limit, impact->used, preview->total, seconds) : NULL;
        const char *warning = !recording ? NULL : impact->to == RETENTION_FOREVER ? "indefinite" :
            days >= 0 && days < impact->to ? "capacity" : NULL;
        shortened |= affected;
        cJSON *item = cJSON_CreateObject();
        cJSON_AddItemToArray(cameras, item);
        cJSON_AddStringToObject(item, "name", stream->name);
        cJSON_AddBoolToObject(item, "records", recording);
        cJSON_AddNumberToObject(item, "previous_retention_days", impact->from);
        cJSON_AddNumberToObject(item, "retention_days", impact->to);
        cJSON_AddBoolToObject(item, "retention_reduced", affected);
        cJSON_AddNumberToObject(item, "eligible_recordings", affected ? (double)impact->clips : 0);
        cJSON_AddNumberToObject(item, "eligible_bytes", affected ? (double)impact->bytes : 0);
        cJSON_AddNumberToObject(item, "used_bytes", (double)impact->used);
        cJSON_AddNumberToObject(item, "daily_bytes", daily);
        add_days(item, days);
        if (pause) cJSON_AddStringToObject(item, "pauses", pause);
        else cJSON_AddNullToObject(item, "pauses");
        if (warning) cJSON_AddStringToObject(item, "warning", warning);
        else cJSON_AddNullToObject(item, "warning");
        if (affected) {
            clips += impact->clips;
            bytes += impact->bytes;
        }
    }
    cJSON_AddBoolToObject(json, "retention_reduced", shortened);
    cJSON_AddNumberToObject(json, "eligible_recordings", (double)clips);
    cJSON_AddNumberToObject(json, "eligible_bytes", (double)bytes);
    if (preview->camera) return json;

    // Server totals stay with people who manage the server.
    add_days(json, server_days);
    char cache[MAX_PATH_LENGTH + 8];
    snprintf(cache, sizeof(cache), "%s/hls", g_config.storage_path_hls[0]
             ? g_config.storage_path_hls : g_config.storage_path);
    struct stat drive;
    bool drive_available = !stat(root, &drive);
    uint64_t cached = same_volume(root, cache) ? tree_size(cache) : 0;
    uint64_t database = drive_available ? file_size(g_config.db_path, "", drive.st_dev) +
        file_size(g_config.db_path, "-wal", drive.st_dev) +
        file_size(g_config.db_path, "-shm", drive.st_dev) : 0;
    double other = mounted ? ((double)fs.f_blocks - (double)fs.f_bfree) * fs.f_frsize : 0;
    other -= (double)preview->on_volume;
    other -= (double)cached + (double)database;
    cJSON *usage = cJSON_AddObjectToObject(json, "usage");
    cJSON_AddBoolToObject(usage, "available", mounted);
    cJSON_AddNumberToObject(usage, "recordings_bytes", (double)preview->on_volume);
    cJSON_AddNumberToObject(usage, "server_recordings_bytes", (double)preview->total);
    cJSON_AddNumberToObject(usage, "cache_bytes", (double)cached);
    cJSON_AddNumberToObject(usage, "database_bytes", (double)database);
    cJSON_AddNumberToObject(usage, "other_bytes", other > 0 ? other : 0);
    cJSON_AddNumberToObject(usage, "free_bytes", free_bytes);
    cJSON_AddNumberToObject(usage, "total_bytes", total);
    cJSON_AddNumberToObject(usage, "reserve_bytes", reserve);
    return json;
}

static void respond(http_response_t *res, preview_t *preview, int camera_days,
                    uint64_t camera_limit, const char *path) {
    const char *root = g_config.record_mp4_directly && g_config.mp4_storage_path[0]
        ? g_config.mp4_storage_path : g_config.storage_path;
    const char *problem = path ? recording_path_problem(path,
        preview->reserve_pct, preview->segment_seconds) : NULL;
    if (path && !problem) root = path;

    sqlite3 *db = NULL;
    cJSON *json = NULL;
    int rc = SQLITE_ERROR;
    // Runtime capacity can grow concurrently, and may lag the catalog during
    // camera creation. Use the supported ceiling plus one to detect overflow.
    preview->streams = calloc(MAX_STREAMS + 1, sizeof(*preview->streams));
    preview->impact = calloc(MAX_STREAMS, sizeof(*preview->impact));
    preview->count = -1;
    if (preview->streams && preview->impact && !db_open_readonly_connection(&db) &&
        sqlite3_exec(db, "BEGIN", NULL, NULL, NULL) == SQLITE_OK)
        preview->count = get_all_stream_configs_on_connection(db, preview->streams, MAX_STREAMS + 1);
    if (preview->count > MAX_STREAMS) preview->count = -1;
    bool found = !preview->camera;
    for (int i = 0; i < preview->count; i++) {
        stream_config_t *stream = &preview->streams[i];
        impact_t *impact = &preview->impact[i];
        bool edited = preview->camera && !strcmp(preview->camera, stream->name);
        if (edited) {
            found = true;
            const cJSON *enabled = cJSON_GetObjectItem(preview->camera_draft, "enabled");
            const cJSON *record = cJSON_GetObjectItem(preview->camera_draft, "record");
            const cJSON *detection = cJSON_GetObjectItem(preview->camera_draft, "detection_based_recording");
            if (enabled) stream->enabled = cJSON_IsTrue(enabled);
            if (record) stream->record = cJSON_IsTrue(record);
            if (detection) stream->detection_based_recording = cJSON_IsTrue(detection);
        }
        impact->from = effective_retention_days(stream->retention_days, g_config.retention_days);
        impact->to = edited ? camera_days
            : effective_retention_days(stream->retention_days, preview->days);
        impact->limit = edited ? camera_limit : stream->max_storage_bytes;
    }
    if (preview->count >= 0 && found) {
        rc = load_usage(db, preview, root, time(NULL));
        if (rc == SQLITE_OK) rc = load_expiry(db, preview, camera_days);
        if (rc != SQLITE_OK) log_error("Recording preview failed: %s", sqlite3_errmsg(db));
    }
    if (db) db_close_readonly_connection(db);
    if (rc == SQLITE_OK) {
        json = build(preview, root);
        if (problem) cJSON_AddStringToObject(json, "storage_path_problem", problem);
        else cJSON_AddNullToObject(json, "storage_path_problem");
    }
    char *body = json ? cJSON_PrintUnformatted(json) : NULL;
    if (body) http_response_set_json(res, 200, body);
    else http_response_set_json_error(res, 500, "Recording impact could not be calculated");
    free(body);
    cJSON_Delete(json);
    free(preview->streams);
    free(preview->impact);
}

void handle_post_recording_settings_preview(const http_request_t *req, http_response_t *res) {
    if (!httpd_authorize_global_action(req, res, AUTHZ_SYSTEM_ADMIN)) return;
    cJSON *body = httpd_parse_json_body(req);
    preview_t preview = {
        .days = g_config.retention_days,
        .limit = g_config.max_storage_size,
        .reserve_pct = g_config.storage_min_free_pct,
        .segment_seconds = g_config.recording_segment_seconds
    };
    const cJSON *path = cJSON_GetObjectItem(body, "storage_path");
    const cJSON *reserve = cJSON_GetObjectItem(body, "storage_min_free_pct");
    if (!body || !parse_recording_policy(body, &preview.days, &preview.limit, &preview.segment_seconds) ||
        (path && !cJSON_IsString(path)) ||
        (reserve && (!cJSON_IsNumber(reserve) || reserve->valuedouble != reserve->valueint ||
                     reserve->valueint < 0 || reserve->valueint > 90))) {
        http_response_set_json_error(res, 400, "Invalid recording settings");
    } else {
        if (reserve) preview.reserve_pct = reserve->valueint;
        preview.days = effective_retention_days(RETENTION_INHERIT, preview.days);
        respond(res, &preview, 0, 0, cJSON_GetStringValue(path));
    }
    cJSON_Delete(body);
}

void handle_post_stream_retention_preview(const http_request_t *req, http_response_t *res) {
    static const char ending[] = "/retention/preview";
    char name[MAX_STREAM_NAME + sizeof(ending) - 1] = {0};
    char *suffix = NULL;
    if (!http_request_extract_path_param(req, "/api/streams/", name, sizeof(name)))
        suffix = strstr(name, ending);
    if (!suffix || suffix == name || strcmp(suffix, ending) || suffix - name >= MAX_STREAM_NAME) {
        http_response_set_json_error(res, 400, "Invalid stream name in URL");
        return;
    }
    *suffix = '\0';
    if (!httpd_authorize_stream_action(req, res, AUTHZ_CAMERA_CONFIGURE, name)) return;
    stream_retention_config_t policy;
    if (get_stream_retention_config(name, &policy)) {
        http_response_set_json_error(res, 404, "Stream not found");
        return;
    }
    cJSON *body = httpd_parse_json_body(req);
    int days = policy.configured_days;
    const cJSON *enabled = cJSON_GetObjectItem(body, "enabled");
    const cJSON *record = cJSON_GetObjectItem(body, "record");
    const cJSON *detection = cJSON_GetObjectItem(body, "detection_based_recording");
    if (!body || !parse_recording_policy(body, &days, &policy.max_storage_bytes, NULL) ||
        (enabled && !cJSON_IsBool(enabled)) || (record && !cJSON_IsBool(record)) ||
        (detection && !cJSON_IsBool(detection))) {
        http_response_set_json_error(res, 400, "Invalid camera retention or byte quota");
    } else {
        preview_t preview = {
            .days = effective_retention_days(RETENTION_INHERIT, g_config.retention_days),
            .limit = g_config.max_storage_size,
            .reserve_pct = g_config.storage_min_free_pct,
            .segment_seconds = g_config.recording_segment_seconds,
            .camera = name,
            .camera_draft = body
        };
        respond(res, &preview, effective_retention_days(days, g_config.retention_days),
                policy.max_storage_bytes, NULL);
    }
    cJSON_Delete(body);
}
