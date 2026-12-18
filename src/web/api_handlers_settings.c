/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2025-2026 OpenSensor Engineering and LightNVR contributors
 *
 * This file is part of LightNVR <https://github.com/opensensor/lightNVR>.
 */

#define _XOPEN_SOURCE
#define _GNU_SOURCE

#include "storage/recording_capacity.h"
#include "storage/storage_target_health.h"
#include "web/recording_policy.h"
#include <stdio.h>
#include <inttypes.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <ctype.h>
#include <math.h>
#include <unistd.h>
#include <sys/stat.h>
#include <time.h>
#include <syslog.h>
#include <pthread.h>
#include <cjson/cJSON.h>

#include "web/api_handlers.h"
#include "web/api_handlers_common.h"
#include "web/request_response.h"
#include "web/httpd_utils.h"
#define LOG_COMPONENT "SettingsAPI"
#include "core/logger.h"
#include "core/config.h"
#include "utils/strings.h"
#include "database/db_core.h"
#include "database/db_streams.h"
#include "database/db_system_settings.h"
#include "storage/storage_manager.h"
#include "database/db_auth.h"
#include "database/db_system_settings.h"
#include "video/stream_manager.h"
#include "video/streams.h"
#include "video/mp4_recording.h"
#include "video/recording_path.h"
#include "video/go2rtc/go2rtc_process.h"
#include "video/go2rtc/go2rtc_api.h"
#include "video/go2rtc/go2rtc_stream.h"
#include "video/go2rtc/go2rtc_integration.h"
#include "video/go2rtc/go2rtc_lifecycle.h"
#include "video/hls/hls_api.h"
#include "core/mqtt_client.h"
#include "core/mqtt_delivery_worker.h"
#include "storage/storage_manager.h"
#include "telemetry/system_health_policy.h"
#include "core/authorization.h"
#include "database/db_fleet_query.h"
#include "web/audit_log.h"
#include "utils/yaml_validate.h"

/**
 * @brief Validate that a path is safe to use as a storage path.
 *
 * A safe storage path must:
 *   - Be non-NULL and non-empty
 *   - Start with '/' (absolute path)
 *   - Contain no shell metacharacters that could enable OS command injection
 *     when the path is later used in disk-usage calculations.
 *
 * @param path  The candidate path string
 * @return true if the path is acceptable, false otherwise
 */
static bool is_safe_storage_path(const char *path) {
    if (!path || path[0] != '/') {
        return false;
    }
    /* Characters that carry special meaning to a POSIX shell */
    static const char dangerous[] = ";|&`$><\n\r\\\"'!{}()[]~*?";
    for (const char *c = path; *c != '\0'; c++) {
        if (strchr(dangerous, *c)) {
            return false;
        }
    }
    return true;
}

#define LOCATION_CATALOG_SETTING_KEY "location_catalog"
#define LOCATION_CATALOG_MAX_BYTES 65536
#define LOCATION_NAME_MAX_LEN 96
#define LIVE_LAYOUTS_SETTING_KEY "live_view_layouts"
#define LIVE_LAYOUTS_MAX_BYTES 131072
#define LIVE_LAYOUT_NAME_MAX_LEN 96
#define LIVE_LAYOUT_ID_MAX_LEN 96
#define LIVE_LAYOUT_CAMERA_MAX_LEN 255
#define LIVE_LAYOUT_TILE_MAX_LEN 96
#define LIVE_LAYOUT_GRID_MAX_SIDE 64
#define LIVE_LAYOUT_UNOWNED_USER_ID INT64_MIN

static void trim_location_value(const char *src, char *dst, size_t dst_size) {
    if (!dst || dst_size == 0) return;
    dst[0] = '\0';
    if (!src) return;

    while (*src && isspace((unsigned char)*src)) src++;
    size_t len = strlen(src);
    while (len > 0 && isspace((unsigned char)src[len - 1])) len--;
    if (len >= dst_size) len = dst_size - 1;
    memcpy(dst, src, len);
    dst[len] = '\0';
}

static bool is_valid_location_value(const char *value) {
    if (!value || value[0] == '\0') return false;
    if (strlen(value) > LOCATION_NAME_MAX_LEN) return false;
    return strchr(value, ',') == NULL && strchr(value, '/') == NULL;
}

static bool string_array_contains(cJSON *array, const char *value) {
    if (!array || !value) return false;
    cJSON *item = NULL;
    cJSON_ArrayForEach(item, array) {
        if (cJSON_IsString(item) && item->valuestring && strcmp(item->valuestring, value) == 0) {
            return true;
        }
    }
    return false;
}

static bool health_setting_key_allowed(const char *name) {
    static const char *const keys[] = {
        "health_enabled", "health_profile", "health_fast_interval_seconds",
        "health_normal_interval_seconds", "health_slow_interval_seconds",
        "health_device_interval_seconds", "health_write_probe_enabled",
        "health_hardware_provider", "health_presence_interval_seconds",
        "health_incident_retention_days", "health_condition_overrides"
    };
    for (size_t index = 0; index < sizeof(keys) / sizeof(keys[0]); ++index) {
        if (strcmp(name, keys[index]) == 0) return true;
    }
    return false;
}

static cJSON *find_location_building(cJSON *buildings, const char *name) {
    if (!buildings || !name) return NULL;
    cJSON *building = NULL;
    cJSON_ArrayForEach(building, buildings) {
        cJSON *existing_name = cJSON_GetObjectItem(building, "name");
        if (cJSON_IsString(existing_name) && existing_name->valuestring &&
            strcmp(existing_name->valuestring, name) == 0) {
            return building;
        }
    }
    return NULL;
}

static cJSON *normalize_location_catalog_json(cJSON *input, char *error, size_t error_size) {
    if (!input || !cJSON_IsObject(input)) {
        snprintf(error, error_size, "Location catalog must be a JSON object");
        return NULL;
    }

    cJSON *input_buildings = cJSON_GetObjectItem(input, "buildings");
    if (input_buildings && !cJSON_IsArray(input_buildings)) {
        snprintf(error, error_size, "buildings must be an array");
        return NULL;
    }

    cJSON *normalized = cJSON_CreateObject();
    cJSON *buildings = cJSON_CreateArray();
    if (!normalized || !buildings) {
        cJSON_Delete(normalized);
        cJSON_Delete(buildings);
        snprintf(error, error_size, "Out of memory");
        return NULL;
    }
    cJSON_AddItemToObject(normalized, "buildings", buildings);

    if (!input_buildings) {
        return normalized;
    }

    cJSON *input_building = NULL;
    cJSON_ArrayForEach(input_building, input_buildings) {
        if (!cJSON_IsObject(input_building)) {
            cJSON_Delete(normalized);
            snprintf(error, error_size, "Each building must be an object");
            return NULL;
        }

        cJSON *name_json = cJSON_GetObjectItem(input_building, "name");
        if (!cJSON_IsString(name_json) || !name_json->valuestring) {
            cJSON_Delete(normalized);
            snprintf(error, error_size, "Each building requires a name");
            return NULL;
        }

        char building_name[LOCATION_NAME_MAX_LEN + 1];
        trim_location_value(name_json->valuestring, building_name, sizeof(building_name));
        if (!is_valid_location_value(building_name)) {
            cJSON_Delete(normalized);
            snprintf(error, error_size, "Building names must be 1-%d characters and cannot contain commas or slashes", LOCATION_NAME_MAX_LEN);
            return NULL;
        }

        cJSON *building = find_location_building(buildings, building_name);
        cJSON *areas = NULL;
        if (!building) {
            building = cJSON_CreateObject();
            areas = cJSON_CreateArray();
            if (!building || !areas) {
                cJSON_Delete(building);
                cJSON_Delete(areas);
                cJSON_Delete(normalized);
                snprintf(error, error_size, "Out of memory");
                return NULL;
            }
            cJSON_AddStringToObject(building, "name", building_name);
            cJSON_AddItemToObject(building, "areas", areas);
            cJSON_AddItemToArray(buildings, building);
        } else {
            areas = cJSON_GetObjectItem(building, "areas");
        }

        cJSON *input_areas = cJSON_GetObjectItem(input_building, "areas");
        if (input_areas && !cJSON_IsArray(input_areas)) {
            cJSON_Delete(normalized);
            snprintf(error, error_size, "areas must be an array");
            return NULL;
        }

        if (!input_areas) continue;

        cJSON *area_json = NULL;
        cJSON_ArrayForEach(area_json, input_areas) {
            if (!cJSON_IsString(area_json) || !area_json->valuestring) {
                cJSON_Delete(normalized);
                snprintf(error, error_size, "Area names must be strings");
                return NULL;
            }

            char area_name[LOCATION_NAME_MAX_LEN + 1];
            trim_location_value(area_json->valuestring, area_name, sizeof(area_name));
            if (!is_valid_location_value(area_name)) {
                cJSON_Delete(normalized);
                snprintf(error, error_size, "Area names must be 1-%d characters and cannot contain commas or slashes", LOCATION_NAME_MAX_LEN);
                return NULL;
            }

            if (!string_array_contains(areas, area_name)) {
                cJSON *area_item = cJSON_CreateString(area_name);
                if (!area_item) {
                    cJSON_Delete(normalized);
                    snprintf(error, error_size, "Out of memory");
                    return NULL;
                }
                cJSON_AddItemToArray(areas, area_item);
            }
        }
    }

    return normalized;
}

static bool is_valid_layout_id(const char *value) {
    if (!value || value[0] == '\0' || strlen(value) > LIVE_LAYOUT_ID_MAX_LEN) return false;
    for (const char *c = value; *c != '\0'; c++) {
        if (!isalnum((unsigned char)*c) && *c != '-' && *c != '_') return false;
    }
    return true;
}

static bool is_valid_layout_name(const char *value) {
    if (!value || value[0] == '\0') return false;
    if (strlen(value) > LIVE_LAYOUT_NAME_MAX_LEN) return false;
    return true;
}

static bool is_valid_layout_camera_name(const char *value) {
    if (!value || value[0] == '\0') return false;
    return strlen(value) <= LIVE_LAYOUT_CAMERA_MAX_LEN;
}

static int clamp_layout_int(cJSON *item, int fallback, int min_value, int max_value) {
    if (!cJSON_IsNumber(item)) return fallback;
    int value = item->valueint;
    if (value < min_value) return min_value;
    if (value > max_value) return max_value;
    return value;
}

static bool is_valid_layout_tile_id(const char *value) {
    if (!value || value[0] == '\0' || strlen(value) > LIVE_LAYOUT_TILE_MAX_LEN) return false;
    for (const char *c = value; *c != '\0'; c++) {
        if (!isalnum((unsigned char)*c) && *c != '-' && *c != '_') return false;
    }
    return true;
}

static int64_t get_live_layout_user_id(cJSON *layout) {
    cJSON *user_id_json = cJSON_GetObjectItem(layout, "userId");
    if (!user_id_json) user_id_json = cJSON_GetObjectItem(layout, "ownerUserId");
    if (!user_id_json) user_id_json = cJSON_GetObjectItem(layout, "owner_user_id");

    if (cJSON_IsNumber(user_id_json)) {
        return (int64_t)user_id_json->valuedouble;
    }
    if (cJSON_IsString(user_id_json) && user_id_json->valuestring && user_id_json->valuestring[0] != '\0') {
        char *end = NULL;
        long long parsed = strtoll(user_id_json->valuestring, &end, 10);
        if (end && *end == '\0') {
            return (int64_t)parsed;
        }
    }
    return LIVE_LAYOUT_UNOWNED_USER_ID;
}

// Names of the cameras this user may watch live, as an object used as a set.
// Uses the centralized live.view decision (legacy role/tag users included),
// the same one the per-camera endpoints apply.
static cJSON *build_allowed_live_layout_cameras(const user_t *user) {
    cJSON *allowed = cJSON_CreateObject();
    if (!allowed) return NULL;

    fleet_camera_t *cameras = NULL;
    int camera_count = 0;
    if (db_fleet_camera_load(&cameras, &camera_count) != 0 ||
        authorization_filter_cameras(user, AUTHZ_LIVE_VIEW, cameras, &camera_count) != 0) {
        // Fail closed: the caller answers 500 instead of showing every camera
        free(cameras);
        cJSON_Delete(allowed);
        return NULL;
    }

    for (int i = 0; i < camera_count; i++) {
        if (cameras[i].name[0] == '\0') continue;
        cJSON_AddBoolToObject(allowed, cameras[i].name, true);
    }

    free(cameras);
    return allowed;
}

static bool live_layout_camera_allowed(cJSON *allowed_cameras, const char *camera_name) {
    if (!allowed_cameras) return true;
    if (!camera_name) return false;
    return cJSON_HasObjectItem(allowed_cameras, camera_name);
}

static int64_t get_legacy_live_layout_owner_user_id(const user_t *current_user) {
    if (current_user && current_user->role == USER_ROLE_ADMIN) {
        return current_user->id;
    }

    sqlite3 *db = get_db_handle();
    pthread_mutex_t *db_mutex = get_db_mutex();
    if (!db || !db_mutex) {
        return current_user ? current_user->id : 0;
    }

    pthread_mutex_lock(db_mutex);
    sqlite3_stmt *stmt = NULL;
    int64_t admin_user_id = LIVE_LAYOUT_UNOWNED_USER_ID;
    int rc = sqlite3_prepare_v2(db,
        "SELECT id FROM users WHERE role = 0 AND is_active = 1 ORDER BY id LIMIT 1;",
        -1, &stmt, NULL);
    if (rc == SQLITE_OK && sqlite3_step(stmt) == SQLITE_ROW) {
        admin_user_id = sqlite3_column_int64(stmt, 0);
    }
    if (stmt) sqlite3_finalize(stmt);
    pthread_mutex_unlock(db_mutex);

    if (admin_user_id != LIVE_LAYOUT_UNOWNED_USER_ID) {
        return admin_user_id;
    }
    return current_user ? current_user->id : 0;
}

#define LIVE_LAYOUT_SHARE_MAX 64

static void live_layout_background_path(const char *layout_id, char *path, size_t size);

// Users a layout is shared with (Nx Witness style: they see it read-only)
static bool live_layout_shared_with(const cJSON *layout, int64_t user_id) {
    const cJSON *item;
    cJSON_ArrayForEach(item, cJSON_GetObjectItem(layout, "sharedWith")) {
        if (cJSON_IsNumber(item) && (int64_t)item->valuedouble == user_id) {
            return true;
        }
    }
    return false;
}

// Copy sharing, lock and background settings of a layout into its normalized form
static void add_live_layout_extras(cJSON *layout, const cJSON *input_layout, int64_t owner_user_id) {
    if (cJSON_IsTrue(cJSON_GetObjectItem(input_layout, "locked"))) {
        cJSON_AddBoolToObject(layout, "locked", true);
    }

    // Shared with: valid user ids, not the owner, each once
    cJSON *shared = cJSON_CreateArray();
    const cJSON *item;
    cJSON_ArrayForEach(item, cJSON_GetObjectItem(input_layout, "sharedWith")) {
        if (!cJSON_IsNumber(item) || cJSON_GetArraySize(shared) >= LIVE_LAYOUT_SHARE_MAX) continue;
        int64_t id = (int64_t)item->valuedouble;
        bool duplicate = false;
        const cJSON *existing;
        cJSON_ArrayForEach(existing, shared) {
            if ((int64_t)existing->valuedouble == id) duplicate = true;
        }
        if (id <= 0 || id == owner_user_id || duplicate) continue;
        cJSON_AddItemToArray(shared, cJSON_CreateNumber((double)id));
    }
    if (cJSON_GetArraySize(shared) > 0) {
        cJSON_AddItemToObject(layout, "sharedWith", shared);
    } else {
        cJSON_Delete(shared);
    }

    // Background image (map/plan) behind the cameras; the picture itself is a file
    const cJSON *background = cJSON_GetObjectItem(input_layout, "background");
    const cJSON *version = cJSON_GetObjectItem(background, "version");
    if (cJSON_IsNumber(version) && version->valuedouble > 0) {
        const cJSON *opacity = cJSON_GetObjectItem(background, "opacity");
        double value = cJSON_IsNumber(opacity) ? opacity->valuedouble : 0.6;
        if (value < 0.1) value = 0.1;
        if (value > 1.0) value = 1.0;
        cJSON *bg = cJSON_AddObjectToObject(layout, "background");
        cJSON_AddNumberToObject(bg, "version", (double)(int64_t)version->valuedouble);
        cJSON_AddNumberToObject(bg, "opacity", value);
    }
}

static bool add_normalized_layout_tile(cJSON *tiles, cJSON *cameras, cJSON *allowed_cameras,
                                       const char *tile_id,
                                       const char *camera_name, int x, int y, int w, int h,
                                       char *error, size_t error_size) {
    if (!is_valid_layout_tile_id(tile_id)) {
        snprintf(error, error_size, "Layout tile ids may only contain letters, numbers, dashes, and underscores");
        return false;
    }
    if (!is_valid_layout_camera_name(camera_name)) {
        snprintf(error, error_size, "Camera names must be 1-%d characters", LIVE_LAYOUT_CAMERA_MAX_LEN);
        return false;
    }
    if (!live_layout_camera_allowed(allowed_cameras, camera_name)) {
        return true;
    }

    cJSON *tile = cJSON_CreateObject();
    if (!tile) {
        snprintf(error, error_size, "Out of memory");
        return false;
    }

    cJSON_AddStringToObject(tile, "id", tile_id);
    cJSON_AddStringToObject(tile, "camera", camera_name);
    cJSON_AddNumberToObject(tile, "x", x);
    cJSON_AddNumberToObject(tile, "y", y);
    cJSON_AddNumberToObject(tile, "w", w);
    cJSON_AddNumberToObject(tile, "h", h);

    cJSON *camera_item = cJSON_CreateString(camera_name);
    if (!camera_item) {
        cJSON_Delete(tile);
        snprintf(error, error_size, "Out of memory");
        return false;
    }

    cJSON_AddItemToArray(tiles, tile);
    cJSON_AddItemToArray(cameras, camera_item);
    return true;
}

