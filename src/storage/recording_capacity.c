// SPDX-License-Identifier: GPL-3.0-or-later
#define _GNU_SOURCE
#include "storage/recording_capacity.h"
#include "core/recording_schedule.h"
#include "core/logger.h"
#include "database/db_camera_observations.h"
#include "database/db_core.h"
#include "database/db_storage_targets.h"
#include "database/db_streams.h"
#include "storage/nas_storage.h"
#include "telemetry/media_diagnostics.h"
#include "utils/uuid.h"
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <sqlite3.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <unistd.h>

#define TRAILER_BYTES (256ULL * 1024)
#define INITIAL_BYTES_PER_SECOND (128ULL * 1024)

typedef struct {
    char uuid[CAMERA_UUID_STRING_SIZE];
    char reason[32];
    time_t gap_start, gap_end, last_write, retry_at;
    uint64_t limit, used, rate;
    bool warning;
    unsigned active;
    uint64_t ticket;
    dev_t waiting_device;
} camera_t;

struct recording_claim {
    camera_t *camera;
    recording_claim_t *next;
    char stream[MAX_STREAM_NAME];
    char root[MAX_PATH_LENGTH];
    char path[MAX_PATH_LENGTH];
    struct stat identity;
    uint64_t size, reserved, floor;
    time_t opened, checked;
    bool failed, capturing;
};

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static recording_claim_t *claims;
static camera_t cameras[MAX_STREAMS];
static uint64_t server_used, ticket;
static time_t measured;
static bool started;

// Every use of the lock is timed when media diagnostics are on.
static int64_t held_since;
static media_diag_metric_t held_metric;

static void capacity_lock(media_diag_metric_t wait) {
    int64_t start = media_diag_now();
    pthread_mutex_lock(&lock);
    media_diag_elapsed(wait, start);
    held_since = media_diag_now();
    held_metric = wait + 1;
}

static void capacity_unlock(void) {
    int64_t since = held_since;
    media_diag_metric_t metric = held_metric;
    pthread_mutex_unlock(&lock);
    media_diag_elapsed(metric, since);
}

static bool same_directory(const struct stat *a, const struct stat *b) {
    return a->st_dev == b->st_dev && a->st_ino == b->st_ino;
}

// The health probe reports whichever device is present now. Keep the expected
// volume independently so a missing mount cannot become the new default.
// Device and inode numbers can change when a share is remounted or the server
// restarts, so a marker file kept on the volume identifies it.
#define VOLUME_MARKER ".lightnvr-volume"

static pthread_mutex_t volume_lock = PTHREAD_MUTEX_INITIALIZER;

typedef enum {
    VOLUME_WRONG,
    VOLUME_MATCH,
    VOLUME_MOVED,    // Marker matches, but the device or inode number is new.
    VOLUME_UNMARKED  // Acceptable, but its marker is missing or not recorded.
} volume_state_t;

