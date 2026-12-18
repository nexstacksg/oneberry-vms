// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include <cjson/cJSON.h>
#include <inttypes.h>
#include <stdio.h>
#include "core/config.h"
#include "core/recording_policy.h"

static inline void add_quota_bytes(cJSON *object, uint64_t bytes) {
    char value[21];
    snprintf(value, sizeof(value), "%" PRIu64, bytes);
    cJSON_AddStringToObject(object, "max_storage_bytes", value);
}

static inline void add_camera_policy(cJSON *object, int days, uint64_t bytes) {
    cJSON_AddNumberToObject(object, "retention_days", days);
    cJSON_AddNumberToObject(object, "effective_retention_days",
                            effective_retention_days(days, g_config.retention_days));
    add_quota_bytes(object, bytes);
}

static inline bool retention_shortened(int from, int to) {
    return to != RETENTION_FOREVER && (from == RETENTION_FOREVER || to < from);
}

// Shorter retention can expire saved footage at the next cleanup, so a client
// must show the preview and say so. Takes effective days.
static inline bool retention_confirmed(const cJSON *object, int from, int to) {
    return !retention_shortened(from, to) ||
           cJSON_IsTrue(cJSON_GetObjectItem(object, "confirm_retention_reduction"));
}

#define RETENTION_UNCONFIRMED "Shorter retention can delete saved recordings. Review the preview and send confirm_retention_reduction"

// All arguments are in/out. Omitted fields preserve the stored raw values.
static inline bool parse_recording_policy(cJSON *object, int *days, uint64_t *bytes,
                                          int *system_seconds) {
    cJSON *quota = cJSON_GetObjectItem(object, "max_storage_bytes");
    cJSON *retention = cJSON_GetObjectItem(object, "retention_days");
    cJSON *duration = cJSON_GetObjectItem(object, "segment_duration");
    if (!cJSON_IsObject(object) || cJSON_HasObjectItem(object, "max_storage") ||
        cJSON_HasObjectItem(object, "max_storage_mb") ||
        cJSON_HasObjectItem(object, "max_storage_size") ||
        cJSON_HasObjectItem(object, "detection_retention_days") ||
        (duration && (!system_seconds || !cJSON_IsNumber(duration) ||
                      duration->valuedouble != duration->valueint ||
                      duration->valueint < RECORDING_DEFAULT_SECONDS ||
                      duration->valueint > RECORDING_MAX_SECONDS)) ||
        (retention && (!cJSON_IsNumber(retention) ||
                       retention->valuedouble != retention->valueint ||
                       retention->valueint < (system_seconds ? 0 : RETENTION_INHERIT) ||
                       retention->valueint > 365)) ||
        (quota && (!cJSON_IsString(quota) || !parse_quota_bytes(quota->valuestring, bytes)))) {
        return false;
    }
    if (duration) *system_seconds = duration->valueint;
    if (retention) *days = retention->valueint;
    return true;
}
