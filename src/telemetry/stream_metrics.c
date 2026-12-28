/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2026 OpenSensor Engineering and LightNVR contributors
 *
 * This file is part of LightNVR <https://github.com/opensensor/lightNVR>.
 */

/**
 * @file stream_metrics.c
 * @brief In-process stream health metric collection and ring buffers
 *
 * Implements per-stream QoS counters with a background sampler thread that
 * snapshots FPS/bitrate into ring buffers every 5 seconds for sparkline
 * rendering.  All metric updates use atomic operations or brief rwlock
 * acquisitions to minimise contention with video pipeline threads.
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>
#include <limits.h>

#include "telemetry/stream_metrics.h"
#include "core/event_producers.h"
#include "core/shutdown_coordinator.h"
#include "database/db_camera_observations.h"
#include <libavutil/time.h>
#include "core/recording_schedule.h"
#define LOG_COMPONENT "Metrics"
#include "core/logger.h"
#include "utils/strings.h"
#include "utils/interruptible_sleep.h"

/* ------------------------------------------------------------------ */
/*  Global state                                                       */
/* ------------------------------------------------------------------ */

static stream_metrics_t *g_metrics = NULL;   /* dynamically allocated array */
static int               g_max_streams = 0;
static bool              g_initialized = false;

/* Sampler thread */
static pthread_t         g_sampler_thread;
static bool              g_sampler_created;
static atomic_bool       g_sampler_running = false;
static interruptible_sleep_t g_sampler_wake;   /* woken by metrics_shutdown() */
#define SAMPLER_INTERVAL_SEC 5
#define OBSERVATION_PERSIST_INTERVAL_SEC (5 * 60)

/* ------------------------------------------------------------------ */
/*  Internal helpers                                                   */
/* ------------------------------------------------------------------ */

/**
 * Find an existing slot by name, or the first free slot.
 * Caller must NOT hold any slot lock.  Returns index or -1.
 */
static int find_slot(const char *stream_name) {
    int first_free = -1;
    for (int i = 0; i < g_max_streams; i++) {
        if (g_metrics[i].active &&
            strncmp(g_metrics[i].stream_name, stream_name, MAX_STREAM_NAME) == 0) {
            return i;
        }
        if (!g_metrics[i].active && first_free < 0) {
            first_free = i;
        }
    }
    return first_free;  /* -1 if all slots taken */
}

/**
 * Find an existing slot by name only (no allocation).
 */
static int find_active_slot(const char *stream_name) {
    for (int i = 0; i < g_max_streams; i++) {
        if (g_metrics[i].active &&
            strncmp(g_metrics[i].stream_name, stream_name, MAX_STREAM_NAME) == 0) {
            return i;
        }
    }
    return -1;
}

metrics_counter_delta_t metrics_merge_source_deltas(
    const uint64_t current_frames[METRICS_SOURCE_COUNT],
    const uint64_t current_bytes[METRICS_SOURCE_COUNT],
    uint64_t previous_frames[METRICS_SOURCE_COUNT],
    uint64_t previous_bytes[METRICS_SOURCE_COUNT]) {
    metrics_counter_delta_t merged = {0, 0};

    for (int source = 0; source < METRICS_SOURCE_COUNT; source++) {
        /* Treat a counter reset as a fresh source rather than underflowing. */
        uint64_t frame_delta = current_frames[source] >= previous_frames[source]
            ? current_frames[source] - previous_frames[source]
            : current_frames[source];
        uint64_t byte_delta = current_bytes[source] >= previous_bytes[source]
            ? current_bytes[source] - previous_bytes[source]
            : current_bytes[source];

        if (frame_delta > merged.frames) merged.frames = frame_delta;
        if (byte_delta > merged.bytes) merged.bytes = byte_delta;

        previous_frames[source] = current_frames[source];
        previous_bytes[source] = current_bytes[source];
    }

    return merged;
}

static void log_publish_failure(const char *type, const char *stream_name,
                                const char *error) {
    log_warn("Could not enqueue %s event for stream '%s': %s", type,
             stream_name, error && error[0] ? error : "unknown error");
}