static cJSON *normalize_live_layouts_json(cJSON *input, const user_t *user, bool only_current_user,
                                          bool reject_foreign_layouts, cJSON *allowed_cameras,
                                          char *error, size_t error_size) {
    if (!input || !cJSON_IsObject(input)) {
        snprintf(error, error_size, "Live layouts must be a JSON object");
        return NULL;
    }
    if (!user) {
        snprintf(error, error_size, "Authenticated user is required");
        return NULL;
    }

    cJSON *input_layouts = cJSON_GetObjectItem(input, "layouts");
    if (input_layouts && !cJSON_IsArray(input_layouts)) {
        snprintf(error, error_size, "layouts must be an array");
        return NULL;
    }

    cJSON *normalized = cJSON_CreateObject();
    cJSON *layouts = cJSON_CreateArray();
    if (!normalized || !layouts) {
        cJSON_Delete(normalized);
        cJSON_Delete(layouts);
        snprintf(error, error_size, "Out of memory");
        return NULL;
    }
    cJSON_AddItemToObject(normalized, "layouts", layouts);

    if (!input_layouts) {
        return normalized;
    }

    int64_t legacy_owner_user_id = get_legacy_live_layout_owner_user_id(user);

    cJSON *input_layout = NULL;
    cJSON_ArrayForEach(input_layout, input_layouts) {
        if (!cJSON_IsObject(input_layout)) {
            cJSON_Delete(normalized);
            snprintf(error, error_size, "Each layout must be an object");
            return NULL;
        }

        cJSON *id_json = cJSON_GetObjectItem(input_layout, "id");
        cJSON *name_json = cJSON_GetObjectItem(input_layout, "name");
        if (!cJSON_IsString(id_json) || !id_json->valuestring ||
            !cJSON_IsString(name_json) || !name_json->valuestring) {
            cJSON_Delete(normalized);
            snprintf(error, error_size, "Each layout requires id and name");
            return NULL;
        }

        char layout_id[LIVE_LAYOUT_ID_MAX_LEN + 1];
        char layout_name[LIVE_LAYOUT_NAME_MAX_LEN + 1];
        trim_location_value(id_json->valuestring, layout_id, sizeof(layout_id));
        trim_location_value(name_json->valuestring, layout_name, sizeof(layout_name));
        if (!is_valid_layout_id(layout_id)) {
            cJSON_Delete(normalized);
            snprintf(error, error_size, "Layout ids may only contain letters, numbers, dashes, and underscores");
            return NULL;
        }
        if (!is_valid_layout_name(layout_name)) {
            cJSON_Delete(normalized);
            snprintf(error, error_size, "Layout names must be 1-%d characters", LIVE_LAYOUT_NAME_MAX_LEN);
            return NULL;
        }

        int64_t owner_user_id = get_live_layout_user_id(input_layout);
        if (owner_user_id == LIVE_LAYOUT_UNOWNED_USER_ID) {
            owner_user_id = reject_foreign_layouts ? user->id : legacy_owner_user_id;
        }
        if (reject_foreign_layouts && owner_user_id != user->id) {
            cJSON_Delete(normalized);
            snprintf(error, error_size, "Forbidden: layout belongs to another user");
            return NULL;
        }
        bool shared_with_me = owner_user_id != user->id && live_layout_shared_with(input_layout, user->id);
        if (only_current_user && owner_user_id != user->id && !shared_with_me) {
            continue;
        }

        int cols = clamp_layout_int(cJSON_GetObjectItem(input_layout, "cols"), 0, 0, LIVE_LAYOUT_GRID_MAX_SIDE);
        int rows = clamp_layout_int(cJSON_GetObjectItem(input_layout, "rows"), 0, 0, LIVE_LAYOUT_GRID_MAX_SIDE);

        cJSON *layout = cJSON_CreateObject();
        cJSON *tiles = cJSON_CreateArray();
        cJSON *cameras = cJSON_CreateArray();
        if (!layout || !tiles || !cameras) {
            cJSON_Delete(layout);
            cJSON_Delete(tiles);
            cJSON_Delete(cameras);
            cJSON_Delete(normalized);
            snprintf(error, error_size, "Out of memory");
            return NULL;
        }
        cJSON_AddStringToObject(layout, "id", layout_id);
        cJSON_AddNumberToObject(layout, "userId", (double)owner_user_id);
        cJSON_AddStringToObject(layout, "name", layout_name);
        if (cols > 0) cJSON_AddNumberToObject(layout, "cols", cols);
        if (rows > 0) cJSON_AddNumberToObject(layout, "rows", rows);
        // Shape of the layout's cells ("auto" follows the first camera)
        const cJSON *cell_aspect = cJSON_GetObjectItem(input_layout, "cellAspect");
        if (cJSON_IsString(cell_aspect) &&
            (strcmp(cell_aspect->valuestring, "4:3") == 0 || strcmp(cell_aspect->valuestring, "16:9") == 0 ||
             strcmp(cell_aspect->valuestring, "1:1") == 0 || strcmp(cell_aspect->valuestring, "3:4") == 0 ||
             strcmp(cell_aspect->valuestring, "9:16") == 0)) {
            cJSON_AddStringToObject(layout, "cellAspect", cell_aspect->valuestring);
        }
        // Space between cameras (Nx Witness cell spacing)
        const cJSON *cell_spacing = cJSON_GetObjectItem(input_layout, "cellSpacing");
        if (cJSON_IsString(cell_spacing) &&
            (strcmp(cell_spacing->valuestring, "none") == 0 || strcmp(cell_spacing->valuestring, "small") == 0 ||
             strcmp(cell_spacing->valuestring, "medium") == 0 || strcmp(cell_spacing->valuestring, "large") == 0)) {
            cJSON_AddStringToObject(layout, "cellSpacing", cell_spacing->valuestring);
        }
        // Tile positions are in whole scene cells (older layouts used a 48-unit grid)
        const cJSON *units = cJSON_GetObjectItem(input_layout, "units");
        if (cJSON_IsString(units) && strcmp(units->valuestring, "cells") == 0) {
            cJSON_AddStringToObject(layout, "units", "cells");
        }
        cJSON_AddItemToObject(layout, "tiles", tiles);
        cJSON_AddItemToObject(layout, "cameras", cameras);
        add_live_layout_extras(layout, input_layout, owner_user_id);

        // Empty slots (places for cameras, e.g. from a 2x2 preset)
        cJSON *slots = cJSON_CreateArray();
        const cJSON *slot_json;
        cJSON_ArrayForEach(slot_json, cJSON_GetObjectItem(input_layout, "slots")) {
            if (!cJSON_IsObject(slot_json) || cJSON_GetArraySize(slots) >= LIVE_LAYOUT_MAX_ITEMS_LIMIT) continue;
            const cJSON *slot_id_json = cJSON_GetObjectItem(slot_json, "id");
            char slot_id[LIVE_LAYOUT_TILE_MAX_LEN + 1];
            if (cJSON_IsString(slot_id_json) && slot_id_json->valuestring) {
                trim_location_value(slot_id_json->valuestring, slot_id, sizeof(slot_id));
            } else {
                snprintf(slot_id, sizeof(slot_id), "slot-%d", cJSON_GetArraySize(slots) + 1);
            }
            if (!is_valid_layout_tile_id(slot_id)) continue;
            cJSON *slot = cJSON_CreateObject();
            cJSON_AddStringToObject(slot, "id", slot_id);
            cJSON_AddNumberToObject(slot, "x", clamp_layout_int(cJSON_GetObjectItem(slot_json, "x"), 0, 0, LIVE_LAYOUT_GRID_MAX_SIDE - 1));
            cJSON_AddNumberToObject(slot, "y", clamp_layout_int(cJSON_GetObjectItem(slot_json, "y"), 0, 0, LIVE_LAYOUT_GRID_MAX_SIDE - 1));
            cJSON_AddNumberToObject(slot, "w", clamp_layout_int(cJSON_GetObjectItem(slot_json, "w"), 1, 1, LIVE_LAYOUT_GRID_MAX_SIDE));
            cJSON_AddNumberToObject(slot, "h", clamp_layout_int(cJSON_GetObjectItem(slot_json, "h"), 1, 1, LIVE_LAYOUT_GRID_MAX_SIDE));
            cJSON_AddItemToArray(slots, slot);
        }
        if (cJSON_GetArraySize(slots) > 0) {
            cJSON_AddItemToObject(layout, "slots", slots);
        } else {
            cJSON_Delete(slots);
        }
        if (only_current_user && shared_with_me) {
            // Shown read-only to the people it is shared with
            cJSON_DeleteItemFromObject(layout, "sharedWith");
            cJSON_AddBoolToObject(layout, "sharedWithMe", true);
            user_t owner;
            if (db_auth_get_user_by_id(owner_user_id, &owner) == 0) {
                cJSON_AddStringToObject(layout, "ownerName", owner.username);
            }
        }

        cJSON *input_tiles = cJSON_GetObjectItem(input_layout, "tiles");
        if (input_tiles && !cJSON_IsArray(input_tiles)) {
            cJSON_Delete(layout);
            cJSON_Delete(normalized);
            snprintf(error, error_size, "layout tiles must be an array");
            return NULL;
        }

        if (input_tiles) {
            cJSON *tile_json = NULL;
            int tile_index = 0;
            cJSON_ArrayForEach(tile_json, input_tiles) {
                if (!cJSON_IsObject(tile_json)) {
                    cJSON_Delete(layout);
                    cJSON_Delete(normalized);
                    snprintf(error, error_size, "Layout tiles must be objects");
                    return NULL;
                }

                cJSON *tile_id_json = cJSON_GetObjectItem(tile_json, "id");
                cJSON *camera_json = cJSON_GetObjectItem(tile_json, "camera");
                if (!camera_json) camera_json = cJSON_GetObjectItem(tile_json, "cameraName");
                if (!cJSON_IsString(camera_json) || !camera_json->valuestring) {
                    cJSON_Delete(layout);
                    cJSON_Delete(normalized);
                    snprintf(error, error_size, "Layout tiles require a camera");
                    return NULL;
                }

                char tile_id[LIVE_LAYOUT_TILE_MAX_LEN + 1];
                char camera_name[LIVE_LAYOUT_CAMERA_MAX_LEN + 1];
                if (cJSON_IsString(tile_id_json) && tile_id_json->valuestring) {
                    trim_location_value(tile_id_json->valuestring, tile_id, sizeof(tile_id));
                } else {
                    snprintf(tile_id, sizeof(tile_id), "tile-%d", tile_index + 1);
                }
                trim_location_value(camera_json->valuestring, camera_name, sizeof(camera_name));

                int fallback_x = cols > 0 ? tile_index % cols : tile_index;
                int fallback_y = cols > 0 ? tile_index / cols : 0;
                int x = clamp_layout_int(cJSON_GetObjectItem(tile_json, "x"), fallback_x, 0, LIVE_LAYOUT_GRID_MAX_SIDE - 1);
                int y = clamp_layout_int(cJSON_GetObjectItem(tile_json, "y"), fallback_y, 0, LIVE_LAYOUT_GRID_MAX_SIDE - 1);
                int w = clamp_layout_int(cJSON_GetObjectItem(tile_json, "w"), 1, 1, LIVE_LAYOUT_GRID_MAX_SIDE);
                int h = clamp_layout_int(cJSON_GetObjectItem(tile_json, "h"), 1, 1, LIVE_LAYOUT_GRID_MAX_SIDE);

                int tiles_before = cJSON_GetArraySize(tiles);
                if (tiles_before >= g_config.live_layout_max_items) {
                    cJSON_Delete(layout);
                    cJSON_Delete(normalized);
                    snprintf(error, error_size, "A layout can hold at most %d cameras", g_config.live_layout_max_items);
                    return NULL;
                }
                if (!add_normalized_layout_tile(tiles, cameras, allowed_cameras, tile_id, camera_name, x, y, w, h, error, error_size)) {
                    cJSON_Delete(layout);
                    cJSON_Delete(normalized);
                    return NULL;
                }
                // Item resolution of the tile in Live View (auto is the default, not stored)
                const cJSON *quality = cJSON_GetObjectItem(tile_json, "quality");
                if (cJSON_GetArraySize(tiles) > tiles_before && cJSON_IsString(quality) &&
                    (strcmp(quality->valuestring, "high") == 0 || strcmp(quality->valuestring, "low") == 0)) {
                    cJSON_AddStringToObject(cJSON_GetArrayItem(tiles, tiles_before), "quality", quality->valuestring);
                }
                tile_index++;
            }

            cJSON_AddItemToArray(layouts, layout);
            continue;
        }

        cJSON *input_cameras = cJSON_GetObjectItem(input_layout, "cameras");
        if (input_cameras && !cJSON_IsArray(input_cameras)) {
            cJSON_Delete(layout);
            cJSON_Delete(normalized);
            snprintf(error, error_size, "layout cameras must be an array");
            return NULL;
        }

        cJSON *camera_json = NULL;
        int camera_index = 0;
        cJSON_ArrayForEach(camera_json, input_cameras) {
            if (!cJSON_IsString(camera_json) || !camera_json->valuestring) {
                cJSON_Delete(layout);
                cJSON_Delete(normalized);
                snprintf(error, error_size, "Camera names must be strings");
                return NULL;
            }

            char camera_name[LIVE_LAYOUT_CAMERA_MAX_LEN + 1];
            trim_location_value(camera_json->valuestring, camera_name, sizeof(camera_name));
            if (!is_valid_layout_camera_name(camera_name)) {
                cJSON_Delete(layout);
                cJSON_Delete(normalized);
                snprintf(error, error_size, "Camera names must be 1-%d characters", LIVE_LAYOUT_CAMERA_MAX_LEN);
                return NULL;
            }

            char tile_id[LIVE_LAYOUT_TILE_MAX_LEN + 1];
            snprintf(tile_id, sizeof(tile_id), "tile-%d", camera_index + 1);
            int fallback_x = cols > 0 ? camera_index % cols : camera_index;
            int fallback_y = cols > 0 ? camera_index / cols : 0;
            if (!add_normalized_layout_tile(tiles, cameras, allowed_cameras, tile_id, camera_name, fallback_x, fallback_y, 1, 1, error, error_size)) {
                cJSON_Delete(layout);
                cJSON_Delete(normalized);
                return NULL;
            }
            camera_index++;
        }

        cJSON_AddItemToArray(layouts, layout);
    }

    return normalized;
}

static cJSON *find_live_layout_by_id(cJSON *layouts, const char *layout_id) {
    if (!layouts || !layout_id) return NULL;

    cJSON *layout = NULL;
    cJSON_ArrayForEach(layout, layouts) {
        cJSON *id_json = cJSON_GetObjectItem(layout, "id");
        if (cJSON_IsString(id_json) && id_json->valuestring &&
            strcmp(id_json->valuestring, layout_id) == 0) {
            return layout;
        }
    }
    return NULL;
}

static bool validate_live_layout_id_ownership(cJSON *stored, cJSON *submitted, const user_t *user,
                                              char *error, size_t error_size) {
    cJSON *stored_layouts = cJSON_GetObjectItem(stored, "layouts");
    cJSON *submitted_layouts = cJSON_GetObjectItem(submitted, "layouts");
    if (!stored_layouts || !submitted_layouts) return true;

    cJSON *layout = NULL;
    cJSON_ArrayForEach(layout, submitted_layouts) {
        cJSON *id_json = cJSON_GetObjectItem(layout, "id");
        if (!cJSON_IsString(id_json) || !id_json->valuestring) continue;

        cJSON *existing = find_live_layout_by_id(stored_layouts, id_json->valuestring);
        if (!existing) continue;

        int64_t existing_owner = get_live_layout_user_id(existing);
        if (existing_owner == LIVE_LAYOUT_UNOWNED_USER_ID && user->role == USER_ROLE_ADMIN) continue;
        if (existing_owner != user->id) {
            snprintf(error, error_size, "Forbidden: layout belongs to another user");
            return false;
        }
    }
    return true;
}

static cJSON *merge_user_live_layouts(cJSON *stored, cJSON *user_layouts, const user_t *user,
                                      char *error, size_t error_size) {
    cJSON *merged = cJSON_CreateObject();
    cJSON *merged_layouts = cJSON_CreateArray();
    if (!merged || !merged_layouts) {
        cJSON_Delete(merged);
        cJSON_Delete(merged_layouts);
        snprintf(error, error_size, "Out of memory");
        return NULL;
    }
    cJSON_AddItemToObject(merged, "layouts", merged_layouts);

    cJSON *stored_layouts = cJSON_GetObjectItem(stored, "layouts");
    cJSON *layout = NULL;
    cJSON_ArrayForEach(layout, stored_layouts) {
        int64_t owner_user_id = get_live_layout_user_id(layout);
        if (owner_user_id == user->id) continue;
        if (owner_user_id == LIVE_LAYOUT_UNOWNED_USER_ID && user->role == USER_ROLE_ADMIN) continue;

        cJSON *copy = cJSON_Duplicate(layout, true);
        if (!copy) {
            cJSON_Delete(merged);
            snprintf(error, error_size, "Out of memory");
            return NULL;
        }
        cJSON_AddItemToArray(merged_layouts, copy);
    }

    cJSON *submitted_layouts = cJSON_GetObjectItem(user_layouts, "layouts");
    cJSON_ArrayForEach(layout, submitted_layouts) {
        cJSON *copy = cJSON_Duplicate(layout, true);
        if (!copy) {
            cJSON_Delete(merged);
            snprintf(error, error_size, "Out of memory");
            return NULL;
        }
        cJSON_DeleteItemFromObject(copy, "userId");
        cJSON_DeleteItemFromObject(copy, "ownerUserId");
        cJSON_DeleteItemFromObject(copy, "owner_user_id");
        cJSON_AddNumberToObject(copy, "userId", (double)user->id);
        cJSON_AddItemToArray(merged_layouts, copy);
    }

    return merged;
}

void handle_get_location_catalog(const http_request_t *req, http_response_t *res) {
    log_info("Handling GET /api/locations request");

    if (g_config.web_auth_enabled) {
        user_t user;
        if (!httpd_check_viewer_access(req, &user)) {
            http_response_set_json_error(res, 401, "Unauthorized");
            return;
        }
    }

    char catalog[LOCATION_CATALOG_MAX_BYTES] = {0};
    if (db_get_system_setting(LOCATION_CATALOG_SETTING_KEY, catalog, sizeof(catalog)) != 0 || catalog[0] == '\0') {
        http_response_set_json(res, 200, "{\"buildings\":[]}");
        return;
    }

    cJSON *parsed = cJSON_Parse(catalog);
    if (!parsed) {
        log_warn("Stored location catalog is invalid JSON; returning empty catalog");
        http_response_set_json(res, 200, "{\"buildings\":[]}");
        return;
    }

    char error[256] = {0};
    cJSON *normalized = normalize_location_catalog_json(parsed, error, sizeof(error));
    cJSON_Delete(parsed);
    if (!normalized) {
        log_warn("Stored location catalog is invalid: %s; returning empty catalog",
                 error[0] ? error : "unknown error");
        http_response_set_json(res, 200, "{\"buildings\":[]}");
        return;
    }

    char *json = cJSON_PrintUnformatted(normalized);
    cJSON_Delete(normalized);
    if (!json) {
        http_response_set_json_error(res, 500, "Failed to serialize location catalog");
        return;
    }

    http_response_set_json(res, 200, json);
    free(json);
}

void handle_put_location_catalog(const http_request_t *req, http_response_t *res) {
    log_info("Handling PUT /api/locations request");

    if (!httpd_check_admin_privileges(req, res)) {
        return;
    }

    cJSON *body = httpd_parse_json_body(req);
    if (!body) {
        http_response_set_json_error(res, 400, "Invalid JSON body");
        return;
    }

    char error[256] = {0};
    cJSON *normalized = normalize_location_catalog_json(body, error, sizeof(error));
    cJSON_Delete(body);

    if (!normalized) {
        http_response_set_json_error(res, 400, error[0] ? error : "Invalid location catalog");
        return;
    }

    char *json = cJSON_PrintUnformatted(normalized);
    cJSON_Delete(normalized);
    if (!json) {
        http_response_set_json_error(res, 500, "Failed to serialize location catalog");
        return;
    }

    if (strlen(json) >= LOCATION_CATALOG_MAX_BYTES) {
        free(json);
        http_response_set_json_error(res, 400, "Location catalog is too large");
        return;
    }

    if (db_set_system_setting(LOCATION_CATALOG_SETTING_KEY, json) != 0) {
        free(json);
        http_response_set_json_error(res, 500, "Failed to save location catalog");
        return;
    }

    http_response_set_json(res, 200, json);
    free(json);
}

// Layouts other people shared with this user come back read-only: ignore them
static void drop_layouts_shared_with_user(cJSON *body, cJSON *stored, const user_t *user) {
    cJSON *layouts = cJSON_GetObjectItem(body, "layouts");
    cJSON *stored_layouts = cJSON_GetObjectItem(stored, "layouts");
    for (int i = cJSON_GetArraySize(layouts) - 1; i >= 0; i--) {
        cJSON *layout = cJSON_GetArrayItem(layouts, i);
        cJSON *id_json = cJSON_GetObjectItem(layout, "id");
        cJSON *existing = cJSON_IsString(id_json) ? find_live_layout_by_id(stored_layouts, id_json->valuestring) : NULL;
        bool foreign_shared = existing && get_live_layout_user_id(existing) != user->id &&
                              live_layout_shared_with(existing, user->id);
        if (foreign_shared || cJSON_IsTrue(cJSON_GetObjectItem(layout, "sharedWithMe"))) {
            cJSON_DeleteItemFromArray(layouts, i);
        }
    }
}

// What a lock protects: name, cell shape, background, tiles (not their resolution) and slots
static char *live_layout_locked_content(const cJSON *layout) {
    cJSON *content = cJSON_CreateObject();
    const char *keys[] = { "name", "cellAspect", "background", "slots" };
    for (size_t i = 0; i < sizeof(keys) / sizeof(keys[0]); i++) {
        const cJSON *item = cJSON_GetObjectItem(layout, keys[i]);
        if (item) cJSON_AddItemToObject(content, keys[i], cJSON_Duplicate(item, true));
    }
    cJSON *tiles = cJSON_AddArrayToObject(content, "tiles");
    const cJSON *tile;
    cJSON_ArrayForEach(tile, cJSON_GetObjectItem(layout, "tiles")) {
        cJSON *copy = cJSON_Duplicate(tile, true);
        cJSON_DeleteItemFromObject(copy, "quality");
        cJSON_AddItemToArray(tiles, copy);
    }
    char *json = cJSON_PrintUnformatted(content);
    cJSON_Delete(content);
    return json;
}

// A locked layout cannot be changed or deleted until its owner unlocks it
static bool check_locked_live_layouts(cJSON *stored, cJSON *submitted, const user_t *user,
                                      char *error, size_t error_size) {
    const cJSON *old_layout;
    cJSON_ArrayForEach(old_layout, cJSON_GetObjectItem(stored, "layouts")) {
        if (!cJSON_IsTrue(cJSON_GetObjectItem(old_layout, "locked"))) continue;
        int64_t owner = get_live_layout_user_id((cJSON *)old_layout);
        if (owner != user->id && !(owner == LIVE_LAYOUT_UNOWNED_USER_ID && user->role == USER_ROLE_ADMIN)) continue;

        const char *id = cJSON_GetObjectItem(old_layout, "id")->valuestring;
        const char *name = cJSON_GetObjectItem(old_layout, "name")->valuestring;
        cJSON *new_layout = find_live_layout_by_id(cJSON_GetObjectItem(submitted, "layouts"), id);
        if (!new_layout) {
            snprintf(error, error_size, "Layout '%s' is locked. Unlock it before deleting it.", name);
            return false;
        }
        if (!cJSON_IsTrue(cJSON_GetObjectItem(new_layout, "locked"))) continue;  // being unlocked

        char *before = live_layout_locked_content(old_layout);
        char *after = live_layout_locked_content(new_layout);
        bool changed = !before || !after || strcmp(before, after) != 0;
        free(before);
        free(after);
        if (changed) {
            snprintf(error, error_size, "Layout '%s' is locked. Unlock it before changing it.", name);
            return false;
        }
    }
    return true;
}

void handle_get_live_view_layouts(const http_request_t *req, http_response_t *res) {
    log_info("Handling GET /api/live-layouts request");

    user_t user;
    if (g_config.web_auth_enabled) {
        if (!httpd_check_viewer_access(req, &user)) {
            http_response_set_json_error(res, 401, "Unauthorized");
            return;
        }
    } else if (!httpd_check_viewer_access(req, &user)) {
        http_response_set_json_error(res, 401, "Unauthorized");
        return;
    }

    char layouts_json[LIVE_LAYOUTS_MAX_BYTES] = {0};
    if (db_get_system_setting(LIVE_LAYOUTS_SETTING_KEY, layouts_json, sizeof(layouts_json)) != 0 ||
        layouts_json[0] == '\0') {
        http_response_set_json(res, 200, "{\"layouts\":[]}");
        return;
    }

    cJSON *parsed = cJSON_Parse(layouts_json);
    if (!parsed) {
        log_warn("Stored live layouts JSON is invalid; returning empty layouts");
        http_response_set_json(res, 200, "{\"layouts\":[]}");
        return;
    }

    cJSON *allowed_cameras = build_allowed_live_layout_cameras(&user);
    if (!allowed_cameras) {
        cJSON_Delete(parsed);
        http_response_set_json_error(res, 500, "Failed to load camera permissions");
        return;
    }

    char error[256] = {0};
    cJSON *normalized = normalize_live_layouts_json(parsed, &user, true, false, allowed_cameras, error, sizeof(error));
    cJSON_Delete(allowed_cameras);
    cJSON_Delete(parsed);
    if (!normalized) {
        log_warn("Stored live layouts are invalid: %s; returning empty layouts",
                 error[0] ? error : "unknown error");
        http_response_set_json(res, 200, "{\"layouts\":[]}");
        return;
    }

    char *json = cJSON_PrintUnformatted(normalized);
    cJSON_Delete(normalized);
    if (!json) {
        http_response_set_json_error(res, 500, "Failed to serialize live layouts");
        return;
    }

    http_response_set_json(res, 200, json);
    free(json);
}

void handle_put_live_view_layouts(const http_request_t *req, http_response_t *res) {
    log_info("Handling PUT /api/live-layouts request");

    user_t user;
    if (!httpd_check_viewer_access(req, &user)) {
        http_response_set_json_error(res, 401, "Unauthorized");
        return;
    }

    cJSON *body = httpd_parse_json_body(req);
    if (!body) {
        http_response_set_json_error(res, 400, "Invalid JSON body");
        return;
    }

    char layouts_json[LIVE_LAYOUTS_MAX_BYTES] = {0};
    cJSON *stored = NULL;
    if (db_get_system_setting(LIVE_LAYOUTS_SETTING_KEY, layouts_json, sizeof(layouts_json)) == 0 &&
        layouts_json[0] != '\0') {
        stored = cJSON_Parse(layouts_json);
        if (!stored) {
            log_warn("Stored live layouts JSON is invalid; replacing current user's layouts only");
        }
    }
    if (!stored) {
        stored = cJSON_CreateObject();
        cJSON_AddItemToObject(stored, "layouts", cJSON_CreateArray());
    }
    if (!stored) {
        cJSON_Delete(body);
        http_response_set_json_error(res, 500, "Failed to load existing layouts");
        return;
    }

    cJSON *allowed_cameras = build_allowed_live_layout_cameras(&user);
    if (!allowed_cameras) {
        cJSON_Delete(body);
        cJSON_Delete(stored);
        http_response_set_json_error(res, 500, "Failed to load camera permissions");
        return;
    }

    char error[256] = {0};
    cJSON *normalized_stored = normalize_live_layouts_json(stored, &user, false, false, NULL, error, sizeof(error));
    cJSON_Delete(stored);
    if (!normalized_stored) {
        cJSON_Delete(body);
        cJSON_Delete(allowed_cameras);
        http_response_set_json_error(res, 500, error[0] ? error : "Invalid stored live layouts");
        return;
    }

    drop_layouts_shared_with_user(body, normalized_stored, &user);

    if (!validate_live_layout_id_ownership(normalized_stored, body, &user, error, sizeof(error))) {
        cJSON_Delete(body);
        cJSON_Delete(normalized_stored);
        cJSON_Delete(allowed_cameras);
        http_response_set_json_error(res, 403, error[0] ? error : "Forbidden");
        return;
    }

    cJSON *normalized = normalize_live_layouts_json(body, &user, true, true, allowed_cameras, error, sizeof(error));
    cJSON_Delete(body);
    cJSON_Delete(allowed_cameras);

    if (!normalized) {
        cJSON_Delete(normalized_stored);
        http_response_set_json_error(res, 400, error[0] ? error : "Invalid live layouts");
        return;
    }

    // Background pictures of this user's layouts that are being deleted
    char deleted_backgrounds[16][LIVE_LAYOUT_ID_MAX_LEN + 1];
    int deleted_background_count = 0;
    const cJSON *old_layout;
    cJSON_ArrayForEach(old_layout, cJSON_GetObjectItem(normalized_stored, "layouts")) {
        if (get_live_layout_user_id((cJSON *)old_layout) != user.id || !cJSON_GetObjectItem(old_layout, "background")) continue;
        const char *old_id = cJSON_GetObjectItem(old_layout, "id")->valuestring;
        if (!find_live_layout_by_id(cJSON_GetObjectItem(normalized, "layouts"), old_id) && deleted_background_count < 16) {
            snprintf(deleted_backgrounds[deleted_background_count++], LIVE_LAYOUT_ID_MAX_LEN + 1, "%s", old_id);
        }
    }

    if (!check_locked_live_layouts(normalized_stored, normalized, &user, error, sizeof(error))) {
        cJSON_Delete(normalized_stored);
        cJSON_Delete(normalized);
        http_response_set_json_error(res, 409, error);
        return;
    }

    cJSON *merged = merge_user_live_layouts(normalized_stored, normalized, &user, error, sizeof(error));
    cJSON_Delete(normalized_stored);
    if (!merged) {
        cJSON_Delete(normalized);
        http_response_set_json_error(res, 500, error[0] ? error : "Failed to merge live layouts");
        return;
    }

    char *json = cJSON_PrintUnformatted(merged);
    cJSON_Delete(merged);
    if (!json) {
        cJSON_Delete(normalized);
        http_response_set_json_error(res, 500, "Failed to serialize live layouts");
        return;
    }

    if (strlen(json) >= LIVE_LAYOUTS_MAX_BYTES) {
        free(json);
        http_response_set_json_error(res, 400, "Live layouts payload is too large");
        return;
    }

    if (db_set_system_setting(LIVE_LAYOUTS_SETTING_KEY, json) != 0) {
        free(json);
        http_response_set_json_error(res, 500, "Failed to save live layouts");
        return;
    }

    for (int i = 0; i < deleted_background_count; i++) {
        char background_path[MAX_PATH_LENGTH];
        live_layout_background_path(deleted_backgrounds[i], background_path, sizeof(background_path));
        unlink(background_path);
    }

    // Reply with what GET would now return: own layouts plus those shared with this user
    cJSON *merged_view = cJSON_Parse(json);
    cJSON *allowed_view = build_allowed_live_layout_cameras(&user);
    cJSON *view = (merged_view && allowed_view)
        ? normalize_live_layouts_json(merged_view, &user, true, false, allowed_view, error, sizeof(error))
        : NULL;
    cJSON_Delete(merged_view);
    cJSON_Delete(allowed_view);
    char *response_json = cJSON_PrintUnformatted(view ? view : normalized);
    cJSON_Delete(view);
    cJSON_Delete(normalized);
    if (!response_json) {
        free(json);
        http_response_set_json_error(res, 500, "Failed to serialize live layouts");
        return;
    }

    http_response_set_json(res, 200, response_json);
    free(json);
    free(response_json);
}

