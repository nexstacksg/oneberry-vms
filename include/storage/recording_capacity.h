// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include "core/config.h"
#include <cjson/cJSON.h>

typedef struct recording_claim recording_claim_t;

void recording_capacity_start(const char *root);
bool recording_volume_valid(const char *root, bool probe);
void recording_unavailable(const char *stream);
void recording_status_json(cJSON *item, const stream_config_t *config);
void recording_schedule_idle(const stream_config_t *config);
int recording_claim_open(recording_claim_t **claim, const char *stream,
                         const char *path, int seconds);
int recording_claim_check(recording_claim_t *claim, uint64_t end, bool finishing);
void recording_claim_written(recording_claim_t *claim, uint64_t end, bool video);
void recording_claim_close(recording_claim_t *claim, int error);
