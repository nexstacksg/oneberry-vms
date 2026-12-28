#include "unity.h"
#include "telemetry/stream_metrics.h"

#include <stdatomic.h>
#include <string.h>
#include <time.h>
#include <math.h>
#include "core/recording_schedule.h"

void setUp(void) {}
void tearDown(void) {}

void test_parallel_consumers_are_counted_once(void) {
    uint64_t current_frames[METRICS_SOURCE_COUNT] = {0};
    uint64_t current_bytes[METRICS_SOURCE_COUNT] = {0};
    uint64_t previous_frames[METRICS_SOURCE_COUNT] = {0};
    uint64_t previous_bytes[METRICS_SOURCE_COUNT] = {0};

    current_frames[METRICS_SOURCE_RECORDING] = 150;
    current_frames[METRICS_SOURCE_HLS] = 150;
    current_bytes[METRICS_SOURCE_RECORDING] = 2000000;
    current_bytes[METRICS_SOURCE_HLS] = 2000000;

    metrics_counter_delta_t merged = metrics_merge_source_deltas(
        current_frames, current_bytes, previous_frames, previous_bytes);

    TEST_ASSERT_EQUAL_UINT64(150, merged.frames);
    TEST_ASSERT_EQUAL_UINT64(2000000, merged.bytes);
}

void test_sampler_uses_best_available_source_each_interval(void) {
    uint64_t current_frames[METRICS_SOURCE_COUNT] = {0};
    uint64_t current_bytes[METRICS_SOURCE_COUNT] = {0};
    uint64_t previous_frames[METRICS_SOURCE_COUNT] = {0};
    uint64_t previous_bytes[METRICS_SOURCE_COUNT] = {0};

    current_frames[METRICS_SOURCE_RECORDING] = 100;
    current_frames[METRICS_SOURCE_HLS] = 125;
    current_bytes[METRICS_SOURCE_RECORDING] = 1000000;
    current_bytes[METRICS_SOURCE_HLS] = 1250000;
    metrics_merge_source_deltas(current_frames, current_bytes,
                                previous_frames, previous_bytes);

    current_frames[METRICS_SOURCE_RECORDING] += 120;
    current_frames[METRICS_SOURCE_HLS] += 100;
    current_bytes[METRICS_SOURCE_RECORDING] += 1200000;
    current_bytes[METRICS_SOURCE_HLS] += 1000000;

    metrics_counter_delta_t merged = metrics_merge_source_deltas(
        current_frames, current_bytes, previous_frames, previous_bytes);

    TEST_ASSERT_EQUAL_UINT64(120, merged.frames);
    TEST_ASSERT_EQUAL_UINT64(1200000, merged.bytes);
}

void test_counter_reset_does_not_underflow(void) {
    uint64_t current_frames[METRICS_SOURCE_COUNT] = {0};
    uint64_t current_bytes[METRICS_SOURCE_COUNT] = {0};
    uint64_t previous_frames[METRICS_SOURCE_COUNT] = {0};
    uint64_t previous_bytes[METRICS_SOURCE_COUNT] = {0};

    previous_frames[METRICS_SOURCE_DETECTION] = 500;
    previous_bytes[METRICS_SOURCE_DETECTION] = 5000000;
    current_frames[METRICS_SOURCE_DETECTION] = 25;
    current_bytes[METRICS_SOURCE_DETECTION] = 250000;

    metrics_counter_delta_t merged = metrics_merge_source_deltas(
        current_frames, current_bytes, previous_frames, previous_bytes);

    TEST_ASSERT_EQUAL_UINT64(25, merged.frames);
    TEST_ASSERT_EQUAL_UINT64(250000, merged.bytes);
}

