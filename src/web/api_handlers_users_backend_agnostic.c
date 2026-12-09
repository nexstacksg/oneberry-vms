/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2026 OpenSensor Engineering and LightNVR contributors
 *
 * This file is part of LightNVR <https://github.com/opensensor/lightNVR>.
 */

#define _XOPEN_SOURCE
#define _GNU_SOURCE

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <ctype.h>
#include <errno.h>
#include <sqlite3.h>
#include <cjson/cJSON.h>

#include "web/api_handlers_auth.h"
#include "web/api_handlers_users.h"
#include "web/httpd_utils.h"
#include "web/request_response.h"
#define LOG_COMPONENT "UsersAPI"
#include "core/logger.h"
#include "utils/strings.h"
#include "database/db_auth.h"
#include "database/db_authorization.h"
#include "database/db_camera_tags.h"
#include "database/db_core.h"
#include "database/db_schema_cache.h"

/* User IDs are literal positive decimal int64 values. Parse the raw route
 * so URL decoding cannot hide a NUL, separator, sign, or whitespace. */
static bool extract_user_id(const http_request_t *req, http_response_t *res,
                            const char *suffix, int64_t *user_id) {
    const char *prefix = "/api/auth/users/";
    const char *id = req->path;
    if (strncmp(id, prefix, strlen(prefix)) != 0) goto invalid;
    id += strlen(prefix);
    if (*id < '0' || *id > '9') goto invalid;

    errno = 0;
    char *end = NULL;
    long long parsed = strtoll(id, &end, 10);
    if (errno == ERANGE || parsed <= 0 || parsed > INT64_MAX ||
        strncmp(end, suffix, strlen(suffix)) != 0) goto invalid;
    end += strlen(suffix);
    /* Keep the existing optional trailing slash and query-string support. */
    while (*end == '/') ++end;
    if (*end != '\0' && *end != '?') goto invalid;
    *user_id = (int64_t)parsed;
    return true;

invalid:
    http_response_set_json_error(res, 400, "Invalid user ID");
    return false;
}

/*
 * Role + allowed_tags compatibility for the Oneberry web UI.
 *
 * The UI still manages camera access as a role plus a comma-separated list of
 * camera groups (stream tags) per user: allowed_tags is null for "all cameras",
 * a string for "only cameras carrying one of these tags", and "" for "no
 * cameras". Access itself is decided by authorization grants, so these helpers
 * translate both ways, in the shape db_authorization_migrate_legacy_users()
 * produces: one grant of the built-in role for the user's legacy role, scoped
 * to all cameras or to a tag_any selector. A user restricted to no tags has no
 * grants at all.
 */
#define LEGACY_ACCESS_MAX_TAGS 64 /* FLEET_SELECTOR_MAX_VALUES */

typedef struct {
    bool unrestricted; /* an all-cameras grant */
    int tag_count;
    char tag_uuids[LEGACY_ACCESS_MAX_TAGS][CAMERA_UUID_STRING_SIZE];
} legacy_access_t;

static const char *built_in_role_uuid_for_legacy_role(user_role_t role);

static bool legacy_access_has_tag(const legacy_access_t *access, const char *uuid) {
    for (int i = 0; i < access->tag_count; i++) {
        if (strcmp(access->tag_uuids[i], uuid) == 0) return true;
    }
    return false;
}

/* Returns false when the list is already full. Duplicates are ignored. */
static bool legacy_access_add_tag(legacy_access_t *access, const char *uuid) {
    if (!uuid || uuid[0] == '\0' || legacy_access_has_tag(access, uuid)) return true;
    if (access->tag_count >= LEGACY_ACCESS_MAX_TAGS) return false;
    safe_strcpy(access->tag_uuids[access->tag_count++], uuid,
                CAMERA_UUID_STRING_SIZE, 0);
    return true;
}

static bool legacy_access_equal(const legacy_access_t *a, const legacy_access_t *b) {
    if (a->unrestricted != b->unrestricted) return false;
    if (a->unrestricted) return true;
    if (a->tag_count != b->tag_count) return false;
    for (int i = 0; i < a->tag_count; i++) {
        if (!legacy_access_has_tag(b, a->tag_uuids[i])) return false;
    }
    return true;
}

/* Load every camera tag. Returns the count (0 with *tags_out NULL when there
 * are none) or -1 on error; the caller frees *tags_out. */
static int legacy_access_load_tags(camera_tag_t **tags_out) {
    *tags_out = NULL;
    int count = db_camera_tag_count();
    if (count < 0) return -1;
    if (count == 0) return 0;
    int capacity = count + 16; /* tags may be added between the two queries */
    camera_tag_t *tags = calloc((size_t)capacity, sizeof(*tags));
    if (!tags) return -1;
    int loaded = db_camera_tag_list(tags, capacity);
    if (loaded <= 0) {
        free(tags);
        return loaded < 0 ? -1 : 0;
    }
    *tags_out = tags;
    return loaded;
}

/* Read the user's grants back as the legacy view. Grants the legacy model
 * cannot express (collections, other selector operators) are left out. */
static bool legacy_access_load(int64_t user_id, legacy_access_t *access) {
    memset(access, 0, sizeof(*access));
    char mode[USER_AUTHORIZATION_MODE_MAX] = {0};
    authorization_grant_t *grants = NULL;
    int grant_count = 0;
    int64_t policy_version = 0;
    if (db_authorization_get_user_policy(user_id, mode, &grants, &grant_count,
                                         &policy_version) != DB_AUTHORIZATION_OK) {
        return false;
    }
    if (strcmp(mode, "policy") != 0) {
        /* Legacy-role evaluation is not limited to a camera set. */
        access->unrestricted = true;
        free(grants);
        return true;
    }
    for (int i = 0; i < grant_count; i++) {
        if (!grants[i].enabled) continue;
        if (strcmp(grants[i].scope_type, "all") == 0) {
            access->unrestricted = true;
            continue;
        }
        if (strcmp(grants[i].scope_type, "selector") != 0) continue;
        cJSON *selector = cJSON_Parse(grants[i].selector_json);
        const cJSON *expression = selector
            ? cJSON_GetObjectItemCaseSensitive(selector, "expression") : NULL;
        const cJSON *op = expression
            ? cJSON_GetObjectItemCaseSensitive(expression, "op") : NULL;
        const cJSON *uuids = expression
            ? cJSON_GetObjectItemCaseSensitive(expression, "uuids") : NULL;
        if (cJSON_IsString(op) && op->valuestring &&
            strcmp(op->valuestring, "tag_any") == 0 && cJSON_IsArray(uuids)) {
            const cJSON *item = NULL;
            cJSON_ArrayForEach(item, uuids) {
                if (cJSON_IsString(item) && item->valuestring) {
                    (void)legacy_access_add_tag(access, item->valuestring);
                }
            }
        }
        cJSON_Delete(selector);
    }
    free(grants);
    return true;
}

