// SPDX-License-Identifier: GPL-3.0-or-later
#define _POSIX_C_SOURCE 200809L
#include "web/api_handlers_recording_preview.h"
#include "web/api_handlers.h"
#include "core/config.h"
#include "database/db_core.h"
#include "database/db_streams.h"
#include "unity.h"
#include "utils/strings.h"
#include <cjson/cJSON.h>
#include <sqlite3.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <sys/stat.h>

#define GB 1000000000ULL
static char root[] = "/tmp/lightnvr-preview-XXXXXX";

static cJSON *call(void (*handler)(const http_request_t *, http_response_t *),
                   const char *method, const char *path, const char *body, int status) {
    http_request_t request;
    http_response_t response;
    http_request_init(&request);
    http_response_init(&response);
    request.method = strcmp(method, "PUT") ? HTTP_METHOD_POST : HTTP_METHOD_PUT;
    safe_strcpy(request.method_str, method, sizeof(request.method_str), 0);
    safe_strcpy(request.path, path, sizeof(request.path), 0);
    request.body = (void *)body;
    request.body_len = strlen(body);
    handler(&request, &response);
    TEST_ASSERT_EQUAL_INT_MESSAGE(status, response.status_code, response.body ? response.body : "");
    cJSON *json = cJSON_Parse(response.body);
    TEST_ASSERT_NOT_NULL(json);
    http_response_free(&response);
    return json;
}

static cJSON *settings(const char *body) {
    return call(handle_post_recording_settings_preview, "POST",
                "/api/settings/recording/preview", body, 200);
}

static cJSON *camera(cJSON *json, const char *name) {
    cJSON *item = NULL;
    cJSON_ArrayForEach(item, cJSON_GetObjectItem(json, "cameras"))
        if (!strcmp(name, cJSON_GetStringValue(cJSON_GetObjectItem(item, "name")))) return item;
    TEST_FAIL_MESSAGE(name);
    return NULL;
}

static double number(cJSON *json, const char *key) {
    cJSON *item = cJSON_GetObjectItem(json, key);
    TEST_ASSERT_TRUE_MESSAGE(cJSON_IsNumber(item), key);
    return item->valuedouble;
}

static void sql(const char *query) {
    char *error = NULL;
    TEST_ASSERT_EQUAL_INT_MESSAGE(SQLITE_OK,
        sqlite3_exec(get_db_handle(), query, NULL, NULL, &error), error);
}

static void clip(const char *name, int days_old, uint64_t bytes, const char *extra) {
    static int serial;
    char query[640];
    snprintf(query, sizeof(query), "INSERT INTO recordings(stream_name,camera_uuid,file_path,"
        "start_time,end_time,size_bytes,is_complete,protected) SELECT name,camera_uuid,"
        "'%s/%d.mp4',unixepoch()-%d*86400-60,unixepoch()-%d*86400,%llu,1,%s FROM streams WHERE name='%s'",
        root, serial++, days_old, days_old, (unsigned long long)bytes, extra, name);
    sql(query);
}

void setUp(void) {
    g_config.retention_days = 30;
    g_config.max_storage_size = 0;
    sql("DELETE FROM recordings; UPDATE streams SET retention_days=-1,max_storage_bytes='0',record=1;"
        "UPDATE streams SET retention_days=90 WHERE name='own'");
    clip("inherits", 20, 5 * GB, "0");
    clip("inherits", 20, 7 * GB, "1");
    clip("inherits", 3, 2 * GB, "0");
    clip("own", 20, 3 * GB, "0");
}

void tearDown(void) {}

