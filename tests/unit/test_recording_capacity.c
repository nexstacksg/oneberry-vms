// SPDX-License-Identifier: GPL-3.0-or-later
#define _POSIX_C_SOURCE 200809L
#include "storage/recording_capacity.h"
#include "storage/storage_manager.h"
#include "database/db_core.h"
#include "database/db_streams.h"
#include "database/db_storage_targets.h"
#include "video/recording_file.h"
#include "unity.h"
#include <errno.h>
#include <libavutil/error.h>
#include <pthread.h>
#include <semaphore.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <unistd.h>

static char root[] = "/tmp/lightnvr-capacity-XXXXXX";
static char first[128], second[128];
static int free_pct = 50;
static time_t offset;
static unsigned char media[32768];
static int write_error;

ssize_t __real_write(int fd, const void *buf, size_t size);
ssize_t __wrap_write(int fd, const void *buf, size_t size) {
    if (write_error && size == sizeof(media)) {
        errno = write_error;
        return -1;
    }
    return __real_write(fd, buf, size);
}

time_t __real_time(time_t *);
time_t __wrap_time(time_t *out) {
    time_t now = __real_time(NULL) + offset;
    if (out) *out = now;
    return now;
}

int __real_statvfs(const char *, struct statvfs *);
int __wrap_statvfs(const char *path, struct statvfs *fs) {
    int result = __real_statvfs(path, fs);
    if (!result && !strcmp(root, path)) {
        fs->f_blocks = 1000000;
        fs->f_bavail = free_pct * 10000;
        fs->f_frsize = 4096;
    }
    return result;
}

void setUp(void) {
    offset += 20;
    free_pct = 50;
    g_config.max_storage_size = 0;
}

void tearDown(void) {
    write_error = 0;
    unlink(first);
    unlink(second);
}

static void expect_status(const char *name, const char *reason) {
    stream_config_t config;
    TEST_ASSERT_EQUAL_INT(0, get_stream_config_by_name(name, &config));
    cJSON *json = cJSON_CreateObject();
    recording_status_json(json, &config);
    TEST_ASSERT_EQUAL_STRING(reason, cJSON_GetStringValue(cJSON_GetObjectItem(json, "recording_pause_reason")));
    cJSON_Delete(json);
}

static void test_independent_limits_and_inflight_bytes(void) {
    AVIOContext *a = NULL, *b = NULL;
    TEST_ASSERT_LESS_THAN(0, recording_file_open_stream(&a, first, "small", 60));
    expect_status("small", "camera_limit");
    g_config.max_storage_size = 10 * 1024 * 1024;
    TEST_ASSERT_EQUAL_INT(0, recording_file_open_stream(&a, first, "a", 60));
    stream_config_t config;
    TEST_ASSERT_EQUAL_INT(0, get_stream_config_by_name("b", &config));
    TEST_ASSERT_EQUAL_STRING("server_limit", recording_quota_pause_estimate(
        config.camera_uuid, 0, g_config.max_storage_size, 0, 0, 60));
    TEST_ASSERT_LESS_THAN(0, recording_file_open_stream(&b, second, "b", 60));
    expect_status("b", "server_limit");
    TEST_ASSERT_EQUAL_INT(-1, access(second, F_OK));
    TEST_ASSERT_EQUAL_INT(0, recording_file_close(&a));
    offset += 6;
    TEST_ASSERT_EQUAL_INT(0, recording_file_open_stream(&b, second, "b", 60));
    expect_status("b", "server_limit");
    avio_write(b, media, 64);
    avio_flush(b);
    expect_status("b", "server_limit");
    recording_file_video_packet(b);
    avio_write(b, media, sizeof(media));
    avio_flush(b);
    expect_status("b", "");
    TEST_ASSERT_EQUAL_INT(0, recording_file_close(&b));
}