static int health_json_u32(const cJSON *settings, const char *name,
                           uint32_t *destination, bool *touched,
                           char error[SYSTEM_HEALTH_POLICY_ERROR_LENGTH]) {
    const cJSON *item = cJSON_GetObjectItemCaseSensitive(settings, name);
    if (!item) return 0;
    *touched = true;
    if (!cJSON_IsNumber(item) || item->valuedouble < 0.0 ||
        item->valuedouble > (double)UINT32_MAX) {
        snprintf(error, SYSTEM_HEALTH_POLICY_ERROR_LENGTH,
                 "%s must be a non-negative whole number", name);
        return -1;
    }
    uint32_t parsed = (uint32_t)item->valuedouble;
    if ((double)parsed != item->valuedouble) {
        snprintf(error, SYSTEM_HEALTH_POLICY_ERROR_LENGTH,
                 "%s must be a non-negative whole number", name);
        return -1;
    }
    *destination = parsed;
    return 0;
}

static int health_json_bool(const cJSON *settings, const char *name,
                            bool *destination, bool *touched,
                            char error[SYSTEM_HEALTH_POLICY_ERROR_LENGTH]) {
    const cJSON *item = cJSON_GetObjectItemCaseSensitive(settings, name);
    if (!item) return 0;
    *touched = true;
    if (!cJSON_IsBool(item)) {
        snprintf(error, SYSTEM_HEALTH_POLICY_ERROR_LENGTH,
                 "%s must be boolean", name);
        return -1;
    }
    *destination = cJSON_IsTrue(item);
    return 0;
}

static int health_json_string(const cJSON *settings, const char *name,
                              char *destination, size_t destination_size,
                              bool *touched,
                              char error[SYSTEM_HEALTH_POLICY_ERROR_LENGTH]) {
    const cJSON *item = cJSON_GetObjectItemCaseSensitive(settings, name);
    if (!item) return 0;
    *touched = true;
    if (!cJSON_IsString(item) || !item->valuestring ||
        strlen(item->valuestring) >= destination_size) {
        snprintf(error, SYSTEM_HEALTH_POLICY_ERROR_LENGTH,
                 "%s must be a bounded string", name);
        return -1;
    }
    safe_strcpy(destination, item->valuestring, destination_size, 0);
    return 0;
}

/*
 * Prepare a complete policy without mutating g_config or the active snapshot.
 * Return 1 for an update, 0 when no health field is present, -1 for a client
 * validation error, or -2 when the existing DB value cannot be read.
 */
static int prepare_health_policy_update(
    const cJSON *settings, system_health_policy_t *candidate,
    char **canonical_out, bool *persist_overrides,
    char error[SYSTEM_HEALTH_POLICY_ERROR_LENGTH]) {
    bool touched = false;
    *canonical_out = NULL;
    *persist_overrides = false;
    error[0] = '\0';

    for (const cJSON *item = settings->child; item; item = item->next) {
        if (item->string && strncmp(item->string, "health_", 7U) == 0 &&
            !health_setting_key_allowed(item->string)) {
            snprintf(error, SYSTEM_HEALTH_POLICY_ERROR_LENGTH,
                     "unknown health setting: %.96s", item->string);
            return -1;
        }
    }

    system_health_policy_settings_t scalar = g_config.health;
    if (health_json_bool(settings, "health_enabled", &scalar.enabled,
                         &touched, error) != 0 ||
        health_json_string(settings, "health_profile", scalar.profile,
                           sizeof(scalar.profile), &touched, error) != 0 ||
        health_json_u32(settings, "health_fast_interval_seconds",
                        &scalar.fast_interval_seconds, &touched, error) != 0 ||
        health_json_u32(settings, "health_normal_interval_seconds",
                        &scalar.normal_interval_seconds, &touched, error) != 0 ||
        health_json_u32(settings, "health_slow_interval_seconds",
                        &scalar.slow_interval_seconds, &touched, error) != 0 ||
        health_json_u32(settings, "health_device_interval_seconds",
                        &scalar.device_interval_seconds, &touched, error) != 0 ||
        health_json_bool(settings, "health_write_probe_enabled",
                         &scalar.write_probe_enabled, &touched, error) != 0 ||
        health_json_string(settings, "health_hardware_provider",
                           scalar.hardware_provider,
                           sizeof(scalar.hardware_provider), &touched,
                           error) != 0 ||
        health_json_u32(settings, "health_presence_interval_seconds",
                        &scalar.presence_interval_seconds, &touched, error) != 0 ||
        health_json_u32(settings, "health_incident_retention_days",
                        &scalar.incident_retention_days, &touched, error) != 0) {
        return -1;
    }

    const cJSON *override_object = cJSON_GetObjectItemCaseSensitive(
        settings, "health_condition_overrides");
    char *override_json = NULL;
    if (override_object) {
        touched = true;
        *persist_overrides = true;
        if (!cJSON_IsObject(override_object)) {
            snprintf(error, SYSTEM_HEALTH_POLICY_ERROR_LENGTH,
                     "health_condition_overrides must be an object");
            return -1;
        }
        override_json = cJSON_PrintUnformatted(override_object);
        if (!override_json) {
            snprintf(error, SYSTEM_HEALTH_POLICY_ERROR_LENGTH,
                     "could not allocate health overrides");
            return -2;
        }
    }
    if (!touched) return 0;

    if (!override_json) {
        size_t stored_length = 0;
        int result = db_get_system_setting_alloc(
            SYSTEM_HEALTH_OVERRIDES_SETTING_KEY, &override_json,
            &stored_length);
        (void)stored_length;
        if (result < 0) {
            snprintf(error, SYSTEM_HEALTH_POLICY_ERROR_LENGTH,
                     "could not read existing health overrides");
            return -2;
        }
    }

    char *canonical = calloc(SYSTEM_HEALTH_OVERRIDE_JSON_MAX + 1U, 1U);
    if (!canonical) {
        free(override_json);
        snprintf(error, SYSTEM_HEALTH_POLICY_ERROR_LENGTH,
                 "could not allocate health policy");
        return -2;
    }
    int result = system_health_policy_build(
        &scalar, override_json, candidate, canonical,
        SYSTEM_HEALTH_OVERRIDE_JSON_MAX + 1U, error);
    free(override_json);
    if (result != 0) {
        free(canonical);
        return -1;
    }
    *canonical_out = canonical;
    return 1;
}

static void add_health_settings_json(cJSON *settings) {
    cJSON_AddBoolToObject(settings, "health_enabled", g_config.health.enabled);
    cJSON_AddStringToObject(settings, "health_profile", g_config.health.profile);
    cJSON_AddNumberToObject(settings, "health_fast_interval_seconds",
                            g_config.health.fast_interval_seconds);
    cJSON_AddNumberToObject(settings, "health_normal_interval_seconds",
                            g_config.health.normal_interval_seconds);
    cJSON_AddNumberToObject(settings, "health_slow_interval_seconds",
                            g_config.health.slow_interval_seconds);
    cJSON_AddNumberToObject(settings, "health_device_interval_seconds",
                            g_config.health.device_interval_seconds);
    cJSON_AddBoolToObject(settings, "health_write_probe_enabled",
                          g_config.health.write_probe_enabled);
    cJSON_AddStringToObject(settings, "health_hardware_provider",
                            g_config.health.hardware_provider);
    cJSON_AddNumberToObject(settings, "health_presence_interval_seconds",
                            g_config.health.presence_interval_seconds);
    cJSON_AddNumberToObject(settings, "health_incident_retention_days",
                            g_config.health.incident_retention_days);

    char *stored = NULL;
    size_t stored_length = 0;
    int db_result = db_get_system_setting_alloc(
        SYSTEM_HEALTH_OVERRIDES_SETTING_KEY, &stored, &stored_length);
    (void)stored_length;
    system_health_policy_t candidate;
    char *canonical = calloc(SYSTEM_HEALTH_OVERRIDE_JSON_MAX + 1U, 1U);
    char error[SYSTEM_HEALTH_POLICY_ERROR_LENGTH];
    error[0] = '\0';
    int build_result = canonical
        ? system_health_policy_build(&g_config.health,
                                     db_result == 0 ? stored : NULL,
                                     &candidate, canonical,
                                     SYSTEM_HEALTH_OVERRIDE_JSON_MAX + 1U,
                                     error)
        : -1;
    free(stored);

    if (db_result >= 0 && build_result == 0) {
        cJSON *overrides = cJSON_Parse(canonical);
        if (overrides) {
            cJSON_AddItemToObject(settings, "health_condition_overrides",
                                  overrides);
        }
        char *effective_json = calloc(65536U, 1U);
        if (effective_json &&
            system_health_policy_serialize(&candidate, effective_json,
                                           65536U) == 0) {
            cJSON *effective = cJSON_Parse(effective_json);
            if (effective) {
                cJSON_AddItemToObject(settings, "health_effective_policy",
                                      effective);
            }
        }
        free(effective_json);
    } else {
        log_error("Rejected persisted health policy; active policy unchanged: %s",
                  build_result == 0 ? "atomic replacement failed" : error);
        cJSON_AddNullToObject(settings, "health_condition_overrides");
    }
    free(canonical);
}

/**
 * @brief Background task for MQTT reinit after settings change.
 *
 * MQTT cleanup and reconnection can take several seconds due to timeouts,
 * so we run it in a detached thread (same pattern as go2rtc below).
 */
typedef struct {
    bool mqtt_now_enabled;  // Whether MQTT is enabled after the settings change
} mqtt_settings_task_t;

static void *mqtt_settings_worker(void *argument) {
    mqtt_settings_task_t *task = argument;
    if (!task) return NULL;

    log_set_thread_context("Settings", NULL);
    log_info("MQTT settings worker: reinitializing MQTT client...");

    // Prevent a durable publish from racing broker teardown. Any pending or
    // leased row remains recoverable in SQLite.
    mqtt_delivery_worker_shutdown();
    int rc = mqtt_reinit(&g_config);
    // cppcheck-suppress knownConditionTrueFalse
    if (rc != 0) {
        log_error("MQTT settings worker: reinit failed (rc=%d)", rc);
#ifdef ENABLE_MQTT
    } else if (mqtt_delivery_worker_start() != 0) {
        log_error("MQTT settings worker: delivery worker restart failed");
#endif
    } else {
        log_info("MQTT settings worker: reinit complete (mqtt_enabled=%s)",
                 g_config.mqtt_enabled ? "true" : "false");
    }

    free(task);
    return NULL;
}

/**
 * @brief Background task for go2rtc start/stop after settings change.
 *
 * The actual go2rtc start/stop involves multiple sleep() calls (5-15+ seconds)
 * so we run it in a detached thread to avoid blocking the API response.
 */
typedef struct {
    bool becoming_enabled;   // true = user enabled go2rtc, false = user disabled it
} go2rtc_settings_task_t;

static void go2rtc_settings_worker(go2rtc_settings_task_t *task) {
    if (!task) return;

    log_set_thread_context("Settings", NULL);
    stream_config_t *all_streams = calloc(g_config.max_streams, sizeof(stream_config_t));
    if (!all_streams) {
        log_error("go2rtc_settings_worker: out of memory");
        free(task);
        return;
    }
    int stream_count = get_all_stream_configs(all_streams, g_config.max_streams);

    if (!task->becoming_enabled) {
        // go2rtc is being DISABLED — stop health monitor, stop go2rtc, start native HLS
        log_info("go2rtc settings worker: disabling go2rtc...");

        go2rtc_lifecycle_guard_t lifecycle_guard;
        bool lifecycle_entered = go2rtc_lifecycle_begin(
            GO2RTC_LIFECYCLE_CLEANUP, false, true, &lifecycle_guard);
        if (!lifecycle_entered) {
            log_error("go2rtc settings worker: failed to enter lifecycle for disable");
            free(all_streams);
            free(task);
            return;
        }

        // Stop the health monitor first so it doesn't restart go2rtc
        go2rtc_integration_cleanup();

        if (go2rtc_process_is_running()) {
            // Stop HLS streams that were routed through go2rtc
            for (int i = 0; i < stream_count; i++) {
                if (all_streams[i].name[0] != '\0' && all_streams[i].enabled &&
                    all_streams[i].streaming_enabled) {
                    stop_hls_stream(all_streams[i].name);
                }
            }

            // Stop MP4 recordings that were using go2rtc RTSP URLs
            // They will be restarted below with direct camera URLs
            for (int i = 0; i < stream_count; i++) {
                if (all_streams[i].name[0] != '\0' && all_streams[i].enabled &&
                    all_streams[i].record) {
                    log_info("Stopping MP4 recording for %s before go2rtc shutdown", all_streams[i].name);
                    stop_mp4_recording(all_streams[i].name);
                }
            }

            if (!go2rtc_process_stop()) {
                log_warn("Failed to stop go2rtc process cleanly");
            }
            sleep(2);
        }

        // Fully reset the stream module (process manager + API client) so that
        // a subsequent re-enable gets a completely fresh go2rtc_stream_init().
        // Without this, the stream module remains "initialized" with potentially
        // stale state, and go2rtc_integration_full_start() skips the init step.
        go2rtc_stream_cleanup();

        if (lifecycle_entered) {
            go2rtc_lifecycle_end(&lifecycle_guard, true);
        }

        // Restart MP4 recordings with direct camera URLs (go2rtc is now disabled)
        for (int i = 0; i < stream_count; i++) {
            if (all_streams[i].name[0] != '\0' && all_streams[i].enabled &&
                all_streams[i].record) {
                log_info("Restarting MP4 recording for %s with direct camera URL", all_streams[i].name);
                if (start_mp4_recording(all_streams[i].name) != 0) {
                    log_warn("Failed to restart MP4 recording for stream %s", all_streams[i].name);
                }
            }
        }

        // Start native HLS threads
        for (int i = 0; i < stream_count; i++) {
            if (all_streams[i].name[0] != '\0' && all_streams[i].enabled &&
                all_streams[i].streaming_enabled) {
                if (start_hls_stream(all_streams[i].name) != 0) {
                    log_warn("Failed to start native HLS for stream %s", all_streams[i].name);
                }
            }
        }

        log_info("go2rtc settings worker: go2rtc disabled, native HLS and recordings restarted");
    } else {
        // go2rtc is being ENABLED (or config changed) — restart go2rtc
        log_info("go2rtc settings worker: enabling go2rtc...");

        // Stop any existing HLS threads first
        for (int i = 0; i < stream_count; i++) {
            if (all_streams[i].name[0] != '\0' && all_streams[i].enabled &&
                all_streams[i].streaming_enabled) {
                stop_hls_stream(all_streams[i].name);
            }
        }

        // Stop MP4 recordings so they can be restarted with go2rtc RTSP URLs
        for (int i = 0; i < stream_count; i++) {
            if (all_streams[i].name[0] != '\0' && all_streams[i].enabled &&
                all_streams[i].record) {
                log_info("Stopping MP4 recording for %s before go2rtc startup", all_streams[i].name);
                stop_mp4_recording(all_streams[i].name);
            }
        }

        // One serialized reconfigure operation handles both the already-running
        // and freshly-enabled cases. This keeps stop/start atomic with respect
        // to refresh workers and the health monitor.
        if (!go2rtc_integration_restart_process()) {
            log_error("Failed to start go2rtc integration");

            // go2rtc failed to start — restart recordings with direct URLs as fallback
            for (int i = 0; i < stream_count; i++) {
                if (all_streams[i].name[0] != '\0' && all_streams[i].enabled &&
                    all_streams[i].record) {
                    log_info("Restarting MP4 recording for %s with direct URL (go2rtc failed)", all_streams[i].name);
                    if (start_mp4_recording(all_streams[i].name) != 0) {
                        log_warn("Failed to restart MP4 recording for stream %s", all_streams[i].name);
                    }
                }
            }
        } else {
            // Restart MP4 recordings routed through go2rtc
            for (int i = 0; i < stream_count; i++) {
                if (all_streams[i].name[0] != '\0' && all_streams[i].enabled &&
                    all_streams[i].record) {
                    log_info("Restarting MP4 recording for %s via go2rtc", all_streams[i].name);
                    if (go2rtc_integration_start_recording(all_streams[i].name) != 0) {
                        log_warn("Failed to restart MP4 recording for stream %s via go2rtc", all_streams[i].name);
                    }
                }
            }

            // Start HLS streams routed through go2rtc
            for (int i = 0; i < stream_count; i++) {
                if (all_streams[i].name[0] != '\0' && all_streams[i].enabled &&
                    all_streams[i].streaming_enabled) {
                    if (stream_start_hls(all_streams[i].name) != 0) {
                        log_warn("Failed to start HLS for stream %s", all_streams[i].name);
                    }
                }
            }
            log_info("go2rtc settings worker: go2rtc enabled, streams and recordings restarted");
        }
    }

    free(all_streams);
    free(task);
}

/**
 * @brief Build a cJSON object describing a yaml_validation_result_t.
 *
 * Shape:
 *   {
 *     "valid": true|false,
 *     "libyaml_available": true|false,
 *     "error": { "line": N, "column": N, "message": "..." }?,  // when invalid
 *     "warnings": ["...", ...]                                   // always
 *   }
 *
 * Caller takes ownership of the returned object.  Returns NULL on OOM.
 */
static cJSON *go2rtc_validation_result_to_json(const yaml_validation_result_t *r) {
    cJSON *root = cJSON_CreateObject();
    if (!root) return NULL;

    /* `valid` is asserted ONLY for actual validation outcomes:
     *   r->valid == 1  → valid: true
     *   r->valid == 0  → valid: false (real failure, error{} populated)
     *   r->valid == -1 → valid: true (libyaml unavailable; we can't prove
     *                    invalid, so don't block the user). The
     *                    `libyaml_available: false` + `skipped` fields tell
     *                    the API consumer this was not a real check. */
    cJSON_AddBoolToObject(root, "valid", r->valid != 0);
    cJSON_AddBoolToObject(root, "libyaml_available", r->valid != -1);
    cJSON_AddBoolToObject(root, "skipped", r->valid == -1);

    if (r->valid == 0) {
        cJSON *err = cJSON_CreateObject();
        if (err) {
            cJSON_AddNumberToObject(err, "line", r->err_line);
            cJSON_AddNumberToObject(err, "column", r->err_column);
            cJSON_AddStringToObject(err, "message", r->err_message);
            cJSON_AddBoolToObject(err, "duplicate_keys", r->duplicate_keys != 0);
            cJSON_AddBoolToObject(err, "non_mapping_root", r->non_mapping_root != 0);
            cJSON_AddBoolToObject(err, "parse_error", r->parse_error != 0);
            cJSON_AddItemToObject(root, "error", err);
        }
    } else if (r->valid == -1) {
        /* Surface the skip reason in a dedicated object too, for callers
         * that want a structured message rather than just the boolean. */
        cJSON *skip_obj = cJSON_CreateObject();
        if (skip_obj) {
            cJSON_AddStringToObject(skip_obj, "message", r->err_message);
            cJSON_AddItemToObject(root, "skip_reason", skip_obj);
        }
    }

    cJSON *warnings = cJSON_CreateArray();
    if (!warnings) {
        /* Stable contract: every successful response carries warnings: [].
         * Treat a CreateArray failure as OOM so the caller can return 500
         * rather than silently shipping a result that's missing a field
         * the API documents as always-present. */
        cJSON_Delete(root);
        return NULL;
    }
    for (int i = 0; i < r->warning_count; i++) {
        cJSON_AddItemToArray(warnings,
            cJSON_CreateString(r->warnings[i]));
    }
    cJSON_AddItemToObject(root, "warnings", warnings);

    return root;
}

void handle_post_settings_go2rtc_validate(const http_request_t *req,
                                          http_response_t *res) {
    log_info("Handling POST /api/settings/go2rtc/validate request");

    if (!httpd_authorize_global_action(req, res, AUTHZ_SYSTEM_ADMIN)) {
        return;
    }

    /* Empty body or {"override":""} both mean "validate the empty document",
     * which is by definition valid. We only require valid JSON when a body
     * was actually sent — httpd_parse_json_body returns NULL for body_len==0,
     * which we want to treat as "validate empty" rather than 400. */
    cJSON *body = NULL;
    const char *src = "";
    size_t src_len = 0;
    if (req->body_len > 0) {
        body = httpd_parse_json_body(req);
        if (!body) {
            http_response_set_json_error(res, 400, "Invalid JSON in request body");
            return;
        }
        cJSON *override = cJSON_GetObjectItem(body, "override");
        if (override && cJSON_IsString(override) && override->valuestring) {
            src = override->valuestring;
            src_len = strlen(src);
        }
    }

    /* Same hard cap as the save path so the validator can't be used as a
     * denial-of-service vector via huge payloads. */
    if (src_len >= 65536) {
        cJSON_Delete(body);
        http_response_set_json_error(res, 413,
            "override exceeds 65535 byte limit");
        return;
    }

    yaml_validation_result_t r;
    yaml_validate_go2rtc_override(src, src_len, &r);

    cJSON *result = go2rtc_validation_result_to_json(&r);
    cJSON_Delete(body);
    if (!result) {
        http_response_set_json_error(res, 500, "Out of memory");
        return;
    }

    char *result_str = cJSON_PrintUnformatted(result);
    cJSON_Delete(result);
    if (!result_str) {
        http_response_set_json_error(res, 500, "Out of memory");
        return;
    }

    http_response_set_json(res, 200, result_str);
    free(result_str);
}