static void test_server_reduction_names_inheriting_cameras_only(void) {
    cJSON *json = settings("{\"retention_days\":14}");
    TEST_ASSERT_TRUE(cJSON_IsTrue(cJSON_GetObjectItem(json, "retention_reduced")));
    TEST_ASSERT_EQUAL_INT64(1, number(json, "eligible_recordings"));
    TEST_ASSERT_EQUAL_INT64(5 * GB, number(json, "eligible_bytes"));
    cJSON *item = camera(json, "inherits");
    TEST_ASSERT_EQUAL_INT64(30, number(item, "previous_retention_days"));
    TEST_ASSERT_EQUAL_INT64(14, number(item, "retention_days"));
    TEST_ASSERT_EQUAL_INT64(14 * GB, number(item, "used_bytes"));
    item = camera(json, "own");
    TEST_ASSERT_TRUE(cJSON_IsFalse(cJSON_GetObjectItem(item, "retention_reduced")));
    TEST_ASSERT_EQUAL_INT64(90, number(item, "retention_days"));
    TEST_ASSERT_EQUAL_INT64(17 * GB, number(cJSON_GetObjectItem(json, "usage"), "server_recordings_bytes"));
    cJSON_Delete(json);
    TEST_ASSERT_EQUAL_INT(30, g_config.retention_days);
    // Turning expiry on is a reduction. Extending or turning it off is not.
    g_config.retention_days = 0;
    json = settings("{\"retention_days\":365}");
    TEST_ASSERT_TRUE(cJSON_IsTrue(cJSON_GetObjectItem(json, "retention_reduced")));
    cJSON_Delete(json);
    g_config.retention_days = 30;
    json = settings("{\"retention_days\":0}");
    TEST_ASSERT_TRUE(cJSON_IsFalse(cJSON_GetObjectItem(json, "retention_reduced")));
    TEST_ASSERT_EQUAL_STRING("indefinite", cJSON_GetStringValue(
        cJSON_GetObjectItem(camera(json, "inherits"), "warning")));
    cJSON_Delete(json);
}

static void test_drive_usage_and_quota_are_distinct(void) {
    char path[128], query[512];
    snprintf(path, sizeof(path), "%s/actual-XXXXXX", root);
    int fd = mkstemp(path);
    TEST_ASSERT_GREATER_OR_EQUAL_INT(0, fd);
    TEST_ASSERT_EQUAL_INT(1, write(fd, "1", 1));
    struct stat st;
    TEST_ASSERT_EQUAL_INT(0, fstat(fd, &st));
    close(fd);
    snprintf(query, sizeof(query), "UPDATE recordings SET file_path='%s' WHERE id=(SELECT min(id) FROM recordings)", path);
    sql(query);
    cJSON *json = settings("{\"max_storage_bytes\":\"8000000000\"}");
    cJSON *usage = cJSON_GetObjectItem(json, "usage");
    TEST_ASSERT_EQUAL_UINT64((uint64_t)st.st_blocks * 512, (uint64_t)number(usage, "recordings_bytes"));
    TEST_ASSERT_EQUAL_UINT64(17 * GB, (uint64_t)number(usage, "server_recordings_bytes"));
    // The 7 GB protected file leaves at most 1 GB for the active writers.
    TEST_ASSERT_TRUE(number(json, "capacity_days") < 2);
    cJSON_Delete(json);
    unlink(path);
}

static void test_quota_reduction_pauses_but_expires_nothing(void) {
    cJSON *json = settings("{\"max_storage_bytes\":\"17000000000\"}");
    TEST_ASSERT_EQUAL_INT64(0, number(json, "eligible_recordings"));
    TEST_ASSERT_EQUAL_STRING("server_limit", cJSON_GetStringValue(
        cJSON_GetObjectItem(camera(json, "own"), "pauses")));
    cJSON_Delete(json);
    json = settings("{\"max_storage_bytes\":\"17000000001\"}");
    TEST_ASSERT_EQUAL_STRING("server_limit", cJSON_GetStringValue(
        cJSON_GetObjectItem(camera(json, "own"), "pauses")));
    cJSON_Delete(json);
    json = settings("{\"max_storage_bytes\":\"18000000000\"}");
    TEST_ASSERT_TRUE(cJSON_IsNull(cJSON_GetObjectItem(camera(json, "own"), "pauses")));
    cJSON_Delete(json);
}

static void test_preview_uses_draft_recording_intent(void) {
    const char *path = "/api/streams/inherits/retention/preview";
    sql("UPDATE streams SET enabled=0,record=0 WHERE name='inherits'");
    cJSON *json = call(handle_post_stream_retention_preview, "POST", path,
        "{\"enabled\":true,\"record\":true,\"max_storage_bytes\":\"14000000000\"}", 200);
    cJSON *item = camera(json, "inherits");
    TEST_ASSERT_TRUE(cJSON_IsTrue(cJSON_GetObjectItem(item, "records")));
    TEST_ASSERT_EQUAL_STRING("camera_limit", cJSON_GetStringValue(cJSON_GetObjectItem(item, "pauses")));
    cJSON_Delete(json);
    json = call(handle_post_stream_retention_preview, "POST", path,
        "{\"enabled\":true,\"record\":false,\"detection_based_recording\":true,\"max_storage_bytes\":\"14000000000\"}", 200);
    TEST_ASSERT_TRUE(cJSON_IsTrue(cJSON_GetObjectItem(camera(json, "inherits"), "records")));
    cJSON_Delete(json);
    json = call(handle_post_stream_retention_preview, "POST", path,
        "{\"enabled\":false,\"record\":true,\"max_storage_bytes\":\"14000000000\"}", 200);
    item = camera(json, "inherits");
    TEST_ASSERT_TRUE(cJSON_IsFalse(cJSON_GetObjectItem(item, "records")));
    TEST_ASSERT_TRUE(cJSON_IsNull(cJSON_GetObjectItem(item, "pauses")));
    cJSON_Delete(json);
    sql("UPDATE streams SET enabled=1 WHERE name='inherits'");
}