/*
 * Resolve a comma-separated tag list to tag UUIDs. A tag that does not exist
 * yet is created, so a group can be given to a user before any camera is in it.
 * Returns 0 on success, -1 on error and -2 when the list is too long or holds
 * a label that cannot be a tag.
 */
static int legacy_access_from_tags(const char *csv, legacy_access_t *access) {
    memset(access, 0, sizeof(*access));
    if (!csv || csv[0] == '\0') return 0;

    char *copy = strdup(csv);
    if (!copy) return -1;
    camera_tag_t *tags = NULL;
    int tag_count = legacy_access_load_tags(&tags);
    if (tag_count < 0) {
        free(copy);
        return -1;
    }

    int result = 0;
    char *saveptr = NULL;
    for (char *item = strtok_r(copy, ",", &saveptr); item && result == 0;
         item = strtok_r(NULL, ",", &saveptr)) {
        while (*item && isspace((unsigned char)*item)) item++;
        size_t length = strlen(item);
        while (length > 0 && isspace((unsigned char)item[length - 1])) {
            item[--length] = '\0';
        }
        if (length == 0) continue;
        if (length >= CAMERA_TAG_LABEL_MAX) {
            result = -2;
            break;
        }

        const char *uuid = NULL;
        for (int i = 0; i < tag_count; i++) {
            if (strcasecmp(tags[i].label, item) == 0) {
                uuid = tags[i].uuid;
                break;
            }
        }
        camera_tag_t created;
        if (!uuid) {
            memset(&created, 0, sizeof(created));
            safe_strcpy(created.label, item, sizeof(created.label), 0);
            db_camera_tag_result_t rc = db_camera_tag_create(&created);
            if (rc == DB_CAMERA_TAG_OK && created.uuid[0] != '\0') {
                uuid = created.uuid;
            } else if (rc == DB_CAMERA_TAG_CONFLICT) {
                /* Created meanwhile (or twice in this list): read it back. */
                free(tags);
                tags = NULL;
                tag_count = legacy_access_load_tags(&tags);
                for (int i = 0; i < tag_count; i++) {
                    if (strcasecmp(tags[i].label, item) == 0) {
                        uuid = tags[i].uuid;
                        break;
                    }
                }
                if (tag_count < 0) tag_count = 0;
                if (!uuid) {
                    result = -1;
                    break;
                }
            } else {
                result = rc == DB_CAMERA_TAG_INVALID ? -2 : -1;
                break;
            }
        }
        if (!legacy_access_add_tag(access, uuid)) result = -2;
    }

    free(tags);
    free(copy);
    return result;
}

/* Replace the user's grants with the legacy role + camera scope. */
static bool legacy_access_apply(int64_t user_id, user_role_t role,
                                const legacy_access_t *access) {
    const char *role_uuid = built_in_role_uuid_for_legacy_role(role);
    if (!role_uuid || !access) return false;

    authorization_grant_input_t *grant = calloc(1, sizeof(*grant));
    if (!grant) return false;
    int grant_count = 0;
    safe_strcpy(grant->role_uuid, role_uuid, sizeof(grant->role_uuid), 0);
    if (access->unrestricted) {
        safe_strcpy(grant->scope_type, "all", sizeof(grant->scope_type), 0);
        grant_count = 1;
    } else if (access->tag_count > 0) {
        cJSON *root = cJSON_CreateObject();
        cJSON *expression = root ? cJSON_AddObjectToObject(root, "expression") : NULL;
        cJSON *uuids = expression ? cJSON_AddArrayToObject(expression, "uuids") : NULL;
        bool built = uuids != NULL &&
            cJSON_AddNumberToObject(root, "version", 1) != NULL &&
            cJSON_AddStringToObject(expression, "op", "tag_any") != NULL;
        for (int i = 0; built && i < access->tag_count; i++) {
            cJSON *value = cJSON_CreateString(access->tag_uuids[i]);
            if (!value || !cJSON_AddItemToArray(uuids, value)) {
                cJSON_Delete(value);
                built = false;
            }
        }
        char *selector = built ? cJSON_PrintUnformatted(root) : NULL;
        cJSON_Delete(root);
        if (!selector || strlen(selector) >= sizeof(grant->selector_json)) {
            free(selector);
            free(grant);
            return false;
        }
        safe_strcpy(grant->scope_type, "selector", sizeof(grant->scope_type), 0);
        safe_strcpy(grant->selector_json, selector, sizeof(grant->selector_json), 0);
        free(selector);
        grant_count = 1;
    }

    bool applied = false;
    for (int attempt = 0; attempt < 3; attempt++) {
        int64_t version = 0;
        int64_t new_version = 0;
        if (db_authorization_get_policy_version(&version) != 0) break;
        db_authorization_result_t result =
            db_authorization_replace_user_policy(
                user_id, "policy", grant_count > 0 ? grant : NULL, grant_count,
                version, &new_version);
        if (result == DB_AUTHORIZATION_OK) {
            applied = true;
            break;
        }
        if (result != DB_AUTHORIZATION_STALE) break;
    }
    free(grant);
    return applied;
}

/* Add "allowed_tags" the way the UI reads it: null = all cameras, otherwise
 * the comma-separated labels of the tags the user is limited to. */
static void legacy_access_add_json(cJSON *json, const user_t *user) {
    legacy_access_t *access = calloc(1, sizeof(*access));
    if (!access || !legacy_access_load(user->id, access) || access->unrestricted) {
        /* Unknown is reported like "unrestricted" only for display; access
         * decisions never read this field. */
        cJSON_AddNullToObject(json, "allowed_tags");
        free(access);
        return;
    }

    camera_tag_t *tags = NULL;
    int tag_count = access->tag_count > 0 ? legacy_access_load_tags(&tags) : 0;
    size_t capacity = (size_t)access->tag_count * (CAMERA_TAG_LABEL_MAX + 1) + 1;
    char *labels = calloc(1, capacity);
    if (labels) {
        for (int i = 0; i < access->tag_count; i++) {
            for (int j = 0; j < tag_count; j++) {
                if (strcmp(tags[j].uuid, access->tag_uuids[i]) != 0) continue;
                if (labels[0] != '\0') safe_strcat(labels, ",", capacity);
                safe_strcat(labels, tags[j].label, capacity);
                break;
            }
        }
    }
    cJSON_AddStringToObject(json, "allowed_tags", labels ? labels : "");
    free(labels);
    free(tags);
    free(access);
}

/**
 * @brief Convert a user_t struct to a cJSON object
 *
 * The legacy API key is deliberately left out. It is a one-time secret, returned
 * only by POST /api/auth/users/:id/api-key when it is generated.
 *
 * @param user User struct
 * @return cJSON* JSON object representing the user
 */
