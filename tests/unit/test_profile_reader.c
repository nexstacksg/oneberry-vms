// SPDX-License-Identifier: GPL-3.0-or-later
#include "unity.h"
#include "video/profile_reader.h"
#include "video/recording_input.h"
#include "video/profile_subscription.h"
#include <libavformat/avformat.h>
#include <libavutil/time.h>
#include <stdatomic.h>
#include <pthread.h>
#include <string.h>

static stream_config_t camera;
static atomic_bool fail_low, stall, blocked, disconnect, wrong_url, resize;
static atomic_int opens[2];

void setUp(void) {
    camera = (stream_config_t){.camera_uuid = "test-camera", .name = "front gate",
        .url = "main", .enabled = true, .streaming_enabled = true};
    fail_low = stall = blocked = disconnect = wrong_url = resize = false;
    opens[0] = opens[1] = 0;
}

void tearDown(void) {
    profile_shutdown();
    TEST_ASSERT_FALSE(wrong_url);
}

int __wrap_avformat_open_input(AVFormatContext **input, const char *url,
                               const AVInputFormat *format, AVDictionary **opts) {
    (void)format;
    (void)opts;
    bool low = strstr(url, "__low") != NULL;
    if (strcmp(url, low ? "rtsp://127.0.0.1:8554/front%20gate__low" :
                          "rtsp://127.0.0.1:8554/front%20gate")) wrong_url = true;
    opens[low]++;
    if (low && fail_low) return AVERROR_EOF;
    for (int i = 0; i < 2; i++) {
        AVStream *s = avformat_new_stream(*input, NULL);
        if (!i) s->codecpar->width = resize ? 1280 : 640;
        s->time_base = (AVRational){1, 1000};
        s->codecpar->codec_type = i ? AVMEDIA_TYPE_AUDIO : AVMEDIA_TYPE_VIDEO;
        s->codecpar->codec_id = i ? AV_CODEC_ID_AAC : AV_CODEC_ID_H264;
        s->codecpar->extradata = av_mallocz(1 + AV_INPUT_BUFFER_PADDING_SIZE);
        s->codecpar->extradata_size = 1;
        s->codecpar->extradata[0] = 42;
    }
    return 0;
}

void __wrap_avformat_close_input(AVFormatContext **input) {
    avformat_free_context(*input);
    *input = NULL;
}

int __wrap_avformat_find_stream_info(AVFormatContext *input, AVDictionary **opts) {
    (void)input;
    (void)opts;
    return 0;
}

int __wrap_av_read_frame(AVFormatContext *input, AVPacket *pkt) {
    av_usleep(2000);
    if (stall) {
        blocked = true;
        while (!input->interrupt_callback.callback(input->interrupt_callback.opaque)) av_usleep(1000);
        return AVERROR_EXIT;
    }
    if (atomic_exchange(&disconnect, false)) return AVERROR_EOF;
    if (resize) input->streams[0]->codecpar->width = 1280;
    av_new_packet(pkt, 4);
    pkt->stream_index = input->streams[0]->nb_frames++ % 2;
    return 0;
}

static profile_stats_t snapshot(stream_profile_role_t role) {
    profile_stats_t stats;
    TEST_ASSERT_TRUE(profile_snapshot(camera.camera_uuid, role, &stats));
    return stats;
}

static void apply(void) {
    TEST_ASSERT_TRUE(profile_reconcile(&camera, 8554));
}