static void test_preview_uses_catalog_capacity_and_full_camera_name(void) {
    int previous = g_config.max_streams;
    g_config.max_streams = 1;
    cJSON *json = settings("{\"retention_days\":14}");
    g_config.max_streams = previous;
    TEST_ASSERT_EQUAL_INT(2, cJSON_GetArraySize(cJSON_GetObjectItem(json, "cameras")));
    cJSON_Delete(json);

    stream_config_t config = {.enabled = true, .record = true, .retention_days = -1};
    memset(config.name, 'a', sizeof(config.name) - 1);
    strcpy(config.url, "rtsp://fixture/live");
    TEST_ASSERT_NOT_EQUAL(0, add_stream_config(&config));
    char path[MAX_PATH_LENGTH];
    snprintf(path, sizeof(path), "/api/streams/%s/retention/preview", config.name);
    json = call(handle_post_stream_retention_preview, "POST", path, "{}", 200);
    TEST_ASSERT_EQUAL_INT(1, cJSON_GetArraySize(cJSON_GetObjectItem(json, "cameras")));
    TEST_ASSERT_NOT_NULL(camera(json, config.name));
    cJSON_Delete(json);
}

static void test_camera_preview_is_scoped_and_warns_about_capacity(void) {
    const char *path = "/api/streams/inherits/retention/preview";
    // 2 GB over the last three days is about 0.67 GB a day.
    cJSON *json = call(handle_post_stream_retention_preview, "POST", path,
                       "{\"retention_days\":10,\"max_storage_bytes\":\"4000000000\"}", 200);
    TEST_ASSERT_EQUAL_INT(1, cJSON_GetArraySize(cJSON_GetObjectItem(json, "cameras")));
    TEST_ASSERT_NULL(cJSON_GetObjectItem(json, "usage"));
    TEST_ASSERT_EQUAL_INT64(1, number(json, "eligible_recordings"));
    cJSON *item = camera(json, "inherits");
    TEST_ASSERT_EQUAL_INT(0, (int)number(item, "capacity_days"));
    TEST_ASSERT_EQUAL_STRING("capacity", cJSON_GetStringValue(cJSON_GetObjectItem(item, "warning")));
    TEST_ASSERT_EQUAL_STRING("camera_limit", cJSON_GetStringValue(cJSON_GetObjectItem(item, "pauses")));
    cJSON_Delete(json);
    cJSON_Delete(call(handle_post_stream_retention_preview, "POST", path, "{\"retention_days\":-2}", 400));
}

static void test_shorter_retention_needs_confirmation(void) {
    const char *path = "/api/streams/inherits/retention";
    stream_retention_config_t policy;
    cJSON_Delete(call(handle_put_stream_retention, "PUT", path, "{\"retention_days\":10}", 409));
    TEST_ASSERT_EQUAL_INT(0, get_stream_retention_config("inherits", &policy));
    TEST_ASSERT_EQUAL_INT(-1, policy.configured_days);
    cJSON_Delete(call(handle_put_stream_retention, "PUT", path, "{\"retention_days\":60}", 200));
    // Back to the server default is shorter too.
    cJSON_Delete(call(handle_put_stream_retention, "PUT", path, "{\"retention_days\":-1}", 409));
    cJSON_Delete(call(handle_put_stream_retention, "PUT", path,
                      "{\"retention_days\":-1,\"confirm_retention_reduction\":true}", 200));
    cJSON_Delete(call(handle_post_settings, "POST", "/api/settings", "{\"retention_days\":14}", 409));
    TEST_ASSERT_EQUAL_INT(30, g_config.retention_days);
}

static void test_rejected_settings_leave_recording_policy_unchanged(void) {
    cJSON_Delete(call(handle_post_settings, "POST", "/api/settings",
        "{\"retention_days\":7,\"confirm_retention_reduction\":true,"
        "\"segment_duration\":120,\"max_storage_bytes\":\"100\",\"lpr_retention_days\":0}", 400));
    TEST_ASSERT_EQUAL_INT(30, g_config.retention_days);
    TEST_ASSERT_EQUAL_INT(60, g_config.recording_segment_seconds);
    TEST_ASSERT_EQUAL_UINT64(0, g_config.max_storage_size);
}