static cJSON *user_to_json(const user_t *user) {
    cJSON *json = cJSON_CreateObject();

    cJSON_AddNumberToObject(json, "id", (double)user->id);
    cJSON_AddStringToObject(json, "username", user->username);
    cJSON_AddStringToObject(json, "email", user->email);
    cJSON_AddNumberToObject(json, "role", user->role);
    cJSON_AddStringToObject(json, "role_name", db_auth_get_role_name(user->role));

    cJSON_AddNumberToObject(json, "created_at", (double)user->created_at);
    cJSON_AddNumberToObject(json, "updated_at", (double)user->updated_at);
    cJSON_AddNumberToObject(json, "last_login", (double)user->last_login);
    cJSON_AddBoolToObject(json, "is_active", user->is_active);
    cJSON_AddBoolToObject(json, "password_change_locked", user->password_change_locked);
    cJSON_AddBoolToObject(json, "must_change_password", user->must_change_password);
    cJSON_AddBoolToObject(json, "totp_enabled", user->totp_enabled);
    cJSON_AddStringToObject(
        json, "authorization_mode",
        user->authorization_mode[0] ? user->authorization_mode : "legacy");

    if (user->has_login_cidr_restriction) {
        cJSON_AddStringToObject(json, "allowed_login_cidrs", user->allowed_login_cidrs);
    } else {
        cJSON_AddNullToObject(json, "allowed_login_cidrs");
    }

    // Tag-based camera access as the UI edits it (derived from the grants)
    legacy_access_add_json(json, user);

    return json;
}

static int prepare_user_select_stmt(sqlite3 *db, const char *suffix, sqlite3_stmt **stmt) {
    if (!db || !suffix || !stmt) {
        return SQLITE_MISUSE;
    }

    bool has_totp = cached_column_exists("users", "totp_enabled");
    bool has_allowed_login_cidrs = cached_column_exists("users", "allowed_login_cidrs");
    bool has_authorization_mode = cached_column_exists("users", "authorization_mode");
    bool has_must_change_password = cached_column_exists("users", "must_change_password");

    char sql[768];
    int written = snprintf(sql, sizeof(sql),
                           "SELECT id, username, email, role, api_key, created_at, "
                           "updated_at, last_login, is_active, password_change_locked, %s, %s, %s, %s "
                           "FROM users %s;",
                           has_must_change_password ? "must_change_password" : "0",
                           has_totp ? "totp_enabled" : "0",
                           has_allowed_login_cidrs ? "allowed_login_cidrs" : "NULL",
                           has_authorization_mode ? "authorization_mode" : "'legacy'",
                           suffix);
    if (written < 0 || (size_t)written >= sizeof(sql)) {
        return SQLITE_TOOBIG;
    }

    return sqlite3_prepare_v2(db, sql, -1, stmt, NULL);
}

static void populate_user_from_stmt(sqlite3_stmt *stmt, user_t *user) {
    memset(user, 0, sizeof(*user));

    user->id = sqlite3_column_int64(stmt, 0);
    safe_strcpy(user->username, (const char *)sqlite3_column_text(stmt, 1), sizeof(user->username), 0);

    const char *email = (const char *)sqlite3_column_text(stmt, 2);
    if (email) {
        safe_strcpy(user->email, email, sizeof(user->email), 0);
    }

    user->role = (user_role_t)sqlite3_column_int(stmt, 3);

    const char *api_key = (const char *)sqlite3_column_text(stmt, 4);
    if (api_key) {
        safe_strcpy(user->api_key, api_key, sizeof(user->api_key), 0);
    }

    user->created_at = sqlite3_column_int64(stmt, 5);
    user->updated_at = sqlite3_column_int64(stmt, 6);
    user->last_login = sqlite3_column_int64(stmt, 7);
    user->is_active = sqlite3_column_int(stmt, 8) != 0;
    user->password_change_locked = sqlite3_column_int(stmt, 9) != 0;
    user->must_change_password = sqlite3_column_int(stmt, 10) != 0;
    user->totp_enabled = sqlite3_column_int(stmt, 11) != 0;

    const char *allowed_login_cidrs = (const char *)sqlite3_column_text(stmt, 12);
    if (allowed_login_cidrs && allowed_login_cidrs[0] != '\0') {
        safe_strcpy(user->allowed_login_cidrs, allowed_login_cidrs, sizeof(user->allowed_login_cidrs), 0);
        user->has_login_cidr_restriction = true;
    }

    const char *authorization_mode =
        (const char *)sqlite3_column_text(stmt, 13);
    safe_strcpy(user->authorization_mode,
                authorization_mode ? authorization_mode : "legacy",
                sizeof(user->authorization_mode), 0);
}

/**
 * @brief Check if the user has permission to generate API key
 *
 * @param req HTTP request
 * @param res HTTP response (error will be set if not permitted)
 * @param target_user_id ID of the user for whom the API key is being generated
 * @return 1 if the user has permission, 0 otherwise (error response already set)
 */
static bool principal_holds_global_action(const user_t *user,
                                          authorization_action_t action) {
    authorization_evaluation_t evaluation;
    return user && authorization_evaluate(user, action, NULL, &evaluation) == 0 &&
           evaluation.decision == AUTHZ_DECISION_ALLOW;
}

static const char *built_in_role_uuid_for_legacy_role(user_role_t role) {
    switch (role) {
        case USER_ROLE_ADMIN: return "00000000-0000-4000-8000-000000000001";
        case USER_ROLE_USER: return "00000000-0000-4000-8000-000000000002";
        case USER_ROLE_VIEWER: return "00000000-0000-4000-8000-000000000003";
        case USER_ROLE_API: return "00000000-0000-4000-8000-000000000004";
        default: return NULL;
    }
}

/* Initial built-in policies grant every action over all cameras. Check each
 * action at that scope, just as the authorization-grant endpoint does. */
static bool authorize_initial_user_role(const http_request_t *req,
                                        http_response_t *res, user_role_t role) {
    user_t requester;
    if (!httpd_check_action_access(req, &requester)) {
        http_response_set_json_error(res, 401, "Unauthorized");
        return false;
    }
    if (requester.authenticated_via_scoped_token) {
        http_response_set_json_error(res, 403, "Scoped API tokens cannot create users");
        return false;
    }
    authorization_role_t initial_role;
    const char *uuid = built_in_role_uuid_for_legacy_role(role);
    if (!uuid || db_authorization_role_get(uuid, &initial_role) != DB_AUTHORIZATION_OK) {
        http_response_set_json_error(res, 500, "Failed to resolve initial user role");
        return false;
    }
    for (int action = 0; action < AUTHZ_ACTION_COUNT; action++) {
        if (!(initial_role.action_mask & authorization_action_bit((authorization_action_t)action))) continue;
        authorization_evaluation_t evaluation;
        if (authorization_evaluate(&requester, (authorization_action_t)action,
                                    NULL, &evaluation) != 0) {
            http_response_set_json_error(res, 500, "Failed to evaluate initial user role");
            return false;
        }
        if (evaluation.decision != AUTHZ_DECISION_ALLOW) {
            http_response_set_json_error(res, 403,
                "Initial user role exceeds your authority or camera scope");
            return false;
        }
    }
    return true;
}