static void test_profiles(void) {
    apply();
    strcpy(camera.secondary_url, "low");
    apply();
    for (int i = 0; i < 200 && !snapshot(PROFILE_SECONDARY).first_video_us; i++) av_usleep(2000);
    profile_stats_t main = snapshot(PROFILE_MAIN), low = snapshot(PROFILE_SECONDARY);
    TEST_ASSERT_TRUE(main.first_video_us && low.first_video_us);
    TEST_ASSERT_EQUAL(0, main.subscribers + low.subscribers);
    apply();
    TEST_ASSERT_EQUAL_UINT64(low.generation, snapshot(PROFILE_SECONDARY).generation);
    fail_low = true;
    strcpy(camera.secondary_url, "replacement");
    apply();
    for (int i = 0; i < 1000 && opens[1] < 3; i++) av_usleep(2000);
    TEST_ASSERT_TRUE(opens[1] >= 3);
    TEST_ASSERT_EQUAL_UINT64(0, snapshot(PROFILE_SECONDARY).first_video_us);
    camera.secondary_url[0] = 0;
    apply();
    TEST_ASSERT_FALSE(profile_snapshot(camera.camera_uuid, PROFILE_SECONDARY, &low));
    fail_low = false;
    strcpy(camera.secondary_url, "low");
    apply();
    for (int i = 0; i < 200 && !snapshot(PROFILE_SECONDARY).first_video_us; i++) av_usleep(2000);
    TEST_ASSERT_TRUE(snapshot(PROFILE_SECONDARY).generation > low.generation);
    TEST_ASSERT_EQUAL_UINT64(main.first_video_us, snapshot(PROFILE_MAIN).first_video_us);
    TEST_ASSERT_TRUE(snapshot(PROFILE_MAIN).video_packets > main.video_packets);
    TEST_ASSERT_EQUAL(1, opens[0]);
    camera.privacy_mode = true;
    apply();
    TEST_ASSERT_FALSE(profile_snapshot(camera.camera_uuid, PROFILE_MAIN, &main));
    TEST_ASSERT_FALSE(profile_snapshot(camera.camera_uuid, PROFILE_SECONDARY, &low));
}

static profile_event_t next(profile_subscription_t *sub, profile_event_type_t expected) {
    profile_event_t event = profile_next(sub);
    TEST_ASSERT_EQUAL(expected, event.type);
    return event;
}

static void test_subscriptions(void) {
    apply();
    profile_subscription_t *video = profile_subscribe(camera.camera_uuid, PROFILE_MAIN, false, 4096, 1000);
    profile_subscription_t *both = profile_subscribe(camera.camera_uuid, PROFILE_MAIN, true, 4096, 1000);
    profile_event_t desc = next(video, PROFILE_DESCRIPTION);
    profile_event_t tracks = next(both, PROFILE_DESCRIPTION);
    TEST_ASSERT_EQUAL(1, desc.description->count);
    TEST_ASSERT_EQUAL(2, tracks.description->count);
    profile_event_t v = next(video, PROFILE_PACKET);
    TEST_ASSERT_EQUAL(0, v.packet->stream_index);
    bool audio = false;
    for (int i = 0; i < 2; i++) {
        profile_event_t p = next(both, PROFILE_PACKET);
        audio |= p.packet->stream_index == 1;
        profile_event_clear(&p);
    }
    TEST_ASSERT_TRUE(audio);
    disconnect = true;
    for (int i = 0; i < 500 && snapshot(PROFILE_MAIN).first_video_us; i++) av_usleep(1000);
    profile_event_t gap = next(video, PROFILE_DISCONTINUITY);
    TEST_ASSERT_EQUAL_UINT64(desc.generation, gap.generation);
    profile_event_t replacement = next(video, PROFILE_DESCRIPTION);
    TEST_ASSERT_TRUE(replacement.generation > desc.generation);
    TEST_ASSERT_EQUAL(42, desc.description->tracks[0].codec->extradata[0]);
    profile_event_t resumed = next(video, PROFILE_PACKET);
    TEST_ASSERT_EQUAL_UINT64(replacement.generation, resumed.generation);
    TEST_ASSERT_EQUAL_UINT64(1, snapshot(PROFILE_MAIN).reconnects);
    profile_event_clear(&resumed);
    profile_event_clear(&replacement);
    profile_event_clear(&desc);
    profile_event_clear(&tracks);
    profile_event_clear(&v);
    profile_unsubscribe(video);
    profile_unsubscribe(both);
}

static void test_format_change(void) {
    apply();
    profile_subscription_t *sub = profile_subscribe(camera.camera_uuid, PROFILE_MAIN, false, 4096, 1000);
    profile_event_t first = next(sub, PROFILE_DESCRIPTION);
    resize = true;
    profile_event_t event;
    do {
        event = profile_next(sub);
        if (event.type != PROFILE_PACKET) break;
        profile_event_clear(&event);
    } while (true);
    TEST_ASSERT_EQUAL(PROFILE_DISCONTINUITY, event.type);
    profile_event_t second = next(sub, PROFILE_DESCRIPTION);
    TEST_ASSERT_TRUE(second.generation > first.generation);
    TEST_ASSERT_EQUAL(640, first.description->tracks[0].codec->width);
    TEST_ASSERT_EQUAL(1280, second.description->tracks[0].codec->width);
    profile_event_clear(&first);
    profile_event_clear(&second);
    profile_unsubscribe(sub);
}

