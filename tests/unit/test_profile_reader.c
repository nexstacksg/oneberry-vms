// SPDX-License-Identifier: GPL-3.0-or-later
#include "unity.h"
#include "video/profile_reader.h"
#include "video/recording_input.h"
#include "video/profile_subscription.h"
#include "video/media_memory.h"
#include "../../src/video/profile_internal.h"
#include <libavformat/avformat.h>
#include <libavutil/common.h>
#include <libavutil/time.h>
#include <stdatomic.h>
#include <pthread.h>
#include <string.h>

static stream_config_t camera;
static atomic_bool fail_low, stall, blocked, disconnect, wrong_url, resize, late_picture;
static atomic_int opens[2], open_error;
// Milliseconds the camera pauses, and how far its clock then moves
static atomic_int pause_ms, clock_step_ms;
static atomic_llong clock_ms;

void setUp(void) {
    camera = (stream_config_t){.camera_uuid = "test-camera", .name = "front gate",
        .url = "main", .enabled = true, .streaming_enabled = true};
    fail_low = stall = blocked = disconnect = wrong_url = resize = late_picture = false;
    opens[0] = opens[1] = open_error = pause_ms = clock_step_ms = 0;
    clock_ms = 100000;
}

void tearDown(void) {
    profile_shutdown();
    TEST_ASSERT_FALSE(wrong_url);
    TEST_ASSERT_EQUAL_size_t(0, media_memory_usage(MEDIA_MEMORY_RECORDER).bytes);
    TEST_ASSERT_EQUAL_size_t(0, media_memory_usage(MEDIA_MEMORY_RECORDER).packets);
    TEST_ASSERT_EQUAL_size_t(0, media_memory_usage(MEDIA_MEMORY_RECORDER).queues);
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
    if (open_error) return open_error;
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
        // FFmpeg first hands out the picture its parser was still holding
        if (!atomic_exchange(&late_picture, false)) return AVERROR_EXIT;
        av_new_packet(pkt, 4);
        pkt->stream_index = 0;
        return 0;
    }
    if (atomic_exchange(&disconnect, false)) return AVERROR_EOF;
    if (resize) input->streams[0]->codecpar->width = 1280;
    av_new_packet(pkt, 4);
    pkt->stream_index = input->streams[0]->nb_frames++ % 2;
    if (!pkt->stream_index) {
        int pause = atomic_exchange(&pause_ms, 0);
        av_usleep(pause * 1000);
        clock_ms += pause ? clock_step_ms : 4;
        pkt->dts = pkt->pts = clock_ms;
    }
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

static void wait_failures(unsigned count) {
    for (int i = 0; i < 2000 && snapshot(PROFILE_MAIN).failures < count; i++) av_usleep(2000);
    TEST_ASSERT_TRUE(snapshot(PROFILE_MAIN).failures >= count);
}

// The wrapped open rejects any URL except the local relay, so a direct camera
// connection during an outage would fail in tearDown.
static void test_relay_outage(void) {
    strcpy(camera.url, "rtsp://camera/main");
    open_error = AVERROR(ECONNREFUSED);
    apply();
    wait_failures(3);
    TEST_ASSERT_EQUAL(PROFILE_FAILURE_RELAY_UNAVAILABLE, snapshot(PROFILE_MAIN).failure);
    open_error = AVERROR_HTTP_NOT_FOUND;
    wait_failures(4);
    TEST_ASSERT_EQUAL(PROFILE_FAILURE_SOURCE_UNAVAILABLE, snapshot(PROFILE_MAIN).failure);
    profile_set_alias_missing(camera.camera_uuid, PROFILE_MAIN, true);
    TEST_ASSERT_EQUAL(PROFILE_FAILURE_ALIAS_MISSING, snapshot(PROFILE_MAIN).failure);
    open_error = 0;
    for (int i = 0; i < 5000 && !snapshot(PROFILE_MAIN).first_video_us; i++) av_usleep(2000);
    profile_stats_t stats = snapshot(PROFILE_MAIN);
    TEST_ASSERT_TRUE(stats.first_video_us);
    TEST_ASSERT_EQUAL(PROFILE_FAILURE_NONE, stats.failure);
    TEST_ASSERT_EQUAL(0, stats.failures);
    // A late report cannot mark a delivering profile as missing.
    profile_set_alias_missing(camera.camera_uuid, PROFILE_MAIN, true);
    TEST_ASSERT_EQUAL(PROFILE_FAILURE_NONE, snapshot(PROFILE_MAIN).failure);
    open_error = AVERROR(ECONNREFUSED);
    disconnect = true;
    wait_failures(1);
    profile_failure_t failure = snapshot(PROFILE_MAIN).failure;
    TEST_ASSERT_TRUE(failure == PROFILE_FAILURE_INTERRUPTED || failure == PROFILE_FAILURE_RELAY_UNAVAILABLE);
}

