/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2025-2026 OpenSensor Engineering and LightNVR contributors
 *
 * This file is part of LightNVR <https://github.com/opensensor/lightNVR>.
 */

#ifndef API_HANDLERS_SETTINGS_H
#define API_HANDLERS_SETTINGS_H

#include "web/web_server.h"

/**
 * Handle GET request for settings
 */
void handle_get_settings(const http_request_t *request, http_response_t *response);
void handle_get_client_config(const http_request_t *request,
                              http_response_t *response);

/**
 * Handle POST request for settings
 */
void handle_post_settings(const http_request_t *request, http_response_t *response);

/** Why a path cannot be the recording location, or NULL: invalid, not_found,
 *  not_writable, wrong_volume or no_space. */
const char *recording_path_problem(const char *path, int reserve_pct, int segment_seconds);

/**
 * Oneberry manual building/area catalog and Live View sidebar layouts.
 *
 * These serve OUR routes (GET/PUT /api/locations, GET/PUT /api/live-layouts),
 * which the web UI uses. They are named differently from upstream's
 * handle_get_locations (api_handlers_locations.h) and handle_get_live_layouts
 * (api_handlers_live_layouts.h, routed at /api/live/layouts), which are
 * unrelated implementations with another JSON shape.
 */
void handle_get_location_catalog(const http_request_t *request, http_response_t *response);
void handle_put_location_catalog(const http_request_t *request, http_response_t *response);
void handle_get_live_view_layouts(const http_request_t *request, http_response_t *response);
void handle_put_live_view_layouts(const http_request_t *request, http_response_t *response);

/**
 * Handle POST /api/settings/go2rtc/validate.
 *
 * Body: { "override": "<yaml-string>" }
 * Response (200): { valid: bool, error?: { line, column, message },
 *                    warnings: [string], libyaml_available: bool }
 *
 * The same validator runs inside handle_post_settings before saving the
 * `go2rtc_config_override` field, so this endpoint exists to give the UI
 * a way to validate without persisting (blur events, "Save" pre-flight).
 */
void handle_post_settings_go2rtc_validate(const http_request_t *request,
                                          http_response_t *response);

#endif /* API_HANDLERS_SETTINGS_H */