static void test_limits(void) {
    apply();
    for (int i = 0; i < 2; i++) {
        profile_subscription_t *sub = profile_subscribe(camera.camera_uuid, PROFILE_MAIN, true,
                                                         i ? 4096 : 4, i ? 5 : 1000);
        profile_event_t desc = next(sub, PROFILE_DESCRIPTION);
        profile_event_clear(&desc);
        av_usleep(50000);
        next(sub, PROFILE_OVERFLOW);
        profile_unsubscribe(sub);
    }
}

static void *wait_and_release(void *arg) {
    profile_event_t event = profile_next(arg);
    profile_unsubscribe(arg);
    static int unexpected;
    return event.type == PROFILE_CLOSED ? NULL : &unexpected;
}

static void test_cancel_and_remove_in_backoff(void) {
    fail_low = true;
    strcpy(camera.secondary_url, "low");
    apply();
    for (int i = 0; i < 200 && !opens[1]; i++) av_usleep(2000);
    TEST_ASSERT_TRUE(opens[1] > 0);
    profile_subscription_t *sub = profile_subscribe(camera.camera_uuid, PROFILE_SECONDARY, false, 64, 10);
    profile_cancel(sub);
    next(sub, PROFILE_CLOSED);
    profile_unsubscribe(sub);
    int64_t start = av_gettime_relative();
    profile_remove(camera.camera_uuid);
    TEST_ASSERT_TRUE(av_gettime_relative() - start < 400000);
    profile_stats_t stats;
    TEST_ASSERT_FALSE(profile_snapshot(camera.camera_uuid, PROFILE_MAIN, &stats));
    TEST_ASSERT_FALSE(profile_snapshot(camera.camera_uuid, PROFILE_SECONDARY, &stats));
}

static void test_shutdown(void) {
    stall = true;
    apply();
    for (int i = 0; i < 200 && !blocked; i++) av_usleep(2000);
    TEST_ASSERT_TRUE(blocked);
    profile_subscription_t *sub = profile_subscribe(camera.camera_uuid, PROFILE_MAIN, false, 64, 10);
    profile_event_t desc = next(sub, PROFILE_DESCRIPTION);
    profile_event_clear(&desc);
    pthread_t thread;
    TEST_ASSERT_EQUAL(0, pthread_create(&thread, NULL, wait_and_release, sub));
    int64_t start = av_gettime_relative();
    profile_shutdown();
    void *result;
    pthread_join(thread, &result);
    TEST_ASSERT_NULL(result);
    TEST_ASSERT_TRUE(av_gettime_relative() - start < 1000000);
}

static void test_recording_demand(void) {
    strcpy(camera.secondary_url, "low");
    camera.streaming_enabled = false;
    stream_profile_role_t role = PROFILE_SECONDARY;
    profile_stats_t stats;
    TEST_ASSERT_TRUE(profile_set_recording(&camera, 8554, &role));
    apply();
    TEST_ASSERT_FALSE(profile_snapshot(camera.camera_uuid, PROFILE_MAIN, &stats));
    TEST_ASSERT_TRUE(profile_snapshot(camera.camera_uuid, PROFILE_SECONDARY, &stats));
    role = PROFILE_MAIN;
    TEST_ASSERT_TRUE(profile_set_recording(&camera, 8554, &role));
    TEST_ASSERT_FALSE(profile_snapshot(camera.camera_uuid, PROFILE_SECONDARY, &stats));
    TEST_ASSERT_TRUE(profile_snapshot(camera.camera_uuid, PROFILE_MAIN, &stats));
    TEST_ASSERT_TRUE(profile_set_recording(&camera, 8554, NULL));
    TEST_ASSERT_FALSE(profile_snapshot(camera.camera_uuid, PROFILE_MAIN, &stats));
    camera.privacy_mode = true;
    TEST_ASSERT_TRUE(profile_set_recording(&camera, 8554, &role));
    TEST_ASSERT_FALSE(profile_snapshot(camera.camera_uuid, PROFILE_MAIN, &stats));
}

