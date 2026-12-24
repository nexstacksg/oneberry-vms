// SPDX-License-Identifier: GPL-3.0-or-later
#include "profile_internal.h"
#include "video/stream_frame_rate.h"
#include "core/url_utils.h"
#include "core/logger.h"
#include <libavutil/time.h>
#include <errno.h>
#include <stdlib.h>
#include <string.h>

#define VIDEO_TIMEOUT_US 10000000
#define CLOCK_TOLERANCE_US 2000000
static atomic_uint_fast64_t generations;

static int interrupted(void *opaque) {
    profile_reader_t *reader = opaque;
    return atomic_load(&reader->stop) || av_gettime_relative() >= reader->deadline_us;
}

static bool wait_until(profile_reader_t *reader, int64_t until) {
    struct timespec ts = {.tv_sec = until / 1000000, .tv_nsec = (until % 1000000) * 1000};
    pthread_mutex_lock(&reader->mutex);
    while (!atomic_load(&reader->stop)) {
        if (pthread_cond_timedwait(&reader->wake, &reader->mutex, &ts) != 0) break;
    }
    pthread_mutex_unlock(&reader->mutex);
    return !atomic_load(&reader->stop);
}

// Force fresh negotiation before dispatching incompatible media.
static bool compatible(const profile_description_t *desc, const AVStream *s, const AVPacket *pkt) {
    const AVCodecParameters *p = s->codecpar;
    for (unsigned i = 0; i < desc->count; i++) {
        const profile_track_t *track = &desc->tracks[i];
        if (track->index != s->index) continue;
        const AVCodecParameters *old = track->codec;
        size_t size = 0;
        const uint8_t *extra = av_packet_get_side_data(pkt, AV_PKT_DATA_NEW_EXTRADATA, &size);
        return old->codec_id == p->codec_id && old->width == p->width && old->height == p->height &&
               old->sample_rate == p->sample_rate && !av_cmp_q(track->time_base, s->time_base) &&
               old->extradata_size == p->extradata_size &&
               (!p->extradata_size || !memcmp(old->extradata, p->extradata, p->extradata_size)) &&
               (!extra || (size == (size_t)old->extradata_size && !memcmp(extra, old->extradata, size)));
    }
    return false;
}

// go2rtc can reconnect to a camera within one session. Its clock then starts
// somewhere else, often hours away, and a file must not run on over that. Video
// that was only held up goes on where it stopped. There need not be a pause before
// the jump: FFmpeg first hands out the old picture it was still holding.
static bool clock_restarted(int64_t *last_dts_us, int64_t last_seen_us, int64_t now_us,
                            const AVStream *s, const AVPacket *pkt) {
    int64_t dts = pkt->dts != AV_NOPTS_VALUE ? pkt->dts : pkt->pts;
    if (dts == AV_NOPTS_VALUE) return false;
    dts = av_rescale_q(dts, s->time_base, AV_TIME_BASE_Q);
    int64_t last = *last_dts_us;
    *last_dts_us = dts;
    if (last == AV_NOPTS_VALUE) return false;
    int64_t step = dts - last;
    return step < -CLOCK_TOLERANCE_US || step > now_us - last_seen_us + CLOCK_TOLERANCE_US;
}

static void note_failure(profile_reader_t *reader, int error, bool advanced) {
    if (atomic_load(&reader->stop)) return;
    profile_failure_t failure = advanced ? PROFILE_FAILURE_INTERRUPTED :
        error == AVERROR(ECONNREFUSED) ? PROFILE_FAILURE_RELAY_UNAVAILABLE :
        PROFILE_FAILURE_SOURCE_UNAVAILABLE;
    pthread_mutex_lock(&reader->mutex);
    profile_stats_t *stats = &reader->stats;
    // Relay management confirmed the missing alias. Keep that until it clears.
    if (failure == PROFILE_FAILURE_SOURCE_UNAVAILABLE &&
        stats->failure == PROFILE_FAILURE_ALIAS_MISSING) failure = stats->failure;
    bool changed = stats->failure != failure;
    stats->failure = failure;
    stats->failures = advanced ? 1 : stats->failures + 1;
    pthread_mutex_unlock(&reader->mutex);
    if (changed) {
        log_warn("Camera '%s' %s profile lost: %s. Retrying through go2rtc", reader->config.name,
                 stream_profile_role_name(reader->role), profile_failure_name(failure));
    }
}

