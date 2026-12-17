// SPDX-License-Identifier: GPL-3.0-or-later
#ifndef LIGHTNVR_PROFILE_JSON_H
#define LIGHTNVR_PROFILE_JSON_H

#include <cjson/cJSON.h>
#include "telemetry/stream_metrics.h"

static inline const char *profile_status_name(stream_health_status_t status) {
    switch (status) {
        case STREAM_HEALTH_UP: return "up";
        case STREAM_HEALTH_DOWN: return "down";
        case STREAM_HEALTH_DEGRADED: return "degraded";
        case STREAM_HEALTH_DISABLED: return "disabled";
        default: return "starting";
    }
}

static inline cJSON *profile_json(cJSON *profiles, int role, const profile_metrics_t *p) {
    cJSON *item = cJSON_AddObjectToObject(profiles, role ? "secondary" : "main");
    const profile_metadata_t *meta = &p->stats.metadata;
    cJSON_AddStringToObject(item, "status", profile_status_name(p->status));
    cJSON_AddBoolToObject(item, "stale", meta->observed_at && !p->advancing);
    cJSON_AddNumberToObject(item, "observed_at", meta->observed_at);
    cJSON_AddStringToObject(item, "source", "reader");
    if (p->stats.failure && p->status != STREAM_HEALTH_DISABLED)
        cJSON_AddStringToObject(item, "failure", profile_failure_name(p->stats.failure));
    else
        cJSON_AddNullToObject(item, "failure");
    if (meta->width && meta->height) {
        cJSON_AddNumberToObject(item, "width", meta->width);
        cJSON_AddNumberToObject(item, "height", meta->height);
    }
    if (meta->codec[0]) cJSON_AddStringToObject(item, "codec", meta->codec);
    if (meta->fps) {
        cJSON_AddNumberToObject(item, "expected_fps", meta->fps);
        cJSON_AddStringToObject(item, "fps_source", meta->measured ? "measured" : "demuxer");
    } else {
        cJSON_AddNullToObject(item, "expected_fps");
    }
    return item;
}
#endif
