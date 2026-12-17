// SPDX-License-Identifier: GPL-3.0-or-later
#ifndef LIGHTNVR_STREAM_PROFILE_H
#define LIGHTNVR_STREAM_PROFILE_H

#include <stddef.h>
#include "core/config.h"

#define STREAM_SECONDARY_SUFFIX "__low"

typedef enum { PROFILE_MAIN, PROFILE_SECONDARY } stream_profile_role_t;
typedef enum {
    PROFILE_KEEP, PROFILE_START, PROFILE_REPLACE, PROFILE_STOP
} stream_profile_action_t;

const char *stream_profile_role_name(stream_profile_role_t role);
bool stream_profile_alias(const char *name, stream_profile_role_t role,
                          char *out, size_t size);

// Compare committed configurations for one camera UUID. NULL means absent.
// Readers run while a camera is enabled and not private. Live View, recording,
// audio and detection settings never start, stop or replace one.
stream_profile_action_t stream_profile_change(const stream_config_t *before,
                                              const stream_config_t *after,
                                              stream_profile_role_t role);
#endif
