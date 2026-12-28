#define _POSIX_C_SOURCE 200809L

#include <stdio.h>
#include <stdlib.h>
#include <inttypes.h>
#include <string.h>
#include <unistd.h>

#include <libavcodec/avcodec.h>
#include <libavutil/imgutils.h>

#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <sys/stat.h>
#include <libavutil/common.h>
#include <libavutil/intreadwrite.h>
#include <libavutil/mem.h>

#include "unity.h"
#include "pread_fault.h"
#include "core/config.h"
#include "video/mp4_segment_recorder.h"
#include "video/mp4_writer.h"
#include "video/mp4_writer_internal.h"

static char test_dir[128];
static char source_path[160];
static char output_path[160];
static AVFormatContext *input;
static segment_info_t segment;
static bool saved_faststart;
static int write_calls, fail_write_at;

int __real_av_interleaved_write_frame(AVFormatContext *context, AVPacket *packet);

/* Passes through until a test asks one write to fail, then keeps succeeding:
 * only the recorder's reaction to that error can end the segment early. */
int __wrap_av_interleaved_write_frame(AVFormatContext *context, AVPacket *packet) {
    if (fail_write_at > 0 && ++write_calls == fail_write_at) return AVERROR(EROFS);
    return __real_av_interleaved_write_frame(context, packet);
}

int64_t __real_av_gettime_relative(void);
static int64_t clock_step, clock_ahead, late_start;
int64_t __wrap_av_gettime_relative(void) {
    clock_ahead += clock_step;
    int64_t now = __real_av_gettime_relative() + clock_ahead;
    clock_ahead += late_start;  // From the second call on
    late_start = 0;
    return now;
}

/* A camera on a clock the test controls, and how long footage in the file has
 * waited for a sync. Packets come at 24 per second. When stalled, each read
 * times out after 250 ms as an idle recorder queue does. */
static struct {
    bool on, hold;            // Stall at the first footage written after a sync
    bool blocking;            // Stall inside one read, as FFmpeg's own network input does
    int stall_reads;          // How many reads the stall lasts
    int stalled, syncs_before_stall, syncs_in_stall;
    int64_t synced_size, dirty_since;
    int64_t oldest_attempt_us, oldest_completion_us;
} camera;

static int64_t slow_sync_us;
static bool blocking_input;

static int64_t file_size(int fd) {
    struct stat st;
    return fstat(fd, &st) ? -1 : st.st_size;
}

int __real_fdatasync(int fd);
static int sync_calls, fail_sync_at;
int __wrap_fdatasync(int fd) {
    if (camera.dirty_since >= 0) {
        int64_t age = clock_ahead - camera.dirty_since;
        camera.oldest_attempt_us = FFMAX(camera.oldest_attempt_us, age);
        camera.oldest_completion_us = FFMAX(camera.oldest_completion_us, age + slow_sync_us);
    }
    clock_ahead += slow_sync_us;
    if (++sync_calls == fail_sync_at) {
        errno = EIO;
        return -1;
    }
    camera.synced_size = file_size(fd);
    camera.dirty_since = -1;
    return __real_fdatasync(fd);
}

int __real_recording_input_read(recording_input_t *source, AVFormatContext *tracks, AVPacket *packet);
int __wrap_recording_input_read(recording_input_t *source, AVFormatContext *tracks, AVPacket *packet) {
    if (!camera.on) return __real_recording_input_read(source, tracks, packet);
    struct stat st;
    bool dirty = !stat(output_path, &st) && st.st_size > camera.synced_size;
    if (dirty && camera.dirty_since < 0) camera.dirty_since = clock_ahead;
    if (dirty) camera.oldest_attempt_us = FFMAX(camera.oldest_attempt_us, clock_ahead - camera.dirty_since);
    if (camera.hold && (camera.stalled || (dirty && sync_calls > 1)) && camera.stalled < camera.stall_reads) {
        if (!camera.stalled++) camera.syncs_before_stall = sync_calls;
        camera.syncs_in_stall = sync_calls - camera.syncs_before_stall;
        clock_ahead += 250000;
        if (!camera.blocking) return AVERROR(EAGAIN);
        // FFmpeg polls this callback on the reading thread while it waits.
        for (; camera.stalled < camera.stall_reads; camera.stalled++) {
            if (tracks->interrupt_callback.callback(tracks->interrupt_callback.opaque)) return AVERROR_EXIT;
            if (camera.dirty_since >= 0)
                camera.oldest_attempt_us = FFMAX(camera.oldest_attempt_us, clock_ahead - camera.dirty_since);
            clock_ahead += 250000;
        }
    }
    clock_ahead += 1000000 / 24;
    return __real_recording_input_read(source, tracks, packet);
}

int __real_open(const char *path, int flags, ...);
static bool fail_index_open;
int __wrap_open(const char *path, int flags, ...) {
    if (fail_index_open && (flags & O_ACCMODE) == O_RDONLY && !strcmp(path, output_path)) {
        errno = EMFILE;
        return -1;
    }
    va_list list;
    va_start(list, flags);
    mode_t mode = flags & O_CREAT ? va_arg(list, mode_t) : 0;
    va_end(list);
    return __real_open(path, flags, mode);
}

void setUp(void) {
    clock_step = late_start = 0;
    sync_calls = fail_sync_at = 0;
    pread_fault_set(PREAD_OK, 0, 0);
    file_fault_set(NULL);
    memset(&camera, 0, sizeof(camera));
    camera.dirty_since = -1;
    fail_index_open = false;
    slow_sync_us = 0;
    blocking_input = false;
    saved_faststart = config_get_mp4_faststart(&g_config);
    config_set_mp4_faststart(&g_config, true);
    strcpy(test_dir, "/tmp/lightnvr_segment_boundaries_XXXXXX");
    TEST_ASSERT_NOT_NULL(mkdtemp(test_dir));
    snprintf(source_path, sizeof(source_path), "%s/source.mp4", test_dir);
    snprintf(output_path, sizeof(output_path), "%s/segment.mp4", test_dir);
    memset(&segment, 0, sizeof(segment));
    input = NULL;
}

void tearDown(void) {
    config_set_mp4_faststart(&g_config, saved_faststart);
    config_set_mp4_fragmented(&g_config, false);
    fmp4_index_clear(&segment.index);
    avformat_close_input(&input);
    av_packet_free(&segment.pending_video_keyframe);
    unlink(source_path);
    unlink(output_path);
    rmdir(test_dir);
}

static void write_encoded_packets(AVCodecContext *encoder,
                                  AVFormatContext *output, AVPacket *packet) {
    int ret;
    while ((ret = avcodec_receive_packet(encoder, packet)) >= 0) {
        av_packet_rescale_ts(packet, encoder->time_base,
                            output->streams[0]->time_base);
        packet->stream_index = 0;
        TEST_ASSERT_EQUAL_INT(0, av_interleaved_write_frame(output, packet));
    }
    TEST_ASSERT_TRUE(ret == AVERROR(EAGAIN) || ret == AVERROR_EOF);
}