static void test_recording_input(void) {
    strcpy(camera.secondary_url, "low");
    apply();
    recording_input_t source = {0};
    AVFormatContext *tracks = NULL;
    AVPacket *packet = av_packet_alloc();
    source.subscription = profile_subscribe(camera.camera_uuid, PROFILE_MAIN, false, 4096, 1000);
    TEST_ASSERT_EQUAL(0, recording_input_open(&source, &tracks));
    TEST_ASSERT_EQUAL(1, tracks->nb_streams);
    TEST_ASSERT_EQUAL(42, tracks->streams[0]->codecpar->extradata[0]);
    TEST_ASSERT_EQUAL(0, recording_input_read(&source, tracks, packet));
    TEST_ASSERT_EQUAL(0, packet->stream_index);
    av_packet_unref(packet);
    source.generation++;
    TEST_ASSERT_EQUAL(AVERROR_EOF, recording_input_read(&source, tracks, packet));
    avformat_free_context(tracks);
    recording_input_close(&source);

    // A slow writer loses its own queue, never the profile or the other role.
    source.subscription = profile_subscribe(camera.camera_uuid, PROFILE_MAIN, true, 64, 50);
    TEST_ASSERT_EQUAL(0, recording_input_open(&source, &tracks));
    TEST_ASSERT_EQUAL(2, tracks->nb_streams);
    av_usleep(120000);
    TEST_ASSERT_EQUAL(AVERROR_EOF, recording_input_read(&source, tracks, packet));
    avformat_free_context(tracks);
    recording_input_close(&source);
    TEST_ASSERT_EQUAL(0, snapshot(PROFILE_MAIN).subscribers);
    TEST_ASSERT_EQUAL(1, opens[0]);
    TEST_ASSERT_EQUAL(1, opens[1]);
    source.subscription = profile_subscribe(camera.camera_uuid, PROFILE_MAIN, true, 4096, 1000);
    TEST_ASSERT_EQUAL(0, recording_input_open(&source, &tracks));
    TEST_ASSERT_EQUAL(0, recording_input_read(&source, tracks, packet));
    profile_shutdown();
    TEST_ASSERT_EQUAL(42, tracks->streams[0]->codecpar->extradata[0]);
    av_packet_unref(packet);
    TEST_ASSERT_EQUAL(AVERROR_EOF, recording_input_read(&source, tracks, packet));
    avformat_free_context(tracks);
    recording_input_close(&source);
    av_packet_free(&packet);
}

static void test_missing_dts(void) {
    AVFormatContext *tracks = avformat_alloc_context();
    AVStream *stream = avformat_new_stream(tracks, NULL);
    AVPacket *packet = av_packet_alloc();
    stream->time_base = (AVRational){1, 90000};
    stream->avg_frame_rate = (AVRational){15, 1};
    TEST_ASSERT_FALSE(recording_input_fix_dts(packet, stream));
    packet->pts = 163701;
    TEST_ASSERT_TRUE(recording_input_fix_dts(packet, stream));
    TEST_ASSERT_EQUAL_INT64(163701, packet->dts);
    // Two reordered frames at 15 FPS.
    stream->codecpar->video_delay = 2;
    packet->dts = AV_NOPTS_VALUE;
    TEST_ASSERT_TRUE(recording_input_fix_dts(packet, stream));
    TEST_ASSERT_EQUAL_INT64(163701 - 12000, packet->dts);
    packet->dts = 5;
    TEST_ASSERT_TRUE(recording_input_fix_dts(packet, stream));
    TEST_ASSERT_EQUAL_INT64(5, packet->dts);
    av_packet_free(&packet);
    avformat_free_context(tracks);
}

int main(void) {
    UNITY_BEGIN();
    RUN_TEST(test_missing_dts);
    RUN_TEST(test_recording_demand);
    RUN_TEST(test_recording_input);
    RUN_TEST(test_profiles);
    RUN_TEST(test_subscriptions);
    RUN_TEST(test_format_change);
    RUN_TEST(test_limits);
    RUN_TEST(test_cancel_and_remove_in_backoff);
    RUN_TEST(test_shutdown);
    return UNITY_END();
}
