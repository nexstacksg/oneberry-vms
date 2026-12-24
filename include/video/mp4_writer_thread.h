/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2025-2026 OpenSensor Engineering and LightNVR contributors
 *
 * This file is part of LightNVR <https://github.com/opensensor/lightNVR>.
 */

/**
 * MP4 Writer Thread Header
 * 
 * This module handles the thread-related functionality for MP4 recording.
 * It's responsible for:
 * - Managing RTSP recording threads
 * - Handling thread lifecycle (start, stop, etc.)
 * - Managing thread resources
 */

#ifndef MP4_WRITER_THREAD_H
#define MP4_WRITER_THREAD_H

#include <pthread.h>
#include <signal.h>
#include <stdbool.h>
#include <stdatomic.h>
#include "video/fmp4_index.h"
#include "core/config.h"
#include "video/stream_frame_rate.h"
#include "video/recording_input.h"

// Forward declaration
typedef struct mp4_writer mp4_writer_t;

// Forward declaration for AVFormatContext
struct AVFormatContext;

// Forward declaration for AVPacket (we only store pointers here; implementation includes FFmpeg headers)
struct AVPacket;
typedef struct AVPacket AVPacket;

/**
 * Structure to track segment information per stream
 */
typedef struct {
    recording_input_t source;
    int segment_index;
    bool has_audio;
    bool last_frame_was_key;  // Flag to indicate if the last frame of previous segment was a key frame

    // If set, the next segment should start by writing this packet first.
    // The boundary keyframe is carried forward instead of being duplicated.
    AVPacket *pending_video_keyframe;
    int64_t video_duration_us;  // Furthest successfully muxed presentation end
    time_t first_keyframe_wall_time;
    time_t last_keyframe_wall_time;
    int64_t first_keyframe_pts;
    int64_t last_keyframe_pts;

    // Sealed fragments of the current file, when recording is fragmented.
    fmp4_index_t index;

    // Video track of the current file, for its catalog row.
    int width, height, fps;
    char codec[16];

    // Stream name for telemetry instrumentation
    char stream_name[MAX_STREAM_NAME];
    stream_frame_rate_measurement_t fps_measurement;
} segment_info_t;

/**
 * Thread-related fields for the MP4 writer
 */
typedef struct {
    pthread_t thread;         // Recording thread
    atomic_int running;       // Flag indicating if the thread is running
    char rtsp_url[MAX_PATH_LENGTH]; // URL of the RTSP stream to record
    atomic_int shutdown_requested;  // Flag indicating if shutdown was requested
    mp4_writer_t *writer;     // MP4 writer instance
    int segment_duration;     // Duration of each segment in seconds
    time_t last_segment_time; // Time when the last segment was created
    time_t pending_segment_start_time; // Planned start time for the next normal rotation
    time_t recorded_start_time;       // Start of the current or last recording in the catalog
    time_t pending_segment_boundary_time; // Matching end time of the previous rotated segment
    time_t scheduled_segment_start_time; // Wall-clock aligned start of the current recording slot
    time_t scheduled_segment_end_time;   // Wall-clock aligned end of the current recording slot
    time_t last_integrity_check_time;    // Last expected boundary audited for missing slots

    // Self-management fields
    int retry_count;          // Number of consecutive failures
    time_t last_retry_time;   // Time of the last retry attempt
    bool auto_restart;        // Whether to automatically restart on failure
    atomic_int force_reconnect;  // Flag to signal forced reconnection (e.g., after go2rtc restart)

    // Per-stream FFmpeg context and segment info (BUGFIX: moved from global static variables)
    struct AVFormatContext *input_ctx;  // Input context for this stream (reused between segments)
    segment_info_t segment_info;        // Segment information for this stream
    pthread_mutex_t context_mutex;      // Mutex to protect input_ctx and segment_info

    // Auto-detection flag: set after video params (width, height, fps, codec) are persisted
    bool video_params_detected;

    // Per-segment retry and segment-count tracking (moved from static locals to avoid
    // cross-stream races when multiple writer threads run concurrently)
    int segment_retry_count;
    time_t last_segment_retry_time;
    int segment_count;
} mp4_writer_thread_t;

// Function declarations
int mp4_writer_start_recording_thread(mp4_writer_t *writer, const char *rtsp_url);
void mp4_writer_stop_recording_thread(mp4_writer_t *writer);
int mp4_writer_is_recording(mp4_writer_t *writer);

/**
 * Signal the recording thread to force a reconnection
 * This is useful when the upstream source (e.g., go2rtc) has restarted
 * and the current connection is stale
 *
 * @param writer The MP4 writer instance
 */
void mp4_writer_signal_reconnect(mp4_writer_t *writer);

#endif /* MP4_WRITER_THREAD_H */
