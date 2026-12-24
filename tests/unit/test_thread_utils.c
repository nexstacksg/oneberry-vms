// SPDX-License-Identifier: GPL-3.0-or-later
#define _GNU_SOURCE
#include "video/thread_utils.h"
#include "unity.h"
#include <errno.h>
#include <stdint.h>
#include <time.h>
#include <unistd.h>

void setUp(void) {}
void tearDown(void) {}

static void *worker(void *arg) {
    usleep((useconds_t)(intptr_t)arg * 1000);
    return arg;
}

static int64_t now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (int64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

static pthread_t start(int run_ms) {
    pthread_t thread;
    TEST_ASSERT_EQUAL_INT(0, pthread_create(&thread, NULL, worker, (void *)(intptr_t)run_ms));
    return thread;
}

static void test_exit_in_time(void) {
    const int run_ms[] = {0, 300};
    for (int i = 0; i < 2; i++) {
        void *value = NULL;
        TEST_ASSERT_EQUAL_INT(0, pthread_join_with_timeout(start(run_ms[i]), &value, 5));
        TEST_ASSERT_EQUAL_INT(run_ms[i], (intptr_t)value);
    }
    TEST_ASSERT_EQUAL_INT(0, pthread_join_with_timeout(start(0), NULL, 5));
}

// Recorder stop retries or detaches after a timeout, so a reported timeout must
// always leave the thread joinable, even if it exits just after the deadline.
static void test_late_exit_stays_joinable(void) {
    const int run_ms[] = {1050, 1500, 1950, 2600};
    for (int i = 0; i < 4; i++) {
        pthread_t thread = start(run_ms[i]);
        int64_t begin = now_ms();
        void *value = NULL;
        int result = pthread_join_with_timeout(thread, &value, 1);
        int64_t waited = now_ms() - begin;
        if (result == ETIMEDOUT) {
            TEST_ASSERT_EQUAL_INT(0, pthread_join(thread, &value));
        } else {
            TEST_ASSERT_EQUAL_INT(0, result);
        }
        TEST_ASSERT_EQUAL_INT(run_ms[i], (intptr_t)value);
        TEST_ASSERT_TRUE(waited >= 990);
    }
}

int main(void) {
    UNITY_BEGIN();
    RUN_TEST(test_exit_in_time);
    RUN_TEST(test_late_exit_stays_joinable);
    return UNITY_END();
}
