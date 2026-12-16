// SPDX-License-Identifier: GPL-3.0-or-later
#include "video/recording_input.h"
#include "core/logger.h"

void recording_input_close(recording_input_t *source) {
    profile_unsubscribe(source->subscription);
    source->subscription = NULL;
    source->generation = 0;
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
        if (!result) source->generation = event.generation;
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

bool recording_input_fix_dts(AVPacket *packet, const AVStream *stream) {
    if (packet->dts != AV_NOPTS_VALUE) return true;
    if (packet->pts == AV_NOPTS_VALUE) return false;
    packet->dts = packet->pts;
    if (stream->codecpar->video_delay > 0 && stream->avg_frame_rate.num > 0 &&
        stream->avg_frame_rate.den > 0) {
        packet->dts -= av_rescale_q(stream->codecpar->video_delay,
                                    av_inv_q(stream->avg_frame_rate), stream->time_base);
    }
    return true;
}
