/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2025-2026 OpenSensor Engineering and LightNVR contributors
 *
 * This file is part of LightNVR <https://github.com/opensensor/lightNVR>.
 */

/**
 * MP4 Recording Writer Module
 * 
 * This module is responsible for managing MP4 writers.
 * It provides functions to register, unregister, and get MP4 writers for streams.
 */

#define _POSIX_C_SOURCE 200809L
#define _XOPEN_SOURCE 700
#define _GNU_SOURCE

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdbool.h>
#include <unistd.h>
#include <pthread.h>
#include <sys/stat.h>
#include <time.h>
#include <errno.h>

#include "core/logger.h"
#include "utils/strings.h"
#include "video/mp4_recording.h"
#include "video/mp4_recording_internal.h"
#include "video/mp4_writer.h"
#include "video/stream_manager.h"
#include "video/streams.h"
#include "database/database_manager.h"
#include "database/db_events.h"

// Global array to store MP4 writers
static mp4_writer_t *mp4_writers[MAX_STREAMS] = {0};
static char mp4_writer_stream_names[MAX_STREAMS][64] = {{0}};

// Guards both arrays above. Recording threads register and unregister writers
// concurrently, so an unsynchronized scan can observe a slot mid-update and
// hand back a writer that another thread is closing. Owners unregister before
// closing, so a writer found here can be borrowed safely. Never held across
// mp4_writer_close(), which does blocking file I/O.
static pthread_mutex_t mp4_writers_mutex = PTHREAD_MUTEX_INITIALIZER;

/**
 * Register an MP4 writer for a stream
 * 
 * This function registers an MP4 writer for a stream, replacing any existing writer.
 * 
 * @param stream_name Name of the stream
 * @param writer MP4 writer instance
 * @return 0 on success, non-zero on failure
 */
int register_mp4_writer_for_stream(const char *stream_name, mp4_writer_t *writer) {
    // Validate parameters
    if (!stream_name || !writer) {
        log_error("Invalid parameters for register_mp4_writer_for_stream");
        return -1;
    }
    
    // Make a local copy of the stream name for thread safety
    char local_stream_name[MAX_STREAM_NAME];
    safe_strcpy(local_stream_name, stream_name, MAX_STREAM_NAME, 0);

    // Scan for this stream's existing entry before looking at free slots. A
    // single pass that breaks on the first free slot would miss an entry sitting
    // above it and register the stream twice, after which lookups and
    // unregistration would only ever see the first copy and the second would
    // hold its writer open forever.
    mp4_writer_t *old_writer = NULL;
    int slot = -1;
    int existing = -1;
    pthread_mutex_lock(&mp4_writers_mutex);
    for (int i = 0; i < g_config.max_streams; i++) {
        if (!mp4_writers[i]) {
            if (slot == -1) slot = i;
        } else if (mp4_writer_stream_names[i][0] != '\0' &&
                  strcmp(mp4_writer_stream_names[i], local_stream_name) == 0) {
            existing = i;
            break;
        }
    }

    if (existing >= 0) {
        old_writer = mp4_writers[existing];
        pthread_mutex_unlock(&mp4_writers_mutex);
        if (old_writer == writer) {
            return 0;
        }
        // A registered writer belongs to a recording thread that is still
        // alive (threads unregister before they close and exit). Replacing
        // and closing it from another thread frees memory that thread is
        // using; refuse and let the caller retry after it has gone.
        log_error("Refusing to register a second MP4 writer for stream %s: "
                  "the previous recording thread still owns one",
                  local_stream_name);
        return -1;
    }

    if (slot == -1) {
        pthread_mutex_unlock(&mp4_writers_mutex);
        log_error("No available slots for MP4 writer registration");
        return -1;
    }

    // Register the new writer
    mp4_writers[slot] = writer;
    safe_strcpy(mp4_writer_stream_names[slot], local_stream_name, sizeof(mp4_writer_stream_names[0]), 0);
    pthread_mutex_unlock(&mp4_writers_mutex);

    log_info("Registered MP4 writer for stream %s in slot %d", local_stream_name, slot);

    return 0;
}