static void test_pressure_and_trailer(void) {
    AVIOContext *io = NULL;
    TEST_ASSERT_EQUAL_INT(0, recording_file_open_stream(&io, first, "a", 60));
    recording_file_video_packet(io);
    avio_write(io, media, sizeof(media));
    free_pct = 6;
    TEST_ASSERT_LESS_THAN(0, recording_file_admit_packet(io, sizeof(media)));
    expect_status("a", "disk_full");
    recording_file_finish(io);
    avio_write(io, media, 128);
    TEST_ASSERT_EQUAL_INT(0, recording_file_close(&io));
    offset += 6;
    free_pct = 7;
    TEST_ASSERT_LESS_THAN(0, recording_file_open_stream(&io, second, "a", 60));
    free_pct = 10;
    offset += 6;
    TEST_ASSERT_EQUAL_INT(0, recording_file_open_stream(&io, second, "a", 60));
    recording_file_video_packet(io);
    avio_write(io, media, sizeof(media));
    TEST_ASSERT_EQUAL_INT(0, recording_file_close(&io));
    expect_status("a", "");
}

static void test_quota_change_does_not_poison_buffered_output(void) {
    AVIOContext *io = NULL;
    TEST_ASSERT_EQUAL_INT(0, recording_file_open_stream(&io, first, "a", 60));
    TEST_ASSERT_EQUAL_INT(0, recording_file_admit_packet(io, 1024));
    recording_file_video_packet(io);
    avio_write(io, media, 1024);

    // The muxer accepted the packet before the limit changed. AVIO may
    // flush it later, even during a seek to rewrite the MP4 header.
    g_config.max_storage_size = 1;
    avio_flush(io);
    TEST_ASSERT_EQUAL_INT(0, io->error);
    TEST_ASSERT_EQUAL_INT(AVERROR(ENOSPC), recording_file_admit_packet(io, 128));
    expect_status("a", "server_limit");
    recording_file_finish(io);
    avio_write(io, media, 128);
    TEST_ASSERT_EQUAL_INT(0, recording_file_close(&io));
    struct stat st;
    TEST_ASSERT_EQUAL_INT(0, stat(first, &st));
    TEST_ASSERT_EQUAL_INT(1152, st.st_size);
}

static void test_camera_reduction_and_schedule_close(void) {
    AVIOContext *io = NULL;
    TEST_ASSERT_EQUAL_INT(0, recording_file_open_stream(&io, first, "a", 60));
    recording_file_video_packet(io);
    avio_write(io, media, sizeof(media));
    stream_retention_config_t policy = {.retention_days = -1, .max_storage_bytes = 1024};
    TEST_ASSERT_EQUAL_INT(0, set_stream_retention_config("a", &policy));
    offset++;
    TEST_ASSERT_LESS_THAN(0, recording_file_admit_packet(io, sizeof(media)));
    expect_status("a", "camera_limit");
    recording_file_finish(io);
    TEST_ASSERT_EQUAL_INT(0, recording_file_close(&io));
    stream_config_t camera;
    TEST_ASSERT_EQUAL_INT(0, get_stream_config_by_name("a", &camera));
    camera.record_on_schedule = true;
    memset(camera.recording_schedule, 0, sizeof(camera.recording_schedule));
    recording_schedule_idle(&camera);
    expect_status("a", "");
    policy.max_storage_bytes = 0;
    TEST_ASSERT_EQUAL_INT(0, set_stream_retention_config("a", &policy));
}

// An event whose file has no video yet is late from the moment it was opened
static void test_open_file_is_dated(void) {
    AVIOContext *io = NULL;
    stream_config_t config;
    TEST_ASSERT_EQUAL_INT(0, get_stream_config_by_name("a", &config));
    TEST_ASSERT_EQUAL(0, recording_open_since(config.camera_uuid));
    time_t before = time(NULL);
    TEST_ASSERT_EQUAL_INT(0, recording_file_open_stream(&io, first, "a", 60));
    time_t after = time(NULL);
    offset += 40;
    time_t since = recording_open_since(config.camera_uuid);
    TEST_ASSERT_TRUE(since >= before && since <= after);
    TEST_ASSERT_EQUAL_INT(0, recording_file_close(&io));
    TEST_ASSERT_EQUAL(0, recording_open_since(config.camera_uuid));
}

