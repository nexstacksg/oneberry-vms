# Local recording implementation checklist

[Executive decisions, scope and defaults](README.md) · 17 December 2026 · [Development and testing](TESTING.md)

See [section 0 findings](SECTION-0.md), [phase 1](SECTION-1.md), [phase 2](SECTION-2.md) and [phase 3 verification](SECTION-3.md). Phase 4 is next. Complete phases in order. Each item has a stable ID for issue tracking. Record test evidence before checking an item. Use isolated databases, disposable recordings and simulated disk conditions. Never exercise cleanup against a live archive.

## 0 · Verify risks and settle fresh-install rules

- [x] A01 — Resolve Q1–Q6 and record deployment scope, defaults, rollback and client compatibility.
- [x] A02 — Reproduce the global quota unit mismatch in an isolated settings round trip. Settings labels GB, the client sends a raw integer, the API reads a 32-bit integer and storage compares bytes. Cover setup wizard, settings edits, restart and limits above 2 GiB.
- [x] A03 — Characterise regular and tiered expiry for inherited zero with global zero and positive days. Verify the 30-day fallback, hidden detection defaults, tier multipliers and protected clips against test fixtures.
- [x] A04 — Inventory local deletion entry points including quotas, free-space target, per-target watermarks, startup, emergency, manual cleanup requests, legacy file scans and orphan handling. Identify shared NAS/cloud paths to leave unchanged.
- [x] A05 — Trace segment duration across config, database, API, UI and writer. Current defaults include 60 seconds in the form, 30 on API creation and 900 in global config. Detection reads the global setting. Confirm current behaviour and document the fresh-install choice.

## 1 · Backend policy and fresh-install defaults

- [x] B01 — Implement one effective retention resolver for D1. Make reads, expiry queries, storage summaries and previews agree. Use an explicit no-expiry state. Handle invalid values and missing timestamps conservatively.
- [x] B02 — Test fresh schema creation, config and API defaults for Q1, Q4 and Q6. Verify restarts and unrelated edits preserve overrides, schedules, protected footage and historical metadata.
- [x] B03 — Implement checked 64-bit quota handling and explicit API units. Reject negative, fractional-byte, invalid and overflowing values. Verify camera and system quotas independently.
- [x] B04 — Enforce D1 on every local automatic deletion path from A04. Separate disposable cache cleanup from footage deletion. Preserve authorised manual deletion. Simulate pressure at startup and runtime with only unexpired footage and verify zero recordings removed.
- [x] B05 — Run age expiry while cameras are paused. Confirm completed deletion and refresh measured usage before resuming. Failed deletion must preserve tracking and must not create fictitious free capacity.
- [x] B06 — Persist and expose the system segment duration with a shared 60-second default. Validate on the server. Update shipped config, examples and API defaults. Prevent stale per-camera writes from overriding it. Verify existing and newly added cameras after restart.
- [x] B07 — Implement D7 for camera creation. Default omitted recording flags to off in the create API and audit database defaults, discovery, bulk add and import. Honour explicit opt-in. Preserve existing camera settings on restart and updates that omit recording. Check independent automatic recording triggers.

## 2 · Recording lifecycle and local storage

- [x] C01 — Gate writes on verified volume identity, writability, physical reserve, global quota and camera quota. Include concurrent and in-flight writers. Recheck before segment creation and handle disk-full and I/O errors mid-segment.
- [x] C02 — Finalise active segments safely where possible. Apply changed duration at a safe boundary. Verify time alignment, playable files and no duplicate or missing coverage during a normal transition.
- [x] C03 — Implement scoped pause and automatic recovery for D2–D3. Recheck on expiry, manual deletion, settings changes, mount recovery, startup and periodic health checks. Avoid rapid cycling, unfair allocation and retry storms.
- [x] C04 — Keep desired recording state separate from actual activity. Expose pause reason, last successful write and gap timestamps. Emit persistent warning, pause and recovery events. Confirm recovery only after successful capture.
- [x] C05 — Validate and switch local recording paths per Q5. Test missing mounts, read-only paths, insufficient permissions and failed validation. Preserve previous configuration on failure and retain access to historical recordings.