/**
 * @brief GET /api/client-config
 *
 * Browser playback needs a small runtime contract, but the full settings
 * document contains paths, network topology and integration configuration.
 * Keep this endpoint authenticated and intentionally limited to values that
 * are already observable through the viewer UI.
 */
// Settings every signed-in user may read; nothing sensitive.
static void send_client_config(http_response_t *res);

void handle_get_client_config(const http_request_t *req, http_response_t *res) {
    user_t user;
    if (!httpd_check_action_access(req, &user)) {
        http_response_set_json_error(res, 401, "Unauthorized");
        return;
    }
    send_client_config(res);
}

static void send_client_config(http_response_t *res) {
    cJSON *config = cJSON_CreateObject();
    if (!config) {
        http_response_set_json_error(res, 500, "Failed to create client config");
        return;
    }
    cJSON_AddBoolToObject(config, "go2rtc_enabled", g_config.go2rtc_enabled);
    cJSON_AddBoolToObject(config, "web_auth_enabled",
                          g_config.web_auth_enabled);
    cJSON_AddBoolToObject(config, "demo_mode", g_config.demo_mode);
    cJSON_AddBoolToObject(config, "audio_disabled", g_config.audio_disabled);
    cJSON_AddBoolToObject(config, "auto_disabled", g_config.auto_disabled);
    bool go2rtc_available = false;
    if (g_config.go2rtc_enabled) {
        int go2rtc_pid = -1;
        if (go2rtc_process_try_get_pid(&go2rtc_pid)) {
            go2rtc_available = go2rtc_pid > 0;
        } else {
            /*
             * A reload/start/stop currently owns the lifecycle guard.  API
             * workers must never wait behind it: the browser can keep using
             * its existing playback path while the transition completes.
             */
            go2rtc_available = true;
        }
    }
    cJSON_AddBoolToObject(config, "go2rtc_available", go2rtc_available);
    cJSON_AddNumberToObject(config, "go2rtc_api_port",
                            g_config.go2rtc_api_port);
    cJSON_AddStringToObject(config, "go2rtc_base_path", go2rtc_api_get_base_path());
    cJSON_AddBoolToObject(config, "webrtc_disabled", g_config.webrtc_disabled);
    cJSON_AddBoolToObject(config, "hls_disabled", g_config.hls_disabled);
    cJSON_AddBoolToObject(config, "mse_disabled", g_config.mse_disabled);
    cJSON_AddStringToObject(config, "default_playback_transport",
                            playback_transport_is_valid(g_config.default_playback_transport)
                                ? g_config.default_playback_transport : "auto");
    cJSON_AddBoolToObject(config, "go2rtc_force_native_hls",
                          g_config.go2rtc_force_native_hls);
    cJSON_AddNumberToObject(config, "webrtc_connection_timeout_ms",
                            g_config.webrtc_connection_timeout_ms);
    cJSON_AddNumberToObject(config, "webrtc_ice_recovery_timeout_ms",
                            g_config.webrtc_ice_recovery_timeout_ms);
    cJSON_AddBoolToObject(config, "generate_thumbnails",
                          g_config.generate_thumbnails);
    cJSON_AddNumberToObject(config, "thumbnails_per_recording",
                            g_config.thumbnails_per_recording);
    // Most cameras on one Live View layout (read by the live view of every user)
    cJSON_AddNumberToObject(config, "live_layout_max_items",
                            g_config.live_layout_max_items);
    // The camera form shows the inherited retention, and schedule hours are in
    // the recorder's clock, not the browser's.
    cJSON_AddNumberToObject(config, "retention_days",
                            effective_retention_days(RETENTION_INHERIT, g_config.retention_days));
    time_t now = time(NULL);
    struct tm local;
    char abbreviation[16] = "";
    const char *zone = getenv("TZ");
    if (localtime_r(&now, &local)) {
        strftime(abbreviation, sizeof(abbreviation), "%Z", &local);
        cJSON_AddNumberToObject(config, "recorder_utc_offset_minutes", (double)local.tm_gmtoff / 60);
    }
    if (zone && *zone == ':') zone++;
    cJSON_AddStringToObject(config, "recorder_timezone",
                            zone && *zone && *zone != '/' ? zone : abbreviation);
    char *json = cJSON_PrintUnformatted(config);
    cJSON_Delete(config);
    if (!json) {
        http_response_set_json_error(res, 500, "Failed to serialize client config");
        return;
    }
    http_response_set_json(res, 200, json);
    free(json);
}

/**
 * @brief Direct handler for GET /api/settings
 */
void handle_get_settings(const http_request_t *req, http_response_t *res) {
    log_info("Handling GET /api/settings request");

    // The Oneberry web UI reads /api/settings on pages every user opens (live
    // view, header, recordings). Full settings stay admin-only as upstream
    // made them; other signed-in users get the non-sensitive client config
    // (the same fields as GET /api/client-config) instead of a 403.
    {
        user_t reader;
        authorization_evaluation_t admin_evaluation = {0};
        memset(&reader, 0, sizeof(reader));
        if (!httpd_check_action_access(req, &reader)) {
            http_response_set_json_error(res, 401, "Unauthorized");
            return;
        }
        if (authorization_evaluate(&reader, AUTHZ_SYSTEM_ADMIN, NULL,
                                   &admin_evaluation) != 0) {
            http_response_set_json_error(res, 500, "Failed to evaluate authorization");
            return;
        }
        if (admin_evaluation.decision != AUTHZ_DECISION_ALLOW) {
            send_client_config(res);
            return;
        }
    }

    if (!httpd_authorize_global_action(req, res, AUTHZ_SYSTEM_ADMIN)) return;

    // Get global configuration
    // Create JSON object
    cJSON *settings = cJSON_CreateObject();
    if (!settings) {
        log_error("Failed to create settings JSON object");
        http_response_set_json_error(res, 500, "Failed to create settings JSON");
        return;
    }
    
    // Add settings properties
    cJSON_AddNumberToObject(settings, "web_thread_pool_size", g_config.web_thread_pool_size);
    cJSON_AddNumberToObject(settings, "web_port", g_config.web_port);
    cJSON_AddStringToObject(settings, "web_bind_ip", g_config.web_bind_ip);
    cJSON_AddStringToObject(settings, "web_root", g_config.web_root);
    cJSON_AddBoolToObject(settings, "web_auth_enabled", g_config.web_auth_enabled);
    cJSON_AddBoolToObject(settings, "demo_mode", g_config.demo_mode);
    // Note: web_username and web_password removed - user management is now fully database-based
    cJSON_AddBoolToObject(settings, "audio_disabled",  g_config.audio_disabled);
    cJSON_AddBoolToObject(settings, "auto_disabled",   g_config.auto_disabled);
    cJSON_AddBoolToObject(settings, "webrtc_disabled", g_config.webrtc_disabled);
    cJSON_AddBoolToObject(settings, "hls_disabled",    g_config.hls_disabled);
    cJSON_AddBoolToObject(settings, "mse_disabled",    g_config.mse_disabled);
    add_health_settings_json(settings);
    
    cJSON_AddStringToObject(settings, "storage_path", g_config.storage_path);
    cJSON_AddStringToObject(settings, "storage_path_hls", g_config.storage_path_hls);
    add_quota_bytes(settings, g_config.max_storage_size);
    cJSON_AddNumberToObject(settings, "segment_duration", g_config.recording_segment_seconds);
    cJSON_AddNumberToObject(settings, "retention_days", g_config.retention_days);
    {
        char lpr_retention[32] = {0};
        int days = 30;
        if (db_get_system_setting("lpr_retention_days", lpr_retention,
                                  sizeof(lpr_retention)) == 0) {
            char *end = NULL;
            long parsed = strtol(lpr_retention, &end, 10);
            if (end != lpr_retention && *end == '\0' && parsed >= 1 &&
                parsed <= 36500) {
                days = (int)parsed;
            }
        }
        cJSON_AddNumberToObject(settings, "lpr_retention_days", days);
    }
    cJSON_AddBoolToObject(settings, "auto_delete_oldest", g_config.auto_delete_oldest);
    cJSON_AddBoolToObject(settings, "mp4_faststart", config_get_mp4_faststart(&g_config));
    cJSON_AddNumberToObject(settings, "storage_min_free_pct", g_config.storage_min_free_pct);
    cJSON_AddNumberToObject(settings, "storage_pressure_warning_pct", g_config.storage_pressure_warning_pct);
    cJSON_AddNumberToObject(settings, "storage_pressure_critical_pct", g_config.storage_pressure_critical_pct);
    cJSON_AddNumberToObject(settings, "storage_pressure_emergency_pct", g_config.storage_pressure_emergency_pct);
    cJSON_AddBoolToObject(settings, "generate_thumbnails", g_config.generate_thumbnails);
    cJSON_AddNumberToObject(settings, "thumbnails_per_recording", g_config.thumbnails_per_recording);
    cJSON_AddStringToObject(settings, "mp4_directory_format", g_config.mp4_directory_format);
    cJSON_AddNumberToObject(settings, "max_streams", g_config.max_streams);
    cJSON_AddNumberToObject(settings, "max_streams_ceiling", MAX_STREAMS);
    cJSON_AddStringToObject(settings, "log_file", g_config.log_file);
    cJSON_AddNumberToObject(settings, "log_level", g_config.log_level);
    cJSON_AddStringToObject(settings, "pid_file", g_config.pid_file);
    cJSON_AddStringToObject(settings, "db_path", g_config.db_path);
    cJSON_AddNumberToObject(settings, "db_backup_interval_minutes", g_config.db_backup_interval_minutes);
    cJSON_AddNumberToObject(settings, "db_backup_retention_count", g_config.db_backup_retention_count);
    cJSON_AddStringToObject(settings, "db_post_backup_script", g_config.db_post_backup_script);
    cJSON_AddStringToObject(settings, "db_backup_verify",
                            g_config.db_backup_verify == DB_BACKUP_VERIFY_OFF ? "off" :
                            g_config.db_backup_verify == DB_BACKUP_VERIFY_QUICK ? "quick" : "full");
    cJSON_AddStringToObject(settings, "models_path", g_config.models_path);
    cJSON_AddNumberToObject(settings, "buffer_size", g_config.buffer_size);
    cJSON_AddBoolToObject(settings, "use_swap", g_config.use_swap);
    cJSON_AddNumberToObject(settings, "swap_size", (double)g_config.swap_size / (double)(1024ULL * 1024ULL)); // Convert bytes to MB

    // Syslog settings
    cJSON_AddBoolToObject(settings, "syslog_enabled", g_config.syslog_enabled);
    cJSON_AddStringToObject(settings, "syslog_ident", g_config.syslog_ident);
    // Convert facility number to name for the API
    {
        const char *facility_name;
        switch (g_config.syslog_facility) {
            case LOG_USER: facility_name = "LOG_USER"; break;
            case LOG_DAEMON: facility_name = "LOG_DAEMON"; break;
            case LOG_LOCAL0: facility_name = "LOG_LOCAL0"; break;
            case LOG_LOCAL1: facility_name = "LOG_LOCAL1"; break;
            case LOG_LOCAL2: facility_name = "LOG_LOCAL2"; break;
            case LOG_LOCAL3: facility_name = "LOG_LOCAL3"; break;
            case LOG_LOCAL4: facility_name = "LOG_LOCAL4"; break;
            case LOG_LOCAL5: facility_name = "LOG_LOCAL5"; break;
            case LOG_LOCAL6: facility_name = "LOG_LOCAL6"; break;
            case LOG_LOCAL7: facility_name = "LOG_LOCAL7"; break;
            default: facility_name = "LOG_USER"; break;
        }
        cJSON_AddStringToObject(settings, "syslog_facility", facility_name);
    }

    // API detection settings
    cJSON_AddStringToObject(settings, "api_detection_url", g_config.api_detection_url);
    cJSON_AddStringToObject(settings, "api_detection_backend", g_config.api_detection_backend);
    cJSON_AddStringToObject(settings, "api_detection_format", g_config.api_detection_format);
    cJSON_AddStringToObject(settings, "api_detection_detector_name", g_config.api_detection_detector_name);

    // Detection defaults
    cJSON_AddNumberToObject(settings, "default_detection_threshold", g_config.default_detection_threshold);
    cJSON_AddNumberToObject(settings, "pre_detection_buffer", g_config.default_pre_detection_buffer);
    cJSON_AddNumberToObject(settings, "post_detection_buffer", g_config.default_post_detection_buffer);
    cJSON_AddStringToObject(settings, "default_playback_transport",
                            playback_transport_is_valid(g_config.default_playback_transport)
                                ? g_config.default_playback_transport : "auto");
    cJSON_AddNumberToObject(settings, "detection_grace_period", g_config.detection_grace_period);

    // In-process LiteRT detection engine settings
    cJSON_AddBoolToObject(settings,   "detection_engine_enabled",  g_config.detection_engine.enabled);
    cJSON_AddNumberToObject(settings, "detection_engine_threads",  g_config.detection_engine.num_threads);
    cJSON_AddStringToObject(settings, "detection_engine_delegate", g_config.detection_engine.delegate);

    // Auth timeout
    cJSON_AddNumberToObject(settings, "auth_timeout_hours", g_config.auth_timeout_hours);
    cJSON_AddNumberToObject(settings, "auth_absolute_timeout_hours", g_config.auth_absolute_timeout_hours);
    cJSON_AddNumberToObject(settings, "trusted_device_days", g_config.trusted_device_days);
    cJSON_AddStringToObject(settings, "trusted_proxy_cidrs", g_config.trusted_proxy_cidrs);

    // Security settings
    cJSON_AddBoolToObject(settings, "force_mfa_on_login", g_config.force_mfa_on_login);
    cJSON_AddBoolToObject(settings, "login_rate_limit_enabled", g_config.login_rate_limit_enabled);
    cJSON_AddNumberToObject(settings, "login_rate_limit_max_attempts", g_config.login_rate_limit_max_attempts);
    cJSON_AddNumberToObject(settings, "login_rate_limit_window_seconds", g_config.login_rate_limit_window_seconds);

    // go2rtc settings
    cJSON_AddBoolToObject(settings, "go2rtc_enabled", g_config.go2rtc_enabled);
    cJSON_AddStringToObject(settings, "go2rtc_binary_path", g_config.go2rtc_binary_path);
    cJSON_AddStringToObject(settings, "go2rtc_config_dir", g_config.go2rtc_config_dir);
    cJSON_AddNumberToObject(settings, "go2rtc_api_port", g_config.go2rtc_api_port);
    cJSON_AddStringToObject(settings, "go2rtc_base_path", go2rtc_api_get_base_path());
    cJSON_AddNumberToObject(settings, "go2rtc_rtsp_port", g_config.go2rtc_rtsp_port);
    cJSON_AddBoolToObject(settings, "go2rtc_webrtc_enabled", g_config.go2rtc_webrtc_enabled);
    cJSON_AddNumberToObject(settings, "go2rtc_webrtc_listen_port", g_config.go2rtc_webrtc_listen_port);
    cJSON_AddBoolToObject(settings, "go2rtc_stun_enabled", g_config.go2rtc_stun_enabled);
    cJSON_AddStringToObject(settings, "go2rtc_stun_server", g_config.go2rtc_stun_server);
    cJSON_AddStringToObject(settings, "go2rtc_external_ip", g_config.go2rtc_external_ip);
    cJSON_AddStringToObject(settings, "go2rtc_ice_servers", g_config.go2rtc_ice_servers);
    cJSON_AddNumberToObject(settings, "webrtc_connection_timeout_ms", g_config.webrtc_connection_timeout_ms);
    cJSON_AddNumberToObject(settings, "webrtc_ice_recovery_timeout_ms", g_config.webrtc_ice_recovery_timeout_ms);
    cJSON_AddBoolToObject(settings, "go2rtc_force_native_hls", g_config.go2rtc_force_native_hls);

    // go2rtc global config override (stored in system_settings table).
    // Value can be up to ~64 KB (ffmpeg templates, HomeKit blocks, etc.), so
    // read it into a heap buffer rather than a large stack array — on musl
    // libuv worker threads the default stack is only 128 KB.
    {
        char *go2rtc_config_override_buf = NULL;
        size_t go2rtc_config_override_len = 0;
        int rc_override = db_get_system_setting_alloc("go2rtc_config_override",
                                                      &go2rtc_config_override_buf,
                                                      &go2rtc_config_override_len);
        if (rc_override == 0 && go2rtc_config_override_buf) {
            cJSON_AddStringToObject(settings, "go2rtc_config_override", go2rtc_config_override_buf);
        } else {
            cJSON_AddStringToObject(settings, "go2rtc_config_override", "");
        }
        (void)go2rtc_config_override_len; /* length only needed for potential future logging */
        free(go2rtc_config_override_buf); /* free(NULL) is well-defined */
    }

    /* T4b/T14 — quarantine surface so the UI can render an inline banner.
     * `go2rtc_config_override_disabled_reason` is set by the runtime
     * crash-loop guard (T4b) and the upgrade-validator (T14); presence is
     * the signal.  `go2rtc_config_override_quarantined` carries the
     * pre-upgrade value the user may want to copy back after fixing it. */
    {
        char *reason = NULL;
        size_t reason_len = 0;
        int rc = db_get_system_setting_alloc(
            "go2rtc_config_override_disabled_reason", &reason, &reason_len);
        if (rc == 0 && reason && reason_len > 0) {
            cJSON_AddStringToObject(settings,
                "go2rtc_config_override_disabled_reason", reason);
        } else {
            cJSON_AddStringToObject(settings,
                "go2rtc_config_override_disabled_reason", "");
        }
        free(reason);

        char *quar = NULL;
        size_t quar_len = 0;
        rc = db_get_system_setting_alloc(
            "go2rtc_config_override_quarantined", &quar, &quar_len);
        if (rc == 0 && quar && quar_len > 0) {
            cJSON_AddStringToObject(settings,
                "go2rtc_config_override_quarantined", quar);
        } else {
            cJSON_AddStringToObject(settings,
                "go2rtc_config_override_quarantined", "");
        }
        free(quar);
    }

    // MQTT settings
    cJSON_AddBoolToObject(settings, "mqtt_enabled", g_config.mqtt_enabled);
    cJSON_AddStringToObject(settings, "mqtt_broker_host", g_config.mqtt_broker_host);
    cJSON_AddNumberToObject(settings, "mqtt_broker_port", g_config.mqtt_broker_port);
    cJSON_AddStringToObject(settings, "mqtt_username", g_config.mqtt_username);
    // Don't include the password for security reasons
    cJSON_AddStringToObject(settings, "mqtt_password", g_config.mqtt_password[0] ? "********" : "");
    cJSON_AddStringToObject(settings, "mqtt_client_id", g_config.mqtt_client_id);
    cJSON_AddStringToObject(settings, "mqtt_topic_prefix", g_config.mqtt_topic_prefix);
    cJSON_AddBoolToObject(settings, "mqtt_tls_enabled", g_config.mqtt_tls_enabled);
    cJSON_AddNumberToObject(settings, "mqtt_keepalive", g_config.mqtt_keepalive);
    cJSON_AddNumberToObject(settings, "mqtt_qos", g_config.mqtt_qos);
    cJSON_AddBoolToObject(settings, "mqtt_retain", g_config.mqtt_retain);

    // Home Assistant MQTT auto-discovery settings
    cJSON_AddBoolToObject(settings, "mqtt_ha_discovery", g_config.mqtt_ha_discovery);
    cJSON_AddStringToObject(settings, "mqtt_ha_discovery_prefix", g_config.mqtt_ha_discovery_prefix);
    cJSON_AddNumberToObject(settings, "mqtt_ha_snapshot_interval", g_config.mqtt_ha_snapshot_interval);

    // TURN server settings for WebRTC relay
    cJSON_AddBoolToObject(settings, "turn_enabled", g_config.turn_enabled);
    cJSON_AddStringToObject(settings, "turn_server_url", g_config.turn_server_url);
    cJSON_AddStringToObject(settings, "turn_username", g_config.turn_username);
    // Don't include the password for security reasons
    cJSON_AddStringToObject(settings, "turn_password", g_config.turn_password[0] ? "********" : "");

    // ONVIF discovery settings
    cJSON_AddBoolToObject(settings, "onvif_discovery_enabled", g_config.onvif_discovery_enabled);
    cJSON_AddNumberToObject(settings, "onvif_discovery_interval", g_config.onvif_discovery_interval);
    cJSON_AddStringToObject(settings, "onvif_discovery_network", g_config.onvif_discovery_network);
    cJSON_AddStringToObject(settings, "onvif_discovery_ignored", g_config.onvif_discovery_ignored);
    cJSON_AddNumberToObject(settings, "live_layout_max_items", g_config.live_layout_max_items);

    // Convert to string
    char *json_str = cJSON_PrintUnformatted(settings);
    if (!json_str) {
        log_error("Failed to convert settings JSON to string");
        cJSON_Delete(settings);
        http_response_set_json_error(res, 500, "Failed to convert settings JSON to string");
        return;
    }
    
    // Send response
    http_response_set_json(res, 200, json_str);
    
    // Clean up
    free(json_str);
    cJSON_Delete(settings);
    
    log_info("Successfully handled GET /api/settings request");
}

const char *recording_path_problem(const char *path, int reserve_pct, int segment_seconds) {
    char canonical[PATH_MAX];
    if (!is_safe_storage_path(path) || strlen(path) >= MAX_PATH_LENGTH) return "invalid";
    if (!realpath(path, canonical)) return "not_found";
    return strcmp(canonical, path) ? "invalid" :
           recording_volume_check(path, reserve_pct, segment_seconds);
}

static const char *recording_path_message(const char *problem) {
    if (!strcmp(problem, "invalid"))
        return "Recording location must be an absolute path without links, quotes or shell characters";
    if (!strcmp(problem, "not_found")) return "Recording location does not exist on the server";
    if (!strcmp(problem, "not_writable")) return "Recording location is not writable";
    if (!strcmp(problem, "wrong_volume")) return "Recording location is not on the expected drive";
    return "Recording location does not have enough free space";
}

// Checked before anything is applied. The warning must come before the pause.
static const char *free_space_limits_error(const cJSON *settings) {
    const char *names[] = {"storage_min_free_pct", "storage_pressure_warning_pct",
                           "storage_pressure_critical_pct", "storage_pressure_emergency_pct"};
    double current[] = {g_config.storage_min_free_pct, g_config.storage_pressure_warning_pct,
                        g_config.storage_pressure_critical_pct, g_config.storage_pressure_emergency_pct};
    bool changed = false;
    int thresholds = 0;
    for (int i = 0; i < 4; i++) {
        const cJSON *item = cJSON_GetObjectItem(settings, names[i]);
        if (!item) continue;
        if (!cJSON_IsNumber(item) || !isfinite(item->valuedouble))
            return "Free space limits must be numbers";
        changed |= item->valuedouble != current[i];
        current[i] = item->valuedouble;
        thresholds += i > 0;
    }
    if (!changed) return NULL;
    if (thresholds && thresholds < 3)
        return "Send the warning, critical and emergency free space thresholds together";
    if (current[0] != floor(current[0]) || current[0] < 0 || current[0] > 90)
        return "storage_min_free_pct must be a whole number from 0 to 90";
    if (current[1] > 100 || current[1] <= current[0])
        return "The low space warning must be above the free space reserve and at most 100";
    if (current[3] <= 0 || current[2] <= current[3] || current[1] <= current[2])
        return "Free space thresholds must satisfy 0 < emergency < critical < warning";
    return NULL;
}

// Serialize validation, persistence and activation of settings changes.
static void apply_settings(const http_request_t *req, http_response_t *res);

