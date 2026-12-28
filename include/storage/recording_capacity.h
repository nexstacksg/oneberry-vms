// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include "core/config.h"
#include <cjson/cJSON.h>
#include <time.h>

typedef struct recording_claim recording_claim_t;

void recording_capacity_start(const char *root);
bool recording_volume_valid(const char *root, bool probe);
// Why a directory cannot hold recordings, or NULL. Never records the volume as
// expected, so trying a path before its drive is mounted has no lasting effect.
const char *recording_volume_check(const char *root, int reserve_pct, int segment_seconds);
// Estimate quota admission for the next segment using live commitments and
// the proposed limits. The catalog usage is the fallback when not recording.
const char *recording_quota_pause_estimate(const char *uuid, uint64_t camera_limit,
    uint64_t server_limit, uint64_t camera_bytes, uint64_t server_bytes, int seconds);
void recording_unavailable(const char *stream);
void recording_status_json(cJSON *item, const stream_config_t *config);
// Newest interruptions, ongoing ones first: camera, cause, start, end.
int recording_gaps_json(cJSON *array, int limit);
void recording_schedule_idle(const stream_config_t *config);
int recording_claim_open(recording_claim_t **claim, const char *stream,
                         const char *path, int seconds);
int recording_claim_check(recording_claim_t *claim, uint64_t end, bool finishing);
void recording_claim_written(recording_claim_t *claim, uint64_t end, bool video);
void recording_claim_close(recording_claim_t *claim, int error);
// Whether a recorder has this file open right now.
bool recording_claim_exists(const char *path);
// When the oldest file still open for this camera was opened, or 0. It may
// have no video yet.
time_t recording_open_since(const char *uuid);