/* Use the native MPEG-4 encoder to exercise the real demux/record/mux path
 * without an external ffmpeg executable or camera. Boundary handling is shared
 * by codecs; the reported HEVC camera has this same 24 FPS / 10 second GOP. */
static void open_fixture(int keyframe_interval_seconds) {
    const AVCodec *codec = avcodec_find_encoder(AV_CODEC_ID_MPEG4);
    TEST_ASSERT_NOT_NULL(codec);
    AVCodecContext *encoder = avcodec_alloc_context3(codec);
    AVFormatContext *output = NULL;
    AVFrame *frame = av_frame_alloc();
    AVPacket *packet = av_packet_alloc();
    TEST_ASSERT_NOT_NULL(encoder);
    TEST_ASSERT_NOT_NULL(frame);
    TEST_ASSERT_NOT_NULL(packet);

    encoder->width = 32;
    encoder->height = 32;
    encoder->pix_fmt = AV_PIX_FMT_YUV420P;
    encoder->time_base = (AVRational){1, 24};
    encoder->gop_size = keyframe_interval_seconds * 24;
    encoder->max_b_frames = 0;
    encoder->flags |= AV_CODEC_FLAG_GLOBAL_HEADER;
    TEST_ASSERT_EQUAL_INT(0, avcodec_open2(encoder, codec, NULL));

    TEST_ASSERT_EQUAL_INT(0, avformat_alloc_output_context2(
        &output, NULL, "mp4", source_path));
    AVStream *stream = avformat_new_stream(output, NULL);
    TEST_ASSERT_NOT_NULL(stream);
    stream->time_base = encoder->time_base;
    TEST_ASSERT_EQUAL_INT(0, avcodec_parameters_from_context(
        stream->codecpar, encoder));
    TEST_ASSERT_EQUAL_INT(0, avio_open(&output->pb, source_path, AVIO_FLAG_WRITE));
    TEST_ASSERT_EQUAL_INT(0, avformat_write_header(output, NULL));

    frame->format = encoder->pix_fmt;
    frame->width = encoder->width;
    frame->height = encoder->height;
    TEST_ASSERT_EQUAL_INT(0, av_frame_get_buffer(frame, 0));
    for (int i = 0; i < 160 * 24; ++i) {
        TEST_ASSERT_EQUAL_INT(0, av_frame_make_writable(frame));
        for (int y = 0; y < frame->height; ++y)
            memset(frame->data[0] + y * frame->linesize[0], 80, frame->width);
        for (int plane = 1; plane < 3; ++plane)
            for (int y = 0; y < frame->height / 2; ++y)
                memset(frame->data[plane] + y * frame->linesize[plane],
                       128, frame->width / 2);
        frame->pts = i;
        frame->pict_type = i % encoder->gop_size == 0
            ? AV_PICTURE_TYPE_I : AV_PICTURE_TYPE_P;
        TEST_ASSERT_EQUAL_INT(0, avcodec_send_frame(encoder, frame));
        write_encoded_packets(encoder, output, packet);
    }
    TEST_ASSERT_EQUAL_INT(0, avcodec_send_frame(encoder, NULL));
    write_encoded_packets(encoder, output, packet);
    TEST_ASSERT_EQUAL_INT(0, av_write_trailer(output));
    avio_closep(&output->pb);
    avformat_free_context(output);
    avcodec_free_context(&encoder);
    av_frame_free(&frame);
    av_packet_free(&packet);

    TEST_ASSERT_EQUAL_INT(0, avformat_open_input(&input, source_path, NULL, NULL));
    TEST_ASSERT_GREATER_OR_EQUAL(0, avformat_find_stream_info(input, NULL));
}

static void record_and_check_boundary(int duration, int expected_camera_seconds,
                                      int expected_segment_seconds) {
    /* Each segment owns a fresh path; this fixture reuses its scratch name. */
    unlink(output_path);
    TEST_ASSERT_EQUAL_INT(0, record_segment(
        source_path, output_path, duration, 0, &input, &segment,
        NULL, NULL, NULL, NULL));
    TEST_ASSERT_NOT_NULL(input);
    TEST_ASSERT_TRUE(segment.last_frame_was_key);
    TEST_ASSERT_NOT_NULL(segment.pending_video_keyframe);
    TEST_ASSERT_EQUAL_INT64(av_rescale_q(
        expected_camera_seconds, (AVRational){1, 1}, input->streams[0]->time_base),
        segment.pending_video_keyframe->dts);

    AVFormatContext *recorded = NULL;
    AVPacket *packet = av_packet_alloc();
    TEST_ASSERT_NOT_NULL(packet);
    TEST_ASSERT_EQUAL_INT(0, avformat_open_input(
        &recorded, output_path, NULL, NULL));
    int video_packets = 0;
    while (av_read_frame(recorded, packet) >= 0) {
        if (packet->stream_index == 0) {
            if (video_packets == 0)
                TEST_ASSERT_TRUE(packet->flags & AV_PKT_FLAG_KEY);
            ++video_packets;
        }
        av_packet_unref(packet);
    }
    /* Oneberry: the boundary keyframe is not written twice. It is held back
     * (pending_video_keyframe, checked above) and opens the next file, so each
     * file holds exactly the frames from its own first keyframe up to, but not
     * including, the next boundary keyframe: nothing vanishes, nothing repeats. */
    TEST_ASSERT_EQUAL_INT(expected_segment_seconds * 24, video_packets);
    TEST_ASSERT_INT64_WITHIN(1000, (int64_t)expected_segment_seconds * AV_TIME_BASE,
                             segment.video_duration_us);
    av_packet_free(&packet);
    avformat_close_input(&recorded);
}

static void check_faststart_layout(bool enabled) {
    FILE *file = fopen(output_path, "rb");
    TEST_ASSERT_NOT_NULL(file);
    long moov = -1, mdat = -1;
    unsigned char header[8];
    while (fread(header, 1, sizeof(header), file) == sizeof(header)) {
        long offset = ftell(file) - 8;
        uint32_t size = ((uint32_t)header[0] << 24) |
                        ((uint32_t)header[1] << 16) |
                        ((uint32_t)header[2] << 8) | header[3];
        if (!memcmp(header + 4, "moov", 4)) moov = offset;
        if (!memcmp(header + 4, "mdat", 4)) mdat = offset;
        if (size < 8 || fseek(file, size - 8, SEEK_CUR) != 0) break;
    }
    fclose(file);
    TEST_ASSERT_GREATER_OR_EQUAL(0, moov);
    TEST_ASSERT_GREATER_OR_EQUAL(0, mdat);
    TEST_ASSERT_EQUAL(enabled, moov < mdat);
}

void test_segments_snapshot_live_faststart_setting_at_open(void) {
    open_fixture(10);
    record_and_check_boundary(30, 30, 30);
    check_faststart_layout(true);
    config_set_mp4_faststart(&g_config, false);
    record_and_check_boundary(30, 60, 30);
    check_faststart_layout(false);
}