void handle_post_settings(const http_request_t *req, http_response_t *res) {
    static pthread_mutex_t settings_lock = PTHREAD_MUTEX_INITIALIZER;
    pthread_mutex_lock(&settings_lock);
    apply_settings(req, res);
    pthread_mutex_unlock(&settings_lock);
}

static void apply_settings(const http_request_t *req, http_response_t *res) {
    log_info("Handling POST /api/settings request");

    // Check if user has admin privileges to modify settings
    if (!httpd_authorize_global_action(req, res, AUTHZ_SYSTEM_ADMIN)) {
        return;  // Error response already sent
    }

    // Parse JSON from request body
    cJSON *settings = httpd_parse_json_body(req);
    if (!settings) {
        log_error("Failed to parse settings JSON from request body");
        http_response_set_json_error(res, 400, "Invalid JSON in request body");
        return;
    }

    // Preflight: reject an unknown api_detection_format before any setting is
    // applied, so a bad request cannot leave g_config partially updated.
    {
        const cJSON *format = cJSON_GetObjectItem(settings, "api_detection_format");
        api_detection_format_t parsed_format;
        if (format && cJSON_IsString(format) &&
            !api_detection_format_parse(format->valuestring, &parsed_format)) {
            log_warn("Rejected invalid api_detection_format setting");
            cJSON_Delete(settings);
            http_response_set_json_error(res, 400, "Invalid api_detection_format: expected light-object-detect or doods2");
            return;
        }
    }

    int new_days = g_config.retention_days;
    uint64_t new_bytes = g_config.max_storage_size;
    int new_seconds = g_config.recording_segment_seconds;
    if (!parse_recording_policy(settings, &new_days, &new_bytes, &new_seconds)) {
        cJSON_Delete(settings);
        http_response_set_json_error(res, 400, "Expected integer retention_days (0-365), segment_duration (60-3600) and unsigned decimal string max_storage_bytes");
        return;
    }

    if (!retention_confirmed(settings,
            effective_retention_days(RETENTION_INHERIT, g_config.retention_days), new_days)) {
        cJSON_Delete(settings);
        http_response_set_json_error(res, 409, RETENTION_UNCONFIRMED);
        return;
    }
    const char *limits_error = free_space_limits_error(settings);
    if (limits_error) {
        cJSON_Delete(settings);
        http_response_set_json_error(res, 400, limits_error);
        return;
    }

    const cJSON *storage_path = cJSON_GetObjectItem(settings, "storage_path");
    bool switch_root = storage_path && (!cJSON_IsString(storage_path) ||
        strcmp(storage_path->valuestring, g_config.storage_path));
    char prior_root[MAX_PATH_LENGTH], prior_mp4[MAX_PATH_LENGTH];
    safe_strcpy(prior_root, g_config.storage_path, sizeof(prior_root), 0);
    safe_strcpy(prior_mp4, g_config.mp4_storage_path, sizeof(prior_mp4), 0);
    if (switch_root) {
        const cJSON *reserve = cJSON_GetObjectItem(settings, "storage_min_free_pct");
        const char *problem = recording_path_problem(cJSON_GetStringValue(storage_path),
            reserve ? reserve->valueint : g_config.storage_min_free_pct, new_seconds);
        if (problem) {
            cJSON_Delete(settings);
            http_response_set_json_error(res, 400, recording_path_message(problem));
            return;
        }
    }
    bool settings_changed = switch_root;
    bool restart_required = false;
    bool web_thread_pool_restart_required = false;
    bool storage_manager_changed = false;
    bool go2rtc_config_changed = false;  // Track if go2rtc-related settings changed
    bool go2rtc_becoming_enabled = false;  // Track transition direction
    bool mqtt_config_changed = false;     // Track if MQTT-related settings changed

    const uint64_t old_max_storage_size = g_config.max_storage_size;
    const int old_retention_days = g_config.retention_days;

    // Snapshot current MQTT settings before parsing new values
    bool old_mqtt_enabled = g_config.mqtt_enabled;
    char old_mqtt_broker_host[256];
    safe_strcpy(old_mqtt_broker_host, g_config.mqtt_broker_host, sizeof(old_mqtt_broker_host), 0);
    int old_mqtt_broker_port = g_config.mqtt_broker_port;
    char old_mqtt_username[128];
    safe_strcpy(old_mqtt_username, g_config.mqtt_username, sizeof(old_mqtt_username), 0);
    char old_mqtt_password[128];
    safe_strcpy(old_mqtt_password, g_config.mqtt_password, sizeof(old_mqtt_password), 0);
    char old_mqtt_client_id[128];
    safe_strcpy(old_mqtt_client_id, g_config.mqtt_client_id, sizeof(old_mqtt_client_id), 0);
    char old_mqtt_topic_prefix[256];
    safe_strcpy(old_mqtt_topic_prefix, g_config.mqtt_topic_prefix, sizeof(old_mqtt_topic_prefix), 0);
    bool old_mqtt_tls_enabled = g_config.mqtt_tls_enabled;
    int old_mqtt_keepalive = g_config.mqtt_keepalive;
    int old_mqtt_qos = g_config.mqtt_qos;
    bool old_mqtt_retain = g_config.mqtt_retain;
    bool old_mqtt_ha_discovery = g_config.mqtt_ha_discovery;
    char old_mqtt_ha_discovery_prefix[128];
    safe_strcpy(old_mqtt_ha_discovery_prefix, g_config.mqtt_ha_discovery_prefix, sizeof(old_mqtt_ha_discovery_prefix), 0);
    int old_mqtt_ha_snapshot_interval = g_config.mqtt_ha_snapshot_interval;

    // Web thread pool size (requires restart; stored in config only)
    cJSON *web_thread_pool_size_j = cJSON_GetObjectItem(settings, "web_thread_pool_size");
    if (web_thread_pool_size_j && cJSON_IsNumber(web_thread_pool_size_j)) {
        int v = web_thread_pool_size_j->valueint;
        if (v < 2)   v = 2;
        if (v > 128) v = 128;
        if (v != g_config.web_thread_pool_size) {
            g_config.web_thread_pool_size = v;
            settings_changed = true;
            restart_required = true;
            web_thread_pool_restart_required = true;
            log_info("Updated web_thread_pool_size: %d (restart required)", v);
        }
    }

    // Web port
    cJSON *web_port = cJSON_GetObjectItem(settings, "web_port");
    if (web_port && cJSON_IsNumber(web_port)) {
        g_config.web_port = web_port->valueint;
        settings_changed = true;
        log_info("Updated web_port: %d", g_config.web_port);
    }

    // Web bind address
    cJSON *web_bind_ip = cJSON_GetObjectItem(settings, "web_bind_ip");
    if (web_bind_ip && cJSON_IsString(web_bind_ip)) {
        const char *new_bind_ip = web_bind_ip->valuestring;
        bool bind_ip_empty = (new_bind_ip == NULL);

        if (!bind_ip_empty) {
            while (isspace((unsigned char)*new_bind_ip)) {
                new_bind_ip++;
            }
            bind_ip_empty = (*new_bind_ip == '\0');
        }

        if (bind_ip_empty) {
            log_warn("Rejected empty web_bind_ip update");
        } else if (strcmp(g_config.web_bind_ip, new_bind_ip) != 0) {
            safe_strcpy(g_config.web_bind_ip, new_bind_ip, sizeof(g_config.web_bind_ip), 0);
            settings_changed = true;
            restart_required = true;
            log_info("Updated web_bind_ip: %s (restart required)", g_config.web_bind_ip);
        }
    }

    // Web root
    cJSON *web_root = cJSON_GetObjectItem(settings, "web_root");
    if (web_root && cJSON_IsString(web_root)) {
        safe_strcpy(g_config.web_root, web_root->valuestring, sizeof(g_config.web_root), 0);
        settings_changed = true;
        log_info("Updated web_root: %s", g_config.web_root);
    }

    // Web auth enabled
    cJSON *web_auth_enabled = cJSON_GetObjectItem(settings, "web_auth_enabled");
    if (web_auth_enabled && cJSON_IsBool(web_auth_enabled)) {
        g_config.web_auth_enabled = cJSON_IsTrue(web_auth_enabled);
        settings_changed = true;
        log_info("Updated web_auth_enabled: %s", g_config.web_auth_enabled ? "true" : "false");
    }

    // Demo mode
    cJSON *demo_mode = cJSON_GetObjectItem(settings, "demo_mode");
    if (demo_mode && cJSON_IsBool(demo_mode)) {
        g_config.demo_mode = cJSON_IsTrue(demo_mode);
        settings_changed = true;
        log_info("Updated demo_mode: %s", g_config.demo_mode ? "true" : "false");
    }

    // Note: web_username and web_password settings removed - user management is now fully database-based

    // Instance-wide audio compliance policy. When go2rtc is active, restart
    // its media workers so every registered source is rebuilt video-only.
    cJSON *audio_disabled = cJSON_GetObjectItem(settings, "audio_disabled");
    if (audio_disabled && cJSON_IsBool(audio_disabled)) {
        bool new_audio_disabled = cJSON_IsTrue(audio_disabled);
        if (new_audio_disabled != g_config.audio_disabled) {
            g_config.audio_disabled = new_audio_disabled;
            settings_changed = true;
            if (g_config.go2rtc_enabled) {
                go2rtc_config_changed = true;
                go2rtc_becoming_enabled = true;
            }
            log_info("Updated audio_disabled: %s%s",
                     g_config.audio_disabled ? "true" : "false",
                     g_config.go2rtc_enabled ? "; restarting go2rtc media workers" : "");
        }
    }

    // Dashboard view methods (#397) — Auto / WebRTC / HLS / MSE can be
    // individually disabled. Auto is a selection policy rather than a media
    // transport, so at least one of the three concrete transports must remain.
    cJSON *auto_disabled   = cJSON_GetObjectItem(settings, "auto_disabled");
    cJSON *webrtc_disabled = cJSON_GetObjectItem(settings, "webrtc_disabled");
    cJSON *hls_disabled    = cJSON_GetObjectItem(settings, "hls_disabled");
    cJSON *mse_disabled    = cJSON_GetObjectItem(settings, "mse_disabled");
    {
        bool new_webrtc_disabled = (webrtc_disabled && cJSON_IsBool(webrtc_disabled))
            ? cJSON_IsTrue(webrtc_disabled) : g_config.webrtc_disabled;
        bool new_hls_disabled    = (hls_disabled && cJSON_IsBool(hls_disabled))
            ? cJSON_IsTrue(hls_disabled)    : g_config.hls_disabled;
        bool new_mse_disabled    = (mse_disabled && cJSON_IsBool(mse_disabled))
            ? cJSON_IsTrue(mse_disabled)    : g_config.mse_disabled;

        if (new_webrtc_disabled && new_hls_disabled && new_mse_disabled) {
            log_warn("Rejected settings: all three concrete playback transports disabled");
            cJSON_Delete(settings);
            http_response_set_json_error(res, 400,
                "At least one dashboard view method (WebRTC, HLS, or MSE) must remain enabled");
            return;
        }
    }

    if (auto_disabled && cJSON_IsBool(auto_disabled)) {
        g_config.auto_disabled = cJSON_IsTrue(auto_disabled);
        settings_changed = true;
        log_info("Updated auto_disabled: %s", g_config.auto_disabled ? "true" : "false");
    }

    if (webrtc_disabled && cJSON_IsBool(webrtc_disabled)) {
        bool old_webrtc_disabled = g_config.webrtc_disabled;
        g_config.webrtc_disabled = cJSON_IsTrue(webrtc_disabled);
        settings_changed = true;
        log_info("Updated webrtc_disabled: %s", g_config.webrtc_disabled ? "true" : "false");

        // If webrtc_disabled changed, we need to restart go2rtc so its
        // generated config reflects the new WebRTC state.  HLS/MSE don't
        // change go2rtc's config — they're UI-side view toggles only.
        if (old_webrtc_disabled != g_config.webrtc_disabled) {
            go2rtc_config_changed = true;
            go2rtc_becoming_enabled = g_config.go2rtc_enabled;  // restart, not a toggle
            log_info("WebRTC disabled setting changed, will restart go2rtc");
        }
    }

    if (hls_disabled && cJSON_IsBool(hls_disabled)) {
        g_config.hls_disabled = cJSON_IsTrue(hls_disabled);
        settings_changed = true;
        log_info("Updated hls_disabled: %s", g_config.hls_disabled ? "true" : "false");
    }

    if (mse_disabled && cJSON_IsBool(mse_disabled)) {
        g_config.mse_disabled = cJSON_IsTrue(mse_disabled);
        settings_changed = true;
        log_info("Updated mse_disabled: %s", g_config.mse_disabled ? "true" : "false");
    }

    // Auth timeout hours
    cJSON *auth_timeout_hours = cJSON_GetObjectItem(settings, "auth_timeout_hours");
    if (auth_timeout_hours && cJSON_IsNumber(auth_timeout_hours)) {
        int value = auth_timeout_hours->valueint;
        if (value < 1) value = 1; // Minimum 1 hour
        g_config.auth_timeout_hours = value;
        settings_changed = true;
        log_info("Updated auth_timeout_hours: %d", g_config.auth_timeout_hours);
    }

    cJSON *auth_absolute_timeout_hours = cJSON_GetObjectItem(settings, "auth_absolute_timeout_hours");
    if (auth_absolute_timeout_hours && cJSON_IsNumber(auth_absolute_timeout_hours)) {
        int value = auth_absolute_timeout_hours->valueint;
        if (value < 1) value = 1;
        g_config.auth_absolute_timeout_hours = value;
        settings_changed = true;
        log_info("Updated auth_absolute_timeout_hours: %d", g_config.auth_absolute_timeout_hours);
    }

    cJSON *trusted_device_days = cJSON_GetObjectItem(settings, "trusted_device_days");
    if (trusted_device_days && cJSON_IsNumber(trusted_device_days)) {
        int value = trusted_device_days->valueint;
        if (value < 0) value = 0;
        g_config.trusted_device_days = value;
        settings_changed = true;
        log_info("Updated trusted_device_days: %d", g_config.trusted_device_days);
    }

    cJSON *trusted_proxy_cidrs = cJSON_GetObjectItem(settings, "trusted_proxy_cidrs");
    if (trusted_proxy_cidrs && cJSON_IsString(trusted_proxy_cidrs)) {
        if (db_auth_validate_allowed_login_cidrs(trusted_proxy_cidrs->valuestring) != 0) {
            log_warn("Rejected invalid trusted_proxy_cidrs setting");
            cJSON_Delete(settings);
            http_response_set_json_error(res, 400, "Invalid trusted_proxy_cidrs: expected comma- or newline-separated IPv4/IPv6 CIDRs");
            return;
        }
        safe_strcpy(g_config.trusted_proxy_cidrs, trusted_proxy_cidrs->valuestring,
                sizeof(g_config.trusted_proxy_cidrs), 0);
        settings_changed = true;
        log_info("Updated trusted_proxy_cidrs");
    }

    if (g_config.auth_absolute_timeout_hours < g_config.auth_timeout_hours) {
        g_config.auth_absolute_timeout_hours = g_config.auth_timeout_hours;
    }

    // Force MFA on login
    cJSON *force_mfa_on_login = cJSON_GetObjectItem(settings, "force_mfa_on_login");
    if (force_mfa_on_login && cJSON_IsBool(force_mfa_on_login)) {
        g_config.force_mfa_on_login = cJSON_IsTrue(force_mfa_on_login);
        settings_changed = true;
        log_info("Updated force_mfa_on_login: %s", g_config.force_mfa_on_login ? "true" : "false");
    }

    // Login rate limit enabled
    cJSON *login_rate_limit_enabled = cJSON_GetObjectItem(settings, "login_rate_limit_enabled");
    if (login_rate_limit_enabled && cJSON_IsBool(login_rate_limit_enabled)) {
        g_config.login_rate_limit_enabled = cJSON_IsTrue(login_rate_limit_enabled);
        settings_changed = true;
        log_info("Updated login_rate_limit_enabled: %s", g_config.login_rate_limit_enabled ? "true" : "false");
    }

    // Login rate limit max attempts
    cJSON *login_rate_limit_max_attempts = cJSON_GetObjectItem(settings, "login_rate_limit_max_attempts");
    if (login_rate_limit_max_attempts && cJSON_IsNumber(login_rate_limit_max_attempts)) {
        int value = login_rate_limit_max_attempts->valueint;
        if (value < 1) value = 1;
        g_config.login_rate_limit_max_attempts = value;
        settings_changed = true;
        log_info("Updated login_rate_limit_max_attempts: %d", g_config.login_rate_limit_max_attempts);
    }

    // Login rate limit window seconds
    cJSON *login_rate_limit_window_seconds = cJSON_GetObjectItem(settings, "login_rate_limit_window_seconds");
    if (login_rate_limit_window_seconds && cJSON_IsNumber(login_rate_limit_window_seconds)) {
        int value = login_rate_limit_window_seconds->valueint;
        if (value < 10) value = 10; // Minimum 10 seconds
        g_config.login_rate_limit_window_seconds = value;
        settings_changed = true;
        log_info("Updated login_rate_limit_window_seconds: %d", g_config.login_rate_limit_window_seconds);
    }

    // Storage path for HLS segments — optional field, empty string means "use storage_path"
    cJSON *storage_path_hls = cJSON_GetObjectItem(settings, "storage_path_hls");
    if (storage_path_hls && cJSON_IsString(storage_path_hls)) {
        const char *hls_path_val = storage_path_hls->valuestring;
        // Only validate when non-empty; empty string clears the override
        if (hls_path_val[0] != '\0' && !is_safe_storage_path(hls_path_val)) {
            log_warn("Rejected unsafe storage_path_hls: %s", hls_path_val);
            cJSON_Delete(settings);
            http_response_set_json_error(res, 400,
                "Invalid storage_path_hls: must be an absolute path without shell metacharacters");
            return;
        }
        safe_strcpy(g_config.storage_path_hls, hls_path_val, sizeof(g_config.storage_path_hls), 0);
        settings_changed = true;
        log_info("Updated storage_path_hls: %s",
                 hls_path_val[0] ? hls_path_val : "(cleared, will use storage_path)");
    }

    // Safe, preset-only MP4 recording directory layout.
    cJSON *mp4_directory_format = cJSON_GetObjectItem(settings, "mp4_directory_format");
    if (mp4_directory_format && cJSON_IsString(mp4_directory_format)) {
        if (!mp4_directory_format_is_valid(mp4_directory_format->valuestring)) {
            cJSON_Delete(settings);
            http_response_set_json_error(res, 400,
                "mp4_directory_format must be flat, year_month, or year_month_day");
            return;
        }
        safe_strcpy(g_config.mp4_directory_format,
                    mp4_directory_format->valuestring,
                    sizeof(g_config.mp4_directory_format), 0);
        settings_changed = true;
        log_info("Updated mp4_directory_format: %s", g_config.mp4_directory_format);
    }
    
    // Keep the proposed recording policy private until all validation and
    // persistence have succeeded. Cleanup reads the live retention directly.
    storage_manager_changed = new_bytes != old_max_storage_size || new_days != old_retention_days;
    settings_changed |= storage_manager_changed || new_seconds != g_config.recording_segment_seconds;

    cJSON *lpr_retention_days = cJSON_GetObjectItem(
        settings, "lpr_retention_days");
    if (lpr_retention_days) {
        if (!cJSON_IsNumber(lpr_retention_days) ||
            lpr_retention_days->valuedouble !=
                (double)lpr_retention_days->valueint ||
            lpr_retention_days->valueint < 1 ||
            lpr_retention_days->valueint > 36500) {
            cJSON_Delete(settings);
            http_response_set_json_error(
                res, 400,
                "lpr_retention_days must be an integer between 1 and 36500");
            return;
        }
        char value[32];
        snprintf(value, sizeof(value), "%d", lpr_retention_days->valueint);
        if (db_set_system_setting("lpr_retention_days", value) != 0) {
            cJSON_Delete(settings);
            http_response_set_json_error(
                res, 500, "Failed to save LPR retention setting");
            return;
        }
        log_info("Updated protected LPR retention policy");
    }
    
    // Auto delete oldest
    cJSON *auto_delete_oldest = cJSON_GetObjectItem(settings, "auto_delete_oldest");
    if (auto_delete_oldest && cJSON_IsBool(auto_delete_oldest)) {
        g_config.auto_delete_oldest = cJSON_IsTrue(auto_delete_oldest);
        settings_changed = true;
        log_info("Updated auto_delete_oldest: %s", g_config.auto_delete_oldest ? "true" : "false");
    }

    // MP4 faststart (applies to segments opened after the change)
    cJSON *mp4_faststart = cJSON_GetObjectItem(settings, "mp4_faststart");
    if (mp4_faststart && cJSON_IsBool(mp4_faststart)) {
        bool enabled = cJSON_IsTrue(mp4_faststart);
        config_set_mp4_faststart(&g_config, enabled);
        settings_changed = true;
        log_info("Updated mp4_faststart: %s", enabled ? "true" : "false");
    }

    const cJSON *min_free_pct = cJSON_GetObjectItem(settings, "storage_min_free_pct");
    const cJSON *warn = cJSON_GetObjectItem(settings, "storage_pressure_warning_pct");
    const cJSON *crit = cJSON_GetObjectItem(settings, "storage_pressure_critical_pct");
    const cJSON *emerg = cJSON_GetObjectItem(settings, "storage_pressure_emergency_pct");
    int new_reserve = min_free_pct ? min_free_pct->valueint : g_config.storage_min_free_pct;
    double new_warning = warn ? warn->valuedouble : g_config.storage_pressure_warning_pct;
    double new_critical = crit ? crit->valuedouble : g_config.storage_pressure_critical_pct;
    double new_emergency = emerg ? emerg->valuedouble : g_config.storage_pressure_emergency_pct;
    bool recording_policy_changed = storage_manager_changed ||
        new_seconds != g_config.recording_segment_seconds ||
        new_reserve != g_config.storage_min_free_pct ||
        new_warning != g_config.storage_pressure_warning_pct ||
        new_critical != g_config.storage_pressure_critical_pct ||
        new_emergency != g_config.storage_pressure_emergency_pct;
    settings_changed |= recording_policy_changed;

    // Generate thumbnails (grid view)
    cJSON *generate_thumbnails = cJSON_GetObjectItem(settings, "generate_thumbnails");
    if (generate_thumbnails && cJSON_IsBool(generate_thumbnails)) {
        g_config.generate_thumbnails = cJSON_IsTrue(generate_thumbnails);
        settings_changed = true;
        log_info("Updated generate_thumbnails: %s", g_config.generate_thumbnails ? "true" : "false");
    }

    // Thumbnails per recording (1 or 3). Anything else is coerced to 3 — we
    // don't want a typo turning the whole grid into dead cards.
    cJSON *tpr = cJSON_GetObjectItem(settings, "thumbnails_per_recording");
    if (tpr && cJSON_IsNumber(tpr)) {
        int n = tpr->valueint;
        g_config.thumbnails_per_recording = (n <= 1) ? 1 : 3;
        settings_changed = true;
        log_info("Updated thumbnails_per_recording: %d", g_config.thumbnails_per_recording);
    }

    // Models path
    cJSON *models_path = cJSON_GetObjectItem(settings, "models_path");
    if (models_path && cJSON_IsString(models_path)) {
        safe_strcpy(g_config.models_path, models_path->valuestring, sizeof(g_config.models_path), 0);
        settings_changed = true;
        log_info("Updated models_path: %s", g_config.models_path);
    }
    
    // max_streams is retained as an initial runtime capacity hint. The stream
    // managers now grow when more cameras are added.
    cJSON *max_streams_j = cJSON_GetObjectItem(settings, "max_streams");
    if (max_streams_j && cJSON_IsNumber(max_streams_j)) {
        int new_max = max_streams_j->valueint;
        if (new_max < 1) new_max = 1;
        if (new_max > MAX_STREAMS) new_max = MAX_STREAMS;
        if (new_max != g_config.max_streams) {
            if (ensure_stream_config_capacity(&g_config, new_max) == 0) {
                settings_changed = true;
                log_info("Updated stream config capacity hint: %d", new_max);
            } else {
                log_warn("Failed to update stream config capacity hint to %d", new_max);
            }
        }
    }

    // Log file
    cJSON *log_file = cJSON_GetObjectItem(settings, "log_file");
    if (log_file && cJSON_IsString(log_file)) {
        safe_strcpy(g_config.log_file, log_file->valuestring, sizeof(g_config.log_file), 0);
        settings_changed = true;
        log_info("Updated log_file: %s", g_config.log_file);
    }
    
    // Log level
    cJSON *log_level = cJSON_GetObjectItem(settings, "log_level");
    if (log_level && cJSON_IsNumber(log_level)) {
        g_config.log_level = log_level->valueint;
        set_log_level(g_config.log_level);
        settings_changed = true;
        log_info("Updated log_level: %d", g_config.log_level);
    }

    // Syslog enabled
    cJSON *syslog_enabled = cJSON_GetObjectItem(settings, "syslog_enabled");
    if (syslog_enabled && cJSON_IsBool(syslog_enabled)) {
        g_config.syslog_enabled = cJSON_IsTrue(syslog_enabled);
        settings_changed = true;
        log_info("Updated syslog_enabled: %s", g_config.syslog_enabled ? "true" : "false");
    }

    // Syslog ident
    cJSON *syslog_ident = cJSON_GetObjectItem(settings, "syslog_ident");
    if (syslog_ident && cJSON_IsString(syslog_ident)) {
        safe_strcpy(g_config.syslog_ident, syslog_ident->valuestring, sizeof(g_config.syslog_ident), 0);
        settings_changed = true;
        log_info("Updated syslog_ident: %s", g_config.syslog_ident);
    }

    // Syslog facility
    cJSON *syslog_facility = cJSON_GetObjectItem(settings, "syslog_facility");
    if (syslog_facility && cJSON_IsString(syslog_facility)) {
        const char *val = syslog_facility->valuestring;
        if (strcmp(val, "LOG_DAEMON") == 0) g_config.syslog_facility = LOG_DAEMON;
        else if (strcmp(val, "LOG_LOCAL0") == 0) g_config.syslog_facility = LOG_LOCAL0;
        else if (strcmp(val, "LOG_LOCAL1") == 0) g_config.syslog_facility = LOG_LOCAL1;
        else if (strcmp(val, "LOG_LOCAL2") == 0) g_config.syslog_facility = LOG_LOCAL2;
        else if (strcmp(val, "LOG_LOCAL3") == 0) g_config.syslog_facility = LOG_LOCAL3;
        else if (strcmp(val, "LOG_LOCAL4") == 0) g_config.syslog_facility = LOG_LOCAL4;
        else if (strcmp(val, "LOG_LOCAL5") == 0) g_config.syslog_facility = LOG_LOCAL5;
        else if (strcmp(val, "LOG_LOCAL6") == 0) g_config.syslog_facility = LOG_LOCAL6;
        else if (strcmp(val, "LOG_LOCAL7") == 0) g_config.syslog_facility = LOG_LOCAL7;
        else g_config.syslog_facility = LOG_USER;
        settings_changed = true;
        log_info("Updated syslog_facility: %d", g_config.syslog_facility);
    }

    // Buffer size
    cJSON *buffer_size = cJSON_GetObjectItem(settings, "buffer_size");
    if (buffer_size && cJSON_IsNumber(buffer_size)) {
        g_config.buffer_size = buffer_size->valueint;
        settings_changed = true;
        log_info("Updated buffer_size: %d", g_config.buffer_size);
    }
    
    // Use swap
    cJSON *use_swap = cJSON_GetObjectItem(settings, "use_swap");
    if (use_swap && cJSON_IsBool(use_swap)) {
        g_config.use_swap = cJSON_IsTrue(use_swap);
        settings_changed = true;
        log_info("Updated use_swap: %s", g_config.use_swap ? "true" : "false");
    }
    
    // Swap size
    cJSON *swap_size = cJSON_GetObjectItem(settings, "swap_size");
    if (swap_size && cJSON_IsNumber(swap_size)) {
        g_config.swap_size = (uint64_t)swap_size->valueint * 1024 * 1024; // Convert MB to bytes
        settings_changed = true;
        log_info("Updated swap_size: %llu bytes", (unsigned long long)g_config.swap_size);
    }

    // Default detection threshold
    cJSON *default_detection_threshold = cJSON_GetObjectItem(settings, "default_detection_threshold");
    if (default_detection_threshold && cJSON_IsNumber(default_detection_threshold)) {
        int value = default_detection_threshold->valueint;
        // Clamp to valid range
        if (value < 0) value = 0;
        if (value > 100) value = 100;
        g_config.default_detection_threshold = value;
        settings_changed = true;
        log_info("Updated default_detection_threshold: %d%%", g_config.default_detection_threshold);
    }

    // Pre-detection buffer (default for new streams)
    cJSON *pre_detection_buffer = cJSON_GetObjectItem(settings, "pre_detection_buffer");
    if (pre_detection_buffer && cJSON_IsNumber(pre_detection_buffer)) {
        int value = pre_detection_buffer->valueint;
        // Clamp to valid range
        if (value < 0) value = 0;
        if (value > 60) value = 60;
        g_config.default_pre_detection_buffer = value;
        settings_changed = true;
        log_info("Updated default_pre_detection_buffer: %d seconds", g_config.default_pre_detection_buffer);
    }

    // Post-detection buffer (default for new streams)
    cJSON *post_detection_buffer = cJSON_GetObjectItem(settings, "post_detection_buffer");
    if (post_detection_buffer && cJSON_IsNumber(post_detection_buffer)) {
        int value = post_detection_buffer->valueint;
        // Clamp to valid range
        if (value < 0) value = 0;
        if (value > 300) value = 300;
        g_config.default_post_detection_buffer = value;
        settings_changed = true;
        log_info("Updated default_post_detection_buffer: %d seconds", g_config.default_post_detection_buffer);
    }

    // Playback transport profile applied to newly-created streams.
    cJSON *default_playback_transport =
        cJSON_GetObjectItem(settings, "default_playback_transport");
    if (default_playback_transport) {
        if (!cJSON_IsString(default_playback_transport) ||
            !playback_transport_is_valid(default_playback_transport->valuestring)) {
            cJSON_Delete(settings);
            http_response_set_json_error(res, 400,
                "default_playback_transport is invalid");
            return;
        }
        safe_strcpy(g_config.default_playback_transport,
                    default_playback_transport->valuestring,
                    sizeof(g_config.default_playback_transport), 0);
        settings_changed = true;
        log_info("Updated default_playback_transport: %s",
                 g_config.default_playback_transport);
    }

    // Detection grace period
    cJSON *detection_grace_period = cJSON_GetObjectItem(settings, "detection_grace_period");
    if (detection_grace_period && cJSON_IsNumber(detection_grace_period)) {
        config_set_detection_grace_period(&g_config, detection_grace_period->valueint);
        settings_changed = true;
        log_info("Updated detection_grace_period: %d seconds", g_config.detection_grace_period);
    }

    // API detection URL
    cJSON *api_detection_url = cJSON_GetObjectItem(settings, "api_detection_url");
    if (api_detection_url && cJSON_IsString(api_detection_url)) {
        safe_strcpy(g_config.api_detection_url, api_detection_url->valuestring, sizeof(g_config.api_detection_url), 0);
        settings_changed = true;
        log_info("Updated api_detection_url: %s", g_config.api_detection_url);
    }

    // API detection backend
    cJSON *api_detection_backend = cJSON_GetObjectItem(settings, "api_detection_backend");
    if (api_detection_backend && cJSON_IsString(api_detection_backend)) {
        safe_strcpy(g_config.api_detection_backend, api_detection_backend->valuestring, sizeof(g_config.api_detection_backend), 0);
        settings_changed = true;
        log_info("Updated api_detection_backend: %s", g_config.api_detection_backend);
    }

    // API detection request format (light-object-detect or doods2); validated above.
    cJSON *api_detection_format = cJSON_GetObjectItem(settings, "api_detection_format");
    if (api_detection_format && cJSON_IsString(api_detection_format) &&
        config_set_api_detection_format(&g_config, api_detection_format->valuestring)) {
        settings_changed = true;
        log_info("Updated api_detection_format: %s", g_config.api_detection_format);
    }

    // DOODS2 detector name
    cJSON *api_detection_detector_name = cJSON_GetObjectItem(settings, "api_detection_detector_name");
    if (api_detection_detector_name && cJSON_IsString(api_detection_detector_name)) {
        const char *detector_name = api_detection_detector_name->valuestring;
        safe_strcpy(g_config.api_detection_detector_name, detector_name[0] ? detector_name : "default",
                    sizeof(g_config.api_detection_detector_name), 0);
        settings_changed = true;
        log_info("Updated api_detection_detector_name: %s", g_config.api_detection_detector_name);
    }

    // In-process LiteRT (TFLite) detection engine settings
    cJSON *de_enabled = cJSON_GetObjectItem(settings, "detection_engine_enabled");
    if (de_enabled && cJSON_IsBool(de_enabled)) {
        g_config.detection_engine.enabled = cJSON_IsTrue(de_enabled);
        settings_changed = true;
        log_info("Updated detection_engine.enabled: %s",
                 g_config.detection_engine.enabled ? "true" : "false");
    }
    cJSON *de_threads = cJSON_GetObjectItem(settings, "detection_engine_threads");
    if (de_threads && cJSON_IsNumber(de_threads)) {
        config_set_detection_engine_threads(&g_config, de_threads->valueint);
        settings_changed = true;
        log_info("Updated detection_engine.num_threads: %d", g_config.detection_engine.num_threads);
    }
    cJSON *de_delegate = cJSON_GetObjectItem(settings, "detection_engine_delegate");
    if (de_delegate && cJSON_IsString(de_delegate)) {
        if (config_set_detection_engine_delegate(&g_config, de_delegate->valuestring)) {
            settings_changed = true;
            log_info("Updated detection_engine.delegate: %s", g_config.detection_engine.delegate);
        } else {
            log_warn("Ignored unknown detection_engine_delegate '%s'", de_delegate->valuestring);
        }
    }

    // go2rtc settings
    cJSON *go2rtc_enabled = cJSON_GetObjectItem(settings, "go2rtc_enabled");
    if (go2rtc_enabled && cJSON_IsBool(go2rtc_enabled)) {
        bool old_go2rtc_enabled = g_config.go2rtc_enabled;
        g_config.go2rtc_enabled = cJSON_IsTrue(go2rtc_enabled);
        settings_changed = true;
        log_info("Updated go2rtc_enabled: %s", g_config.go2rtc_enabled ? "true" : "false");

        // If go2rtc_enabled changed, we need to start/stop go2rtc
        if (old_go2rtc_enabled != g_config.go2rtc_enabled) {
            go2rtc_config_changed = true;
            go2rtc_becoming_enabled = g_config.go2rtc_enabled;
            log_info("go2rtc_enabled setting changed from %s to %s",
                    old_go2rtc_enabled ? "true" : "false",
                    g_config.go2rtc_enabled ? "true" : "false");
        }
    }

    cJSON *go2rtc_binary_path = cJSON_GetObjectItem(settings, "go2rtc_binary_path");
    if (go2rtc_binary_path && cJSON_IsString(go2rtc_binary_path)) {
        safe_strcpy(g_config.go2rtc_binary_path, go2rtc_binary_path->valuestring, sizeof(g_config.go2rtc_binary_path), 0);
        settings_changed = true;
        log_info("Updated go2rtc_binary_path: %s", g_config.go2rtc_binary_path);
    }

    cJSON *go2rtc_config_dir = cJSON_GetObjectItem(settings, "go2rtc_config_dir");
    if (go2rtc_config_dir && cJSON_IsString(go2rtc_config_dir)) {
        safe_strcpy(g_config.go2rtc_config_dir, go2rtc_config_dir->valuestring, sizeof(g_config.go2rtc_config_dir), 0);
        settings_changed = true;
        log_info("Updated go2rtc_config_dir: %s", g_config.go2rtc_config_dir);
    }

    cJSON *go2rtc_api_port = cJSON_GetObjectItem(settings, "go2rtc_api_port");
    if (go2rtc_api_port && cJSON_IsNumber(go2rtc_api_port)) {
        g_config.go2rtc_api_port = go2rtc_api_port->valueint;
        settings_changed = true;
        log_info("Updated go2rtc_api_port: %d", g_config.go2rtc_api_port);
    }

    cJSON *go2rtc_rtsp_port = cJSON_GetObjectItem(settings, "go2rtc_rtsp_port");
    if (go2rtc_rtsp_port && cJSON_IsNumber(go2rtc_rtsp_port)) {
        g_config.go2rtc_rtsp_port = go2rtc_rtsp_port->valueint;
        settings_changed = true;
        log_info("Updated go2rtc_rtsp_port: %d", g_config.go2rtc_rtsp_port);
    }

    cJSON *go2rtc_webrtc_enabled = cJSON_GetObjectItem(settings, "go2rtc_webrtc_enabled");
    if (go2rtc_webrtc_enabled && cJSON_IsBool(go2rtc_webrtc_enabled)) {
        g_config.go2rtc_webrtc_enabled = cJSON_IsTrue(go2rtc_webrtc_enabled);
        settings_changed = true;
        log_info("Updated go2rtc_webrtc_enabled: %s", g_config.go2rtc_webrtc_enabled ? "true" : "false");
    }

    cJSON *go2rtc_webrtc_listen_port = cJSON_GetObjectItem(settings, "go2rtc_webrtc_listen_port");
    if (go2rtc_webrtc_listen_port && cJSON_IsNumber(go2rtc_webrtc_listen_port)) {
        g_config.go2rtc_webrtc_listen_port = go2rtc_webrtc_listen_port->valueint;
        settings_changed = true;
        log_info("Updated go2rtc_webrtc_listen_port: %d", g_config.go2rtc_webrtc_listen_port);
    }

    cJSON *webrtc_connection_timeout_ms = cJSON_GetObjectItem(settings, "webrtc_connection_timeout_ms");
    if (webrtc_connection_timeout_ms && cJSON_IsNumber(webrtc_connection_timeout_ms)) {
        int v = webrtc_connection_timeout_ms->valueint;
        if (v < 1000) v = 1000;  // Minimum 1s to avoid unusable UI
        g_config.webrtc_connection_timeout_ms = v;
        settings_changed = true;
        log_info("Updated webrtc_connection_timeout_ms: %d", g_config.webrtc_connection_timeout_ms);
    }

    cJSON *webrtc_ice_recovery_timeout_ms = cJSON_GetObjectItem(settings, "webrtc_ice_recovery_timeout_ms");
    if (webrtc_ice_recovery_timeout_ms && cJSON_IsNumber(webrtc_ice_recovery_timeout_ms)) {
        int v = webrtc_ice_recovery_timeout_ms->valueint;
        if (v < 0) v = 0;
        g_config.webrtc_ice_recovery_timeout_ms = v;
        settings_changed = true;
        log_info("Updated webrtc_ice_recovery_timeout_ms: %d", g_config.webrtc_ice_recovery_timeout_ms);
    }

    cJSON *go2rtc_stun_enabled = cJSON_GetObjectItem(settings, "go2rtc_stun_enabled");
    if (go2rtc_stun_enabled && cJSON_IsBool(go2rtc_stun_enabled)) {
        g_config.go2rtc_stun_enabled = cJSON_IsTrue(go2rtc_stun_enabled);
        settings_changed = true;
        log_info("Updated go2rtc_stun_enabled: %s", g_config.go2rtc_stun_enabled ? "true" : "false");
    }

    cJSON *go2rtc_stun_server = cJSON_GetObjectItem(settings, "go2rtc_stun_server");
    if (go2rtc_stun_server && cJSON_IsString(go2rtc_stun_server)) {
        safe_strcpy(g_config.go2rtc_stun_server, go2rtc_stun_server->valuestring, sizeof(g_config.go2rtc_stun_server), 0);
        settings_changed = true;
        log_info("Updated go2rtc_stun_server: %s", g_config.go2rtc_stun_server);
    }

    cJSON *go2rtc_external_ip = cJSON_GetObjectItem(settings, "go2rtc_external_ip");
    if (go2rtc_external_ip && cJSON_IsString(go2rtc_external_ip)) {
        char candidates[GO2RTC_MAX_EXTERNAL_CANDIDATES][GO2RTC_CANDIDATE_SIZE];
        if (strlen(go2rtc_external_ip->valuestring) >= sizeof(g_config.go2rtc_external_ip) ||
            go2rtc_parse_external_candidates(go2rtc_external_ip->valuestring, 8555, candidates,
                                             GO2RTC_MAX_EXTERNAL_CANDIDATES) < 0) {
            log_warn("Rejected invalid go2rtc_external_ip setting");
            cJSON_Delete(settings);
            http_response_set_json_error(res, 400,
                "Invalid go2rtc_external_ip: expected up to 8 comma-separated IPs or hostnames "
                "(optionally :port), '*' for auto-detect, or stun[:port]; "
                "configure STUN servers in the STUN/ICE server settings");
            return;
        }
        safe_strcpy(g_config.go2rtc_external_ip, go2rtc_external_ip->valuestring, sizeof(g_config.go2rtc_external_ip), 0);
        settings_changed = true;
        log_info("Updated go2rtc_external_ip: %s", g_config.go2rtc_external_ip);
    }

    cJSON *go2rtc_ice_servers = cJSON_GetObjectItem(settings, "go2rtc_ice_servers");
    if (go2rtc_ice_servers && cJSON_IsString(go2rtc_ice_servers)) {
        safe_strcpy(g_config.go2rtc_ice_servers, go2rtc_ice_servers->valuestring, sizeof(g_config.go2rtc_ice_servers), 0);
        settings_changed = true;
        log_info("Updated go2rtc_ice_servers: %s", g_config.go2rtc_ice_servers);
    }

    cJSON *go2rtc_force_native_hls = cJSON_GetObjectItem(settings, "go2rtc_force_native_hls");
    if (go2rtc_force_native_hls && cJSON_IsBool(go2rtc_force_native_hls)) {
        g_config.go2rtc_force_native_hls = cJSON_IsTrue(go2rtc_force_native_hls);
        settings_changed = true;
        log_info("Updated go2rtc_force_native_hls: %s", g_config.go2rtc_force_native_hls ? "true" : "false");
    }

    // go2rtc global config override (stored in system_settings).
    // Cap at 64 KiB - 1 byte; this is large enough for ffmpeg templates and
    // HomeKit blocks while still bounding the blob SQLite must page for the
    // singleton settings row.
    cJSON *go2rtc_config_override = cJSON_GetObjectItem(settings, "go2rtc_config_override");
    if (go2rtc_config_override && cJSON_IsString(go2rtc_config_override)) {
        size_t override_len = strlen(go2rtc_config_override->valuestring);
        if (override_len >= 65536) {
            log_error("go2rtc_config_override too long (%zu bytes, max 65535)", override_len);
            cJSON_Delete(settings);
            http_response_set_json_error(res, 413,
                "go2rtc_config_override exceeds 65535 byte limit");
            return;
        }

        /* Run the same validator the dedicated /api/settings/go2rtc/validate
         * endpoint uses.  Reject invalid YAML and duplicate top-level keys
         * with HTTP 400 carrying the structured result, so the UI can render
         * the error inline.  When libyaml is unavailable (valid==-1), skip
         * the gate — the runtime will still get the original parse error
         * from go2rtc itself. */
        yaml_validation_result_t vr;
        yaml_validate_go2rtc_override(go2rtc_config_override->valuestring,
                                       override_len, &vr);
        if (vr.valid == 0) {
            log_warn("Rejecting go2rtc_config_override: %s", vr.err_message);
            cJSON *result = go2rtc_validation_result_to_json(&vr);
            cJSON_Delete(settings);
            if (!result) {
                http_response_set_json_error(res, 500, "Out of memory");
                return;
            }
            char *result_str = cJSON_PrintUnformatted(result);
            cJSON_Delete(result);
            if (!result_str) {
                http_response_set_json_error(res, 500, "Out of memory");
                return;
            }
            http_response_set_json(res, 400, result_str);
            free(result_str);
            return;
        }

        if (db_set_system_setting("go2rtc_config_override", go2rtc_config_override->valuestring) != 0) {
            log_error("Failed to save go2rtc_config_override to system_settings");
        } else {
            log_info("Updated go2rtc_config_override (%zu bytes)", override_len);
            go2rtc_config_changed = true;
            go2rtc_becoming_enabled = g_config.go2rtc_enabled;
            /* T4b — a successful save clears any active quarantine so the
             * new value gets a clean shot at startup. */
            go2rtc_process_clear_override_quarantine();
        }
    }

    // MQTT enabled
    cJSON *mqtt_enabled = cJSON_GetObjectItem(settings, "mqtt_enabled");
    if (mqtt_enabled && cJSON_IsBool(mqtt_enabled)) {
        g_config.mqtt_enabled = cJSON_IsTrue(mqtt_enabled);
        settings_changed = true;
        log_info("Updated mqtt_enabled: %s", g_config.mqtt_enabled ? "true" : "false");
    }

    // MQTT broker host
    cJSON *mqtt_broker_host = cJSON_GetObjectItem(settings, "mqtt_broker_host");
    if (mqtt_broker_host && cJSON_IsString(mqtt_broker_host)) {
        safe_strcpy(g_config.mqtt_broker_host, mqtt_broker_host->valuestring, sizeof(g_config.mqtt_broker_host), 0);
        settings_changed = true;
        log_info("Updated mqtt_broker_host: %s", g_config.mqtt_broker_host);
    }

    // MQTT broker port
    cJSON *mqtt_broker_port = cJSON_GetObjectItem(settings, "mqtt_broker_port");
    if (mqtt_broker_port && cJSON_IsNumber(mqtt_broker_port)) {
        g_config.mqtt_broker_port = mqtt_broker_port->valueint;
        settings_changed = true;
        log_info("Updated mqtt_broker_port: %d", g_config.mqtt_broker_port);
    }

    // MQTT username
    cJSON *mqtt_username = cJSON_GetObjectItem(settings, "mqtt_username");
    if (mqtt_username && cJSON_IsString(mqtt_username)) {
        safe_strcpy(g_config.mqtt_username, mqtt_username->valuestring, sizeof(g_config.mqtt_username), 0);
        settings_changed = true;
        log_info("Updated mqtt_username: %s", g_config.mqtt_username);
    }

    // MQTT password (only update if not masked)
    cJSON *mqtt_password = cJSON_GetObjectItem(settings, "mqtt_password");
    if (mqtt_password && cJSON_IsString(mqtt_password) && strcmp(mqtt_password->valuestring, "********") != 0) {
        safe_strcpy(g_config.mqtt_password, mqtt_password->valuestring, sizeof(g_config.mqtt_password), 0);
        settings_changed = true;
        log_info("Updated mqtt_password");
    }

    // MQTT client ID
    cJSON *mqtt_client_id = cJSON_GetObjectItem(settings, "mqtt_client_id");
    if (mqtt_client_id && cJSON_IsString(mqtt_client_id)) {
        safe_strcpy(g_config.mqtt_client_id, mqtt_client_id->valuestring, sizeof(g_config.mqtt_client_id), 0);
        settings_changed = true;
        log_info("Updated mqtt_client_id: %s", g_config.mqtt_client_id);
    }

    // MQTT topic prefix
    cJSON *mqtt_topic_prefix = cJSON_GetObjectItem(settings, "mqtt_topic_prefix");
    if (mqtt_topic_prefix && cJSON_IsString(mqtt_topic_prefix)) {
        safe_strcpy(g_config.mqtt_topic_prefix, mqtt_topic_prefix->valuestring, sizeof(g_config.mqtt_topic_prefix), 0);
        settings_changed = true;
        log_info("Updated mqtt_topic_prefix: %s", g_config.mqtt_topic_prefix);
    }

    // MQTT TLS enabled
    cJSON *mqtt_tls_enabled = cJSON_GetObjectItem(settings, "mqtt_tls_enabled");
    if (mqtt_tls_enabled && cJSON_IsBool(mqtt_tls_enabled)) {
        g_config.mqtt_tls_enabled = cJSON_IsTrue(mqtt_tls_enabled);
        settings_changed = true;
        log_info("Updated mqtt_tls_enabled: %s", g_config.mqtt_tls_enabled ? "true" : "false");
    }

    // MQTT keepalive
    cJSON *mqtt_keepalive = cJSON_GetObjectItem(settings, "mqtt_keepalive");
    if (mqtt_keepalive && cJSON_IsNumber(mqtt_keepalive)) {
        g_config.mqtt_keepalive = mqtt_keepalive->valueint;
        settings_changed = true;
        log_info("Updated mqtt_keepalive: %d", g_config.mqtt_keepalive);
    }

    // MQTT QoS
    cJSON *mqtt_qos = cJSON_GetObjectItem(settings, "mqtt_qos");
    if (mqtt_qos && cJSON_IsNumber(mqtt_qos)) {
        int qos = mqtt_qos->valueint;
        if (qos < 0) qos = 0;
        if (qos > 2) qos = 2;
        g_config.mqtt_qos = qos;
        settings_changed = true;
        log_info("Updated mqtt_qos: %d", g_config.mqtt_qos);
    }

    // MQTT retain
    cJSON *mqtt_retain = cJSON_GetObjectItem(settings, "mqtt_retain");
    if (mqtt_retain && cJSON_IsBool(mqtt_retain)) {
        g_config.mqtt_retain = cJSON_IsTrue(mqtt_retain);
        settings_changed = true;
        log_info("Updated mqtt_retain: %s", g_config.mqtt_retain ? "true" : "false");
    }

    // MQTT HA discovery enabled
    cJSON *mqtt_ha_discovery = cJSON_GetObjectItem(settings, "mqtt_ha_discovery");
    if (mqtt_ha_discovery && cJSON_IsBool(mqtt_ha_discovery)) {
        g_config.mqtt_ha_discovery = cJSON_IsTrue(mqtt_ha_discovery);
        settings_changed = true;
        log_info("Updated mqtt_ha_discovery: %s", g_config.mqtt_ha_discovery ? "true" : "false");
    }

    // MQTT HA discovery prefix
    cJSON *mqtt_ha_discovery_prefix = cJSON_GetObjectItem(settings, "mqtt_ha_discovery_prefix");
    if (mqtt_ha_discovery_prefix && cJSON_IsString(mqtt_ha_discovery_prefix)) {
        safe_strcpy(g_config.mqtt_ha_discovery_prefix, mqtt_ha_discovery_prefix->valuestring, sizeof(g_config.mqtt_ha_discovery_prefix), 0);
        settings_changed = true;
        log_info("Updated mqtt_ha_discovery_prefix: %s", g_config.mqtt_ha_discovery_prefix);
    }

    // MQTT HA snapshot interval
    cJSON *mqtt_ha_snapshot_interval = cJSON_GetObjectItem(settings, "mqtt_ha_snapshot_interval");
    if (mqtt_ha_snapshot_interval && cJSON_IsNumber(mqtt_ha_snapshot_interval)) {
        int interval = mqtt_ha_snapshot_interval->valueint;
        if (interval < 0) interval = 0;
        if (interval > 300) interval = 300;
        g_config.mqtt_ha_snapshot_interval = interval;
        settings_changed = true;
        log_info("Updated mqtt_ha_snapshot_interval: %d", g_config.mqtt_ha_snapshot_interval);
    }

    // Detect if any MQTT setting actually changed
    if (old_mqtt_enabled != g_config.mqtt_enabled ||
        strcmp(old_mqtt_broker_host, g_config.mqtt_broker_host) != 0 ||
        old_mqtt_broker_port != g_config.mqtt_broker_port ||
        strcmp(old_mqtt_username, g_config.mqtt_username) != 0 ||
        strcmp(old_mqtt_password, g_config.mqtt_password) != 0 ||
        strcmp(old_mqtt_client_id, g_config.mqtt_client_id) != 0 ||
        strcmp(old_mqtt_topic_prefix, g_config.mqtt_topic_prefix) != 0 ||
        old_mqtt_tls_enabled != g_config.mqtt_tls_enabled ||
        old_mqtt_keepalive != g_config.mqtt_keepalive ||
        old_mqtt_qos != g_config.mqtt_qos ||
        old_mqtt_retain != g_config.mqtt_retain ||
        old_mqtt_ha_discovery != g_config.mqtt_ha_discovery ||
        strcmp(old_mqtt_ha_discovery_prefix, g_config.mqtt_ha_discovery_prefix) != 0 ||
        old_mqtt_ha_snapshot_interval != g_config.mqtt_ha_snapshot_interval) {
        mqtt_config_changed = true;
        log_info("MQTT settings changed, will reinitialize MQTT client");
    }

    // TURN server settings for WebRTC relay
    // Changes to TURN settings require go2rtc restart to regenerate config
    cJSON *turn_enabled = cJSON_GetObjectItem(settings, "turn_enabled");
    if (turn_enabled && cJSON_IsBool(turn_enabled)) {
        bool old_turn_enabled = g_config.turn_enabled;
        g_config.turn_enabled = cJSON_IsTrue(turn_enabled);
        settings_changed = true;
        log_info("Updated turn_enabled: %s", g_config.turn_enabled ? "true" : "false");
        if (old_turn_enabled != g_config.turn_enabled && g_config.go2rtc_enabled) {
            go2rtc_config_changed = true;
            go2rtc_becoming_enabled = true;  // Restart go2rtc to apply new TURN config
            log_info("TURN enabled setting changed, will restart go2rtc");
        }
    }

    cJSON *turn_server_url = cJSON_GetObjectItem(settings, "turn_server_url");
    if (turn_server_url && cJSON_IsString(turn_server_url)) {
        char old_turn_server_url[256];
        safe_strcpy(old_turn_server_url, g_config.turn_server_url, sizeof(old_turn_server_url), 0);
        safe_strcpy(g_config.turn_server_url, turn_server_url->valuestring, sizeof(g_config.turn_server_url), 0);
        settings_changed = true;
        log_info("Updated turn_server_url: %s", g_config.turn_server_url);
        if (strcmp(old_turn_server_url, g_config.turn_server_url) != 0 && g_config.go2rtc_enabled && g_config.turn_enabled) {
            go2rtc_config_changed = true;
            go2rtc_becoming_enabled = true;  // Restart go2rtc to apply new TURN config
            log_info("TURN server URL changed, will restart go2rtc");
        }
    }

    cJSON *turn_username = cJSON_GetObjectItem(settings, "turn_username");
    if (turn_username && cJSON_IsString(turn_username)) {
        char old_turn_username[128];
        safe_strcpy(old_turn_username, g_config.turn_username, sizeof(old_turn_username), 0);
        safe_strcpy(g_config.turn_username, turn_username->valuestring, sizeof(g_config.turn_username), 0);
        settings_changed = true;
        log_info("Updated turn_username: %s", g_config.turn_username);
        if (strcmp(old_turn_username, g_config.turn_username) != 0 && g_config.go2rtc_enabled && g_config.turn_enabled) {
            go2rtc_config_changed = true;
            go2rtc_becoming_enabled = true;  // Restart go2rtc to apply new TURN config
            log_info("TURN username changed, will restart go2rtc");
        }
    }

    cJSON *turn_password = cJSON_GetObjectItem(settings, "turn_password");
    if (turn_password && cJSON_IsString(turn_password)) {
        // Only update if not the masked value
        if (strcmp(turn_password->valuestring, "********") != 0) {
            char old_turn_password[128];
            safe_strcpy(old_turn_password, g_config.turn_password, sizeof(old_turn_password), 0);
            safe_strcpy(g_config.turn_password, turn_password->valuestring, sizeof(g_config.turn_password), 0);
            settings_changed = true;
            log_info("Updated turn_password");
            if (strcmp(old_turn_password, g_config.turn_password) != 0 && g_config.go2rtc_enabled && g_config.turn_enabled) {
                go2rtc_config_changed = true;
                go2rtc_becoming_enabled = true;  // Restart go2rtc to apply new TURN config
                log_info("TURN password changed, will restart go2rtc");
            }
        }
    }

    // ONVIF discovery enabled
    cJSON *onvif_discovery_enabled = cJSON_GetObjectItem(settings, "onvif_discovery_enabled");
    if (onvif_discovery_enabled && cJSON_IsBool(onvif_discovery_enabled)) {
        g_config.onvif_discovery_enabled = cJSON_IsTrue(onvif_discovery_enabled);
        settings_changed = true;
        log_info("Updated onvif_discovery_enabled: %s", g_config.onvif_discovery_enabled ? "true" : "false");
    }

    // ONVIF discovery interval
    cJSON *onvif_discovery_interval = cJSON_GetObjectItem(settings, "onvif_discovery_interval");
    if (onvif_discovery_interval && cJSON_IsNumber(onvif_discovery_interval)) {
        int value = onvif_discovery_interval->valueint;
        if (value < 30) value = 30;
        if (value > 3600) value = 3600;
        g_config.onvif_discovery_interval = value;
        settings_changed = true;
        log_info("Updated onvif_discovery_interval: %d", g_config.onvif_discovery_interval);
    }

    // ONVIF discovery network
    cJSON *onvif_discovery_network = cJSON_GetObjectItem(settings, "onvif_discovery_network");
    if (onvif_discovery_network && cJSON_IsString(onvif_discovery_network)) {
        safe_strcpy(g_config.onvif_discovery_network, onvif_discovery_network->valuestring, sizeof(g_config.onvif_discovery_network), 0);
        settings_changed = true;
        log_info("Updated onvif_discovery_network: %s", g_config.onvif_discovery_network);
    }

    // Device addresses the user removed from the discovery list. Written
    // verbatim to the ini file, so keep only address characters: a newline
    // or '=' here would corrupt the config.
    cJSON *onvif_discovery_ignored = cJSON_GetObjectItem(settings, "onvif_discovery_ignored");
    if (onvif_discovery_ignored && cJSON_IsString(onvif_discovery_ignored)) {
        size_t out = 0;
        for (const char *p = onvif_discovery_ignored->valuestring;
             *p && out < sizeof(g_config.onvif_discovery_ignored) - 1; p++) {
            if (isalnum((unsigned char)*p) || *p == '.' || *p == ':' || *p == ',' ||
                *p == '_' || *p == '-') {
                g_config.onvif_discovery_ignored[out++] = *p;
            }
        }
        g_config.onvif_discovery_ignored[out] = '\0';
        settings_changed = true;
        log_info("Updated onvif_discovery_ignored: %s", g_config.onvif_discovery_ignored);
    }

    // Most cameras on one Live View layout
    cJSON *live_layout_max_items = cJSON_GetObjectItem(settings, "live_layout_max_items");
    if (live_layout_max_items && cJSON_IsNumber(live_layout_max_items)) {
        int value = live_layout_max_items->valueint;
        if (value < 1 || value > LIVE_LAYOUT_MAX_ITEMS_LIMIT) {
            cJSON_Delete(settings);
            http_response_set_json_error(res, 400, "Cameras per layout must be between 1 and 144");
            return;
        }
        g_config.live_layout_max_items = value;
        settings_changed = true;
        log_info("Updated live_layout_max_items: %d", value);
    }

    cJSON *db_backup_interval_minutes = cJSON_GetObjectItem(settings, "db_backup_interval_minutes");
    if (db_backup_interval_minutes && cJSON_IsNumber(db_backup_interval_minutes)) {
        int value = db_backup_interval_minutes->valueint;
        if (value < 0) value = 0;
        g_config.db_backup_interval_minutes = value;
        settings_changed = true;
        log_info("Updated db_backup_interval_minutes: %d", g_config.db_backup_interval_minutes);
    }

    cJSON *db_backup_retention_count = cJSON_GetObjectItem(settings, "db_backup_retention_count");
    if (db_backup_retention_count && cJSON_IsNumber(db_backup_retention_count)) {
        int value = db_backup_retention_count->valueint;
        if (value < 0) value = 0;
        g_config.db_backup_retention_count = value;
        settings_changed = true;
        log_info("Updated db_backup_retention_count: %d", g_config.db_backup_retention_count);
    }

    cJSON *db_backup_verify = cJSON_GetObjectItem(settings, "db_backup_verify");
    if (db_backup_verify && cJSON_IsString(db_backup_verify)) {
        const char *mode = db_backup_verify->valuestring;
        int value;
        if (strcasecmp(mode, "full") == 0) {
            value = DB_BACKUP_VERIFY_FULL;
        } else if (strcasecmp(mode, "quick") == 0) {
            value = DB_BACKUP_VERIFY_QUICK;
        } else if (strcasecmp(mode, "off") == 0) {
            value = DB_BACKUP_VERIFY_OFF;
        } else {
            cJSON_Delete(settings);
            http_response_set_json_error(res, 400,
                "Invalid db_backup_verify: expected \"full\", \"quick\" or \"off\"");
            return;
        }
        if (value != g_config.db_backup_verify) {
            g_config.db_backup_verify = value;
            settings_changed = true;
            log_info("Updated db_backup_verify: %s", mode);
        }
    }

    cJSON *db_post_backup_script = cJSON_GetObjectItem(settings, "db_post_backup_script");
    if (db_post_backup_script && cJSON_IsString(db_post_backup_script)) {
        const char *script_path = db_post_backup_script->valuestring;
        if (script_path[0] != '\0' && !is_safe_storage_path(script_path)) {
            log_warn("Rejected unsafe db_post_backup_script: %s", script_path);
            cJSON_Delete(settings);
            http_response_set_json_error(res, 400,
                "Invalid db_post_backup_script: must be an absolute path without shell metacharacters");
            return;
        }

        safe_strcpy(g_config.db_post_backup_script, script_path, sizeof(g_config.db_post_backup_script), 0);
        settings_changed = true;
        log_info("Updated db_post_backup_script: %s",
                 g_config.db_post_backup_script[0] ? g_config.db_post_backup_script : "(disabled)");
    }

    // Database path
    cJSON *db_path = cJSON_GetObjectItem(settings, "db_path");
    if (db_path && cJSON_IsString(db_path) && 
        strcmp(g_config.db_path, db_path->valuestring) != 0) {
        
        char old_db_path[MAX_PATH_LENGTH];
        safe_strcpy(old_db_path, g_config.db_path, sizeof(old_db_path), 0);
        
        // Update the config with the new path
        safe_strcpy(g_config.db_path, db_path->valuestring, sizeof(g_config.db_path), 0);
        settings_changed = true;
        log_info("Database path changed from %s to %s", old_db_path, g_config.db_path);
        
        // First, stop all HLS streams explicitly to ensure they're properly shut down
        log_info("Stopping all HLS streams before changing database path...");
        
        // Get a list of all active streams on the heap; MAX_STREAMS entries
        // would make this unsafe on the stack.
        char (*active_streams)[MAX_STREAM_NAME] = calloc(g_config.max_streams, MAX_STREAM_NAME);
        if (!active_streams) {
            log_error("handle_post_settings: out of memory for active_streams");
            cJSON_Delete(settings);
            http_response_set_json_error(res, 500, "Internal error");
            return;
        }
        int active_stream_count = 0;

        log_info("Scanning for active streams...");
        for (int i = 0; i < g_config.max_streams; i++) {
            log_info("Checking stream slot %d: name='%s', enabled=%d", 
                    i, g_config.streams[i].name, g_config.streams[i].enabled);
            
            if (g_config.streams[i].name[0] != '\0') {
                // Explicitly stop HLS streaming for all streams, even if they're not enabled
                log_info("Explicitly stopping HLS streaming for stream: %s", g_config.streams[i].name);
                stream_stop_hls(g_config.streams[i].name);
                
                // Only add enabled streams to the active list
                if (g_config.streams[i].enabled) {
                    // Copy the stream name for later use
                    safe_strcpy(active_streams[active_stream_count], g_config.streams[i].name, MAX_STREAM_NAME, 0);
                    log_info("Added active stream %d: %s", active_stream_count, active_streams[active_stream_count]);
                    active_stream_count++;
                    
                    // Stop the stream
                    log_info("Stopping stream: %s", g_config.streams[i].name);
                    
                    // Get the stream handle
                    stream_handle_t stream = get_stream_by_name(g_config.streams[i].name);
                    if (stream) {
                        // Stop the stream
                        if (stop_stream(stream) == 0) {
                            log_info("Stream stopped: %s", g_config.streams[i].name);
                        } else {
                            log_warn("Failed to stop stream: %s", g_config.streams[i].name);
                        }
                    } else {
                        log_warn("Failed to get stream handle for: %s", g_config.streams[i].name);
                    }
                }
            }
        }
        
        log_info("Found %d active streams", active_stream_count);
        
        // Wait a bit to ensure all streams are fully stopped
        log_info("Waiting for streams to fully stop...");
        sleep(2);
        
        // We need to restart the database and stream manager
        log_info("Shutting down stream manager to change database path...");
        shutdown_stream_manager();

        // Persist any audit summaries buffered against the database we are
        // about to close: audit_log_decision_modes_init() below reallocates
        // the summary table from scratch on whichever database ends up live,
        // and would otherwise silently drop pending counts.
        audit_log_flush_summaries(false);

        log_info("Shutting down database...");
        shutdown_database();

        log_info("Initializing database with new path: %s", g_config.db_path);
        if (init_database(g_config.db_path) != 0) {
            log_error("Failed to initialize database with new path, reverting to old path");

            // Revert to the old path
            safe_strcpy(g_config.db_path, old_db_path, sizeof(g_config.db_path), 0);

            // Try to reinitialize with the old path
            if (init_database(g_config.db_path) != 0) {
                log_error("Failed to reinitialize database with old path, database may be unavailable");
            } else {
                log_info("Successfully reinitialized database with old path");
                // Reload decision modes (and reallocate a fresh summary
                // table) against the database that is actually live again.
                audit_log_decision_modes_init();
            }

            // Reinitialize stream manager
            if (init_stream_manager(g_config.max_streams) != 0) {
                log_error("Failed to reinitialize stream manager");
            } else {
                log_info("Successfully reinitialized stream manager");
            }

            // Send error response
            free(active_streams);
            cJSON_Delete(settings);
            http_response_set_json_error(res, 500, "Failed to initialize database with new path");
            return;
        }

        // Reload decision modes (and reallocate a fresh summary table) from
        // the newly active database; the in-memory copies otherwise still
        // belong to the database this handler just closed.
        audit_log_decision_modes_init();

        log_info("Reinitializing stream manager...");
        if (init_stream_manager(g_config.max_streams) != 0) {
            log_error("Failed to reinitialize stream manager");

            // Send error response
            free(active_streams);
            cJSON_Delete(settings);
            http_response_set_json_error(res, 500, "Failed to reinitialize stream manager");
            return;
        }
        
        // Restart streams from configuration
        log_info("Restarting streams from configuration...");
        
        // Restart all streams that were previously active
        log_info("Active stream count: %d", active_stream_count);
        for (int i = 0; i < active_stream_count; i++) {
            log_info("Processing active stream %d: %s", i, active_streams[i]);
            log_info("Restarting stream: %s", active_streams[i]);
            
            // Get the stream handle
            stream_handle_t stream = get_stream_by_name(active_streams[i]);
            if (stream) {
                // Get the stream configuration
                stream_config_t config;
                if (get_stream_config(stream, &config) != 0) {
                    log_error("Failed to get stream configuration for %s", active_streams[i]);
                    continue;
                }
                
                // Start the stream
                if (start_stream(stream) == 0) {
                    log_info("Stream restarted: %s", active_streams[i]);
                    
                    // Explicitly start HLS streaming if enabled
                    if (config.streaming_enabled) {
                        log_info("Starting HLS streaming for stream: %s", active_streams[i]);
                        
                        // Try multiple times to start HLS streaming
                        bool hls_started = false;
                        for (int retry = 0; retry < 3 && !hls_started; retry++) {
                            if (retry > 0) {
                                log_info("Retry %d starting HLS streaming for stream: %s", retry, active_streams[i]);
                                // Wait a bit before retrying
                                usleep(500000); // 500ms
                            }
                            
                            if (stream_start_hls(active_streams[i]) == 0) {
                                log_info("HLS streaming started for stream: %s", active_streams[i]);
                                hls_started = true;
                            } else {
                                log_warn("Failed to start HLS streaming for stream: %s (attempt %d/3)", 
                                        active_streams[i], retry + 1);
                            }
                        }
                        
                        if (!hls_started) {
                            log_error("Failed to start HLS streaming for stream: %s after multiple attempts", 
                                    active_streams[i]);
                        }
                    }
                } else {
                    log_warn("Failed to restart stream: %s", active_streams[i]);
                }
            } else {
                log_warn("Failed to get stream handle for: %s", active_streams[i]);
                
                // Try to find the stream configuration in the global config
                const stream_config_t *config = NULL;
                for (int j = 0; j < g_config.max_streams; j++) {
                    if (strcmp(g_config.streams[j].name, active_streams[i]) == 0) {
                        config = &g_config.streams[j];
                        break;
                    }
                }
                
                if (config) {
                    // Try to add the stream first
                    stream = add_stream(config);
                    if (stream) {
                        log_info("Added stream: %s", active_streams[i]);
                        
                        // Start the stream
                        if (start_stream(stream) == 0) {
                            log_info("Stream started: %s", active_streams[i]);
                            
                            // Explicitly start HLS streaming if enabled
                            if (config->streaming_enabled) {
                                log_info("Starting HLS streaming for stream: %s", active_streams[i]);
                                
                                // Try multiple times to start HLS streaming
                                bool hls_started = false;
                                for (int retry = 0; retry < 3 && !hls_started; retry++) {
                                    if (retry > 0) {
                                        log_info("Retry %d starting HLS streaming for stream: %s", retry, active_streams[i]);
                                        // Wait a bit before retrying
                                        usleep(500000); // 500ms
                                    }
                                    
                                    if (stream_start_hls(active_streams[i]) == 0) {
                                        log_info("HLS streaming started for stream: %s", active_streams[i]);
                                        hls_started = true;
                                    } else {
                                        log_warn("Failed to start HLS streaming for stream: %s (attempt %d/3)", 
                                                active_streams[i], retry + 1);
                                    }
                                }
                                
                                if (!hls_started) {
                                    log_error("Failed to start HLS streaming for stream: %s after multiple attempts", 
                                            active_streams[i]);
                                }
                            }
                        } else {
                            log_warn("Failed to start stream: %s", active_streams[i]);
                        }
                    } else {
                        log_error("Failed to add stream: %s", active_streams[i]);
                    }
                } else {
                    log_error("Failed to find configuration for stream: %s", active_streams[i]);
                }
            }
        }
        
        // Wait a bit to ensure all streams have time to start
        log_info("Waiting for streams to fully start...");
        sleep(2);
        
        // Force restart all HLS streams to ensure they're properly started
        log_info("Force restarting all HLS streams to ensure they're properly started...");
        for (int i = 0; i < active_stream_count; i++) {
            log_info("Force restarting HLS for active stream %d: %s", i, active_streams[i]);
            
            // Get the stream handle
            stream_handle_t stream = get_stream_by_name(active_streams[i]);
            if (stream) {
                // Get the stream configuration
                stream_config_t config;
                if (get_stream_config(stream, &config) != 0) {
                    log_error("Failed to get stream configuration for %s", active_streams[i]);
                    continue;
                }
                
                // Explicitly restart HLS streaming if enabled
                if (config.streaming_enabled) {
                    log_info("Force restarting HLS streaming for stream: %s", active_streams[i]);
                    
                    // First stop the HLS stream
                    if (stream_stop_hls(active_streams[i]) != 0) {
                        log_warn("Failed to stop HLS stream for restart: %s", active_streams[i]);
                    }

                    // Wait a bit to ensure the stream is fully stopped
                    usleep(500000); // 500ms

                    // Start the HLS stream again
                    if (stream_start_hls(active_streams[i]) == 0) {
                        log_info("HLS streaming force restarted for stream: %s", active_streams[i]);
                    } else {
                        log_warn("Failed to force restart HLS streaming for stream: %s", active_streams[i]);
                    }
                } else {
                    log_warn("Streaming not enabled for stream: %s", active_streams[i]);
                }
            } else {
                log_warn("Failed to get stream handle for force restart: %s", active_streams[i]);
            }
        }
        
        // Always start all streams from the database after changing the database path
        log_info("Starting all streams from the database after changing database path...");
        
        // Get all stream configurations from the database (heap-allocated)
        stream_config_t *db_streams = calloc(g_config.max_streams, sizeof(stream_config_t));
        if (!db_streams) {
            log_error("handle_post_settings: out of memory for db_streams");
            free(active_streams);
            cJSON_Delete(settings);
            http_response_set_json_error(res, 500, "Internal error");
            return;
        }
        int count = get_all_stream_configs(db_streams, g_config.max_streams);
        
        if (count > 0) {
            log_info("Found %d streams in the database", count);
            
            // Start each stream
            for (int i = 0; i < count; i++) {
                if (db_streams[i].name[0] != '\0' && db_streams[i].enabled) {
                    log_info("Starting stream from database: %s (streaming_enabled=%d)", 
                            db_streams[i].name, db_streams[i].streaming_enabled);
                    
                    // Add the stream
                    stream_handle_t stream = add_stream(&db_streams[i]);
                    if (stream) {
                        log_info("Added stream from database: %s", db_streams[i].name);
                        
                        // Start the stream
                        if (start_stream(stream) == 0) {
                            log_info("Started stream from database: %s", db_streams[i].name);
                            
                            // Explicitly start HLS streaming if enabled
                            if (db_streams[i].streaming_enabled) {
                                log_info("Starting HLS streaming for database stream: %s", db_streams[i].name);
                                
                                // Try multiple times to start HLS streaming
                                bool hls_started = false;
                                for (int retry = 0; retry < 3 && !hls_started; retry++) {
                                    if (retry > 0) {
                                        log_info("Retry %d starting HLS streaming for database stream: %s", 
                                                retry, db_streams[i].name);
                                        // Wait a bit before retrying
                                        usleep(500000); // 500ms
                                    }
                                    
                                    if (stream_start_hls(db_streams[i].name) == 0) {
                                        log_info("HLS streaming started for database stream: %s", db_streams[i].name);
                                        hls_started = true;
                                    } else {
                                        log_warn("Failed to start HLS streaming for database stream: %s (attempt %d/3)", 
                                                db_streams[i].name, retry + 1);
                                    }
                                }
                                
                                if (!hls_started) {
                                    log_error("Failed to start HLS streaming for database stream: %s after multiple attempts", 
                                            db_streams[i].name);
                                }
                            } else {
                                log_warn("HLS streaming not enabled for database stream: %s", db_streams[i].name);
                            }
                        } else {
                            log_warn("Failed to start stream from database: %s", db_streams[i].name);
                        }
                    } else {
                        log_error("Failed to add stream from database: %s", db_streams[i].name);
                    }
                }
            }
            
            // Wait a bit to ensure all streams have time to start
            log_info("Waiting for database streams to fully start...");
            sleep(2);
            
            // Force restart all HLS streams to ensure they're properly started
            log_info("Force restarting all HLS streams from database to ensure they're properly started...");
            for (int i = 0; i < count; i++) {
                if (db_streams[i].name[0] != '\0' && db_streams[i].enabled && db_streams[i].streaming_enabled) {
                    log_info("Force restarting HLS for database stream: %s", db_streams[i].name);
                    
                    // First stop the HLS stream
                    if (stream_stop_hls(db_streams[i].name) != 0) {
                        log_warn("Failed to stop HLS stream for restart: %s", db_streams[i].name);
                    }

                    // Wait a bit to ensure the stream is fully stopped
                    usleep(500000); // 500ms

                    // Start the HLS stream again
                    if (stream_start_hls(db_streams[i].name) == 0) {
                        log_info("HLS streaming force restarted for database stream: %s", db_streams[i].name);
                    } else {
                        log_warn("Failed to force restart HLS streaming for database stream: %s", db_streams[i].name);
                    }
                }
            }
        } else {
            log_warn("No streams found in the database");
        }
        free(db_streams);
        free(active_streams);

        log_info("Database path changed successfully");
    }

        // Health settings are staged as one complete policy after every other
        // request validation path above. Nothing active changes on a bad
        // scalar, partial override, wrong unit, or invalid threshold order.
        system_health_policy_t health_candidate;
        system_health_policy_settings_t prior_health_settings = g_config.health;
        char *health_canonical = NULL;
        bool persist_health_overrides = false;
        char health_error[SYSTEM_HEALTH_POLICY_ERROR_LENGTH];
        int health_update = prepare_health_policy_update(
            settings, &health_candidate, &health_canonical,
            &persist_health_overrides, health_error);
        if (health_update < 0) {
            cJSON_Delete(settings);
            http_response_set_json_error(
                res, health_update == -1 ? 400 : 500, health_error);
            return;
        }
        if (health_update == 1) {
            g_config.health = health_candidate.settings;
            settings_changed = true;
        }

        // Save settings if changed
        if (settings_changed) {
            // Use the loaded config path - save_config will handle this automatically
            const char* config_path = get_loaded_config_path();
            log_info("Saving configuration to file: %s", config_path ? config_path : "default path");
            
            // Print the current database path to verify it's set correctly
            log_info("Current database path before saving: %s", g_config.db_path);
            
            int save_result = save_config(&g_config, config_path);
            if (save_result != 0) {
                if (health_update == 1) g_config.health = prior_health_settings;
                free(health_canonical);
                log_error("Failed to save configuration, error code: %d", save_result);
                cJSON_Delete(settings);
                http_response_set_json_error(res, 500, "Failed to save configuration");
                return;
            }
            
            log_info("Configuration saved successfully");

            if (health_update == 1) {
                char *previous_overrides = NULL;
                size_t previous_overrides_length = 0;
                int previous_result = 1;
                if (persist_health_overrides) {
                    previous_result = db_get_system_setting_alloc(
                        SYSTEM_HEALTH_OVERRIDES_SETTING_KEY,
                        &previous_overrides, &previous_overrides_length);
                    (void)previous_overrides_length;
                    if (previous_result < 0 || db_set_system_setting(
                            SYSTEM_HEALTH_OVERRIDES_SETTING_KEY,
                            health_canonical) != 0) {
                        free(previous_overrides);
                        g_config.health = prior_health_settings;
                        (void)save_config(&g_config, config_path);
                        free(health_canonical);
                        cJSON_Delete(settings);
                        http_response_set_json_error(
                            res, 500, "Failed to persist health overrides");
                        return;
                    }
                }
                if (system_health_policy_replace(&health_candidate,
                                                 health_error) != 0) {
                    if (persist_health_overrides) {
                        db_set_system_setting(
                            SYSTEM_HEALTH_OVERRIDES_SETTING_KEY,
                            previous_result == 0 && previous_overrides
                                ? previous_overrides
                                : "{\"version\":1,\"conditions\":[]}");
                    }
                    free(previous_overrides);
                    g_config.health = prior_health_settings;
                    (void)save_config(&g_config, config_path);
                    free(health_canonical);
                    cJSON_Delete(settings);
                    http_response_set_json_error(
                        res, 500, "Failed to activate health policy");
                    return;
                }
                free(previous_overrides);
            }

            if (switch_root) {
                const char *path = storage_path->valuestring;
                char uuid[LIGHTNVR_UUID_STRING_SIZE];
                storage_target_t target;
                safe_strcpy(g_config.storage_path, path, MAX_PATH_LENGTH, 0);
                if (g_config.record_mp4_directly)
                    safe_strcpy(g_config.mp4_storage_path, path, MAX_PATH_LENGTH, 0);
                if (recording_volume_check(path, new_reserve, new_seconds) ||
                    !recording_volume_valid(path, false) ||
                    db_storage_target_bootstrap_default(path, uuid) ||
                    storage_target_probe_and_publish(uuid, true, &target) != DB_STORAGE_TARGET_OK ||
                    strcmp(target.health_status, "healthy") ||
                    (!recording_policy_changed && save_config(&g_config, config_path))) {
                    safe_strcpy(g_config.storage_path, prior_root, MAX_PATH_LENGTH, 0);
                    safe_strcpy(g_config.mp4_storage_path, prior_mp4, MAX_PATH_LENGTH, 0);
                    const char *old = g_config.record_mp4_directly && prior_mp4[0] ? prior_mp4 : prior_root;
                    if (db_storage_target_bootstrap_default(old, uuid))
                        log_error("Failed to restore previous default recording target");
                    free(health_canonical);
                    cJSON_Delete(settings);
                    http_response_set_json_error(res, 500, "Failed to switch recording directory");
                    return;
                }
            }

            if (recording_policy_changed) {
                config_t candidate = g_config;
                candidate.retention_days = new_days;
                candidate.max_storage_size = new_bytes;
                candidate.recording_segment_seconds = new_seconds;
                candidate.storage_min_free_pct = new_reserve;
                candidate.storage_pressure_warning_pct = new_warning;
                candidate.storage_pressure_critical_pct = new_critical;
                candidate.storage_pressure_emergency_pct = new_emergency;
                if (save_config(&candidate, config_path)) {
                    if (switch_root) {
                        char uuid[LIGHTNVR_UUID_STRING_SIZE];
                        safe_strcpy(g_config.storage_path, prior_root, MAX_PATH_LENGTH, 0);
                        safe_strcpy(g_config.mp4_storage_path, prior_mp4, MAX_PATH_LENGTH, 0);
                        const char *old = g_config.record_mp4_directly && prior_mp4[0] ? prior_mp4 : prior_root;
                        if (db_storage_target_bootstrap_default(old, uuid))
                            log_error("Failed to restore previous default recording target");
                    }
                    free(health_canonical);
                    cJSON_Delete(settings);
                    http_response_set_json_error(res, 500, "Failed to save recording policy");
                    return;
                }
                // Serialize the effective-default change with camera policy writes.
                pthread_mutex_lock(get_db_mutex());
                g_config.retention_days = new_days;
                g_config.max_storage_size = new_bytes;
                g_config.recording_segment_seconds = new_seconds;
                g_config.storage_min_free_pct = new_reserve;
                g_config.storage_pressure_warning_pct = new_warning;
                g_config.storage_pressure_critical_pct = new_critical;
                g_config.storage_pressure_emergency_pct = new_emergency;
                pthread_mutex_unlock(get_db_mutex());
                if (storage_manager_changed) {
                    set_max_storage_size(new_bytes);
                    set_retention_days(new_days);
                    trigger_storage_cleanup(false);
                }
            }

            if (switch_root) storage_set_recording_root(storage_path->valuestring);

            // Do NOT re-read the config from disk here. Every setting above is
            // already applied to g_config in place and persisted by
            // save_config(), so reloading is redundant — and was dangerous: it
            // ran load_default_config(), which free()s the global config.streams
            // array on this libuv worker thread while the main thread is reading
            // config.streams[...] (a use-after-free; ASan caught it in
            // stop_detection_stream_reader). Settings that need more than an
            // in-memory update (e.g. max_streams) already set restart_required
            // and take effect on the next restart.

        } else {
            log_info("No settings changed");
        }
        free(health_canonical);

        // Dispatch go2rtc and MQTT background workers outside settings_changed
        // so that DB-backed overrides (go2rtc_config_override in system_settings)
        // trigger a restart even when no g_config field changed.

        // If go2rtc-related settings changed, spawn background thread
        // to handle start/stop (avoids blocking the API response for 5-15+ seconds)
        if (go2rtc_config_changed) {
            go2rtc_settings_task_t *task = calloc(1, sizeof(go2rtc_settings_task_t));
            if (task) {
                task->becoming_enabled = go2rtc_becoming_enabled;

                pthread_t thread_id;
                pthread_attr_t attr;
                pthread_attr_init(&attr);
                pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);

                if (pthread_create(&thread_id, &attr,
                                   (void *(*)(void *))go2rtc_settings_worker, task) != 0) {
                    log_error("Failed to create go2rtc settings worker thread");
                    free(task);
                } else {
                    log_info("go2rtc settings change dispatched to background thread (becoming_%s)",
                             go2rtc_becoming_enabled ? "enabled" : "disabled");
                }
                pthread_attr_destroy(&attr);
            } else {
                log_error("Failed to allocate go2rtc settings task");
            }
        }

        // If MQTT-related settings changed, spawn background thread
        // to handle cleanup + reinit (avoids blocking the API response)
        if (mqtt_config_changed) {
            mqtt_settings_task_t *task = calloc(1, sizeof(mqtt_settings_task_t));
            if (task) {
                task->mqtt_now_enabled = g_config.mqtt_enabled;

                pthread_t thread_id;
                pthread_attr_t attr;
                pthread_attr_init(&attr);
                pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);

                if (pthread_create(&thread_id, &attr,
                                   mqtt_settings_worker, task) != 0) {
                    log_error("Failed to create MQTT settings worker thread");
                    free(task);
                } else {
                    log_info("MQTT settings change dispatched to background thread");
                }
                pthread_attr_destroy(&attr);
            } else {
                log_error("Failed to allocate MQTT settings task");
            }
        }
    
    // Clean up
    cJSON_Delete(settings);
    
    // Create success response using cJSON
    cJSON *success = cJSON_CreateObject();
    if (!success) {
        log_error("Failed to create success JSON object");
        http_response_set_json_error(res, 500, "Failed to create success JSON");
        return;
    }
    
    cJSON_AddBoolToObject(success, "success", true);
    cJSON_AddBoolToObject(success, "restart_required", restart_required);

    if (restart_required) {
        if (web_thread_pool_restart_required) {
            cJSON_AddStringToObject(success, "restart_required_message",
                                    "Worker thread pool size was saved, but LightNVR must be restarted before the new thread pool takes effect.");
        }
    }
    
    // Convert to string
    char *json_str = cJSON_PrintUnformatted(success);
    if (!json_str) {
        log_error("Failed to convert success JSON to string");
        cJSON_Delete(success);
        http_response_set_json_error(res, 500, "Failed to convert success JSON to string");
        return;
    }
    
    // Send response
    http_response_set_json(res, 200, json_str);
    
    // Clean up
    free(json_str);
    cJSON_Delete(success);
    
    log_info("Successfully handled POST /api/settings request");
}

