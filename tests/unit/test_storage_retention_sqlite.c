/**
 * @file test_storage_retention_sqlite.c
 * @brief Layer 2 integration tests — retention queries against in-memory SQLite
 *
 * Uses a real SQLite database (temp file, full schema via embedded migrations)
 * to verify:
 *   - get_recordings_for_retention()      (time-based culling)
 *   - get_recordings_for_quota_enforcement() (priority-aware quota)
 *   - set_recording_protected()            (protection prevents deletion)
 *   - delete_recording_metadata()          (record gone after delete)
 *
 * The database is initialised once per process; setUp() clears the
 * recordings table so each test starts from a blank slate.
 */

#define _POSIX_C_SOURCE 200809L
#define _GNU_SOURCE

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <sqlite3.h>

#include "unity.h"
#include "utils/strings.h"
#include "database/db_core.h"
#include "database/db_recordings.h"
#include "database/db_streams.h"
#include "storage/nas_storage.h"

/* ---- test database path ---- */
#define TEST_DB_PATH "/tmp/lightnvr_unit_retention_test.db"

/* ---- helpers ---- */

/** Build a minimal, complete recording_metadata_t for insertion. */
static recording_metadata_t make_recording(const char *stream,
                                           const char *path,
                                           time_t start,
                                           const char *trigger,
                                           bool protected_flag) {
    recording_metadata_t m;
    memset(&m, 0, sizeof(m));
    safe_strcpy(m.stream_name,  stream,  sizeof(m.stream_name),  0);
    safe_strcpy(m.file_path,    path,    sizeof(m.file_path),    0);
    safe_strcpy(m.codec,        "h264",  sizeof(m.codec),        0);
    safe_strcpy(m.trigger_type, trigger, sizeof(m.trigger_type), 0);
    m.start_time         = start;
    m.end_time           = start + 60;   /* 1-minute clip */
    m.size_bytes         = 1024 * 1024;  /* 1 MB */
    m.width              = 1920;
    m.height             = 1080;
    m.fps                = 30;
    m.is_complete        = true;
    m.protected          = protected_flag;
    m.retention_override_days = -1;
    m.retention_tier     = RETENTION_TIER_STANDARD;
    m.disk_pressure_eligible = true;
    return m;
}

/** Wipe the recordings table between tests. */
static void clear_recordings(void) {
    sqlite3 *db = get_db_handle();
    sqlite3_exec(db, "DELETE FROM recordings;", NULL, NULL, NULL);
    sqlite3_exec(db, "DELETE FROM streams;", NULL, NULL, NULL);
}

static void exec_sql_or_fail(const char *sql) {
    sqlite3 *db = get_db_handle();
    char *err = NULL;
    int rc = sqlite3_exec(db, sql, NULL, NULL, &err);
    if (rc != SQLITE_OK) {
        fprintf(stderr, "SQL failed: %s\n", err ? err : "unknown");
        sqlite3_free(err);
    }
    TEST_ASSERT_EQUAL_INT(SQLITE_OK, rc);
}

/* ---- Unity boilerplate ---- */
void setUp(void)    { clear_recordings(); }
void tearDown(void) {}

/* ================================================================
 * Tests
 * ================================================================ */

void test_empty_db_returns_zero_for_retention(void) {
    recording_metadata_t out[10];
    int n = get_recordings_for_retention("cam1", 7, 14, out, 10);
    TEST_ASSERT_EQUAL_INT(0, n);
}

void test_old_recording_is_returned_by_retention(void) {
    time_t now = time(NULL);
    /* 10 days old, retention = 7 days */
    recording_metadata_t m = make_recording("cam1", "/rec/a.mp4",
                                            now - 10 * 86400,
                                            "scheduled", false);
    uint64_t id = add_recording_metadata(&m);
    TEST_ASSERT_NOT_EQUAL(0, id);

    recording_metadata_t out[10];
    int n = get_recordings_for_retention("cam1", 7, 14, out, 10);
    TEST_ASSERT_EQUAL_INT(1, n);
    TEST_ASSERT_EQUAL_STRING("cam1", out[0].stream_name);
}

