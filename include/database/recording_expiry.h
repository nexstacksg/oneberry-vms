// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once

#include <sqlite3.h>
#include "core/config.h"
#include "storage/nas_storage.h"

// Shared by candidate selection and policy previews. The caller supplies
// effective camera days and the applicable version of the storage policy.
#define LOCAL_CLIP_EXPIRED(days) \
    "r.is_complete=1 AND r.estimated_end=0 AND r.playback_issue='' AND r.protected=0 AND r.deletion_pending=0 " \
    "AND r.file_path LIKE '/%' AND r.file_path NOT GLOB '" NAS_BACKUP_DIR "/*' " \
    "AND typeof(r.start_time)='integer' AND typeof(r.end_time)='integer' " \
    "AND r.start_time>0 AND r.end_time>r.start_time " \
    "AND COALESCE(r.removed_camera_days," days ") BETWEEN 1 AND 365 " \
    "AND r.end_time<=unixepoch()-86400*COALESCE(r.removed_camera_days," days ") " \
    "AND (r.retention_override_days IS NULL OR r.retention_override_days=-1 OR " \
    "(typeof(r.retention_override_days)='integer' AND r.retention_override_days>0 " \
    "AND r.end_time<=unixepoch()-86400*r.retention_override_days)) " \
    "AND NOT EXISTS(SELECT 1 FROM storage_migration_jobs j WHERE j.recording_id=r.id " \
    "AND j.state NOT IN ('completed','failed','cancelled')) "

#define LOCAL_POLICY_HOLD \
    "(r.end_time>unixepoch()-86400*p.minimum_retention_days OR p.required_copy_count>1 " \
    "OR (p.migration_target_uuid IS NOT NULL AND (p.archive_after_seconds>=0 OR " \
    "p.archive_protected=1 OR p.archive_on_pressure=1 OR p.migration_after_days>0))) "

// Call with the catalog lock held, immediately before authorizing deletion.
static inline bool recording_expiry_allowed(sqlite3 *db, uint64_t id, bool allow_remote) {
    sqlite3_stmt *stmt = NULL;
    const char *sql =
        "SELECT 1 FROM recordings r LEFT JOIN streams s ON s.name=r.stream_name "
        "LEFT JOIN storage_targets t ON t.uuid=r.storage_target_uuid "
        "WHERE r.id=?1 AND ((?2 AND (t.target_type='s3' OR r.file_path GLOB '" NAS_BACKUP_DIR "/*')) OR ("
        LOCAL_CLIP_EXPIRED("camera_retention_days(s.retention_days)")
        "AND NOT EXISTS(SELECT 1 FROM storage_recording_policies p WHERE p.recording_id=r.id AND "
        LOCAL_POLICY_HOLD ")))";
    if (sqlite3_prepare_v2(db, sql, -1, &stmt, NULL) != SQLITE_OK) return false;
    sqlite3_bind_int64(stmt, 1, (sqlite3_int64)id);
    sqlite3_bind_int(stmt, 2, allow_remote);
    bool allowed = sqlite3_step(stmt) == SQLITE_ROW;
    sqlite3_finalize(stmt);
    return allowed;
}
