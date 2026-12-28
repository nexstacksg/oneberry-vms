// SPDX-License-Identifier: GPL-3.0-or-later
#define _GNU_SOURCE
#include "telemetry/media_diagnostics.h"
#include "unity.h"
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define THREADS 8
#define SAMPLES 20000

void setUp(void) {}
void tearDown(void) {}

static void set_enabled(const char *value) {
    if (value) setenv("LIGHTNVR_MEDIA_DIAGNOSTICS", value, 1);
    else unsetenv("LIGHTNVR_MEDIA_DIAGNOSTICS");
    media_diagnostics_init();
}

static double field(const char *text, const char *name) {
    const char *line = strstr(text, name);
    TEST_ASSERT_NOT_NULL_MESSAGE(line, name);
    return strtod(strrchr(strndupa(line, strcspn(line, "\n")), ' '), NULL);
}

static void test_off_by_default(void) {
    const char *off[] = {NULL, "", "0", "true"};
    for (int i = 0; i < 4; i++) {
        set_enabled(off[i]);
        TEST_ASSERT_FALSE(media_diagnostics_enabled());
        TEST_ASSERT_EQUAL_INT64(0, media_diag_now());
        media_diag_observe(MEDIA_DIAG_RELAY_BYTES, 7);
        TEST_ASSERT_NULL(media_diagnostics_render());
    }
    set_enabled("1");
    char *text = media_diagnostics_render();
    TEST_ASSERT_EQUAL_INT(0, field(text, "lightnvr_media_relay_inventory_bytes_count"));
    // Enough to size the recorder queues: what they use, may use and exceed
    TEST_ASSERT_EQUAL_INT(0, field(text, "lightnvr_media_memory_queues{pool=\"recorder\"}"));
    TEST_ASSERT_EQUAL_INT(0, field(text, "lightnvr_media_memory_excess_bytes{pool=\"recorder\"}"));
    TEST_ASSERT_TRUE(field(text, "lightnvr_media_memory_limit_bytes{pool=\"recorder\"}") ==
                     field(text, "lightnvr_media_memory_ceiling_bytes{pool=\"recorder\"}"));
    free(text);
}

// Work that starts while diagnostics are off must not report a huge duration.
static void test_zero_start_is_ignored(void) {
    set_enabled("1");
    media_diag_elapsed(MEDIA_DIAG_RELAY_SWEEP, 0);
    char *text = media_diagnostics_render();
    TEST_ASSERT_EQUAL_INT(0, field(text, "lightnvr_media_relay_sweep_seconds_count"));
    free(text);
}

static void test_bucket_bounds(void) {
    set_enabled("1");
    const uint64_t values[] = {0, 1, 3, 4, 5, 7, 8, 9, 1000, 65535, 65536,
                               UINT64_C(1) << 40, UINT64_MAX};
    double previous = -1;
    for (size_t i = 0; i < sizeof(values) / sizeof(*values); i++) {
        media_diag_observe(MEDIA_DIAG_QUEUE_BYTES, values[i]);
        char *text = media_diagnostics_render();
        // The last finite bucket holds the largest value seen so far.
        char *last = strstr(text, "lightnvr_media_recorder_queue_bytes_bucket{le=\"+Inf\"}");
        TEST_ASSERT_NOT_NULL(last);
        *last = 0;
        char *le = strstr(strrchr(strndupa(text, (size_t)(last - text) - 1), '\n'), "le=\"");
        double limit = strtod(le + 4, NULL);
        TEST_ASSERT_TRUE(limit >= (double)values[i] * 0.999999);
        TEST_ASSERT_TRUE(limit <= (double)values[i] * 1.25 + 1);
        TEST_ASSERT_TRUE(limit >= previous);
        previous = limit;
        free(text);
    }
}

static void *observe(void *arg) {
    (void)arg;
    for (int i = 1; i <= SAMPLES; i++) media_diag_observe(MEDIA_DIAG_RELAY_BYTES, (uint64_t)i);
    return NULL;
}

static void test_concurrent_totals(void) {
    set_enabled("1");
    pthread_t threads[THREADS];
    for (int i = 0; i < THREADS; i++) TEST_ASSERT_EQUAL_INT(0, pthread_create(&threads[i], NULL, observe, NULL));
    for (int i = 0; i < THREADS; i++) pthread_join(threads[i], NULL);
    char *text = media_diagnostics_render();
    TEST_ASSERT_EQUAL_INT64(THREADS * SAMPLES, field(text, "lightnvr_media_relay_inventory_bytes_count"));
    TEST_ASSERT_EQUAL_INT64(SAMPLES, field(text, "lightnvr_media_relay_inventory_bytes_max"));
    // Printed with nine digits, so allow for rounding.
    TEST_ASSERT_INT64_WITHIN(10, (int64_t)THREADS * SAMPLES * (SAMPLES + 1) / 2,
                             field(text, "lightnvr_media_relay_inventory_bytes_sum"));
    free(text);
}

int main(void) {
    UNITY_BEGIN();
    RUN_TEST(test_off_by_default);
    RUN_TEST(test_zero_start_is_ignored);
    RUN_TEST(test_bucket_bounds);
    RUN_TEST(test_concurrent_totals);
    return UNITY_END();
}
