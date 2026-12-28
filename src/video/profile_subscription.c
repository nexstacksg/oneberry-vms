// SPDX-License-Identifier: GPL-3.0-or-later
#include "profile_internal.h"
#include "video/media_memory.h"
#include <libavutil/time.h>
#include <stdlib.h>

typedef struct packet_node {
    struct packet_node *next;
    int64_t queued_us;
    AVPacket *packet;
} packet_node_t;

// Payload plus the structures that keep it queued.
static size_t node_charge(const AVPacket *packet) {
    return (size_t)packet->size + sizeof(packet_node_t) + sizeof(AVPacket);
}

struct profile_subscription {
    profile_subscription_t *next;
    pthread_mutex_t mutex;
    pthread_cond_t ready;
    bool audio, closed, gap, overflow;
    uint64_t generation, gap_generation, overflow_generation;
    profile_description_t *pending;
    size_t bytes, max_bytes;
    size_t charged; // In the shared budget: bytes plus what keeps them queued
    int64_t max_age_us;
    packet_node_t *head, *tail;
};

void profile_description_free(profile_description_t *description) {
    if (!description) return;
    for (unsigned i = 0; i < description->count; i++) {
        avcodec_parameters_free(&description->tracks[i].codec);
    }
    free(description);
}

static bool add_track(profile_description_t *desc, int index, AVRational base,
                      AVRational rate, const AVCodecParameters *params) {
    profile_track_t *track = &desc->tracks[desc->count++];
    *track = (profile_track_t){index, base, rate, avcodec_parameters_alloc()};
    return track->codec && avcodec_parameters_copy(track->codec, params) >= 0;
}

profile_description_t *profile_describe(const AVFormatContext *input, uint64_t generation) {
    profile_description_t *desc = calloc(1, sizeof(*desc) + input->nb_streams * sizeof(profile_track_t));
    if (!desc) return NULL;
    desc->generation = generation;
    bool video = false;
    for (unsigned i = 0; i < input->nb_streams; i++) {
        const AVStream *s = input->streams[i];
        enum AVMediaType type = s->codecpar->codec_type;
        if (type != AVMEDIA_TYPE_VIDEO && type != AVMEDIA_TYPE_AUDIO) continue;
        video |= type == AVMEDIA_TYPE_VIDEO;
        if (!add_track(desc, s->index, s->time_base, s->avg_frame_rate, s->codecpar)) {
            video = false;
            break;
        }
    }
    if (video) return desc;
    profile_description_free(desc);
    return NULL;
}

void profile_event_clear(profile_event_t *event) {
    av_packet_free(&event->packet);
    profile_description_free(event->description);
    *event = (profile_event_t){0};
}

static void flush(profile_subscription_t *sub) {
    while (sub->head) {
        packet_node_t *node = sub->head;
        sub->head = node->next;
        media_memory_release(MEDIA_MEMORY_RECORDER, node_charge(node->packet));
        av_packet_free(&node->packet);
        free(node);
    }
    sub->tail = NULL;
    sub->bytes = sub->charged = 0;
}

static void set_description(profile_subscription_t *sub, const profile_description_t *desc) {
    profile_description_free(sub->pending);
    sub->pending = NULL;
    flush(sub);
    if (!desc) {
        sub->gap = true;
        sub->gap_generation = sub->generation;
    } else {
        sub->generation = desc->generation;
        sub->pending = calloc(1, sizeof(*desc) + desc->count * sizeof(profile_track_t));
        if (!sub->pending) sub->closed = true;
        else {
            sub->pending->generation = desc->generation;
            for (unsigned i = 0; i < desc->count; i++) {
                const profile_track_t *t = &desc->tracks[i];
                if (!sub->audio && t->codec->codec_type == AVMEDIA_TYPE_AUDIO) continue;
                if (!add_track(sub->pending, t->index, t->time_base, t->avg_frame_rate, t->codec)) {
                    sub->closed = true;
                    break;
                }
            }
        }
    }
    pthread_cond_signal(&sub->ready);
}

void profile_session(profile_reader_t *reader, profile_description_t *description) {
    profile_description_free(reader->description);
    reader->description = description;
    for (profile_subscription_t *sub = reader->subs; sub; sub = sub->next) {
        pthread_mutex_lock(&sub->mutex);
        if (!sub->closed) set_description(sub, description);
        pthread_mutex_unlock(&sub->mutex);
    }
}

profile_subscription_t *profile_attach(profile_reader_t *reader, bool audio,
                                       size_t max_bytes, unsigned max_ms) {
    if (!max_bytes || !max_ms) return NULL;
    profile_subscription_t *sub = calloc(1, sizeof(*sub));
    if (!sub) return NULL;
    pthread_mutex_init(&sub->mutex, NULL);
    pthread_condattr_t attr;
    pthread_condattr_init(&attr);
    pthread_condattr_setclock(&attr, CLOCK_MONOTONIC);
    pthread_cond_init(&sub->ready, &attr);
    pthread_condattr_destroy(&attr);
    sub->audio = audio;
    sub->max_bytes = max_bytes;
    sub->max_age_us = (int64_t)max_ms * 1000;
    media_memory_add_queue(MEDIA_MEMORY_RECORDER);
    if (reader->description) set_description(sub, reader->description);
    sub->next = reader->subs;
    reader->subs = sub;
    reader->stats.subscribers++;
    return sub;
}