void test_waiting_for_the_camera_does_not_move_the_end(void) {
    open_fixture(2);
    late_start = 4000000;
    record_and_check_boundary(30, 26, 26);
    // The next file opens with the picture that ended this one
    record_and_check_boundary(30, 56, 30);
}

void test_writer_keeps_faststart_snapshot_after_live_update(void) {
    open_fixture(10);
    AVPacket *packet = av_packet_alloc();
    TEST_ASSERT_NOT_NULL(packet);
    TEST_ASSERT_EQUAL_INT(0, av_read_frame(input, packet));
    TEST_ASSERT_TRUE(packet->flags & AV_PKT_FLAG_KEY);

    for (int enabled = 0; enabled <= 1; ++enabled) {
        config_set_mp4_faststart(&g_config, enabled);
        mp4_writer_t *writer = mp4_writer_create(output_path, "faststart-test");
        TEST_ASSERT_NOT_NULL(writer);
        mp4_writer_set_audio(writer, 0);
        TEST_ASSERT_EQUAL_INT(0, mp4_writer_initialize(
            writer, packet, input->streams[0]));
        TEST_ASSERT_EQUAL_INT(0, mp4_writer_write_packet(
            writer, packet, input->streams[0]));
        // Changing the setting while open must not change this file's layout.
        config_set_mp4_faststart(&g_config, !enabled);
        mp4_writer_close(writer);
        check_faststart_layout(enabled);
        unlink(output_path);
    }
    av_packet_free(&packet);
}

// Reordered frames keep their composition offsets when a writer rebases them.
void test_writer_preserves_reordered_timing(void) {
    static const int pts[] = {0, 120, 40, 80}, dts[] = {-80, -40, 0, 40};
    open_fixture(10);
    AVStream *stream = input->streams[0];
    const AVRational milli = {1, 1000};
    mp4_writer_t *writer = mp4_writer_create(output_path, "reorder-test");
    AVPacket *packet = av_packet_alloc();
    mp4_writer_set_audio(writer, 0);
    for (int i = 0; i < 4; i++) {
        TEST_ASSERT_EQUAL_INT(0, av_read_frame(input, packet));
        packet->pts = av_rescale_q(5000 + pts[i], milli, stream->time_base);
        packet->dts = av_rescale_q(5000 + dts[i], milli, stream->time_base);
        if (!i) TEST_ASSERT_EQUAL_INT(0, mp4_writer_initialize(writer, packet, stream));
        TEST_ASSERT_EQUAL_INT(0, mp4_writer_write_packet(writer, packet, stream));
        av_packet_unref(packet);
    }
    mp4_writer_close(writer);

    AVFormatContext *recorded = NULL;
    TEST_ASSERT_EQUAL_INT(0, avformat_open_input(&recorded, output_path, NULL, NULL));
    AVRational base = recorded->streams[0]->time_base;
    int64_t first = 0;
    for (int i = 0; i < 4; i++) {
        TEST_ASSERT_EQUAL_INT(0, av_read_frame(recorded, packet));
        if (!i) first = packet->pts;
        TEST_ASSERT_INT64_WITHIN(1, pts[i], av_rescale_q(packet->pts - first, base, milli));
        TEST_ASSERT_INT64_WITHIN(1, pts[i] - dts[i],
                                 av_rescale_q(packet->pts - packet->dts, base, milli));
        av_packet_unref(packet);
    }
    avformat_close_input(&recorded);
    av_packet_free(&packet);
}

void test_keyframe_at_duration_closes_current_segment_and_starts_next(void) {
    open_fixture(10);
    record_and_check_boundary(30, 30, 30);
    record_and_check_boundary(30, 60, 30);
}

void test_live_duration_change_preserves_boundary_keyframe(void) {
    open_fixture(10);
    record_and_check_boundary(60, 60, 60);
    record_and_check_boundary(90, 150, 90);
}

void test_non_keyframe_at_duration_waits_for_next_keyframe(void) {
    open_fixture(8);
    record_and_check_boundary(30, 32, 32);
    record_and_check_boundary(30, 64, 32);
}

void test_read_only_storage_write_stops_the_segment(void) {
    open_fixture(10);
    write_calls = 0;
    fail_write_at = 10;
    int result = record_segment(source_path, output_path, 30, 0, &input, &segment,
                                NULL, NULL, NULL, NULL);
    fail_write_at = 0;
    TEST_ASSERT_LESS_THAN_INT(0, result);
    TEST_ASSERT_EQUAL_INT(10, write_calls);
}

static void assert_existing_footage(void) {
    char bytes[32] = {0};
    FILE *file = fopen(output_path, "rb");
    TEST_ASSERT_NOT_NULL(file);
    TEST_ASSERT_EQUAL_UINT(18, fread(bytes, 1, sizeof(bytes), file));
    TEST_ASSERT_EQUAL_STRING("protected footage\n", bytes);
    fclose(file);
}

void test_both_writers_refuse_existing_footage(void) {
    open_fixture(10);
    FILE *file = fopen(output_path, "wb");
    TEST_ASSERT_NOT_NULL(file);
    TEST_ASSERT_EQUAL_UINT(18, fwrite("protected footage\n", 1, 18, file));
    fclose(file);
    TEST_ASSERT_EQUAL_INT(AVERROR(EEXIST), record_segment(
        source_path, output_path, 30, 0, &input, &segment,
        NULL, NULL, NULL, NULL));
    assert_existing_footage();
    /* record_segment closes the input on failure; reopen for the packet writer. */
    TEST_ASSERT_EQUAL_INT(0, avformat_open_input(&input, source_path, NULL, NULL));
    TEST_ASSERT_GREATER_OR_EQUAL(0, avformat_find_stream_info(input, NULL));
    AVPacket *packet = av_packet_alloc();
    TEST_ASSERT_EQUAL_INT(0, av_read_frame(input, packet));
    mp4_writer_t *writer = mp4_writer_create(output_path, "collision-test");
    TEST_ASSERT_NOT_NULL(writer);
    mp4_writer_set_audio(writer, 0);
    TEST_ASSERT_LESS_THAN_INT(0, mp4_writer_initialize(writer, packet, input->streams[0]));
    mp4_writer_close(writer);
    av_packet_free(&packet);
    assert_existing_footage();
}

