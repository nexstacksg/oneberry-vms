/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2025-2026 OpenSensor Engineering and LightNVR contributors
 *
 * This file is part of LightNVR <https://github.com/opensensor/lightNVR>.
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/statvfs.h>
#include <dirent.h>
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>
#include <pthread.h>

#include "storage/storage_manager.h"
#include "storage/storage_deletion.h"
#include "storage/storage_source.h"
#include "storage/storage_migration.h"
#include "storage/storage_manager_streams_cache.h"
#include "storage/storage_target_health.h"
#include "database/db_core.h"
#include "database/db_auth.h"
#include "database/db_streams.h"
#include "database/db_recordings.h"
#include "database/db_storage_targets.h"
#include "database/db_detections.h"
#include "database/db_lpr_reads.h"
#include "database/db_system_settings.h"
#include "web/api_handlers_recordings_thumbnail.h"
#include "storage/recording_capacity.h"
#include "video/fmp4_index.h"
#include "video/recording_media_probe.h"
#include "video/recording_path.h"
#include "video/hls/hls_directory.h"
#include "core/config.h"
#include "core/event_producers.h"
#include "core/logger.h"
#include "core/mqtt_client.h"
#include "core/observation_retention.h"
#include "core/path_utils.h"
#include "utils/strings.h"
#include "storage/nas_storage.h"
#include "storage/nas_backup.h"

// Retention must consider every stream supported by this NVR instance.
#define MAX_STREAMS_BATCH MAX_STREAMS
#define MAX_RECORDING_PATH_LENGTH 768
// Maximum recordings to delete per stream per batch (loop fetches multiple batches)
#define MAX_RECORDINGS_PER_STREAM 100
// Rows per detections-prune statement. Bounded so a large backlog is worked
// off across cycles instead of holding the database mutex for one huge delete.
// Each detection row sits in more than a dozen indexes, so a 5000-row batch
// held the writer mutex for hundreds of milliseconds at a time; 500 keeps a
// batch to a few tens of milliseconds and pacing yields between batches.
#define MAX_DETECTIONS_PER_BATCH 500

// Time budget (seconds) for the entire retention policy pass.
// Prevents the cleanup thread from blocking indefinitely on massive backlogs.
#define RETENTION_TIME_BUDGET_SEC 300

static bool stale_media_target_is_available(const recording_metadata_t *recording);

static pthread_mutex_t root_lock = PTHREAD_MUTEX_INITIALIZER;

// Storage manager state
static struct {
    char storage_path[MAX_PATH_LENGTH];
    uint64_t max_size;
    int retention_days;
    bool auto_delete_oldest;
    uint64_t total_space;
    uint64_t used_space;
    uint64_t reserved_space;
    uint64_t startup_recording_id;
    bool startup_recording_boundary_valid;
} storage_manager = {
    .storage_path = "",
    .max_size = 0,
    .retention_days = 30,
    .auto_delete_oldest = true,
    .total_space = 0,
    .used_space = 0,
    .reserved_space = 0
};

/*
 * Maintenance shares one SQLite connection and one unfair mutex with every
 * API handler. Deleting in a tight loop re-takes that mutex the instant it is
 * released, so waiting handlers starve and the UI stalls for the length of a
 * cleanup cycle. After each unit of work sleep at least as long as the work
 * took, which caps maintenance at roughly half the wall clock, with a floor
 * that guarantees a hand-off window and a ceiling so a slow volume cannot
 * stall the cycle. Throughput stays ample: 20k deletions a day cost minutes.
 */
#define CLEANUP_PACE_MIN_US 5000L
#define CLEANUP_PACE_MAX_US 250000L

unsigned storage_cleanup_pace_delay_us(long elapsed_us) {
    if (elapsed_us < CLEANUP_PACE_MIN_US) return (unsigned)CLEANUP_PACE_MIN_US;
    if (elapsed_us > CLEANUP_PACE_MAX_US) return (unsigned)CLEANUP_PACE_MAX_US;
    return (unsigned)elapsed_us;
}

static void cleanup_pace_begin(struct timespec *started) {
    clock_gettime(CLOCK_MONOTONIC, started);
}

static void cleanup_pace_end(const struct timespec *started) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    long elapsed_us = (now.tv_sec - started->tv_sec) * 1000000L +
                      (now.tv_nsec - started->tv_nsec) / 1000L;
    usleep(storage_cleanup_pace_delay_us(elapsed_us));
}

/* Recordings whose local file was removed but which stay on the NAS backup */
static int kept_on_backup = 0;

static bool delete_recording_file_and_metadata_now(const recording_metadata_t *recording,
                                                   const char *context,
                                                   uint64_t *freed_bytes) {
    uint64_t removed = 0;
    if (freed_bytes) *freed_bytes = 0;

    struct stat media;
    if (!recording || !stale_media_target_is_available(recording) ||
        lstat(recording->file_path, &media) != 0 || !S_ISREG(media.st_mode))
        return false;
    int takeover = nas_backup_take_over(recording->id, recording->file_path);
    if (takeover < 0) return false;
    if (takeover > 0) {
        update_stream_storage_cache_remove_recording(recording->stream_name, recording->size_bytes);
        if (freed_bytes) {
            *freed_bytes = recording->size_bytes;
        }
        __atomic_add_fetch(&kept_on_backup, 1, __ATOMIC_RELAXED);
        return true;
    }

    if (storage_recording_expire_local(recording->id, &removed) != 0)
        return false;
    bool file_deleted = removed > 0;

    delete_recording_thumbnails(recording->id);

    char transcode_cache_path[MAX_PATH_LENGTH];
    if (build_recording_transcode_cache_path(g_config.storage_path, recording->id,
                                             transcode_cache_path,
                                             sizeof(transcode_cache_path)) == 0) {
        if (unlink(transcode_cache_path) != 0 && errno != ENOENT) {
            log_warn("%s: failed to delete transcode cache %s: %s",
                     context, transcode_cache_path, strerror(errno));
        }
    }

    if (file_deleted && freed_bytes) {
        *freed_bytes = recording->size_bytes;
    }

    return true;
}

/* Every deletion path goes through here, so every path is paced. */
static bool delete_recording_file_and_metadata(const recording_metadata_t *recording,
                                               const char *context,
                                               uint64_t *freed_bytes) {
    struct timespec started;
    cleanup_pace_begin(&started);
    bool deleted = delete_recording_file_and_metadata_now(recording, context, freed_bytes);
    cleanup_pace_end(&started);
    return deleted;
}

void storage_set_recording_root(const char *path) {
    pthread_mutex_lock(&root_lock);
    safe_strcpy(storage_manager.storage_path, path, sizeof(storage_manager.storage_path), 0);
    pthread_mutex_unlock(&root_lock);
}

static const char *recording_root(void) {
    static _Thread_local char root[MAX_PATH_LENGTH];
    pthread_mutex_lock(&root_lock);
    safe_strcpy(root, storage_manager.storage_path, sizeof(root), 0);
    pthread_mutex_unlock(&root_lock);
    return root;
}

