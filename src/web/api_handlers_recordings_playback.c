/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2025-2026 OpenSensor Engineering and LightNVR contributors
 *
 * This file is part of LightNVR <https://github.com/opensensor/lightNVR>.
 */

/**
 * @file api_handlers_recordings_playback.c
 * @brief Backend-agnostic handler for recording playback
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <unistd.h>

#include "web/request_response.h"
#include "web/httpd_utils.h"
#define LOG_COMPONENT "RecordingsAPI"
#include "core/logger.h"
#include "core/config.h"
#include "database/database_manager.h"
#include "database/db_recordings.h"
#include "video/fmp4_index.h"
#include "video/recording_path.h"
#include "video/recording_transcode.h"
#include "web/recording_source.h"
#include "web/recording_archive.h"

// Closing a fragmented recording rewrites these leading bytes and no others.
#define FINALIZED_HEADER_BYTES 16

static bool query_number(const http_request_t *req, const char *name, uint64_t *value) {
    char text[24], *end = NULL;
    *value = 0;
    if (http_request_get_query_param(req, name, text, sizeof(text)) <= 0) return false;
    errno = 0;
    if (text[0] >= '0' && text[0] <= '9') *value = strtoull(text, &end, 10);
    if (!end || *end || errno) *value = 0;
    return true;
}

static void serve_sealed(const http_request_t *req, http_response_t *res,
                         const recording_metadata_t *recording, uint64_t size) {
    if (http_serve_file_prefix(req, res, recording->file_path, (size_t)size, "video/mp4",
                               "Accept-Ranges: bytes\r\nCache-Control: private, no-store\r\n") != 0)
        http_response_set_json_error(res, 500, "Failed to serve file");
}

static void ask_to_retry(http_response_t *res, const char *message) {
    http_response_set_json_error(res, 503, message);
    http_response_add_header(res, "Retry-After", "1");
}

/* A fragmented recording can be played while it grows: everything up to its last
 * whole fragment is a valid file. The client asks how much is ready (?open=1)
 * and reads exactly that much (?sealed=BYTES), so the size it sees never
 * changes. With &from=MILLISECONDS it also learns where to begin reading for that
 * time. The file itself holds the answer, so there is no shared state.
 * Only a finished recording is served without finding the end of a whole
 * fragment first. 503 means that asking again soon can succeed.
 * Returns false when the request is for a finished recording. */