static int check_generate_api_key_permission(const http_request_t *req, http_response_t *res, int64_t target_user_id) {
    user_t user;
    if (httpd_check_action_access(req, &user)) {
        /* Legacy keys carry the owner's unrestricted authority. A bounded token
         * must never exchange users.manage for an unrestricted credential. */
        if (user.authenticated_via_scoped_token) {
            http_response_set_json_error(res, 403,
                "Scoped tokens cannot generate legacy API keys");
            return 0;
        }
        if (principal_holds_global_action(&user, AUTHZ_USERS_MANAGE)) {
            return 1;
        }

        if (user.id == target_user_id) {
            return 1;
        }

        // User doesn't have permission
        log_warn("Access denied: User '%s' (role: %s) cannot generate API key for user ID %lld",
                 user.username, db_auth_get_role_name(user.role), (long long)target_user_id);
        http_response_set_json_error(res, 403, "Forbidden: You can only generate API keys for yourself unless you are an admin");
        return 0;
    }
    // User is not authenticated
    log_warn("Access denied: Unauthenticated request attempted to generate API key");
    http_response_set_json_error(res, 401, "Unauthorized: Authentication required");
    return 0;
}

/**
 * @brief Check if the user has permission to delete a user
 *
 * @param req HTTP request
 * @param res HTTP response (error will be set if not permitted)
 * @param target_user_id ID of the user being deleted
 * @return 1 if the user has permission, 0 otherwise (error response already set)
 */
static int check_delete_user_permission(const http_request_t *req, http_response_t *res, int64_t target_user_id) {
    user_t user;
    if (httpd_check_action_access(req, &user)) {
        if (principal_holds_global_action(&user, AUTHZ_USERS_MANAGE)) {
            if (user.id != target_user_id) {
                return 1;
            }
            log_warn("Access denied: Admin '%s' attempted to delete themselves", user.username);
            http_response_set_json_error(res, 403, "Forbidden: You cannot delete yourself");
            return 0;
        }
        // User doesn't have permission
        log_warn("Access denied: User '%s' (role: %s) cannot delete users",
                 user.username, db_auth_get_role_name(user.role));
        http_response_set_json_error(res, 403, "Forbidden: Only admins can delete users");
        return 0;
    }
    // User is not authenticated
    log_warn("Access denied: Unauthenticated request attempted to delete user");
    http_response_set_json_error(res, 401, "Unauthorized: Authentication required");
    return 0;
}

/**
 * @brief Backend-agnostic handler for GET /api/auth/users
 */
void handle_users_list(const http_request_t *req, http_response_t *res) {
    log_info("Handling GET /api/auth/users request");

    // Check if user has admin role
    if (!httpd_authorize_global_action(req, res, AUTHZ_USERS_MANAGE)) {
        return;  // Error response already set by httpd_check_admin_privileges
    }

    // Get database handle
    sqlite3 *db = get_db_handle();
    if (!db) {
        http_response_set_json_error(res, 500, "Database not initialized");
        return;
    }

    sqlite3_stmt *stmt;
    int rc = prepare_user_select_stmt(db, "ORDER BY id", &stmt);
    if (rc != SQLITE_OK) {
        http_response_set_json_error(res, 500, "Failed to prepare statement");
        return;
    }

    // Read the rows first: user_to_json() runs further queries (grants and
    // tags) that must not interleave with this open statement.
    user_t *users = NULL;
    int user_count = 0;
    int user_capacity = 0;
    bool out_of_memory = false;
    while (sqlite3_step(stmt) == SQLITE_ROW) {
        if (user_count == user_capacity) {
            int next_capacity = user_capacity == 0 ? 16 : user_capacity * 2;
            user_t *resized = realloc(users, (size_t)next_capacity * sizeof(*users));
            if (!resized) {
                out_of_memory = true;
                break;
            }
            users = resized;
            user_capacity = next_capacity;
        }
        populate_user_from_stmt(stmt, &users[user_count++]);
    }

    sqlite3_finalize(stmt);

    if (out_of_memory) {
        free(users);
        http_response_set_json_error(res, 500, "Out of memory");
        return;
    }

    // Create JSON response
    cJSON *response = cJSON_CreateObject();
    cJSON *users_array = cJSON_CreateArray();

    for (int i = 0; i < user_count; i++) {
        cJSON_AddItemToArray(users_array, user_to_json(&users[i]));
    }
    free(users);

    cJSON_AddItemToObject(response, "users", users_array);

    // Send response
    char *json_str = cJSON_PrintUnformatted(response);
    http_response_set_json(res, 200, json_str);

    // Clean up
    free(json_str);
    cJSON_Delete(response);

    log_info("Successfully handled GET /api/auth/users request");
}

/**
 * @brief Backend-agnostic handler for GET /api/auth/users/:id
 */
void handle_users_get(const http_request_t *req, http_response_t *res) {
    log_info("Handling GET /api/auth/users/:id request");

    // Check if user has admin role
    if (!httpd_authorize_global_action(req, res, AUTHZ_USERS_MANAGE)) {
        return;  // Error response already set by httpd_check_admin_privileges
    }

    int64_t user_id;
    if (!extract_user_id(req, res, "", &user_id)) return;

    user_t user;
    int rc = db_auth_get_user_by_id(user_id, &user);
    if (rc != 0) {
        log_error("User not found: %lld", (long long)user_id);
        http_response_set_json_error(res, 404, "User not found");
        return;
    }

    // Convert user to JSON
    cJSON *user_json = user_to_json(&user);

    // Send response
    char *json_str = cJSON_PrintUnformatted(user_json);
    http_response_set_json(res, 200, json_str);

    // Clean up
    free(json_str);
    cJSON_Delete(user_json);

    log_info("Successfully handled GET /api/auth/users/:id request");
}

/**
 * @brief Backend-agnostic handler for POST /api/auth/users
 */