// Caller must hold mp4_writers_mutex.
static mp4_writer_t *find_writer_locked(const char *stream_name) {
    for (int i = 0; i < g_config.max_streams; i++) {
        if (mp4_writers[i] && strcmp(mp4_writer_stream_names[i], stream_name) == 0) {
            return mp4_writers[i];
        }
    }
    return NULL;
}

mp4_writer_t *borrow_mp4_writer_for_stream(const char *stream_name) {
    if (!stream_name || stream_name[0] == '\0') {
        return NULL;
    }
    pthread_mutex_lock(&mp4_writers_mutex);
    mp4_writer_t *writer = mp4_writer_borrow(find_writer_locked(stream_name));
    pthread_mutex_unlock(&mp4_writers_mutex);
    return writer;
}

/**
 * Get the current recording ID for a stream's continuous recording
 *
 * This function is used in annotation mode to link detections to the
 * ongoing continuous recording for the stream.
 *
 * @param stream_name Name of the stream
 * @return Recording ID (>0) if a continuous recording is active, 0 if not recording
 */
uint64_t get_current_recording_id_for_stream(const char *stream_name) {
    mp4_writer_t *writer = borrow_mp4_writer_for_stream(stream_name);
    uint64_t recording_id = writer ? writer->current_recording_id : 0;
    mp4_writer_release(writer);
    return recording_id;
}

/**
 * Check whether a continuous recording writer is registered for a stream
 *
 * The writer is registered once when the continuous recording thread starts
 * and unregistered when it stops, so this stays true across segment rotations
 * and RTSP reconnects — unlike current_recording_id, which drops to 0 during
 * both. See stream_has_continuous_writer() in mp4_recording.h.
 *
 * @param stream_name Name of the stream
 * @return true if a continuous MP4 writer is registered for the stream
 */
bool stream_has_continuous_writer(const char *stream_name) {
    mp4_writer_t *writer = borrow_mp4_writer_for_stream(stream_name);
    mp4_writer_release(writer);
    return writer != NULL;
}

/**
 * Unregister an MP4 writer for a stream
 *
 * This function unregisters an MP4 writer for a stream.
 * The caller is responsible for closing the writer if needed.
 *
 * @param stream_name Name of the stream
 */
void unregister_mp4_writer_for_stream(const char *stream_name) {
    // Validate parameters
    if (!stream_name || stream_name[0] == '\0') {
        log_warn("Invalid stream name passed to unregister_mp4_writer_for_stream");
        return;
    }
    
    // Make a local copy of the stream name for thread safety
    char local_stream_name[MAX_STREAM_NAME];
    safe_strcpy(local_stream_name, stream_name, MAX_STREAM_NAME, 0);
    
    log_info("Unregistering MP4 writer for stream %s", local_stream_name);

    // Find the writer for this stream
    int writer_idx = -1;
    pthread_mutex_lock(&mp4_writers_mutex);
    for (int i = 0; i < g_config.max_streams; i++) {
        if (mp4_writers[i] &&
            mp4_writer_stream_names[i][0] != '\0' &&
            strcmp(mp4_writer_stream_names[i], local_stream_name) == 0) {
            writer_idx = i;
            break;
        }
    }

    // If we found a writer, unregister it
    if (writer_idx >= 0) {
        // Don't close the writer here, just unregister it
        // The caller is responsible for closing the writer if needed
        mp4_writers[writer_idx] = NULL;
        mp4_writer_stream_names[writer_idx][0] = '\0';
        pthread_mutex_unlock(&mp4_writers_mutex);

        log_info("Unregistered MP4 writer for stream %s", local_stream_name);
    } else {
        pthread_mutex_unlock(&mp4_writers_mutex);
        log_warn("No MP4 writer found for stream %s", local_stream_name);
    }
}