static void test_history_is_counted_once(void) {
    const char *sql = "INSERT INTO recordings(stream_name,camera_uuid,file_path,start_time,"
        "end_time,size_bytes,is_complete,protected) SELECT name,camera_uuid,"
        "'/historical/fixture.mp4',1,61,1000000,1,1 FROM streams WHERE name='a'";
    sqlite3 *db = get_db_handle();
    TEST_ASSERT_EQUAL_INT(SQLITE_OK, sqlite3_exec(db, sql, NULL, NULL, NULL));
    TEST_ASSERT_EQUAL_INT(SQLITE_OK, sqlite3_exec(db, sql, NULL, NULL, NULL));
    AVIOContext *io = NULL;
    g_config.max_storage_size = 9000000;
    TEST_ASSERT_LESS_THAN(0, recording_file_open_stream(&io, first, "a", 60));
    expect_status("a", "server_limit");
    g_config.max_storage_size = 9500000;
    offset += 6;
    TEST_ASSERT_EQUAL_INT(0, recording_file_open_stream(&io, first, "a", 60));
    TEST_ASSERT_EQUAL_INT(0, recording_file_close(&io));
    TEST_ASSERT_EQUAL_INT(SQLITE_OK, sqlite3_exec(db, "DELETE FROM recordings", NULL, NULL, NULL));
}

typedef struct {
    const char *name;
    const char *path;
    AVIOContext *io;
    int result;
} contender_t;

static void *compete(void *arg) {
    contender_t *writer = arg;
    writer->result = recording_file_open_stream(&writer->io, writer->path, writer->name, 60);
    return NULL;
}

static void test_concurrent_admission(void) {
    contender_t writers[] = {{.name="a", .path=first}, {.name="b", .path=second}};
    pthread_t threads[2];
    g_config.max_storage_size = 10000000;
    for (int i = 0; i < 2; i++)
        TEST_ASSERT_EQUAL_INT(0, pthread_create(&threads[i], NULL, compete, &writers[i]));
    for (int i = 0; i < 2; i++)
        TEST_ASSERT_EQUAL_INT(0, pthread_join(threads[i], NULL));
    TEST_ASSERT_EQUAL_INT(1, (writers[0].result == 0) + (writers[1].result == 0));
    for (int i = 0; i < 2; i++)
        TEST_ASSERT_EQUAL_INT(0, recording_file_close(&writers[i].io));
}

static int events(const char *kind) {
    sqlite3_stmt *stmt = NULL;
    TEST_ASSERT_EQUAL_INT(SQLITE_OK, sqlite3_prepare_v2(get_db_handle(),
        "SELECT count(*) FROM recording_events WHERE event=?", -1, &stmt, NULL));
    sqlite3_bind_text(stmt, 1, kind, -1, SQLITE_STATIC);
    TEST_ASSERT_EQUAL_INT(SQLITE_ROW, sqlite3_step(stmt));
    int count = sqlite3_column_int(stmt, 0);
    sqlite3_finalize(stmt);
    return count;
}

static void test_write_failure_and_recovery_events(void) {
    AVIOContext *io = NULL;
    int pauses = events("paused");
    int recoveries = events("recovered");
    TEST_ASSERT_EQUAL_INT(0, recording_file_open_stream(&io, first, "a", 60));
    write_error = EIO;
    recording_file_video_packet(io);
    avio_write(io, media, sizeof(media));
    TEST_ASSERT_EQUAL_INT(AVERROR(EIO), recording_file_close(&io));
    write_error = 0;
    expect_status("a", "write_failed");
    TEST_ASSERT_EQUAL_INT(pauses + 1, events("paused"));
    TEST_ASSERT_LESS_THAN(0, recording_file_open_stream(&io, second, "a", 60));
    TEST_ASSERT_EQUAL_INT(pauses + 1, events("paused"));
    offset += 6;
    TEST_ASSERT_EQUAL_INT(0, recording_file_open_stream(&io, second, "a", 60));
    TEST_ASSERT_EQUAL_INT(recoveries, events("recovered"));
    recording_file_video_packet(io);
    avio_write(io, media, sizeof(media));
    TEST_ASSERT_EQUAL_INT(0, recording_file_close(&io));
    TEST_ASSERT_EQUAL_INT(recoveries + 1, events("recovered"));
}

