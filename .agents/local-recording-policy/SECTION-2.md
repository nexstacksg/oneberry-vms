# Phase 2 evidence · 18 December 2026

[Decisions](README.md) · [Checklist](TASKS.md) · [Baseline](SECTION-0.md) · [Phase 1](SECTION-1.md)

Use a fresh database, matching client and server, and matching INI. Migration `9009_recording_lifecycle.sql` adds `recording_volumes` (expected device and inode per recording root) and `recording_events` (pause, idle, recovery and space events with gap timestamps). The SQL file and the embedded header changed together. No upgrade or reset runs on operator data.

## Design summary

`src/storage/recording_capacity.c` owns write admission. Every continuous, scheduled and detection segment opens through `recording_file_open_stream()`, which takes a claim before creating the file. The claim reserves the expected segment bytes plus a trailer allowance and is charged against the camera quota, the server quota and physical free space, including the reservations of other open writers. Writes, rotation checks and finalisation recheck the claim. Failure pauses only the affected camera with a named reason. A paused camera resumes automatically on the next admitted open, and recovery is recorded only after a video packet is actually written.

## Checks

Built Debug with tests in a disposable build directory in the dev container. Used disposable SQLite databases and temporary recording roots. Wrapped `statvfs`, `write` and `time` to simulate free space, I/O errors and the clock. No real disk was filled and no live archive was touched.

- **C01** · Opens are refused before file creation at the camera limit, the server limit and the physical reserve. A second camera was refused while the first held its in-flight reservation, then admitted after the first closed. Two threads racing for a server quota with room for one segment admitted exactly one. Protected historical rows sharing a file path are counted once. During a segment, a drop to 6% free stopped the writer with `disk_full` while still allowing the trailer to finish. Lowering the camera quota mid-segment stopped it with `camera_limit`. An injected `EIO` returned the error from close, kept the output incomplete for reconciliation and paused with `write_failed`. Writes to read-only storage stop the segment. Volume identity is pinned per root: a renamed or replaced directory, or a mode without write permission, fails validation. Files are created by descriptor walk from the verified root, so a concurrent unmount or symlink swap cannot redirect the write.
- **C02** · Segment ends are aligned to the duration grid. A live change from 60 to 90 seconds took effect at the next keyframe boundary with no dropped or duplicated keyframe. Non-keyframe arrival at the deadline waits for the next keyframe. Finalisation records the post-trailer size, and a failed close leaves the row incomplete instead of claiming a complete clip. An interrupted segment now keeps its file and incomplete row for reconciliation, and the retry gets its own row.
- **C03** · Pause is scoped per camera. Disk-full and server-limit waits take a ticket, so the longest-waiting camera on a constrained volume gets first refusal for one retry interval. Retries back off 5 seconds, and repeated refusals for the same reason emit no further pause events. Resuming from `disk_full` requires the reserve plus 1% (7% with the shipped 6% reserve). At 7% free the camera stayed paused, and at 10% it resumed. The 8% warning clears at 9%. Usage is remeasured from SQLite at most every 5 seconds while paused, and the stream manager's 60-second scheduler pass rechecks every recording camera, so expiry, manual deletion and quota changes are picked up without a restart. A camera paused outside its schedule clears to idle and records the gap end.
- **C04** · `/api/streams`, the recording status endpoint and system health report `recording_state` (`recording`, `paused`, `waiting`, `outside_schedule`, `disabled`) separately from connectivity, with `recording_pause_reason`, `last_write_at`, `gap_started_at` and `gap_ended_at`. The last event and gap are reloaded from `recording_events` after restart. Recovery after an injected write failure did not count when the next file opened. It counted once, after a video write succeeded. The injected failure produced exactly one pause event.
- **C05** · `POST /api/settings` with a new `storage_path` requires an existing canonical absolute path, writable, with headroom for the reserve and the next segment, and passes a test write and `fsync`. The change is serialised with other settings writes. The previous path and default target are restored if probing, target bootstrap or saving fails. Old locations stay indexed for playback, accounting and expiry, and files are not moved. A recorder restart after the revised path handling passed in the previous session. It was not repeated for this record.

## Verification commands

With `BUILD` pointing to a disposable directory, reconfigure so the new `test_recording_capacity` target exists, then build the recorder and the named targets before running CTest.

```sh
cmake -S . -B "$BUILD" -DCMAKE_BUILD_TYPE=Debug -DBUILD_TESTS=ON -DENABLE_LITERT=OFF -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
T="test_recording_capacity test_recording_file test_mp4_segment_boundaries test_mp4_segment_retry_pairing test_udt_recording test_mp4_forced_reconnect test_mp4_recovery_watchdog test_mp4_writer_watchdog test_mp4_audio_recovery test_recording_transitions test_recording_video_params test_api_handlers_system_health test_health_thread_lifecycle test_db_storage_targets test_storage_manager_retention test_storage_retention_sqlite test_storage_target_pressure_cleanup test_storage_reconcile_incomplete test_db_recordings_sync test_db_streams test_config"
cmake --build "$BUILD" --parallel 6 --target lightnvr $T
ctest --test-dir "$BUILD" --output-on-failure -R "^($(echo $T | tr ' ' '|'))\$"
python3 scripts/generate_embedded_migrations.py --check db/migrations include/database/db_embedded_migrations.h
git diff --check
```

21 of 21 CTest targets passed on rerun against the uncommitted Phase 2 tree. Migration verification and the whitespace check passed. Clang-tidy and the web build were not rerun for this phase because no client code changed. Both are covered again by E05.

## Remaining work

These checks are unit-level with simulated capacity. The following move to the release gates and must pass before Phase 2 behaviour is relied on in the field.

- **Load (E02)** · Many concurrent cameras writing at real bitrates against camera, server and physical limits. Confirm the 5-second retry and rotating admission avoid starvation and retry storms, that the 1% resume margin and trailer allowance hold under real finalisation sizes, and that unaffected cameras keep recording.
- **Mount (E02)** · Real unmount, remount and replacement of the expected volume while writers are open, including a read-only remount and a full device. Confirm pause with `storage_unavailable`, no fallback writes to the OS drive and automatic recovery once the original volume returns.
- **Path switch (E06)** · End-to-end path change through the HTTP API and UI, followed by a restart, with playback and expiry of recordings left in the old location.
- **Live timing (E03)** · Changing the system duration while multiple real cameras record and inspecting actual output files.

Phase 3 adds the System Settings and camera UI for these states.
