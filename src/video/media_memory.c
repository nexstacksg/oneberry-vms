// SPDX-License-Identifier: GPL-3.0-or-later
#include "video/media_memory.h"
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

static struct {
    atomic_size_t bytes, peak, limit, packets, queues;
} pools[MEDIA_MEMORY_POOLS];

static size_t read_limit(const char *path) {
    char text[32] = "";
    FILE *file = fopen(path, "r");
    if (!file) return SIZE_MAX;
    bool read = fgets(text, sizeof(text), file) != NULL;
    fclose(file);
    unsigned long long value = read ? strtoull(text, NULL, 10) : 0; // "max" gives 0
    return value ? (size_t)value : SIZE_MAX;
}

size_t media_memory_default_limit(void) {
    static atomic_size_t cached;
    size_t limit = atomic_load(&cached);
    if (limit) return limit;
    long pages = sysconf(_SC_PHYS_PAGES), page = sysconf(_SC_PAGESIZE);
    size_t total = pages > 0 && page > 0 ? (size_t)pages * (size_t)page : (size_t)256 * 1024 * 1024;
    size_t v2 = read_limit("/sys/fs/cgroup/memory.max");
    size_t v1 = read_limit("/sys/fs/cgroup/memory/memory.limit_in_bytes");
    if (v2 < total) total = v2;
    if (v1 < total) total = v1;
    limit = total / 4;
    atomic_store(&cached, limit);
    return limit;
}

static size_t pool_limit(media_memory_pool_t pool) {
    size_t limit = atomic_load(&pools[pool].limit);
    return limit ? limit : media_memory_default_limit();
}

void media_memory_set_limit(media_memory_pool_t pool, size_t bytes) {
    atomic_store(&pools[pool].limit, bytes);
}

static bool charge(media_memory_pool_t pool, size_t bytes, size_t limit) {
    size_t used = atomic_load(&pools[pool].bytes);
    do {
        if (bytes > limit || used > limit - bytes) return false;
    } while (!atomic_compare_exchange_weak(&pools[pool].bytes, &used, used + bytes));
    atomic_fetch_add(&pools[pool].packets, 1);
    size_t now = used + bytes, peak = atomic_load(&pools[pool].peak);
    while (now > peak && !atomic_compare_exchange_weak(&pools[pool].peak, &peak, now)) {}
    return true;
}

bool media_memory_charge(media_memory_pool_t pool, size_t bytes) {
    return charge(pool, bytes, pool_limit(pool));
}

bool media_memory_charge_fair(media_memory_pool_t pool, size_t bytes, size_t held) {
    bool small = held < MEDIA_MEMORY_ALLOWANCE && bytes <= MEDIA_MEMORY_ALLOWANCE - held;
    return charge(pool, bytes, small ? SIZE_MAX : pool_limit(pool));
}

void media_memory_release(media_memory_pool_t pool, size_t bytes) {
    atomic_fetch_sub(&pools[pool].bytes, bytes);
    atomic_fetch_sub(&pools[pool].packets, 1);
}

void media_memory_add_queue(media_memory_pool_t pool) {
    atomic_fetch_add(&pools[pool].queues, 1);
}

void media_memory_remove_queue(media_memory_pool_t pool) {
    atomic_fetch_sub(&pools[pool].queues, 1);
}

media_memory_usage_t media_memory_usage(media_memory_pool_t pool) {
    size_t bytes = atomic_load(&pools[pool].bytes), limit = pool_limit(pool);
    size_t queues = atomic_load(&pools[pool].queues);
    return (media_memory_usage_t){
        .bytes = bytes,
        .peak_bytes = atomic_load(&pools[pool].peak),
        .limit_bytes = limit,
        .packets = atomic_load(&pools[pool].packets),
        .queues = queues,
        .excess_bytes = bytes > limit ? bytes - limit : 0,
        .ceiling_bytes = limit + queues * MEDIA_MEMORY_ALLOWANCE,
    };
}
