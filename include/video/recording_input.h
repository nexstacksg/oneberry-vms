// SPDX-License-Identifier: GPL-3.0-or-later
#ifndef LIGHTNVR_RECORDING_INPUT_H
#define LIGHTNVR_RECORDING_INPUT_H

#include <libavformat/avformat.h>
#include "video/profile_subscription.h"

typedef struct {
    profile_subscription_t *subscription;
    uint64_t generation;
    stream_profile_role_t role;
    bool audio;
} recording_input_t;

// The returned context owns only copies of track metadata, never a demuxer.
int recording_input_open(recording_input_t *source, AVFormatContext **tracks);
int recording_input_read(recording_input_t *source, AVFormatContext *tracks, AVPacket *packet);
// RTSP sessions can open with packets that have no DTS. Derive it from the PTS
// and reorder depth, or return false when the packet has no usable timestamp.
bool recording_input_fix_dts(AVPacket *packet, const AVStream *stream);
void recording_input_close(recording_input_t *source);
#endif
