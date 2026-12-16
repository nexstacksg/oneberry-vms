// SPDX-License-Identifier: GPL-3.0-or-later
#ifndef LIGHTNVR_PROFILE_READER_H
#define LIGHTNVR_PROFILE_READER_H

#include "video/stream_profile.h"

typedef struct {
    uint64_t generation, video_packets, video_bytes, reconnects, attempts;
    int64_t first_video_us, last_video_us; // monotonic, zero while unavailable
    unsigned subscribers;
} profile_stats_t;

bool profile_snapshot(const char *uuid, stream_profile_role_t role, profile_stats_t *out);
bool profile_reconcile(const stream_config_t *config, int relay_port);
void profile_remove(const char *uuid);
void profile_shutdown(void);
#endif