void test_audio_packets_do_not_make_frozen_video_healthy(void) {
    TEST_ASSERT_EQUAL_INT(0, metrics_init(2));

    metrics_record_frame("audio-only", 512, false);
    stream_metrics_t snapshot[2];
    memset(snapshot, 0, sizeof(snapshot));
    TEST_ASSERT_EQUAL_INT(1, metrics_snapshot_all(snapshot, 2));
    TEST_ASSERT_GREATER_THAN_INT64(0, atomic_load(&snapshot[0].last_packet_ts));
    TEST_ASSERT_EQUAL_INT64(0, atomic_load(&snapshot[0].last_frame_ts));

    metrics_record_frame("audio-only", 2048, true);
    metrics_record_segment_complete("audio-only", time(NULL) - 30,
                                    time(NULL), 4096);
    memset(snapshot, 0, sizeof(snapshot));
    TEST_ASSERT_EQUAL_INT(1, metrics_snapshot_all(snapshot, 2));
    TEST_ASSERT_GREATER_THAN_INT64(0, atomic_load(&snapshot[0].last_frame_ts));
    TEST_ASSERT_GREATER_THAN_INT64(
        0, atomic_load(&snapshot[0].last_completed_segment_ts));
    TEST_ASSERT_EQUAL_INT(30, snapshot[0].expected_segment_duration);

    metrics_shutdown();
}

static void test_reader_windows_and_interruption(void) {
    profile_metrics_t p = {0};
    profile_stats_t s = {.generation = 4, .first_video_us = 1000000, .last_video_us = 2000000,
        .video_packets = 500, .metadata = {.fps = 25, .observed_at = 100}};
    metrics_sample_profile(&p, &s, 2000000);
    TEST_ASSERT_FALSE(p.available);
    s.video_packets += 200;
    s.last_video_us = 7000000;
    metrics_sample_profile(&p, &s, 7000000);
    TEST_ASSERT_FALSE(p.available);
    s.video_packets += 150;
    s.video_bytes += 750000;
    s.last_video_us += 6000000;
    metrics_sample_profile(&p, &s, 13000000);
    TEST_ASSERT_TRUE(p.available);
    TEST_ASSERT_FLOAT_WITHIN(0.01, 25, p.fps);
    TEST_ASSERT_FLOAT_WITHIN(1, 1000000, p.bitrate_bps);
    TEST_ASSERT_EQUAL_UINT64(12, p.uptime);
    s.video_packets += 30;
    s.last_video_us += 5000000;
    metrics_sample_profile(&p, &s, 18000000);
    TEST_ASSERT_EQUAL(STREAM_HEALTH_DEGRADED, p.status);
    TEST_ASSERT_FLOAT_WITHIN(0.01, 25, p.stats.metadata.fps);
    metrics_sample_profile(&p, &s, 24000000);
    TEST_ASSERT_TRUE(p.available);
    TEST_ASSERT_FALSE(p.advancing);
    TEST_ASSERT_EQUAL_FLOAT(0, p.fps);
    s.first_video_us = s.last_video_us = 0;
    metrics_sample_profile(&p, &s, 29000000);
    TEST_ASSERT_FALSE(p.available);
    TEST_ASSERT_EQUAL(STREAM_HEALTH_DOWN, p.status);
    TEST_ASSERT_EQUAL_UINT64(0, p.uptime);
    s.generation++;
    s.first_video_us = s.last_video_us = 33000000;
    metrics_sample_profile(&p, &s, 34000000);
    TEST_ASSERT_FALSE(p.available);
    TEST_ASSERT_EQUAL(STREAM_HEALTH_UP, p.status);
}

static void test_partial_failure(void) {
    profile_metrics_t p[2] = {{.status = STREAM_HEALTH_UP}, {.status = STREAM_HEALTH_DOWN}};
    TEST_ASSERT_EQUAL(STREAM_HEALTH_UP, metrics_aggregate_profiles(p, 1));
    TEST_ASSERT_EQUAL(STREAM_HEALTH_DEGRADED, metrics_aggregate_profiles(p, 2));
    p[0].status = STREAM_HEALTH_DOWN;
    TEST_ASSERT_EQUAL(STREAM_HEALTH_DOWN, metrics_aggregate_profiles(p, 2));
    p[1].status = STREAM_HEALTH_UP;
    TEST_ASSERT_EQUAL(STREAM_HEALTH_DEGRADED, metrics_aggregate_profiles(p, 2));
}