void test_recent_recording_is_not_returned_by_retention(void) {
    time_t now = time(NULL);
    /* 3 days old, retention = 7 days */
    recording_metadata_t m = make_recording("cam1", "/rec/b.mp4",
                                            now - 3 * 86400,
                                            "scheduled", false);
    uint64_t id = add_recording_metadata(&m);
    TEST_ASSERT_NOT_EQUAL(0, id);

    recording_metadata_t out[10];
    int n = get_recordings_for_retention("cam1", 7, 14, out, 10);
    TEST_ASSERT_EQUAL_INT(0, n);
}

void test_protected_recording_is_never_returned(void) {
    time_t now = time(NULL);
    recording_metadata_t m = make_recording("cam1", "/rec/c.mp4",
                                            now - 10 * 86400,
                                            "scheduled", true /* protected */);
    uint64_t id = add_recording_metadata(&m);
    TEST_ASSERT_NOT_EQUAL(0, id);

    /* Mark as protected via the setter too, for belt-and-suspenders */
    set_recording_protected(id, true);

    recording_metadata_t out[10];
    int n = get_recordings_for_retention("cam1", 7, 14, out, 10);
    TEST_ASSERT_EQUAL_INT(0, n);
}

void test_detection_recording_uses_camera_retention(void) {
    time_t now = time(NULL);
    recording_metadata_t m = make_recording("cam1", "/rec/d.mp4",
                                            now - 10 * 86400,
                                            "detection", false);
    uint64_t id = add_recording_metadata(&m);
    TEST_ASSERT_NOT_EQUAL(0, id);

    recording_metadata_t out[10];
    TEST_ASSERT_EQUAL_INT(1, get_recordings_for_retention("cam1", 7, 14, out, 10));
}

void test_detection_recording_expired_detection_retention(void) {
    time_t now = time(NULL);
    /* 20 days old, detection retention = 14 → expired, must be returned */
    recording_metadata_t m = make_recording("cam1", "/rec/e.mp4",
                                            now - 20 * 86400,
                                            "detection", false);
    uint64_t id = add_recording_metadata(&m);
    TEST_ASSERT_NOT_EQUAL(0, id);

    recording_metadata_t out[10];
    int n = get_recordings_for_retention("cam1", 7, 14, out, 10);
    TEST_ASSERT_EQUAL_INT(1, n);
}

void test_old_incomplete_recording_is_held_by_retention(void) {
    time_t now = time(NULL);
    recording_metadata_t m = make_recording("cam1", "/rec/incomplete-old.mp4",
                                            now - 10 * 86400,
                                            "scheduled", false);
    m.is_complete = false;
    m.end_time = 0;
    uint64_t id = add_recording_metadata(&m);
    TEST_ASSERT_NOT_EQUAL(0, id);

    recording_metadata_t out[10];
    int n = get_recordings_for_retention("cam1", 7, 14, out, 10);
    TEST_ASSERT_EQUAL_INT(0, n);
}

void test_recent_incomplete_recording_is_not_returned_by_retention(void) {
    time_t now = time(NULL);
    recording_metadata_t m = make_recording("cam1", "/rec/incomplete-recent.mp4",
                                            now - 3 * 86400,
                                            "scheduled", false);
    m.is_complete = false;
    m.end_time = 0;
    uint64_t id = add_recording_metadata(&m);
    TEST_ASSERT_NOT_EQUAL(0, id);

    recording_metadata_t out[10];
    int n = get_recordings_for_retention("cam1", 7, 14, out, 10);
    TEST_ASSERT_EQUAL_INT(0, n);
}

