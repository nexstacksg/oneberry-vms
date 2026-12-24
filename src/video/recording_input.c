// SPDX-License-Identifier: GPL-3.0-or-later
#include "video/recording_input.h"
#include "core/logger.h"
#include "telemetry/media_diagnostics.h"
#include <libavutil/common.h>

void recording_input_close(recording_input_t *source) {
    profile_unsubscribe(source->subscription);
    source->subscription = NULL;
    source->generation = 0;
    recording_timing_reset(&source->timing);
}

static int copy_tracks(const profile_description_t *description, AVFormatContext **tracks) {
    AVFormatContext *ctx = avformat_alloc_context();
    if (!ctx) return AVERROR(ENOMEM);
    for (unsigned i = 0; i < description->count; i++) {
        const profile_track_t *track = &description->tracks[i];
        AVStream *stream = avformat_new_stream(ctx, NULL);
        if (!stream || avcodec_parameters_copy(stream->codecpar, track->codec) < 0) {
            avformat_free_context(ctx);
            return AVERROR(ENOMEM);
        }
        // Source indices may be sparse after filtering out audio or data.
        stream->id = track->index;
        stream->time_base = track->time_base;
        stream->avg_frame_rate = track->avg_frame_rate;
    }
    *tracks = ctx;
    return 0;
}

int recording_input_open(recording_input_t *source, AVFormatContext **tracks) {
    profile_event_t event = profile_next_timeout(source->subscription, 250);
    int result = AVERROR_EOF;
    if (event.type == PROFILE_DESCRIPTION) {
        result = copy_tracks(event.description, tracks);
        if (!result) {
            source->generation = event.generation;
            recording_timing_reset(&source->timing);
        }
    } else if (event.type == PROFILE_TIMEOUT) {
        result = AVERROR(EAGAIN);
    }
    profile_event_clear(&event);
    return result;
}

int recording_input_read(recording_input_t *source, AVFormatContext *tracks, AVPacket *packet) {
    if (!source->subscription) return av_read_frame(tracks, packet);
    profile_event_t event = profile_next_timeout(source->subscription, 250);
    int result = AVERROR_EOF;
    if (event.type == PROFILE_PACKET) {
        media_diag_observe(MEDIA_DIAG_QUEUE_AGE, (uint64_t)FFMAX(event.queued_us, 0) * 1000);
        media_diag_observe(MEDIA_DIAG_QUEUE_BYTES, event.queued_bytes);
    } else if (event.type == PROFILE_OVERFLOW) {
        media_diag_observe(MEDIA_DIAG_QUEUE_OVERFLOW, 1);
    }
    if (event.type == PROFILE_TIMEOUT) {
        result = AVERROR(EAGAIN);
    } else if (event.type == PROFILE_PACKET && event.generation == source->generation) {
        for (unsigned i = 0; i < tracks->nb_streams; i++) {
            if (tracks->streams[i]->id != event.packet->stream_index) continue;
            av_packet_move_ref(packet, event.packet);
            packet->stream_index = (int)i;
            result = 0;
            break;
        }
    } else {
        log_warn("Recording gap on profile %d generation %llu (%s)", source->role,
                 (unsigned long long)source->generation,
                 event.type == PROFILE_OVERFLOW ? "queue overflow" : "input changed or closed");
    }
    profile_event_clear(&event);
    return result;
}

void recording_timing_reset(recording_timing_t *timing) {
    *timing = (recording_timing_t){.last_dts = AV_NOPTS_VALUE};
}

static int64_t frame_duration(const AVPacket *packet, const AVStream *stream) {
    if (packet->duration > 0) return packet->duration;
    if (stream->avg_frame_rate.num <= 0 || stream->avg_frame_rate.den <= 0) return 0;
    return av_rescale_q(1, av_inv_q(stream->avg_frame_rate), stream->time_base);
}

// With a reorder depth of N, a packet's DTS is the smallest of the N + 1 latest
// presentation times. The slots before the first frame are seeded one frame apart.
static int64_t reorder_dts(recording_timing_t *timing, int64_t pts, int delay, int64_t frame) {
    if (timing->count != delay + 1) {
        // Any step keeps order when the frame rate is unknown.
        if (frame <= 0) frame = 1;
        timing->count = delay + 1;
        for (int i = 0; i <= delay; i++) timing->pts[i] = pts - (delay - i) * frame;
        return timing->pts[0];
    }
    int i = 0;
    for (; i < delay && timing->pts[i + 1] < pts; i++) timing->pts[i] = timing->pts[i + 1];
    timing->pts[i] = pts;
    return timing->pts[0];
}

bool recording_input_fix_dts(recording_timing_t *timing, AVPacket *packet,
                             const AVStream *stream) {
    const int64_t last = timing->last_dts;
    const bool supplied = packet->dts != AV_NOPTS_VALUE;
    // The camera clock stepped back, so earlier presentation times say nothing.
    if (supplied && last != AV_NOPTS_VALUE && packet->dts < last && !timing->estimated)
        timing->count = 0;

    int delay = av_clip(stream->codecpar->video_delay, 0, RECORDING_MAX_REORDER);
    int64_t frame = frame_duration(packet, stream);
    // Without reordering, decode and presentation order are the same.
    if (packet->pts == AV_NOPTS_VALUE && !supplied && !delay &&
        last != AV_NOPTS_VALUE && frame > 0)
        packet->pts = last + frame;

    int64_t dts = packet->dts;
    if (packet->pts != AV_NOPTS_VALUE) {
        int64_t derived = reorder_dts(timing, packet->pts, delay, frame);
        if (!supplied) dts = derived;
    }
    if (dts == AV_NOPTS_VALUE) return false;
    // Stay behind an earlier timestamp without passing this frame's PTS.
    if (last != AV_NOPTS_VALUE && dts <= last && (!supplied || timing->estimated)) {
        dts = last + 1;
        // Some cameras repeat a timestamp. Nudge the repeat when order is known.
        if (!delay && packet->pts == last) packet->pts = dts;
        if (packet->pts != AV_NOPTS_VALUE && dts > packet->pts) return false;
    }
    packet->dts = dts;
    timing->last_dts = dts;
    timing->estimated = !supplied;
    return true;
}