int init_storage_manager(const char *storage_path, uint64_t max_size) {
    if (!storage_path) {
        log_error("Storage path is required");
        return -1;
    }

    // Copy storage path
    safe_strcpy(storage_manager.storage_path, storage_path, sizeof(storage_manager.storage_path), 0);

    // Set maximum size
    storage_manager.max_size = max_size;

    // Create storage directory if it doesn't exist
    if (mkdir_recursive(storage_path)) {
        log_error("Failed to create storage directory: %s", strerror(errno));
        return -1;
    }

    log_info("Storage manager initialized with path: %s", storage_path);

    /* main calls init_storage_manager after DB migration, before stream/HTTP
     * initialization or recording threads. Capture here, synchronously: the
     * controller may not run until after new writers start. AUTOINCREMENT and
     * ID-less recording inserts keep every later writer above this boundary.
     * Never replace a failed/empty capture with a background MAX(id) query. */
    storage_manager.startup_recording_boundary_valid =
        db_recordings_capture_startup_boundary(&storage_manager.startup_recording_id) == 0;
    if (!storage_manager.startup_recording_boundary_valid) {
        log_error("Failed to capture startup recording boundary; startup reconciliation will be skipped");
    }

    /* Registration must precede system_health_start(). Scheduled refreshes
     * only wake this bounded slow-tier collector. */
    (void)storage_target_health_register(
        "/", storage_path, g_config.health.write_probe_enabled);

    // Start the storage manager thread with a default interval of 1 hour
    if (start_storage_manager_thread(3600) != 0) {
        log_warn("Failed to start storage manager thread, automatic tasks will not be performed");
    }
    if (storage_migration_worker_start() != 0) {
        log_warn("Failed to start durable storage migration worker");
    }
    if (storage_source_worker_start() != 0)
        log_error("Could not start archive retrieval worker");
    return 0;
}

// Shutdown the storage manager
void shutdown_storage_manager(void) {
    storage_migration_worker_shutdown();
    storage_source_worker_shutdown();

    // Stop the storage manager thread
    // cppcheck-suppress knownConditionTrueFalse
    if (stop_storage_manager_thread() != 0) {
        log_warn("Failed to stop storage manager thread");
    }

    log_info("Storage manager shutdown");
}

// Open a new recording file
void* open_recording_file(const char *stream_name, const char *codec, int width, int height, int fps) {
    // Stub implementation
    log_debug("Opening recording file for stream: %s", stream_name);
    return NULL;
}

// Write frame data to a recording file
int write_frame_to_recording(void *handle, const uint8_t *data, size_t size,
                            uint64_t timestamp, bool is_key_frame) {
    // Stub implementation
    return 0;
}

// Close a recording file
int close_recording_file(void *handle) {
    // Stub implementation
    return 0;
}

// Get storage statistics
int get_storage_stats(storage_stats_t *stats) {
    if (!stats) {
        return -1;
    }

    // Initialize stats structure
    memset(stats, 0, sizeof(storage_stats_t));

    // Get filesystem statistics for where new recordings go (the NAS when connected)
    char stats_path[MAX_PATH_LENGTH];
    nas_recording_root(recording_root(), stats_path, sizeof(stats_path));
    struct statvfs fs_stats;
    if (statvfs(stats_path, &fs_stats) != 0) {
        log_error("Failed to get filesystem statistics: %s", strerror(errno));
        return -1;
    }

    // Calculate total, used, and free space
    uint64_t block_size = fs_stats.f_frsize;
    stats->total_space = (uint64_t)fs_stats.f_blocks * block_size;
    stats->free_space = (uint64_t)fs_stats.f_bavail * block_size;
    stats->used_space = stats->total_space - stats->free_space;
    stats->reserved_space = storage_manager.reserved_space;

    // Scan the storage directory to get recording statistics
    DIR *dir = opendir(recording_root());
    if (dir) {
        const struct dirent *entry;
        stats->total_recordings = 0;
        stats->total_recording_bytes = 0;
        stats->oldest_recording_time = UINT64_MAX;
        stats->newest_recording_time = 0;

        while ((entry = readdir(dir)) != NULL) {
            // Skip . and ..
            if (strcmp(entry->d_name, ".") == 0 || strcmp(entry->d_name, "..") == 0) {
                continue;
            }

            // Check if it's a directory (stream directory)
            char path[MAX_RECORDING_PATH_LENGTH];
            snprintf(path, sizeof(path), "%s/%s", recording_root(), entry->d_name);

            struct stat st;
            if (stat(path, &st) == 0 && S_ISDIR(st.st_mode)) {
                // Scan stream directory for recordings
                DIR *stream_dir = opendir(path);
                if (stream_dir) {
                    const struct dirent *rec_entry;

                    while ((rec_entry = readdir(stream_dir)) != NULL) {
                        // Skip . and ..
                        if (strcmp(rec_entry->d_name, ".") == 0 || strcmp(rec_entry->d_name, "..") == 0) {
                            continue;
                        }

                        // Check if it's a file
                        char rec_path[MAX_RECORDING_PATH_LENGTH];
                        snprintf(rec_path, sizeof(rec_path), "%s/%s", path, rec_entry->d_name);

                        struct stat rec_st;
                        if (stat(rec_path, &rec_st) == 0 && S_ISREG(rec_st.st_mode)) {
                            // Count recording and add size
                            stats->total_recordings++;
                            stats->total_recording_bytes += rec_st.st_size;

                            // Update oldest/newest recording time
                            if (rec_st.st_mtime < stats->oldest_recording_time) {
                                stats->oldest_recording_time = rec_st.st_mtime;
                            }
                            if (rec_st.st_mtime > stats->newest_recording_time) {
                                stats->newest_recording_time = rec_st.st_mtime;
                            }
                        }
                    }

                    closedir(stream_dir);
                }
            }
        }

        closedir(dir);

        // If no recordings found, reset timestamps
        if (stats->oldest_recording_time == UINT64_MAX) {
            stats->oldest_recording_time = 0;
        }
    }

    return 0;
}

// List recordings for a stream
int list_recordings(const char *stream_name, time_t start_time, time_t end_time,
                   recording_info_t *recordings, int max_count) {
    // Stub implementation
    return 0;
}

// Delete a recording
int delete_recording(const char *path) {
    if (!path) {
        log_error("Invalid path for delete_recording");
        return -1;
    }

    log_info("Deleting recording file: %s", path);

    // Attempt unlink directly instead of stat-then-unlink to avoid TOCTOU race condition.
    if (unlink(path) != 0) {
        log_error("Failed to delete file: %s (error: %s)", path, strerror(errno));
        return -1;
    }

    log_info("Successfully deleted recording file: %s", path);
    return 0;
}

/**
 * Collect the stream names an age-based retention pass must visit.
 *
 * Every configured stream is included whether or not it is enabled: a
 * disabled camera's footage still occupies the volume and must age out on
 * the same rules as when it was recording. Deleting a camera from the UI
 * without "permanent" merely sets enabled = 0, so on a long-lived deployment
 * disabled cameras can own most of the expired footage; the enabled-only
 * listing used to leave all of it to disk-pressure cleanup.
 *
 * Names that survive only in `recordings` (permanently deleted cameras) are
 * appended after the configured streams so their footage expires under their saved policy.
 *
 * @param names          Buffer of max_count MAX_STREAM_NAME entries
 * @param max_count      Capacity of names
 * @param configured_out Receives how many leading entries are configured
 *                       streams; entries at or beyond that index have no
 *                       streams row.
 * @return Total number of names collected, or -1 on error
 */
static int collect_retention_stream_names(char names[][MAX_STREAM_NAME],
                                          int max_count,
                                          int *configured_out) {
    int configured = get_all_stream_names_including_disabled(names, max_count);
    if (configured < 0) {
        *configured_out = 0;
        return -1;
    }
    *configured_out = configured;

    if (configured >= max_count) {
        return configured;
    }

    int orphans = get_orphaned_recording_stream_names(names + configured,
                                                      max_count - configured);
    if (orphans < 0) {
        // Configured streams can still be processed; the orphans just wait.
        log_warn("Failed to list recordings of deleted streams - skipping them this cycle");
        return configured;
    }

    return configured + orphans;
}

