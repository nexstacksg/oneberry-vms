# Section 0 evidence · 18 December 2026

[Decisions](README.md) · [Checklist](TASKS.md)

Baseline `1d95438a`. A01 uses the owner's fresh-install scope. A02 and A03 measured current defects. A04 and A05 are source traces. No real media or live archive was used.

## Environment

Compose project `ob-section0-1d95438a`, cached dev image, one-off dev container without published ports. Used the directory and INI seeding portion of the [setup](../../.devcontainer/setup.sh) with fresh volumes. Authentication disabled inside the isolated recorder only. No cameras. Global retention 1 day, quota 0, MP4 duration 60 seconds. Debug build succeeded.

```sh
cmake -S . -B build/Debug -DCMAKE_BUILD_TYPE=Debug -DBUILD_TESTS=ON -DENABLE_LITERT=OFF
cmake --build build/Debug --parallel 6 --target lightnvr
build/Debug/bin/lightnvr -c /etc/lightnvr/lightnvr.ini
```

## A02 · Settings round trip

Ran the quota expressions from `web/js/components/preact/{SetupWizard,SettingsView}.jsx` in Node. Both label the input GB and use base-10 parseInt without scaling. Posted only the resulting field to the recorder. Each POST to `/api/settings` returned HTTP 200. GET and saved INI agreed.

| Input | JSON max_storage_size | GET and INI max_size in bytes |
| --- | ---: | ---: |
| Setup 100 GB | 100 | 100 |
| Settings 500 GB | 500 | 500 |
| Direct 2 GiB | 2147483648 | 2147483647 |
| Direct 5 GiB | 5368709120 | 2147483647 |

Stopped with SIGTERM and restarted with the same INI after 5 GiB. GET returned 2147483647. Repeated the form sequence and restarted after 500 GB. GET returned 500. This covered payload generation and persistence without browser interaction.

`src/web/api_handlers_settings.c` reads cJSON valueint into a uint64_t and updates the live manager. `src/core/config.c` saves bytes. `apply_retention_policy` compares total bytes directly and can evict footage. Camera max_storage_mb instead multiplies by 1024².

## A03 · Expiry fixtures

Linked a temporary C probe against Debug lightnvr_lib with the recorder's link dependencies. Called init_database on a separate empty SQLite file. Inserted one camera with both retention fields 0 and the following rows. Set start to now minus the listed days and end to start plus 60 seconds. Defaults were complete, continuous, standard tier, unprotected, override −1. No files were created.

| IDs | Age in days | Variation |
| --- | --- | --- |
| 1, 2, 3 | 31, 31, 91 | continuous, detection, detection |
| 4, 5 | 100, 3 | protected ephemeral, ephemeral |
| 6, 7, 8 | 11 each | critical, important, standard |
| 9 | 100 | override 0 |
| 10, 11, 12 | 11, 31, 2 | detection, incomplete continuous, detection |

Passed get_stream_retention_config results to get_recordings_for_retention. Independently queried get_recordings_for_tiered_retention with the controller's positive base and default multipliers. These are candidate IDs before deletion, sorted for comparison. Confirmed the zero-base skip in controller source.

| Global days | Camera detection days | Resolved regular / detection | Regular IDs | Tier IDs |
| ---: | ---: | --- | --- | --- |
| 0 | 0 | 30 / 90 | 1, 3, 11 | skipped |
| 10 | 0 | 10 / 30 | 1, 2, 3, 6, 7, 8, 11 | 1, 2, 3, 5, 8, 10 |
| 0 | 1 | 30 / 1 | 1, 2, 3, 10, 11, 12 | skipped |

`src/database/db_streams.c` substitutes 30 for global zero and triples regular days for detection zero. Both the new camera form and create handler set both fields to 1. Migration 0013 gives detection 90. The tier controller uses raw camera days and skips a nonpositive inherited base. Deleted cameras currently follow the live global setting.

Both SQL selectors in `src/database/db_recordings.c` use start time and excluded IDs 4 and 9. Regular selection includes incomplete ID 11 and ignores tier extensions. Tier factors 3, 2, 1 and 0.25 yield 30, 20, 10 and 2.5 days. Tier selection admits ID 5 early and ignores detection's longer deadline for ID 10. Its policy maximum can also bypass the tier age test.

