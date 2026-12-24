/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2025-2026 OpenSensor Engineering and LightNVR contributors
 *
 * This file is part of LightNVR <https://github.com/opensensor/lightNVR>.
 */

/**
 * MP4 Recording Core
 *
 * This module is responsible for managing MP4 recording threads.
 * Each recording thread is responsible for starting and stopping an MP4 recorder
 * for a specific stream. The actual RTSP interaction is contained within the
 * MP4 writer module.
 */

#define _POSIX_C_SOURCE 200809L
#define _XOPEN_SOURCE 700
#define _GNU_SOURCE

#include "core/recording_policy.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <pthread.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <fcntl.h>
#include <errno.h>
#include <time.h>
#include <dirent.h>
#include <sys/time.h>
#include <signal.h>

#include "core/logger.h"
#include "core/config.h"
#include "video/stream_profile.h"
#include "core/url_utils.h"
#include "core/path_utils.h"
#include "core/shutdown_coordinator.h"
#include "utils/strings.h"
#include "video/stream_manager.h"
#include "video/streams.h"
#include "video/mp4_writer.h"
#include "video/mp4_recording.h"
#include "video/mp4_recording_internal.h"
#include "video/recording_path.h"
#include "video/mp4_writer_thread.h"
#include "video/mp4_segment_recorder.h"
#include "video/stream_packet_processor.h"
#include "video/thread_utils.h"
#include "database/db_events.h"
#include "video/go2rtc/go2rtc_stream.h"


// Hash map for tracking running MP4 recording contexts
mp4_recording_ctx_t *recording_contexts[MAX_STREAMS];

// Mutex protecting recording_contexts[] from concurrent access.
// Must NOT be held across blocking operations such as pthread_join_with_timeout()
// or mp4_writer_is_recording(), which waits for a reader that is being stopped.
static pthread_mutex_t recording_contexts_mutex = PTHREAD_MUTEX_INITIALIZER;

// Slots claimed by a starter that has not published its context yet. Held
// separately from recording_contexts[] on purpose: the mutex is dropped during
// directory creation and path setup, and every other reader of that array does
// `if (recording_contexts[i]) recording_contexts[i]->...`, so parking a
// sentinel pointer there would be dereferenced. Guarded by the mutex above.
static bool recording_slot_reserved[MAX_STREAMS];

/**
 * @brief Claim a free recording slot. Caller must hold recording_contexts_mutex.
 *
 * @return Reserved slot index, or -1 when every slot is taken. A reserved slot
 *         must later be handed to publish_recording_slot(), on success and on
 *         every failure path, or it leaks for the lifetime of the process.
 */
static int reserve_recording_slot_locked(void) {
    for (int i = 0; i < g_config.max_streams; i++) {
        if (!recording_contexts[i] && !recording_slot_reserved[i]) {
            recording_slot_reserved[i] = true;
            return i;
        }
    }
    return -1;
}

/**
 * @brief Publish a finished context into its reserved slot, or drop the claim.
 *
 * @param ctx Context to publish, or NULL to release the slot unused.
 */
static void publish_recording_slot(int slot, mp4_recording_ctx_t *ctx) {
    if (slot < 0) return;
    pthread_mutex_lock(&recording_contexts_mutex);
    if (ctx) recording_contexts[slot] = ctx;
    recording_slot_reserved[slot] = false;
    pthread_mutex_unlock(&recording_contexts_mutex);
}

// Publish or detach the writer a context owns. Returns the previous one, which
// the caller may close: no new reader can borrow it through the context.
static mp4_writer_t *set_context_writer(mp4_recording_ctx_t *ctx, mp4_writer_t *writer) {
    pthread_mutex_lock(&recording_contexts_mutex);
    mp4_writer_t *previous = ctx->mp4_writer;
    ctx->mp4_writer = writer;
    pthread_mutex_unlock(&recording_contexts_mutex);
    return previous;
}

// Flag to indicate if shutdown is in progress
volatile sig_atomic_t shutdown_in_progress = 0;

// Forward declarations
static void *mp4_recording_thread(void *arg);

bool mp4_uses_shared_input(const stream_config_t *config) {
#ifdef USE_GO2RTC
    const char *legacy = getenv("LIGHTNVR_LEGACY_RECORDING");
    return g_config.go2rtc_enabled && config->camera_uuid[0] && !(legacy && !strcmp(legacy, "1"));
#else
    (void)config;
    return false;
#endif
}

#define RECORDING_QUALITY_LOW  "low"

static bool stream_uses_low_quality_recording(const stream_config_t *config) {
    return config &&
           config->secondary_url[0] != '\0' &&
           strcmp(config->recording_quality, RECORDING_QUALITY_LOW) == 0;
}

static void get_recording_input_url(const stream_config_t *config,
                                    char *buffer,
                                    size_t buffer_size) {
    const char *source_url = NULL;

    if (!config || !buffer || buffer_size == 0) {
        return;
    }

    source_url = stream_uses_low_quality_recording(config) ? config->secondary_url : config->url;
    strncpy(buffer, source_url, buffer_size - 1);
    buffer[buffer_size - 1] = '\0';
}

/**
 * Join and free a dead recording context that has already been extracted from
 * recording_contexts[] by the caller.
 *
 * CONTRACT: The caller MUST have:
 *   1. Acquired recording_contexts_mutex
 *   2. Set ctx->running = 0
 *   3. Nulled the recording_contexts[] slot
 *   4. Released recording_contexts_mutex
 * before calling this function.  The join is performed WITHOUT holding the
 * mutex so that other threads are not blocked for up to 15 seconds.
 *
 * The outer recording thread handles all writer cleanup (stop inner RTSP
 * thread, unregister, close).  Do NOT call mp4_writer_close() or
 * unregister_mp4_writer_for_stream() from here — that would race with the
 * outer thread and cause double-free / spurious "No MP4 writer found" warns.
 *
 * @param ctx         The dead context extracted from recording_contexts[].
 * @param stream_name For logging only.
 */
/*
 * Decide whether a start request for stream_name may proceed.
 *
 * Returns 0 when no context exists for the stream (a stopped one was reaped
 * first if necessary), 1 when a context already serves it (the caller reports
 * success), and -1 when the previous context has stopped but its thread has
 * not finished exiting (the caller reports failure so the next service check
 * retries).
 *
 * The outer recording thread owns its inner RTSP reader: it restarts a dead
 * reader itself, with bounded attempts and then a cooldown, and it is the only
 * thread that unregisters and closes the writer. A context whose thread is
 * still running is therefore never torn down from here. The previous "exists
 * but is dead" path did exactly that whenever the reader was merely
 * restarting: it detached the live thread after a 15 s join timeout and
 * started a second thread for the same stream, whose writer registration
 * replaced and closed the writer the detached thread was still using. On
 * cameras the box cannot reach that produced a SIGSEGV every few minutes.
 */