/**
 * Apply per-stream retention policy
 *
 * All recording types share one deadline. Deleted cameras use their frozen policy.
 *
 * @return Number of recordings deleted, or -1 on error
 */
static int expire_recordings(uint64_t *removed_bytes) {
    log_info("Applying per-stream retention policy");

    int total_deleted = 0;
    uint64_t total_freed = 0;
    time_t budget_start = time(NULL);

    // Keep the stream-name batch off worker-thread stacks. At the 1024-stream
    // ceiling this buffer is 256 KiB by itself.
    char (*stream_names)[MAX_STREAM_NAME] = calloc(MAX_STREAMS_BATCH, sizeof(*stream_names));
    if (!stream_names) {
        log_error("Failed to allocate stream-name buffer for retention policy");
        return -1;
    }
    int configured_count = 0;
    int stream_count = collect_retention_stream_names(stream_names, MAX_STREAMS_BATCH,
                                                      &configured_count);

    if (stream_count < 0) {
        log_error("Failed to get stream names for retention policy");
        free(stream_names);
        return -1;
    }

    if (stream_count == 0) {
        log_debug("No streams found for retention policy");
    }

    if (stream_count == MAX_STREAMS_BATCH) {
        log_warn("Stream count reached batch limit (%d) - some streams may be skipped for retention cleanup",
                 MAX_STREAMS_BATCH);
    }

    log_info("Processing retention policy for %d configured streams and %d deleted streams with recordings",
             configured_count, stream_count - configured_count);

    // Allocate a reusable batch buffer on the heap (avoids large stack frames in loops)
    recording_metadata_t *batch = calloc(MAX_RECORDINGS_PER_STREAM, sizeof(recording_metadata_t));
    if (!batch) {
        log_error("Failed to allocate recording batch buffer for retention policy");
        free(stream_names);
        return -1;
    }

    // Process each stream
    for (int s = 0; s < stream_count; s++) {
        // Check time budget
        if (time(NULL) - budget_start >= RETENTION_TIME_BUDGET_SEC) {
            log_warn("Retention time budget (%d s) exceeded after processing %d/%d streams, "
                     "deleted %d recordings so far - remaining streams deferred to next cycle",
                     RETENTION_TIME_BUDGET_SEC, s, stream_count, total_deleted);
            break;
        }

        const char *stream_name = stream_names[s];
        stream_retention_config_t config = {0};

        // Missing cameras can expire only through the per-recording snapshot.
        if (s < configured_count && get_stream_retention_config(stream_name, &config) != 0)
            continue;

        {
            int stream_deleted = 0;
            int count, before;
            do {
                before = stream_deleted;
                if (time(NULL) - budget_start >= RETENTION_TIME_BUDGET_SEC) break;

                count = get_recordings_for_retention(stream_name,
                                                     config.retention_days,
                                                     config.detection_retention_days,
                                                     batch,
                                                     MAX_RECORDINGS_PER_STREAM);

                if (count > 0) {
                    for (int i = 0; i < count; i++) {
                        uint64_t freed_bytes = 0;
                        if (delete_recording_file_and_metadata(&batch[i],
                                                              "Retention cleanup",
                                                              &freed_bytes)) {
                            total_freed += freed_bytes;
                            total_deleted++;
                            stream_deleted++;
                        }
                    }
                }
            } while (count == MAX_RECORDINGS_PER_STREAM && stream_deleted > before);

            if (stream_deleted > 0) {
                log_info("Stream %s: deleted %d recordings past retention", stream_name, stream_deleted);
            }
        }

        // Prune detection metadata separately from the recording files.
        //
        // Recording retention above only removes rows from `recordings`; the
        // per-detection rows outlive the footage they describe and are written
        // continuously (one row per detected object, every detection interval).
        // Without this they grow without bound, and the secondary indexes on
        // them grow faster than the table -- which is what makes the database
        // large enough for the startup consistency check to become an outage.
        if (config.detection_retention_days > 0) {
            uint64_t detection_max_age =
                (uint64_t)config.detection_retention_days * 86400ULL;
            int detections_deleted = 0;
            int pruned;
            do {
                if (time(NULL) - budget_start >= RETENTION_TIME_BUDGET_SEC) break;

                struct timespec prune_started;
                cleanup_pace_begin(&prune_started);
                pruned = delete_old_detections_for_stream(stream_name,
                                                          detection_max_age,
                                                          MAX_DETECTIONS_PER_BATCH);
                cleanup_pace_end(&prune_started);
                if (pruned > 0) {
                    detections_deleted += pruned;
                }
            } while (pruned == MAX_DETECTIONS_PER_BATCH);

            if (detections_deleted > 0) {
                log_info("Stream %s: deleted %d detections past %d-day retention",
                         stream_name, detections_deleted, config.detection_retention_days);
            }
        }

    }
    free(batch);
    free(stream_names);

    // LPR metadata has an independent policy because its sensitivity and
    // deletion obligations do not necessarily match either video or generic
    // detection retention. Work in the same bounded batches/time budget.
    char lpr_days_text[32] = {0};
    if (time(NULL) - budget_start < RETENTION_TIME_BUDGET_SEC &&
        db_get_system_setting("lpr_retention_days", lpr_days_text,
                              sizeof(lpr_days_text)) == 0) {
        char *end = NULL;
        long lpr_days = strtol(lpr_days_text, &end, 10);
        if (end != lpr_days_text && *end == '\0' && lpr_days > 0 &&
            lpr_days <= 36500) {
            int64_t cutoff_ms = ((int64_t)time(NULL) -
                                 (int64_t)lpr_days * 86400) * 1000;
            int lpr_deleted = 0;
            int pruned = 0;
            do {
                struct timespec lpr_started;
                cleanup_pace_begin(&lpr_started);
                pruned = db_lpr_reads_prune(cutoff_ms,
                                            MAX_DETECTIONS_PER_BATCH);
                cleanup_pace_end(&lpr_started);
                if (pruned > 0) lpr_deleted += pruned;
            } while (pruned == MAX_DETECTIONS_PER_BATCH &&
                     time(NULL) - budget_start < RETENTION_TIME_BUDGET_SEC);
            if (lpr_deleted > 0) {
                log_info("Deleted %d protected LPR reads past %ld-day retention",
                         lpr_deleted, lpr_days);
            }
        }
    }

    // Absence, file mtime and capacity pressure cannot establish expiry.
    int kept = __atomic_exchange_n(&kept_on_backup, 0, __ATOMIC_RELAXED);
    log_info("Retention policy complete: deleted %d recordings (%d of them only locally, kept on the NAS backup), "
             "freed %lu bytes", total_deleted, kept, (unsigned long)total_freed);

    if (removed_bytes) *removed_bytes = total_freed;
    return total_deleted;
}

int apply_retention_policy(void) {
    return expire_recordings(NULL);
}

int set_max_storage_size(uint64_t max_size) {
    storage_manager.max_size = max_size;
    return 0;
}

// Set retention days
int set_retention_days(int days) {
    if (days < 0) {
        return -1;
    }

    storage_manager.retention_days = days;
    return 0;
}

// Check if storage is available
bool is_storage_available(void) {
    struct stat st;
    return (stat(recording_root(), &st) == 0 && S_ISDIR(st.st_mode));
}

// Get path to a recording file
int get_recording_path(const char *stream_name, time_t timestamp, char *path, size_t path_size) {
    // Stub implementation
    return 0;
}

