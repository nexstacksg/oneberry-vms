// SPDX-License-Identifier: GPL-3.0-or-later
#include "unity.h"
#include "database/db_core.h"
#include "database/db_streams.h"
#include "database/db_camera_observations.h"
#include "telemetry/stream_metrics.h"
#include <sqlite3.h>
#include <string.h>
#include <unistd.h>

#define TEST_DB_PATH "/tmp/lightnvr_profile_metadata_test.db"

void setUp(void) {}
void tearDown(void) { metrics_shutdown(); }

static void test_metadata_lifecycle(void) {
    stream_config_t c = {.name = "test", .url = "main", .secondary_url = "low",
        .fps = 99, .enabled = true, .streaming_enabled = true};
    TEST_ASSERT_NOT_EQUAL(0, add_stream_config(&c));
    TEST_ASSERT_EQUAL(0, get_stream_config_by_name("test", &c));
    profile_metadata_t meta;
    int64_t main_token, low_token, token;
    TEST_ASSERT_EQUAL(0, db_profile_load(c.camera_uuid, 0, &meta, &main_token));
    TEST_ASSERT_EQUAL(0, meta.observed_at);
    TEST_ASSERT_EQUAL_FLOAT(0, meta.fps);
    TEST_ASSERT_EQUAL(0, db_profile_load(c.camera_uuid, 1, &meta, &low_token));
    meta = (profile_metadata_t){.width = 640, .height = 360, .fps = 10, .codec = "h264",
                                .observed_at = 120, .measured = true};
    TEST_ASSERT_EQUAL(0, db_profile_save(c.camera_uuid, 1, &meta, low_token));
    meta.width = 1920;
    meta.fps = 25;
    TEST_ASSERT_EQUAL(0, db_profile_save(c.camera_uuid, 0, &meta, main_token));
    TEST_ASSERT_EQUAL(0, metrics_init(1));
    metrics_bind_profiles(&c);
    profile_metrics_t profiles[2];
    TEST_ASSERT_TRUE(metrics_profiles(c.camera_uuid, profiles));
    TEST_ASSERT_FALSE(metrics_profiles("another-camera", profiles));
    metrics_set_configured_fps(c.name, 99);
    metrics_record_reconnect(c.name);
    for (int source = 0; source < METRICS_SOURCE_COUNT; source++)
        metrics_record_frame_from_source(c.name, 100, true, source);
    stream_metrics_t m;
    TEST_ASSERT_EQUAL(1, metrics_snapshot_all(&m, 1));
    TEST_ASSERT_EQUAL_FLOAT(25, m.configured_fps);
    TEST_ASSERT_EQUAL(0, m.last_frame_ts);
    TEST_ASSERT_EQUAL(0, m.reconnects_total);
    TEST_ASSERT_EQUAL(640, m.profiles[1].stats.metadata.width);
    TEST_ASSERT_FALSE(m.profiles[1].advancing);
    TEST_ASSERT_TRUE(m.profiles[1].stats.metadata.measured);
    sqlite3 *db = get_db_handle();
    TEST_ASSERT_EQUAL(SQLITE_OK, sqlite3_exec(db, "UPDATE streams SET secondary_url='next'", NULL, NULL, NULL));
    TEST_ASSERT_EQUAL(0, db_profile_load(c.camera_uuid, 1, &meta, &token));
    TEST_ASSERT_EQUAL(0, meta.observed_at);
    TEST_ASSERT_NOT_EQUAL(low_token, token);
    TEST_ASSERT_EQUAL(0, db_profile_load(c.camera_uuid, 0, &meta, &token));
    TEST_ASSERT_EQUAL_INT64(main_token, token);
    TEST_ASSERT_EQUAL(1920, meta.width);
    TEST_ASSERT_EQUAL(-1, db_profile_save(c.camera_uuid, 1, &meta, low_token));
    TEST_ASSERT_EQUAL(0, delete_stream_config_internal(c.name, true));
    TEST_ASSERT_EQUAL(-1, db_profile_save(c.camera_uuid, 0, &meta, main_token));
}

int main(void) {
    unlink(TEST_DB_PATH);
    if (init_database(TEST_DB_PATH)) return 1;
    UNITY_BEGIN();
    RUN_TEST(test_metadata_lifecycle);
    int result = UNITY_END();
    shutdown_database();
    unlink(TEST_DB_PATH);
    return result;
}