// Opens after a pause of the camera: 1 when the session went on
static int opens_after_pause(int milliseconds, int step) {
    setUp();
    apply();
    for (int i = 0; i < 500 && !snapshot(PROFILE_MAIN).first_video_us; i++) av_usleep(2000);
    clock_step_ms = step;
    pause_ms = milliseconds;
    av_usleep((milliseconds + 1500) * 1000);
    int count = opens[0];
    profile_shutdown();
    return count;
}

static void test_restarted_camera_clock_starts_a_new_session(void) {
    TEST_ASSERT_EQUAL(1, opens_after_pause(1300, 4));      // Held up, then all of it arrives
    TEST_ASSERT_EQUAL(1, opens_after_pause(1300, 1300));   // Pictures lost, same clock
    TEST_ASSERT_EQUAL(2, opens_after_pause(1300, -50000));
    TEST_ASSERT_EQUAL(2, opens_after_pause(1300, 9000000));
    TEST_ASSERT_EQUAL(2, opens_after_pause(1, 9000000));
    TEST_ASSERT_EQUAL(1, opens_after_pause(1, -500));      // Jitter
}

static void test_late_picture_does_not_extend_the_timeout(void) {
    apply();
    for (int i = 0; i < 500 && !snapshot(PROFILE_MAIN).first_video_us; i++) av_usleep(2000);
    late_picture = stall = true;
    int64_t start = av_gettime_relative();
    while (snapshot(PROFILE_MAIN).first_video_us && av_gettime_relative() - start < 15000000) av_usleep(20000);
    TEST_ASSERT_FALSE(late_picture);
    TEST_ASSERT_TRUE(av_gettime_relative() - start < 12000000);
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

// Both readers run without Live View or a consumer, and edits to either
// setting leave their sessions alone.
static void test_live_view_off(void) {
    strcpy(camera.secondary_url, "low");
    camera.streaming_enabled = false;
    apply();
    for (int i = 0; i < 500 && !(snapshot(PROFILE_MAIN).first_video_us &&
                                 snapshot(PROFILE_SECONDARY).first_video_us); i++) av_usleep(2000);
    profile_stats_t main = snapshot(PROFILE_MAIN), low = snapshot(PROFILE_SECONDARY);
    TEST_ASSERT_TRUE(main.first_video_us && low.first_video_us);
    camera.streaming_enabled = true;
    apply();
    camera.record_audio = !camera.record_audio;
    camera.record = true;
    apply();
    av_usleep(20000);
    TEST_ASSERT_EQUAL_UINT64(main.generation, snapshot(PROFILE_MAIN).generation);
    TEST_ASSERT_EQUAL_UINT64(low.generation, snapshot(PROFILE_SECONDARY).generation);
    TEST_ASSERT_TRUE(snapshot(PROFILE_MAIN).video_packets > main.video_packets);
    TEST_ASSERT_EQUAL(1, opens[0]);
    TEST_ASSERT_EQUAL(1, opens[1]);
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
    TEST_ASSERT_TRUE(profile_continuous(source.subscription, source.generation));
    source.generation++;
    TEST_ASSERT_FALSE(profile_continuous(source.subscription, source.generation));
    TEST_ASSERT_EQUAL(AVERROR_EOF, recording_input_read(&source, tracks, packet));
    avformat_free_context(tracks);
    recording_input_close(&source);

    // A slow writer loses its own queue, never the profile or the other role.
    source.subscription = profile_subscribe(camera.camera_uuid, PROFILE_MAIN, true, 64, 50);
    source.timing.last_dts = 99; // A new session must not inherit the old clock
    TEST_ASSERT_EQUAL(0, recording_input_open(&source, &tracks));
    TEST_ASSERT_EQUAL_INT64(AV_NOPTS_VALUE, source.timing.last_dts);
    TEST_ASSERT_EQUAL(2, tracks->nb_streams);
    av_usleep(120000);
    TEST_ASSERT_FALSE(profile_continuous(source.subscription, source.generation));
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

#define NONE AV_NOPTS_VALUE
static AVStream *timed_stream;
static recording_timing_t timing;

static void fix(int64_t pts, int64_t dts, int64_t expected) {
    AVPacket *packet = av_packet_alloc();
    packet->pts = pts;
    packet->dts = dts;
    bool ok = recording_input_fix_dts(&timing, packet, timed_stream);
    int64_t actual = packet->dts;
    av_packet_free(&packet);
    TEST_ASSERT_EQUAL(expected != NONE, ok);
    if (ok) TEST_ASSERT_EQUAL_INT64(expected, actual);
}

// 25 FPS in milliseconds
static void begin_timing(int delay) {
    timed_stream->codecpar->video_delay = delay;
    recording_timing_reset(&timing);
}

static void test_missing_dts(void) {
    AVFormatContext *tracks = avformat_alloc_context();
    timed_stream = avformat_new_stream(tracks, NULL);
    timed_stream->time_base = (AVRational){1, 1000};
    timed_stream->avg_frame_rate = (AVRational){25, 1};

    // No reordering: DTS follows PTS, also across a pause or a lone missing PTS.
    begin_timing(0);
    fix(NONE, NONE, NONE);
    fix(1000, NONE, 1000);
    fix(1040, NONE, 1040);
    fix(NONE, NONE, 1080);
    fix(9000, NONE, 9000);
    fix(9000, NONE, 9001);

    // Reordered GOP with no DTS at all. A fixed offset would go backwards at 40.
    begin_timing(2);
    fix(0, NONE, -80);
    fix(120, NONE, -40);
    fix(40, NONE, 0);
    fix(80, NONE, 40);
    fix(240, NONE, 80);
    fix(NONE, NONE, NONE);

    // Session that opens without DTS, then supplies it, then drops it again.
    begin_timing(1);
    fix(0, NONE, -40);
    fix(120, NONE, 0);
    fix(40, 40, 40);
    fix(80, 80, 80);
    fix(240, NONE, 120);
    fix(160, NONE, 160);
    fix(200, NONE, 200);

    // Distinct frames with equal DTS must both advance the reorder buffer.
    begin_timing(1);
    fix(0, -40, -40);
    fix(120, -40, -40);
    fix(40, NONE, 40);

    // Supplied timestamps win. Only an overshooting estimate moves the next one.
    begin_timing(1);
    fix(0, NONE, -40);
    fix(120, -50, -39);
    fix(40, 5, 5);

    // A supplied step back restarts estimation from the new clock.
    begin_timing(1);
    fix(5000, 4960, 4960);
    fix(100, 60, 60);
    fix(140, NONE, 100);

    // Unknown frame rate still yields ordered timestamps.
    timed_stream->avg_frame_rate = (AVRational){0, 1};
    begin_timing(2);
    fix(0, NONE, -2);
    fix(120, NONE, -1);
    fix(40, NONE, 0);
    fix(80, NONE, 40);
    // Deeper reordering than the stream declares leaves no valid slot.
    begin_timing(0);
    fix(0, NONE, 0);
    fix(120, NONE, 120);
    fix(40, NONE, NONE);
    avformat_free_context(tracks);
}

static void test_shared_queue_ceiling(void) {
    const size_t mib = 1024 * 1024;
    media_memory_set_limit(MEDIA_MEMORY_RECORDER, 2 * mib);
    TEST_ASSERT_TRUE(media_memory_charge_fair(MEDIA_MEMORY_RECORDER, 2 * mib, 0));
    // A stalled queue is refused at the ceiling. A small one still progresses.
    TEST_ASSERT_FALSE(media_memory_charge_fair(MEDIA_MEMORY_RECORDER, 1000, 2 * mib));
    TEST_ASSERT_TRUE(media_memory_charge_fair(MEDIA_MEMORY_RECORDER, 1000, 0));
    media_memory_release(MEDIA_MEMORY_RECORDER, 1000);
    media_memory_release(MEDIA_MEMORY_RECORDER, 2 * mib);
    media_memory_set_limit(MEDIA_MEMORY_RECORDER, 0);
}

static void publish(profile_reader_t *reader, int size) {
    AVPacket *packet = av_packet_alloc();
    TEST_ASSERT_EQUAL_INT(0, av_new_packet(packet, size));
    profile_publish(reader, packet, false);
    av_packet_free(&packet);
}

/* One recorder stops reading and fills the shared budget. The others may still
 * hold up to 1 MiB each, so the pool goes over its limit by a known amount. */
static void test_stalled_queue_leaves_the_others_their_allowance(void) {
    const size_t mib = 1024 * 1024;
    enum { OTHERS = 3 };
    media_memory_set_limit(MEDIA_MEMORY_RECORDER, 4 * mib);
    profile_reader_t stalled = {0}, others[OTHERS] = {0};
    TEST_ASSERT_NOT_NULL(profile_attach(&stalled, false, 16 * mib, 60000));
    for (int i = 0; i < OTHERS; i++) TEST_ASSERT_NOT_NULL(profile_attach(&others[i], false, 16 * mib, 60000));
    media_memory_usage_t use = media_memory_usage(MEDIA_MEMORY_RECORDER);
    TEST_ASSERT_EQUAL_size_t(OTHERS + 1, use.queues);
    TEST_ASSERT_EQUAL_size_t(0, use.excess_bytes);
    TEST_ASSERT_EQUAL_size_t((4 + OTHERS + 1) * mib, use.ceiling_bytes);

    const int piece = 100 * 1024;
    while (media_memory_usage(MEDIA_MEMORY_RECORDER).bytes + 2 * (size_t)piece < 4 * mib) publish(&stalled, piece);
    size_t before = media_memory_usage(MEDIA_MEMORY_RECORDER).bytes;
    for (int i = 0; i < OTHERS; i++) {
        for (int k = 0; k < 10; k++) publish(&others[i], piece);
        TEST_ASSERT_TRUE_MESSAGE(profile_continuous(others[i].subs, 0), "an allowed packet was dropped");
    }
    use = media_memory_usage(MEDIA_MEMORY_RECORDER);
    TEST_ASSERT_GREATER_OR_EQUAL_size_t(before + OTHERS * 10 * (size_t)piece, use.bytes);
    TEST_ASSERT_EQUAL_size_t(use.bytes - 4 * mib, use.excess_bytes);
    TEST_ASSERT_GREATER_THAN_size_t(0, use.excess_bytes);
    TEST_ASSERT_LESS_OR_EQUAL_size_t(use.ceiling_bytes, use.bytes);

    // Tiny packets cost more than their media and count in full.
    profile_reader_t tiny = {0};
    profile_subscription_t *sub = profile_attach(&tiny, false, 16 * mib, 60000);
    TEST_ASSERT_NOT_NULL(sub);
    before = media_memory_usage(MEDIA_MEMORY_RECORDER).bytes;
    size_t most = 0;
    for (int i = 0; i < 10000 && profile_continuous(sub, 0); i++) {
        publish(&tiny, 64);
        most = FFMAX(most, media_memory_usage(MEDIA_MEMORY_RECORDER).bytes - before);
    }
    TEST_ASSERT_FALSE(profile_continuous(sub, 0));
    TEST_ASSERT_LESS_OR_EQUAL_size_t(mib, most);
    profile_detach(&tiny, NULL);
    profile_subscription_free(sub);

    // More than the allowance is refused. That queue loses its video, no other does.
    publish(&others[0], piece);
    TEST_ASSERT_FALSE(profile_continuous(others[0].subs, 0));
    for (int i = 1; i < OTHERS; i++) TEST_ASSERT_TRUE(profile_continuous(others[i].subs, 0));
    TEST_ASSERT_TRUE(profile_continuous(stalled.subs, 0));
    publish(&stalled, piece);
    TEST_ASSERT_FALSE(profile_continuous(stalled.subs, 0));

    profile_subscription_t *subs[] = {stalled.subs, others[0].subs, others[1].subs, others[2].subs};
    profile_detach(&stalled, NULL);
    for (int i = 0; i < OTHERS; i++) profile_detach(&others[i], NULL);
    for (int i = 0; i < OTHERS + 1; i++) profile_subscription_free(subs[i]);
    use = media_memory_usage(MEDIA_MEMORY_RECORDER);
    TEST_ASSERT_EQUAL_size_t(0, use.bytes);
    TEST_ASSERT_EQUAL_size_t(0, use.packets);
    TEST_ASSERT_EQUAL_size_t(0, use.queues);
    TEST_ASSERT_EQUAL_size_t(0, use.excess_bytes);
    TEST_ASSERT_GREATER_THAN_size_t(4 * mib, use.peak_bytes);
    media_memory_set_limit(MEDIA_MEMORY_RECORDER, 0);
}

static atomic_bool churning;
static void *churn_subscriptions(void *arg) {
    (void)arg;
    while (churning) {
        profile_subscription_t *sub = profile_subscribe(camera.camera_uuid, PROFILE_MAIN, true, 4096, 1000);
        for (int i = 0; sub && i < 5; i++) {
            profile_event_t event = profile_next_timeout(sub, 5);
            profile_event_clear(&event);
        }
        if (sub) profile_unsubscribe(sub);
    }
    return NULL;
}

// Unsubscribing during publication, while privacy mode removes the reader.
static void test_churn_with_privacy_changes(void) {
    pthread_t threads[4];
    churning = true;
    apply();
    for (int i = 0; i < 4; i++) pthread_create(&threads[i], NULL, churn_subscriptions, NULL);
    for (int i = 0; i < 20; i++) {
        camera.privacy_mode = i % 2;
        // The churn threads read only the UUID.
        apply();
        av_usleep(20000);
    }
    churning = false;
    for (int i = 0; i < 4; i++) pthread_join(threads[i], NULL);
}

int main(void) {
    UNITY_BEGIN();
    RUN_TEST(test_missing_dts);
    RUN_TEST(test_live_view_off);
    RUN_TEST(test_recording_input);
    RUN_TEST(test_profiles);
    RUN_TEST(test_subscriptions);
    RUN_TEST(test_format_change);
    RUN_TEST(test_limits);
    RUN_TEST(test_cancel_and_remove_in_backoff);
    RUN_TEST(test_relay_outage);
    RUN_TEST(test_restarted_camera_clock_starts_a_new_session);
    RUN_TEST(test_late_picture_does_not_extend_the_timeout);
    RUN_TEST(test_shutdown);
    RUN_TEST(test_shared_queue_ceiling);
    RUN_TEST(test_stalled_queue_leaves_the_others_their_allowance);
    RUN_TEST(test_churn_with_privacy_changes);
    return UNITY_END();
}
