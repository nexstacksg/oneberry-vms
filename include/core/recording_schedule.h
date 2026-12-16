// SPDX-License-Identifier: GPL-3.0-or-later
#ifndef LIGHTNVR_RECORDING_SCHEDULE_H
#define LIGHTNVR_RECORDING_SCHEDULE_H
#include <stdbool.h>
#include <stdint.h>
#include <time.h>

// Sunday first, in the operator's configured local timezone.
static inline bool recording_schedule_allows(bool restricted, const uint8_t hours[168], time_t now) {
    struct tm local;
    if (!restricted || !localtime_r(&now, &local)) return true;
    return hours[local.tm_wday * 24 + local.tm_hour] != 0;
}
#endif
