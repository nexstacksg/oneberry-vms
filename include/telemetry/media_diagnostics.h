// SPDX-License-Identifier: GPL-3.0-or-later
#ifndef LIGHTNVR_MEDIA_DIAGNOSTICS_H
#define LIGHTNVR_MEDIA_DIAGNOSTICS_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// Aggregate timings for recording and relay work. Off unless the server starts
// with LIGHTNVR_MEDIA_DIAGNOSTICS=1. Memory is fixed and nothing is logged.
typedef enum {
    // Recording capacity lock, by the work done while holding it.
    MEDIA_DIAG_LOCK_WAIT_ADMIT, MEDIA_DIAG_LOCK_HOLD_ADMIT,
    MEDIA_DIAG_LOCK_WAIT_WRITTEN, MEDIA_DIAG_LOCK_HOLD_WRITTEN,
    MEDIA_DIAG_LOCK_WAIT_OPEN, MEDIA_DIAG_LOCK_HOLD_OPEN,
    MEDIA_DIAG_LOCK_WAIT_CLOSE, MEDIA_DIAG_LOCK_HOLD_CLOSE,
    MEDIA_DIAG_LOCK_WAIT_OTHER, MEDIA_DIAG_LOCK_HOLD_OTHER,
    // Parts of an admission check.
    MEDIA_DIAG_ADMIT_FILESYSTEM, MEDIA_DIAG_ADMIT_POLICY,
    MEDIA_DIAG_ADMIT_USAGE, MEDIA_DIAG_ADMIT_CLAIMS,
    // Recorder input queue.
    MEDIA_DIAG_QUEUE_AGE, MEDIA_DIAG_QUEUE_BYTES, MEDIA_DIAG_QUEUE_OVERFLOW,
    // Segment completion, and the full close as the recorder experiences it.
    MEDIA_DIAG_SEGMENT_TRAILER, MEDIA_DIAG_SEGMENT_SYNC, MEDIA_DIAG_SEGMENT_CLOSE,
    // Relay inventory downloads and health sweeps.
    MEDIA_DIAG_RELAY_REQUEST, MEDIA_DIAG_RELAY_BYTES, MEDIA_DIAG_RELAY_PARSE,
    MEDIA_DIAG_RELAY_SWEEP,
    MEDIA_DIAG_COUNT
} media_diag_metric_t;

void media_diagnostics_init(void);
bool media_diagnostics_enabled(void);

// Monotonic nanoseconds, or 0 while diagnostics are off.
int64_t media_diag_now(void);
// Record the time since start. Does nothing when start is 0.
void media_diag_elapsed(media_diag_metric_t metric, int64_t start);
void media_diag_observe(media_diag_metric_t metric, uint64_t value);

// Prometheus histograms, or NULL while diagnostics are off. The caller frees it.
char *media_diagnostics_render(void);

#endif
