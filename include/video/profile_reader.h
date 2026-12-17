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

// Why a profile has no video. Cleared once video advances again.
typedef enum {
    PROFILE_FAILURE_NONE,
    PROFILE_FAILURE_RELAY_UNAVAILABLE,  // go2rtc refused the connection
    PROFILE_FAILURE_SOURCE_UNAVAILABLE, // go2rtc answered without usable media
    PROFILE_FAILURE_ALIAS_MISSING,      // go2rtc confirmed it has no such stream
    PROFILE_FAILURE_INTERRUPTED         // an established session ended
} profile_failure_t;

typedef struct {
    uint64_t generation, video_packets, video_bytes, reconnects, attempts;
    int64_t first_video_us, last_video_us; // monotonic, zero while unavailable
    unsigned subscribers;
    int64_t start_us;
    time_t last_video_at;
    profile_failure_t failure;
    unsigned failures; // consecutive attempts without video
    profile_metadata_t metadata;
} profile_stats_t;

bool profile_snapshot(const char *uuid, stream_profile_role_t role, profile_stats_t *out);
const char *profile_failure_name(profile_failure_t failure);
// go2rtc answers 404 for both an offline source and a missing alias. Relay
// management reports which one it found, the reader cannot tell.
void profile_set_alias_missing(const char *uuid, stream_profile_role_t role, bool missing);
bool profile_reconcile(const stream_config_t *config, int relay_port);
void profile_remove(const char *uuid);
void profile_shutdown(void);
#endif