void test_missing_stream_recordings_are_returned_for_cleanup(void) {
    time_t now = time(NULL);

    /* The schema only accepts streams with a generated camera UUID, so the
     * fixture goes through the stream API instead of a bare INSERT. */
    stream_config_t active;
    memset(&active, 0, sizeof(active));
    safe_strcpy(active.name, "cam_active", sizeof(active.name), 0);
    safe_strcpy(active.url, "rtsp://camera/stream", sizeof(active.url), 0);
    safe_strcpy(active.codec, "h264", sizeof(active.codec), 0);
    active.enabled = true;
    TEST_ASSERT_NOT_EQUAL(0, add_stream_config(&active));
    TEST_ASSERT_EQUAL_INT(0, get_stream_config_by_name("cam_active", &active));
    TEST_ASSERT_TRUE(active.camera_uuid[0] != '\0');

    recording_metadata_t keep = make_recording("cam_active", "/rec/active.mp4",
                                               now - 2 * 86400, "scheduled", false);
    add_recording_metadata(&keep);

    recording_metadata_t stale = make_recording("cam_removed", "/rec/removed.mp4",
                                                now - 2 * 86400, "scheduled", false);
    add_recording_metadata(&stale);

    recording_metadata_t protected_stale = make_recording("cam_removed", "/rec/protected-removed.mp4",
                                                          now - 2 * 86400, "scheduled", true);
    uint64_t protected_id = add_recording_metadata(&protected_stale);
    TEST_ASSERT_EQUAL_INT(0, set_recording_protected(protected_id, true));

    recording_metadata_t old_incomplete_stale = make_recording("cam_removed", "/rec/old-incomplete-removed.mp4",
                                                               now - 10 * 86400, "scheduled", false);
    old_incomplete_stale.is_complete = false;
    old_incomplete_stale.end_time = 0;
    add_recording_metadata(&old_incomplete_stale);

    recording_metadata_t recent_incomplete_stale = make_recording("cam_removed", "/rec/recent-incomplete-removed.mp4",
                                                                  now - 2 * 86400, "scheduled", false);
    recent_incomplete_stale.is_complete = false;
    recent_incomplete_stale.end_time = 0;
    add_recording_metadata(&recent_incomplete_stale);

    /* Recorded before cam_active was renamed: the old name matches no stream,
     * but the capture-time camera UUID still does, so it has an owner. */
    recording_metadata_t renamed = make_recording("cam_before_rename", "/rec/renamed.mp4",
                                                  now - 3 * 86400, "scheduled", false);
    safe_strcpy(renamed.camera_uuid, active.camera_uuid, sizeof(renamed.camera_uuid), 0);
    TEST_ASSERT_NOT_EQUAL(0, add_recording_metadata(&renamed));
    exec_sql_or_fail("UPDATE recordings SET stream_name='cam_before_rename' "
                     "WHERE file_path='/rec/renamed.mp4';");

    /* NAS backup copies are outside local retention altogether. */
    recording_metadata_t nas_copy = make_recording("cam_removed",
                                                   NAS_BACKUP_DIR "/cam_removed/copy.mp4",
                                                   now - 4 * 86400, "scheduled", false);
    TEST_ASSERT_NOT_EQUAL(0, add_recording_metadata(&nas_copy));

    recording_metadata_t out[10];
    int n = get_recordings_for_missing_streams(out, 10, 7);
    TEST_ASSERT_EQUAL_INT(2, n);
    TEST_ASSERT_EQUAL_STRING("cam_removed", out[0].stream_name);
    TEST_ASSERT_EQUAL_STRING("/rec/old-incomplete-removed.mp4", out[0].file_path);
    TEST_ASSERT_EQUAL_STRING("/rec/removed.mp4", out[1].file_path);
}

void test_quota_enforcement_returns_oldest_first(void) {
    time_t now = time(NULL);
    /* Insert three recordings at different ages */
    recording_metadata_t new_rec  = make_recording("cam2", "/rec/new.mp4",  now - 1 * 86400, "scheduled", false);
    recording_metadata_t mid_rec  = make_recording("cam2", "/rec/mid.mp4",  now - 5 * 86400, "scheduled", false);
    recording_metadata_t old_rec  = make_recording("cam2", "/rec/old.mp4",  now - 9 * 86400, "scheduled", false);
    add_recording_metadata(&new_rec);
    add_recording_metadata(&mid_rec);
    add_recording_metadata(&old_rec);

    recording_metadata_t out[10];
    int n = get_recordings_for_quota_enforcement("cam2", out, 10);
    TEST_ASSERT_EQUAL_INT(3, n);
    /* Oldest must come first */
    TEST_ASSERT_EQUAL_STRING("/rec/old.mp4", out[0].file_path);
}