static void publish_health_transition(
    const char *stream_name, stream_health_status_t old_status,
    stream_health_status_t new_status, bool initial_observation,
    time_t previous_changed_at, time_t now, double frame_age,
    double observed_fps, double expected_fps) {
    if ((!initial_observation && old_status == new_status) ||
        !stream_name || stream_name[0] == '\0') {
        return;
    }

    char error[256] = {0};
    if (new_status == STREAM_HEALTH_DOWN) {
        double failure_samples = frame_age / (double)SAMPLER_INTERVAL_SEC;
        int failures = failure_samples > (double)INT_MAX
            ? INT_MAX : (int)failure_samples;
        if (failures < 1) failures = 1;
        if (event_producer_publish_camera_offline_for_stream(
                stream_name, "frame_timeout", failures, now,
                error, sizeof(error)) != 0) {
            log_publish_failure("camera offline", stream_name, error);
        }
        return;
    }

    if (!initial_observation && old_status == STREAM_HEALTH_DOWN) {
        int64_t downtime_ms = previous_changed_at > 0 && now > previous_changed_at
            ? (int64_t)(now - previous_changed_at) * 1000 : 0;
        if (event_producer_publish_camera_recovered_for_stream(
                stream_name, downtime_ms, now, error, sizeof(error)) != 0) {
            log_publish_failure("camera recovered", stream_name, error);
        }
        error[0] = '\0';
    }

    if (new_status == STREAM_HEALTH_DEGRADED) {
        const char *reason = frame_age > STREAM_HEALTH_FRAME_TIMEOUT_UP
            ? "stale_frames" : "low_fps";
        if (event_producer_publish_stream_degraded_for_stream(
                stream_name, reason, observed_fps, expected_fps, now,
                error, sizeof(error)) != 0) {
            log_publish_failure("stream degraded", stream_name, error);
        }
    } else if (!initial_observation &&
               old_status == STREAM_HEALTH_DEGRADED) {
        if (event_producer_publish_stream_recovered_for_stream(
                stream_name, observed_fps, expected_fps, now,
                error, sizeof(error)) != 0) {
            log_publish_failure("stream recovered", stream_name, error);
        }
    }
}

/* ------------------------------------------------------------------ */
/*  Sampler thread                                                     */
/* ------------------------------------------------------------------ */

static stream_health_status_t sample_legacy(stream_metrics_t *m, time_t now) {
    /* --- Compute FPS and bitrate from counter deltas --- */
    uint64_t cur_source_frames[METRICS_SOURCE_COUNT];
    uint64_t cur_source_bytes[METRICS_SOURCE_COUNT];
    for (int source = 0; source < METRICS_SOURCE_COUNT; source++) {
        cur_source_frames[source] = atomic_load(&m->source_frames_total[source]);
        cur_source_bytes[source] = atomic_load(&m->source_bytes_received[source]);
    }
    if (m->prev_sample_time > 0) {
        double dt = difftime(now, m->prev_sample_time);
        if (dt > 0.0) {
            metrics_counter_delta_t observed = metrics_merge_source_deltas(
                cur_source_frames, cur_source_bytes,
                m->prev_source_frames, m->prev_source_bytes);
            double observed_fps = (double)observed.frames / dt;
            double observed_bitrate = ((double)observed.bytes * 8.0) / dt;
            /* Publish logical stream totals, not totals across consumers. */
            atomic_fetch_add(&m->frames_total, observed.frames);
            atomic_fetch_add(&m->bytes_received, observed.bytes);
            /* Avoid a long half-rate ramp when the first sample arrives. */
            m->current_fps = m->current_fps > 0.0
                ? 0.5 * m->current_fps + 0.5 * observed_fps
                : observed_fps;
            m->current_bitrate_bps = m->current_bitrate_bps > 0.0
                ? 0.5 * m->current_bitrate_bps + 0.5 * observed_bitrate
                : observed_bitrate;
        }
    }
    m->prev_sample_time   = now;
    /* --- Update uptime --- */
    if (m->stream_start_time > 0) {
        atomic_store(&m->uptime_seconds, (uint64_t)difftime(now, m->stream_start_time));
    }
    /* --- Health status --- */
    time_t last_frame = (time_t)atomic_load(&m->last_frame_ts);
    double frame_age  = (last_frame > 0) ? difftime(now, last_frame) : 999.0;
    double cfg_fps    = m->configured_fps;
    stream_health_status_t status;
    if (frame_age > STREAM_HEALTH_FRAME_TIMEOUT_DOWN) {
        status = STREAM_HEALTH_DOWN;
    } else if (frame_age > STREAM_HEALTH_FRAME_TIMEOUT_UP ||
               m->current_fps < cfg_fps * STREAM_HEALTH_FPS_RATIO) {
        status = STREAM_HEALTH_DEGRADED;
    } else {
        status = STREAM_HEALTH_UP;
    }
    return status;
}