// A byte-stream source keeps received data in its read buffer across segments.
void test_boundary_keeps_buffered_input(void) {
    open_fixture(10);
    char stream_path[176];
    snprintf(stream_path, sizeof(stream_path), "%s/source.mkv", test_dir);
    AVFormatContext *output = NULL;
    AVPacket *packet = av_packet_alloc();
    TEST_ASSERT_EQUAL_INT(0, avformat_alloc_output_context2(&output, NULL, "matroska", stream_path));
    AVStream *stream = avformat_new_stream(output, NULL);
    TEST_ASSERT_EQUAL_INT(0, avcodec_parameters_copy(stream->codecpar, input->streams[0]->codecpar));
    stream->codecpar->codec_tag = 0;
    TEST_ASSERT_EQUAL_INT(0, avio_open(&output->pb, stream_path, AVIO_FLAG_WRITE));
    TEST_ASSERT_EQUAL_INT(0, avformat_write_header(output, NULL));
    while (av_read_frame(input, packet) >= 0) {
        av_packet_rescale_ts(packet, input->streams[0]->time_base, stream->time_base);
        TEST_ASSERT_EQUAL_INT(0, av_interleaved_write_frame(output, packet));
    }
    TEST_ASSERT_EQUAL_INT(0, av_write_trailer(output));
    avio_closep(&output->pb);
    avformat_free_context(output);
    av_packet_free(&packet);
    avformat_close_input(&input);
    TEST_ASSERT_EQUAL_INT(0, avformat_open_input(&input, stream_path, NULL, NULL));
    TEST_ASSERT_GREATER_OR_EQUAL_INT(0, avformat_find_stream_info(input, NULL));
    unlink(stream_path);
    record_and_check_boundary(30, 30, 30);
    record_and_check_boundary(30, 60, 30);
    record_and_check_boundary(30, 90, 30);
}

static fmp4_index_t scan(const char *path, int *result) {
    fmp4_index_t index = {0};
    int fd = open(path, O_RDONLY);
    TEST_ASSERT_GREATER_OR_EQUAL_INT(0, fd);
    *result = fmp4_index_update(&index, fd);
    close(fd);
    return index;
}

static void copy_prefix(const char *to, int64_t size) {
    FILE *in = fopen(output_path, "rb"), *out = fopen(to, "wb");
    TEST_ASSERT_NOT_NULL(in);
    TEST_ASSERT_NOT_NULL(out);
    for (int byte; size-- > 0 && (byte = fgetc(in)) != EOF;) fputc(byte, out);
    fclose(in);
    TEST_ASSERT_EQUAL_INT(0, fclose(out));
}

static bool unsaved; // What the last recovery said about the disk
static int64_t recover(const char *path) {
    return fmp4_recover(path, &unsaved);
}

static int count_packets(const char *path) {
    AVFormatContext *recorded = NULL;
    AVPacket *packet = av_packet_alloc();
    TEST_ASSERT_EQUAL_INT(0, avformat_open_input(&recorded, path, NULL, NULL));
    int packets = 0;
    while (av_read_frame(recorded, packet) >= 0) {
        packets++;
        av_packet_unref(packet);
    }
    av_packet_free(&packet);
    avformat_close_input(&recorded);
    return packets;
}

// Closing gives an ordinary file with the same boundaries as the normal writer.
void test_fragmented_segments_keep_boundaries(void) {
    config_set_mp4_fragmented(&g_config, true);
    open_fixture(10);
    record_and_check_boundary(30, 30, 30);
    check_faststart_layout(false);
    record_and_check_boundary(30, 60, 30);
    int result;
    fmp4_index_t index = scan(output_path, &result);
    TEST_ASSERT_EQUAL_INT(-EINVAL, result);
    TEST_ASSERT_EQUAL_INT64(-EINVAL, recover(output_path));
    fmp4_index_clear(&index);
}

static char open_path[176];
static fmp4_index_t open_index;

// Keep a copy of the growing file, as a crash would leave it.
static void snapshot_growing_file(void *context) {
    (void)context;
    if (segment.index.count == open_index.count || segment.index.count > 6) return;
    av_freep(&open_index.fragments);
    open_index = segment.index;
    open_index.fragments = av_memdup(segment.index.fragments,
                                     segment.index.count * sizeof(*segment.index.fragments));
    struct stat st;
    TEST_ASSERT_EQUAL_INT(0, stat(output_path, &st));
    copy_prefix(open_path, st.st_size);
}

/* A stop or reconnect can end a file before its first fragment is complete. */
void test_file_closed_before_its_first_fragment_keeps_its_pictures(void) {
    open_fixture(1);
    for (int fragmented = 0; fragmented < 2; fragmented++) {
        config_set_mp4_fragmented(&g_config, fragmented);
        TEST_ASSERT_GREATER_OR_EQUAL(0, av_seek_frame(input, 0,
            av_rescale_q(159, (AVRational){1, 1}, input->streams[0]->time_base), AVSEEK_FLAG_BACKWARD));
        unlink(output_path);
        (void)record_segment(source_path, output_path, 30, 0, &input, &segment, NULL, NULL, NULL, NULL);
        TEST_ASSERT_EQUAL_INT(24, count_packets(output_path));
        av_packet_free(&segment.pending_video_keyframe);
        if (!input) {
            TEST_ASSERT_EQUAL_INT(0, avformat_open_input(&input, source_path, NULL, NULL));
            TEST_ASSERT_GREATER_OR_EQUAL(0, avformat_find_stream_info(input, NULL));
        }
    }
}

void test_growing_file_is_indexed_and_recovers(void) {
    config_set_mp4_fragmented(&g_config, true);
    open_fixture(5);
    snprintf(open_path, sizeof(open_path), "%s/open.mp4", test_dir);
    TEST_ASSERT_EQUAL_INT(0, record_segment(source_path, output_path, 60, 0, &input, &segment,
                                            NULL, snapshot_growing_file, NULL, NULL));
    // Fragments cover the time without holes and none exceeds the limit.
    TEST_ASSERT_EQUAL_UINT(6, open_index.count);
    int64_t expected = 0;
    int keyframes = 0;
    for (size_t i = 0; i < open_index.count; i++) {
        const fmp4_fragment_t *fragment = &open_index.fragments[i];
        TEST_ASSERT_INT64_WITHIN(2000, expected, fragment->start_us);
        TEST_ASSERT_TRUE(fragment->duration_us <= 4100000);
        expected += fragment->duration_us;
        if (fragment->keyframe_us >= 0) keyframes++;
    }
    TEST_ASSERT_INT_WITHIN(1, (int)(expected / 5000000) + 1, keyframes);
    int64_t found = fmp4_index_seek(&open_index, 11000000);
    TEST_ASSERT_GREATER_OR_EQUAL_INT64(0, found);
    TEST_ASSERT_INT64_WITHIN(2000, 10000000, open_index.fragments[found].keyframe_us);
    TEST_ASSERT_EQUAL_INT64(-1, fmp4_index_seek(&open_index, -1));

    // The live entries match a rebuild from the file alone.
    int result;
    fmp4_index_t rebuilt = scan(open_path, &result);
    TEST_ASSERT_EQUAL_INT((int)open_index.count, result);
    TEST_ASSERT_EQUAL_INT64(open_index.end, rebuilt.end);
    TEST_ASSERT_EQUAL_MEMORY(open_index.fragments, rebuilt.fragments,
                             rebuilt.count * sizeof(*rebuilt.fragments));

    // Cut the file everywhere that matters: only whole fragments survive.
    const fmp4_fragment_t *last = &rebuilt.fragments[rebuilt.count - 1];
    struct stat st;
    copy_prefix(output_path, 0);
    rename(open_path, output_path);
    int64_t cuts[] = {last->offset + last->size - 1, last->offset + 100, last->offset + 4, last->offset};
    for (size_t i = 0; i < sizeof(cuts) / sizeof(cuts[0]); i++) {
        copy_prefix(open_path, cuts[i]);
        TEST_ASSERT_INT64_WITHIN(1, last->start_us, recover(open_path));
        TEST_ASSERT_EQUAL_INT(0, stat(open_path, &st));
        TEST_ASSERT_EQUAL_INT64(last->offset, st.st_size);
        TEST_ASSERT_INT_WITHIN(1, (int)(last->start_us * 24 / 1000000), count_packets(open_path));
    }
    copy_prefix(open_path, rebuilt.init_offset + 10);
    TEST_ASSERT_LESS_THAN_INT64(0, recover(open_path));

    // Every damaged length must end the index, never read past it.
    copy_prefix(open_path, last->offset + last->size);
    for (int64_t at = 0; at < rebuilt.fragments[1].offset + 400; at += 3) {
        int fd = open(open_path, O_RDWR);
        unsigned char old[4], bad[4] = {0xff, 0xff, 0xff, 0xf0};
        TEST_ASSERT_EQUAL_INT(4, pread(fd, old, 4, at));
        TEST_ASSERT_EQUAL_INT(4, pwrite(fd, bad, 4, at));
        fmp4_index_t damaged = {0};
        (void)fmp4_index_update(&damaged, fd);
        TEST_ASSERT_TRUE(damaged.end <= last->offset + last->size);
        fmp4_index_clear(&damaged);
        TEST_ASSERT_EQUAL_INT(4, pwrite(fd, old, 4, at));
        close(fd);
    }
    fmp4_index_clear(&rebuilt);
    av_freep(&open_index.fragments);
    memset(&open_index, 0, sizeof(open_index));
    unlink(open_path);
}