/* ---------------------------------------------------------------------------
 * Layout background image (Nx Witness style map/plan behind the cameras)
 *
 * GET    /api/live-layouts/<id>/background   the picture (owner, shared users, admins)
 * POST   /api/live-layouts/<id>/background   raw JPEG/PNG/WebP body, at most 1 MB (owner)
 * DELETE /api/live-layouts/<id>/background   remove it (owner)
 * ------------------------------------------------------------------------ */

#define LIVE_LAYOUT_BACKGROUND_MAX_BYTES (1024 * 1024)

static bool get_layout_id_from_background_path(const http_request_t *req, char *layout_id, size_t size) {
    char param[LIVE_LAYOUT_ID_MAX_LEN + 32] = {0};
    if (http_request_extract_path_param(req, "/api/live-layouts/", param, sizeof(param)) != 0) return false;
    char *slash = strchr(param, '/');
    if (slash) *slash = '\0';
    snprintf(layout_id, size, "%s", param);
    return is_valid_layout_id(layout_id);
}

static void live_layout_background_path(const char *layout_id, char *path, size_t size) {
    snprintf(path, size, "%s/layout-backgrounds/%s.img", g_config.storage_path, layout_id);
}

static cJSON *load_stored_live_layouts(void) {
    char *layouts_json = calloc(1, LIVE_LAYOUTS_MAX_BYTES);
    cJSON *stored = NULL;
    if (layouts_json && db_get_system_setting(LIVE_LAYOUTS_SETTING_KEY, layouts_json, LIVE_LAYOUTS_MAX_BYTES) == 0 &&
        layouts_json[0] != '\0') {
        stored = cJSON_Parse(layouts_json);
    }
    free(layouts_json);
    return stored;
}