// Every interruption keeps its first cause, and is closed by what ended it.
static void test_gap_history(void) {
    TEST_ASSERT_EQUAL_INT(SQLITE_OK, sqlite3_exec(get_db_handle(), "DELETE FROM recording_events;"
        "INSERT INTO recording_events SELECT NULL,camera_uuid,100,'paused','camera_limit',100,0,90 FROM streams WHERE name='a';"
        "INSERT INTO recording_events SELECT NULL,camera_uuid,150,'paused','disk_full',100,0,90 FROM streams WHERE name='a';"
        "INSERT INTO recording_events SELECT NULL,camera_uuid,200,'recovered','',100,200,200 FROM streams WHERE name='a';"
        "INSERT INTO recording_events SELECT NULL,camera_uuid,300,'paused','server_limit',300,0,290 FROM streams WHERE name='b';"
        "INSERT INTO recording_events SELECT NULL,camera_uuid,400,'idle','',300,400,290 FROM streams WHERE name='b';"
        "INSERT INTO recording_events SELECT NULL,camera_uuid,50,'paused','write_failed',50,0,40 FROM streams WHERE name='small';"
        "INSERT INTO recording_events SELECT NULL,camera_uuid,60,'paused','disk_full',50,0,40 FROM streams WHERE name='small';",
        NULL, NULL, NULL));
    cJSON *gaps = cJSON_CreateArray();
    TEST_ASSERT_EQUAL_INT(0, recording_gaps_json(gaps, 10));
    char *text = cJSON_PrintUnformatted(gaps);
    TEST_ASSERT_EQUAL_STRING(
        "[{\"camera\":\"small\",\"started_at\":50,\"ended_at\":0,\"reason\":\"disk_full\",\"recovered\":false},"
        "{\"camera\":\"b\",\"started_at\":300,\"ended_at\":400,\"reason\":\"server_limit\",\"recovered\":false},"
        "{\"camera\":\"a\",\"started_at\":100,\"ended_at\":200,\"reason\":\"camera_limit\",\"recovered\":true}]", text);
    free(text);
    cJSON_Delete(gaps);
}

static const char *marker_path(const char *dir) {
    static char path[256];
    snprintf(path, sizeof(path), "%s/.lightnvr-volume", dir);
    return path;
}

static bool marked(const char *dir) {
    return !access(marker_path(dir), F_OK);
}

static void unmark(const char *dir) {
    TEST_ASSERT_EQUAL_INT(0, unlink(marker_path(dir)));
}

static void write_mark(const char *dir, const char *text) {
    FILE *file = fopen(marker_path(dir), "w");
    TEST_ASSERT_NOT_NULL(file);
    fputs(text, file);
    TEST_ASSERT_EQUAL_INT(0, fclose(file));
}

static void read_mark(const char *dir, char text[64]) {
    FILE *file = fopen(marker_path(dir), "r");
    TEST_ASSERT_NOT_NULL(file);
    text[fread(text, 1, 63, file)] = 0;
    fclose(file);
}

static void volume_sql(const char *format, const char *path) {
    char *sql = sqlite3_mprintf(format, path);
    int rc = sqlite3_exec(get_db_handle(), sql, NULL, NULL, NULL);
    sqlite3_free(sql);
    TEST_ASSERT_EQUAL_INT(SQLITE_OK, rc);
}

// New device and inode numbers, as after remounting a share.
#define REMOUNT "UPDATE recording_volumes SET device=device+1,inode=inode+1 WHERE root=%Q"

static void test_remounted_volume_is_recognised(void) {
    char path[160], text[64], again[64];
    snprintf(path, sizeof(path), "%s-share", root);
    TEST_ASSERT_EQUAL_INT(0, mkdir(path, 0700));
    TEST_ASSERT_TRUE(recording_volume_valid(path, false));
    read_mark(path, text);
    volume_sql(REMOUNT, path);
    TEST_ASSERT_NULL(recording_volume_check(path, 6, 60));
    TEST_ASSERT_TRUE(recording_volume_valid(path, false));

    // The new numbers were saved, so a lost marker is restored unchanged.
    unmark(path);
    TEST_ASSERT_TRUE(recording_volume_valid(path, false));
    read_mark(path, again);
    TEST_ASSERT_EQUAL_STRING(text, again);

    // The bare mount folder and another marked drive are both refused.
    volume_sql(REMOUNT, path);
    unmark(path);
    TEST_ASSERT_FALSE(recording_volume_valid(path, false));
    TEST_ASSERT_FALSE(marked(path));
    write_mark(path, "11111111-1111-4111-8111-111111111111");
    TEST_ASSERT_EQUAL_STRING("wrong_volume", recording_volume_check(path, 6, 60));
    TEST_ASSERT_FALSE(recording_volume_valid(path, false));
    write_mark(path, text);
    TEST_ASSERT_TRUE(recording_volume_valid(path, false));
    unmark(path);
    TEST_ASSERT_EQUAL_INT(0, rmdir(path));
}