static int claim_start_for_stream(const char *stream_name) {
    mp4_recording_ctx_t *stopped = NULL;
    int slot = -1;
    pthread_mutex_lock(&recording_contexts_mutex);
    for (int i = 0; i < g_config.max_streams; i++) {
        mp4_recording_ctx_t *ctx = recording_contexts[i];
        if (!ctx || strcmp(ctx->config.name, stream_name) != 0) {
            continue;
        }
        if (ctx->running) {
            mp4_writer_t *writer = mp4_writer_borrow(ctx->mp4_writer);
            pthread_mutex_unlock(&recording_contexts_mutex);
            bool healthy = writer && mp4_writer_is_recording(writer);
            mp4_writer_release(writer);
            if (healthy) {
                log_info("MP4 recording for stream %s already running and healthy", stream_name);
            } else if (!writer) {
                log_info("MP4 recording for stream %s is initializing, skipping duplicate start", stream_name);
            } else {
                log_info("MP4 recording thread for stream %s is alive and recovering its RTSP reader; "
                         "leaving it to finish", stream_name);
            }
            return 1;
        }
        if (ctx->reaping) {
            pthread_mutex_unlock(&recording_contexts_mutex);
            log_info("MP4 recording for stream %s is being reaped by another starter", stream_name);
            return -1;
        }
        // The thread cleared running on its way out (or a stop request did).
        // Reap it here, but keep the slot until the join succeeds so nobody
        // starts a second thread for the stream in the meantime.
        ctx->reaping = 1;
        stopped = ctx;
        slot = i;
        break;
    }
    pthread_mutex_unlock(&recording_contexts_mutex);
    if (!stopped) {
        return 0;
    }

    int join_result = pthread_join_with_timeout(stopped->thread, NULL, 15);
    pthread_mutex_lock(&recording_contexts_mutex);
    if (join_result != 0) {
        stopped->reaping = 0;
        pthread_mutex_unlock(&recording_contexts_mutex);
        log_warn("MP4 recording thread for stream %s has stopped but not exited within 15 s; "
                 "will retry on the next check", stream_name);
        return -1;
    }
    if (recording_contexts[slot] == stopped) {
        recording_contexts[slot] = NULL;
    }
    pthread_mutex_unlock(&recording_contexts_mutex);

    // The thread normally stops its reader, unregisters and closes its writer
    // before exiting. A writer still attached means it left through an error
    // path before that block; the thread is gone, so closing here is safe.
    if (stopped->mp4_writer) {
        mp4_writer_t *writer = stopped->mp4_writer;
        stopped->mp4_writer = NULL;
        unregister_mp4_writer_for_stream(stream_name);
        mp4_writer_close(writer);
    }
    free(stopped);
    log_info("Reaped exited MP4 recording thread for stream %s, restarting", stream_name);
    return 0;
}

bool mp4_recording_thread_alive(const char *stream_name) {
    if (!stream_name || stream_name[0] == '\0') {
        return false;
    }
    bool alive = false;
    pthread_mutex_lock(&recording_contexts_mutex);
    for (int i = 0; i < g_config.max_streams; i++) {
        mp4_recording_ctx_t *ctx = recording_contexts[i];
        if (ctx && ctx->running && strcmp(ctx->config.name, stream_name) == 0) {
            alive = true;
            break;
        }
    }
    pthread_mutex_unlock(&recording_contexts_mutex);
    return alive;
}

bool recording_trigger_is_automatic(const char *trigger_type) {
    return trigger_type && (!strcmp(trigger_type, "scheduled") ||
                            !strcmp(trigger_type, "continuous"));
}

void mp4_recording_update_schedule(mp4_writer_t *writer, bool scheduled) {
    if (!writer || !recording_trigger_is_automatic(writer->trigger_type)) return;
    const char *trigger = scheduled ? "scheduled" : "continuous";
    pthread_mutex_lock(&recording_contexts_mutex);
    writer->schedule_restricted = scheduled;
    safe_strcpy(writer->trigger_type, trigger, sizeof(writer->trigger_type), 0);
    for (int i = 0; i < g_config.max_streams; i++) {
        mp4_recording_ctx_t *ctx = recording_contexts[i];
        if (ctx && ctx->mp4_writer == writer) {
            safe_strcpy(ctx->trigger_type, trigger, sizeof(ctx->trigger_type), 0);
            break;
        }
    }
    pthread_mutex_unlock(&recording_contexts_mutex);
}

int get_mp4_recording_runtime_info(const char *stream_name,
                                   recording_runtime_info_t *info) {
    if (!stream_name || !info) {
        return -1;
    }

    memset(info, 0, sizeof(*info));
    pthread_mutex_lock(&recording_contexts_mutex);
    for (int i = 0; i < g_config.max_streams; i++) {
        mp4_recording_ctx_t *ctx = recording_contexts[i];
        if (!ctx || strcmp(ctx->config.name, stream_name) != 0) {
            continue;
        }

        bool running = ctx->running;
        mp4_writer_t *writer = mp4_writer_borrow(ctx->mp4_writer);
        safe_strcpy(info->trigger_type,
                    ctx->trigger_type[0] ? ctx->trigger_type : "scheduled",
                    sizeof(info->trigger_type), 0);
        pthread_mutex_unlock(&recording_contexts_mutex);

        info->initializing = running && !writer;
        info->active = running && writer && mp4_writer_is_recording(writer);
        if (writer) {
            info->recording_id = writer->current_recording_id;
        }
        mp4_writer_release(writer);
        return (info->active || info->initializing) ? 0 : 1;
    }
    pthread_mutex_unlock(&recording_contexts_mutex);
    return 1;
}

/**
 * MP4 recording thread function for a single stream
 *
 * This thread is responsible for:
 * 1. Creating and managing the output directory
 * 2. Creating the MP4 writer
 * 3. Starting the self-managing RTSP recording thread in the MP4 writer
 * 4. Updating recording metadata
 * 5. Cleaning up resources when done
 */