static void project_main(stream_metrics_t *m) {
    const profile_metrics_t *p = &m->profiles[0];
    m->current_fps = p->fps;
    m->current_bitrate_bps = p->bitrate_bps;
    m->configured_fps = p->stats.metadata.fps;
    m->frames_total = p->stats.video_packets;
    m->bytes_received = p->stats.video_bytes;
    m->last_packet_ts = m->last_frame_ts = p->stats.last_video_at;
    m->reconnects_total = p->stats.reconnects;
    m->uptime_seconds = p->uptime;
}

void metrics_track_recording(stream_metrics_t *m, time_t now) {
    bool expected = m->record && recording_schedule_allows(m->scheduled, m->schedule, now);
    if (expected == m->recording_expected) return;
    m->recording_expected = expected;
    m->recording_expected_since = expected ? now : 0;
}

static stream_health_status_t sample_readers(stream_metrics_t *m, time_t now) {
    for (int role = PROFILE_MAIN; role <= PROFILE_SECONDARY && role < m->profile_count; role++) {
        profile_metrics_t *p = &m->profiles[role];
        profile_stats_t stats = {0};
        profile_snapshot(m->camera_uuid, role, &stats);
        metrics_sample_profile(p, &stats, av_gettime_relative());
        if (m->disabled) p->status = STREAM_HEALTH_DISABLED;
        metrics_history_append(&m->history[role], now, p->available, p->fps, p->bitrate_bps);
    }
    metrics_track_recording(m, now);
    project_main(m);
    return metrics_aggregate_profiles(m->profiles, m->profile_count);
}

bool metrics_observation_due(const stream_metrics_t *m, time_t now) {
    if (m->observation_persisted_at &&
        difftime(now, m->observation_persisted_at) < OBSERVATION_PERSIST_INTERVAL_SEC)
        return false;
    return m->last_frame_ts > m->persisted_video_at ||
           m->last_completed_segment_ts > m->persisted_recording_at;
}

