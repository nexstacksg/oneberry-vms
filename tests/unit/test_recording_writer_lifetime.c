/* Status readers and shutdown against a recorder that is closing its writer.
 * The production outer recorder thread runs for real. Only the RTSP reader and
 * sleeps are replaced, and the wrappers hold each side inside the race window. */
#include "../../src/video/mp4_recording_core.c"
#include "unity.h"
#include <semaphore.h>

#define CAMERA "lifetime"

int __real_mp4_writer_is_recording(mp4_writer_t *writer);
extern int get_recording_state(const char *stream_name);

static __thread bool status_reader;
static sem_t reader_started, status_entered, status_release, stop_entered, stop_release;
static atomic_bool hold_stop;
static char directory[128];
static mp4_recording_ctx_t *ctx;

unsigned __wrap_sleep(unsigned seconds) {
    (void)seconds;
    usleep(1000);
    return 0;
}

int __wrap_mp4_writer_start_recording_thread(mp4_writer_t *writer, const char *url) {
    (void)writer; (void)url;
    sem_post(&reader_started);
    return 0;
}

void __wrap_mp4_writer_stop_recording_thread(mp4_writer_t *writer) {
    (void)writer;
    if (!atomic_exchange(&hold_stop, false)) return;
    sem_post(&stop_entered);
    // Bounded, because a correct shutdown waits for this thread instead.
    struct timespec until;
    clock_gettime(CLOCK_REALTIME, &until);
    until.tv_sec++;
    sem_timedwait(&stop_release, &until);
}

int __wrap_mp4_writer_is_recording(mp4_writer_t *writer) {
    if (!status_reader) return 1; // the recorder's own health check
    sem_post(&status_entered);
    sem_wait(&status_release);
    return __real_mp4_writer_is_recording(writer);
}

void setUp(void) {
    g_config.max_streams = 4;
    shutdown_in_progress = 0;
    atomic_store(&hold_stop, false);
    sem_init(&reader_started, 0, 0);
    sem_init(&status_entered, 0, 0);
    sem_init(&status_release, 0, 0);
    sem_init(&stop_entered, 0, 0);
    sem_init(&stop_release, 0, 0);
    strcpy(directory, "/tmp/lightnvr_writer_lifetime_XXXXXX");
    TEST_ASSERT_NOT_NULL(mkdtemp(directory));

    ctx = calloc(1, sizeof(*ctx));
    TEST_ASSERT_NOT_NULL(ctx);
    strcpy(ctx->config.name, CAMERA);
    strcpy(ctx->config.url, "rtsp://camera/live");
    strcpy(ctx->trigger_type, "continuous");
    snprintf(ctx->output_path, sizeof(ctx->output_path), "%s/recording.mp4", directory);
    ctx->running = 1;
    recording_contexts[0] = ctx;
    TEST_ASSERT_EQUAL_INT(0, pthread_create(&ctx->thread, NULL, mp4_recording_thread, ctx));
    sem_wait(&reader_started);
}

void tearDown(void) { rmdir(directory); }

static void *read_state(void *arg) {
    (void)arg;
    status_reader = true;
    return (void *)(intptr_t)get_recording_state(CAMERA);
}

static void *read_runtime(void *arg) {
    (void)arg;
    status_reader = true;
    recording_runtime_info_t info;
    get_mp4_recording_runtime_info(CAMERA, &info);
    return (void *)(intptr_t)info.active;
}

// The recorder exits and closes its writer while a reader is still using it.
static void close_during(void *(*reader)(void *)) {
    pthread_t thread;
    void *recording = NULL;
    TEST_ASSERT_EQUAL_INT(0, pthread_create(&thread, NULL, reader, NULL));
    sem_wait(&status_entered);
    ctx->running = 0;
    TEST_ASSERT_EQUAL_INT(0, pthread_join_with_timeout(ctx->thread, NULL, 5));
    sem_post(&status_release);
    pthread_join(thread, &recording);
    TEST_ASSERT_EQUAL_INT(0, (intptr_t)recording);
    recording_contexts[0] = NULL;
    free(ctx);
}

static void test_recording_state_survives_close(void) { close_during(read_state); }
static void test_runtime_info_survives_close(void) { close_during(read_runtime); }

// Shutdown must not close a writer its recorder is already closing.
static void test_shutdown_leaves_close_to_the_recorder(void) {
    atomic_store(&hold_stop, true);
    ctx->running = 0;
    sem_wait(&stop_entered);
    close_all_mp4_writers();
    sem_post(&stop_release);
    TEST_ASSERT_NULL(recording_contexts[0]);
    TEST_ASSERT_FALSE(stream_has_continuous_writer(CAMERA));
}

static void *stop_camera(void *arg) {
    (void)arg;
    return (void *)(intptr_t)stop_mp4_recording(CAMERA);
}

// A slow stop keeps the slot, so a second recorder cannot start beside it.
static void test_slow_stop_blocks_a_second_recorder(void) {
    pthread_t thread;
    void *result = NULL;
    atomic_store(&hold_stop, true);
    TEST_ASSERT_EQUAL_INT(0, pthread_create(&thread, NULL, stop_camera, NULL));
    sem_wait(&stop_entered);
    TEST_ASSERT_EQUAL_INT(-1, claim_start_for_stream(CAMERA));
    TEST_ASSERT_EQUAL_INT(-1, stop_mp4_recording(CAMERA));
    sem_post(&stop_release);
    pthread_join(thread, &result);
    TEST_ASSERT_EQUAL_INT(0, (intptr_t)result);
    TEST_ASSERT_EQUAL_INT(0, claim_start_for_stream(CAMERA));
}

static void test_shutdown_stops_a_running_recorder(void) {
    close_all_mp4_writers();
    TEST_ASSERT_NULL(recording_contexts[0]);
    TEST_ASSERT_FALSE(stream_has_continuous_writer(CAMERA));
}

int main(int argc, char **argv) {
    init_logger();
    void (*tests[])(void) = {
        test_recording_state_survives_close, test_runtime_info_survives_close,
        test_shutdown_leaves_close_to_the_recorder, test_shutdown_stops_a_running_recorder,
        test_slow_stop_blocks_a_second_recorder,
    };
    int only = argc > 1 ? atoi(argv[1]) : -1; // run one case after a sanitizer abort
    UNITY_BEGIN();
    for (int i = 0; i < 5; i++) {
        if (only < 0 || only == i) RUN_TEST(tests[i]);
    }
    return UNITY_END();
}