static void test_volume_saved_before_markers(void) {
    char path[160];
    snprintf(path, sizeof(path), "%s-legacy", root);
    TEST_ASSERT_EQUAL_INT(0, mkdir(path, 0700));
    TEST_ASSERT_TRUE(recording_volume_valid(path, false));
    unmark(path);
    volume_sql("UPDATE recording_volumes SET marker='' WHERE root=%Q", path);
    TEST_ASSERT_TRUE(recording_volume_valid(path, false));
    TEST_ASSERT_TRUE(marked(path));
    volume_sql(REMOUNT, path);
    TEST_ASSERT_TRUE(recording_volume_valid(path, false));

    // Never marked and no longer the same directory.
    unmark(path);
    volume_sql("UPDATE recording_volumes SET marker='',device=device+1 WHERE root=%Q", path);
    TEST_ASSERT_FALSE(recording_volume_valid(path, false));
    TEST_ASSERT_FALSE(marked(path));
    TEST_ASSERT_EQUAL_INT(0, rmdir(path));
}

static void test_recording_resumes_after_remount(void) {
    AVIOContext *io = NULL;
    TEST_ASSERT_EQUAL_INT(0, recording_file_open_stream(&io, first, "a", 60));
    TEST_ASSERT_EQUAL_INT(0, recording_file_close(&io));
    char text[64];
    read_mark(root, text);
    volume_sql(REMOUNT, root);
    unmark(root);
    offset += 6;
    TEST_ASSERT_LESS_THAN(0, recording_file_open_stream(&io, second, "a", 60));
    expect_status("a", "storage_unavailable");
    TEST_ASSERT_EQUAL_INT(-1, access(second, F_OK));
    write_mark(root, text);
    offset += 6;
    TEST_ASSERT_EQUAL_INT(0, recording_file_open_stream(&io, second, "a", 60));
    recording_file_video_packet(io);
    avio_write(io, media, sizeof(media));
    TEST_ASSERT_EQUAL_INT(0, recording_file_close(&io));
    expect_status("a", "");
}

static void test_path_check_does_not_claim_the_volume(void) {
    char path[160], old[180];
    snprintf(path, sizeof(path), "%s-candidate", root);
    snprintf(old, sizeof(old), "%s-old", path);
    TEST_ASSERT_EQUAL_STRING("not_found", recording_volume_check(path, 6, 60));
    TEST_ASSERT_EQUAL_INT(0, mkdir(path, 0700));
    TEST_ASSERT_NULL(recording_volume_check(path, 6, 60));
    // A different directory at the same path, as when its drive is mounted.
    TEST_ASSERT_EQUAL_INT(0, rename(path, old));
    TEST_ASSERT_EQUAL_INT(0, mkdir(path, 0700));
    TEST_ASSERT_NULL(recording_volume_check(path, 6, 60));
    TEST_ASSERT_FALSE(marked(path));
    TEST_ASSERT_TRUE(recording_volume_valid(path, true));
    TEST_ASSERT_TRUE(marked(path));
    unmark(path);
    TEST_ASSERT_EQUAL_INT(0, rmdir(path));
    TEST_ASSERT_EQUAL_INT(0, rename(old, path));
    TEST_ASSERT_EQUAL_STRING("wrong_volume", recording_volume_check(path, 6, 60));
    TEST_ASSERT_EQUAL_INT(0, chmod(path, 0500));
    TEST_ASSERT_EQUAL_STRING("not_writable", recording_volume_check(path, 6, 60));
    TEST_ASSERT_EQUAL_INT(0, rmdir(path));
}

static void test_path_check_uses_draft_policy(void) {
    free_pct = 8;
    TEST_ASSERT_NULL(recording_volume_check(root, 6, 60));
    TEST_ASSERT_EQUAL_STRING("no_space", recording_volume_check(root, 7, 60));
    TEST_ASSERT_EQUAL_STRING("no_space", recording_volume_check(root, 6, 3600));
}