void handle_users_create(const http_request_t *req, http_response_t *res) {
    log_info("Handling POST /api/auth/users request");

    // Check if user has admin role
    if (!httpd_authorize_global_action(req, res, AUTHZ_USERS_MANAGE)) {
        return;  // Error response already set by httpd_check_admin_privileges
    }

    // Parse JSON from request body
    cJSON *json_req = httpd_parse_json_body(req);
    if (!json_req) {
        log_error("Failed to parse user JSON from request body");
        http_response_set_json_error(res, 400, "Invalid JSON in request body");
        return;
    }

    // Extract fields
    cJSON *username_json = cJSON_GetObjectItem(json_req, "username");
    cJSON *password_json = cJSON_GetObjectItem(json_req, "password");
    cJSON *email_json = cJSON_GetObjectItem(json_req, "email");
    cJSON *role_json = cJSON_GetObjectItem(json_req, "role");
    cJSON *is_active_json = cJSON_GetObjectItem(json_req, "is_active");
    cJSON *allowed_tags_create_json = cJSON_GetObjectItem(json_req, "allowed_tags");
    cJSON *allowed_login_cidrs_create_json = cJSON_GetObjectItem(json_req, "allowed_login_cidrs");

    if (allowed_tags_create_json && !cJSON_IsNull(allowed_tags_create_json) &&
        !cJSON_IsString(allowed_tags_create_json)) {
        cJSON_Delete(json_req);
        http_response_set_json_error(res, 400, "allowed_tags must be a string or null");
        return;
    }

    // Validate required fields
    if (!username_json || !cJSON_IsString(username_json) ||
        !password_json || !cJSON_IsString(password_json)) {
        cJSON_Delete(json_req);
        http_response_set_json_error(res, 400, "Missing required fields: username and password");
        return;
    }

    // Make a copy of the username to use after the JSON object is freed
    char username_copy[64];
    const char *username = username_json->valuestring;
    safe_strcpy(username_copy, username, sizeof(username_copy), 0);

    const char *password = password_json->valuestring;
    const char *email = (email_json && cJSON_IsString(email_json)) ? email_json->valuestring : NULL;

    if (role_json) {
        if (!cJSON_IsNumber(role_json) ||
            role_json->valuedouble < 0 || role_json->valuedouble > 3 ||
            role_json->valuedouble != role_json->valueint) {
            cJSON_Delete(json_req);
            http_response_set_json_error(res, 400, "Invalid role");
            return;
        }
    }

    int role = role_json ? role_json->valueint : USER_ROLE_USER;
    int is_active = (is_active_json && cJSON_IsBool(is_active_json)) ? cJSON_IsTrue(is_active_json) : 1;

    // Validate username
    if (strlen(username) < 3 || strlen(username) > 32) {
        cJSON_Delete(json_req);
        http_response_set_json_error(res, 400, "Username must be between 3 and 32 characters");
        return;
    }

    // Validate password
    if (strlen(password) < 8) {
        cJSON_Delete(json_req);
        http_response_set_json_error(res, 400, "Password must be at least 8 characters");
        return;
    }

    // Validate role
    if (role < 0 || role > 3) {
        cJSON_Delete(json_req);
        http_response_set_json_error(res, 400, "Invalid role");
        return;
    }

    char allowed_login_cidrs_buf[USER_ALLOWED_LOGIN_CIDRS_MAX] = {0};
    bool has_cidr_create = false;
    bool cidr_create_is_null = false;
    if (allowed_login_cidrs_create_json) {
        if (cJSON_IsNull(allowed_login_cidrs_create_json)) {
            has_cidr_create = true;
            cidr_create_is_null = true;
        } else if (cJSON_IsString(allowed_login_cidrs_create_json)) {
            safe_strcpy(allowed_login_cidrs_buf, allowed_login_cidrs_create_json->valuestring,
                    sizeof(allowed_login_cidrs_buf), 0);
            has_cidr_create = true;
        } else {
            cJSON_Delete(json_req);
            http_response_set_json_error(res, 400, "allowed_login_cidrs must be a string or null");
            return;
        }

        if (db_auth_validate_allowed_login_cidrs(cidr_create_is_null ? NULL : allowed_login_cidrs_buf) != 0) {
            cJSON_Delete(json_req);
            http_response_set_json_error(res, 400, "allowed_login_cidrs must contain valid IPv4/IPv6 CIDR entries or single IP addresses");
            return;
        }
    }

    if (!authorize_initial_user_role(req, res, (user_role_t)role)) {
        cJSON_Delete(json_req);
        return;
    }

    // Camera access as the UI sends it. Administrators see every camera
    // unless a tag list is given; other new users default to no camera access
    // until an administrator assigns at least one camera group.
    legacy_access_t *initial_access = calloc(1, sizeof(*initial_access));
    if (!initial_access) {
        cJSON_Delete(json_req);
        http_response_set_json_error(res, 500, "Out of memory");
        return;
    }
    if (allowed_tags_create_json && cJSON_IsString(allowed_tags_create_json)) {
        int tags_rc = legacy_access_from_tags(allowed_tags_create_json->valuestring,
                                              initial_access);
        if (tags_rc != 0) {
            free(initial_access);
            cJSON_Delete(json_req);
            if (tags_rc == -2) {
                http_response_set_json_error(res, 400, "allowed_tags holds an invalid tag or too many tags");
            } else {
                http_response_set_json_error(res, 500, "Failed to resolve allowed_tags");
            }
            return;
        }
        // An administrator with an empty list is unrestricted, as in
        // db_authorization_migrate_legacy_users(): with no grant at all the
        // account would hold no administrative action either.
        if (role == USER_ROLE_ADMIN && initial_access->tag_count == 0) {
            initial_access->unrestricted = true;
        }
    } else {
        initial_access->unrestricted = (role == USER_ROLE_ADMIN);
    }

    // Create the user
    int64_t user_id;
    /* Keep the row inactive until its CIDR restriction and exact policy grant
     * are installed. This closes the otherwise observable legacy-role window
     * between user creation and policy provisioning. */
    int rc = db_auth_create_user(username, password, email, role, false,
                                 &user_id);

    cJSON_Delete(json_req);

    if (rc != 0) {
        free(initial_access);
        http_response_set_json_error(res, 500, "Failed to create user");
        return;
    }

    if (has_cidr_create && db_auth_set_allowed_login_cidrs(user_id, cidr_create_is_null ? NULL : allowed_login_cidrs_buf) != 0) {
        free(initial_access);
        db_auth_delete_user(user_id);
        http_response_set_json_error(res, 500, "Failed to save allowed_login_cidrs");
        return;
    }

    /* New principals enter policy mode immediately. The tombstoned
     * allowed_tags column is read only by the one-way startup migration. */
    bool policy_provisioned =
        legacy_access_apply(user_id, (user_role_t)role, initial_access);
    free(initial_access);
    if (!policy_provisioned) {
        db_auth_delete_user(user_id);
        http_response_set_json_error(
            res, 500, "Failed to provision user authorization policy");
        return;
    }

    if (is_active && db_auth_update_user(user_id, NULL, NULL, -1, 1) != 0) {
        db_auth_delete_user(user_id);
        http_response_set_json_error(res, 500, "Failed to activate user");
        return;
    }

    // Get the created user
    user_t user;
    rc = db_auth_get_user_by_id(user_id, &user);

    if (rc != 0) {
        http_response_set_json_error(res, 500, "User created but failed to retrieve");
        return;
    }

    // Create JSON response
    cJSON *response = user_to_json(&user);

    // Send response
    char *json_str = cJSON_PrintUnformatted(response);
    http_response_set_json(res, 200, json_str);

    // Clean up
    free(json_str);
    cJSON_Delete(response);

    log_info("Successfully created user: %s", username_copy);
}