void test_quota_enforcement_deprioritizes_overrides_and_detection(void) {
    time_t now = time(NULL);

    recording_metadata_t critical = make_recording("cam2b", "/rec/quota-critical.mp4",
                                                   now - 50 * 86400, "scheduled", false);
    uint64_t critical_id = add_recording_metadata(&critical);
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_tier(critical_id, RETENTION_TIER_CRITICAL));

    recording_metadata_t standard_sched = make_recording("cam2b", "/rec/quota-standard-scheduled.mp4",
                                                         now - 20 * 86400, "scheduled", false);
    uint64_t standard_sched_id = add_recording_metadata(&standard_sched);
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_tier(standard_sched_id, RETENTION_TIER_STANDARD));

    recording_metadata_t standard_detect = make_recording("cam2b", "/rec/quota-standard-detection.mp4",
                                                          now - 30 * 86400, "detection", false);
    uint64_t standard_detect_id = add_recording_metadata(&standard_detect);
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_tier(standard_detect_id, RETENTION_TIER_STANDARD));

    recording_metadata_t standard_override = make_recording("cam2b", "/rec/quota-standard-override.mp4",
                                                            now - 40 * 86400, "scheduled", false);
    uint64_t standard_override_id = add_recording_metadata(&standard_override);
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_tier(standard_override_id, RETENTION_TIER_STANDARD));
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_override(standard_override_id, 45));

    recording_metadata_t ephemeral = make_recording("cam2b", "/rec/quota-ephemeral.mp4",
                                                    now - 5 * 86400, "detection", false);
    uint64_t ephemeral_id = add_recording_metadata(&ephemeral);
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_tier(ephemeral_id, RETENTION_TIER_EPHEMERAL));

    recording_metadata_t out[10];
    int n = get_recordings_for_quota_enforcement("cam2b", out, 10);
    TEST_ASSERT_EQUAL_INT(5, n);
    TEST_ASSERT_EQUAL_STRING("/rec/quota-ephemeral.mp4", out[0].file_path);
    TEST_ASSERT_EQUAL_STRING("/rec/quota-standard-scheduled.mp4", out[1].file_path);
    TEST_ASSERT_EQUAL_STRING("/rec/quota-standard-detection.mp4", out[2].file_path);
    TEST_ASSERT_EQUAL_STRING("/rec/quota-standard-override.mp4", out[3].file_path);
    TEST_ASSERT_EQUAL_STRING("/rec/quota-critical.mp4", out[4].file_path);
}

void test_tiered_retention_uses_only_age(void) {
    time_t now = time(NULL);
    const double multipliers[4] = {3.0, 2.0, 1.0, 0.25};

    recording_metadata_t critical = make_recording("cam3", "/rec/tier-critical.mp4",
                                                   now - 40 * 86400, "scheduled", false);
    critical.retention_tier = RETENTION_TIER_CRITICAL;
    add_recording_metadata(&critical);

    recording_metadata_t important = make_recording("cam3", "/rec/tier-important.mp4",
                                                    now - 25 * 86400, "scheduled", false);
    important.retention_tier = RETENTION_TIER_IMPORTANT;
    add_recording_metadata(&important);

    recording_metadata_t standard = make_recording("cam3", "/rec/tier-standard.mp4",
                                                   now - 12 * 86400, "scheduled", false);
    standard.retention_tier = RETENTION_TIER_STANDARD;
    add_recording_metadata(&standard);

    recording_metadata_t ephemeral = make_recording("cam3", "/rec/tier-ephemeral.mp4",
                                                    now - 3 * 86400, "scheduled", false);
    ephemeral.retention_tier = RETENTION_TIER_EPHEMERAL;
    add_recording_metadata(&ephemeral);

    recording_metadata_t out[10];
    int n = get_recordings_for_tiered_retention("cam3", 10, multipliers, out, 10);
    TEST_ASSERT_EQUAL_INT(3, n);
    TEST_ASSERT_EQUAL_STRING("/rec/tier-critical.mp4", out[0].file_path);
    TEST_ASSERT_EQUAL_STRING("/rec/tier-important.mp4", out[1].file_path);
    TEST_ASSERT_EQUAL_STRING("/rec/tier-standard.mp4", out[2].file_path);
}