// Create a directory for a stream if it doesn't exist
int create_stream_directory(const char *stream_name) {
    if (!stream_name) {
        return -1;
    }

    // Sanitize the stream name so that names with spaces work correctly.
    char encoded_name[MAX_STREAM_NAME];
    sanitize_stream_name(stream_name, encoded_name, MAX_STREAM_NAME);

    char dir_path[MAX_PATH_LENGTH];
    snprintf(dir_path, sizeof(dir_path), "%s/%s", recording_root(), encoded_name);

    if (ensure_dir(dir_path)) {
        log_error("Failed to create stream directory");
        return -1;
    }

    return 0;
}

// ============================================================================
// Unified Storage Controller - Tiered Wake Cycle Architecture
// ============================================================================
//
// Heartbeat (60s):   Disk pressure detection via statvfs(), health monitoring
// Standard (15min):  Tiered retention cleanup, quota enforcement, cache refresh
// Deep (6h):         Full analytics, daily stats, session cleanup
// Emergency:         On-demand triggered by pressure or API
//
// Memory budget: Heartbeat <4KB, Standard <256KB, Deep <1MB, Emergency <512KB
// ============================================================================

// Tiered wake cycle intervals (seconds)
#define HEARTBEAT_INTERVAL_SEC    60
#define STANDARD_INTERVAL_SEC    900   // 15 minutes
#define DEEP_INTERVAL_SEC      21600   // 6 hours

// Unified storage controller thread state
static struct {
    pthread_t thread;
    volatile bool running;
    volatile bool exited;
    pthread_mutex_t mutex;
    pthread_cond_t cond;

    // Tiered cycle tracking
    time_t last_heartbeat;
    time_t last_standard;
    time_t last_deep;

    // Disk pressure state (protected by mutex)
    storage_health_t health;

    // Force flags (set by API, cleared by thread)
    volatile bool force_cleanup;
    volatile bool force_aggressive;
} unified_ctrl = {
    .running = false,
    .exited = true,
    .mutex = PTHREAD_MUTEX_INITIALIZER,
    .cond = PTHREAD_COND_INITIALIZER,
    .last_heartbeat = 0,
    .last_standard = 0,
    .last_deep = 0,
    .health = {
        .pressure_level = DISK_PRESSURE_NORMAL,
        .free_space_pct = 100.0,
        .free_space_bytes = 0,
        .total_space_bytes = 0,
        .used_space_bytes = 0,
        .last_check_time = 0,
        .last_cleanup_time = 0,
        .last_deep_time = 0,
        .last_cleanup_deleted = 0,
        .last_cleanup_freed = 0
    },
    .force_cleanup = false,
    .force_aggressive = false
};

/**
 * Classify a free-space percentage into a pressure level using the
 * operator-configured thresholds (falling back to the compiled defaults).
 *
 * The pure evaluate_disk_pressure_level() in the header remains the canonical,
 * test-friendly implementation; this wrapper simply lets deployments tune the
 * bands without a recompile.
 */
static disk_pressure_level_t evaluate_disk_pressure_level_cfg(double free_pct) {
    double emerg = g_config.storage_pressure_emergency_pct;
    double crit  = g_config.storage_pressure_critical_pct;
    double warn  = g_config.storage_pressure_warning_pct;

    // Guard against an unconfigured/zeroed config: fall back to defaults.
    if (!(emerg > 0.0 && crit > emerg && warn > crit)) {
        return evaluate_disk_pressure_level(free_pct);
    }

    if (free_pct < emerg) return DISK_PRESSURE_EMERGENCY;
    if (free_pct < crit)  return DISK_PRESSURE_CRITICAL;
    if (free_pct < warn)  return DISK_PRESSURE_WARNING;
    return DISK_PRESSURE_NORMAL;
}

static const char *disk_pressure_event_level(disk_pressure_level_t level) {
    switch (level) {
        case DISK_PRESSURE_WARNING: return "warning";
        case DISK_PRESSURE_CRITICAL: return "critical";
        case DISK_PRESSURE_EMERGENCY: return "emergency";
        case DISK_PRESSURE_NORMAL: return "normal";
    }
    return "normal";
}

/**
 * Current free space as a fraction of total (0-100), or -1.0 on error.
 */
static double current_free_pct_at(const char *root_path,
                                  uint64_t *free_bytes_out,
                                  uint64_t *total_bytes_out) {
    struct statvfs fs;
    if (!root_path || statvfs(root_path, &fs) != 0) {
        return -1.0;
    }
    uint64_t total = (uint64_t)fs.f_blocks * fs.f_frsize;
    uint64_t avail = (uint64_t)fs.f_bavail * fs.f_frsize;
    if (free_bytes_out)  *free_bytes_out = avail;
    if (total_bytes_out) *total_bytes_out = total;
    return total > 0 ? ((double)avail / (double)total) * 100.0 : 0.0;
}

static double current_free_pct(uint64_t *free_bytes_out,
                               uint64_t *total_bytes_out) {
    return current_free_pct_at(recording_root(), free_bytes_out,
                               total_bytes_out);
}

/**
 * Free-space target (in bytes) the emergency paths aim to restore: enough to
 * climb back above the critical band with a little headroom, but at least the
 * configured capacity reserve. Returns 0 if the target is already met.
 */
static uint64_t emergency_target_free_bytes(uint64_t total_bytes, uint64_t free_bytes) {
    double target_pct = g_config.storage_pressure_critical_pct + 2.0;
    if ((double)g_config.storage_min_free_pct > target_pct) {
        target_pct = (double)g_config.storage_min_free_pct;
    }
    if (target_pct <= 0.0) target_pct = 7.0;   // Safe floor.
    if (target_pct > 50.0) target_pct = 50.0;  // Never over-delete.

    uint64_t target = (uint64_t)((double)total_bytes * target_pct / 100.0);
    return free_bytes >= target ? 0 : target;
}

/**
 * Invoke the filesystem reclaimer to pull free space back above the critical
 * band. Used as the last resort when the DB-driven emergency deletion cannot
 * relieve pressure (no eligible rows, or the DB itself is unavailable/corrupt).
 *
 * @return bytes freed
 */
static uint64_t emergency_filesystem_fallback(const char *reason) {
    uint64_t free_bytes = 0, total_bytes = 0;
    if (current_free_pct(&free_bytes, &total_bytes) < 0.0) {
        return 0;
    }
    uint64_t target = emergency_target_free_bytes(total_bytes, free_bytes);
    if (target == 0) {
        return 0;  // Already have enough headroom.
    }
    log_warn("Emergency filesystem fallback (%s): free=%llu MB, target=%llu MB",
             reason ? reason : "",
             (unsigned long long)(free_bytes / (1024ULL * 1024ULL)),
             (unsigned long long)(target / (1024ULL * 1024ULL)));
    // Deleting media without a healthy catalog cannot honor protection or
    // archive intent. Reclaim only disposable cache and let capture pressure
    // handling pause writes if durable retention leaves no safe candidate.
    storage_migration_worker_wake();
    return storage_source_trim(target > free_bytes ? target - free_bytes : 0);
}


// ---- Heartbeat Cycle: Disk Pressure Detection ----

/**
 * Detect disk pressure level using statvfs()
 * Updates unified_ctrl.health under mutex
 * Memory budget: <4KB (stack only, no heap allocations)
 */
