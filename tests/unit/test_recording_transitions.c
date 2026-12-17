/* Which recorder a settings or schedule edit may start, stop or reclassify.
 * Stream state stays INACTIVE unless a test says otherwise, as after a VMS
 * restart where the recorder runs without start_stream(). */
#include <stdlib.h>
#include <string.h>

#include "core/config.h"
#include "unity.h"
#include "utils/strings.h"
#include "video/mp4_recording.h"
#include "video/mp4_recording_internal.h"
#include "video/stream_state.h"

static stream_config_t camera;
static stream_state_manager_t *state;
static char running[16]; // Trigger of the running recorder, empty when idle
static int starts, stops, hls_starts, hls_stops;
static int detector_starts, detector_stops;

bool __wrap_is_unified_detection_running(const char *name) {
    (void)name;
    return detector_starts > detector_stops;
}
int __wrap_start_unified_detection_thread(const char *name, const char *model,
                                          float threshold, int pre, int post, bool annotate) {
    (void)name;
    (void)model;
    (void)threshold;
    (void)pre;
    (void)post;
    TEST_ASSERT_TRUE(annotate);
    detector_starts++;
    return 0;
}
int __wrap_stop_unified_detection_thread(const char *name) {
    (void)name;
    detector_stops++;
    return 0;
}

int __real_get_mp4_recording_runtime_info(const char *name, recording_runtime_info_t *info);
int __wrap_get_mp4_recording_runtime_info(const char *name, recording_runtime_info_t *info) {
    (void)name;
    memset(info, 0, sizeof(*info));
    safe_strcpy(info->trigger_type, running, sizeof(info->trigger_type), 0);
    info->active = running[0] != '\0';
    return info->active ? 0 : 1;
}
int __wrap_get_recording_state(const char *name) { (void)name; return running[0] != '\0'; }
int __wrap_stop_mp4_recording(const char *name) {
    (void)name;
    stops++;
    running[0] = '\0';
    return 0;
}
int __wrap_go2rtc_integration_start_recording(const char *name) {
    (void)name;
    starts++;
    strcpy(running, camera.record_on_schedule ? "scheduled" : "continuous");
    return 0;
}
int __wrap_stream_start_hls(const char *name) { (void)name; hls_starts++; return 0; }
int __wrap_stream_stop_hls(const char *name) { (void)name; hls_stops++; return 0; }

void setUp(void) {
    unsetenv("LIGHTNVR_LEGACY_RECORDING");
    load_default_config(&g_config);
    g_config.go2rtc_enabled = true;
    memset(&camera, 0, sizeof(camera));
    strcpy(camera.name, "camera");
    strcpy(camera.camera_uuid, "11111111-1111-4111-8111-111111111111");
    strcpy(camera.url, "rtsp://localhost/test");
    camera.enabled = true;
    running[0] = '\0';
    detector_starts = detector_stops = 0;
    starts = stops = hls_starts = hls_stops = 0;
    TEST_ASSERT_EQUAL_INT(0, init_stream_state_manager(2));
}
void tearDown(void) { shutdown_stream_state_manager(); }

static void allow(bool allowed) { memset(camera.recording_schedule, allowed, sizeof(camera.recording_schedule)); }
static void begin(const char *trigger) {
    strcpy(running, trigger);
    state = create_stream_state(&camera);
    TEST_ASSERT_NOT_NULL(state);
}
// The same calls the PUT worker makes after a schedule or recording edit
static void edit(void) {
    state->config.record_on_schedule = camera.record_on_schedule;
    memcpy(state->config.recording_schedule, camera.recording_schedule,
           sizeof(camera.recording_schedule));
    TEST_ASSERT_EQUAL_INT(0, update_stream_state_config(state, &camera));
    TEST_ASSERT_EQUAL_INT(0, set_stream_feature(state, "recording", camera.record));
}
static void check(const char *trigger, int started, int stopped) {
    TEST_ASSERT_EQUAL_STRING(trigger, running);
    TEST_ASSERT_EQUAL_INT(started, starts);
    TEST_ASSERT_EQUAL_INT(stopped, stops);
}

static void test_manual_session_survives_settings(void) {
    begin("manual");
    allow(true);
    edit();
    camera.record_on_schedule = true;
    allow(false);
    edit();
    camera.record = true;
    edit();
    allow(true);
    edit();
    camera.record = false;
    edit();
    check("manual", 0, 0);
}

static void test_excluding_schedule_stops_automatic_recorder(void) {
    camera.record = true;
    begin("continuous");
    camera.record_on_schedule = true;
    allow(false);
    edit();
    check("", 0, 1);
}

static void test_including_schedule_keeps_automatic_recorder(void) {
    camera.record = true;
    begin("continuous");
    camera.record_on_schedule = true;
    allow(true);
    edit();
    camera.record_on_schedule = false;
    allow(false);
    edit();
    check("continuous", 0, 0);
}