typedef struct {
    unsigned char *data;
    size_t size;
} contents_t;

static contents_t read_all(const char *path) {
    struct stat st;
    TEST_ASSERT_EQUAL_INT(0, stat(path, &st));
    contents_t file = {malloc((size_t)st.st_size + 1), (size_t)st.st_size};
    FILE *in = fopen(path, "rb");
    TEST_ASSERT_NOT_NULL(in);
    TEST_ASSERT_EQUAL_size_t(file.size, fread(file.data, 1, file.size, in));
    fclose(in);
    return file;
}

static void write_all(const char *path, const unsigned char *data, size_t size) {
    FILE *out = fopen(path, "wb");
    TEST_ASSERT_NOT_NULL(out);
    TEST_ASSERT_EQUAL_size_t(size, fwrite(data, 1, size, out));
    TEST_ASSERT_EQUAL_INT(0, fclose(out));
}

static void assert_unchanged(const char *path, const unsigned char *data, size_t size) {
    contents_t now = read_all(path);
    TEST_ASSERT_EQUAL_size_t(size, now.size);
    TEST_ASSERT_EQUAL_MEMORY(data, now.data, size);
    free(now.data);
}

// Leaves output_path as a crash would: whole fragments and no closing index.
static contents_t interrupted_recording(fmp4_index_t *index) {
    config_set_mp4_fragmented(&g_config, true);
    open_fixture(5);
    snprintf(open_path, sizeof(open_path), "%s/open.mp4", test_dir);
    TEST_ASSERT_EQUAL_INT(0, record_segment(source_path, output_path, 60, 0, &input, &segment,
                                            NULL, snapshot_growing_file, NULL, NULL));
    av_freep(&open_index.fragments);
    memset(&open_index, 0, sizeof(open_index));
    TEST_ASSERT_EQUAL_INT(0, rename(open_path, output_path));
    int result;
    *index = scan(output_path, &result);
    TEST_ASSERT_EQUAL_INT(6, result);
    return read_all(output_path);
}

// A read that fails says nothing about the footage behind it.
void test_failed_read_never_shortens_a_recording(void) {
    fmp4_index_t index;
    contents_t whole = interrupted_recording(&index);
    // A torn last fragment gives recovery something to cut once reads work.
    const fmp4_fragment_t *last = &index.fragments[index.count - 1];
    size_t torn = (size_t)(last->offset + last->size) - 10;
    int64_t third = index.fragments[2].offset;
    int64_t third_media = third + AV_RB32(whole.data + third);
    const struct { int64_t offset; size_t min_size; int skip; } reads[] = {
        {0, 0, 0}, {index.init_offset, 9, 0}, {third, 0, 0}, {third, 9, 0}, {third_media, 0, 0},
        {last->offset, 0, 0}, {last->offset, 9, 0},
        // The tables are read again before anything is cut
        {index.init_offset, 9, 1}, {last->offset, 9, 1},
    };
    const struct { pread_fault_kind_t kind; bool harmless; } faults[] = {
        {PREAD_EIO, false}, {PREAD_EOF, false}, {PREAD_SHORT_THEN_EIO, false},
        {PREAD_EINTR_ONCE, true}, {PREAD_SHORT_ONCE, true},
    };
    char where[64];
    for (size_t i = 0; i < sizeof(reads) / sizeof(reads[0]); i++) {
        for (size_t j = 0; j < sizeof(faults) / sizeof(faults[0]); j++) {
            snprintf(where, sizeof(where), "read %zu, fault %zu", i, j);
            write_all(output_path, whole.data, torn);
            pread_fault_set(faults[j].kind, reads[i].offset, reads[i].min_size);
            pread_fault.skip = reads[i].skip;
            int64_t result = recover(output_path);
            TEST_ASSERT_GREATER_THAN_INT_MESSAGE(0, pread_fault.fired, where);
            if (!faults[j].harmless) {
                TEST_ASSERT_EQUAL_INT64_MESSAGE(-EIO, result, where);
                assert_unchanged(output_path, whole.data, torn);
                TEST_ASSERT_EQUAL_INT64(-EIO, recover(output_path));
                assert_unchanged(output_path, whole.data, torn);
                pread_fault_set(PREAD_OK, 0, 0);
                result = recover(output_path);
            }
            pread_fault_set(PREAD_OK, 0, 0);
            TEST_ASSERT_INT64_WITHIN_MESSAGE(1, last->start_us, result, where);
            assert_unchanged(output_path, whole.data, (size_t)last->offset);
            // Recovering again changes nothing.
            TEST_ASSERT_EQUAL_INT64(result, recover(output_path));
            assert_unchanged(output_path, whole.data, (size_t)last->offset);
        }
    }
    free(whole.data);
    fmp4_index_clear(&index);
}