static void test_missing_and_replaced_directory(void) {
    char old[128];
    snprintf(old, sizeof(old), "%s-old", root);
    TEST_ASSERT_TRUE(recording_volume_valid(root, true));
    TEST_ASSERT_EQUAL_INT(0, chmod(root, 0555));
    TEST_ASSERT_FALSE(recording_volume_valid(root, true));
    TEST_ASSERT_EQUAL_INT(0, chmod(root, 0700));
    TEST_ASSERT_EQUAL_INT(0, rename(root, old));
    TEST_ASSERT_FALSE(recording_volume_valid(root, false));
    TEST_ASSERT_EQUAL_INT(0, mkdir(root, 0700));
    TEST_ASSERT_FALSE(recording_volume_valid(root, false));
    TEST_ASSERT_EQUAL_INT(0, rmdir(root));
    TEST_ASSERT_EQUAL_INT(0, rename(old, root));
    TEST_ASSERT_TRUE(recording_volume_valid(root, true));
}

// The smallest server limit that admits one more segment, with nothing recorded.
// It moves if any reservation or closed file is left in the totals.
static void expect_empty_totals(void) {
    const uint64_t next = 256 * 1024 + 60ULL * 128 * 1024;
    offset += 6;
    TEST_ASSERT_NULL(recording_quota_pause_estimate("none", 0, next, 0, 0, 60));
    TEST_ASSERT_EQUAL_STRING("server_limit",
        recording_quota_pause_estimate("none", 0, next - 1, 0, 0, 60));
}

// Growth past the first reservation is taken in steps. The last step must not
// cost footage that still fits the limit.
static void test_growth_stops_at_the_exact_limit(void) {
    const uint64_t limit = 3 * 1024 * 1024;
    AVIOContext *io = NULL;
    g_config.max_storage_size = limit;
    TEST_ASSERT_EQUAL_INT(0, recording_file_open_stream(&io, first, "b", 1));
    recording_file_video_packet(io);
    int packets = 0;
    while (recording_file_admit_packet(io, sizeof(media)) == 0) {
        avio_write(io, media, sizeof(media));
        avio_flush(io);
        packets++;
    }
    TEST_ASSERT_EQUAL_INT((limit - 256 * 1024) / sizeof(media), packets);
    expect_status("b", "server_limit");
    recording_file_finish(io);
    TEST_ASSERT_EQUAL_INT(0, recording_file_close(&io));
    expect_empty_totals();
}

static void *churn(void *arg) {
    contender_t *writer = arg;
    for (int i = 0; i < 40; i++) {
        AVIOContext *io = NULL;
        if (recording_file_open_stream(&io, writer->path, writer->name, 1)) continue;
        recording_file_video_packet(io);
        for (int j = 0; j < 50 && !recording_file_admit_packet(io, sizeof(media)); j++)
            avio_write(io, media, sizeof(media));
        recording_file_finish(io);
        if (recording_file_close(&io)) writer->result = 1;
        unlink(writer->path);
    }
    return NULL;
}

// Extension, usage scans and closes from two cameras at once.
static void test_concurrent_growth_keeps_totals(void) {
    contender_t writers[] = {{.name="a", .path=first}, {.name="b", .path=second}};
    pthread_t threads[2];
    g_config.max_storage_size = 1ULL << 40;
    for (int i = 0; i < 2; i++)
        TEST_ASSERT_EQUAL_INT(0, pthread_create(&threads[i], NULL, churn, &writers[i]));
    for (int i = 0; i < 2; i++) {
        TEST_ASSERT_EQUAL_INT(0, pthread_join(threads[i], NULL));
        TEST_ASSERT_EQUAL_INT(0, writers[i].result);
    }
    expect_empty_totals();
}

static _Thread_local bool stall_scan;
static sem_t scanning, resume;
int __real_db_open_readonly_connection(sqlite3 **db);
int __wrap_db_open_readonly_connection(sqlite3 **db) {
    if (stall_scan) {
        stall_scan = false;
        sem_post(&scanning);
        sem_wait(&resume);
    }
    return __real_db_open_readonly_connection(db);
}

