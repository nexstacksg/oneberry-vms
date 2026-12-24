#define _POSIX_C_SOURCE 200809L

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include <libavcodec/avcodec.h>
#include <libavutil/imgutils.h>

#include <errno.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <libavutil/mem.h>

#include "unity.h"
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

int __real_fdatasync(int fd);
static int sync_calls, fail_sync_at;
int __wrap_fdatasync(int fd) {
    if (++sync_calls == fail_sync_at) {
        errno = EIO;
        return -1;
    }
    return __real_fdatasync(fd);
}

void setUp(void) {
    clock_step = late_start = 0;
    sync_calls = fail_sync_at = 0;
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
    TEST_ASSERT_EQUAL_INT64(-EINVAL, fmp4_recover(output_path));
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
        TEST_ASSERT_INT64_WITHIN(1, last->start_us, fmp4_recover(open_path));
        TEST_ASSERT_EQUAL_INT(0, stat(open_path, &st));
        TEST_ASSERT_EQUAL_INT64(last->offset, st.st_size);
        TEST_ASSERT_INT_WITHIN(1, (int)(last->start_us * 24 / 1000000), count_packets(open_path));
    }
    copy_prefix(open_path, rebuilt.init_offset + 10);
    TEST_ASSERT_LESS_THAN_INT64(0, fmp4_recover(open_path));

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
    TEST_ASSERT_GREATER_THAN_INT64(0, fmp4_recover(output_path));
    TEST_ASSERT_GREATER_THAN_INT(0, count_packets(output_path));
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
    RUN_TEST(test_fragments_are_synced_on_a_deadline);
    return UNITY_END();
}