// Only a last piece that was clearly being written may be cut.
void test_recovery_keeps_whatever_it_cannot_explain(void) {
    fmp4_index_t index;
    contents_t whole = interrupted_recording(&index);
    const fmp4_fragment_t *last = &index.fragments[index.count - 1];
    size_t size = (size_t)(last->offset + last->size);
    unsigned char *data = malloc(size + 4096);
    memcpy(data, whole.data, size);

    // A power cut can leave zeros where data was never written.
    memset(data + size, 0, 4096);
    write_all(output_path, data, size + 4096);
    TEST_ASSERT_EQUAL_INT64(-EBADMSG, recover(output_path));
    assert_unchanged(output_path, data, size + 4096);

    // Damaged lengths in the middle must not take the later fragments along.
    int64_t moof = index.fragments[2].offset, mdat = moof + AV_RB32(data + moof);
    const struct { int64_t at; uint32_t length; } damage[] = {
        {moof, 0xfffffff0}, {moof, 0}, {moof, 4}, {moof, 1000000},
        {mdat, 0xfffffff0}, {mdat, 0}, {mdat, 1000000},
    };
    for (size_t i = 0; i < sizeof(damage) / sizeof(damage[0]); i++) {
        memcpy(data, whole.data, size);
        AV_WB32(data + damage[i].at, damage[i].length);
        write_all(output_path, data, size);
        TEST_ASSERT_EQUAL_INT64(-EBADMSG, recover(output_path));
        assert_unchanged(output_path, data, size);
    }
    memcpy(data, whole.data, size);

    // A crash while closing: a whole closing index is kept, a torn one is cut.
    size_t closing = AV_RB32(data + index.init_offset);
    memcpy(data + size, data + index.init_offset, FFMIN(closing, 4096));
    TEST_ASSERT_LESS_THAN_size_t(4096, closing);
    write_all(output_path, data, size + closing);
    int64_t duration = last->start_us + last->duration_us;
    TEST_ASSERT_EQUAL_INT64(duration, recover(output_path));
    assert_unchanged(output_path, data, size + closing);
    write_all(output_path, data, size + closing - 1);
    TEST_ASSERT_EQUAL_INT64(duration, recover(output_path));
    assert_unchanged(output_path, data, size);

    // Without a whole fragment there is nothing to cut back to.
    size_t early = (size_t)(index.fragments[0].offset + index.fragments[0].size) - 1;
    write_all(output_path, data, early);
    TEST_ASSERT_EQUAL_INT64(-ENODATA, recover(output_path));
    assert_unchanged(output_path, data, early);

    free(data);
    free(whole.data);
    fmp4_index_clear(&index);
}

/* One wrong length near the end looks like a crash while writing, although all
 * the pictures are there. There is no later fragment to give it away. */
void test_wrong_length_in_the_last_fragment_costs_no_pictures(void) {
    fmp4_index_t index;
    contents_t whole = interrupted_recording(&index);
    const fmp4_fragment_t *last = &index.fragments[index.count - 1];
    size_t moof = (size_t)last->offset, size = moof + last->size;
    uint32_t moof_size = AV_RB32(whole.data + moof), mdat_size = AV_RB32(whole.data + moof + moof_size);
    size_t mdat = moof + moof_size;
    TEST_ASSERT_EQUAL_MEMORY("mdat", whole.data + mdat + 4, 4);
    TEST_ASSERT_EQUAL_size_t(size, mdat + mdat_size);
    const struct { size_t at; uint32_t length; } damage[] = {
        {mdat, mdat_size + 1}, {mdat, mdat_size + 1000000}, {mdat, 0xfffffff0},
        {mdat, mdat_size - 1}, {mdat, mdat_size - 7}, {mdat, mdat_size - 8},
        {moof, moof_size + 1}, {moof, last->size - 4}, {moof, last->size},
        {moof, last->size + 1}, {moof, 1000000}, {moof, moof_size - 1},
    };
    unsigned char *data = malloc(size);
    char where[64];
    int failed = 0;
    for (size_t i = 0; i < sizeof(damage) / sizeof(damage[0]); i++) {
        memcpy(data, whole.data, size);
        AV_WB32(data + damage[i].at, damage[i].length);
        write_all(output_path, data, size);
        int pictures = count_packets(output_path);
        for (int pass = 0; pass < 2; pass++) {
            int64_t result = recover(output_path);
            struct stat st;
            TEST_ASSERT_EQUAL_INT(0, stat(output_path, &st));
            if (result != -EBADMSG || (size_t)st.st_size != size || count_packets(output_path) != pictures) {
                printf("damage %zu: returned %" PRId64 ", %zu to %zu bytes, %d to %d pictures\n", i, result,
                       size, (size_t)st.st_size, pictures, count_packets(output_path));
                failed++;
                break;
            }
            assert_unchanged(output_path, data, size);
        }
    }
    free(data);
    snprintf(where, sizeof(where), "%d damaged files were changed", failed);
    free(whole.data);
    fmp4_index_clear(&index);
    TEST_ASSERT_EQUAL_INT_MESSAGE(0, failed, where);
}

// A crash can stop the writer after any byte.
void test_every_torn_end_is_cut(void) {
    fmp4_index_t index;
    contents_t whole = interrupted_recording(&index);
    const fmp4_fragment_t *last = &index.fragments[index.count - 1];
    size_t moof = (size_t)last->offset, media = moof + AV_RB32(whole.data + moof);
    for (size_t size = moof + 1; size < moof + last->size; size++) {
        write_all(output_path, whole.data, size);
        int64_t result = recover(output_path);
        // Ending exactly between two parts of the header could also be a wrong length
        if (size == moof + 8 + AV_RB32(whole.data + moof + 8)) {
            TEST_ASSERT_EQUAL_INT64(-EBADMSG, result);
            assert_unchanged(output_path, whole.data, size);
            continue;
        }
        char where[48];
        snprintf(where, sizeof(where), "%zu bytes, media from %zu", size - moof, media - moof);
        TEST_ASSERT_INT64_WITHIN_MESSAGE(1, last->start_us, result, where);
        assert_unchanged(output_path, whole.data, moof);
    }
    free(whole.data);
    fmp4_index_clear(&index);
}

static int open_descriptors(void) {
    int count = 0;
    for (int fd = 0; fd < 256; fd++) count += fcntl(fd, F_GETFD) >= 0;
    return count;
}

// The name can come to stand for another file at any moment during recovery.
void test_replaced_file_is_left_alone(void) {
    fmp4_index_t index;
    contents_t whole = interrupted_recording(&index);
    const fmp4_fragment_t *last = &index.fragments[index.count - 1];
    size_t size = (size_t)last->offset + last->size;
    unsigned char *other = malloc(size);
    memset(other, 'B', size);
    int descriptors = open_descriptors();
    const struct { size_t size; file_event_t event; bool grow; } cases[] = {
        {size - 1, ON_WRITABLE_OPEN, false}, // The review's case
        {size - 1, ON_WRITABLE_OPEN, true},  // Same file, but someone added to it
        {size - 1, ON_SYNC, false},          // After the right file was cut
        {size, ON_SYNC, false},              // Nothing to cut
    };
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
        char where[24];
        snprintf(where, sizeof(where), "case %zu", i);
        write_all(output_path, whole.data, cases[i].size);
        write_all(open_path, other, cases[i].size);
        file_fault_set(output_path);
        file_fault.event = cases[i].event;
        if (cases[i].grow) file_fault.append = true;
        else file_fault.replacement = open_path;
        int64_t result = recover(output_path);
        TEST_ASSERT_EQUAL_INT_MESSAGE(NO_EVENT, file_fault.event, where);
        file_fault_set(NULL);
        TEST_ASSERT_EQUAL_INT64_MESSAGE(-EAGAIN, result, where);
        TEST_ASSERT_TRUE(fmp4_error_is_temporary(result));
        TEST_ASSERT_FALSE(unsaved);
        if (cases[i].grow) {
            contents_t now = read_all(output_path);
            TEST_ASSERT_EQUAL_size_t(size, now.size);
            TEST_ASSERT_EQUAL_MEMORY(whole.data, now.data, size - 1);
            free(now.data);
        } else {
            assert_unchanged(output_path, other, cases[i].size);
        }
        TEST_ASSERT_EQUAL_INT_MESSAGE(descriptors, open_descriptors(), where);
    }
    free(other);
    free(whole.data);
    fmp4_index_clear(&index);
}