static void heartbeat_check_disk_pressure(void) {
    struct statvfs fs;
    if (statvfs(recording_root(), &fs) != 0) {
        log_error("Heartbeat: failed to statvfs(%s): %s",
                  recording_root(), strerror(errno));
        return;
    }

    uint64_t total = (uint64_t)fs.f_blocks * fs.f_frsize;
    uint64_t avail = (uint64_t)fs.f_bavail * fs.f_frsize;
    uint64_t used  = total > avail ? total - avail : 0;
    double free_pct = total > 0 ? ((double)avail / (double)total) * 100.0 : 0.0;

    // Determine pressure level using operator-configurable thresholds.
    disk_pressure_level_t new_level = evaluate_disk_pressure_level_cfg(free_pct);

    // Update health state under mutex
    pthread_mutex_lock(&unified_ctrl.mutex);
    disk_pressure_level_t old_level = unified_ctrl.health.pressure_level;
    unified_ctrl.health.pressure_level = new_level;
    unified_ctrl.health.free_space_pct = free_pct;
    unified_ctrl.health.free_space_bytes = avail;
    unified_ctrl.health.total_space_bytes = total;
    unified_ctrl.health.used_space_bytes = used;
    unified_ctrl.health.last_check_time = time(NULL);
    pthread_mutex_unlock(&unified_ctrl.mutex);

    // Log and publish MQTT event on pressure level changes
    if (new_level != old_level) {
        if (new_level > old_level) {
            log_warn("Disk pressure INCREASED: %s -> %s (%.1f%% free, %llu MB available)",
                     disk_pressure_level_str(old_level), disk_pressure_level_str(new_level),
                     free_pct, (unsigned long long)(avail / (1024ULL * 1024ULL)));
        } else {
            log_info("Disk pressure decreased: %s -> %s (%.1f%% free)",
                     disk_pressure_level_str(old_level), disk_pressure_level_str(new_level),
                     free_pct);
        }

        char event_error[256] = {0};
        double used_pct = 100.0 - free_pct;
        int event_result;
        if (new_level == DISK_PRESSURE_NORMAL) {
            event_result = event_producer_publish_storage_recovered(
                disk_pressure_event_level(old_level), used_pct, avail,
                time(NULL), event_error, sizeof(event_error));
        } else {
            event_result = event_producer_publish_storage_pressure(
                disk_pressure_event_level(new_level),
                disk_pressure_event_level(old_level), used_pct, avail,
                time(NULL), event_error, sizeof(event_error));
        }
        if (event_result != 0) {
            log_warn("Could not enqueue normalized storage pressure event: %s",
                     event_error[0] ? event_error : "unknown error");
        }

        // Publish pressure change to MQTT: {prefix}/storage/pressure
        char mqtt_topic[256];
        char mqtt_payload[512];
        snprintf(mqtt_topic, sizeof(mqtt_topic), "%s/storage/pressure",
                 g_config.mqtt_topic_prefix);
        snprintf(mqtt_payload, sizeof(mqtt_payload),
                 "{\"previous\":\"%s\",\"current\":\"%s\","
                 "\"free_pct\":%.1f,\"free_mb\":%llu,\"total_mb\":%llu}",
                 disk_pressure_level_str(old_level),
                 disk_pressure_level_str(new_level),
                 free_pct,
                 (unsigned long long)(avail / (1024ULL * 1024ULL)),
                 (unsigned long long)(total / (1024ULL * 1024ULL)));
        mqtt_publish_raw(mqtt_topic, mqtt_payload, true);
    }

    log_debug("Heartbeat: %.1f%% free (%llu MB), pressure=%s",
              free_pct, (unsigned long long)(avail / (1024ULL * 1024ULL)),
              disk_pressure_level_str(new_level));
}

// ---- Emergency Cleanup: Pressure-Driven Deletion ----

bool storage_paths_share_filesystem(const char *first, const char *second) {
    struct stat first_info;
    struct stat second_info;
    if (!first || !second || first[0] == '\0' || second[0] == '\0') {
        return false;
    }
    if (stat(first, &first_info) != 0 || stat(second, &second_info) != 0) {
        return false;
    }
    return first_info.st_dev == second_info.st_dev;
}

int storage_cleanup_target_pressure(
    const char *storage_target_uuid, storage_target_cleanup_result_t *result) {
    storage_target_cleanup_result_t local_result;
    memset(&local_result, 0, sizeof(local_result));
    local_result.initial_pressure = STORAGE_TARGET_PRESSURE_UNAVAILABLE;

    if (!storage_target_uuid || storage_target_uuid[0] == '\0') {
        return -1;
    }

    storage_target_t target;
    db_storage_target_result_t probe = storage_target_probe_and_publish(
        storage_target_uuid, false, &target);
    if (probe != DB_STORAGE_TARGET_OK || !target.enabled ||
        (target.mount_required &&
         !db_storage_target_mount_guard_active(&target))) {
        if (result) *result = local_result;
        if (probe == DB_STORAGE_TARGET_UNAVAILABLE ||
            probe == DB_STORAGE_TARGET_OK) return 1;
        return -1;
    }

    uint64_t available = 0;
    uint64_t capacity = 0;
    if (current_free_pct_at(target.root_path, &available, &capacity) < 0.0) {
        if (result) *result = local_result;
        return -1;
    }
    local_result.available_bytes_before = available;
    local_result.available_bytes_after = available;
    local_result.initial_pressure = storage_target_pressure_evaluate(
        capacity, available, target.reserve_bytes,
        target.high_watermark_pct);
    if (local_result.initial_pressure == STORAGE_TARGET_PRESSURE_NORMAL ||
        local_result.initial_pressure == STORAGE_TARGET_PRESSURE_UNAVAILABLE) {
        if (result) *result = local_result;
        return 1;
    }

    local_result.target_free_bytes = storage_target_cleanup_goal_bytes(
        capacity, target.reserve_bytes, target.low_watermark_pct);
    log_warn("Target pressure cleanup: target=%s (%s), pressure=%s, "
             "available=%llu MB, goal=%llu MB",
             target.name, target.uuid,
             storage_target_pressure_name(local_result.initial_pressure),
             (unsigned long long)(available / (1024ULL * 1024ULL)),
             (unsigned long long)(local_result.target_free_bytes /
                                  (1024ULL * 1024ULL)));

    // Watermarks signal capacity pressure. Only age expiry may retire video.
    storage_migration_worker_wake();
    if (result) *result = local_result;
    return 0;
}

static void cleanup_pressured_targets(void) {
    if (get_disk_pressure_level() >= DISK_PRESSURE_WARNING) {
        storage_source_trim(256ULL * 1024 * 1024);
        storage_migration_worker_wake();
    }
    int total = db_storage_target_count();
    if (total <= 0 || total > STORAGE_TARGET_MAX_COUNT) return;
    // ~1.6 KB per target: keep the inventory off this thread's stack for the
    // same reason as the stream-name buffers above.
    storage_target_t *targets = calloc((size_t)total, sizeof(*targets));
    if (!targets) {
        log_error("Failed to allocate storage target list for pressure cleanup");
        return;
    }
    int count = db_storage_target_list(targets, total);
    for (int index = 0; index < count; index++) {
        if (!targets[index].enabled) continue;
        storage_target_cleanup_result_t result;
        (void)storage_cleanup_target_pressure(targets[index].uuid, &result);
    }
    free(targets);
}