static void test_allowed_hour_starts_one_recorder(void) {
    camera.record = camera.record_on_schedule = true;
    allow(false);
    begin("");
    edit();
    check("", 0, 0);
    allow(true);
    edit();
    edit();
    check("scheduled", 1, 0);
}

static void test_recording_off_stops_automatic_recorder(void) {
    camera.record = true;
    begin("continuous");
    camera.record = false;
    edit();
    check("", 0, 1);
}

static void test_live_view_leaves_recorder_alone(void) {
    camera.record = camera.streaming_enabled = true;
    begin("continuous");
    state->state = STREAM_STATE_ACTIVE;
    camera.streaming_enabled = false;
    edit();
    TEST_ASSERT_EQUAL_INT(1, hls_stops);
    camera.streaming_enabled = true;
    edit();
    TEST_ASSERT_EQUAL_INT(1, hls_starts);
    check("continuous", 0, 0);
    TEST_ASSERT_EQUAL_INT(STREAM_STATE_ACTIVE, state->state);
}

static void test_detection_edit_preserves_manual_session(void) {
    begin("manual");
    state->state = STREAM_STATE_ACTIVE;
    camera.detection_based_recording = true;
    edit();
    TEST_ASSERT_EQUAL_INT(0, reconcile_stream_detection(&camera, false));
    camera.streaming_enabled = true;
    edit();
    TEST_ASSERT_EQUAL_INT(0, reconcile_stream_detection(&camera, false));
    TEST_ASSERT_EQUAL_INT(1, detector_starts);
    camera.detection_interval = 2;
    TEST_ASSERT_EQUAL_INT(0, reconcile_stream_detection(&camera, true));
    TEST_ASSERT_EQUAL_INT(2, detector_starts);
    camera.detection_based_recording = false;
    edit();
    TEST_ASSERT_EQUAL_INT(0, reconcile_stream_detection(&camera, false));
    TEST_ASSERT_EQUAL_INT(2, detector_stops);
    check("manual", 0, 0);
    TEST_ASSERT_EQUAL_INT(0, hls_stops);
    TEST_ASSERT_EQUAL_INT(STREAM_STATE_ACTIVE, state->state);
}

static void test_outputs_off_is_a_running_stream(void) {
    begin("");
    TEST_ASSERT_EQUAL_INT(0, start_stream_with_state(state));
    TEST_ASSERT_EQUAL_INT(STREAM_STATE_ACTIVE, state->state);
}

// The recording rows and the runtime API must report the same trigger.
static void test_segment_boundary_reclassifies(void) {
    mp4_recording_ctx_t *ctx = calloc(1, sizeof(*ctx));
    mp4_writer_t *writer = calloc(1, sizeof(*writer));
    TEST_ASSERT_TRUE(ctx && writer);
    pthread_mutex_init(&writer->thread_mutex, NULL);
    strcpy(ctx->config.name, "camera");
    strcpy(ctx->trigger_type, "continuous");
    strcpy(writer->trigger_type, "continuous");
    ctx->running = 1;
    ctx->mp4_writer = writer;
    recording_contexts[0] = ctx;
    recording_runtime_info_t info;

    mp4_recording_update_schedule(writer, true);
    __real_get_mp4_recording_runtime_info("camera", &info);
    TEST_ASSERT_EQUAL_STRING("scheduled", info.trigger_type);
    TEST_ASSERT_EQUAL_STRING("scheduled", writer->trigger_type);
    TEST_ASSERT_TRUE(writer->schedule_restricted);
    mp4_recording_update_schedule(writer, false);
    __real_get_mp4_recording_runtime_info("camera", &info);
    TEST_ASSERT_EQUAL_STRING("continuous", info.trigger_type);
    TEST_ASSERT_FALSE(writer->schedule_restricted);

    strcpy(ctx->trigger_type, "manual");
    strcpy(writer->trigger_type, "manual");
    mp4_recording_update_schedule(writer, true);
    __real_get_mp4_recording_runtime_info("camera", &info);
    TEST_ASSERT_EQUAL_STRING("manual", info.trigger_type);
    TEST_ASSERT_EQUAL_STRING("manual", writer->trigger_type);

    recording_contexts[0] = NULL;
    pthread_mutex_destroy(&writer->thread_mutex);
    free(writer);
    free(ctx);
}

int main(void) {
    UNITY_BEGIN();
    RUN_TEST(test_manual_session_survives_settings);
    RUN_TEST(test_excluding_schedule_stops_automatic_recorder);
    RUN_TEST(test_including_schedule_keeps_automatic_recorder);
    RUN_TEST(test_allowed_hour_starts_one_recorder);
    RUN_TEST(test_recording_off_stops_automatic_recorder);
    RUN_TEST(test_live_view_leaves_recorder_alone);
    RUN_TEST(test_detection_edit_preserves_manual_session);
    RUN_TEST(test_outputs_off_is_a_running_stream);
    RUN_TEST(test_segment_boundary_reclassifies);
    return UNITY_END();
}