static void *open_with_slow_scan(void *unused) {
    (void)unused;
    AVIOContext *file = NULL;
    stall_scan = true;
    int result = recording_file_open_stream(&file, first, "a", 60);
    stall_scan = false;
    return (void *)(intptr_t)(result ? result : recording_file_close(&file));
}

// All files begin on the same minute, and counting a large archive takes seconds.
static void test_slow_scan_holds_up_only_one_camera(void) {
    AVIOContext *file = NULL;
    g_config.max_storage_size = 1ULL << 40;
    TEST_ASSERT_EQUAL_INT(0, recording_file_open_stream(&file, second, "b", 60));
    TEST_ASSERT_EQUAL_INT(0, recording_file_close(&file));
    unlink(second);
    offset += 60;
    sem_init(&scanning, 0, 0);
    sem_init(&resume, 0, 0);
    pthread_t thread;
    TEST_ASSERT_EQUAL_INT(0, pthread_create(&thread, NULL, open_with_slow_scan, NULL));
    sem_wait(&scanning);
    alarm(10); // Waiting for the other camera's scan would never end.
    int result = recording_file_open_stream(&file, second, "b", 60);
    alarm(0);
    sem_post(&resume);
    void *other = NULL;
    TEST_ASSERT_EQUAL_INT(0, pthread_join(thread, &other));
    TEST_ASSERT_EQUAL_INT(0, result);
    TEST_ASSERT_NULL(other);
    TEST_ASSERT_EQUAL_INT(0, recording_file_close(&file));
}

// SQLite unixepoch() uses its own clock. Age the rows alongside the wrapped writer clock.
static void advance_archive(int seconds) {
    offset += seconds;
    char *sql = sqlite3_mprintf("UPDATE recordings SET start_time=start_time-%d,"
        "end_time=end_time-%d WHERE stream_name='a'", seconds, seconds);
    int rc = sqlite3_exec(get_db_handle(), sql, NULL, NULL, NULL);
    sqlite3_free(sql);
    TEST_ASSERT_EQUAL_INT(SQLITE_OK, rc);
}

static void test_full_archive_waits_for_expiry(void) {
    const int day = 86400;
    const int bytes = 1024 * 1024;
    stream_retention_config_t policy = {.retention_days = 30, .max_storage_bytes = 20ULL * bytes};
    // Earlier tests leave a write rate that depends on timing. Start from about 128 KB/s.
    AVIOContext *io = NULL;
    TEST_ASSERT_EQUAL_INT(0, recording_file_open_stream(&io, first, "a", 60));
    recording_file_video_packet(io);
    for (int i = 0; i < 60; i++) avio_write(io, media, sizeof(media));
    offset += 15;
    TEST_ASSERT_EQUAL_INT(0, recording_file_close(&io));
    unlink(first);
    offset += 6;
    TEST_ASSERT_EQUAL_INT(0, set_stream_retention_config("a", &policy));
    int pauses = events("paused");
    int recoveries = events("recovered");
    char paths[20][128];
    time_t now = __real_time(NULL);
    for (int i = 0; i < 20; i++) {
        snprintf(paths[i], sizeof(paths[i]), "%s/day%d.mp4", root, i);
        FILE *file = fopen(paths[i], "wb");
        TEST_ASSERT_NOT_NULL(file);
        for (int j = 0; j < bytes / sizeof(media); j++) {
            TEST_ASSERT_EQUAL_INT(1, fwrite(media, sizeof(media), 1, file));
        }
        TEST_ASSERT_EQUAL_INT(0, fclose(file));
        time_t start = now - (time_t)(20 - i) * day;
        char *sql = sqlite3_mprintf("INSERT INTO recordings(stream_name,camera_uuid,file_path,"
            "start_time,end_time,size_bytes,is_complete,protected) SELECT name,camera_uuid,"
            "%Q,%lld,%lld,%d,1,%d FROM streams WHERE name='a'", paths[i],
            (long long)start, (long long)start + 60, bytes, i == 0);
        int rc = sqlite3_exec(get_db_handle(), sql, NULL, NULL, NULL);
        sqlite3_free(sql);
        TEST_ASSERT_EQUAL_INT(SQLITE_OK, rc);
    }

    TEST_ASSERT_LESS_THAN(0, recording_file_open_stream(&io, first, "a", 60));
    expect_status("a", "camera_limit");
    advance_archive(10 * day - 600);
    TEST_ASSERT_EQUAL_INT(0, apply_retention_policy());
    advance_archive(2 * day);
    TEST_ASSERT_EQUAL_INT(1, apply_retention_policy());
    TEST_ASSERT_EQUAL_INT(-1, access(paths[1], F_OK));
    TEST_ASSERT_LESS_THAN(0, recording_file_open_stream(&io, first, "a", 60));

    policy.retention_days = 0;
    TEST_ASSERT_EQUAL_INT(0, set_stream_retention_config("a", &policy));
    advance_archive(20 * day);
    TEST_ASSERT_EQUAL_INT(0, apply_retention_policy());
    TEST_ASSERT_LESS_THAN(0, recording_file_open_stream(&io, first, "a", 60));
    policy.retention_days = 30;
    TEST_ASSERT_EQUAL_INT(0, set_stream_retention_config("a", &policy));
    TEST_ASSERT_EQUAL_INT(18, apply_retention_policy());
    TEST_ASSERT_EQUAL_INT(0, access(paths[0], F_OK));
    for (int i = 1; i < 20; i++) TEST_ASSERT_EQUAL_INT(-1, access(paths[i], F_OK));
    TEST_ASSERT_EQUAL_INT(pauses + 1, events("paused"));
    TEST_ASSERT_EQUAL_INT(recoveries, events("recovered"));
    offset += 6;
    TEST_ASSERT_EQUAL_INT(0, recording_file_open_stream(&io, first, "a", 60));
    recording_file_video_packet(io);
    avio_write(io, media, sizeof(media));
    TEST_ASSERT_EQUAL_INT(0, recording_file_close(&io));
    expect_status("a", "");
    TEST_ASSERT_EQUAL_INT(recoveries + 1, events("recovered"));
    unlink(paths[0]);
}