/**
 * @brief Backend-agnostic handler for PUT /api/auth/users/:id
 */
void handle_users_update(const http_request_t *req, http_response_t *res) {
    log_info("Handling PUT /api/auth/users/:id request");

    user_t current_user;
    if (!httpd_check_action_access(req, &current_user)) {
        http_response_set_json_error(res, 401, "Unauthorized");
        return;
    }

    int64_t user_id;
    if (!extract_user_id(req, res, "", &user_id)) return;

    bool can_manage_users =
        principal_holds_global_action(&current_user, AUTHZ_USERS_MANAGE);
    bool is_self_update = !current_user.authenticated_via_scoped_token &&
                          current_user.id == user_id;

    if (!can_manage_users && !is_self_update) {
        http_response_set_json_error(res, 403, "You can only update your own account");
        return;
    }

    // Check if the user exists
    user_t user;
    int rc = db_auth_get_user_by_id(user_id, &user);

    if (rc != 0) {
        http_response_set_json_error(res, 404, "User not found");
        return;
    }

    // Parse JSON request
    cJSON *json_req = httpd_parse_json_body(req);
    if (!json_req) {
        http_response_set_json_error(res, 400, "Invalid JSON");
        return;
    }

    // Extract fields
    cJSON *username_json = cJSON_GetObjectItem(json_req, "username");
    cJSON *password_json = cJSON_GetObjectItem(json_req, "password");
    cJSON *email_json = cJSON_GetObjectItem(json_req, "email");
    cJSON *role_json = cJSON_GetObjectItem(json_req, "role");
    cJSON *is_active_json = cJSON_GetObjectItem(json_req, "is_active");
    cJSON *allowed_tags_json = cJSON_GetObjectItem(json_req, "allowed_tags");
    cJSON *allowed_login_cidrs_json = cJSON_GetObjectItem(json_req, "allowed_login_cidrs");

    if (allowed_tags_json && !cJSON_IsNull(allowed_tags_json) &&
        !cJSON_IsString(allowed_tags_json)) {
        cJSON_Delete(json_req);
        http_response_set_json_error(res, 400, "allowed_tags must be a string or null");
        return;
    }

    // The UI edits access as role + allowed_tags; both are applied below as
    // the user's authorization grants.
    int role = -1;
    if (role_json) {
        if (!cJSON_IsNumber(role_json) ||
            role_json->valuedouble < 0 || role_json->valuedouble > 3 ||
            role_json->valuedouble != role_json->valueint) {
            cJSON_Delete(json_req);
            http_response_set_json_error(res, 400, "Invalid role");
            return;
        }
        role = role_json->valueint;
    }

    if (!can_manage_users &&
        (password_json || role_json || is_active_json || allowed_tags_json ||
         allowed_login_cidrs_json)) {
        cJSON_Delete(json_req);
        http_response_set_json_error(res, 403, "You can only update your own username and email");
        return;
    }

    const char *username = NULL;
    if (username_json) {
        if (!cJSON_IsString(username_json)) {
            cJSON_Delete(json_req);
            http_response_set_json_error(res, 400, "username must be a string");
            return;
        }

        username = username_json->valuestring;
        if (strlen(username) < 3 || strlen(username) > 32) {
            cJSON_Delete(json_req);
            http_response_set_json_error(res, 400, "Username must be between 3 and 32 characters");
            return;
        }
    }

    const char *allowed_login_cidrs = NULL;
    bool set_allowed_login_cidrs = false;
    if (allowed_login_cidrs_json) {
        if (cJSON_IsNull(allowed_login_cidrs_json)) {
            set_allowed_login_cidrs = true;
        } else if (cJSON_IsString(allowed_login_cidrs_json)) {
            allowed_login_cidrs = allowed_login_cidrs_json->valuestring;
            set_allowed_login_cidrs = true;
        } else {
            cJSON_Delete(json_req);
            http_response_set_json_error(res, 400, "allowed_login_cidrs must be a string or null");
            return;
        }

        if (db_auth_validate_allowed_login_cidrs(allowed_login_cidrs) != 0) {
            cJSON_Delete(json_req);
            http_response_set_json_error(res, 400, "allowed_login_cidrs must contain valid IPv4/IPv6 CIDR entries or single IP addresses");
            return;
        }
    }

    // Validate password if provided and not empty; apply it only after other updates succeed
    const char *password = NULL;
    int has_password_update = 0;
    if (password_json) {
        if (!cJSON_IsString(password_json)) {
            cJSON_Delete(json_req);
            http_response_set_json_error(res, 400, "password must be a string");
            return;
        }

        password = password_json->valuestring;

        // Only update if password is not empty
        if (strlen(password) > 0) {
            // Validate password length
            if (strlen(password) < 8) {
                cJSON_Delete(json_req);
                http_response_set_json_error(res, 400, "Password must be at least 8 characters");
                return;
            }
            has_password_update = 1;
        }
    }

    const char *email = (email_json && cJSON_IsString(email_json)) ? email_json->valuestring : NULL;
    int is_active = (is_active_json && cJSON_IsBool(is_active_json)) ? cJSON_IsTrue(is_active_json) : -1;

    // Work out the camera access this request asks for. The UI sends role and
    // allowed_tags with every save, so the grants are only rewritten when the
    // role or the camera scope really changes.
    int final_role = role >= 0 ? role : (int)user.role;
    bool role_changed = role >= 0 && role != (int)user.role;
    bool apply_access = false;
    legacy_access_t *requested_access = NULL;
    if (role_changed || allowed_tags_json) {
        legacy_access_t *current_access = calloc(1, sizeof(*current_access));
        requested_access = calloc(1, sizeof(*requested_access));
        if (!current_access || !requested_access ||
            !legacy_access_load(user_id, current_access)) {
            free(current_access);
            free(requested_access);
            cJSON_Delete(json_req);
            http_response_set_json_error(res, 500, "Failed to read user authorization policy");
            return;
        }
        if (!allowed_tags_json) {
            // Role change only: keep the camera scope
            *requested_access = *current_access;
        } else if (cJSON_IsString(allowed_tags_json)) {
            int tags_rc = legacy_access_from_tags(allowed_tags_json->valuestring,
                                                  requested_access);
            if (tags_rc != 0) {
                free(current_access);
                free(requested_access);
                cJSON_Delete(json_req);
                if (tags_rc == -2) {
                    http_response_set_json_error(res, 400, "allowed_tags holds an invalid tag or too many tags");
                } else {
                    http_response_set_json_error(res, 500, "Failed to resolve allowed_tags");
                }
                return;
            }
        } else {
            // null: administrators may be unrestricted. Other users with no
            // camera groups keep an empty restriction, which matches no streams.
            requested_access->unrestricted = (final_role == USER_ROLE_ADMIN);
        }
        // An administrator left with an empty scope is unrestricted (see
        // handle_users_create): no grant would also remove the admin actions.
        if (final_role == USER_ROLE_ADMIN && !requested_access->unrestricted &&
            requested_access->tag_count == 0) {
            requested_access->unrestricted = true;
        }
        apply_access = role_changed ||
            !legacy_access_equal(current_access, requested_access);
        free(current_access);

        // Global actions (user management among them) need an all-cameras
        // grant, so demoting or tag-restricting one's own account would lock
        // the requester out, as PUT /api/auth/users/:id/authorization refuses.
        if (apply_access && current_user.id == user_id &&
            !(final_role == USER_ROLE_ADMIN && requested_access->unrestricted)) {
            free(requested_access);
            cJSON_Delete(json_req);
            http_response_set_json_error(
                res, 409, "This change would remove your own user-management access");
            return;
        }

        // Granting a role is bounded by the requester's own authority, as on create.
        if (apply_access &&
            !authorize_initial_user_role(req, res, (user_role_t)final_role)) {
            free(requested_access);
            cJSON_Delete(json_req);
            return;
        }
    }

    rc = db_auth_update_user_account(user_id, username, email,
                                     role_changed ? role : -1, is_active,
                                     has_password_update ? password : NULL,
                                     set_allowed_login_cidrs, allowed_login_cidrs);
    cJSON_Delete(json_req);
    if (rc == 0 && apply_access &&
        !legacy_access_apply(user_id, (user_role_t)final_role, requested_access)) {
        free(requested_access);
        http_response_set_json_error(res, 500, "Failed to update user authorization policy");
        return;
    }
    free(requested_access);
    if (rc != 0) {
        if (rc == -2) {
            http_response_set_json_error(res, 409, "Username already exists");
        } else if (rc == -3) {
            http_response_set_json_error(res, 403, "Password changes are locked for this user");
        } else {
            http_response_set_json_error(res, 500, "Failed to update user");
        }
        return;
    }

    // Get the updated user
    rc = db_auth_get_user_by_id(user_id, &user);

    if (rc != 0) {
        http_response_set_json_error(res, 500, "User updated but failed to retrieve");
        return;
    }

    // Create JSON response
    cJSON *response = user_to_json(&user);

    // Send response
    char *json_str = cJSON_PrintUnformatted(response);
    http_response_set_json(res, 200, json_str);

    // Clean up
    free(json_str);
    cJSON_Delete(response);

    log_info("Successfully updated user: %s (ID: %lld)", user.username, (long long)user_id);
}

