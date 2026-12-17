// SPDX-License-Identifier: GPL-3.0-or-later
// Standalone loopback probe for ingestion-baseline.py --readers.
#include "core/logger.h"
#include "video/profile_reader.h"
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

// The profile modules log failures. Keep the rest of the logger out.
void _log_message_ctx(log_level_t level, const char *component,
                      const char *stream, const char *format, ...) {
    (void)level;
    (void)component;
    (void)stream;
    (void)format;
}

int main(int argc, char **argv) {
    if (argc != 2) return 1;
    stream_config_t camera = {.camera_uuid = "fixture", .name = "dual",
        .url = "main", .secondary_url = "low", .enabled = true, .streaming_enabled = true};
    if (!profile_reconcile(&camera, atoi(argv[1]))) return 1;
    profile_stats_t main = {0}, low = {0};
    // Report only after both profiles have delivered video. The harness checks
    // generation and counter continuity across samples, then requests removal.
    for (int i = 0; i < 200; i++) {
        if (!profile_snapshot(camera.camera_uuid, PROFILE_MAIN, &main) ||
            !profile_snapshot(camera.camera_uuid, PROFILE_SECONDARY, &low)) return 1;
        if (main.first_video_us && low.first_video_us) break;
        usleep(100000);
    }
    int64_t main_start = main.first_video_us, low_start = low.first_video_us;
    if (!main_start || !low_start) return 1;
    puts("ready");
    fflush(stdout);
    int command;
    while ((command = getchar()) == 's') {
        uint64_t prior_main = main.video_packets, prior_low = low.video_packets;
        if (!profile_snapshot(camera.camera_uuid, PROFILE_MAIN, &main) ||
            !profile_snapshot(camera.camera_uuid, PROFILE_SECONDARY, &low) ||
            main.subscribers || low.subscribers ||
            main.first_video_us != main_start || low.first_video_us != low_start ||
            main.video_packets <= prior_main || low.video_packets <= prior_low) return 1;
        puts("advancing");
        fflush(stdout);
    }
    camera.secondary_url[0] = 0;
    if (command != 'q' || !profile_reconcile(&camera, atoi(argv[1])) ||
        profile_snapshot(camera.camera_uuid, PROFILE_SECONDARY, &low) ||
        !profile_snapshot(camera.camera_uuid, PROFILE_MAIN, &main) ||
        main.first_video_us != main_start) return 1;
    profile_shutdown();
    return 0;
}