static void test_stale_camera_update_preserves_or_rechecks_policy(void) {
    stream_config_t stale;
    TEST_ASSERT_EQUAL_INT(0, get_stream_config_by_name("inherits", &stale));
    stream_retention_config_t extended = {.retention_days = 90, .max_storage_bytes = 123};
    TEST_ASSERT_EQUAL_INT(0, set_stream_retention_config("inherits", &extended));
    TEST_ASSERT_EQUAL_INT(0, update_stream_config_policy("inherits", &stale, false, false, false));
    stream_retention_config_t saved;
    TEST_ASSERT_EQUAL_INT(0, get_stream_retention_config("inherits", &saved));
    TEST_ASSERT_EQUAL_INT(90, saved.configured_days);
    TEST_ASSERT_EQUAL_UINT64(123, saved.max_storage_bytes);
    TEST_ASSERT_NOT_EQUAL(0, update_stream_config_policy("inherits", &stale, true, false, false));
    TEST_ASSERT_EQUAL_INT(0, set_stream_retention_config_checked("inherits", &extended, true, false, false));
    extended.retention_days = 7;
    TEST_ASSERT_EQUAL_INT(1, set_stream_retention_config_checked("inherits", &extended, true, false, false));
    TEST_ASSERT_EQUAL_INT(0, get_stream_retention_config("inherits", &saved));
    TEST_ASSERT_EQUAL_INT(90, saved.configured_days);
}

static void test_settings_reject_unusable_limits_and_paths(void) {
    const char *bad[] = {
        "{\"storage_min_free_pct\":8}",
        "{\"storage_min_free_pct\":2.5}",
        "{\"storage_pressure_warning_pct\":12}",
        "{\"storage_pressure_warning_pct\":4,\"storage_pressure_critical_pct\":4,\"storage_pressure_emergency_pct\":2}",
        "{\"storage_path\":\"/tmp/lightnvr-does-not-exist\"}",
        "{\"storage_path\":\"relative\"}"
    };
    for (size_t i = 0; i < sizeof(bad) / sizeof(*bad); i++)
        cJSON_Delete(call(handle_post_settings, "POST", "/api/settings", bad[i], 400));
    TEST_ASSERT_EQUAL_INT(6, g_config.storage_min_free_pct);
    cJSON *json = settings("{\"storage_path\":\"/tmp/lightnvr-does-not-exist\"}");
    TEST_ASSERT_EQUAL_STRING("not_found", cJSON_GetStringValue(cJSON_GetObjectItem(json, "storage_path_problem")));
    cJSON_Delete(json);
}

int main(void) {
    load_default_config(&g_config);
    if (!mkdtemp(root)) return 2;
    char db[128];
    snprintf(db, sizeof(db), "%s/db", root);
    safe_strcpy(g_config.storage_path, root, sizeof(g_config.storage_path), 0);
    safe_strcpy(g_config.db_path, db, sizeof(g_config.db_path), 0);
    g_config.web_auth_enabled = false;
    if (init_database_ex(db, DB_INIT_NO_BACKUP | DB_INIT_NO_CHECK)) return 2;
    const char *names[] = {"inherits", "own"};
    for (int i = 0; i < 2; i++) {
        stream_config_t config = {.enabled = true, .record = true, .retention_days = -1};
        strcpy(config.name, names[i]);
        strcpy(config.url, "rtsp://fixture/live");
        if (!add_stream_config(&config)) return 2;
    }
    UNITY_BEGIN();
    RUN_TEST(test_server_reduction_names_inheriting_cameras_only);
    RUN_TEST(test_quota_reduction_pauses_but_expires_nothing);
    RUN_TEST(test_drive_usage_and_quota_are_distinct);
    RUN_TEST(test_camera_preview_is_scoped_and_warns_about_capacity);
    RUN_TEST(test_shorter_retention_needs_confirmation);
    RUN_TEST(test_settings_reject_unusable_limits_and_paths);
    RUN_TEST(test_rejected_settings_leave_recording_policy_unchanged);
    RUN_TEST(test_stale_camera_update_preserves_or_rechecks_policy);
    RUN_TEST(test_preview_uses_draft_recording_intent);
    RUN_TEST(test_preview_uses_catalog_capacity_and_full_camera_name);
    int result = UNITY_END();
    shutdown_database();
    unlink(db);
    rmdir(root);
    free(g_config.streams);
    return result;
}