// Both periodic and emergency cleanup use the same expiry check. Re-measure
// the volume after journal completion before a pressure pause can clear.
static void run_cleanup_cycle(bool aggressive) {
    time_t cycle_start = time(NULL);
    uint64_t freed = 0;
    int deleted = expire_recordings(&freed);
    if (deleted > 0) {
        log_info("Standard cleanup: retention policy deleted %d recordings", deleted);
    } else if (deleted < 0) {
        log_error("Standard cleanup: retention policy error");
    }

    if (aggressive || get_disk_pressure_level() >= DISK_PRESSURE_CRITICAL)
        emergency_filesystem_fallback("disk pressure");
    if (force_refresh_cache() != 0) log_warn("Storage cache refresh failed");
    heartbeat_check_disk_pressure();

    pthread_mutex_lock(&unified_ctrl.mutex);
    disk_pressure_level_t pressure = unified_ctrl.health.pressure_level;
    unified_ctrl.health.last_cleanup_deleted = deleted;
    unified_ctrl.health.last_cleanup_freed = freed;
    unified_ctrl.health.last_cleanup_time = time(NULL);
    pthread_mutex_unlock(&unified_ctrl.mutex);

    time_t elapsed = time(NULL) - cycle_start;
    log_info("Standard cleanup cycle complete in %ld seconds (deleted=%d)",
             (long)elapsed, deleted);

    // Publish cleanup results to MQTT: {prefix}/storage/cleanup
    if (deleted > 0) {
        char mqtt_topic[256];
        char mqtt_payload[512];
        snprintf(mqtt_topic, sizeof(mqtt_topic), "%s/storage/cleanup",
                 g_config.mqtt_topic_prefix);
        snprintf(mqtt_payload, sizeof(mqtt_payload),
                 "{\"deleted\":%d,\"tier_deleted\":%d,\"freed_bytes\":%llu,"
                 "\"elapsed_sec\":%ld,\"pressure\":\"%s\"}",
                 deleted, 0,
                 (unsigned long long)freed,
                 (long)elapsed,
                 disk_pressure_level_str(pressure));
        mqtt_publish_raw(mqtt_topic, mqtt_payload, false);
    }
}

// ---- Deep Maintenance Cycle (6h) ----

// The last recovery pass failed or left recordings. Only the controller uses this.
static bool recovery_pending;

/**
 * Deep maintenance: session cleanup, full analytics
 * Memory budget: <1MB
 */
static void deep_maintenance_cycle(void) {
    log_info("Deep maintenance cycle starting");

    // 1. Clean up expired authentication sessions
    int sessions_deleted = db_auth_cleanup_sessions();
    if (sessions_deleted > 0) {
        log_info("Deep maintenance: cleaned up %d expired sessions", sessions_deleted);
    } else if (sessions_deleted < 0) {
        log_warn("Deep maintenance: session cleanup error");
    }

    // 2. Prune completed deletion-ledger entries. Every recording deletion
    //    journals a storage_deletions row plus one object row per file; left
    //    alone they grew to millions of rows on a busy site and made every
    //    later deletion (and everything waiting on the DB mutex) slower.
    int ledger_pruned = storage_deletion_prune_completed(STORAGE_DELETION_PRUNE_DEFAULT_DAYS,
                                                        STORAGE_DELETION_PRUNE_DEFAULT_ROWS);
    if (ledger_pruned > 0) {
        log_info("Deep maintenance: pruned %d completed deletion ledger entries", ledger_pruned);
    } else if (ledger_pruned < 0) {
        log_warn("Deep maintenance: deletion ledger prune error");
    }

    // 3. Run a standard cleanup as part of deep maintenance
    run_cleanup_cycle(false);

    // 4. Look again at interrupted recordings that could not be resolved so far.
    //    Until then they are neither listed nor subject to retention.
    if (storage_manager.startup_recording_boundary_valid) {
        (void)storage_recover_startup_recordings(storage_manager.startup_recording_id, false);
    }

    // 5. Update deep maintenance timestamp
    pthread_mutex_lock(&unified_ctrl.mutex);
    unified_ctrl.health.last_deep_time = time(NULL);
    pthread_mutex_unlock(&unified_ctrl.mutex);

    log_info("Deep maintenance cycle complete");
}

// ---- Unified Storage Controller Thread ----

/**
 * Main thread function implementing tiered wake cycle
 *
 * Uses pthread_cond_timedwait for responsive sleep with the shortest
 * interval (heartbeat = 60s). Each wake checks which cycles are due
 * and executes them in order: heartbeat -> standard -> deep.
 */
static void* unified_storage_controller_func(void *arg) {
    (void)arg;
    log_set_thread_context("StorageManager", NULL);
    log_info("Unified storage controller started");
    log_info("  Heartbeat interval: %d seconds", HEARTBEAT_INTERVAL_SEC);
    log_info("  Standard cleanup interval: %d seconds", STANDARD_INTERVAL_SEC);
    log_info("  Deep maintenance interval: %d seconds", DEEP_INTERVAL_SEC);

    time_t now = time(NULL);
    unified_ctrl.last_heartbeat = now;
    unified_ctrl.last_standard = now;
    unified_ctrl.last_deep = now;

    // Initial cache refresh
    if (force_refresh_cache() == 0) {
        log_info("Initial cache refresh successful");
    } else {
        log_warn("Initial cache refresh failed");
    }

    // Recover cache left by interrupted/native HLS sessions before probing
    // capacity. Recording retention cannot reclaim files outside its DB rows.
    cleanup_stale_hls_segments();
    // Initial heartbeat to establish baseline pressure
    heartbeat_check_disk_pressure();
    if (storage_target_refresh_health_and_publish() < 0) {
        log_warn("Initial storage target health refresh failed");
    }
    cleanup_pressured_targets();

    // Reconcile recordings interrupted by an unclean shutdown (finalize survivors,
    // prune phantom rows). Done once on startup, off the main init path.
    if (storage_manager.startup_recording_boundary_valid) {
        (void)storage_recover_startup_recordings(storage_manager.startup_recording_id, true);
    }

    if (unified_ctrl.running) run_cleanup_cycle(false);

    while (unified_ctrl.running) {
        // Sleep until next heartbeat or signal
        pthread_mutex_lock(&unified_ctrl.mutex);

        if (!unified_ctrl.force_cleanup) {
            struct timespec ts;
            clock_gettime(CLOCK_REALTIME, &ts);
            ts.tv_sec += HEARTBEAT_INTERVAL_SEC;
            pthread_cond_timedwait(&unified_ctrl.cond, &unified_ctrl.mutex, &ts);
        }

        bool do_force = unified_ctrl.force_cleanup;
        bool do_aggressive = unified_ctrl.force_aggressive;
        unified_ctrl.force_cleanup = false;
        unified_ctrl.force_aggressive = false;
        pthread_mutex_unlock(&unified_ctrl.mutex);

        if (!unified_ctrl.running) break;

        now = time(NULL);

        // Keep HLS cache bounded even with go2rtc playback or no viewers.
        cleanup_stale_hls_segments();
        // Always run heartbeat (disk pressure detection)
        heartbeat_check_disk_pressure();
        if (storage_target_refresh_health_and_publish() < 0) {
            log_warn("Storage target health refresh failed");
        }
        cleanup_pressured_targets();
        // INT_01 evidence age/byte budgets and history prune. Bounded and
        // rate-limited internally; a no-op until startup reconciliation ran.
        // Touches only <storage>/observations, never recordings.
        observation_retention_maintenance_tick();
        unified_ctrl.last_heartbeat = now;

        // Check if forced cleanup was requested
        if (do_force) {
            log_info("Forced cleanup requested (aggressive=%s)", do_aggressive ? "true" : "false");
            run_cleanup_cycle(do_aggressive);
            continue;  // Skip normal cycle checks after forced cleanup
        }

        // Check for emergency pressure (trigger immediate action)
        pthread_mutex_lock(&unified_ctrl.mutex);
        disk_pressure_level_t pressure = unified_ctrl.health.pressure_level;
        pthread_mutex_unlock(&unified_ctrl.mutex);

        if (pressure >= DISK_PRESSURE_EMERGENCY) {
            log_warn("Emergency pressure detected in heartbeat, triggering emergency cleanup");
            run_cleanup_cycle(true);
        } else if (pressure >= DISK_PRESSURE_CRITICAL) {
            // At critical pressure, run standard cleanup more frequently
            if (now - unified_ctrl.last_standard >= (STANDARD_INTERVAL_SEC / 3)) {
                run_cleanup_cycle(false);
                unified_ctrl.last_standard = now;
            }
        }

        // Check if standard cleanup is due
        if (now - unified_ctrl.last_standard >= STANDARD_INTERVAL_SEC) {
            run_cleanup_cycle(false);
            unified_ctrl.last_standard = now;
        }

        // Check if deep maintenance is due
        if (now - unified_ctrl.last_deep >= DEEP_INTERVAL_SEC) {
            deep_maintenance_cycle();
            unified_ctrl.last_deep = now;
        }
    }

    log_info("Unified storage controller exiting");
    unified_ctrl.exited = true;
    return NULL;
}

