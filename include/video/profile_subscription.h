// SPDX-License-Identifier: GPL-3.0-or-later
#ifndef LIGHTNVR_PROFILE_SUBSCRIPTION_H
#define LIGHTNVR_PROFILE_SUBSCRIPTION_H

#include <libavcodec/avcodec.h>
#include "video/stream_profile.h"

typedef struct profile_subscription profile_subscription_t;
typedef struct {
    int index;
    AVRational time_base, avg_frame_rate;
    AVCodecParameters *codec;
} profile_track_t;

typedef struct {
    uint64_t generation;
    unsigned count;
    profile_track_t tracks[];
} profile_description_t;

typedef enum {
    PROFILE_CLOSED, PROFILE_DISCONTINUITY, PROFILE_OVERFLOW,
    PROFILE_DESCRIPTION, PROFILE_PACKET, PROFILE_TIMEOUT
} profile_event_type_t;

typedef struct {
    profile_event_type_t type;
    uint64_t generation;
    profile_description_t *description;
    AVPacket *packet;
    int64_t queued_us;   // Time a packet spent queued.
    size_t queued_bytes; // Queue size before this packet left.
} profile_event_t;

// Single consumer. Limits cover compressed bytes and monotonic queue age.
// Resume at a keyframe after a gap. A new description precedes each generation.
// The caller owns returned events, including their independent packet headers.
profile_subscription_t *profile_subscribe(const char *uuid, stream_profile_role_t role,
                                          bool audio, size_t max_bytes, unsigned max_ms);
profile_event_t profile_next(profile_subscription_t *sub);
profile_event_t profile_next_timeout(profile_subscription_t *sub, unsigned timeout_ms);
// Check for queued loss before carrying a boundary packet into another segment.
bool profile_continuous(profile_subscription_t *sub, uint64_t generation);
void profile_event_clear(profile_event_t *event);
// Cancel wakes a blocked consumer. Join it before freeing the handle.
void profile_cancel(profile_subscription_t *sub);
void profile_unsubscribe(profile_subscription_t *sub);
#endif
