// SPDX-License-Identifier: GPL-3.0-or-later
#define _GNU_SOURCE
#include "telemetry/media_diagnostics.h"
#include "video/media_memory.h"
#include <inttypes.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

// Four buckets per power of two keep quantiles within 25%.
#define BUCKETS (64 * 4)

typedef enum { SECONDS, PLAIN } unit_t;

static const struct {
    const char *name, *labels;
    unit_t unit;
} info[MEDIA_DIAG_COUNT] = {
#define LOCK(op, name) \
    [MEDIA_DIAG_LOCK_WAIT_##op] = {"recording_lock_wait_seconds", "operation=\"" name "\"", SECONDS}, \
    [MEDIA_DIAG_LOCK_HOLD_##op] = {"recording_lock_hold_seconds", "operation=\"" name "\"", SECONDS}
    LOCK(ADMIT, "admit"), LOCK(WRITTEN, "written"), LOCK(OPEN, "open"),
    LOCK(CLOSE, "close"), LOCK(OTHER, "other"),
#undef LOCK
    [MEDIA_DIAG_ADMIT_FILESYSTEM] = {"admission_seconds", "part=\"filesystem\"", SECONDS},
    [MEDIA_DIAG_ADMIT_POLICY] = {"admission_seconds", "part=\"policy\"", SECONDS},
    [MEDIA_DIAG_ADMIT_USAGE] = {"admission_seconds", "part=\"usage\"", SECONDS},
    [MEDIA_DIAG_QUEUE_AGE] = {"recorder_queue_age_seconds", "", SECONDS},
    [MEDIA_DIAG_QUEUE_BYTES] = {"recorder_queue_bytes", "", PLAIN},
    [MEDIA_DIAG_QUEUE_OVERFLOW] = {"recorder_queue_overflow", "", PLAIN},
    [MEDIA_DIAG_SEGMENT_TRAILER] = {"segment_completion_seconds", "part=\"trailer\"", SECONDS},
    [MEDIA_DIAG_SEGMENT_SYNC] = {"segment_completion_seconds", "part=\"sync\"", SECONDS},
    [MEDIA_DIAG_SEGMENT_CLOSE] = {"segment_completion_seconds", "part=\"total\"", SECONDS},
    [MEDIA_DIAG_RELAY_REQUEST] = {"relay_inventory_request_seconds", "", SECONDS},
    [MEDIA_DIAG_RELAY_BYTES] = {"relay_inventory_bytes", "", PLAIN},
    [MEDIA_DIAG_RELAY_PARSE] = {"relay_inventory_parse_seconds", "", SECONDS},
    [MEDIA_DIAG_RELAY_SWEEP] = {"relay_sweep_seconds", "", SECONDS},
};

typedef struct {
    _Atomic uint64_t buckets[BUCKETS], sum, max;
} histogram_t;

static histogram_t histograms[MEDIA_DIAG_COUNT];
static atomic_bool enabled;

void media_diagnostics_init(void) {
    const char *value = getenv("LIGHTNVR_MEDIA_DIAGNOSTICS");
    atomic_store(&enabled, value && !strcmp(value, "1"));
}

bool media_diagnostics_enabled(void) {
    return atomic_load_explicit(&enabled, memory_order_relaxed);
}

int64_t media_diag_now(void) {
    if (!media_diagnostics_enabled()) return 0;
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (int64_t)ts.tv_sec * 1000000000 + ts.tv_nsec;
}

static unsigned bucket_for(uint64_t value) {
    if (value < 4) return (unsigned)value;
    unsigned power = 63U - (unsigned)__builtin_clzll(value);
    return (power - 1) * 4 + (unsigned)((value >> (power - 2)) & 3);
}

// Largest value the bucket can hold.
static uint64_t bucket_limit(unsigned bucket) {
    if (bucket < 4) return bucket;
    unsigned power = bucket / 4 + 1;
    uint64_t step = UINT64_C(1) << (power - 2);
    return (UINT64_C(1) << power) + (bucket % 4) * step + (step - 1);
}

void media_diag_observe(media_diag_metric_t metric, uint64_t value) {
    if (!media_diagnostics_enabled() || metric < 0 || metric >= MEDIA_DIAG_COUNT) return;
    histogram_t *h = &histograms[metric];
    atomic_fetch_add_explicit(&h->buckets[bucket_for(value)], 1, memory_order_relaxed);
    atomic_fetch_add_explicit(&h->sum, value, memory_order_relaxed);
    uint64_t max = atomic_load_explicit(&h->max, memory_order_relaxed);
    while (value > max && !atomic_compare_exchange_weak_explicit(
               &h->max, &max, value, memory_order_relaxed, memory_order_relaxed)) {}
}

void media_diag_elapsed(media_diag_metric_t metric, int64_t start) {
    if (!start) return;
    int64_t elapsed = media_diag_now() - start;
    media_diag_observe(metric, elapsed > 0 ? (uint64_t)elapsed : 0);
}

char *media_diagnostics_render(void) {
    if (!media_diagnostics_enabled()) return NULL;
    char *text = NULL;
    size_t size = 0;
    FILE *out = open_memstream(&text, &size);
    if (!out) return NULL;
    for (int m = 0; m < MEDIA_DIAG_COUNT; m++) {
        const char *name = info[m].name, *labels = info[m].labels;
        const char *comma = *labels ? "," : "";
        double scale = info[m].unit == SECONDS ? 1e-9 : 1;
        histogram_t *h = &histograms[m];
        uint64_t count = 0;
        // Empty buckets are left out. Cumulative counts remain valid.
        for (unsigned b = 0; b < BUCKETS; b++) {
            uint64_t n = atomic_load_explicit(&h->buckets[b], memory_order_relaxed);
            if (!n) continue;
            count += n;
            fprintf(out, "lightnvr_media_%s_bucket{%s%sle=\"%.9g\"} %" PRIu64 "\n",
                    name, labels, comma, (double)bucket_limit(b) * scale, count);
        }
        fprintf(out, "lightnvr_media_%s_bucket{%s%sle=\"+Inf\"} %" PRIu64 "\n",
                name, labels, comma, count);
        fprintf(out, "lightnvr_media_%s_count{%s} %" PRIu64 "\n", name, labels, count);
        fprintf(out, "lightnvr_media_%s_sum{%s} %.9g\n", name, labels,
                (double)atomic_load_explicit(&h->sum, memory_order_relaxed) * scale);
        fprintf(out, "lightnvr_media_%s_max{%s} %.9g\n", name, labels,
                (double)atomic_load_explicit(&h->max, memory_order_relaxed) * scale);
    }
    static const char *const pools[MEDIA_MEMORY_POOLS] = {
        [MEDIA_MEMORY_RECORDER] = "recorder", [MEDIA_MEMORY_PREBUFFER] = "prebuffer"};
    for (int p = 0; p < MEDIA_MEMORY_POOLS; p++) {
        media_memory_usage_t use = media_memory_usage(p);
        fprintf(out, "lightnvr_media_memory_bytes{pool=\"%s\"} %zu\n"
                     "lightnvr_media_memory_peak_bytes{pool=\"%s\"} %zu\n"
                     "lightnvr_media_memory_limit_bytes{pool=\"%s\"} %zu\n"
                     "lightnvr_media_memory_packets{pool=\"%s\"} %zu\n"
                     "lightnvr_media_memory_queues{pool=\"%s\"} %zu\n"
                     "lightnvr_media_memory_excess_bytes{pool=\"%s\"} %zu\n"
                     "lightnvr_media_memory_ceiling_bytes{pool=\"%s\"} %zu\n",
                pools[p], use.bytes, pools[p], use.peak_bytes,
                pools[p], use.limit_bytes, pools[p], use.packets, pools[p], use.queues,
                pools[p], use.excess_bytes, pools[p], use.ceiling_bytes);
    }
    if (fclose(out)) {
        free(text);
        return NULL;
    }
    return text;
}
