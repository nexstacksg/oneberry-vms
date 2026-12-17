// SPDX-License-Identifier: GPL-3.0-or-later
#include "unity.h"
#include "video/stream_profile.h"
#include <string.h>

static stream_config_t camera;

void setUp(void) {
    camera = (stream_config_t){
        .name = "gate_sub", .url = "main", .enabled = true, .streaming_enabled = true
    };
}

void tearDown(void) {}

static void test_alias(void) {
    char alias[14];
    TEST_ASSERT_TRUE(stream_profile_alias(camera.name, PROFILE_MAIN, alias, sizeof(alias)));
    TEST_ASSERT_EQUAL_STRING("gate_sub", alias);
    TEST_ASSERT_TRUE(stream_profile_alias(camera.name, PROFILE_SECONDARY, alias, sizeof(alias)));
    TEST_ASSERT_EQUAL_STRING("gate_sub__low", alias);
    TEST_ASSERT_FALSE(stream_profile_alias(camera.name, PROFILE_SECONDARY, alias, 13));
    TEST_ASSERT_EQUAL_STRING("", alias);
}

static void check(const stream_config_t *next, int main_action, int secondary_action) {
    TEST_ASSERT_EQUAL_INT(main_action, stream_profile_change(&camera, next, PROFILE_MAIN));
    TEST_ASSERT_EQUAL_INT(secondary_action, stream_profile_change(&camera, next, PROFILE_SECONDARY));
    if (next) {
        camera = *next;
    }
}

static void test_secondary_lifecycle(void) {
    TEST_ASSERT_EQUAL_INT(PROFILE_START, stream_profile_change(NULL, &camera, PROFILE_MAIN));
    stream_config_t next = camera;
    strcpy(next.secondary_url, "low");
    check(&next, PROFILE_KEEP, PROFILE_START);
    check(&next, PROFILE_KEEP, PROFILE_KEEP);
    strcpy(next.secondary_url, "replacement");
    check(&next, PROFILE_KEEP, PROFILE_REPLACE);
    next.secondary_url[0] = '\0';
    check(&next, PROFILE_KEEP, PROFILE_STOP);
    strcpy(next.secondary_url, "low");
    check(&next, PROFILE_KEEP, PROFILE_START);
    check(NULL, PROFILE_STOP, PROFILE_STOP);
}

static void test_shared_changes(void) {
    strcpy(camera.secondary_url, "low");
    stream_config_t next = camera;
    next.record = true;
    next.fps = 30;
    strcpy(next.recording_quality, "low");
    check(&next, PROFILE_KEEP, PROFILE_KEEP);
    strcpy(next.url, "replacement");
    check(&next, PROFILE_REPLACE, PROFILE_KEEP);
    strcpy(next.name, "east");
    check(&next, PROFILE_REPLACE, PROFILE_REPLACE);
    next.protocol++;
    check(&next, PROFILE_REPLACE, PROFILE_REPLACE);
    next.enabled = false;
    check(&next, PROFILE_STOP, PROFILE_STOP);
    next.enabled = true;
    check(&next, PROFILE_START, PROFILE_START);
    next.privacy_mode = true;
    check(&next, PROFILE_STOP, PROFILE_STOP);
}

// Output settings belong to consumers and must leave both readers alone.
static void test_output_settings_keep_readers(void) {
    strcpy(camera.secondary_url, "low");
    stream_config_t next = camera;
    next.streaming_enabled = false;
    check(&next, PROFILE_KEEP, PROFILE_KEEP);
    TEST_ASSERT_EQUAL_INT(PROFILE_START, stream_profile_change(NULL, &camera, PROFILE_MAIN));
    TEST_ASSERT_EQUAL_INT(PROFILE_START, stream_profile_change(NULL, &camera, PROFILE_SECONDARY));
    next.streaming_enabled = true;
    check(&next, PROFILE_KEEP, PROFILE_KEEP);
    next.record_audio = !next.record_audio;
    check(&next, PROFILE_KEEP, PROFILE_KEEP);
    next.record_on_schedule = true;
    next.detection_based_recording = true;
    check(&next, PROFILE_KEEP, PROFILE_KEEP);
}

int main(void) {
    UNITY_BEGIN();
    RUN_TEST(test_alias);
    RUN_TEST(test_secondary_lifecycle);
    RUN_TEST(test_shared_changes);
    RUN_TEST(test_output_settings_keep_readers);
    return UNITY_END();
}