static void *sampler_thread_func(void *arg) {
    (void)arg;
    log_set_thread_context("MetricsSampler", NULL);
    log_info("Metrics sampler thread started (interval: %ds)", SAMPLER_INTERVAL_SEC);

    while (g_sampler_running) {
        /* Interruptible sleep — metrics_shutdown() wakes this immediately. */
        interruptible_sleep_wait(&g_sampler_wake, SAMPLER_INTERVAL_SEC);
        if (is_shutdown_initiated()) {
            g_sampler_running = false;
        }
        if (!g_sampler_running) break;

        time_t now = time(NULL);

        for (int i = 0; i < g_max_streams; i++) {
            stream_metrics_t *m = &g_metrics[i];
            if (!m->active) continue;

            pthread_rwlock_wrlock(&m->lock);

            if (!m->active) {
                pthread_rwlock_unlock(&m->lock);
                continue;
            }
            stream_health_status_t status = m->profile_count
                ? sample_readers(m, now) : sample_legacy(m, now);
            time_t last_frame = atomic_load(&m->last_frame_ts);
            double frame_age = last_frame ? difftime(now, last_frame) : 999.0;
            double cfg_fps = m->configured_fps;
            stream_health_status_t previous_status =
                (stream_health_status_t)atomic_load(&m->health_status);
            bool initial_observation = !m->health_observed;
            time_t previous_changed_at = m->health_changed_at;
            bool health_changed = initial_observation ||
                status != previous_status;
            if (health_changed) {
                m->health_observed = true;
                m->health_changed_at = now;
            }
            atomic_store(&m->health_status, (int)status);
            atomic_store(&m->stream_up, status == STREAM_HEALTH_UP ? 1 : 0);

            char stream_name[MAX_STREAM_NAME];
            safe_strcpy(stream_name, m->stream_name, sizeof(stream_name), 0);
            double observed_fps = m->current_fps;
            double expected_fps = cfg_fps;
            int64_t last_recording =
                atomic_load(&m->last_completed_segment_ts);
            bool persist_observation = metrics_observation_due(m, now);

            if (!m->profile_count)
                metrics_history_append(&m->history[PROFILE_MAIN], now, true,
                                       m->current_fps, m->current_bitrate_bps);

            profile_metrics_t pending[2];
            char uuid[CAMERA_UUID_STRING_SIZE];
            memcpy(uuid, m->camera_uuid, sizeof(uuid));
            memcpy(pending, m->profiles, sizeof(pending));
            int roles = m->profile_count;
            pthread_rwlock_unlock(&m->lock);

            for (int role = 0; role < roles; role++) {
                profile_metrics_t *p = &pending[role];
                if (!p->dirty || db_profile_save(uuid, role, &p->stats.metadata, p->token)) continue;
                pthread_rwlock_wrlock(&m->lock);
                if (m->profiles[role].token == p->token) m->profiles[role].dirty = false;
                pthread_rwlock_unlock(&m->lock);
            }

            if (persist_observation) {
                if (db_camera_observation_record(stream_name, last_frame, last_recording) == 0) {
                    // Commit only after successful I/O, and only for the original camera.
                    pthread_rwlock_wrlock(&m->lock);
                    if (m->active && !strcmp(m->camera_uuid, uuid) && !strcmp(m->stream_name, stream_name)) {
                        m->observation_persisted_at = now;
                        if (last_frame > m->persisted_video_at) m->persisted_video_at = last_frame;
                        if (last_recording > m->persisted_recording_at) m->persisted_recording_at = last_recording;
                    }
                    pthread_rwlock_unlock(&m->lock);
                } else {
                    log_debug("Could not persist observation for stream '%s'", stream_name);
                }
            }

            if (health_changed && status != STREAM_HEALTH_STARTING && status != STREAM_HEALTH_DISABLED) {
                publish_health_transition(
                    stream_name, previous_status, status, initial_observation,
                    previous_changed_at, now, frame_age, observed_fps,
                    expected_fps);
            }
        }
    }

    log_info("Metrics sampler thread exiting");
    return NULL;
}

/* ------------------------------------------------------------------ */
/*  Public API                                                         */
/* ------------------------------------------------------------------ */

int metrics_init(int max_streams) {
    if (g_initialized) {
        log_warn("metrics_init called but already initialized");
        return 0;
    }
    if (max_streams <= 0) {
        max_streams = 128;
    }

    g_max_streams = max_streams;
    g_metrics = calloc((size_t)max_streams, sizeof(stream_metrics_t));
    if (!g_metrics) {
        log_error("Failed to allocate metrics array for %d streams", max_streams);
        return -1;
    }

    for (int i = 0; i < max_streams; i++) {
        pthread_rwlock_init(&g_metrics[i].lock, NULL);
    }

    g_initialized = true;

    /* Start sampler thread */
    if (interruptible_sleep_init(&g_sampler_wake) == 0) {
        g_sampler_running = true;
        if (pthread_create(&g_sampler_thread, NULL, sampler_thread_func, NULL) != 0) {
            log_error("Failed to create metrics sampler thread: %s", strerror(errno));
            g_sampler_running = false;
            interruptible_sleep_destroy(&g_sampler_wake);
        } else {
            g_sampler_created = true;
        }
    } else {
        log_error("Failed to initialize metrics sampler wake handle");
        /* Non-fatal: metrics still work, just no sparkline/health updates */
    }

    log_info("Metrics subsystem initialized for %d streams", max_streams);
    return 0;
}

void metrics_shutdown(void) {
    if (!g_initialized) return;

    /* Stop sampler thread */
    if (g_sampler_created) {
        g_sampler_created = false;
        g_sampler_running = false;
        interruptible_sleep_wake(&g_sampler_wake);   /* leave its sleep now */
        pthread_join(g_sampler_thread, NULL);
        interruptible_sleep_destroy(&g_sampler_wake);
        log_info("Metrics sampler thread stopped");
    }

    /* Destroy locks and free */
    for (int i = 0; i < g_max_streams; i++) {
        pthread_rwlock_destroy(&g_metrics[i].lock);
    }
    free(g_metrics);
    g_metrics = NULL;
    g_max_streams = 0;
    g_initialized = false;

    log_info("Metrics subsystem shut down");
}

