// SPDX-License-Identifier: GPL-3.0-or-later
// Pure measurement and history operations. No reader, SQL or HTTP access.
#include "telemetry/stream_metrics.h"
#include <math.h>
#include <string.h>

void metrics_sample_profile(profile_metrics_t *p, const profile_stats_t *s, int64_t now) {
    const profile_stats_t *prev = &p->stats;
    int64_t elapsed = now - p->sampled_us;
    int64_t age = now - s->last_video_us;
    p->advancing = s->last_video_us && age <= STREAM_HEALTH_FRAME_TIMEOUT_UP * 1000000LL;
    // Discard the buffered probe burst. Never bridge sessions or counter resets.
    p->available = s->first_video_us && prev->first_video_us == s->first_video_us &&
        s->generation == prev->generation && p->sampled_us >= s->first_video_us + 2000000 &&
        elapsed > 0 && s->video_packets >= prev->video_packets && s->video_bytes >= prev->video_bytes;
    p->fps = p->available ? (double)(s->video_packets - prev->video_packets) * 1e6 / (double)elapsed : 0;
    p->bitrate_bps = p->available ? (double)(s->video_bytes - prev->video_bytes) * 8e6 / (double)elapsed : 0;
    p->uptime = s->first_video_us ? (now - s->first_video_us) / 1000000 : 0;
    profile_metadata_t meta = s->metadata.observed_at ? s->metadata : prev->metadata;
    // A temporary slowdown after reconnect cannot redefine a measured baseline.
    if (meta.measured && prev->metadata.measured && meta.width == prev->metadata.width &&
        meta.height == prev->metadata.height && !strcmp(meta.codec, prev->metadata.codec) &&
        meta.fps < prev->metadata.fps) meta.fps = prev->metadata.fps;
    if (meta.observed_at != prev->metadata.observed_at || meta.fps != prev->metadata.fps ||
        meta.width != prev->metadata.width || meta.height != prev->metadata.height ||
        strcmp(meta.codec, prev->metadata.codec) != 0) p->dirty = true;
    p->stats = *s;
    p->stats.metadata = meta;
    p->sampled_us = now;
    if (!s->video_packets && now - s->start_us < STREAM_HEALTH_FRAME_TIMEOUT_DOWN * 1000000LL)
        p->status = STREAM_HEALTH_STARTING;
    else if (!s->last_video_us || age >= STREAM_HEALTH_FRAME_TIMEOUT_DOWN * 1000000LL)
        p->status = STREAM_HEALTH_DOWN;
    else if (!p->advancing || (p->available && p->fps < meta.fps * STREAM_HEALTH_FPS_RATIO))
        p->status = STREAM_HEALTH_DEGRADED;
    else
        p->status = STREAM_HEALTH_UP;
}

stream_health_status_t metrics_aggregate_profiles(const profile_metrics_t p[2], int count) {
    if (count == 1 || p[0].status == p[1].status) return p[0].status;
    if (p[0].status == STREAM_HEALTH_STARTING || p[1].status == STREAM_HEALTH_STARTING)
        return STREAM_HEALTH_STARTING;
    return STREAM_HEALTH_DEGRADED;
}

void metrics_history_append(metrics_history_t *h, time_t now, bool available,
                            double fps, double bitrate_bps) {
    h->samples[h->head] = (metrics_ring_sample_t){
        .fps = available ? (float)fps : NAN,
        .bitrate_kbps = available ? (float)(bitrate_bps / 1000.0) : NAN,
        .timestamp = now
    };
    h->head = (h->head + 1) % METRICS_RING_SIZE;
    if (h->count < METRICS_RING_SIZE) h->count++;
}

int metrics_history_read(const metrics_history_t *h, metrics_ring_sample_t *out, int limit) {
    if (!out || limit <= 0) return 0;
    int count = h->count < limit ? h->count : limit;
    int start = h->head + METRICS_RING_SIZE - count;
    for (int i = 0; i < count; i++) out[i] = h->samples[(start + i) % METRICS_RING_SIZE];
    return count;
}

recorder_health_t metrics_recorder_health(const stream_metrics_t *m, time_t now) {
    double window = 2.0 * m->expected_segment_duration + 30;
    if (window < 90) window = 90;
    time_t last = m->last_completed_segment_ts;
    bool writing = last > 0 && difftime(now, last) <= window;
    return (recorder_health_t){
        .writing = writing,
        .stalled = m->recording_expected && !writing &&
                   difftime(now, m->recording_expected_since) > window
    };
}
