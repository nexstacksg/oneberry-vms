// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include "web/request_response.h"

// What a recording policy would do before it is saved. Neither call changes
// settings or footage.
void handle_post_recording_settings_preview(const http_request_t *req, http_response_t *res);
void handle_post_stream_retention_preview(const http_request_t *req, http_response_t *res);