// Allocate a new slot
static int metrics_get_slot(const char *stream_name) {
    if (!g_initialized || !stream_name || !stream_name[0]) return -1;

    while (1) {
        int idx = find_slot(stream_name);
        if (idx < 0) return -1;

        stream_metrics_t *m = &g_metrics[idx];
        if (!m->active) {
            pthread_rwlock_wrlock(&m->lock);
            /* Double-check after acquiring lock */
            if (!m->active) {
                memset(m->stream_name, 0, sizeof(m->stream_name));
                safe_strcpy(m->stream_name, stream_name, MAX_STREAM_NAME, 0);
                m->profile_count = 0;
                m->camera_uuid[0] = 0;
                m->disabled = false;
                m->recording_expected = false;
                m->recording_expected_since = 0;
                m->expected_segment_duration = 0;
                memset(m->profiles, 0, sizeof(m->profiles));
                memset(m->history, 0, sizeof(m->history));
                m->active = true;
                m->stream_start_time = time(NULL);
                m->prev_sample_time = m->stream_start_time;
                m->current_fps = 0.0;
                m->current_bitrate_bps = 0.0;
                m->connection_latency_ms = 0.0;

                m->last_segment_end_time = 0;
                m->observation_persisted_at = 0;
                m->persisted_video_at = m->persisted_recording_at = 0;
                m->configured_fps = 30.0; /* default, overridden by set_configured_fps */
                atomic_store(&m->health_status, (int)STREAM_HEALTH_DOWN);
                atomic_store(&m->stream_up, 0);
                m->health_observed = false;
                m->health_changed_at = 0;
                atomic_store(&m->last_packet_ts, 0);
                atomic_store(&m->last_frame_ts, 0);
                atomic_store(&m->frames_total, 0);
                atomic_store(&m->frames_dropped, 0);
                atomic_store(&m->bytes_received, 0);
                atomic_store(&m->reconnects_total, 0);
                atomic_store(&m->uptime_seconds, 0);
                atomic_store(&m->error_decode, 0);
                atomic_store(&m->error_timeout, 0);
                atomic_store(&m->error_protocol, 0);
                atomic_store(&m->error_io, 0);
                atomic_store(&m->recording_active, 0);
                atomic_store(&m->recording_bytes_written, 0);
                atomic_store(&m->recording_segments_total, 0);
                atomic_store(&m->recording_gaps_total, 0);
                atomic_store(&m->last_completed_segment_ts, 0);
                for (int source = 0; source < METRICS_SOURCE_COUNT; source++) {
                    atomic_store(&m->source_frames_total[source], 0);
                    atomic_store(&m->source_bytes_received[source], 0);
                    m->prev_source_frames[source] = 0;
                    m->prev_source_bytes[source] = 0;
                }
                log_info("Metrics slot %d allocated for stream '%s'", idx, stream_name);
                pthread_rwlock_unlock(&m->lock);
                return idx;
            }
            pthread_rwlock_unlock(&m->lock);

            // If m->active is true but the stream_name doesn't match,
            // someone else took this empty slot. We must loop and try again!
            if (strncmp(m->stream_name, stream_name, MAX_STREAM_NAME) != 0) {
                continue;
            }
        }
        return idx;
    }
}

bool metrics_reader_owned(const char *name) {
    int idx = g_initialized && name ? find_active_slot(name) : -1;
    return idx >= 0 && g_metrics[idx].profile_count > 0;
}

bool metrics_profiles(const char *uuid, profile_metrics_t out[2]) {
    if (!g_initialized || !uuid || !*uuid || !out) return false;
    for (int i = 0; i < g_max_streams; i++) {
        stream_metrics_t *m = &g_metrics[i];
        if (!m->active || !m->profile_count) continue;
        pthread_rwlock_rdlock(&m->lock);
        bool found = m->active && m->profile_count && !strcmp(uuid, m->camera_uuid);
        if (found) memcpy(out, m->profiles, sizeof(m->profiles));
        pthread_rwlock_unlock(&m->lock);
        if (found) return true;
    }
    return false;
}