static void *mp4_recording_thread(void *arg) {
    mp4_recording_ctx_t *ctx = (mp4_recording_ctx_t *)arg;

    // Make a local copy of the stream name for thread safety
    char stream_name[MAX_STREAM_NAME];
    safe_strcpy(stream_name, ctx->config.name, MAX_STREAM_NAME, 0);

    log_set_thread_context("MP4Recorder", stream_name);
    log_info("Starting MP4 recording thread for stream %s", stream_name);

    // Check if we're still running (might have been stopped during initialization)
    if (!ctx->running || shutdown_in_progress) {
        log_info("MP4 recording thread for %s exiting early due to shutdown", stream_name);
        return NULL;
    }

    // Verify output directory exists and is writable
    char mp4_dir[MAX_PATH_LENGTH];
    safe_strcpy(mp4_dir, ctx->output_path, MAX_PATH_LENGTH, 0);

    // Remove filename from path to get directory
    char *last_slash = strrchr(mp4_dir, '/');
    if (last_slash) {
        *last_slash = '\0';
    }

    struct stat st;
    if (stat(mp4_dir, &st) != 0 || !S_ISDIR(st.st_mode)) {
        log_error("Output directory does not exist or is not a directory: %s", mp4_dir);

        // Recreate it as a last resort
        int ret_mkdir = mkdir_recursive(mp4_dir);
        if (ret_mkdir != 0 || stat(mp4_dir, &st) != 0 || !S_ISDIR(st.st_mode)) {
            log_error("Failed to create output directory: %s (return code: %d)", mp4_dir, ret_mkdir);
            ctx->running = 0;
            return NULL;
        }

        // Set permissions
        if (chmod_path(mp4_dir, 0755) != 0) {
            log_warn("Failed to set permissions on directory: %s", mp4_dir);
        }

        log_info("Successfully created output directory: %s", mp4_dir);
    }

    // Check directory permissions
    if (access(mp4_dir, W_OK) != 0) {
        log_error("Output directory is not writable: %s", mp4_dir);

        // Try to fix permissions
        if (chmod_path(mp4_dir, 0755) != 0) {
            log_warn("Failed to set permissions on directory: %s", mp4_dir);
        }

        if (access(mp4_dir, W_OK) != 0) {
            log_error("Still unable to write to output directory: %s", mp4_dir);
            ctx->running = 0;
            return NULL;
        }

        log_info("Successfully fixed permissions for output directory: %s", mp4_dir);
    }

    // Check again if we're still running
    if (!ctx->running || shutdown_in_progress) {
        log_info("MP4 recording thread for %s exiting after directory checks due to shutdown", stream_name);
        return NULL;
    }

    // Create MP4 writer
    mp4_writer_t *writer = mp4_writer_create(ctx->output_path, stream_name);
    if (!writer) {
        log_error("Failed to create MP4 writer for %s", stream_name);
        ctx->running = 0;
        return NULL;
    }
    writer->placement = ctx->placement;
    safe_strcpy(writer->camera_uuid, ctx->config.camera_uuid,
                sizeof(writer->camera_uuid), 0);

    // Configure audio recording based on stream config BEFORE anything else uses the writer
    mp4_writer_set_audio(writer, ctx->config.record_audio ? 1 : 0);

    // Set trigger type on the writer
    if (ctx->trigger_type[0] != '\0') {
        safe_strcpy(writer->trigger_type, ctx->trigger_type, sizeof(writer->trigger_type), 0);
    }
    writer->schedule_restricted =
        strcmp(writer->trigger_type, "scheduled") == 0 &&
        ctx->config.record_on_schedule;

    log_info("Created MP4 writer for %s at %s (trigger_type: %s)", stream_name, ctx->output_path, writer->trigger_type);

    set_context_writer(ctx, writer);

    // Register the MP4 writer for this stream so get_recording_state() can find it
    if (register_mp4_writer_for_stream(stream_name, ctx->mp4_writer) != 0) {
        // The previous recording thread for this stream still owns a
        // registered writer (it was stopped but has not finished exiting).
        // Two threads on one stream would free each other's state, so back
        // off; the next service check starts again once it is gone.
        log_warn("Not starting MP4 recording for %s: its previous writer is still registered",
                 stream_name);
        mp4_writer_close(set_context_writer(ctx, NULL));
        ctx->running = 0;
        return NULL;
    }
    log_info("Registered MP4 writer for stream %s", stream_name);

    // Set segment duration in the MP4 writer
    int segment_duration = g_config.recording_segment_seconds > 0 ? g_config.recording_segment_seconds : RECORDING_DEFAULT_SECONDS;
    mp4_writer_set_segment_duration(ctx->mp4_writer, segment_duration);
    log_info("Set segment duration to %d seconds for MP4 writer for stream %s",
             segment_duration, stream_name);

    // Check if this stream is using go2rtc for recording
    char actual_url[MAX_PATH_LENGTH];
    char recording_source_name[MAX_STREAM_NAME + sizeof(STREAM_SECONDARY_SUFFIX)];
    bool using_go2rtc = false;

    // Forward declarations for go2rtc integration
    extern bool go2rtc_integration_is_using_go2rtc_for_recording(const char *stream_name);

    stream_profile_role_t role = stream_uses_low_quality_recording(&ctx->config)
        ? PROFILE_SECONDARY : PROFILE_MAIN;
    stream_profile_alias(ctx->config.name, role, recording_source_name, sizeof(recording_source_name));

    // Try to get the go2rtc RTSP URL for this stream
    ctx->mp4_writer->shared_input = !ctx->explicit_url && mp4_uses_shared_input(&ctx->config);
    if (ctx->mp4_writer->shared_input) {
        // No URL lookup or direct open for a managed camera, even during outages.
        actual_url[0] = 0;
        log_info("Recording %s via shared profile %d", stream_name, role);
    } else if (go2rtc_integration_is_using_go2rtc_for_recording(stream_name)) {
        // Retry a few times to get the go2rtc RTSP URL
        int retries = 5;
        bool success = false;

        while (retries > 0 && !success) {
            if (go2rtc_stream_get_rtsp_url(recording_source_name, actual_url, sizeof(actual_url))) {
                log_info("Using go2rtc RTSP URL for MP4 recording on stream %s from source %s",
                         stream_name, recording_source_name);
                using_go2rtc = true;
                success = true;
            } else {
                log_warn("Failed to get go2rtc RTSP URL for stream %s source %s, retrying in 2 seconds (%d retries left)",
                        stream_name, recording_source_name, retries);
                sleep(2);
                retries--;
            }
        }

        if (!success) {
            log_error("Failed to get go2rtc RTSP URL for stream %s source %s after multiple retries, falling back to direct camera URL",
                     stream_name, recording_source_name);
            get_recording_input_url(&ctx->config, actual_url, sizeof(actual_url));
        }

        // Keep go2rtc URLs clean (without query selectors). This avoids 404s from
        // some go2rtc versions that do not accept ?video on RTSP paths.
        if (success && (!ctx->config.record_audio || g_config.audio_disabled)) {
            char *query = strchr(actual_url, '?');
            if (query) {
                *query = '\0';
                log_info("Stripped query selector from go2rtc RTSP URL for %s: %s",
                         stream_name, actual_url);
            }
        }
    } else {
        char recording_input_url[MAX_URL_LENGTH];
        get_recording_input_url(&ctx->config, recording_input_url, sizeof(recording_input_url));

        // Use the configured recording URL, injecting ONVIF credentials if available
        if (url_apply_credentials(recording_input_url,
                                  ctx->config.onvif_username[0] ? ctx->config.onvif_username : NULL,
                                  ctx->config.onvif_password[0] ? ctx->config.onvif_password : NULL,
                                  actual_url, sizeof(actual_url)) != 0) {
            log_warn("Failed to inject credentials into recording URL for stream %s, using raw URL",
                     stream_name);
            safe_strcpy(actual_url, recording_input_url, sizeof(actual_url), 0);
        }
    }

    // Start the self-managing RTSP recording thread in the MP4 writer
    int ret = mp4_writer_start_recording_thread(ctx->mp4_writer, actual_url);
    if (ret < 0) {
        log_error("Failed to start RTSP recording thread for %s", stream_name);
        // Unregister before closing so nobody can borrow a closing writer.
        unregister_mp4_writer_for_stream(stream_name);
        mp4_writer_close(set_context_writer(ctx, NULL));
        ctx->running = 0;
        return NULL;
    }

    if (using_go2rtc) {
        log_info("Started MP4 recording for stream %s using go2rtc's RTSP output", stream_name);
    }

    log_info("Started self-managing RTSP recording thread for %s", stream_name);

    // Keep a copy of the recording URL for self-healing restarts
    char restart_url[MAX_PATH_LENGTH];
    safe_strcpy(restart_url, actual_url, sizeof(restart_url), 0);

    // Dead-detection state for the inner RTSP writer thread
    int dead_check_seconds  = 0;   // consecutive seconds mp4_writer_is_recording() == 0
    int self_restart_count  = 0;   // how many self-heals we've attempted
    int healthy_seconds     = 0;   // consecutive healthy seconds (used to reset self_restart_count)
    const int DEAD_RESTART_THRESHOLD_SECS = 5;
    const int MAX_SELF_RESTARTS           = 5;
    // After MAX_SELF_RESTARTS consecutive failures the outer thread enters a
    // cooldown instead of permanently giving up.  This prevents a single bad
    // stream (404, flaky HEVC, etc.) from leaving recording dead forever and
    // avoids triggering a container restart via an external health-check.
    const int COOLDOWN_SECS               = 300; // 5-minute cooldown before retry

    // Main loop to monitor the recording thread
    while (ctx->running && !shutdown_in_progress) {
        // Check if shutdown has been initiated
        if (is_shutdown_initiated()) {
            log_info("MP4 recording thread for %s stopping due to system shutdown", stream_name);
            ctx->running = 0;
            break;
        }

        sleep(1);

        // Self-healing: detect and restart a dead inner RTSP writer thread
        if (ctx->mp4_writer) {
            if (!mp4_writer_is_recording(ctx->mp4_writer)) {
                dead_check_seconds++;
                if (dead_check_seconds >= DEAD_RESTART_THRESHOLD_SECS) {
                    if (self_restart_count >= MAX_SELF_RESTARTS) {
                        // Instead of giving up permanently, enter a cooldown and
                        // try again.  This keeps the outer thread alive so that a
                        // transient camera/restreamer problem (404, flaky HEVC,
                        // network blip) doesn't permanently stop recording and
                        // doesn't force a container restart.
                        log_warn("Stream %s: inner RTSP thread failed %d times in a row. "
                                 "Entering %d-second cooldown before next attempt.",
                                 stream_name, self_restart_count, COOLDOWN_SECS);

                        // Stop the stalled inner thread cleanly before sleeping.
                        mp4_writer_stop_recording_thread(ctx->mp4_writer);

                        // Sleep through the cooldown, waking every second to
                        // check for shutdown so we don't block a clean exit.
                        for (int cd = 0; cd < COOLDOWN_SECS; cd++) {
                            if (!ctx->running || shutdown_in_progress ||
                                is_shutdown_initiated()) {
                                ctx->running = 0;
                                break;
                            }
                            sleep(1);
                        }

                        if (!ctx->running || shutdown_in_progress) {
                            break;
                        }

                        // Reset counters and refresh the URL before retrying.
                        self_restart_count = 0;
                        dead_check_seconds = 0;
                        healthy_seconds    = 0;

                        if (using_go2rtc) {
                            char fresh_url[MAX_PATH_LENGTH];
                            if (go2rtc_stream_get_rtsp_url(recording_source_name, fresh_url, sizeof(fresh_url))) {
                                safe_strcpy(restart_url, fresh_url, sizeof(restart_url), 0);
                                log_info("Refreshed go2rtc URL for stream %s source %s after cooldown",
                                         stream_name, recording_source_name);
                            }
                        }

                        int cooldown_ret = mp4_writer_start_recording_thread(
                                ctx->mp4_writer, restart_url);
                        if (cooldown_ret < 0) {
                            log_error("Failed to restart inner RTSP thread for "
                                      "stream %s after cooldown — giving up",
                                      stream_name);
                            ctx->running = 0;
                            break;
                        }

                        log_info("Stream %s: inner RTSP thread restarted after cooldown",
                                 stream_name);
                        continue;
                    }

                    log_warn("Inner RTSP thread for stream %s dead for %d+ s, restarting (attempt %d/%d)",
                             stream_name, dead_check_seconds,
                             self_restart_count + 1, MAX_SELF_RESTARTS);

                    // Try to get a fresh go2rtc URL — go2rtc may have restarted
                    if (using_go2rtc) {
                        char fresh_url[MAX_PATH_LENGTH];
                        if (go2rtc_stream_get_rtsp_url(recording_source_name, fresh_url, sizeof(fresh_url))) {
                            safe_strcpy(restart_url, fresh_url, sizeof(restart_url), 0);
                            log_info("Refreshed go2rtc URL for stream %s source %s",
                                     stream_name, recording_source_name);
                        }
                    }

                    // Stop the stalled inner thread (join with up-to-10 s timeout)
                    mp4_writer_stop_recording_thread(ctx->mp4_writer);

                    // Restart it
                    int restart_ret = mp4_writer_start_recording_thread(ctx->mp4_writer, restart_url);
                    if (restart_ret < 0) {
                        log_error("Failed to restart inner RTSP thread for stream %s, exiting outer thread",
                                  stream_name);
                        ctx->running = 0;
                        break;
                    }

                    log_info("Inner RTSP thread for stream %s restarted successfully", stream_name);
                    self_restart_count++;
                    dead_check_seconds = 0;
                    healthy_seconds    = 0;
                }
            } else {
                // Thread is healthy — clear the stale-detection counters.
                if (dead_check_seconds > 0) {
                    log_info("Stream %s: recording thread responsive after %d dead seconds "
                             "(packet or retry activity; not confirmation of a completed segment)",
                             stream_name, dead_check_seconds);
                }
                dead_check_seconds = 0;
                healthy_seconds++;

                // After 2 minutes of sustained healthy recording, reset the
                // restart counter so a stream that had a brief outage doesn't
                // accumulate toward the cooldown limit indefinitely.
                if (healthy_seconds >= 120 && self_restart_count > 0) {
                    log_info("Stream %s: stable for %d s, resetting restart counter (was %d)",
                             stream_name, healthy_seconds, self_restart_count);
                    self_restart_count = 0;
                }
            }
        }
    }

    // When done, stop the RTSP recording thread and close the writer
    writer = set_context_writer(ctx, NULL);
    if (writer) {
        log_info("Stopping RTSP recording thread for stream %s", stream_name);
        mp4_writer_stop_recording_thread(writer);

        // Unregister before closing so nobody can borrow a closing writer.
        unregister_mp4_writer_for_stream(stream_name);

        log_info("Closing MP4 writer for stream %s during thread exit", stream_name);
        mp4_writer_close(writer);
    }

    ctx->running = 0;
    log_info("MP4 recording thread for stream %s exited", stream_name);
    return NULL;
}