static bool read_session(profile_reader_t *reader, const char *url, int *error) {
    bool advancing = false, recovered = false;
    int64_t last_dts_us = AV_NOPTS_VALUE;
    profile_failure_t failure = PROFILE_FAILURE_NONE;
    stream_frame_rate_measurement_t measurement = {0};
    AVPacket *packet = av_packet_alloc();
    AVFormatContext *input = avformat_alloc_context();
    AVDictionary *options = NULL;
    if (!input || !packet) goto done;
    reader->deadline_us = av_gettime_relative() + VIDEO_TIMEOUT_US;
    input->interrupt_callback = (AVIOInterruptCB){interrupted, reader};
    av_dict_set(&options, "rtsp_transport", "tcp", 0);
    av_dict_set(&options, "timeout", "10000000", 0);
    av_dict_set(&options, "analyzeduration", "2000000", 0);
    *error = avformat_open_input(&input, url, NULL, &options);
    if (*error < 0 ||
        avformat_find_stream_info(input, NULL) < 0 || interrupted(reader)) goto done;

    profile_description_t *desc = profile_describe(input, atomic_fetch_add(&generations, 1) + 1);
    if (!desc) goto done;
    pthread_mutex_lock(&reader->mutex);
    profile_session(reader, desc);
    reader->stats.generation = desc->generation;
    pthread_mutex_unlock(&reader->mutex);
    reader->deadline_us = av_gettime_relative() + VIDEO_TIMEOUT_US;
    while (!interrupted(reader) && av_read_frame(input, packet) >= 0) {
        AVStream *s = input->streams[packet->stream_index];
        bool audio = s->codecpar->codec_type == AVMEDIA_TYPE_AUDIO;
        if (packet->size > 0 && (audio || s->codecpar->codec_type == AVMEDIA_TYPE_VIDEO)) {
            if (!compatible(desc, s, packet)) break;
            if (!audio && clock_restarted(&last_dts_us, reader->stats.last_video_us,
                                          av_gettime_relative(), s, packet)) break;
            pthread_mutex_lock(&reader->mutex);
            if (!audio) {
                int64_t now = av_gettime_relative();
                if (!advancing) {
                    if (reader->stats.video_packets) reader->stats.reconnects++;
                    reader->stats.first_video_us = now;
                    bool provisional;
                    double fps = stream_frame_rate_select(s->avg_frame_rate, s->r_frame_rate, &provisional);
                    profile_metadata_t *meta = &reader->stats.metadata;
                    *meta = (profile_metadata_t){
                        .width = s->codecpar->width, .height = s->codecpar->height,
                        .fps = provisional ? 0 : fps, .observed_at = time(NULL)
                    };
                    if (s->codecpar->codec_id != AV_CODEC_ID_NONE) {
                        snprintf(meta->codec, sizeof(meta->codec), "%s",
                                 avcodec_get_name(s->codecpar->codec_id));
                    }
                    advancing = recovered = true;
                    failure = reader->stats.failure;
                    reader->stats.failure = PROFILE_FAILURE_NONE;
                    reader->stats.failures = 0;
                }
                // FFmpeg hands out the picture it was still holding after a
                // timeout. That is not a sign of life.
                if (now < reader->deadline_us) reader->deadline_us = now + VIDEO_TIMEOUT_US;
                reader->stats.last_video_us = now;
                reader->stats.last_video_at = time(NULL);
                profile_metadata_t *meta = &reader->stats.metadata;
                if (!meta->fps && stream_frame_rate_observe(&measurement, now)) {
                    meta->fps = measurement.fps;
                    meta->measured = true;
                    meta->observed_at = reader->stats.last_video_at;
                }
                reader->stats.video_packets++;
                reader->stats.video_bytes += packet->size;
            }
            profile_publish(reader, packet, audio);
            pthread_mutex_unlock(&reader->mutex);
            if (recovered) {
                recovered = false;
                if (failure) log_info("Camera '%s' %s profile recovered after: %s", reader->config.name,
                                      stream_profile_role_name(reader->role), profile_failure_name(failure));
            }
        }
        av_packet_unref(packet);
    }
    pthread_mutex_lock(&reader->mutex);
    profile_session(reader, NULL);
    reader->stats.first_video_us = reader->stats.last_video_us = 0;
    pthread_mutex_unlock(&reader->mutex);
done:
    av_dict_free(&options);
    av_packet_free(&packet);
    avformat_close_input(&input);
    return advancing;
}

void *profile_worker(void *arg) {
    profile_reader_t *reader = arg;
    char alias[MAX_STREAM_NAME + sizeof(STREAM_SECONDARY_SUFFIX)];
    char encoded[sizeof(alias) * 3], url[sizeof(encoded) + 32];
    if (!stream_profile_alias(reader->config.name, reader->role, alias, sizeof(alias))) return NULL;
    simple_url_escape(alias, encoded, sizeof(encoded));
    snprintf(url, sizeof(url), "rtsp://127.0.0.1:%d/%s", reader->port, encoded);
    unsigned seed = (unsigned)reader->start_us;
    int64_t retry_us = 500000, next = reader->start_us;
    while (wait_until(reader, next)) {
        pthread_mutex_lock(&reader->mutex);
        reader->stats.attempts++;
        pthread_mutex_unlock(&reader->mutex);
        // Never bypass go2rtc. A second session could overlap its own camera
        // connection when it returns, so an outage stays a visible gap.
        int error = 0;
        bool advanced = read_session(reader, url, &error);
        note_failure(reader, error, advanced);
        if (advanced) retry_us = 500000;
        next = av_gettime_relative() + retry_us + rand_r(&seed) % 250000;
        retry_us = FFMIN(retry_us * 2, 15000000);
    }
    return NULL;
}