// 1 with a valid marker, 0 without one, -1 when the volume cannot be read or
// is no longer the directory described by st.
static int read_marker(const char *root, const struct stat *st,
                       char marker[LIGHTNVR_UUID_STRING_SIZE]) {
    int dir = open(root, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (dir < 0) return -1;
    struct stat opened;
    int result = -1;
    if (!fstat(dir, &opened) && same_directory(&opened, st)) {
        int fd = openat(dir, VOLUME_MARKER, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
        if (fd < 0) {
            result = errno == ENOENT ? 0 : -1;
        } else {
            ssize_t size = read(fd, marker, LIGHTNVR_UUID_STRING_SIZE - 1);
            if (size >= 0) {
                marker[size] = 0;
                result = lightnvr_uuid_is_valid(marker);
            }
            close(fd);
        }
    }
    close(dir);
    return result;
}

// Rename a finished file into place so a crash cannot leave a partial marker.
static bool write_marker(const char *root, const struct stat *st, const char *marker) {
    int dir = open(root, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (dir < 0) return false;
    const char *temporary = VOLUME_MARKER ".tmp";
    const size_t size = LIGHTNVR_UUID_STRING_SIZE - 1;
    struct stat opened;
    bool ok = false;
    if (!fstat(dir, &opened) && same_directory(&opened, st)) {
        (void)unlinkat(dir, temporary, 0);
        int fd = openat(dir, temporary, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644);
        if (fd >= 0) {
            ok = write(fd, marker, size) == (ssize_t)size && !fsync(fd);
            if (close(fd)) ok = false;
            if (ok) ok = !renameat(dir, temporary, dir, VOLUME_MARKER);
            if (ok) (void)fsync(dir); // Not supported by every network filesystem.
            else (void)unlinkat(dir, temporary, 0);
        }
    }
    close(dir);
    return ok;
}

// Volume access can hang on a dead share, so it never holds the database mutex.
static volume_state_t volume_state(const char *root, const struct stat *st,
                                   char expected[LIGHTNVR_UUID_STRING_SIZE],
                                   char found[LIGHTNVR_UUID_STRING_SIZE]) {
    expected[0] = found[0] = 0;
    sqlite3 *db = get_db_handle();
    if (!db) return VOLUME_WRONG;
    bool same = false;
    pthread_mutex_lock(get_db_mutex());
    sqlite3_stmt *stmt = NULL;
    int rc = sqlite3_prepare_v2(db, "SELECT device,inode,marker FROM recording_volumes WHERE root=?",
                                -1, &stmt, NULL);
    if (rc == SQLITE_OK) {
        sqlite3_bind_text(stmt, 1, root, -1, SQLITE_STATIC);
        rc = sqlite3_step(stmt);
        if (rc == SQLITE_ROW) {
            same = (dev_t)sqlite3_column_int64(stmt, 0) == st->st_dev &&
                   (ino_t)sqlite3_column_int64(stmt, 1) == st->st_ino;
            const char *marker = (const char *)sqlite3_column_text(stmt, 2);
            snprintf(expected, LIGHTNVR_UUID_STRING_SIZE, "%s", marker ? marker : "");
        }
    }
    sqlite3_finalize(stmt);
    pthread_mutex_unlock(get_db_mutex());
    if (rc != SQLITE_ROW && rc != SQLITE_DONE) return VOLUME_WRONG;

    int marked = read_marker(root, st, found);
    if (marked < 0) return VOLUME_WRONG;
    if (!marked) found[0] = 0;
    if (rc == SQLITE_DONE) return VOLUME_UNMARKED;
    // Without a marker on both sides, only the original directory is trusted.
    if (!expected[0] || !marked) return same ? VOLUME_UNMARKED : VOLUME_WRONG;
    if (strcmp(expected, found)) return VOLUME_WRONG;
    return same ? VOLUME_MATCH : VOLUME_MOVED;
}

static bool volume_save(const char *root, const struct stat *st, const char *marker) {
    sqlite3 *db = get_db_handle();
    if (!db) return false;
    pthread_mutex_lock(get_db_mutex());
    sqlite3_stmt *stmt = NULL;
    bool ok = false;
    if (sqlite3_prepare_v2(db, "INSERT OR REPLACE INTO recording_volumes(root,device,inode,marker)"
                           " VALUES(?,?,?,?)", -1, &stmt, NULL) == SQLITE_OK) {
        sqlite3_bind_text(stmt, 1, root, -1, SQLITE_STATIC);
        sqlite3_bind_int64(stmt, 2, (sqlite3_int64)st->st_dev);
        sqlite3_bind_int64(stmt, 3, (sqlite3_int64)st->st_ino);
        sqlite3_bind_text(stmt, 4, marker, -1, SQLITE_STATIC);
        ok = sqlite3_step(stmt) == SQLITE_DONE;
    }
    sqlite3_finalize(stmt);
    pthread_mutex_unlock(get_db_mutex());
    return ok;
}

static bool volume_identity(const char *root, const struct stat *st, bool bind) {
    char expected[LIGHTNVR_UUID_STRING_SIZE], found[LIGHTNVR_UUID_STRING_SIZE];
    volume_state_t state = volume_state(root, st, expected, found);
    if (state == VOLUME_WRONG || state == VOLUME_MATCH || !bind) return state != VOLUME_WRONG;

    // Cameras can start together. Let one of them mark the volume.
    pthread_mutex_lock(&volume_lock);
    state = volume_state(root, st, expected, found);
    bool ok = state != VOLUME_WRONG;
    if (state == VOLUME_MOVED) {
        log_info("Recording drive at %s was reconnected and recognised by its marker", root);
        ok = volume_save(root, st, expected);
    } else if (state == VOLUME_UNMARKED) {
        char marker[LIGHTNVR_UUID_STRING_SIZE] = "";
        if (expected[0]) snprintf(marker, sizeof(marker), "%s", expected);
        else if (found[0]) snprintf(marker, sizeof(marker), "%s", found);
        else if (lightnvr_uuid_generate_v4(marker)) marker[0] = 0;
        if (!found[0] && (!marker[0] || !write_marker(root, st, marker))) {
            // Keep recording by directory identity and try again next time.
            log_warn("Could not mark the recording drive at %s", root);
            snprintf(marker, sizeof(marker), "%s", expected);
        }
        ok = volume_save(root, st, marker);
    }
    pthread_mutex_unlock(&volume_lock);
    return ok;
}

static const char *volume_problem(const char *root, struct stat *st, struct statvfs *fs, bool bind) {
    if (!root || root[0] != '/' || !root[1] || lstat(root, st) || !S_ISDIR(st->st_mode))
        return "not_found";
    if (!(st->st_mode & 0222) || access(root, W_OK | X_OK) || statvfs(root, fs) ||
        !fs->f_blocks || !fs->f_frsize || (fs->f_flag & ST_RDONLY)) return "not_writable";
    return volume_identity(root, st, bind) ? NULL : "wrong_volume";
}

const char *recording_volume_check(const char *root, int reserve_pct, int segment_seconds) {
    struct stat st;
    struct statvfs fs;
    const char *problem = volume_problem(root, &st, &fs, false);
    if (problem) return problem;
    long double remaining = (long double)fs.f_bavail * fs.f_frsize - TRAILER_BYTES -
                            INITIAL_BYTES_PER_SECOND * segment_seconds;
    long double total = (long double)fs.f_blocks * fs.f_frsize;
    if (100 * remaining < total * (reserve_pct + 1)) return "no_space";
    char file[MAX_PATH_LENGTH];
    if (snprintf(file, sizeof(file), "%s/.recording-XXXXXX", root) >= (int)sizeof(file)) return "not_found";
    int fd = mkstemp(file);
    if (fd < 0) return "not_writable";
    bool ok = write(fd, "1", 1) == 1 && fsync(fd) == 0;
    if (close(fd)) ok = false;
    if (unlink(file) || !ok) return "not_writable";
    struct stat current;
    return !lstat(root, &current) && same_directory(&st, &current) ? NULL : "wrong_volume";
}

bool recording_volume_valid(const char *root, bool probe) {
    if (!started && !probe) return true;
    struct stat st;
    struct statvfs fs;
    return (!probe || !recording_volume_check(root, g_config.storage_min_free_pct,
            g_config.recording_segment_seconds)) && !volume_problem(root, &st, &fs, true);
}

void recording_capacity_start(const char *root) {
    started = true;
    recording_volume_valid(root, false);
}

static camera_t *camera_for(const char *uuid) {
    if (!uuid || !*uuid) return NULL;
    for (int i = 0; i < MAX_STREAMS; i++) {
        camera_t *camera = &cameras[i];
        if (!strcmp(camera->uuid, uuid)) return camera;
        if (camera->uuid[0]) continue;
        snprintf(camera->uuid, sizeof(camera->uuid), "%s", uuid);
        camera->rate = INITIAL_BYTES_PER_SECOND;
        measured = 0;
        camera_observation_t observation;
        if (!db_camera_observation_get(uuid, &observation))
            camera->last_write = observation.last_recording_at;
        pthread_mutex_lock(get_db_mutex());
        sqlite3_stmt *stmt = NULL;
        if (sqlite3_prepare_v2(get_db_handle(), "SELECT reason,gap_start,gap_end,last_write"
                " FROM recording_events WHERE camera_uuid=? ORDER BY id DESC LIMIT 1",
                -1, &stmt, NULL) == SQLITE_OK) {
            sqlite3_bind_text(stmt, 1, uuid, -1, SQLITE_STATIC);
            if (sqlite3_step(stmt) == SQLITE_ROW) {
                snprintf(camera->reason, sizeof(camera->reason), "%s", sqlite3_column_text(stmt, 0));
                camera->gap_start = sqlite3_column_int64(stmt, 1);
                camera->gap_end = sqlite3_column_int64(stmt, 2);
                time_t last = sqlite3_column_int64(stmt, 3);
                if (last > camera->last_write) camera->last_write = last;
            }
        }
        sqlite3_finalize(stmt);
        pthread_mutex_unlock(get_db_mutex());
        return camera;
    }
    return NULL;
}

static void event(camera_t *camera, const char *kind) {
    pthread_mutex_lock(get_db_mutex());
    sqlite3_stmt *stmt = NULL;
    if (sqlite3_prepare_v2(get_db_handle(), "INSERT INTO recording_events VALUES"
            "(NULL,?,unixepoch(),?,?,?,?,?)", -1, &stmt, NULL) == SQLITE_OK) {
        sqlite3_bind_text(stmt, 1, camera->uuid, -1, SQLITE_STATIC);
        sqlite3_bind_text(stmt, 2, kind, -1, SQLITE_STATIC);
        sqlite3_bind_text(stmt, 3, camera->reason, -1, SQLITE_STATIC);
        sqlite3_bind_int64(stmt, 4, camera->gap_start);
        sqlite3_bind_int64(stmt, 5, camera->gap_end);
        sqlite3_bind_int64(stmt, 6, camera->last_write);
        if (sqlite3_step(stmt) != SQLITE_DONE)
            log_error("Failed to persist recording event %s: %s", kind, sqlite3_errmsg(get_db_handle()));
    }
    sqlite3_finalize(stmt);
    pthread_mutex_unlock(get_db_mutex());
}

static void pause_camera(camera_t *camera, const char *reason) {
    if (!camera) return;
    time_t now = time(NULL);
    camera->retry_at = now + 5;
    if (!strcmp(camera->reason, reason)) return;
    if (!camera->reason[0]) {
        camera->gap_start = now;
        camera->gap_end = 0;
    }
    snprintf(camera->reason, sizeof(camera->reason), "%s", reason);
    event(camera, "paused");
}

void recording_unavailable(const char *stream) {
    stream_config_t config;
    if (!started || get_stream_config_by_name(stream, &config)) return;
    capacity_lock(MEDIA_DIAG_LOCK_WAIT_OTHER);
    pause_camera(camera_for(config.camera_uuid), "storage_unavailable");
    capacity_unlock();
}

static bool scheduled(const stream_config_t *config) {
    return config->enabled && config->record && recording_schedule_allows(
        config->record_on_schedule, config->recording_schedule, time(NULL));
}

void recording_schedule_idle(const stream_config_t *config) {
    if (!started || scheduled(config) ||
        (config->enabled && config->detection_based_recording &&
         recording_schedule_allows(config->detection_record_on_schedule,
                                   config->detection_recording_schedule, time(NULL)))) return;
    capacity_lock(MEDIA_DIAG_LOCK_WAIT_OTHER);
    camera_t *camera = camera_for(config->camera_uuid);
    if (camera && camera->reason[0] && !camera->active) {
        camera->gap_end = time(NULL);
        camera->reason[0] = 0;
        camera->ticket = 0;
        event(camera, "idle");
    }
    capacity_unlock();
}

void recording_status_json(cJSON *item, const stream_config_t *config) {
    if (!started) return;
    capacity_lock(MEDIA_DIAG_LOCK_WAIT_OTHER);
    camera_t *camera = camera_for(config->camera_uuid);
    if (camera) {
        const char *state = camera->reason[0] ? "paused" :
            camera->active ? "recording" :
            !config->enabled || !config->record ? "disabled" :
            !scheduled(config) ? "outside_schedule" : "waiting";
        cJSON_AddBoolToObject(item, "recording_active", !strcmp(state, "recording"));
        cJSON_AddStringToObject(item, "recording_state", state);
        cJSON_AddStringToObject(item, "recording_pause_reason", camera->reason);
        cJSON_AddNumberToObject(item, "last_write_at", (double)camera->last_write);
        cJSON_AddNumberToObject(item, "gap_started_at", (double)camera->gap_start);
        cJSON_AddNumberToObject(item, "gap_ended_at", (double)camera->gap_end);
    }
    capacity_unlock();
}

// One row per interruption. The pause row holds the cause because the closing
// row is written after the reason is cleared.
int recording_gaps_json(cJSON *array, int limit) {
    sqlite3 *db = NULL;
    if (db_open_readonly_connection(&db)) return -1;
    sqlite3_stmt *stmt = NULL;
    int rc = sqlite3_prepare_v2(db,
        "SELECT s.name,e.gap_start,max(e.gap_end),"
        "CASE WHEN max(e.gap_end)=0 THEN "
        "(SELECT p.reason FROM recording_events p WHERE p.camera_uuid=e.camera_uuid"
        " AND p.gap_start=e.gap_start AND p.event='paused' ORDER BY p.id DESC LIMIT 1) ELSE "
        "(SELECT p.reason FROM recording_events p WHERE p.camera_uuid=e.camera_uuid"
        " AND p.gap_start=e.gap_start AND p.event='paused' ORDER BY p.id LIMIT 1) END,"
        "EXISTS(SELECT 1 FROM recording_events p WHERE p.camera_uuid=e.camera_uuid"
        " AND p.gap_start=e.gap_start AND p.event='recovered')"
        " FROM recording_events e JOIN streams s ON s.camera_uuid=e.camera_uuid"
        " WHERE e.gap_start>0 GROUP BY e.camera_uuid,e.gap_start"
        " ORDER BY max(e.gap_end)=0 DESC,e.gap_start DESC LIMIT ?", -1, &stmt, NULL);
    if (rc == SQLITE_OK) {
        sqlite3_bind_int(stmt, 1, limit);
        while ((rc = sqlite3_step(stmt)) == SQLITE_ROW) {
            const char *reason = (const char *)sqlite3_column_text(stmt, 3);
            cJSON *gap = cJSON_CreateObject();
            cJSON_AddItemToArray(array, gap);
            cJSON_AddStringToObject(gap, "camera", (const char *)sqlite3_column_text(stmt, 0));
            cJSON_AddNumberToObject(gap, "started_at", (double)sqlite3_column_int64(stmt, 1));
            cJSON_AddNumberToObject(gap, "ended_at", (double)sqlite3_column_int64(stmt, 2));
            cJSON_AddStringToObject(gap, "reason", reason ? reason : "");
            cJSON_AddBoolToObject(gap, "recovered", sqlite3_column_int(stmt, 4));
        }
    }
    sqlite3_finalize(stmt);
    db_close_readonly_connection(db);
    return rc == SQLITE_DONE ? 0 : -1;
}

// Refresh after catalog changes and while paused. Open files are counted
// from their descriptors until final metadata has been published.
static bool measure(void) {
    time_t now = time(NULL);
    if (measured && now >= measured && now - measured < 5) return true;
    measured = 0;
    server_used = 0;
    for (int i = 0; i < MAX_STREAMS; i++) cameras[i].used = 0;
    // Aggregate completed media in SQLite. Only uncertain files need a stat.
    // Use a read snapshot so the archive scan never owns the DB writer mutex.
    const char *sql =
        "WITH files AS (SELECT camera_uuid,file_path,max(size_bytes) AS bytes,"
        " min(is_complete) AS complete FROM recordings WHERE file_path LIKE '/%'"
        " AND file_path NOT GLOB '" NAS_BACKUP_DIR "/*'"
        " AND file_path NOT GLOB '" NAS_RECORDINGS_DIR "/*' GROUP BY file_path)"
        " SELECT camera_uuid,CASE WHEN complete THEN NULL ELSE file_path END AS pending,"
        " sum(bytes) FROM files GROUP BY camera_uuid,pending";
    sqlite3 *db = NULL;
    if (db_open_readonly_connection(&db)) return false;
    sqlite3_stmt *stmt = NULL;
    int rc = sqlite3_prepare_v2(db, sql, -1, &stmt, NULL);
    if (rc == SQLITE_OK) {
        while ((rc = sqlite3_step(stmt)) == SQLITE_ROW) {
            const char *uuid = (const char *)sqlite3_column_text(stmt, 0);
            const char *path = (const char *)sqlite3_column_text(stmt, 1);
            uint64_t bytes = sqlite3_column_int64(stmt, 2);
            if (path) {
                bool open = false;
                for (recording_claim_t *p = claims; p; p = p->next)
                    if (!strcmp(p->path, path)) open = true;
                if (open) continue;
                struct stat st;
                if (!stat(path, &st)) bytes = st.st_size;
            }
            if (UINT64_MAX - server_used < bytes) {
                rc = SQLITE_TOOBIG;
                break;
            }
            server_used += bytes;
            for (int i = 0; uuid && i < MAX_STREAMS && cameras[i].uuid[0]; i++) {
                if (!strcmp(cameras[i].uuid, uuid)) {
                    cameras[i].used += bytes;
                    break;
                }
            }
        }
    }
    sqlite3_finalize(stmt);
    db_close_readonly_connection(db);
    if (rc != SQLITE_DONE) return false;
    measured = now;
    return true;
}

static bool charge(uint64_t *remaining, uint64_t amount) {
    if (amount > *remaining) return false;
    *remaining -= amount;
    return true;
}

static uint64_t segment_reservation(uint64_t rate, int seconds) {
    uint64_t duration = seconds > 0 ? (uint64_t)seconds : 60;
    if (rate > (UINT64_MAX - TRAILER_BYTES) / duration) return UINT64_MAX;
    return TRAILER_BYTES + rate * duration;
}

const char *recording_quota_pause_estimate(const char *uuid, uint64_t camera_limit,
        uint64_t server_limit, uint64_t camera_bytes, uint64_t server_bytes, int seconds) {
    if (!camera_limit && !server_limit) return NULL;
    // The preview has just read these totals. Do not let a cached recorder
    // measurement hide a quota that the catalog already exceeds.
    if (camera_limit && camera_bytes >= camera_limit) return "camera_limit";
    if (server_limit && server_bytes >= server_limit) return "server_limit";
    capacity_lock(MEDIA_DIAG_LOCK_WAIT_OTHER);
    const camera_t *camera = NULL;
    for (int i = 0; i < MAX_STREAMS && cameras[i].uuid[0]; i++) {
        if (!strcmp(cameras[i].uuid, uuid)) {
            camera = &cameras[i];
            break;
        }
    }
    // The recorder's measurement excludes open claims, whose full reservations
    // are charged below. On failure, use the catalog estimate conservatively.
    if (started && measure()) {
        server_bytes = server_used;
        if (camera) camera_bytes = camera->used;
    }
    uint64_t local = camera_limit ? camera_limit : UINT64_MAX;
    uint64_t server = server_limit ? server_limit : UINT64_MAX;
    const char *reason = NULL;
    if (camera_limit && !charge(&local, camera_bytes)) reason = "camera_limit";
    else if (server_limit && !charge(&server, server_bytes)) reason = "server_limit";
    for (recording_claim_t *p = claims; !reason && p; p = p->next) {
        if (camera_limit && p->camera == camera && !charge(&local, p->reserved))
            reason = "camera_limit";
        else if (server_limit && !charge(&server, p->reserved))
            reason = "server_limit";
    }
    uint64_t next = segment_reservation(camera ? camera->rate : INITIAL_BYTES_PER_SECOND, seconds);
    if (!reason && camera_limit && !charge(&local, next)) reason = "camera_limit";
    if (!reason && server_limit && !charge(&server, next)) reason = "server_limit";
    capacity_unlock();
    return reason;
}

static const char *capacity(recording_claim_t *claim, uint64_t proposed, bool opening) {
    camera_t *camera = claim->camera;
    struct stat current;
    struct statvfs fs;
    int64_t begin = media_diag_now();
    if (stat(claim->root, &current) || !same_directory(&current, &claim->identity) ||
        statvfs(claim->root, &fs) || !fs.f_blocks || !fs.f_frsize ||
        (fs.f_flag & ST_RDONLY) || access(claim->root, W_OK | X_OK))
        return "storage_unavailable";
    media_diag_elapsed(MEDIA_DIAG_ADMIT_FILESYSTEM, begin);
    time_t now = time(NULL);
    if (now != claim->checked) {
        begin = media_diag_now();
        stream_retention_config_t policy;
        if (get_stream_retention_config(claim->stream, &policy)) return "storage_unavailable";
        media_diag_elapsed(MEDIA_DIAG_ADMIT_POLICY, begin);
        camera->limit = policy.max_storage_bytes;
        claim->checked = now;
    }
    uint64_t total = fs.f_blocks * fs.f_frsize;
    uint64_t free_bytes = fs.f_bavail * fs.f_frsize;
    uint64_t server = g_config.max_storage_size ? g_config.max_storage_size : UINT64_MAX;
    uint64_t local = camera->limit ? camera->limit : UINT64_MAX;
    if (camera->limit || g_config.max_storage_size) {
        begin = media_diag_now();
        if (!measure()) return "storage_unavailable";
        media_diag_elapsed(MEDIA_DIAG_ADMIT_USAGE, begin);
    }
    if (camera->limit && !charge(&local, camera->used)) return "camera_limit";
    if (!charge(&server, server_used)) return "server_limit";
    unsigned visited = 0;
    for (recording_claim_t *p = claims; p; p = p->next) {
        if (p == claim) continue;
        visited++;
        if (p->camera == camera && !charge(&local, p->reserved)) return "camera_limit";
        if (!charge(&server, p->reserved)) return "server_limit";
        if (p->identity.st_dev == current.st_dev &&
            !charge(&free_bytes, p->reserved - p->size)) return "disk_full";
    }
    media_diag_observe(MEDIA_DIAG_ADMIT_CLAIMS, visited);
    if (!charge(&local, proposed)) return "camera_limit";
    if (!charge(&server, proposed)) return "server_limit";
    if (!charge(&free_bytes, proposed - claim->size)) return "disk_full";
    double pct = 100.0 * (double)free_bytes / (double)total;
    if (!camera->warning && pct <= g_config.storage_pressure_warning_pct) {
        camera->warning = true;
        event(camera, "low_space");
    } else if (camera->warning && pct >= g_config.storage_pressure_warning_pct + 1) {
        camera->warning = false;
        event(camera, "space_restored");
    }
    int resume = opening && !strcmp(camera->reason, "disk_full");
    if (free_bytes < claim->floor || pct < g_config.storage_min_free_pct + resume)
        return "disk_full";
    return NULL;
}

static void deny(recording_claim_t *claim, const char *reason) {
    camera_t *camera = claim->camera;
    if (!strcmp(reason, "disk_full") || !strcmp(reason, "server_limit")) {
        camera->ticket = ++ticket;
        camera->waiting_device = claim->identity.st_dev;
    } else camera->ticket = 0;
    pause_camera(camera, reason);
    claim->failed = true;
}

int recording_claim_open(recording_claim_t **out, const char *stream,
                         const char *path, int seconds) {
    *out = NULL;
    if (!started) return open(path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
    stream_config_t config;
    if (!stream || strlen(path) >= MAX_PATH_LENGTH || get_stream_config_by_name(stream, &config)) {
        errno = EACCES;
        return -1;
    }
    int fd = -1, error = EAGAIN;
    capacity_lock(MEDIA_DIAG_LOCK_WAIT_OPEN);
    camera_t *camera = camera_for(config.camera_uuid);
    time_t now = time(NULL);
    if (!camera || now < camera->retry_at) goto done;
    char uuid[LIGHTNVR_UUID_STRING_SIZE], key[MAX_PATH_LENGTH];
    storage_target_t target;
    if (db_storage_target_classify_path(path, uuid, key) ||
        db_storage_target_get(uuid, &target) != DB_STORAGE_TARGET_OK ||
        !target.enabled || !db_storage_target_mount_guard_active(&target) ||
        !recording_volume_valid(target.root_path, false)) {
        pause_camera(camera, "storage_unavailable");
        error = ENODEV;
        goto done;
    }
    recording_claim_t *claim = calloc(1, sizeof(*claim));
    if (!claim) {
        error = ENOMEM;
        goto done;
    }
    claim->camera = camera;
    claim->opened = claim->checked = now;
    claim->floor = target.reserve_bytes;
    snprintf(claim->stream, sizeof(claim->stream), "%s", stream);
    snprintf(claim->root, sizeof(claim->root), "%s", target.root_path);
    snprintf(claim->path, sizeof(claim->path), "%s", path);
    camera->limit = config.max_storage_bytes;
    claim->reserved = segment_reservation(camera->rate, seconds);
    if (claim->reserved == UINT64_MAX) {
        deny(claim, "disk_full");
        goto failed;
    }
    if (lstat(claim->root, &claim->identity) || !volume_identity(claim->root, &claim->identity, false)) {
        deny(claim, "storage_unavailable");
        goto failed;
    }
    // A waiting camera gets first refusal for one retry interval.
    for (int i = 0; i < MAX_STREAMS && cameras[i].uuid[0]; i++) {
        camera_t *other = &cameras[i];
        if (other == camera || !other->ticket || now > other->retry_at + 5 ||
            (camera->ticket && camera->ticket < other->ticket)) continue;
        if (other->waiting_device == claim->identity.st_dev || !strcmp(other->reason, "server_limit")) {
            deny(claim, other->reason);
            goto failed;
        }
    }
    const char *reason = capacity(claim, claim->reserved, true);
    if (reason) {
        deny(claim, reason);
        error = ENOSPC;
        goto failed;
    }
    // Walk the verified root by descriptor. A concurrent unmount or symlink
    // replacement must never redirect O_CREAT to a different volume.
    int parent = open(claim->root, O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    struct stat st;
    if (parent >= 0 && !fstat(parent, &st) && same_directory(&st, &claim->identity)) {
        char *base = key;
        char *slash;
        while ((slash = strchr(base, '/'))) {
            *slash = 0;
            int child = openat(parent, base, O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
            close(parent);
            parent = child;
            if (child < 0) break;
            base = slash + 1;
        }
        if (parent >= 0 && !fstat(parent, &st) && st.st_dev == claim->identity.st_dev)
            fd = openat(parent, base, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
        else errno = ENODEV;
    } else errno = ENODEV;
    error = errno;
    if (parent >= 0) close(parent);
    if (fd < 0) {
        if (error != EEXIST) deny(claim, error == ENOSPC ? "disk_full" : "storage_unavailable");
        goto failed;
    }
    camera->ticket = 0;
    claim->next = claims;
    claims = claim;
    *out = claim;
    goto done;
failed:
    free(claim);
done:
    capacity_unlock();
    if (fd < 0) errno = error;
    return fd;
}

int recording_claim_check(recording_claim_t *claim, uint64_t end, bool finishing) {
    if (!claim) return 0;
    capacity_lock(MEDIA_DIAG_LOCK_WAIT_ADMIT);
    uint64_t proposed = end > claim->size ? end : claim->size;
    if (!finishing) proposed += TRAILER_BYTES;
    if (proposed < claim->reserved) proposed = claim->reserved;
    const char *reason = NULL;
    if (!finishing || proposed > claim->reserved) {
        reason = capacity(claim, proposed, false);
        if (reason) deny(claim, reason);
    }
    if (!reason) claim->reserved = proposed;
    capacity_unlock();
    return reason ? -ENOSPC : 0;
}

void recording_claim_written(recording_claim_t *claim, uint64_t end, bool video) {
    if (!claim || end <= claim->size) return;
    capacity_lock(MEDIA_DIAG_LOCK_WAIT_WRITTEN);
    camera_t *camera = claim->camera;
    claim->size = end;
    if (!claim->failed && video) {
        if (!claim->capturing) {
            camera->active++;
            claim->capturing = true;
        }
        camera->last_write = time(NULL);
        if (camera->reason[0]) {
            camera->reason[0] = 0;
            camera->gap_end = camera->last_write;
            event(camera, "recovered");
        }
    }
    capacity_unlock();
}

void recording_claim_close(recording_claim_t *claim, int error) {
    if (!claim) return;
    capacity_lock(MEDIA_DIAG_LOCK_WAIT_CLOSE);
    recording_claim_t **link = &claims;
    while (*link != claim) link = &(*link)->next;
    *link = claim->next;
    camera_t *camera = claim->camera;
    if (claim->capturing) camera->active--;
    if (error && !claim->failed) deny(claim, error == -ENOSPC ? "disk_full" : "write_failed");
    time_t elapsed = time(NULL) - claim->opened;
    if (!error && !claim->failed && elapsed > 0 && claim->size)
        camera->rate = claim->size / elapsed + 1;
    server_used += claim->size;
    camera->used += claim->size;
    capacity_unlock();
    free(claim);
}