void test_tiered_retention_respects_retention_override_days(void) {
    time_t now = time(NULL);
    const double multipliers[4] = {3.0, 2.0, 1.0, 0.25};

    recording_metadata_t keep = make_recording("cam4", "/rec/override-keep.mp4",
                                               now - 20 * 86400, "scheduled", false);
    uint64_t keep_id = add_recording_metadata(&keep);
    TEST_ASSERT_NOT_EQUAL(0, keep_id);
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_override(keep_id, 30));

    recording_metadata_t delete_me = make_recording("cam4", "/rec/override-delete.mp4",
                                                    now - 21 * 86400, "scheduled", false);
    uint64_t delete_id = add_recording_metadata(&delete_me);
    TEST_ASSERT_NOT_EQUAL(0, delete_id);
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_override(delete_id, 5));

    recording_metadata_t plain = make_recording("cam4", "/rec/no-override.mp4",
                                                now - 22 * 86400, "scheduled", false);
    add_recording_metadata(&plain);

    recording_metadata_t out[10];
    int n = get_recordings_for_tiered_retention("cam4", 7, multipliers, out, 10);
    TEST_ASSERT_EQUAL_INT(2, n);
    TEST_ASSERT_EQUAL_STRING("/rec/no-override.mp4", out[0].file_path);
    TEST_ASSERT_EQUAL_STRING("/rec/override-delete.mp4", out[1].file_path);
}

void test_tiered_retention_with_null_stream_name_includes_all_streams(void) {
    time_t now = time(NULL);
    const double multipliers[4] = {3.0, 2.0, 1.0, 0.25};

    recording_metadata_t cam_a = make_recording("camA", "/rec/global-a.mp4",
                                                now - 15 * 86400, "scheduled", false);
    add_recording_metadata(&cam_a);

    recording_metadata_t cam_b = make_recording("camB", "/rec/global-b.mp4",
                                                now - 16 * 86400, "scheduled", false);
    add_recording_metadata(&cam_b);

    recording_metadata_t out[10];
    int n = get_recordings_for_tiered_retention(NULL, 7, multipliers, out, 10);
    TEST_ASSERT_EQUAL_INT(2, n);
    TEST_ASSERT_EQUAL_STRING("/rec/global-b.mp4", out[0].file_path);
    TEST_ASSERT_EQUAL_STRING("/rec/global-a.mp4", out[1].file_path);
}

