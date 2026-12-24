// SPDX-License-Identifier: GPL-3.0-or-later
// Time the product's own catalog queries on a large synthetic archive and show
// how SQLite runs each of them. No media files are written.
// Usage: catalog CAMERAS DAYS FILE_SECONDS
#define _GNU_SOURCE
#include "core/config.h"
#include "database/db_core.h"
#include "database/db_storage_targets.h"
#include "database/db_streams.h"
#include "storage/recording_capacity.h"
#include "web/api_handlers_timeline.h"
#include "web/http_server.h"
#include <pthread.h>
#include <sqlite3.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

// The web handlers expect these from main.c.
http_server_handle_t http_server;
config_t config;

#define MAX_STATEMENTS 64
#define SAMPLES 40

static struct { char *sql; double ms; int calls; } seen[MAX_STATEMENTS];
static int seen_count;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;

static double now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec * 1e3 + (double)ts.tv_nsec / 1e6;
}

static int on_statement(unsigned event, void *context, void *statement, void *nanoseconds) {
    (void)event; (void)context;
    const char *sql = sqlite3_sql(statement);
    if (!sql || !strstr(sql, "recordings")) return 0;
    double ms = (double)*(sqlite3_int64 *)nanoseconds / 1e6;
    pthread_mutex_lock(&lock);
    int i = 0;
    while (i < seen_count && strcmp(seen[i].sql, sql)) i++;
    if (i == seen_count && seen_count < MAX_STATEMENTS) seen[seen_count++].sql = strdup(sql);
    if (i < seen_count) {
        seen[i].calls++;
        if (ms > seen[i].ms) seen[i].ms = ms;
    }
    pthread_mutex_unlock(&lock);
    return 0;
}

static int watch(sqlite3 *db, const char **error, const struct sqlite3_api_routines *api) {
    (void)error; (void)api;
    return sqlite3_trace_v2(db, SQLITE_TRACE_PROFILE, on_statement, NULL);
}

static void run(const char *sql) {
    char *error = NULL;
    if (sqlite3_exec(get_db_handle(), sql, NULL, NULL, &error)) {
        fprintf(stderr, "%s\n%s\n", error, sql);
        exit(3);
    }
}

static int ascending(const void *a, const void *b) {
    double x = *(const double *)a, y = *(const double *)b;
    return (x > y) - (x < y);
}

static void report(const char *name, double *ms, int count, long rows) {
    qsort(ms, (size_t)count, sizeof(*ms), ascending);
    printf("%-28s p50 %8.3f ms  p99 %8.3f ms  max %8.3f ms  rows %ld\n",
           name, ms[count / 2], ms[count * 99 / 100], ms[count - 1], rows);
}