// A shorter file is visible before it is safe on the disk.
void test_failed_sync_is_never_a_success(void) {
    fmp4_index_t index;
    contents_t whole = interrupted_recording(&index);
    const fmp4_fragment_t *last = &index.fragments[index.count - 1];
    size_t size = (size_t)last->offset + last->size;
    int descriptors = open_descriptors();
    for (int torn = 0; torn < 2; torn++) {
        size_t kept = torn ? (size_t)last->offset : size;
        int64_t duration = last->start_us + (torn ? 0 : last->duration_us);
        write_all(output_path, whole.data, size - torn);
        file_fault_set(output_path);
        file_fault.sync_error = EIO;
        for (int attempt = 1; attempt <= 3; attempt++) {
            TEST_ASSERT_EQUAL_INT64(-EIO, recover(output_path));
            TEST_ASSERT_TRUE(unsaved);
            TEST_ASSERT_EQUAL_INT(attempt, file_fault.syncs);
            assert_unchanged(output_path, whole.data, kept);
        }
        // Healthy again, but interrupted once
        file_fault.sync_error = EINTR;
        file_fault.sync_once = true;
        TEST_ASSERT_INT64_WITHIN(1, duration, recover(output_path));
        TEST_ASSERT_FALSE(unsaved);
        TEST_ASSERT_EQUAL_INT(5, file_fault.syncs);
        assert_unchanged(output_path, whole.data, kept);

        // What the disk gives back is read again before it counts
        pread_fault_set(PREAD_EIO, index.fragments[1].offset, 0);
        pread_fault.skip = 1;
        TEST_ASSERT_EQUAL_INT64(-EIO, recover(output_path));
        TEST_ASSERT_EQUAL_INT(1, pread_fault.fired);
        TEST_ASSERT_FALSE(unsaved);
        pread_fault_set(PREAD_OK, 0, 0);
        file_fault_set(NULL);
        TEST_ASSERT_EQUAL_INT(descriptors, open_descriptors());
    }

    // An ordinary file is not ours to sync, and a kept one still is
    file_fault_set(source_path);
    TEST_ASSERT_EQUAL_INT64(-EINVAL, recover(source_path));
    TEST_ASSERT_EQUAL_INT(0, file_fault.syncs);
    unsigned char *data = calloc(1, size + 64);
    memcpy(data, whole.data, size);
    write_all(output_path, data, size + 64);
    file_fault_set(output_path);
    file_fault.sync_error = EIO;
    TEST_ASSERT_EQUAL_INT64(-EIO, recover(output_path));
    TEST_ASSERT_TRUE(unsaved);
    file_fault.sync_error = 0;
    TEST_ASSERT_EQUAL_INT64(-EBADMSG, recover(output_path));
    assert_unchanged(output_path, data, size + 64);
    file_fault_set(NULL);
    TEST_ASSERT_EQUAL_INT(descriptors, open_descriptors());
    free(data);
    free(whole.data);
    fmp4_index_clear(&index);
}

// Other tools write fragmented files that end in an index of their own.
void test_complete_files_are_left_alone(void) {
    open_fixture(1);
    contents_t ordinary = read_all(source_path);
    TEST_ASSERT_EQUAL_INT64(-EINVAL, recover(source_path));
    assert_unchanged(source_path, ordinary.data, ordinary.size);
    free(ordinary.data);

    AVFormatContext *output = NULL;
    AVPacket *packet = av_packet_alloc();
    AVDictionary *options = NULL;
    TEST_ASSERT_EQUAL_INT(0, avformat_alloc_output_context2(&output, NULL, "mp4", output_path));
    AVStream *stream = avformat_new_stream(output, NULL);
    TEST_ASSERT_EQUAL_INT(0, avcodec_parameters_copy(stream->codecpar, input->streams[0]->codecpar));
    TEST_ASSERT_EQUAL_INT(0, avio_open(&output->pb, output_path, AVIO_FLAG_WRITE));
    av_dict_set(&options, "movflags", "+frag_keyframe+empty_moov+default_base_moof", 0);
    TEST_ASSERT_GREATER_OR_EQUAL_INT(0, avformat_write_header(output, &options));
    av_dict_free(&options);
    while (av_read_frame(input, packet) >= 0) {
        av_packet_rescale_ts(packet, input->streams[0]->time_base, stream->time_base);
        TEST_ASSERT_EQUAL_INT(0, av_interleaved_write_frame(output, packet));
    }
    TEST_ASSERT_GREATER_OR_EQUAL_INT(0, av_write_trailer(output));
    avio_closep(&output->pb);
    avformat_free_context(output);
    av_packet_free(&packet);
    contents_t fragmented = read_all(output_path);
    TEST_ASSERT_EQUAL_MEMORY("mfro", fragmented.data + fragmented.size - 12, 4);
    TEST_ASSERT_INT64_WITHIN(100000, 160000000, recover(output_path));
    assert_unchanged(output_path, fragmented.data, fragmented.size);
    free(fragmented.data);
}

// Unsynced footage has an age limit, and a failed sync ends the file.
void test_fragments_are_synced_on_a_deadline(void) {
    config_set_mp4_fragmented(&g_config, true);
    open_fixture(5);
    clock_step = 1000000;
    TEST_ASSERT_EQUAL_INT(0, record_segment(source_path, output_path, 60, 0, &input, &segment,
                                            NULL, NULL, NULL, NULL));
    TEST_ASSERT_GREATER_OR_EQUAL_INT(8, sync_calls);
    TEST_ASSERT_TRUE(segment.index.synced > 0);
    unlink(output_path);

    sync_calls = 0;
    fail_sync_at = 4;
    TEST_ASSERT_EQUAL_INT(AVERROR(EIO), record_segment(source_path, output_path, 60, 0, &input, &segment,
                                                       NULL, NULL, NULL, NULL));
    clock_step = 0;
    int64_t sealed = segment.index.end, synced = segment.index.synced;
    TEST_ASSERT_TRUE(synced > 0 && synced < sealed);
    TEST_ASSERT_GREATER_THAN_INT64(0, recover(output_path));
    TEST_ASSERT_GREATER_THAN_INT(0, count_packets(output_path));
}