void metrics_bind_profiles(const stream_config_t *cfg) {
    if (!cfg->camera_uuid[0]) return;
    int idx = metrics_get_slot(cfg->name);
    if (idx < 0) return;
    stream_metrics_t *m = &g_metrics[idx];
    int count = cfg->secondary_url[0] ? 2 : 1;
    bool disabled = !cfg->enabled || cfg->privacy_mode;
    profile_metrics_t fresh[2] = {0};
    for (int role = 0; role < count; role++) {
        profile_metrics_t *p = &fresh[role];
        profile_snapshot(cfg->camera_uuid, role, &p->stats);
        db_profile_load(cfg->camera_uuid, role, &p->stats.metadata, &p->token);
        p->status = disabled ? STREAM_HEALTH_DISABLED : STREAM_HEALTH_STARTING;
    }
    pthread_rwlock_wrlock(&m->lock);
    for (int role = 0; role < 2; role++) {
        profile_metrics_t *p = &m->profiles[role];
        if (role < count && role < m->profile_count && !strcmp(m->camera_uuid, cfg->camera_uuid) &&
            m->disabled == disabled &&
            p->token == fresh[role].token && p->stats.start_us == fresh[role].stats.start_us) continue;
        *p = fresh[role];
        m->history[role] = (metrics_history_t){0};
    }
    m->disabled = disabled;
    m->record = cfg->enabled && cfg->record && !cfg->privacy_mode;
    m->record_low = cfg->secondary_url[0] && !strcmp(cfg->recording_quality, "low");
    m->scheduled = cfg->record_on_schedule;
    memcpy(m->schedule, cfg->recording_schedule, sizeof(m->schedule));
    m->expected_segment_duration = cfg->segment_duration;
    safe_strcpy(m->camera_uuid, cfg->camera_uuid, sizeof(m->camera_uuid), 0);
    m->profile_count = count;
    project_main(m);
    m->health_status = metrics_aggregate_profiles(m->profiles, count);
    m->stream_up = m->health_status == STREAM_HEALTH_UP;
    pthread_rwlock_unlock(&m->lock);
}

void metrics_release_slot(const char *stream_name) {
    if (!g_initialized || !stream_name) return;

    int idx = find_active_slot(stream_name);
    if (idx < 0) return;

    stream_metrics_t *m = &g_metrics[idx];
    pthread_rwlock_wrlock(&m->lock);
    m->active = false;
    log_info("Metrics slot %d released for stream '%s'", idx, stream_name);
    pthread_rwlock_unlock(&m->lock);
}

void metrics_record_frame(const char *stream_name, int bytes, bool is_video) {
    metrics_record_frame_from_source(stream_name, bytes, is_video, METRICS_SOURCE_GENERIC);
}

void metrics_record_frame_from_source(const char *stream_name, int bytes,
                                      bool is_video, metrics_frame_source_t source) {
    if (!g_initialized || !stream_name) return;
    if (source < 0 || source >= METRICS_SOURCE_COUNT) {
        source = METRICS_SOURCE_GENERIC;
    }

    int idx = metrics_get_slot(stream_name);
    if (idx < 0) return;

    stream_metrics_t *m = &g_metrics[idx];
    pthread_rwlock_rdlock(&m->lock);
    if (m->profile_count || !m->active || strcmp(m->stream_name, stream_name) != 0) {
        pthread_rwlock_unlock(&m->lock);
        return;
    }
    if (is_video) {
        atomic_fetch_add(&m->source_frames_total[source], 1);
    }
    if (bytes > 0) {
        atomic_fetch_add(&m->source_bytes_received[source], (uint64_t)bytes);
    }
    time_t now = time(NULL);
    atomic_store(&m->last_packet_ts, (int_fast64_t)now);
    /* Audio proves that a transport session is alive, but it must never make
     * a frozen video producer healthy. */
    if (is_video) {
        atomic_store(&m->last_frame_ts, (int_fast64_t)now);
    }
    pthread_rwlock_unlock(&m->lock);
}

void metrics_record_drop(const char *stream_name) {
    if (!g_initialized || !stream_name) return;
    int idx = metrics_get_slot(stream_name);
    if (idx < 0) return;
    atomic_fetch_add(&g_metrics[idx].frames_dropped, 1);
}