int main(int argc, char **argv) {
    if (argc != 4) return 2;
    int cameras = atoi(argv[1]), days = atoi(argv[2]), length = atoi(argv[3]);
    char root[] = "/tmp/catalog-XXXXXX", path[256], uuid[LIGHTNVR_UUID_STRING_SIZE], sql[2048];
    if (cameras < 1 || cameras > MAX_STREAMS || days < 1 || length < 1 || !mkdtemp(root)) return 2;
    load_default_config(&g_config);
    g_config.storage_min_free_pct = 0;
    g_config.max_storage_size = 1ULL << 50; // A quota makes the server count the archive.
    snprintf(path, sizeof(path), "%s/db", root);
    if (init_database_ex(path, DB_INIT_NO_BACKUP | DB_INIT_NO_CHECK) ||
        db_storage_target_bootstrap_default(root, uuid)) return 3;
    for (int i = 0; i < cameras; i++) {
        stream_config_t camera = {.enabled = true, .record = true};
        snprintf(camera.name, sizeof(camera.name), "camera-%d", i);
        strcpy(camera.url, "rtsp://fixture/live");
        if (!add_stream_config(&camera)) return 4;
    }
    long files = 86400L * days / length;
    double begin = now_ms();
    run("BEGIN");
    // Cameras interleave in time, as they do in a real archive.
    snprintf(sql, sizeof(sql),
             "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i+1<%ld)"
             " INSERT INTO recordings(stream_name,camera_uuid,file_path,start_time,end_time,size_bytes,"
             "is_complete,duration_ms,trigger_type)"
             " SELECT s.name,s.camera_uuid,'%s/'||s.name||'/'||i||'.mp4',t.base+i*%d,t.base+(i+1)*%d,"
             "150000000,1,%d,'scheduled' FROM n CROSS JOIN streams s"
             " CROSS JOIN (SELECT CAST(strftime('%%s','now') AS INTEGER)-%d*86400 AS base) t",
             files, root, length, length, length * 1000, days);
    run(sql);
    snprintf(sql, sizeof(sql),
             "INSERT INTO detections(stream_name,camera_uuid,timestamp,label,confidence,x,y,width,height)"
             " SELECT stream_name,camera_uuid,start_time+5,'person',0.9,0,0,1,1 FROM recordings WHERE id%%6=0");
    run(sql);
    run("COMMIT");
    printf("%d cameras, %d days, %ld rows, filled in %.1f s\n", cameras, days, files * cameras,
           (now_ms() - begin) / 1e3);

    sqlite3_auto_extension((void (*)(void))watch);
    watch(get_db_handle(), NULL, NULL);
    time_t now = time(NULL);
    static timeline_segment_t segments[4096];
    static double ms[SAMPLES];
    struct { const char *name; int age, span; } windows[] = {
        {"hour, today", 1, 3600}, {"3 hours, 15 days ago", 15 * 86400, 3 * 3600},
        {"day, 29 days ago", 29 * 86400, 86400}};
    char (*uuids)[CAMERA_UUID_STRING_SIZE] = calloc((size_t)cameras, sizeof(*uuids));
    sqlite3_stmt *stmt = NULL;
    sqlite3_prepare_v2(get_db_handle(), "SELECT camera_uuid FROM streams", -1, &stmt, NULL);
    for (int i = 0; i < cameras && sqlite3_step(stmt) == SQLITE_ROW; i++)
        snprintf(uuids[i], sizeof(*uuids), "%s", sqlite3_column_text(stmt, 0));
    sqlite3_finalize(stmt);
    for (size_t w = 0; w < sizeof(windows) / sizeof(*windows); w++) {
        long rows = 0;
        time_t from = now - windows[w].age - (windows[w].age == 1 ? windows[w].span : 0);
        for (int i = 0; i < SAMPLES; i++) {
            double at = now_ms();
            int count = get_timeline_segments_by_camera_uuid(uuids[i % cameras], from, from + windows[w].span,
                                                             segments, 4096);
            ms[i] = now_ms() - at;
            if (count < 0) return 5;
            rows += count;
        }
        report(windows[w].name, ms, SAMPLES, rows / SAMPLES);
    }
#ifdef SHARED_CONNECTION
    for (int shared = 0; shared < 2; shared++) {
        for (int i = 0; i < 20; i++) {
            sqlite3 *db = NULL;
            double at = now_ms();
            if (shared && db_open_readonly_connection(&db) != 0) return 5;
            for (int c = 0; c < cameras; c++)
                if ((shared ? get_timeline_segments_on(db, uuids[c], now - 3600, now, segments, 4096)
                            : get_timeline_segments_by_camera_uuid(uuids[c], now - 3600, now, segments, 4096)) < 0)
                    return 5;
            db_close_readonly_connection(db);
            ms[i] = now_ms() - at;
        }
        report(shared ? "all cameras, one connection" : "all cameras, one each", ms, 20, cameras);
    }
#endif
    long found = 0, step = (days * 86400L - 2000) / SAMPLES;
    for (int i = 0; i < SAMPLES; i++) {
        double at = now_ms();
        int count = get_timeline_segment_at_by_camera_uuid(uuids[i % cameras], now - 1000 - i * step, segments);
        ms[i] = now_ms() - at;
        if (count < 0) return 5;
        found += count;
    }
    report("one moment", ms, SAMPLES, found / SAMPLES);
    timeline_coverage_interval_t intervals[512];
    int sources = 0, bucket = 0;
    for (int i = 0; i < 20; i++) {
        double at = now_ms();
        if (get_timeline_coverage_by_camera_uuid(uuids[i % cameras], now - days * 86400L, now, intervals, 512,
                                                 &sources, &bucket) < 0) return 5;
        ms[i] = now_ms() - at;
    }
    report("whole archive, one camera", ms, 20, sources);

    recording_capacity_start(root);
    recording_claim_t *claim = NULL;
    snprintf(path, sizeof(path), "%s/new.mp4", root);
    double at = now_ms();
    int opened = recording_claim_open(&claim, "camera-0", path, 60);
    printf("%-28s     %8.3f ms  result %d\n", "open a file, first count", now_ms() - at, opened);

    printf("\nslowest call and plan of each statement:\n");
    int statements = seen_count;
    for (int i = 0; i < statements; i++) {
        printf("%9.3f ms  x%-5d %.110s\n", seen[i].ms, seen[i].calls, seen[i].sql);
        char *explain = sqlite3_mprintf("EXPLAIN QUERY PLAN %s", seen[i].sql);
        if (sqlite3_prepare_v2(get_db_handle(), explain, -1, &stmt, NULL) == SQLITE_OK)
            while (sqlite3_step(stmt) == SQLITE_ROW) printf("%24s%s\n", "", sqlite3_column_text(stmt, 3));
        sqlite3_finalize(stmt);
        sqlite3_free(explain);
    }
    fflush(NULL);
    // Remove only this run's own directory; the kernel reclaims the rest.
    char command[320];
    snprintf(command, sizeof(command), "rm -rf -- '%s'", root);
    _exit(system(command) != 0);
}