// ---- Public API: Start/Stop/Query ----

// Check disk space and ensure minimum free space is available
bool ensure_disk_space(uint64_t min_free_bytes) {
    struct statvfs fs;
    if (statvfs(recording_root(), &fs) != 0) {
        log_error("ensure_disk_space: statvfs failed: %s", strerror(errno));
        return false;
    }
    uint64_t avail = (uint64_t)fs.f_bavail * fs.f_frsize;
    return avail >= min_free_bytes;
}

// Start the unified storage controller thread
int start_storage_manager_thread(int interval_seconds) {
    (void)interval_seconds;  // Intervals are now fixed by tiered architecture

    pthread_mutex_lock(&unified_ctrl.mutex);

    if (unified_ctrl.running) {
        log_warn("Storage controller thread is already running");
        pthread_mutex_unlock(&unified_ctrl.mutex);
        return 0;
    }

    unified_ctrl.running = true;
    unified_ctrl.exited = false;

    if (pthread_create(&unified_ctrl.thread, NULL, unified_storage_controller_func, NULL) != 0) {
        log_error("Failed to create storage controller thread: %s", strerror(errno));
        unified_ctrl.running = false;
        pthread_mutex_unlock(&unified_ctrl.mutex);
        return -1;
    }

    pthread_mutex_unlock(&unified_ctrl.mutex);
    log_info("Unified storage controller thread started (heartbeat=%ds, standard=%ds, deep=%ds)",
             HEARTBEAT_INTERVAL_SEC, STANDARD_INTERVAL_SEC, DEEP_INTERVAL_SEC);
    return 0;
}

// Stop the unified storage controller thread
// Uses portable polling approach for musl/glibc compatibility
int stop_storage_manager_thread(void) {
    pthread_mutex_lock(&unified_ctrl.mutex);

    if (!unified_ctrl.running && unified_ctrl.exited) {
        log_info("Storage controller thread is not running");
        pthread_mutex_unlock(&unified_ctrl.mutex);
        return 0;
    }

    unified_ctrl.running = false;
    pthread_cond_broadcast(&unified_ctrl.cond);  // Wake thread immediately
    pthread_mutex_unlock(&unified_ctrl.mutex);

    log_info("Waiting for storage controller thread to exit...");

    // Poll for thread exit with 5-second timeout
    int timeout_ms = 5000;
    int elapsed_ms = 0;
    const int poll_interval_ms = 100;

    while (elapsed_ms < timeout_ms) {
        if (unified_ctrl.exited) {
            pthread_join(unified_ctrl.thread, NULL);
            log_info("Storage controller thread stopped successfully");
            return 0;
        }
        usleep(poll_interval_ms * 1000);
        elapsed_ms += poll_interval_ms;
    }

    log_warn("Storage controller thread did not exit in time (%d ms), detaching", timeout_ms);
    pthread_detach(unified_ctrl.thread);
    return 0;
}

// Get current storage health (thread-safe snapshot)
int get_storage_health(storage_health_t *health) {
    if (!health) return -1;

    pthread_mutex_lock(&unified_ctrl.mutex);
    *health = unified_ctrl.health;
    pthread_mutex_unlock(&unified_ctrl.mutex);
    return 0;
}

// Get current disk pressure level (thread-safe)
disk_pressure_level_t get_disk_pressure_level(void) {
    pthread_mutex_lock(&unified_ctrl.mutex);
    disk_pressure_level_t level = unified_ctrl.health.pressure_level;
    pthread_mutex_unlock(&unified_ctrl.mutex);
    return level;
}

// Trigger an immediate cleanup cycle (thread-safe)
void trigger_storage_cleanup(bool force_aggressive) {
    pthread_mutex_lock(&unified_ctrl.mutex);
    unified_ctrl.force_cleanup = true;
    unified_ctrl.force_aggressive = force_aggressive;
    pthread_cond_broadcast(&unified_ctrl.cond);
    pthread_mutex_unlock(&unified_ctrl.mutex);
    log_info("Triggered immediate storage cleanup (aggressive=%s)",
             force_aggressive ? "true" : "false");
}

// Whether recorders should pause new writes due to disk pressure.
bool storage_should_pause_recording(void) {
    return get_disk_pressure_level() >= DISK_PRESSURE_EMERGENCY;
}

// Emergency startup reclaim — safe to call before the DB/storage manager exist.
uint64_t storage_startup_reclaim_if_full(const char *recordings_root, const config_t *cfg) {
    if (!recordings_root || recordings_root[0] == '\0') {
        return 0;
    }
    // Point the reclaimer at the recordings root so its scan can find files.
    safe_strcpy(storage_manager.storage_path, recordings_root,
                sizeof(storage_manager.storage_path), 0);

    uint64_t free_bytes = 0, total_bytes = 0;
    double free_pct = current_free_pct(&free_bytes, &total_bytes);
    if (free_pct < 0.0 || total_bytes == 0) {
        return 0;  // Can't stat — nothing safe to do here.
    }

    double emerg = (cfg && cfg->storage_pressure_emergency_pct > 0.0)
                       ? cfg->storage_pressure_emergency_pct : 5.0;
    if (free_pct >= emerg) {
        return 0;  // Not critically low; leave recordings alone on normal boots.
    }

    int min_free = (cfg && cfg->storage_min_free_pct > 0) ? cfg->storage_min_free_pct : 10;
    double target_pct = (double)min_free;
    if (target_pct < emerg + 2.0) target_pct = emerg + 2.0;
    if (target_pct > 50.0) target_pct = 50.0;

    uint64_t target = (uint64_t)((double)total_bytes * target_pct / 100.0);
    log_warn("Startup: recordings volume only %.1f%% free (%llu MB) — reclaiming to %.0f%% "
             "before database init to avoid a full-disk crash loop",
             free_pct, (unsigned long long)(free_bytes / (1024ULL * 1024ULL)), target_pct);

    // Deleting media without a healthy catalog cannot honor protection or
    // archive intent. Reclaim only disposable cache and let capture pressure
    // handling pause writes if durable retention leaves no safe candidate.
    storage_migration_worker_wake();
    return storage_source_trim(target > free_bytes ? target - free_bytes : 0);
}

/* Check the same identity journaled deletion will use, even for empty files.
 * A stale compatibility path must never authorize deleting a different object,
 * or a file on the root disk beneath an unavailable mount. */
