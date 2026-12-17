// SPDX-License-Identifier: GPL-3.0-or-later
#ifndef LIGHTNVR_RECORDING_INPUT_H
#define LIGHTNVR_RECORDING_INPUT_H

#include <libavformat/avformat.h>
#include "video/profile_subscription.h"

#define RECORDING_MAX_REORDER 16

// Decode timing of one input session, in the video stream's time base.
typedef struct {
    int64_t pts[RECORDING_MAX_REORDER + 1]; // Latest presentation times, ascending
    int count;
    int64_t last_dts;
    bool estimated; // last_dts was derived rather than supplied
} recording_timing_t;

typedef struct {
    profile_subscription_t *subscription;
    uint64_t generation;
    stream_profile_role_t role;
    bool audio;
    recording_timing_t timing; // Reset whenever a session opens
} recording_input_t;

// The returned context owns only copies of track metadata, never a demuxer.
int recording_input_open(recording_input_t *source, AVFormatContext **tracks);
int recording_input_read(recording_input_t *source, AVFormatContext *tracks, AVPacket *packet);
void recording_timing_reset(recording_timing_t *timing);
// RTSP video can arrive without a DTS. Pass every video packet in decode order:
// supplied timestamps are kept and missing ones are derived from the reorder
// depth. Returns false when no DTS fits after the previous one and before the
// packet's PTS, so the frame cannot be stored with correct timing.
bool recording_input_fix_dts(recording_timing_t *timing, AVPacket *packet,
                             const AVStream *stream);
void recording_input_close(recording_input_t *source);
#endif