/**
 * Initialize MP4 recording backend
 *
 * This function initializes the recording contexts array and resets the shutdown flag.
 */
void init_mp4_recording_backend(void) {
    // Initialize contexts array
    memset((void *)recording_contexts, 0, sizeof(recording_contexts));

    // Reset shutdown flag
    shutdown_in_progress = 0;

    // Initialize the MP4 segment recorder
    mp4_segment_recorder_init();

    log_info("MP4 recording backend initialized");
}

/**
 * Cleanup MP4 recording backend
 *
 * This function stops all recording threads and frees all recording contexts.
 */
void cleanup_mp4_recording_backend(void) {
    log_info("Starting MP4 recording backend cleanup");

    // Set shutdown flag to signal all threads to exit
    shutdown_in_progress = 1;

    int capacity = g_config.max_streams;
    if (capacity < 1 || capacity > MAX_STREAMS) {
        capacity = MAX_STREAMS;
    }

    // Signal every context first so their threads can wind down in parallel.
    // Extract each context separately below, keeping the MAX_STREAMS-sized
    // cleanup worklist off the stack while still joining outside the mutex.
    pthread_mutex_lock(&recording_contexts_mutex);
    for (int i = 0; i < capacity; i++) {
        if (recording_contexts[i]) {
            recording_contexts[i]->running = 0;
        }
    }
    pthread_mutex_unlock(&recording_contexts_mutex);

    for (int i = 0; i < capacity; i++) {
        mp4_recording_ctx_t *ctx = NULL;
        pthread_t thread;
        char stream_name[MAX_STREAM_NAME];

        pthread_mutex_lock(&recording_contexts_mutex);
        // Another thread may be joining this one. It frees the slot, or hands
        // it back, within its own 15 s limit.
        while (recording_contexts[i] && recording_contexts[i]->reaping) {
            pthread_mutex_unlock(&recording_contexts_mutex);
            usleep(20000);
            pthread_mutex_lock(&recording_contexts_mutex);
        }
        if (recording_contexts[i]) {
            ctx = recording_contexts[i];
            thread = ctx->thread;
            safe_strcpy(stream_name, ctx->config.name, sizeof(stream_name), 0);
            recording_contexts[i] = NULL;
        }
        pthread_mutex_unlock(&recording_contexts_mutex);

        if (!ctx) {
            continue;
        }

        // Join outside the mutex — each can block up to 15 s (outer thread
        // needs 10 s for the inner RTSP thread plus margin).
        log_info("Waiting for MP4 recording thread for %s to exit",
                stream_name);

        int join_result = pthread_join_with_timeout(thread, NULL, 15);
        if (join_result != 0) {
            log_warn("Could not join MP4 recording thread for %s within timeout: %s",
                    stream_name, strerror(join_result));

            // Do NOT free the context — the detached thread still references it.
            // Accept the small memory leak; the OS reclaims on process exit.
            pthread_detach(thread);
            log_warn("Detached MP4 recording thread for %s, skipping context free to avoid use-after-free",
                    stream_name);
        } else {
            log_info("Successfully joined MP4 recording thread for %s",
                    stream_name);
            // Thread has exited — safe to free the context.
            // The slot was already nulled above under the lock.
            free(ctx);
            log_info("Freed MP4 recording context for %s", stream_name);
        }
    }

    // Clean up static resources in the MP4 segment recorder
    log_info("Cleaning up MP4 segment recorder resources");
    mp4_segment_recorder_cleanup();

    log_info("MP4 recording backend cleanup complete");
}