void metrics_record_error(const char *stream_name, const char *error_type) {
    if (!g_initialized || !stream_name || !error_type) return;
    int idx = metrics_get_slot(stream_name);
    if (idx < 0) return;

    stream_metrics_t *m = &g_metrics[idx];
    if (strcmp(error_type, "decode") == 0) {
        atomic_fetch_add(&m->error_decode, 1);
    } else if (strcmp(error_type, "timeout") == 0) {
        atomic_fetch_add(&m->error_timeout, 1);
    } else if (strcmp(error_type, "protocol") == 0) {
        atomic_fetch_add(&m->error_protocol, 1);
    } else if (strcmp(error_type, "io") == 0) {
        atomic_fetch_add(&m->error_io, 1);
    }
}

void metrics_record_reconnect(const char *stream_name) {
    if (!g_initialized || !stream_name) return;
    int idx = metrics_get_slot(stream_name);
    if (idx < 0) return;
    pthread_rwlock_rdlock(&g_metrics[idx].lock);
    if (!g_metrics[idx].profile_count) atomic_fetch_add(&g_metrics[idx].reconnects_total, 1);
    pthread_rwlock_unlock(&g_metrics[idx].lock);
}

void metrics_record_segment_complete(const char *stream_name, time_t start_time,
                                     time_t end_time, uint64_t bytes) {
    if (!g_initialized || !stream_name) return;
    int idx = metrics_get_slot(stream_name);
    if (idx < 0) return;

    stream_metrics_t *m = &g_metrics[idx];
    pthread_rwlock_wrlock(&m->lock);

    /* Gap detection: compare with previous segment end */
    time_t gap_started_at = 0;
    int64_t gap_duration_ms = 0;
    if (m->last_segment_end_time > 0 && start_time > 0) {
        double gap = difftime(start_time, m->last_segment_end_time);
        if (gap > RECORDING_GAP_THRESHOLD_SEC) {
            atomic_fetch_add(&m->recording_gaps_total, 1);
            log_warn("Recording gap detected for stream '%s': %.0fs gap", stream_name, gap);
            gap_started_at = m->last_segment_end_time;
            gap_duration_ms = (int64_t)(gap * 1000.0);
        }
    }
    if (end_time > 0) {
        m->last_segment_end_time = end_time;
        atomic_store(&m->last_completed_segment_ts,
                     (int_fast64_t)end_time);
    } else {
        atomic_store(&m->last_completed_segment_ts,
                     (int_fast64_t)time(NULL));
    }
    if (start_time > 0 && end_time > start_time) {
        m->expected_segment_duration = (int)(end_time - start_time);
    }

    atomic_fetch_add(&m->recording_segments_total, 1);
    atomic_fetch_add(&m->recording_bytes_written, bytes);

    pthread_rwlock_unlock(&m->lock);

    if (gap_started_at > 0) {
        char error[256] = {0};
        time_t occurred_at = start_time > 0 ? start_time : time(NULL);
        if (event_producer_publish_recording_gap_for_stream(
                stream_name, gap_started_at, gap_duration_ms, occurred_at,
                error, sizeof(error)) != 0) {
            log_publish_failure("recording gap", stream_name, error);
        }
    }
}

void metrics_set_recording_active(const char *stream_name, bool active) {
    if (!g_initialized || !stream_name) return;
    int idx = metrics_get_slot(stream_name);
    if (idx < 0) return;
    stream_metrics_t *m = &g_metrics[idx];
    pthread_rwlock_wrlock(&m->lock);
    int next = active ? 1 : 0;
    int previous = atomic_load(&m->recording_active);
    if (previous != next) {
        /* A deliberate stop/start begins a new continuity session. This keeps
         * schedules, manual stops, and detection-only clips from becoming
         * false recording-gap events while preserving gaps between segments
         * inside one continuously active writer session. */
        m->last_segment_end_time = 0;
    }
    atomic_store(&m->recording_active, next);
    pthread_rwlock_unlock(&m->lock);
}

void metrics_set_connection_latency(const char *stream_name, double latency_ms) {
    if (!g_initialized || !stream_name) return;
    int idx = metrics_get_slot(stream_name);
    if (idx < 0) return;
    pthread_rwlock_wrlock(&g_metrics[idx].lock);
    if (!g_metrics[idx].profile_count) g_metrics[idx].connection_latency_ms = latency_ms;
    pthread_rwlock_unlock(&g_metrics[idx].lock);
}