## A04 · Local deletion inventory

Names below refer to [storage_manager.c](../../src/storage/storage_manager.c) unless otherwise indicated.

| Entry | Current effect and boundary for B04–B05 |
| --- | --- |
| Pre-database startup | main calls storage_startup_reclaim_if_full. Like emergency_filesystem_fallback, it wakes migration and trims cache only. Keep cache disposal separate. |
| Controller startup and heartbeat | unified_storage_controller_func cleans stale HLS, probes targets and runs cleanup_pressured_targets. Each enabled target can use storage_cleanup_target_pressure and watermarks to evict. Startup also reconciles interrupted rows and immediately runs capacity_enforce_cycle. |
| Standard and deep maintenance | standard_cleanup_cycle runs apply_retention_policy and tier expiry. Deep maintenance also runs standard cleanup. Apply Q2 to both selectors. |
| Camera and global quotas | apply_retention_policy calls get_recordings_for_quota_enforcement and get_recordings_for_global_quota. Both can remove media by usage. Replace with write admission. |
| Default free-space target and emergency | capacity_enforce_cycle seeks storage_min_free_pct. Critical and emergency pressure can escalate to emergency_cleanup. Pressure candidates include unattributed same-filesystem files. Target identity checks alone cannot establish expiry. |
| Forced cleanup | trigger_storage_cleanup is called by storage API, settings changes, stream changes and MP4 writer. Normal requests run standard cleanup and aggressive ones run emergency cleanup. Neither is consent to delete a specific clip. |
| Orphans and loose files | collect_retention_stream_names includes removed cameras. Orphan scanning can transfer to NAS or prune metadata. apply_legacy_retention_policy uses mtime and unlinkat on failed path lookup. Hold uncertain files, especially on database errors. |
| Interrupted writes | reconcile_incomplete_recordings finalises survivors or prunes missing and empty entries. mp4_writer_thread.c also unlinks failed outputs. Preserve recoverable partial footage and verify absence against the expected mount. |
| Explicit operator deletion | api_handlers_recordings_backend_agnostic.c and api_handlers_recordings_files_backend_agnostic.c call storage_recording_delete for single, batch and legacy file requests. Preserve authorised deletion separately. |

Pressure deletion funnels through delete_pressure_recording_file_and_metadata. Normal removal uses delete_recording_file_and_metadata_now and the shared journal in `src/storage/storage_deletion.c`. Check local automatic eligibility before NAS takeover or journal dispatch. NAS takeover can currently credit bytes even if local unlink fails. Verify actual recovery before resuming. Leave NAS backup expiry and copy handling in nas_backup.c, S3 deletion in storage_s3.c, remote migration and shared journal replay semantics unchanged. Keep observation, thumbnail, transcode and HLS cache maintenance distinct from footage.

## A05 · Duration trace

1. `src/core/config.c` reads and saves mp4_segment_duration. Compiled and shipped values are 900 seconds. Test INI uses 60.
2. Migration 0001 defaults streams.segment_duration to 900. `db_streams.c` explicitly binds and reads it. `api_handlers_streams_modify.c` creates at 30 when omitted, accepts numeric overrides and updates supplied values. `api_handlers_streams_get.c` exposes the camera value. ONVIF creation also uses 30.
3. In `web/js/components/preact/streams/config/`, useStreamForm.js starts at 60, falls back to 60 on edit and sends segment_duration. AdvancedSettings.jsx sets 60–3,600. Camera cards and table display the field.
4. `src/video/mp4_recording_core.c` starts from camera duration or 60. mp4_writer_thread.c reloads positive database values over writer state, falls back to 60 and aligns rotation to wall-clock slots. Changing global config alone cannot govern existing cameras.
5. unified_detection_thread.c uses global MP4 duration or 30. hls/hls_unified_thread.c accepts camera values up to 10 seconds and otherwise defaults to 2. Isolate both consumers when removing the camera field. Actual output timing remains an E03 test.

