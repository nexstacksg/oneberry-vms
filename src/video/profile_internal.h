// SPDX-License-Identifier: GPL-3.0-or-later
#ifndef LIGHTNVR_PROFILE_INTERNAL_H
#define LIGHTNVR_PROFILE_INTERNAL_H

#include <libavformat/avformat.h>
#include <pthread.h>
#include <stdatomic.h>
#include "video/profile_reader.h"
#include "video/profile_subscription.h"

// Lock order: registry, reader, subscription. Only the worker touches FFmpeg input.
typedef struct profile_reader {
    struct profile_reader *next;
    stream_config_t config;
    stream_profile_role_t role;
    int port;
    pthread_t thread;
    pthread_mutex_t mutex;
    pthread_cond_t wake;
    atomic_bool stop, recording;
    int64_t deadline_us, start_us;
    profile_stats_t stats;
    profile_description_t *description;
    profile_subscription_t *subs;
} profile_reader_t;

void *profile_worker(void *arg);
profile_description_t *profile_describe(const AVFormatContext *input, uint64_t generation);
void profile_description_free(profile_description_t *description);
// Caller holds reader mutex.
profile_subscription_t *profile_attach(profile_reader_t *reader, bool audio,
                                       size_t max_bytes, unsigned max_ms);
void profile_subscription_free(profile_subscription_t *sub);
void profile_detach(profile_reader_t *reader, profile_subscription_t *sub);
void profile_publish(profile_reader_t *reader, const AVPacket *packet, bool audio);
void profile_session(profile_reader_t *reader, profile_description_t *description);
#endif