static void test_history_wrap_and_gaps(void) {
    metrics_history_t h = {0};
    for (int i = 0; i <= METRICS_RING_SIZE; i++) metrics_history_append(&h, i, true, 25, 1500000);
    metrics_history_append(&h, 800, false, 25, 1000);
    metrics_history_append(&h, 801, true, 0, 0);
    metrics_ring_sample_t out[3];
    TEST_ASSERT_EQUAL(3, metrics_history_read(&h, out, 3));
    TEST_ASSERT_EQUAL(METRICS_RING_SIZE, out[0].timestamp);
    TEST_ASSERT_EQUAL_FLOAT(1500, out[0].bitrate_kbps);
    TEST_ASSERT_TRUE(isnan(out[1].fps) && isnan(out[1].bitrate_kbps));
    TEST_ASSERT_EQUAL_FLOAT(0, out[2].fps);
}

static void test_recording_boundaries(void) {
    stream_metrics_t m = {.recording_expected = true, .recording_expected_since = 100,
        .last_completed_segment_ts = 200, .expected_segment_duration = 60};
    TEST_ASSERT_TRUE(metrics_recorder_health(&m, 350).writing);
    TEST_ASSERT_TRUE(metrics_recorder_health(&m, 351).stalled);
    m.recording_expected = false;
    TEST_ASSERT_FALSE(metrics_recorder_health(&m, 351).stalled);
    TEST_ASSERT_TRUE(recording_schedule_allows(false, m.schedule, 100));
    TEST_ASSERT_FALSE(recording_schedule_allows(true, m.schedule, 100));
    memset(m.schedule, 1, sizeof(m.schedule));
    TEST_ASSERT_TRUE(recording_schedule_allows(true, m.schedule, 100));
}

// Late is counted from when footage became due, not from an older write
static void test_recording_expectation(void) {
    stream_metrics_t m = {.record = true};
    metrics_track_recording(&m, 1000);
    TEST_ASSERT_EQUAL(1000, m.recording_expected_since);
    metrics_track_recording(&m, 1005);
    TEST_ASSERT_EQUAL(1000, m.recording_expected_since);
    m.scheduled = true; // Every hour is off
    metrics_track_recording(&m, 1010);
    TEST_ASSERT_FALSE(m.recording_expected);
    TEST_ASSERT_EQUAL(0, m.recording_expected_since);
    memset(m.schedule, 1, sizeof(m.schedule));
    metrics_track_recording(&m, 9000);
    TEST_ASSERT_EQUAL(9000, m.recording_expected_since);
    m.record = false;
    metrics_track_recording(&m, 9005);
    TEST_ASSERT_EQUAL(0, m.recording_expected_since);
}

static void test_observation_persistence_interval(void) {
    stream_metrics_t m = {0};
    TEST_ASSERT_FALSE(metrics_observation_due(&m, 1000));
    m.last_frame_ts = 1000;
    TEST_ASSERT_TRUE(metrics_observation_due(&m, 1000));
    m.observation_persisted_at = m.persisted_video_at = 1000;
    TEST_ASSERT_FALSE(metrics_observation_due(&m, 1600));
    m.last_frame_ts = 1200;
    TEST_ASSERT_FALSE(metrics_observation_due(&m, 1299));
    TEST_ASSERT_TRUE(metrics_observation_due(&m, 1300));
    m.last_frame_ts = 0;
    m.last_completed_segment_ts = 1250;
    TEST_ASSERT_FALSE(metrics_observation_due(&m, 1299));
    TEST_ASSERT_TRUE(metrics_observation_due(&m, 1300));
    m.persisted_recording_at = 1250;
    TEST_ASSERT_FALSE(metrics_observation_due(&m, 1600));
}

int main(void) {
    UNITY_BEGIN();
    RUN_TEST(test_observation_persistence_interval);
    RUN_TEST(test_history_wrap_and_gaps);
    RUN_TEST(test_recording_boundaries);
    RUN_TEST(test_recording_expectation);
    RUN_TEST(test_reader_windows_and_interruption);
    RUN_TEST(test_partial_failure);
    RUN_TEST(test_parallel_consumers_are_counted_once);
    RUN_TEST(test_sampler_uses_best_available_source_each_interval);
    RUN_TEST(test_counter_reset_does_not_underflow);
    RUN_TEST(test_audio_packets_do_not_make_frozen_video_healthy);
    return UNITY_END();
}