/**
 * Start MP4 recording for a stream
 */
int start_mp4_recording(const char *stream_name) {
    // Check if shutdown is in progress
    if (shutdown_in_progress) {
        log_warn("Cannot start MP4 recording for %s during shutdown", stream_name);
        return -1;
    }

    stream_handle_t stream = get_stream_by_name(stream_name);
    if (!stream) {
        log_error("Stream %s not found for MP4 recording", stream_name);
        return -1;
    }

    stream_config_t config;
    if (get_stream_config(stream, &config) != 0) {
        log_error("Failed to get config for stream %s for MP4 recording", stream_name);
        return -1;
    }

    int claim = claim_start_for_stream(stream_name);
    if (claim != 0) {
        return claim > 0 ? 0 : -1;
    }

    // MAJOR ARCHITECTURAL CHANGE: We no longer need to start the HLS streaming thread
    // since we're using a standalone recording thread that directly reads from the RTSP stream
    log_info("Using standalone recording thread for stream %s", stream_name);

    // Find empty slot (under lock)
    pthread_mutex_lock(&recording_contexts_mutex);
    int slot = reserve_recording_slot_locked();

    if (slot == -1) {
        pthread_mutex_unlock(&recording_contexts_mutex);
        log_error("No slot available for new MP4 recording");
        return -1;
    }
    // Slot reserved — release the mutex before file I/O and context setup.
    // The reservation keeps a concurrent starter from claiming the same slot
    // while it is still NULL in recording_contexts[].
    pthread_mutex_unlock(&recording_contexts_mutex);

    // Create context
    mp4_recording_ctx_t *ctx = malloc(sizeof(mp4_recording_ctx_t));
    if (!ctx) {
        // Hand the reservation back: leaking it would retire the slot for the
        // life of the process, so repeated allocation failures would leave the
        // NVR unable to record even after memory recovers.
        publish_recording_slot(slot, NULL);
        log_error("Memory allocation failed for MP4 recording context");
        return -1;
    }

    memset(ctx, 0, sizeof(mp4_recording_ctx_t));
    memcpy(&ctx->config, &config, sizeof(stream_config_t));
    ctx->running = 1;
    safe_strcpy(ctx->trigger_type,
                config.record_on_schedule ? "scheduled" : "continuous",
                sizeof(ctx->trigger_type), 0);

    // Create output paths
    const config_t *global_config = get_streaming_config();

    // Recording start time; prepare_mp4_recording_path() derives the filename
    // and any month/day directories from it.
    time_t now = time(NULL);

    if (prepare_placed_mp4_recording_path(
            global_config, stream_name, now, ctx->output_path,
            sizeof(ctx->output_path), &ctx->placement) != 0) {
        log_error("Storage placement blocked MP4 output for %s (reason: %s)",
                  stream_name, ctx->placement.reason);
        publish_recording_slot(slot, NULL);
        free(ctx);
        return -1;
    }

    // Start recording thread and store context under the mutex
    pthread_mutex_lock(&recording_contexts_mutex);
    if (pthread_create(&ctx->thread, NULL, mp4_recording_thread, ctx) != 0) {
        recording_slot_reserved[slot] = false;
        pthread_mutex_unlock(&recording_contexts_mutex);
        free(ctx);
        log_error("Failed to create MP4 recording thread for %s", stream_name);
        return -1;
    }
    recording_contexts[slot] = ctx;
    recording_slot_reserved[slot] = false;
    pthread_mutex_unlock(&recording_contexts_mutex);

    log_info("Started MP4 recording for %s in slot %d", stream_name, slot);

    return 0;
}