void profile_cancel(profile_subscription_t *sub) {
    pthread_mutex_lock(&sub->mutex);
    sub->closed = true;
    flush(sub);
    profile_description_free(sub->pending);
    sub->pending = NULL;
    pthread_cond_signal(&sub->ready);
    pthread_mutex_unlock(&sub->mutex);
}

// NULL target closes the whole list. Handles remain owned by consumers.
void profile_detach(profile_reader_t *reader, profile_subscription_t *target) {
    profile_subscription_t **link = &reader->subs;
    while (*link) {
        profile_subscription_t *sub = *link;
        if (!target || target == sub) {
            *link = sub->next;
            reader->stats.subscribers--;
            profile_cancel(sub);
            if (target) break;
        } else {
            link = &sub->next;
        }
    }
}

void profile_subscription_free(profile_subscription_t *sub) {
    media_memory_remove_queue(MEDIA_MEMORY_RECORDER);
    pthread_cond_destroy(&sub->ready);
    pthread_mutex_destroy(&sub->mutex);
    free(sub);
}

static void overflow(profile_subscription_t *sub) {
    flush(sub);
    sub->overflow = true;
    sub->overflow_generation = sub->generation;
}

static void expire(profile_subscription_t *sub, int64_t now) {
    if (sub->head && now - sub->head->queued_us >= sub->max_age_us) {
        overflow(sub);
    }
}

void profile_publish(profile_reader_t *reader, const AVPacket *packet, bool audio) {
    if (packet->size <= 0) return;
    for (profile_subscription_t *sub = reader->subs; sub; sub = sub->next) {
        if (audio && !sub->audio) continue;
        pthread_mutex_lock(&sub->mutex);
        if (!sub->closed) {
            int64_t now = av_gettime_relative();
            expire(sub, now);
            if ((size_t)packet->size > sub->max_bytes - sub->bytes) {
                overflow(sub);
            }
            bool charged = (size_t)packet->size <= sub->max_bytes &&
                media_memory_charge_fair(MEDIA_MEMORY_RECORDER, node_charge(packet), sub->charged);
            packet_node_t *node = charged ? calloc(1, sizeof(*node)) : NULL;
            if (node) node->packet = av_packet_clone(packet);
            if (node && node->packet) {
                node->queued_us = now;
                if (sub->tail) sub->tail->next = node;
                else sub->head = node;
                sub->tail = node;
                sub->bytes += packet->size;
                sub->charged += node_charge(packet);
            } else {
                if (charged) media_memory_release(MEDIA_MEMORY_RECORDER, node_charge(packet));
                free(node);
                overflow(sub);
            }
            pthread_cond_signal(&sub->ready);
        }
        pthread_mutex_unlock(&sub->mutex);
    }
}

bool profile_continuous(profile_subscription_t *sub, uint64_t generation) {
    pthread_mutex_lock(&sub->mutex);
    expire(sub, av_gettime_relative());
    bool valid = !sub->closed && !sub->gap && !sub->overflow &&
                 !sub->pending && sub->generation == generation;
    pthread_mutex_unlock(&sub->mutex);
    return valid;
}

static profile_event_t next_event(profile_subscription_t *sub, const struct timespec *deadline) {
    pthread_mutex_lock(&sub->mutex);
    while (!sub->closed && !sub->gap && !sub->overflow && !sub->pending && !sub->head) {
        if (!deadline) {
            pthread_cond_wait(&sub->ready, &sub->mutex);
        } else if (pthread_cond_timedwait(&sub->ready, &sub->mutex, deadline)) {
            pthread_mutex_unlock(&sub->mutex);
            return (profile_event_t){.type = PROFILE_TIMEOUT};
        }
    }
    expire(sub, av_gettime_relative());
    profile_event_t event = {.generation = sub->generation};
    if (sub->closed) event.type = PROFILE_CLOSED;
    else if (sub->gap) {
        event.type = PROFILE_DISCONTINUITY;
        event.generation = sub->gap_generation;
        sub->gap = false;
    } else if (sub->overflow) {
        event.type = PROFILE_OVERFLOW;
        event.generation = sub->overflow_generation;
        sub->overflow = false;
    } else if (sub->pending) {
        event.type = PROFILE_DESCRIPTION;
        event.description = sub->pending;
        sub->pending = NULL;
    } else {
        packet_node_t *node = sub->head;
        sub->head = node->next;
        if (!sub->head) sub->tail = NULL;
        event.type = PROFILE_PACKET;
        event.packet = node->packet;
        event.queued_us = av_gettime_relative() - node->queued_us;
        event.queued_bytes = sub->bytes;
        sub->bytes -= event.packet->size;
        sub->charged -= node_charge(event.packet);
        media_memory_release(MEDIA_MEMORY_RECORDER, node_charge(event.packet));
        free(node);
    }
    pthread_mutex_unlock(&sub->mutex);
    return event;
}

profile_event_t profile_next(profile_subscription_t *sub) {
    return next_event(sub, NULL);
}

profile_event_t profile_next_timeout(profile_subscription_t *sub, unsigned timeout_ms) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    ts.tv_nsec += (timeout_ms % 1000) * 1000000L;
    ts.tv_sec += timeout_ms / 1000 + ts.tv_nsec / 1000000000L;
    ts.tv_nsec %= 1000000000L;
    return next_event(sub, &ts);
}
