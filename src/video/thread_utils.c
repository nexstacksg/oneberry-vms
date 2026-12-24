/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2025-2026 OpenSensor Engineering and LightNVR contributors
 *
 * This file is part of LightNVR <https://github.com/opensensor/lightNVR>.
 */

#define _GNU_SOURCE // pthread_timedjoin_np
#include "video/thread_utils.h"
#include <time.h>

int pthread_join_with_timeout(pthread_t thread, void **retval, int timeout_sec) {
    struct timespec deadline;
    clock_gettime(CLOCK_REALTIME, &deadline);
    deadline.tv_sec += timeout_sec;
    return pthread_timedjoin_np(thread, retval, &deadline);
}