/**
 * Start MP4 recording for a stream with a specific URL
 */
int start_mp4_recording_with_url(const char *stream_name, const char *url) {
    // Check if shutdown is in progress
    if (shutdown_in_progress) {
        log_warn("Cannot start MP4 recording for %s during shutdown", stream_name);
        return -1;
    }

    stream_handle_t stream = get_stream_by_name(stream_name);
    if (!stream) {
        log_error("Stream %s not found for MP4 recording", stream_name);
        return -1;
    }

    stream_config_t config;
    if (get_stream_config(stream, &config) != 0) {
        log_error("Failed to get config for stream %s for MP4 recording", stream_name);
        return -1;
    }

    int claim = claim_start_for_stream(stream_name);
    if (claim != 0) {
        return claim > 0 ? 0 : -1;
    }

    log_info("Using standalone recording thread for stream %s with custom URL", stream_name);

    // Find empty slot (under lock)
    pthread_mutex_lock(&recording_contexts_mutex);
    int slot = reserve_recording_slot_locked();

    if (slot == -1) {
        pthread_mutex_unlock(&recording_contexts_mutex);
        log_error("No slot available for new MP4 recording");
        return -1;
    }
    // Slot reserved — release the mutex before file I/O and context setup.
    // The reservation keeps a concurrent starter from claiming the same slot
    // while it is still NULL in recording_contexts[].
    pthread_mutex_unlock(&recording_contexts_mutex);

    // Create context
    mp4_recording_ctx_t *ctx = malloc(sizeof(mp4_recording_ctx_t));
    if (!ctx) {
        // Hand the reservation back: leaking it would retire the slot for the
        // life of the process, so repeated allocation failures would leave the
        // NVR unable to record even after memory recovers.
        publish_recording_slot(slot, NULL);
        log_error("Memory allocation failed for MP4 recording context");
        return -1;
    }

    memset(ctx, 0, sizeof(mp4_recording_ctx_t));
    memcpy(&ctx->config, &config, sizeof(stream_config_t));

    // Override the URL in the config with the provided URL
    ctx->explicit_url = true;
    safe_strcpy(ctx->config.url, url, sizeof(ctx->config.url), 0);

    ctx->running = 1;
    safe_strcpy(ctx->trigger_type,
                config.record_on_schedule ? "scheduled" : "continuous",
                sizeof(ctx->trigger_type), 0);

    // Create output paths
    const config_t *global_config = get_streaming_config();

    // Recording start time; prepare_mp4_recording_path() derives the filename
    // and any month/day directories from it.
    time_t now = time(NULL);

    if (prepare_placed_mp4_recording_path(
            global_config, stream_name, now, ctx->output_path,
            sizeof(ctx->output_path), &ctx->placement) != 0) {
        log_error("Storage placement blocked MP4 output for %s (reason: %s)",
                  stream_name, ctx->placement.reason);
        publish_recording_slot(slot, NULL);
        free(ctx);
        return -1;
    }

    // Start recording thread and store context under the mutex
    pthread_mutex_lock(&recording_contexts_mutex);
    if (pthread_create(&ctx->thread, NULL, mp4_recording_thread, ctx) != 0) {
        recording_slot_reserved[slot] = false;
        pthread_mutex_unlock(&recording_contexts_mutex);
        free(ctx);
        log_error("Failed to create MP4 recording thread for %s", stream_name);
        return -1;
    }
    recording_contexts[slot] = ctx;
    recording_slot_reserved[slot] = false;
    pthread_mutex_unlock(&recording_contexts_mutex);

    log_info("Started MP4 recording for %s in slot %d", stream_name, slot);

    return 0;
}

/**
 * Stop MP4 recording for a stream
 */