void test_pressure_cleanup_filters_and_orders_candidates(void) {
    time_t now = time(NULL);

    recording_metadata_t critical = make_recording("cam5", "/rec/pressure-critical.mp4",
                                                   now - 50 * 86400, "scheduled", false);
    uint64_t critical_id = add_recording_metadata(&critical);
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_tier(critical_id, RETENTION_TIER_CRITICAL));

    recording_metadata_t important = make_recording("cam5", "/rec/pressure-important.mp4",
                                                    now - 40 * 86400, "scheduled", false);
    uint64_t important_id = add_recording_metadata(&important);
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_tier(important_id, RETENTION_TIER_IMPORTANT));

    recording_metadata_t standard = make_recording("cam5", "/rec/pressure-standard.mp4",
                                                   now - 30 * 86400, "scheduled", false);
    uint64_t standard_id = add_recording_metadata(&standard);
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_tier(standard_id, RETENTION_TIER_STANDARD));

    recording_metadata_t eph_old = make_recording("cam5", "/rec/pressure-eph-old.mp4",
                                                  now - 20 * 86400, "scheduled", false);
    uint64_t eph_old_id = add_recording_metadata(&eph_old);
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_tier(eph_old_id, RETENTION_TIER_EPHEMERAL));

    recording_metadata_t eph_new = make_recording("cam5", "/rec/pressure-eph-new.mp4",
                                                  now - 10 * 86400, "scheduled", false);
    uint64_t eph_new_id = add_recording_metadata(&eph_new);
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_tier(eph_new_id, RETENTION_TIER_EPHEMERAL));

    recording_metadata_t protected_eph = make_recording("cam5", "/rec/pressure-protected.mp4",
                                                        now - 25 * 86400, "scheduled", true);
    uint64_t protected_id = add_recording_metadata(&protected_eph);
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_tier(protected_id, RETENTION_TIER_EPHEMERAL));
    TEST_ASSERT_EQUAL_INT(0, set_recording_protected(protected_id, true));

    recording_metadata_t ineligible_eph = make_recording("cam5", "/rec/pressure-ineligible.mp4",
                                                         now - 24 * 86400, "scheduled", false);
    uint64_t ineligible_id = add_recording_metadata(&ineligible_eph);
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_tier(ineligible_id, RETENTION_TIER_EPHEMERAL));
    TEST_ASSERT_EQUAL_INT(0, set_recording_disk_pressure_eligible(ineligible_id, false));

    recording_metadata_t incomplete_eph = make_recording("cam5", "/rec/pressure-incomplete.mp4",
                                                         now - 23 * 86400, "scheduled", false);
    incomplete_eph.is_complete = false;
    incomplete_eph.end_time = 0;
    incomplete_eph.retention_tier = RETENTION_TIER_EPHEMERAL;
    add_recording_metadata(&incomplete_eph);

    recording_metadata_t out[10];
    int n = get_recordings_for_pressure_cleanup(out, 10);
    TEST_ASSERT_EQUAL_INT(5, n);
    TEST_ASSERT_EQUAL_STRING("/rec/pressure-eph-old.mp4", out[0].file_path);
    TEST_ASSERT_EQUAL_STRING("/rec/pressure-eph-new.mp4", out[1].file_path);
    TEST_ASSERT_EQUAL_STRING("/rec/pressure-standard.mp4", out[2].file_path);
    TEST_ASSERT_EQUAL_STRING("/rec/pressure-important.mp4", out[3].file_path);
    TEST_ASSERT_EQUAL_STRING("/rec/pressure-critical.mp4", out[4].file_path);

    n = get_recordings_for_pressure_cleanup(out, 3);
    TEST_ASSERT_EQUAL_INT(3, n);
    TEST_ASSERT_EQUAL_STRING("/rec/pressure-eph-old.mp4", out[0].file_path);
    TEST_ASSERT_EQUAL_STRING("/rec/pressure-eph-new.mp4", out[1].file_path);
    TEST_ASSERT_EQUAL_STRING("/rec/pressure-standard.mp4", out[2].file_path);
}

void test_pressure_cleanup_deprioritizes_overrides_and_detection_within_tier(void) {
    time_t now = time(NULL);

    recording_metadata_t standard_sched = make_recording("cam6", "/rec/pressure-std-scheduled.mp4",
                                                         now - 15 * 86400, "scheduled", false);
    uint64_t standard_sched_id = add_recording_metadata(&standard_sched);
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_tier(standard_sched_id, RETENTION_TIER_STANDARD));

    recording_metadata_t standard_detect = make_recording("cam6", "/rec/pressure-std-detection.mp4",
                                                          now - 30 * 86400, "detection", false);
    uint64_t standard_detect_id = add_recording_metadata(&standard_detect);
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_tier(standard_detect_id, RETENTION_TIER_STANDARD));

    recording_metadata_t standard_override = make_recording("cam6", "/rec/pressure-std-override.mp4",
                                                            now - 40 * 86400, "scheduled", false);
    uint64_t standard_override_id = add_recording_metadata(&standard_override);
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_tier(standard_override_id, RETENTION_TIER_STANDARD));
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_override(standard_override_id, 45));

    recording_metadata_t important = make_recording("cam6", "/rec/pressure-important.mp4",
                                                    now - 50 * 86400, "scheduled", false);
    uint64_t important_id = add_recording_metadata(&important);
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_tier(important_id, RETENTION_TIER_IMPORTANT));

    recording_metadata_t out[10];
    int n = get_recordings_for_pressure_cleanup(out, 10);
    TEST_ASSERT_EQUAL_INT(4, n);
    TEST_ASSERT_EQUAL_STRING("/rec/pressure-std-scheduled.mp4", out[0].file_path);
    TEST_ASSERT_EQUAL_STRING("/rec/pressure-std-detection.mp4", out[1].file_path);
    TEST_ASSERT_EQUAL_STRING("/rec/pressure-std-override.mp4", out[2].file_path);
    TEST_ASSERT_EQUAL_STRING("/rec/pressure-important.mp4", out[3].file_path);
}