int main(void) {
    load_default_config(&g_config);
    if (!mkdtemp(root)) return 2;
    char db[128], uuid[LIGHTNVR_UUID_STRING_SIZE];
    snprintf(db, sizeof(db), "%s/db", root);
    snprintf(first, sizeof(first), "%s/first.mp4", root);
    snprintf(second, sizeof(second), "%s/second.mp4", root);
    if (init_database_ex(db, DB_INIT_NO_BACKUP | DB_INIT_NO_CHECK) ||
        db_storage_target_bootstrap_default(root, uuid)) return 2;
    const char *names[] = {"a", "b", "small"};
    for (int i = 0; i < 3; i++) {
        stream_config_t config = {.enabled = true, .record = true};
        strcpy(config.name, names[i]);
        strcpy(config.url, "rtsp://fixture/live");
        if (i == 2) config.max_storage_bytes = 100;
        if (!add_stream_config(&config)) return 2;
    }
    recording_capacity_start(root);
    UNITY_BEGIN();
    RUN_TEST(test_independent_limits_and_inflight_bytes);
    RUN_TEST(test_pressure_and_trailer);
    RUN_TEST(test_quota_change_does_not_poison_buffered_output);
    RUN_TEST(test_camera_reduction_and_schedule_close);
    RUN_TEST(test_open_file_is_dated);
    RUN_TEST(test_history_is_counted_once);
    RUN_TEST(test_write_failure_and_recovery_events);
    RUN_TEST(test_concurrent_admission);
    RUN_TEST(test_growth_stops_at_the_exact_limit);
    RUN_TEST(test_concurrent_growth_keeps_totals);
    RUN_TEST(test_slow_scan_holds_up_only_one_camera);
    RUN_TEST(test_missing_and_replaced_directory);
    RUN_TEST(test_remounted_volume_is_recognised);
    RUN_TEST(test_volume_saved_before_markers);
    RUN_TEST(test_recording_resumes_after_remount);
    RUN_TEST(test_path_check_does_not_claim_the_volume);
    RUN_TEST(test_path_check_uses_draft_policy);
    RUN_TEST(test_gap_history);
    RUN_TEST(test_full_archive_waits_for_expiry);
    int result = UNITY_END();
    shutdown_database();
    unlink(db);
    unlink(marker_path(root));
    rmdir(root);
    free(g_config.streams);
    return result;
}
