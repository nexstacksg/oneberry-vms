// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include <stdbool.h>
#include <stdint.h>

#define RECORDING_DEFAULT_SECONDS 60
#define RECORDING_MAX_SECONDS 3600
#define RETENTION_INHERIT (-1)
#define RETENTION_FOREVER 0

static inline int effective_retention_days(int camera, int global) {
    int days = camera == RETENTION_INHERIT ? global : camera;
    return days >= 0 && days <= 365 ? days : RETENTION_FOREVER;
}

static inline bool parse_quota_bytes(const char *value, uint64_t *out) {
    if (!value || !*value) return false;
    uint64_t bytes = 0;
    for (; *value; value++) {
        if (*value < '0' || *value > '9') return false;
        unsigned digit = *value - '0';
        if (bytes > (UINT64_MAX - digit) / 10) return false;
        bytes = bytes * 10 + digit;
    }
    *out = bytes;
    return true;
}