int stop_mp4_recording(const char *stream_name) {
    log_info("Attempting to stop MP4 recording: %s", stream_name);

    // Signal stop under the mutex, then join without it so other threads are not
    // blocked for 15 s. The slot stays taken until the thread has gone, so a
    // second recorder cannot start beside a slow one.
    mp4_recording_ctx_t *ctx = NULL;
    int index = -1;

    pthread_mutex_lock(&recording_contexts_mutex);
    for (int i = 0; i < g_config.max_streams; i++) {
        if (recording_contexts[i] && strcmp(recording_contexts[i]->config.name, stream_name) == 0) {
            ctx = recording_contexts[i];
            index = i;
            break;
        }
    }

    if (!ctx || ctx->reaping) {
        pthread_mutex_unlock(&recording_contexts_mutex);
        log_warn("MP4 recording for stream %s %s", stream_name,
                 ctx ? "is already stopping" : "not found for stopping");
        return -1;
    }

    ctx->running = 0;
    ctx->reaping = 1;
    log_info("Marked MP4 recording for stream %s as stopping (index: %d)", stream_name, index);
    pthread_mutex_unlock(&recording_contexts_mutex);

    // Join the thread OUTSIDE the mutex — can block up to 15 s
    int join_result = pthread_join_with_timeout(ctx->thread, NULL, 15);
    if (join_result != 0) {
        // Outer thread is still running — do NOT close the writer or call
        // unregister_mp4_writer_for_stream(); the thread will do both.
        // The next start, or shutdown, joins it.
        pthread_mutex_lock(&recording_contexts_mutex);
        ctx->reaping = 0;
        pthread_mutex_unlock(&recording_contexts_mutex);
        log_warn("Recording thread for stream %s has not exited yet (error: %d); "
                 "it will be reaped later", stream_name, join_result);
        return 0;
    }
    pthread_mutex_lock(&recording_contexts_mutex);
    recording_contexts[index] = NULL;
    pthread_mutex_unlock(&recording_contexts_mutex);

    log_info("Successfully joined thread for stream %s", stream_name);

    // Thread has exited — it already stopped the inner RTSP thread, unregistered
    // the writer, and closed it (see mp4_recording_thread cleanup at exit).
    // The outer thread NULLs ctx->mp4_writer after closing it.
    // If it's still set, the thread exited via an error path before reaching
    // cleanup — safe to close since the thread is no longer running.
    if (ctx->mp4_writer) {
        mp4_writer_t *writer = ctx->mp4_writer;
        ctx->mp4_writer = NULL;
        unregister_mp4_writer_for_stream(stream_name);
        log_info("Closing MP4 writer for stream %s (thread exited early)", stream_name);
        mp4_writer_close(writer);
    }

    free(ctx);
    log_info("Stopped MP4 recording for stream %s", stream_name);
    return 0;
}

/**
 * Stop every recorder and finalize its file during shutdown.
 *
 * Each writer is closed by the recorder thread that owns it. Closing one from
 * here could free it while that thread was still using or closing it.
 */
void close_all_mp4_writers(void) {
    log_info("Finalizing all MP4 recordings...");

    // Signal all of them first so they wind down in parallel.
    pthread_mutex_lock(&recording_contexts_mutex);
    for (int i = 0; i < g_config.max_streams; i++) {
        if (recording_contexts[i]) recording_contexts[i]->running = 0;
    }
    pthread_mutex_unlock(&recording_contexts_mutex);

    int stopped = 0;
    for (int i = 0; i < g_config.max_streams; i++) {
        char stream_name[MAX_STREAM_NAME] = "";
        mp4_writer_t *writer = NULL;
        pthread_mutex_lock(&recording_contexts_mutex);
        if (recording_contexts[i]) {
            safe_strcpy(stream_name, recording_contexts[i]->config.name, sizeof(stream_name), 0);
            writer = mp4_writer_borrow(recording_contexts[i]->mp4_writer);
        }
        pthread_mutex_unlock(&recording_contexts_mutex);

        if (stream_name[0] && stop_mp4_recording(stream_name) == 0) {
            stopped++;
            if (writer && writer->output_path[0]) {
                add_event(EVENT_RECORDING_STOP, stream_name,
                          "Recording stopped during shutdown", writer->output_path);
            }
        }
        mp4_writer_release(writer);
    }
    log_info("All MP4 recordings finalized (%d recorders stopped)", stopped);
}

/**
 * Start MP4 recording for a stream with a specific trigger type
 */
int start_mp4_recording_with_trigger(const char *stream_name, const char *trigger_type) {
    // Check if shutdown is in progress
    if (shutdown_in_progress) {
        log_warn("Cannot start MP4 recording for %s during shutdown", stream_name);
        return -1;
    }

    stream_handle_t stream = get_stream_by_name(stream_name);
    if (!stream) {
        log_error("Stream %s not found for MP4 recording", stream_name);
        return -1;
    }

    stream_config_t config;
    if (get_stream_config(stream, &config) != 0) {
        log_error("Failed to get config for stream %s for MP4 recording", stream_name);
        return -1;
    }

    int claim = claim_start_for_stream(stream_name);
    if (claim != 0) {
        return claim > 0 ? 0 : -1;
    }

    const char *effective_trigger_type =
        (trigger_type && trigger_type[0] != '\0')
            ? trigger_type
            : (config.record_on_schedule ? "scheduled" : "continuous");
    log_info("Using standalone recording thread for stream %s with trigger_type: %s",
             stream_name, effective_trigger_type);

    // Find empty slot (under lock)
    pthread_mutex_lock(&recording_contexts_mutex);
    int slot = reserve_recording_slot_locked();

    if (slot == -1) {
        pthread_mutex_unlock(&recording_contexts_mutex);
        log_error("No slot available for new MP4 recording");
        return -1;
    }
    // Slot reserved — release the mutex before file I/O and context setup.
    // The reservation keeps a concurrent starter from claiming the same slot
    // while it is still NULL in recording_contexts[].
    pthread_mutex_unlock(&recording_contexts_mutex);

    // Create context
    mp4_recording_ctx_t *ctx = malloc(sizeof(mp4_recording_ctx_t));
    if (!ctx) {
        // Hand the reservation back: leaking it would retire the slot for the
        // life of the process, so repeated allocation failures would leave the
        // NVR unable to record even after memory recovers.
        publish_recording_slot(slot, NULL);
        log_error("Memory allocation failed for MP4 recording context");
        return -1;
    }

    memset(ctx, 0, sizeof(mp4_recording_ctx_t));
    memcpy(&ctx->config, &config, sizeof(stream_config_t));
    ctx->running = 1;

    // Set trigger type
    safe_strcpy(ctx->trigger_type, effective_trigger_type,
                sizeof(ctx->trigger_type), 0);

    // Create output paths
    const config_t *global_config = get_streaming_config();

    // Recording start time; prepare_mp4_recording_path() derives the filename
    // and any month/day directories from it.
    time_t now = time(NULL);

    if (prepare_placed_mp4_recording_path(
            global_config, stream_name, now, ctx->output_path,
            sizeof(ctx->output_path), &ctx->placement) != 0) {
        log_error("Storage placement blocked MP4 output for %s (reason: %s)",
                  stream_name, ctx->placement.reason);
        publish_recording_slot(slot, NULL);
        free(ctx);
        return -1;
    }

    // Start recording thread and store context under the mutex
    pthread_mutex_lock(&recording_contexts_mutex);
    if (pthread_create(&ctx->thread, NULL, mp4_recording_thread, ctx) != 0) {
        recording_slot_reserved[slot] = false;
        pthread_mutex_unlock(&recording_contexts_mutex);
        free(ctx);
        log_error("Failed to create MP4 recording thread for %s", stream_name);
        return -1;
    }
    recording_contexts[slot] = ctx;
    recording_slot_reserved[slot] = false;
    pthread_mutex_unlock(&recording_contexts_mutex);

    log_info("Started MP4 recording for %s in slot %d with trigger_type: %s",
             stream_name, slot, effective_trigger_type);

    return 0;
}

