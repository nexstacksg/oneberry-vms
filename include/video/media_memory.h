// SPDX-License-Identifier: GPL-3.0-or-later
#ifndef LIGHTNVR_MEDIA_MEMORY_H
#define LIGHTNVR_MEDIA_MEMORY_H

#include <stdbool.h>
#include <stddef.h>

// Process-wide accounting for compressed media held in memory. The pools have
// separate ceilings, so detection prebuffers cannot use up the space recorder
// queues need. Shared FFmpeg payloads are charged once per holder.
typedef enum { MEDIA_MEMORY_RECORDER, MEDIA_MEMORY_PREBUFFER, MEDIA_MEMORY_POOLS } media_memory_pool_t;

typedef struct {
    size_t bytes, peak_bytes, limit_bytes, packets;
    size_t queues;        // Holders that have the allowance below
    size_t excess_bytes;  // How far the pool is over its limit now
    size_t ceiling_bytes; // The most it can reach: limit plus every allowance
} media_memory_usage_t;

// The limit is not a hard ceiling. A queue holding less than this still gets its
// packets when others have used the pool up, so each one can add this much.
#define MEDIA_MEMORY_ALLOWANCE ((size_t)1024 * 1024)

// A quarter of the memory available to this process, per pool. Used until
// media_memory_set_limit() is called, or again after setting 0.
size_t media_memory_default_limit(void);
void media_memory_set_limit(media_memory_pool_t pool, size_t bytes);

// Reserve space for one packet. Returns false when it does not fit.
bool media_memory_charge(media_memory_pool_t pool, size_t bytes);
// As above, but a holder stays within MEDIA_MEMORY_ALLOWANCE at any time, so one
// stalled queue cannot starve the others. held is what this holder has charged.
bool media_memory_charge_fair(media_memory_pool_t pool, size_t bytes, size_t held);
void media_memory_release(media_memory_pool_t pool, size_t bytes);
// Count a queue that charges with the allowance, from its creation to its end.
void media_memory_add_queue(media_memory_pool_t pool);
void media_memory_remove_queue(media_memory_pool_t pool);
media_memory_usage_t media_memory_usage(media_memory_pool_t pool);
#endif