/**
 * @brief Backend-agnostic handler for DELETE /api/auth/users/:id
 */
void handle_users_delete(const http_request_t *req, http_response_t *res) {
    log_info("Handling DELETE /api/auth/users/:id request");

    int64_t user_id;
    if (!extract_user_id(req, res, "", &user_id)) return;

    // Check if the user has permission to delete this user (includes self-delete check)
    if (!check_delete_user_permission(req, res, user_id)) {
        return;  // Error response already set by check_delete_user_permission
    }

    // Check if the user exists
    user_t user;
    int rc = db_auth_get_user_by_id(user_id, &user);

    if (rc != 0) {
        http_response_set_json_error(res, 404, "User not found");
        return;
    }

    // Don't allow deleting the last admin user
    if (user.role == USER_ROLE_ADMIN) {
        sqlite3 *db = get_db_handle();
        if (!db) {
            http_response_set_json_error(res, 500, "Database not initialized");
            return;
        }

        // Count admin users
        sqlite3_stmt *stmt;
        rc = sqlite3_prepare_v2(db, "SELECT COUNT(*) FROM users WHERE role = 0;", -1, &stmt, NULL);
        if (rc != SQLITE_OK) {
            http_response_set_json_error(res, 500, "Failed to prepare statement");
            return;
        }

        if (sqlite3_step(stmt) == SQLITE_ROW) {
            int admin_count = sqlite3_column_int(stmt, 0);
            sqlite3_finalize(stmt);

            if (admin_count <= 1) {
                http_response_set_json_error(res, 400, "Cannot delete the last admin user");
                return;
            }
        } else {
            sqlite3_finalize(stmt);
            http_response_set_json_error(res, 500, "Failed to count admin users");
            return;
        }
    }

    // Delete the user
    rc = db_auth_delete_user(user_id);

    if (rc != 0) {
        http_response_set_json_error(res, 500, "Failed to delete user");
        return;
    }

    // Create JSON response
    cJSON *response = cJSON_CreateObject();
    cJSON_AddBoolToObject(response, "success", 1);
    cJSON_AddStringToObject(response, "message", "User deleted successfully");

    // Send response
    char *json_str = cJSON_PrintUnformatted(response);
    http_response_set_json(res, 200, json_str);

    // Clean up
    free(json_str);
    cJSON_Delete(response);

    log_info("Successfully deleted user ID: %lld", (long long)user_id);
}

/**
 * @brief Backend-agnostic handler for POST /api/auth/users/:id/api-key
 */
void handle_users_generate_api_key(const http_request_t *req, http_response_t *res) {
    log_info("Handling POST /api/auth/users/:id/api-key request");

    int64_t user_id;
    if (!extract_user_id(req, res, "/api-key", &user_id)) return;

    // Check if the user has permission to generate API key for this user
    if (!check_generate_api_key_permission(req, res, user_id)) {
        return;  // Error response already set by check_generate_api_key_permission
    }

    // Check if the user exists
    user_t user;
    int rc = db_auth_get_user_by_id(user_id, &user);

    if (rc != 0) {
        http_response_set_json_error(res, 404, "User not found");
        return;
    }

    // Generate a new API key
    char api_key[64] = {0};
    rc = db_auth_generate_api_key(user_id, api_key, sizeof(api_key));

    if (rc != 0) {
        http_response_set_json_error(res, 500, "Failed to generate API key");
        return;
    }

    // Create JSON response
    cJSON *response = cJSON_CreateObject();
    cJSON_AddBoolToObject(response, "success", 1);
    cJSON_AddStringToObject(response, "api_key", api_key);

    // Send response
    char *json_str = cJSON_PrintUnformatted(response);
    http_response_set_json(res, 200, json_str);

    // Clean up
    free(json_str);
    cJSON_Delete(response);

    log_info("Successfully generated API key for user ID: %lld", (long long)user_id);
}

/**
 * @brief Backend-agnostic handler for PUT /api/auth/users/:id/password
 */
