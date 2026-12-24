// SPDX-License-Identifier: GPL-3.0-or-later
// Load the recording capacity lock without cameras, muxing or payload writes.
// Usage: admission WRITERS CHECKS_PER_SECOND SECONDS [BYTE_QUOTA [BYTES_PER_CHECK]]
// With BYTES_PER_CHECK, each check is followed by reporting that much written.
// A rate of 0 runs one thread flat out and reports the cost of a single check.
#define _GNU_SOURCE
#include "core/config.h"
#include "database/db_core.h"
#include "database/db_storage_targets.h"
#include "database/db_streams.h"
#include "storage/recording_capacity.h"
#include "telemetry/media_diagnostics.h"
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

static recording_claim_t **claims;
static int writers, rate, seconds;
static atomic_ulong checks, late;
static int64_t deadline;
static uint64_t growth;

static int64_t now(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (int64_t)ts.tv_sec * 1000000000 + ts.tv_nsec;
}

static void *writer(void *arg) {
    int index = (int)(intptr_t)arg;
    int64_t step = 1000000000 / rate;
    int64_t next = now() + step * index / writers;
    unsigned long done = 0, missed = 0;
    while (next < deadline) {
        struct timespec ts = {next / 1000000000, next % 1000000000};
        clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &ts, NULL);
        uint64_t end = growth ? growth * (done + 1) : 1000;
        if (recording_claim_check(claims[index], end, false)) abort();
        if (growth) recording_claim_written(claims[index], end, true);
        done++;
        missed += now() > next + step;
        next += step;
    }
    atomic_fetch_add(&checks, done);
    atomic_fetch_add(&late, missed);
    return NULL;
}

int main(int argc, char **argv) {
    if (argc < 4) return 2;
    writers = atoi(argv[1]);
    rate = atoi(argv[2]);
    seconds = atoi(argv[3]);
    char root[] = "/tmp/admission-XXXXXX", path[256], uuid[LIGHTNVR_UUID_STRING_SIZE];
    if (writers < 1 || writers > MAX_STREAMS || !mkdtemp(root)) return 2;
    load_default_config(&g_config);
    g_config.storage_min_free_pct = 0;
    if (argc > 4) g_config.max_storage_size = strtoull(argv[4], NULL, 10);
    if (argc > 5) growth = strtoull(argv[5], NULL, 10);
    snprintf(path, sizeof(path), "%s/db", root);
    if (init_database_ex(path, DB_INIT_NO_BACKUP | DB_INIT_NO_CHECK) ||
        db_storage_target_bootstrap_default(root, uuid)) return 3;
    media_diagnostics_init();
    recording_capacity_start(root);
    claims = calloc((size_t)writers, sizeof(*claims));
    for (int i = 0; i < writers; i++) {
        stream_config_t config = {.enabled = true, .record = true};
        snprintf(config.name, sizeof(config.name), "camera-%d", i);
        strcpy(config.url, "rtsp://fixture/live");
        if (!add_stream_config(&config)) return 4;
        snprintf(path, sizeof(path), "%s/%d.mp4", root, i);
        if (recording_claim_open(&claims[i], config.name, path, 60) < 0) return 5;
    }
    int64_t begin = now();
    deadline = begin + (int64_t)seconds * 1000000000;
    if (!rate) {
        unsigned long done = 0;
        for (; now() < deadline; done++)
            if (recording_claim_check(claims[0], 1000, false)) abort();
        printf("{\"writers\":%d,\"ns_per_check\":%.0f}\n", writers, (double)(now() - begin) / (double)done);
    } else {
        pthread_t *threads = calloc((size_t)writers, sizeof(*threads));
        pthread_attr_t attr;
        pthread_attr_init(&attr);
        pthread_attr_setstacksize(&attr, 256 * 1024);
        for (int i = 0; i < writers; i++)
            if (pthread_create(&threads[i], &attr, writer, (void *)(intptr_t)i)) return 6;
        for (int i = 0; i < writers; i++) pthread_join(threads[i], NULL);
        double took = (double)(now() - begin) / 1e9;
        printf("{\"writers\":%d,\"wanted_per_s\":%d,\"achieved_per_s\":%.0f,\"late_percent\":%.2f}\n",
               writers, writers * rate, (double)checks / took, 100.0 * (double)late / (double)checks);
        char *text = media_diagnostics_render();
        if (text) fputs(text, stderr);
        free(text);
    }
    fflush(NULL);
    // The kernel reclaims the claims. Remove only this run's own directory.
    char command[320];
    snprintf(command, sizeof(command), "rm -rf -- '%s'", root);
    int status = system(command);
    _exit(status != 0);
}