static bool handle_open_recording(const http_request_t *req, http_response_t *res,
                                  const recording_metadata_t *recording) {
    uint64_t sealed, unused, from = 0;
    bool has_sealed = query_number(req, "sealed", &sealed);
    bool has_open = query_number(req, "open", &unused);
    if (recording->is_complete && !has_sealed && !has_open) return false;

    if (!recording->is_complete) {
        fmp4_index_t index = {0};
        int fd = open(recording->file_path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
        int result = fd < 0 ? -errno : fmp4_index_update(&index, fd);
        if (fd >= 0) close(fd);
        if (result > 0 && index.count) {
            const fmp4_fragment_t *last = &index.fragments[index.count - 1];
            bool whole = false;
            for (size_t i = index.count; i-- > 0 && !whole;)
                whole = sealed == (uint64_t)index.fragments[i].offset + index.fragments[i].size;
            if (whole) {
                serve_sealed(req, res, recording, sealed);
            } else if (has_open) {
                (void)query_number(req, "from", &from);
                int64_t first = from < INT64_MAX / 1000 ? fmp4_index_seek(&index, (int64_t)from * 1000) : -1;
                char json[192];
                snprintf(json, sizeof(json), "{\"sealed_bytes\":%" PRId64 ",\"duration_ms\":%" PRId64
                         ",\"init_bytes\":%" PRId64 ",\"from_byte\":%" PRId64 "}",
                         index.end, (last->start_us + last->duration_us) / 1000,
                         index.init_offset + index.init_size, index.fragments[first < 0 ? 0 : first].offset);
                http_response_set_json(res, 200, json);
            } else {
                http_response_set_json_error(res, 409, "Recording is still in progress");
            }
            fmp4_index_clear(&index);
            return true;
        }
        fmp4_index_clear(&index);
        if (!has_sealed && !has_open) {
            // A normal MP4 has no index until it is closed, so browsers cannot
            // play it. Fail fast with a clear, actionable error instead of
            // serving an undecodable partial file (#482).
            http_response_set_json_error(res, 409, "Recording is still in progress");
            return true;
        }
        // It may have closed since the catalog was read. Closing hides the
        // fragments, so the file alone cannot tell this from a normal MP4.
        recording_metadata_t now = {0};
        bool finished = get_recording_metadata_by_id(recording->id, &now) == 0 && now.is_complete &&
                        !strcmp(now.file_path, recording->file_path);
        if (!finished) {
            if (fmp4_error_is_temporary(result)) {
                log_warn("Could not read open recording %" PRIu64 ": %s", recording->id, strerror(-result));
                ask_to_retry(res, "Recording could not be read. Try again.");
            } else if (has_sealed || !result) {
                ask_to_retry(res, "Recording has nothing to play yet. Try again.");
            } else {
                http_response_set_json_error(res, 409, "Recording is still in progress");
            }
            return true;
        }
    }
    // It was closed while playing. The rest of the media has not moved, but a new
    // player needs the finished file.
    const char *range = has_sealed ? http_request_get_header(req, "Range") : NULL;
    struct stat st;
    if (sealed && range && !strncmp(range, "bytes=", 6) &&
        strtoull(range + 6, NULL, 10) >= FINALIZED_HEADER_BYTES &&
        !stat(recording->file_path, &st) && (uint64_t)st.st_size >= sealed)
        serve_sealed(req, res, recording, sealed);
    else
        http_response_set_json_error(res, 410, "Recording has finished. Load it again.");
    return true;
}

/**
 * @brief Backend-agnostic handler for GET /api/recordings/play/:id
 *
 * Serves a recording file for playback with range request support for seeking.
 */
void handle_recordings_playback(const http_request_t *req, http_response_t *res) {
    if (!req || !res) {
        log_error("Invalid parameters for handle_recordings_playback");
        return;
    }

    // Extract recording ID from URL
    char id_str[32];
    if (http_request_extract_path_param(req, "/api/recordings/play/", id_str, sizeof(id_str)) != 0) {
        log_error("Failed to extract recording ID from URL");
        http_response_set_json_error(res, 400, "Invalid request path");
        return;
    }

    // Convert ID to integer
    uint64_t id = strtoull(id_str, NULL, 10);
    if (id == 0) {
        log_error("Invalid recording ID: %s", id_str);
        http_response_set_json_error(res, 400, "Invalid recording ID");
        return;
    }

    log_info("Handling GET /api/recordings/play/%llu request", (unsigned long long)id);

    // Get recording from database
    recording_metadata_t recording = {0};
    if (get_recording_metadata_by_id(id, &recording) != 0) {
        log_error("Recording not found: %llu", (unsigned long long)id);
        http_response_set_json_error(res, 404, "Recording not found");
        return;
    }
    user_t user;
    fleet_camera_t camera;
    authorization_evaluation_t evaluation;
    if (!httpd_authorize_camera_identity_action_with_context(
            req, res, AUTHZ_RECORDINGS_REPLAY, recording.camera_uuid,
            recording.stream_name, &user, &camera, &evaluation)) {
        return;
    }

    if (handle_open_recording(req, res, &recording)) return;

    if (recording_playback_unavailable(&recording)) {
        http_response_set_json_error(res, 422,
            "Playback is unavailable for this interrupted recording. Download the original file for recovery, or delete it.");
        return;
    }

    if (recording_archive_serve(req, res, id, false)) return;

    if (!recording_source_for_request(req, res, id, recording.file_path)) return;

    // Check if file exists
    struct stat st;
    if (stat(recording.file_path, &st) != 0) {
        log_error("Recording file not found: %s (error: %s)", recording.file_path, strerror(errno));
        http_response_set_json_error(res, 404, "Recording file not found");
        return;
    }

    log_info("Serving file for playback: %s (%ld bytes)", recording.file_path, st.st_size);

    // Direct playback always serves the original. Only clients that cannot
    // decode it request the compatibility copy; HEVC alone does not imply
    // that a browser needs a transcode.
    char prepare[8];
    bool prepare_only = http_request_get_query_param(req, "prepare", prepare,
                                                     sizeof(prepare)) > 0 &&
                        strcmp(prepare, "1") == 0;
    char transcode[8];
    int has_transcode = http_request_get_query_param(req, "transcode", transcode, sizeof(transcode));
    bool compatibility_requested = has_transcode > 0 ? strcmp(transcode, "1") == 0 : prepare_only;

    const char *serve_path = recording.file_path;
    char transcode_cache_path[MAX_PATH_LENGTH];
    if (compatibility_requested) {
        bool have_cache_path = build_recording_transcode_cache_path(
            g_config.storage_path, id, transcode_cache_path,
            sizeof(transcode_cache_path)) == 0;
        struct stat cache_st;
        if (have_cache_path && stat(transcode_cache_path, &cache_st) == 0 &&
            S_ISREG(cache_st.st_mode) && cache_st.st_size > 0) {
            serve_path = transcode_cache_path;
        } else if (recording_needs_hevc_transcode(recording.file_path)) {
            recording_transcode_status_t status = have_cache_path
                ? request_recording_transcode_cache(recording.file_path, transcode_cache_path)
                : RECORDING_TRANSCODE_FAILED;
            if (status == RECORDING_TRANSCODE_PENDING) {
                http_response_add_header(res, "Retry-After", "2");
                http_response_set_json(res, prepare_only ? 202 : 503,
                                       "{\"status\":\"preparing\"}");
                return;
            }
            if (status == RECORDING_TRANSCODE_FAILED) {
                http_response_set_json_error(res, 500,
                    "Unable to prepare recording for playback. Download the original or try again later.");
                return;
            }
            serve_path = transcode_cache_path;
        }
    }

    if (prepare_only) {
        http_response_set_json(res, 200, "{\"status\":\"ready\"}");
        return;
    }

    // Determine content type based on file extension
    const char *content_type = "video/mp4"; // Default
    const char *file_ext = strrchr(serve_path, '.');
    if (file_ext) {
        file_ext++; // Skip the '.'
        if (strcasecmp(file_ext, "mp4") == 0) {
            content_type = "video/mp4";
        } else if (strcasecmp(file_ext, "mkv") == 0) {
            content_type = "video/x-matroska";
        } else if (strcasecmp(file_ext, "webm") == 0) {
            content_type = "video/webm";
        } else if (strcasecmp(file_ext, "avi") == 0) {
            content_type = "video/x-msvideo";
        }
    }

    log_info("Using content type: %s for file: %s", content_type, serve_path);

    // Build headers with CORS, range support, and cache hints for timeline preloading.
    char headers[1024];
    snprintf(headers, sizeof(headers),
             "Accept-Ranges: bytes\r\n"
             "Cache-Control: private, max-age=300\r\n"
             "X-Archive-Start: %ld\r\n"
             "X-Archive-End: %ld\r\n"
             "X-Archive-Duration-Ms: %llu\r\n"
             "X-Archive-First-Keyframe: %ld\r\n"
             "X-Archive-Last-Keyframe: %ld\r\n"
             "Access-Control-Allow-Origin: *\r\n"
             "Access-Control-Allow-Methods: GET, OPTIONS\r\n"
             "Access-Control-Allow-Headers: Range, Origin, Content-Type, Accept\r\n",
             (long)recording.start_time,
             (long)recording.end_time,
             (unsigned long long)recording.duration_ms,
             (long)recording.first_keyframe_time,
             (long)recording.last_keyframe_time);

    // Check for Range header
    const char *range_header = http_request_get_header(req, "Range");
    if (range_header) {
        log_info("Range request: %s", range_header);
    }

    // Serve the file using backend-agnostic function
    // Note: This is async and will complete in background callbacks
    log_info("Serving file for playback using backend-agnostic file server");
    if (http_serve_file(req, res, serve_path, content_type, headers) != 0) {
        log_error("Failed to serve file: %s", serve_path);
        http_response_set_json_error(res, 500, "Failed to serve file");
        return;
    }

    log_info("File serving initiated for GET /api/recordings/play/%llu", (unsigned long long)id);
}