static const char *sniff_image_type(const unsigned char *data, size_t len) {
    if (len >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF) return "image/jpeg";
    if (len >= 8 && memcmp(data, "\x89PNG\r\n\x1a\n", 8) == 0) return "image/png";
    if (len >= 12 && memcmp(data, "RIFF", 4) == 0 && memcmp(data + 8, "WEBP", 4) == 0) return "image/webp";
    return NULL;
}

void handle_get_live_layout_background(const http_request_t *req, http_response_t *res) {
    user_t user;
    if (!httpd_check_viewer_access(req, &user)) {
        http_response_set_json_error(res, 401, "Unauthorized");
        return;
    }
    char layout_id[LIVE_LAYOUT_ID_MAX_LEN + 1];
    if (!get_layout_id_from_background_path(req, layout_id, sizeof(layout_id))) {
        http_response_set_json_error(res, 400, "Invalid layout id");
        return;
    }
    cJSON *stored = load_stored_live_layouts();
    cJSON *layout = stored ? find_live_layout_by_id(cJSON_GetObjectItem(stored, "layouts"), layout_id) : NULL;
    bool allowed = layout && (get_live_layout_user_id(layout) == user.id || user.role == USER_ROLE_ADMIN ||
                              live_layout_shared_with(layout, user.id));
    cJSON_Delete(stored);
    if (!allowed) {
        http_response_set_json_error(res, 404, "Layout not found");
        return;
    }

    char path[MAX_PATH_LENGTH];
    live_layout_background_path(layout_id, path, sizeof(path));
    FILE *file = fopen(path, "rb");
    unsigned char head[16] = {0};
    size_t head_len = file ? fread(head, 1, sizeof(head), file) : 0;
    if (file) fclose(file);
    const char *type = sniff_image_type(head, head_len);
    if (!type) {
        http_response_set_json_error(res, 404, "This layout has no background");
        return;
    }
    if (http_serve_file(req, res, path, type, "Cache-Control: private, max-age=86400\r\n") != 0) {
        http_response_set_json_error(res, 500, "Failed to send the background");
    }
}

