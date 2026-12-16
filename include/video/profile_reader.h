// SPDX-License-Identifier: GPL-3.0-or-later
#ifndef LIGHTNVR_PROFILE_READER_H
#define LIGHTNVR_PROFILE_READER_H

#include "video/stream_profile.h"
#include <time.h>

typedef struct {
    int width, height;
    char codec[32];
    double fps;
    bool measured;
    time_t observed_at;
} profile_metadata_t;

typedef struct {
    uint64_t generation, video_packets, video_bytes, reconnects, attempts;
    int64_t first_video_us, last_video_us; // monotonic, zero while unavailable
    unsigned subscribers;
    int64_t start_us;
    time_t last_video_at;
    profile_metadata_t metadata;
} profile_stats_t;

bool profile_snapshot(const char *uuid, stream_profile_role_t role, profile_stats_t *out);
bool profile_reconcile(const stream_config_t *config, int relay_port);
// NULL selection releases the recording demand. Ordinary refreshes preserve it.
bool profile_set_recording(const stream_config_t *config, int port,
                           const stream_profile_role_t *selection);
void profile_remove(const char *uuid);
void profile_shutdown(void);
#endif