## 3 · System Settings and camera workflow

- [x] UI01 — Add local path validation, usage breakdown, default retention, server quota, reserve, warnings and segment duration to System Settings. Restrict writes to authorised settings users. Align setup wizard, labels, units, localisation and API documentation.
- [x] UI02 — Preview affected cameras and eligible footage before reducing retention. Distinguish quota reductions from expiry changes. Warn when estimated capacity cannot sustain retention or indefinite retention may require manual intervention.
- [x] UI03 — Remove camera duration controls and payload defaults from add, edit and clone. Keep relevant Advanced video settings. Show effective retention, individual quota, recording source and audio on Recording.
- [x] UI04 — Replace nested recording switches with one enable switch and weekly editor. Default Add and Clone to recording off. Keep the schedule separate from the switch. Use the preset table in README.md. Preserve existing full-week, partial and disabled schedules when opening, saving and cloning. Keep Continuous and Scheduled list indicators accurate.
- [x] UI05 — Implement exact preset matching, Custom, Clear, accessible cell input, recorder timezone and weekly totals. Validate empty enabled schedules even when saving from another tab.
- [x] UI06 — Show recording state and actionable pause reasons on camera cards, tables and storage health. Show recording gaps and recovery separately from connectivity.

## 4 · Release gates

- [ ] E01 — Simulate 20 days of capacity and 30-day retention with a controlled clock. Verify no premature deletion, expiry during pause, actual space recovery, automatic restart and correct gaps. Repeat outside schedule, with protected clips and with no expiry.
- [ ] E02 — Exercise concurrent cameras at camera, server and physical limits. Verify unaffected writers, schedule changes during pause, insufficient recovery, restart while full and loss of the expected mount. Confirm no fallback writes to the OS drive. Carries the Phase 2 load and real-mount checks listed in [phase 2 verification](SECTION-2.md#remaining-work).
- [ ] E03 — Verify 60 seconds on a fresh install. Change the system duration, inspect actual output from multiple cameras, restart and repeat. Check unrelated detection recording and remote-storage behaviour for regressions.
- [ ] E04 — Automate preset counts of 168, 50, 120, 48 and 70. From Continuous, Business hours must select 50 hours, never 118. Verify repeat clicks, midnight boundaries, custom edits and disabled schedule round trips.
- [ ] E05 — Add C unit and database tests, register CTest targets, run clang-tidy on changed C sources, build the web app and run focused Playwright API/UI tests. Record commands, results and remaining gaps.
- [ ] E06 — Rehearse fresh setup and restart with synthetic metadata. Verify the expiry preview and confirmation before reducing retention. Restoring configuration cannot recover deleted media.
- [ ] E07 — Verify a camera added without visiting Recording supports live view and creates no recording files or recording rows, including after restart. Test cloning a recording camera and API creation with omitted, false and true flags. Verify explicit enablement respects schedule and capacity, and editing an existing camera preserves its state.

## Source map at planning time

| Area | Starting points |
| --- | --- |
| Defaults and settings | `src/core/config.c`, `config/lightnvr.ini`, `src/web/api_handlers_settings.c`, `web/js/components/preact/{SettingsView,SetupWizard}.jsx` |
| Retention and quotas | `src/database/db_streams.c`, `src/database/db_recordings.c`, `src/storage/storage_manager.c`, `src/storage/storage_deletion.c` |
| Local targets | `src/database/db_storage_targets.c`, `src/database/db_storage_pools.c` |
| Recording and timing | `src/video/mp4_writer_thread.c`, `src/video/mp4_segment_recorder.c`, `src/video/unified_detection_thread.c`, `include/core/recording_schedule.h` |
| Camera API and editor | `src/web/api_handlers_streams_modify.c`, `web/js/components/preact/streams/config/`, `web/public/locales/en.json` |