/**
 * Start MP4 recording for a stream with a specific URL and trigger type
 */
int start_mp4_recording_with_url_and_trigger(const char *stream_name, const char *url, const char *trigger_type) {
    // Check if shutdown is in progress
    if (shutdown_in_progress) {
        log_warn("Cannot start MP4 recording for %s during shutdown", stream_name);
        return -1;
    }

    stream_handle_t stream = get_stream_by_name(stream_name);
    if (!stream) {
        log_error("Stream %s not found for MP4 recording", stream_name);
        return -1;
    }

    stream_config_t config;
    if (get_stream_config(stream, &config) != 0) {
        log_error("Failed to get config for stream %s for MP4 recording", stream_name);
        return -1;
    }

    // Override the URL with the provided one
    safe_strcpy(config.url, url, sizeof(config.url), 0);

    int claim = claim_start_for_stream(stream_name);
    if (claim != 0) {
        return claim > 0 ? 0 : -1;
    }

    const char *effective_trigger_type =
        (trigger_type && trigger_type[0] != '\0')
            ? trigger_type
            : (config.record_on_schedule ? "scheduled" : "continuous");
    log_info("Using standalone recording thread for stream %s with trigger_type: %s",
             stream_name, effective_trigger_type);

    // Find empty slot (under lock)
    pthread_mutex_lock(&recording_contexts_mutex);
    int slot = reserve_recording_slot_locked();

    if (slot == -1) {
        pthread_mutex_unlock(&recording_contexts_mutex);
        log_error("No slot available for new MP4 recording");
        return -1;
    }
    // Slot reserved — release the mutex before file I/O and context setup.
    // The reservation keeps a concurrent starter from claiming the same slot
    // while it is still NULL in recording_contexts[].
    pthread_mutex_unlock(&recording_contexts_mutex);

    // Create context
    mp4_recording_ctx_t *ctx = malloc(sizeof(mp4_recording_ctx_t));
    if (!ctx) {
        // Hand the reservation back: leaking it would retire the slot for the
        // life of the process, so repeated allocation failures would leave the
        // NVR unable to record even after memory recovers.
        publish_recording_slot(slot, NULL);
        log_error("Memory allocation failed for MP4 recording context");
        return -1;
    }

    memset(ctx, 0, sizeof(mp4_recording_ctx_t));
    memcpy(&ctx->config, &config, sizeof(stream_config_t));
    ctx->explicit_url = true;
    ctx->running = 1;

    // Set trigger type
    safe_strcpy(ctx->trigger_type, effective_trigger_type,
                sizeof(ctx->trigger_type), 0);

    // Create output paths
    const config_t *global_config = get_streaming_config();

    // Recording start time; prepare_mp4_recording_path() derives the filename
    // and any month/day directories from it.
    time_t now = time(NULL);

    if (prepare_placed_mp4_recording_path(
            global_config, stream_name, now, ctx->output_path,
            sizeof(ctx->output_path), &ctx->placement) != 0) {
        log_error("Storage placement blocked MP4 output for %s (reason: %s)",
                  stream_name, ctx->placement.reason);
        publish_recording_slot(slot, NULL);
        free(ctx);
        return -1;
    }

    // Start recording thread and store context under the mutex
    pthread_mutex_lock(&recording_contexts_mutex);
    if (pthread_create(&ctx->thread, NULL, mp4_recording_thread, ctx) != 0) {
        recording_slot_reserved[slot] = false;
        pthread_mutex_unlock(&recording_contexts_mutex);
        free(ctx);
        log_error("Failed to create MP4 recording thread for %s", stream_name);
        return -1;
    }
    recording_contexts[slot] = ctx;
    recording_slot_reserved[slot] = false;
    pthread_mutex_unlock(&recording_contexts_mutex);

    log_info("Started MP4 recording for %s in slot %d with trigger_type: %s",
             stream_name, slot, effective_trigger_type);

    return 0;
}

/**
 * Signal all active MP4 recording threads to force reconnection
 *
 * This is useful when the upstream source (e.g., go2rtc) has restarted
 * and all current RTSP connections are stale.
 */
void signal_all_mp4_recordings_reconnect(void) {
    log_info("Signaling all active MP4 recordings to reconnect");

    int signaled_count = 0;

    for (int i = 0; i < g_config.max_streams; i++) {
        pthread_mutex_lock(&recording_contexts_mutex);
        mp4_recording_ctx_t *ctx = recording_contexts[i];
        mp4_writer_t *writer = ctx && ctx->running ? mp4_writer_borrow(ctx->mp4_writer) : NULL;
        pthread_mutex_unlock(&recording_contexts_mutex);
        if (writer) {
            log_info("Signaling reconnect for recording: %s", writer->stream_name);
            mp4_writer_signal_reconnect(writer);
            mp4_writer_release(writer);
            signaled_count++;
        }
    }

    log_info("Signaled %d active MP4 recordings to reconnect", signaled_count);
}

/**
 * Signal the MP4 recording thread for a specific stream to force reconnection
 *
 * Used after a single stream's go2rtc registration is reloaded so that only
 * that stream's inner RTSP thread reconnects cleanly instead of discovering
 * the stale connection through av_read_frame errors.
 */
void signal_mp4_recording_reconnect(const char *stream_name) {
    if (!stream_name || stream_name[0] == '\0') {
        return;
    }

    log_info("Signaling reconnect for MP4 recording of stream: %s", stream_name);

    mp4_writer_t *writer = NULL;
    pthread_mutex_lock(&recording_contexts_mutex);
    for (int i = 0; i < g_config.max_streams; i++) {
        if (recording_contexts[i] && recording_contexts[i]->running &&
            strcmp(recording_contexts[i]->config.name, stream_name) == 0) {
            writer = mp4_writer_borrow(recording_contexts[i]->mp4_writer);
            break;
        }
    }
    pthread_mutex_unlock(&recording_contexts_mutex);
    if (writer) {
        mp4_writer_signal_reconnect(writer);
        mp4_writer_release(writer);
        log_info("Signaled reconnect for recording: %s", stream_name);
    }
}
