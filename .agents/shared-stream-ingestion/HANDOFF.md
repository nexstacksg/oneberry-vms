# Shared stream ingestion handoff

15 December 2026 · **Phase 1 complete. Start Phase 2.**

Read the [implementation plan](PLAN.md) for the checklist and migration rules,
the [design notes](README.md) for architecture, and the
[backend baseline](../../tests/performance/ingestion.md) for measurements and test commands.

## Where to pick up

[stream_profile.c](../../src/video/stream_profile.c) already builds relay aliases
and decides which profiles should start, stop or restart. Runtime reconciliation
is pending. The API and Chromium form checks confirmed that secondary-only edits
preserve the main producer when recording uses main. Phase 1 also covered
schedules, audio policy and packet continuity in sampled recordings.

1. Add one interruptible FFmpeg reader per camera UUID and profile role. Read from registered local go2rtc RTSP inputs and retry each profile independently.
2. Have the [stream manager](../../src/video/stream_manager.c) reconcile readers at startup and after committed camera changes.
3. Add bounded video and optional audio subscriptions with cancellation, overflow and discontinuity signals.
4. Verify that a dual-profile camera has two readers with zero subscribers. Clearing the secondary should leave one. Secondary faults must preserve main uptime. Check memory and descriptor counts over a long run.

Keep Live View and recording on their existing paths. Telemetry moves in Phase 3 and recording in Phase 4.

## Workspace

Phase 1 changes are uncommitted. Preserve the working tree. At handoff, the
[quickstart](../../quickstart.md) dev services were running. The debug binary
was rebuilt and tested in isolated containers. The existing backend process
was left running its previous build. Use disposable containers for tests that
modify cameras or recordings.