// Load layouts, find one the user owns; on failure sets the response and returns NULL
static cJSON *load_owned_layout_for_background(const http_request_t *req, http_response_t *res, user_t *user,
                                               char *layout_id, size_t id_size, cJSON **stored_out) {
    if (!httpd_check_viewer_access(req, user)) {
        http_response_set_json_error(res, 401, "Unauthorized");
        return NULL;
    }
    if (!get_layout_id_from_background_path(req, layout_id, id_size)) {
        http_response_set_json_error(res, 400, "Invalid layout id");
        return NULL;
    }
    cJSON *stored = load_stored_live_layouts();
    cJSON *layout = stored ? find_live_layout_by_id(cJSON_GetObjectItem(stored, "layouts"), layout_id) : NULL;
    int64_t owner = layout ? get_live_layout_user_id(layout) : LIVE_LAYOUT_UNOWNED_USER_ID;
    if (!layout || (owner != user->id && !(owner == LIVE_LAYOUT_UNOWNED_USER_ID && user->role == USER_ROLE_ADMIN))) {
        cJSON_Delete(stored);
        http_response_set_json_error(res, 404, "Layout not found");
        return NULL;
    }
    if (cJSON_IsTrue(cJSON_GetObjectItem(layout, "locked"))) {
        cJSON_Delete(stored);
        http_response_set_json_error(res, 409, "This layout is locked. Unlock it before changing its background.");
        return NULL;
    }
    *stored_out = stored;
    return layout;
}

static void respond_with_layout_background(http_response_t *res, cJSON *stored, cJSON *layout) {
    char *json = cJSON_PrintUnformatted(stored);
    if (!json || db_set_system_setting(LIVE_LAYOUTS_SETTING_KEY, json) != 0) {
        free(json);
        http_response_set_json_error(res, 500, "Failed to save the layout");
        return;
    }
    free(json);
    cJSON *background = cJSON_GetObjectItem(layout, "background");
    cJSON *reply = cJSON_CreateObject();
    cJSON_AddItemToObject(reply, "background", background ? cJSON_Duplicate(background, true) : cJSON_CreateNull());
    char *reply_json = cJSON_PrintUnformatted(reply);
    cJSON_Delete(reply);
    http_response_set_json(res, 200, reply_json ? reply_json : "{}");
    free(reply_json);
}

void handle_post_live_layout_background(const http_request_t *req, http_response_t *res) {
    user_t user;
    char layout_id[LIVE_LAYOUT_ID_MAX_LEN + 1];
    cJSON *stored = NULL;
    cJSON *layout = load_owned_layout_for_background(req, res, &user, layout_id, sizeof(layout_id), &stored);
    if (!layout) return;

    if (!req->body || req->body_len == 0 || req->body_len > LIVE_LAYOUT_BACKGROUND_MAX_BYTES ||
        !sniff_image_type(req->body, req->body_len)) {
        cJSON_Delete(stored);
        http_response_set_json_error(res, 400, "Send a JPEG, PNG or WebP picture of at most 1 MB");
        return;
    }

    char dir[MAX_PATH_LENGTH];
    snprintf(dir, sizeof(dir), "%s/layout-backgrounds", g_config.storage_path);
    mkdir(dir, 0755);
    char path[MAX_PATH_LENGTH];
    live_layout_background_path(layout_id, path, sizeof(path));
    FILE *file = fopen(path, "wb");
    bool written = file && fwrite(req->body, 1, req->body_len, file) == req->body_len;
    if (file) fclose(file);
    if (!written) {
        cJSON_Delete(stored);
        http_response_set_json_error(res, 500, "Failed to store the background");
        return;
    }

    cJSON *old_background = cJSON_GetObjectItem(layout, "background");
    const cJSON *old_opacity = cJSON_GetObjectItem(old_background, "opacity");
    double opacity = cJSON_IsNumber(old_opacity) ? old_opacity->valuedouble : 0.6;
    cJSON_DeleteItemFromObject(layout, "background");
    cJSON *background = cJSON_AddObjectToObject(layout, "background");
    cJSON_AddNumberToObject(background, "version", (double)time(NULL));
    cJSON_AddNumberToObject(background, "opacity", opacity);
    log_info("Layout %s background updated by %s (%zu bytes)", layout_id, user.username, req->body_len);
    respond_with_layout_background(res, stored, layout);
    cJSON_Delete(stored);
}

void handle_delete_live_layout_background(const http_request_t *req, http_response_t *res) {
    user_t user;
    char layout_id[LIVE_LAYOUT_ID_MAX_LEN + 1];
    cJSON *stored = NULL;
    cJSON *layout = load_owned_layout_for_background(req, res, &user, layout_id, sizeof(layout_id), &stored);
    if (!layout) return;

    char path[MAX_PATH_LENGTH];
    live_layout_background_path(layout_id, path, sizeof(path));
    unlink(path);
    cJSON_DeleteItemFromObject(layout, "background");
    log_info("Layout %s background removed by %s", layout_id, user.username);
    respond_with_layout_background(res, stored, layout);
    cJSON_Delete(stored);
}