void test_pressure_cleanup_is_scoped_to_storage_target(void) {
    const char *target_a = "11111111-1111-4111-8111-111111111111";
    const char *target_b = "22222222-2222-4222-8222-222222222222";
    sqlite3 *db = get_db_handle();
    TEST_ASSERT_EQUAL_INT(SQLITE_OK, sqlite3_exec(
        db,
        "INSERT OR IGNORE INTO storage_targets"
        "(uuid,name,target_type,root_path,enabled,is_default,storage_class,"
        "high_watermark_pct,low_watermark_pct) VALUES"
        "('11111111-1111-4111-8111-111111111111','Target A','filesystem',"
        "'/tmp/pressure-a',1,0,'hot',90,80),"
        "('22222222-2222-4222-8222-222222222222','Target B','filesystem',"
        "'/tmp/pressure-b',1,0,'hot',90,80);",
        NULL, NULL, NULL));

    recording_metadata_t a = make_recording(
        "cam-target-a", "/tmp/pressure-a/a.mp4", time(NULL) - 200,
        "scheduled", false);
    recording_metadata_t b = make_recording(
        "cam-target-b", "/tmp/pressure-b/b.mp4", time(NULL) - 300,
        "scheduled", false);
    uint64_t a_id = add_recording_metadata(&a);
    uint64_t b_id = add_recording_metadata(&b);
    TEST_ASSERT_NOT_EQUAL(0, a_id);
    TEST_ASSERT_NOT_EQUAL(0, b_id);

    sqlite3_stmt *statement = NULL;
    TEST_ASSERT_EQUAL_INT(SQLITE_OK, sqlite3_prepare_v2(
        db, "UPDATE recordings SET storage_target_uuid=? WHERE id=?;",
        -1, &statement, NULL));
    sqlite3_bind_text(statement, 1, target_a, -1, SQLITE_TRANSIENT);
    sqlite3_bind_int64(statement, 2, (sqlite3_int64)a_id);
    TEST_ASSERT_EQUAL_INT(SQLITE_DONE, sqlite3_step(statement));
    sqlite3_reset(statement);
    sqlite3_clear_bindings(statement);
    sqlite3_bind_text(statement, 1, target_b, -1, SQLITE_TRANSIENT);
    sqlite3_bind_int64(statement, 2, (sqlite3_int64)b_id);
    TEST_ASSERT_EQUAL_INT(SQLITE_DONE, sqlite3_step(statement));
    sqlite3_finalize(statement);

    recording_metadata_t out[4];
    int count = get_recordings_for_pressure_cleanup_target(
        target_a, out, 4);
    TEST_ASSERT_EQUAL_INT(1, count);
    TEST_ASSERT_EQUAL_UINT64(a_id, out[0].id);
    TEST_ASSERT_EQUAL_STRING(target_a, out[0].storage_target_uuid);

    count = get_recordings_for_pressure_cleanup_target(target_b, out, 4);
    TEST_ASSERT_EQUAL_INT(1, count);
    TEST_ASSERT_EQUAL_UINT64(b_id, out[0].id);
}