void metrics_set_configured_fps(const char *stream_name, double fps) {
    if (!g_initialized || !stream_name) return;
    int idx = metrics_get_slot(stream_name);
    if (idx < 0) return;
    pthread_rwlock_wrlock(&g_metrics[idx].lock);
    if (!g_metrics[idx].profile_count) g_metrics[idx].configured_fps = fps;
    pthread_rwlock_unlock(&g_metrics[idx].lock);
}

int metrics_snapshot_statuses(metrics_status_t *out, int capacity) {
    if (!g_initialized || !out || capacity <= 0) return 0;
    int count = 0;
    for (int i = 0; i < g_max_streams && count < capacity; i++) {
        stream_metrics_t *m = &g_metrics[i];
        if (!m->active || !m->profile_count) continue;
        pthread_rwlock_rdlock(&m->lock);
        if (m->active && m->profile_count) {
            metrics_status_t *row = &out[count++];
            memcpy(row->camera_uuid, m->camera_uuid, sizeof(row->camera_uuid));
            memcpy(row->stream_name, m->stream_name, sizeof(row->stream_name));
            row->status = m->health_status;
            row->profile_count = m->profile_count;
            memcpy(row->profiles, m->profiles, sizeof(row->profiles));
            row->disabled = m->disabled;
            row->record = m->record;
            row->record_low = m->record_low;
            row->recording_expected_since = m->recording_expected_since;
            row->scheduled = m->scheduled;
            memcpy(row->schedule, m->schedule, sizeof(row->schedule));
        }
        pthread_rwlock_unlock(&m->lock);
    }
    return count;
}

int metrics_snapshot_all(stream_metrics_t *out_array, int max_count) {
    if (!g_initialized || !out_array || max_count <= 0) return 0;

    int count = 0;
    for (int i = 0; i < g_max_streams && count < max_count; i++) {
        stream_metrics_t *m = &g_metrics[i];
        if (!m->active) continue;

        pthread_rwlock_rdlock(&m->lock);
        if (!m->active) {
            pthread_rwlock_unlock(&m->lock);
            continue;
        }
        memcpy(&out_array[count], m, sizeof(stream_metrics_t));


        /* Re-read atomics into the snapshot for consistency */
        out_array[count].health_status    = atomic_load(&m->health_status);
        out_array[count].stream_up        = atomic_load(&m->stream_up);
        out_array[count].last_packet_ts   = atomic_load(&m->last_packet_ts);
        out_array[count].last_frame_ts    = atomic_load(&m->last_frame_ts);
        out_array[count].frames_total     = atomic_load(&m->frames_total);
        out_array[count].frames_dropped   = atomic_load(&m->frames_dropped);
        out_array[count].bytes_received   = atomic_load(&m->bytes_received);
        out_array[count].reconnects_total = atomic_load(&m->reconnects_total);
        out_array[count].uptime_seconds   = atomic_load(&m->uptime_seconds);
        out_array[count].error_decode     = atomic_load(&m->error_decode);
        out_array[count].error_timeout    = atomic_load(&m->error_timeout);
        out_array[count].error_protocol   = atomic_load(&m->error_protocol);
        out_array[count].error_io         = atomic_load(&m->error_io);
        out_array[count].recording_active         = atomic_load(&m->recording_active);
        out_array[count].recording_bytes_written  = atomic_load(&m->recording_bytes_written);
        out_array[count].recording_segments_total = atomic_load(&m->recording_segments_total);
        out_array[count].recording_gaps_total     = atomic_load(&m->recording_gaps_total);
        out_array[count].last_completed_segment_ts =
            atomic_load(&m->last_completed_segment_ts);

        pthread_rwlock_unlock(&m->lock);
        count++;
    }
    return count;
}

int metrics_get_ring_data(const char *stream_name, metrics_ring_sample_t *out, int max_count) {
    if (!g_initialized || !stream_name || !out || max_count <= 0) return 0;

    int idx = find_active_slot(stream_name);
    if (idx < 0) return 0;

    stream_metrics_t *m = &g_metrics[idx];
    pthread_rwlock_rdlock(&m->lock);

    int to_copy = metrics_history_read(&m->history[PROFILE_MAIN], out, max_count);
    pthread_rwlock_unlock(&m->lock);
    return to_copy;
}

int metrics_get_max_streams(void) {
    return g_max_streams;
}
