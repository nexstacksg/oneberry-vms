// SPDX-License-Identifier: GPL-3.0-or-later
#include "video/stream_profile.h"
#include <stdio.h>
#include <string.h>

const char *stream_profile_role_name(stream_profile_role_t role) {
    return role == PROFILE_SECONDARY ? "secondary" : "main";
}

bool stream_profile_alias(const char *name, stream_profile_role_t role,
                          char *out, size_t size) {
    if (!out || !size) {
        return false;
    }
    out[0] = '\0';
    if (!name || !*name || (role != PROFILE_MAIN && role != PROFILE_SECONDARY)) {
        return false;
    }
    int length = snprintf(out, size, "%s%s", name,
                          role == PROFILE_SECONDARY ? STREAM_SECONDARY_SUFFIX : "");
    if (length < 0 || (size_t)length >= size) {
        out[0] = '\0';
        return false;
    }
    return true;
}

static bool desired(const stream_config_t *config, stream_profile_role_t role) {
    if (!config || !config->enabled || config->privacy_mode) {
        return false;
    }
    if (role == PROFILE_MAIN) {
        return config->url[0] || config->go2rtc_source_override[0];
    }
    return role == PROFILE_SECONDARY && config->secondary_url[0];
}

stream_profile_action_t stream_profile_change(const stream_config_t *before,
                                              const stream_config_t *after,
                                              stream_profile_role_t role) {
    bool active = desired(before, role);
    if (!desired(after, role)) {
        return active ? PROFILE_STOP : PROFILE_KEEP;
    }
    if (!active) {
        return PROFILE_START;
    }
    if (strcmp(before->camera_uuid, after->camera_uuid) != 0 ||
        strcmp(before->name, after->name) != 0 || before->protocol != after->protocol ||
        strcmp(before->onvif_username, after->onvif_username) != 0 ||
        strcmp(before->onvif_password, after->onvif_password) != 0 ||
        strcmp(before->go2rtc_source_override, after->go2rtc_source_override) != 0) {
        return PROFILE_REPLACE;
    }
    bool changed = role == PROFILE_SECONDARY
        ? strcmp(before->secondary_url, after->secondary_url) != 0
        : strcmp(before->url, after->url) != 0;
    return changed ? PROFILE_REPLACE : PROFILE_KEEP;
}
