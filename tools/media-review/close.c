// Linux benchmark worker. The parent releases all writers at the trailer.
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <time.h>
#include <unistd.h>
#include <libavformat/avformat.h>

#define CHECK(call) do { if ((call) < 0) { fprintf(stderr, "%s failed\n", #call); return 1; } } while (0)

static double now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec * 1000.0 + (double)ts.tv_nsec / 1e6;
}

int main(int argc, char **argv) {
    if (argc != 3) return 1;
    av_log_set_level(AV_LOG_ERROR);
    AVFormatContext *input = NULL, *output = NULL;
    CHECK(avformat_open_input(&input, "source.mp4", NULL, NULL));
    CHECK(avformat_find_stream_info(input, NULL));
    if (input->nb_streams != 1) return 1;
    CHECK(avformat_alloc_output_context2(&output, NULL, "mp4", argv[1]));
    AVStream *stream = avformat_new_stream(output, NULL);
    AVPacket *packet = av_packet_alloc();
    if (!stream || !packet) return 1;
    CHECK(avcodec_parameters_copy(stream->codecpar, input->streams[0]->codecpar));
    stream->time_base = input->streams[0]->time_base;
    CHECK(avio_open(&output->pb, argv[1], AVIO_FLAG_WRITE));
    AVDictionary *options = NULL;
    if (argv[2][0] == '1') CHECK(av_dict_set(&options, "movflags", "+faststart", 0));
    CHECK(avformat_write_header(output, &options));
    av_dict_free(&options);
    int fd = open(argv[1], O_RDWR);
    CHECK(fd);
    int result;
    off_t released = 0;
    while ((result = av_read_frame(input, packet)) >= 0) {
        av_packet_rescale_ts(packet, input->streams[0]->time_base, stream->time_base);
        CHECK(av_interleaved_write_frame(output, packet));
        off_t pos = avio_tell(output->pb);
        if (pos - released >= 32LL * 1024 * 1024) {
            avio_flush(output->pb);
            CHECK(fdatasync(fd));
            if (posix_fadvise(fd, released, pos - released, POSIX_FADV_DONTNEED)) return 1;
            released = pos;
        }
    }
    if (result != AVERROR_EOF) return 1;
    raise(SIGSTOP);
    double start = now_ms();
    CHECK(av_write_trailer(output));
    CHECK(avio_closep(&output->pb));
    double flushed = now_ms();
    CHECK(fdatasync(fd));
    if (posix_fadvise(fd, 0, 0, POSIX_FADV_DONTNEED)) return 1;
    CHECK(close(fd));
    double end = now_ms();
    raise(SIGSTOP);
    printf("%.3f,%.3f,%.3f\n", flushed - start, end - flushed, end - start);
    av_packet_free(&packet);
    avformat_close_input(&input);
    avformat_free_context(output);
    return 0;
}