void test_delete_recording_removes_it(void) {
    time_t now = time(NULL);
    recording_metadata_t m = make_recording("cam1", "/rec/del.mp4",
                                            now - 10 * 86400,
                                            "scheduled", false);
    uint64_t id = add_recording_metadata(&m);
    TEST_ASSERT_NOT_EQUAL(0, id);

    /* Verify it exists */
    recording_metadata_t out[10];
    int before = get_recordings_for_retention("cam1", 7, 14, out, 10);
    TEST_ASSERT_EQUAL_INT(1, before);

    /* Delete it */
    int rc = delete_recording_metadata(id);
    TEST_ASSERT_EQUAL_INT(0, rc);

    /* Verify it's gone */
    int after = get_recordings_for_retention("cam1", 7, 14, out, 10);
    TEST_ASSERT_EQUAL_INT(0, after);
}

/* ================================================================
 * main — init DB once, run all tests, shutdown DB
 * ================================================================ */

void test_verified_end_and_longest_hold(void) {
    time_t now = time(NULL);
    recording_metadata_t clip = make_recording("cam", "/rec/boundary.mp4",
                                              now - 86400 - 120, "scheduled", false);
    clip.end_time = now - 86400 + 60;
    uint64_t id = add_recording_metadata(&clip);
    recording_metadata_t out[2];
    TEST_ASSERT_EQUAL_INT(0, get_recordings_for_retention("cam", 1, 1, out, 2));
    TEST_ASSERT_EQUAL_INT(0, update_recording_metadata(id, now - 86400, 123, true));
    TEST_ASSERT_EQUAL_INT(1, get_recordings_for_retention("cam", 1, 1, out, 2));
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_override(id, 2));
    TEST_ASSERT_EQUAL_INT(0, get_recordings_for_retention("cam", 1, 1, out, 2));
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_override(id, 1));
    TEST_ASSERT_EQUAL_INT(0, get_recordings_for_retention("cam", 2, 1, out, 2));
    TEST_ASSERT_EQUAL_INT(0, get_recordings_for_retention("cam", 0, 1, out, 2));
    TEST_ASSERT_EQUAL_INT(0, set_recording_retention_override(id, 0));
    TEST_ASSERT_EQUAL_INT(0, get_recordings_for_retention("cam", 1, 1, out, 2));
}

int main(void) {
    /* Remove stale test DB from a previous run */
    unlink(TEST_DB_PATH);

    if (init_database(TEST_DB_PATH) != 0) {
        fprintf(stderr, "FATAL: init_database() failed\n");
        return 1;
    }

    UNITY_BEGIN();
    RUN_TEST(test_verified_end_and_longest_hold);

    RUN_TEST(test_empty_db_returns_zero_for_retention);
    RUN_TEST(test_old_recording_is_returned_by_retention);
    RUN_TEST(test_recent_recording_is_not_returned_by_retention);
    RUN_TEST(test_protected_recording_is_never_returned);
    RUN_TEST(test_detection_recording_uses_camera_retention);
    RUN_TEST(test_detection_recording_expired_detection_retention);
    RUN_TEST(test_old_incomplete_recording_is_held_by_retention);
    RUN_TEST(test_recent_incomplete_recording_is_not_returned_by_retention);
    RUN_TEST(test_missing_stream_recordings_are_returned_for_cleanup);
    RUN_TEST(test_quota_enforcement_returns_oldest_first);
    RUN_TEST(test_quota_enforcement_deprioritizes_overrides_and_detection);
    RUN_TEST(test_tiered_retention_uses_only_age);
    RUN_TEST(test_tiered_retention_respects_retention_override_days);
    RUN_TEST(test_tiered_retention_with_null_stream_name_includes_all_streams);
    RUN_TEST(test_pressure_cleanup_filters_and_orders_candidates);
    RUN_TEST(test_pressure_cleanup_deprioritizes_overrides_and_detection_within_tier);
    RUN_TEST(test_pressure_cleanup_is_scoped_to_storage_target);
    RUN_TEST(test_delete_recording_removes_it);

    int result = UNITY_END();

    shutdown_database();
    unlink(TEST_DB_PATH);

    return result;
}
