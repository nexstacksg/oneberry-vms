// Record a clip through the real segment recorder, one file after another.
// Usage: format SOURCE OUT_PREFIX SECONDS FRAGMENTED [CRASH_AFTER_FRAGMENTS]
//        format --recover FILE 0 0
// With CRASH_AFTER_FRAGMENTS the process exits without closing the file.
#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "core/config.h"
#include "core/logger.h"
#include "video/mp4_segment_recorder.h"
#include "video/mp4_writer_thread.h"

static segment_info_t segment;
static size_t crash_after;

static void activity(void *context) {
    (void)context;
    if (crash_after && segment.index.count >= crash_after) _exit(9);
}

int main(int argc, char **argv) {
    if (argc < 5) return 2;
    if (!strcmp(argv[1], "--recover")) {
        int64_t length = fmp4_recover(argv[2]);
        printf("%lld\n", (long long)length);
        return length < 0;
    }
    init_logger();
    set_log_level(LOG_LEVEL_ERROR);
    load_default_config(&g_config);
    config_set_mp4_fragmented(&g_config, atoi(argv[4]) != 0);
    if (argc > 5) crash_after = strtoul(argv[5], NULL, 10);
    snprintf(segment.stream_name, sizeof(segment.stream_name), "format");
    AVFormatContext *input = NULL;
    // Opening it here keeps the packets that the recorder's live options drop.
    if (avformat_open_input(&input, argv[1], NULL, NULL) || avformat_find_stream_info(input, NULL) < 0) return 1;
    for (int i = 0; i < 100; i++) {
        char path[4096];
        snprintf(path, sizeof(path), "%s-%02d.mp4", argv[2], i);
        if (record_segment(argv[1], path, atoi(argv[3]), 1, &input, &segment, NULL, activity, NULL, NULL)) return 1;
        printf("%s\n", path);
        if (!input) break; // The clip has ended.
    }
    av_packet_free(&segment.pending_video_keyframe);
    fmp4_index_clear(&segment.index);
    return 0;
}