void handle_users_change_password(const http_request_t *req, http_response_t *res) {
    log_info("Handling PUT /api/auth/users/:id/password request");

    // Get the current principal. Scoped tokens may carry users.manage and
    // must not be reduced back to their legacy numeric role.
    user_t current_user;
    if (!httpd_check_action_access(req, &current_user)) {
        http_response_set_json_error(res, 401, "Unauthorized");
        return;
    }

    int64_t target_user_id;
    if (!extract_user_id(req, res, "/password", &target_user_id)) return;

    // Check if the target user exists
    user_t target_user;
    int rc = db_auth_get_user_by_id(target_user_id, &target_user);
    if (rc != 0) {
        http_response_set_json_error(res, 404, "User not found");
        return;
    }

    bool is_own_password = !current_user.authenticated_via_scoped_token &&
                           current_user.id == target_user_id;
    bool can_manage_users =
        principal_holds_global_action(&current_user, AUTHZ_USERS_MANAGE);

    if (!can_manage_users && !is_own_password) {
        http_response_set_json_error(res, 403, "You can only change your own password");
        return;
    }

    // Parse JSON request
    cJSON *json_req = httpd_parse_json_body(req);
    if (!json_req) {
        http_response_set_json_error(res, 400, "Invalid JSON");
        return;
    }

    // Extract fields
    cJSON *old_password_json = cJSON_GetObjectItem(json_req, "old_password");
    cJSON *new_password_json = cJSON_GetObjectItem(json_req, "new_password");

    if (!new_password_json || !cJSON_IsString(new_password_json)) {
        cJSON_Delete(json_req);
        http_response_set_json_error(res, 400, "New password is required");
        return;
    }

    const char *new_password = new_password_json->valuestring;

    // Validate new password length
    if (strlen(new_password) < 8) {
        cJSON_Delete(json_req);
        http_response_set_json_error(res, 400, "Password must be at least 8 characters");
        return;
    }

    // The forced first-login flow always verifies the credential that created
    // the restricted session, even though the bootstrap account is an admin.
    bool forced_own_change = current_user.must_change_password &&
                             is_own_password && !g_config.demo_mode;

    const char *old_password = NULL;
    if (!can_manage_users || forced_own_change) {
        if (!cJSON_IsString(old_password_json)) {
            cJSON_Delete(json_req);
            http_response_set_json_error(res, 400, "Current password is required");
            return;
        }
        old_password = old_password_json->valuestring;
    }

    rc = db_auth_change_password_verified(target_user_id, new_password, old_password);
    if (rc == -4) {
        cJSON_Delete(json_req);
        http_response_set_json_error(res, 401, "Current password is incorrect");
        return;
    }
    if (rc == -2) {
        // Password changes are locked for this user
        cJSON_Delete(json_req);
        http_response_set_json_error(res, 403, "Password changes are locked for this user");
        return;
    } else if (rc == -3) {
        cJSON_Delete(json_req);
        http_response_set_json_error(res, 400, "New password cannot be the default admin password");
        return;
    } else if (rc != 0) {
        cJSON_Delete(json_req);
        http_response_set_json_error(res, 500, "Failed to change password");
        return;
    }


    cJSON_Delete(json_req);

    // Create JSON response
    cJSON *response = cJSON_CreateObject();
    cJSON_AddBoolToObject(response, "success", true);
    cJSON_AddBoolToObject(response, "must_change_password", false);

    // Send response
    char *json_str = cJSON_PrintUnformatted(response);
    http_response_set_json(res, 200, json_str);
    if (is_own_password) {
        httpd_clear_session_cookie(res);
    }
    if (is_own_password) {
        httpd_clear_trusted_device_cookie(res);
    }

    // Clean up
    free(json_str);
    cJSON_Delete(response);

    log_info("Successfully changed password for user ID: %lld", (long long)target_user_id);
}

/**
 * @brief Backend-agnostic handler for PUT /api/auth/users/:id/password-lock
 */
void handle_users_password_lock(const http_request_t *req, http_response_t *res) {
    log_info("Handling PUT /api/auth/users/:id/password-lock request");

    // Check if user has admin role
    if (!httpd_authorize_global_action(req, res, AUTHZ_USERS_MANAGE)) {
        return;  // Error response already set by httpd_check_admin_privileges
    }

    int64_t user_id;
    if (!extract_user_id(req, res, "/password-lock", &user_id)) return;

    // Check if the user exists
    user_t user;
    int rc = db_auth_get_user_by_id(user_id, &user);
    if (rc != 0) {
        http_response_set_json_error(res, 404, "User not found");
        return;
    }

    // Parse JSON request
    cJSON *json_req = httpd_parse_json_body(req);
    if (!json_req) {
        http_response_set_json_error(res, 400, "Invalid JSON");
        return;
    }

    // Extract locked field
    cJSON *locked_json = cJSON_GetObjectItem(json_req, "locked");
    if (!locked_json || !cJSON_IsBool(locked_json)) {
        cJSON_Delete(json_req);
        http_response_set_json_error(res, 400, "Locked field is required and must be a boolean");
        return;
    }

    bool locked = cJSON_IsTrue(locked_json);

    // Set the password lock status
    rc = db_auth_set_password_lock(user_id, locked);

    cJSON_Delete(json_req);

    if (rc != 0) {
        http_response_set_json_error(res, 500, "Failed to update password lock status");
        return;
    }

    // Get the updated user
    rc = db_auth_get_user_by_id(user_id, &user);
    if (rc != 0) {
        http_response_set_json_error(res, 500, "Password lock updated but failed to retrieve user");
        return;
    }

    // Create JSON response
    cJSON *response = user_to_json(&user);

    // Send response
    char *json_str = cJSON_PrintUnformatted(response);
    http_response_set_json(res, 200, json_str);

    // Clean up
    free(json_str);
    cJSON_Delete(response);

    log_info("Successfully updated password lock status for user: %s (ID: %lld, locked: %d)",
             user.username, (long long)user_id, locked);
}

/**
 * @brief Backend-agnostic handler for POST /api/auth/users/:id/login-lockout/clear
 */
void handle_users_clear_login_lockout(const http_request_t *req, http_response_t *res) {
    log_info("Handling POST /api/auth/users/:id/login-lockout/clear request");

    if (!httpd_authorize_global_action(req, res, AUTHZ_USERS_MANAGE)) {
        return;
    }

    int64_t user_id;
    if (!extract_user_id(req, res, "/login-lockout/clear", &user_id)) return;

    user_t user;
    int rc = db_auth_get_user_by_id(user_id, &user);
    if (rc != 0) {
        http_response_set_json_error(res, 404, "User not found");
        return;
    }

    bool cleared = auth_clear_login_rate_limit_for_username(user.username);

    cJSON *response = cJSON_CreateObject();
    cJSON_AddBoolToObject(response, "success", true);
    cJSON_AddBoolToObject(response, "cleared", cleared);
    cJSON_AddStringToObject(response, "message",
                            cleared ? "Login lockout cleared successfully" : "No active login lockout found");

    char *json_str = cJSON_PrintUnformatted(response);
    http_response_set_json(res, 200, json_str);

    free(json_str);
    cJSON_Delete(response);

    log_info("Cleared login lockout for user: %s (ID: %lld, existed: %d)",
             user.username, (long long)user_id, cleared ? 1 : 0);
}