static bool stale_media_target_is_available(const recording_metadata_t *recording) {
    if (recording->storage_target_uuid[0] || recording->object_key[0]) {
        storage_target_t target;
        char resolved[MAX_PATH_LENGTH];
        if (!recording->storage_target_uuid[0] || !recording->object_key[0] ||
            db_storage_target_get(recording->storage_target_uuid, &target) != DB_STORAGE_TARGET_OK ||
            strcmp(target.target_type, "s3") == 0 ||
            !db_storage_target_mount_guard_active(&target) ||
            db_storage_target_resolve_path(recording->storage_target_uuid,
                                           recording->object_key, resolved) != 0 ||
            strcmp(resolved, recording->file_path) != 0) {
            return false;
        }
    }
    return true;
}

/*
 * A missing file only proves the media is gone when the volume it lives on is
 * present. Unmounting leaves the mount point behind, so require the file's own
 * directory rather than the storage root: dated recording directories live on
 * the volume. Anything uncertain keeps its row for the next startup.
 */
static bool stale_media_absence_is_authoritative(const recording_metadata_t *recording) {
    if (!recording->file_path[0]) return true;

    char directory[MAX_PATH_LENGTH];
    safe_strcpy(directory, recording->file_path, sizeof(directory), 0);
    char *slash = strrchr(directory, '/');
    if (!slash || slash == directory) return false;
    *slash = '\0';

    struct stat st;
    return stat(directory, &st) == 0 && S_ISDIR(st.st_mode);
}

// Reconcile recordings interrupted by an unclean shutdown (is_complete = 0).
// left counts rows that were kept for another look.
static int reconcile_incomplete_recordings(bool startup, uint64_t startup_maximum_id, int *left) {
    *left = 0;
    if (startup && startup_maximum_id > INT64_MAX) return -1;
    if (startup && startup_maximum_id == 0) return 0;
    // Only touch rows old enough to be certain they are not actively recording.
    const int STALE_WINDOW_SEC = 3600;         // 1 hour
    const int RECONCILE_BATCH   = 500;

    if (get_db_handle() == NULL) {
        return startup ? -1 : 0;
    }

    recording_metadata_t *batch = calloc(RECONCILE_BATCH, sizeof(recording_metadata_t));
    if (!batch) {
        log_error("Reconcile: failed to allocate batch buffer");
        return startup ? -1 : 0;
    }

    int reconciled = 0;
    int finalized = 0;
    int pruned = 0;
    int retained = 0;
    int unplayable = 0;
    int count;
    uint64_t after_id = 0;
    uint64_t maximum_id = startup_maximum_id;
    const time_t cutoff = time(NULL) - STALE_WINDOW_SEC;

    do {
        count = startup
            ? get_startup_incomplete_recordings_page(batch, RECONCILE_BATCH,
                                                     after_id, maximum_id)
            : get_stale_incomplete_recordings_page(batch, RECONCILE_BATCH, cutoff,
                                                   after_id, &maximum_id);
        if (count <= 0) break;

        for (int i = 0; i < count; i++) {
            // Advance first: a row that cannot be resolved must not be revisited.
            after_id = batch[i].id;

            // Age alone is no proof: the clock can jump and files can be long.
            if (recording_claim_exists(batch[i].file_path) ||
                !stale_media_target_is_available(&batch[i])) {
                retained++;
                continue;
            }

            struct stat st;
            int stat_result = batch[i].file_path[0]
                ? lstat(batch[i].file_path, &st) : -1;
            int stat_error = batch[i].file_path[0] ? errno : ENOENT;
            // I/O/permission errors and nonregular paths do not prove absence.
            // Do not hide these rows behind a durable deletion request.
            if ((stat_result != 0 && stat_error != ENOENT) ||
                (stat_result == 0 && !S_ISREG(st.st_mode))) {
                retained++;
                continue;
            }
            bool have_file = stat_result == 0;

            if (have_file && st.st_size > 0) {
                // A stopped writer and playable media are separate facts. Keep
                // all surviving files visible and governed by normal retention.
                // A fragmented file knows how much of it is whole.
                bool unsaved;
                int64_t recovered = fmp4_recover(batch[i].file_path, &unsaved);
                if (recovered >= 0 && lstat(batch[i].file_path, &st)) recovered = -EIO;
                if (fmp4_error_is_temporary(recovered)) {
                    // Finalizing now would record a wrong end or playback issue.
                    log_warn("Could not %s interrupted recording %llu: %s. It will be checked again",
                             unsaved ? "save" : "check", (unsigned long long)batch[i].id,
                             strerror((int)-recovered));
                    // Remember it across restarts: the next sync may succeed
                    // without the data the disk lost in this one.
                    if (unsaved && !recording_playback_unavailable(&batch[i]))
                        (void)set_recording_playback_issue(batch[i].id, RECORDING_ISSUE_SYNC_FAILED);
                    retained++;
                    continue;
                }
                if (recovered == -EBADMSG) {
                    log_warn("Interrupted recording %llu ends in unrecognised data; kept as it is",
                             (unsigned long long)batch[i].id);
                }
                bool lost_sync = strcmp(batch[i].playback_issue, RECORDING_ISSUE_SYNC_FAILED) == 0;
                const char *issue = recording_media_probe_issue(batch[i].file_path);
                safe_strcpy(batch[i].playback_issue, issue, sizeof(batch[i].playback_issue), 0);
                if (lost_sync && !recording_playback_unavailable(&batch[i])) issue = RECORDING_ISSUE_SYNC_FAILED;
                // Keep an estimate for playback only. The catalog flags it as ineligible.
                time_t end_time = batch[i].end_time > 0 ? batch[i].end_time :
                    recovered > 0 ? batch[i].start_time + (time_t)((recovered + 500000) / 1000000) :
                    st.st_mtime;
                if (end_time < batch[i].start_time) end_time = batch[i].start_time;
                if (finalize_recording_reconciliation(batch[i].id, end_time,
                                                      (uint64_t)st.st_size, issue) == 0) {
                    if (issue[0]) unplayable++;
                    finalized++;
                    reconciled++;
                } else {
                    retained++;
                }
            } else if (have_file || stale_media_absence_is_authoritative(&batch[i])) {
                // No usable media: drop the phantom row. The journaled deletion
                // also removes any zero-byte leftover so it stops wasting an inode.
                int deleted = batch[i].is_complete ? delete_recording_metadata(batch[i].id)
                    : delete_stale_incomplete_recording_metadata(batch[i].id);
                if (deleted == 0) {
                    delete_recording_thumbnails(batch[i].id);
                    pruned++;
                    reconciled++;
                } else {
                    retained++;
                }
            } else {
                retained++;
            }
        }
    } while (count == RECONCILE_BATCH);

    free(batch);

    if (reconciled > 0 || retained > 0 || unplayable > 0) {
        log_info("Reconciled %d incomplete recordings on startup (%d finalized, %d pruned, %d retained)",
                 reconciled, finalized, pruned, retained);
    }
    if (unplayable > 0) {
        log_warn("Listed %d interrupted recordings with playback-check warnings; "
                 "normal retention and protection rules still apply", unplayable);
    }
    *left = retained;
    return startup && count < 0 ? -1 : reconciled;
}

int storage_reconcile_incomplete_recordings(void) {
    int left;
    return reconcile_incomplete_recordings(false, 0, &left);
}

int storage_reconcile_startup_recordings(uint64_t maximum_id) {
    int left;
    return reconcile_incomplete_recordings(true, maximum_id, &left);
}

bool storage_recover_startup_recordings(uint64_t maximum_id, bool first) {
    if (!first && !recovery_pending) return false;
    int left;
    int result = reconcile_incomplete_recordings(true, maximum_id, &left);
    if (result < 0) log_error("Reconciliation of interrupted recordings failed and will be repeated");
    // Any row left behind is hidden from listings and retention until resolved.
    recovery_pending = result < 0 || left > 0;
    return recovery_pending;
}