#define SYNC_DEADLINE_US 5000000
#define READ_WAIT_US 250000

static int record_live(int stall_reads) {
    config_set_mp4_fragmented(&g_config, true);
    if (!input) open_fixture(5);
    unlink(output_path);
    sync_calls = 0;
    memset(&camera, 0, sizeof(camera));
    camera.on = true;
    camera.dirty_since = -1;
    camera.hold = stall_reads > 0;
    camera.stall_reads = stall_reads;
    camera.blocking = blocking_input;
    int result = record_segment(source_path, output_path, 60, 0, &input, &segment, NULL, NULL, NULL, NULL);
    camera.on = false;
    return result;
}

// The last footage before a camera goes quiet is synced on time as well.
void test_stalled_camera_does_not_delay_the_sync(void) {
    TEST_ASSERT_EQUAL_INT(0, record_live(0));
    TEST_ASSERT_GREATER_OR_EQUAL_INT(8, sync_calls);
    TEST_ASSERT_LESS_OR_EQUAL_INT64(SYNC_DEADLINE_US + READ_WAIT_US, camera.oldest_attempt_us);

    TEST_ASSERT_EQUAL_INT(0, record_live(40));
    TEST_ASSERT_EQUAL_INT(40, camera.stalled);
    TEST_ASSERT_LESS_OR_EQUAL_INT64(SYNC_DEADLINE_US + READ_WAIT_US, camera.oldest_attempt_us);
    TEST_ASSERT_TRUE(segment.index.synced > 0);
}

// Without go2rtc the recorder waits inside FFmpeg, not in its own loop.
void test_blocked_input_does_not_delay_the_sync(void) {
    blocking_input = true;
    TEST_ASSERT_EQUAL_INT(0, record_live(40));
    TEST_ASSERT_EQUAL_INT(40, camera.stalled);
    TEST_ASSERT_LESS_OR_EQUAL_INT64(SYNC_DEADLINE_US + READ_WAIT_US, camera.oldest_attempt_us);

    // A failure during the wait ends the file as it would between packets.
    fail_sync_at = 3;
    TEST_ASSERT_EQUAL_INT(AVERROR(EIO), record_live(40));
    TEST_ASSERT_LESS_THAN_INT(40, camera.stalled);
    TEST_ASSERT_TRUE(segment.index.synced < segment.index.end);
}

// A quiet camera has nothing new to save, so the disk stays idle.
void test_idle_file_is_synced_once(void) {
    TEST_ASSERT_EQUAL_INT(0, record_live(240));
    TEST_ASSERT_EQUAL_INT(240, camera.stalled);
    TEST_ASSERT_EQUAL_INT(1, camera.syncs_in_stall);
}

// Playing back the open file needs the index. Keeping it safe does not.
void test_sync_deadline_does_not_depend_on_the_index(void) {
    fail_index_open = true;
    TEST_ASSERT_EQUAL_INT(0, record_live(40));
    fail_index_open = false;
    TEST_ASSERT_GREATER_OR_EQUAL_INT(8, sync_calls);
    TEST_ASSERT_LESS_OR_EQUAL_INT64(SYNC_DEADLINE_US + READ_WAIT_US, camera.oldest_attempt_us);

    pread_fault_set(PREAD_EIO, 0, 0);
    TEST_ASSERT_EQUAL_INT(0, record_live(40));
    TEST_ASSERT_GREATER_THAN_INT(0, pread_fault.fired);
    TEST_ASSERT_GREATER_OR_EQUAL_INT(8, sync_calls);
    TEST_ASSERT_LESS_OR_EQUAL_INT64(SYNC_DEADLINE_US + READ_WAIT_US, camera.oldest_attempt_us);
}

// A slow disk delays the end of a sync, not the start of the next one.
void test_failed_or_slow_sync_is_not_counted_as_saved(void) {
    config_set_mp4_fragmented(&g_config, true);
    open_fixture(5);
    fail_sync_at = 3;
    TEST_ASSERT_EQUAL_INT(AVERROR(EIO), record_live(40));
    // It ended during the wait, at the deadline
    TEST_ASSERT_EQUAL_INT(2, camera.syncs_before_stall);
    TEST_ASSERT_INT_WITHIN(1, SYNC_DEADLINE_US / READ_WAIT_US, camera.stalled);
    TEST_ASSERT_TRUE(segment.index.synced > 0 && segment.index.synced < segment.index.end);
    fail_sync_at = 0;

    slow_sync_us = 2000000;
    TEST_ASSERT_EQUAL_INT(0, record_live(0));
    TEST_ASSERT_LESS_OR_EQUAL_INT64(SYNC_DEADLINE_US + READ_WAIT_US, camera.oldest_attempt_us);
    TEST_ASSERT_LESS_OR_EQUAL_INT64(SYNC_DEADLINE_US + READ_WAIT_US + slow_sync_us, camera.oldest_completion_us);
    TEST_ASSERT_GREATER_OR_EQUAL_INT64(slow_sync_us, camera.oldest_completion_us);
}

int main(void) {
    UNITY_BEGIN();
    RUN_TEST(test_both_writers_refuse_existing_footage);
    RUN_TEST(test_keyframe_at_duration_closes_current_segment_and_starts_next);
    RUN_TEST(test_live_duration_change_preserves_boundary_keyframe);
    RUN_TEST(test_non_keyframe_at_duration_waits_for_next_keyframe);
    RUN_TEST(test_waiting_for_the_camera_does_not_move_the_end);
    RUN_TEST(test_segments_snapshot_live_faststart_setting_at_open);
    RUN_TEST(test_writer_preserves_reordered_timing);
    RUN_TEST(test_writer_keeps_faststart_snapshot_after_live_update);
    RUN_TEST(test_read_only_storage_write_stops_the_segment);
    RUN_TEST(test_boundary_keeps_buffered_input);
    RUN_TEST(test_fragmented_segments_keep_boundaries);
    RUN_TEST(test_file_closed_before_its_first_fragment_keeps_its_pictures);
    RUN_TEST(test_growing_file_is_indexed_and_recovers);
    RUN_TEST(test_failed_read_never_shortens_a_recording);
    RUN_TEST(test_recovery_keeps_whatever_it_cannot_explain);
    RUN_TEST(test_wrong_length_in_the_last_fragment_costs_no_pictures);
    RUN_TEST(test_every_torn_end_is_cut);
    RUN_TEST(test_replaced_file_is_left_alone);
    RUN_TEST(test_failed_sync_is_never_a_success);
    RUN_TEST(test_complete_files_are_left_alone);
    RUN_TEST(test_fragments_are_synced_on_a_deadline);
    RUN_TEST(test_stalled_camera_does_not_delay_the_sync);
    RUN_TEST(test_blocked_input_does_not_delay_the_sync);
    RUN_TEST(test_idle_file_is_synced_once);
    RUN_TEST(test_sync_deadline_does_not_depend_on_the_index);
    RUN_TEST(test_failed_or_slow_sync_is_not_counted_as_saved);
    return UNITY_END();
}
