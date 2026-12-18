# Phase 1 evidence · 18 December 2026

[Decisions](README.md) · [Checklist](TASKS.md) · [Baseline](SECTION-0.md)

Use a fresh database, matching client and server, and matching INI. The initial schema and embedded SQL changed together. No upgrade or reset runs on operator data. The development test INI retains its explicit one-day policy.

## Checks

Built Debug with tests in a separate temporary build directory in the dev container. Used disposable SQLite databases and files. Ran the HTTP checks in a separate container with networking disabled, no host ports, a private test INI, authentication and go2rtc disabled, and no external camera connections.

- **B01** · The SQLite and storage suites verify expiry at the verified end plus whole days, equal treatment of detection and scheduled clips, protection, indefinite holds, longer overrides, policy minimums and disabled cameras. Permanent removal freezes the effective days on historical rows. Estimated end times remain available for playback but cannot authorize expiry. Storage policy application previews report conflicts with maximums.
- **B02** · The fresh schema test inserted a camera without recording fields. It inherited retention, had unlimited quota and both recording flags off. A database reopen preserved opt-in, partial schedule, explicit zero days and the maximum unsigned quota. A separate process restart retained a synthetic protected clip, its timestamps, 45-day override and file contents.
- **B03** · The server round-tripped `"18446744073709551615"` and a camera independently round-tripped `"9007199254740993"` in `max_storage_bytes`. SQLite stores camera quotas as decimal text. Both APIs rejected malformed input. The server returned 400 for negative, numeric, fractional, exponential, overflowing and legacy quota inputs. GiB form tests covered one byte, 2.5 GiB, fractional bytes and overflow.
- **B04–B05** · A wrapped statvfs reported 1% free at startup and forced cleanup. A 20-day clip with 30-day retention survived. Shortening the test policy to 14 days allowed expiry while paused. The pause remained until the simulated free-space measurement rose to 20%. Tests also preserved footage over camera and server quota, under target reserve pressure, with uncertain identity, and on a failed removal. Manual deletion, journal, migration and S3 regression targets passed.
- **B06** · Fresh settings returned 60 seconds. POST rejected 59, 3601, fractional and string durations. Changing to 127 survived restart. Camera POST and PUT rejected duration writes. The database and visibility tests changed the system duration for existing cameras with stale stored values. Detection uses its independent MP4 setting, 900 seconds by default and 60 in the test INI.
- **B07** · HTTP creation with omitted, false and true recording flags returned off, off and on across restart. A priority-only edit preserved opt-in. These test cameras were disabled to avoid network traffic. Discovery and bulk payload tests passed. Reviewed ONVIF, rebuild, clone and independent detection defaults.

## Verification commands

With `BUILD` pointing to a disposable directory, build the recorder and the named test targets before running CTest. The S3 fixture uses the `test_storage_archive` executable.

```sh
cmake -S . -B "$BUILD" -DCMAKE_BUILD_TYPE=Debug -DBUILD_TESTS=ON -DENABLE_LITERT=OFF -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
cmake --build "$BUILD" --parallel 6 --target lightnvr
ctest --test-dir "$BUILD" --output-on-failure -R '^(test_db_streams|test_storage_manager_retention|test_storage_retention_sqlite|test_storage_target_pressure_cleanup|test_storage_reconcile_incomplete|test_config|test_db_storage_policies|test_api_handlers_storage_policies|test_storage_archive_s3|test_storage_deletion_ledger|test_db_recordings_extended|test_recording_camera_scope|test_api_handlers_recordings_list|test_recording_transitions|test_storage_migration|test_storage_migration_publication|test_api_handlers_recordings_playback|test_put_stream_launch_failure|test_delete_stream_launch_failure)$'
python3 scripts/generate_embedded_migrations.py --check db/migrations include/database/db_embedded_migrations.h
git diff --check
cd web
npm test -- --runInBand subnet-scan-utils recording-quota
./node_modules/.bin/vite build --outDir "$BUILD/web"
```

19 of 19 CTest targets and 34 of 34 Jest cases passed. Vite and migration verification passed. Clang-tidy ran against the Debug compilation database for changed backend sources. It exited successfully with warnings including existing analyzer findings about possible null dereferences. No warning cleanup was attempted outside the policy changes.

## Remaining work

Phase 2 implements write admission, quota and reserve enforcement on writers, scoped recovery, segment transitions and volume validation. Phase 3 still needs the retention reduction preview and confirmation workflow, named retention choices, schedule editor, localization and API documentation. Phase 4 covers live capture, actual media timing, full browser workflows and failure rehearsals. This verification did not fill a real disk or exercise a live NAS.
