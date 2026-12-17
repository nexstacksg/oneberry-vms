// SPDX-License-Identifier: GPL-3.0-or-later
#include "profile_internal.h"
#include <libavutil/time.h>
#include <stdlib.h>
#include <string.h>

static pthread_mutex_t registry = PTHREAD_MUTEX_INITIALIZER;
static profile_reader_t *readers;
static int64_t next_start_us;

static profile_reader_t **lookup(const char *uuid, stream_profile_role_t role) {
    profile_reader_t **link = &readers;
    while (*link && ((*link)->role != role || strcmp((*link)->config.camera_uuid, uuid) != 0)) {
        link = &(*link)->next;
    }
    return link;
}

const char *profile_failure_name(profile_failure_t failure) {
    switch (failure) {
        case PROFILE_FAILURE_RELAY_UNAVAILABLE: return "relay_unavailable";
        case PROFILE_FAILURE_SOURCE_UNAVAILABLE: return "source_unavailable";
        case PROFILE_FAILURE_ALIAS_MISSING: return "alias_missing";
        case PROFILE_FAILURE_INTERRUPTED: return "interrupted";
        default: return "none";
    }
}

void profile_set_alias_missing(const char *uuid, stream_profile_role_t role, bool missing) {
    pthread_mutex_lock(&registry);
    profile_reader_t *reader = *lookup(uuid, role);
    if (reader) {
        pthread_mutex_lock(&reader->mutex);
        // Media or a newer failure may have arrived since relay management looked.
        profile_failure_t *failure = &reader->stats.failure;
        if (missing && *failure == PROFILE_FAILURE_SOURCE_UNAVAILABLE)
            *failure = PROFILE_FAILURE_ALIAS_MISSING;
        else if (!missing && *failure == PROFILE_FAILURE_ALIAS_MISSING)
            *failure = PROFILE_FAILURE_SOURCE_UNAVAILABLE;
        pthread_mutex_unlock(&reader->mutex);
    }
    pthread_mutex_unlock(&registry);
}

bool profile_snapshot(const char *uuid, stream_profile_role_t role, profile_stats_t *out) {
    if (!uuid || !out) return false;
    pthread_mutex_lock(&registry);
    profile_reader_t *reader = *lookup(uuid, role);
    bool found = reader != NULL;
    if (reader) {
        pthread_mutex_lock(&reader->mutex);
        *out = reader->stats;
        out->start_us = reader->start_us;
        pthread_mutex_unlock(&reader->mutex);
    }
    pthread_mutex_unlock(&registry);
    return found;
}

profile_subscription_t *profile_subscribe(const char *uuid, stream_profile_role_t role,
                                          bool audio, size_t max_bytes, unsigned max_ms) {
    if (!uuid) return NULL;
    pthread_mutex_lock(&registry);
    profile_reader_t *reader = *lookup(uuid, role);
    profile_subscription_t *sub = NULL;
    if (reader) {
        pthread_mutex_lock(&reader->mutex);
        sub = profile_attach(reader, audio, max_bytes, max_ms);
        pthread_mutex_unlock(&reader->mutex);
    }
    pthread_mutex_unlock(&registry);
    return sub;
}

void profile_unsubscribe(profile_subscription_t *sub) {
    if (!sub) return;
    pthread_mutex_lock(&registry);
    for (profile_reader_t *r = readers; r; r = r->next) {
        pthread_mutex_lock(&r->mutex);
        profile_detach(r, sub);
        pthread_mutex_unlock(&r->mutex);
    }
    pthread_mutex_unlock(&registry);
    profile_subscription_free(sub);
}

static void request_stop(profile_reader_t *reader) {
    atomic_store(&reader->stop, true);
    pthread_mutex_lock(&reader->mutex);
    pthread_cond_signal(&reader->wake);
    profile_detach(reader, NULL);
    pthread_mutex_unlock(&reader->mutex);
}

static void destroy_reader(profile_reader_t *reader) {
    pthread_cond_destroy(&reader->wake);
    pthread_mutex_destroy(&reader->mutex);
    free(reader);
}

static void retire(profile_reader_t **link) {
    profile_reader_t *reader = *link;
    *link = reader->next;
    pthread_join(reader->thread, NULL);
    destroy_reader(reader);
}

static bool start_reader(const stream_config_t *config, stream_profile_role_t role, int port) {
    profile_reader_t *reader = calloc(1, sizeof(*reader));
    if (!reader) return false;
    reader->config = *config;
    reader->role = role;
    reader->port = port;
    atomic_init(&reader->stop, false);
    pthread_mutex_init(&reader->mutex, NULL);
    pthread_condattr_t attr;
    pthread_condattr_init(&attr);
    pthread_condattr_setclock(&attr, CLOCK_MONOTONIC);
    pthread_cond_init(&reader->wake, &attr);
    pthread_condattr_destroy(&attr);
    int64_t now = av_gettime_relative();
    reader->start_us = FFMAX(now, next_start_us);
    if (pthread_create(&reader->thread, NULL, profile_worker, reader)) {
        destroy_reader(reader);
        return false;
    }
    next_start_us = reader->start_us + 50000;
    reader->next = readers;
    readers = reader;
    return true;
}

bool profile_reconcile(const stream_config_t *config, int relay_port) {
    if (!config || !config->camera_uuid[0] || !config->name[0] ||
        relay_port <= 0 || relay_port > 65535) return false;
    bool ok = true;
    pthread_mutex_lock(&registry);
    for (int role = PROFILE_MAIN; role <= PROFILE_SECONDARY; role++) {
        profile_reader_t **link = lookup(config->camera_uuid, role);
        profile_reader_t *r = *link;
        stream_profile_action_t action = stream_profile_change(r ? &r->config : NULL, config, role);
        if (r && action == PROFILE_KEEP && r->port != relay_port) action = PROFILE_REPLACE;
        if (r && (action == PROFILE_STOP || action == PROFILE_REPLACE)) {
            request_stop(r);
            retire(link);
        }
        if ((action == PROFILE_START || action == PROFILE_REPLACE) &&
            !start_reader(config, role, relay_port)) ok = false;
    }
    pthread_mutex_unlock(&registry);
    return ok;
}

void profile_remove(const char *uuid) {
    if (!uuid) return;
    pthread_mutex_lock(&registry);
    for (int role = PROFILE_MAIN; role <= PROFILE_SECONDARY; role++) {
        profile_reader_t **link = lookup(uuid, role);
        if (*link) {
            request_stop(*link);
            retire(link);
        }
    }
    pthread_mutex_unlock(&registry);
}

void profile_shutdown(void) {
    pthread_mutex_lock(&registry);
    for (profile_reader_t *r = readers; r; r = r->next) request_stop(r);
    while (readers) retire(&readers);
    next_start_us = 0;
    pthread_mutex_unlock(&registry);
}
