# Implementation plan for shared stream ingestion

15 December 2026 · [Design and decisions](README.md) · In progress

Deliver the source profiles first, then move recording onto subscriptions. Keep the existing Live View path working throughout. Detection migration is a follow-up and is outside the critical path for v1.

## 1. Establish current behaviour and migration rules

- [x] Generate and validate three synthetic profiles and measure idle through three concurrent RTSP consumers on a private relay. See [baseline notes](../../tests/performance/ingestion.md). These samples exclude the recorder.
- [x] Extend the relay baseline to the running backend with main-only and dual-profile cameras. Measure CPU, memory, descriptors, bandwidth, recording gaps and A/V sync with recording off and on.
- [x] Trace startup, configuration reload, rename, schedule, disable and delete paths in `src/core/main.c`, `src/video/stream_manager.c`, `src/video/stream_state.c` and `src/web/api_handlers_streams_modify.c`. Choose one owner for reconciling profiles. Verify that editing a secondary can avoid re-registering the primary in `src/video/go2rtc/`.
  - The stream manager will own reconciliation. The PUT worker now handles isolated dynamic secondary edits with main recording selected. Unit tests verify low-only relay mutations. The loopback test verified that replacing, clearing and restoring the alias kept the main producer ID.
- [x] Verify camera PUT through the running backend and full Streams form. Combined restart-sensitive changes, YAML overrides and low recording still use the legacy path.
- [x] Inventory `__low`, `_sub`, direct-camera fallback and audio negotiation. Test existing clients and recording schedules before changing them.

The [backend measurements and client checks](../../tests/performance/ingestion.md#backend-baseline-and-compatibility-checks) cover PUT, the full browser form, snapshots, schedule transitions, low recording and global audio disable. Unchanged segment and detection settings in the full form no longer trigger a restart. The legacy continuous-to-scheduled transition, one startup retry and HEVC timing variation are recorded for Phase 4.

Use these migration rules when switching recording. They describe the target behaviour. Phase 4 applies them to managed cameras.

| Case | Migration rule |
| --- | --- |
| Remove a secondary selected for recording | Require an explicit switch to main or stop recording in the same edit. If the secondary merely goes offline, retain the selection and report a gap. |
| Recording enabled while streaming is disabled | Keep the selected input active while an enabled camera has an active recording. When streaming is off, release it after recording stops. Keep the legacy input until the recording migration. |
| Relay unavailable | Preserve supported direct fallback through one owner, with bounded retries and no simultaneous duplicate camera reads. |
| Audio requested but unavailable | Expose the missing track and preserve the existing supported video-only behaviour. Global audio disable takes precedence. |

## 2. Implement the profile reader and subscriptions

- [x] Centralize main and secondary alias construction and test desired lifecycle changes in `test_stream_profile`.
- [x] Add small C modules in `src/video/` with matching `include/video/` headers. Key readers by camera identity and role. Separate profile lookup, lifecycle, stats snapshots and subscriptions. Keep credentials out of snapshots, logs and tests.
- [x] Open registered local RTSP inputs with interruptible FFmpeg I/O. Discover tracks and publish copied descriptors. Implement independent retries, startup staggering, shutdown and generation changes. Do not create a reader per viewer.
- [x] Implement video and optional audio subscriptions, bounded by bytes and duration, with packet references, cancellation, discontinuity and overflow signalling. Keep subscriber work off the reader thread.
- [x] Test add, replace, clear and re-add of a secondary while main video continues. Cover repeated reconciliation, blocked reads, failed starts, camera removal during backoff, simultaneous unsubscribe and shutdown.

**Exit check** — A dual-profile camera has exactly two ingestion readers with zero subscribers. Removing the secondary leaves one. Secondary faults do not reset main uptime. Long runs without subscribers show bounded memory and descriptor counts.

## 2.5. Build the virtual camera simulator

**Functionally complete.** See the [simulator setup and controls](SIMULATOR.md).

- [x] **2.5.1** Add an optional development Compose service with its own go2rtc instance and independent lifecycle.
- [x] **2.5.2** Prepare and cache video files once. Loop each profile in real time through FFmpeg without continuous transcoding.
- [x] **2.5.3** Define four cameras in YAML with stable RTSP paths, main-only and dual profiles, H.264, H.265, audio and video-only coverage.
- [x] **2.5.4** Generate labelled test patterns with frame numbers and media time. Document source attribution and provide offline fallbacks.
- [x] **2.5.5** Build a local control panel with publisher state, expected settings, copyable URLs and start, stop and restart controls.

### Deferred simulator automation

- [ ] **2.5.7** Add optional, repeatable registration through the Streams API with recording off by default. Manual setup is available through Streams.
- [ ] **2.5.8** Automate end-to-end smoke and recovery checks, capture a reproducible performance baseline and publish verified commands in quickstart.md.

## 3. Move metadata and Health to the reader

- [x] Reuse rate validation in `src/video/stream_frame_rate.c`. Validate observed video counts against known frame rates, including fragmented RTP, variable FPS, startup bursts, stalls and reconnects. Use frame parsing where demuxed packets fail to represent video frames accurately.
- [x] Adapt `src/telemetry/stream_metrics.c`, `src/web/fleet_health.c` and `src/web/api_handlers_health.c` to take profile measurements exclusively from ingestion for migrated cameras. Preserve independent recorder and detector status. Keep the five-second sampling cadence and continuous per-profile history.
- [x] Prevent recording, detection, HLS and form defaults from overwriting authoritative profile measurements or metadata. Retain existing paths only for unmigrated sources. Do this before switching Health, even while recording still opens its own input.
- [x] Define additive per-profile storage and API fields. Reuse camera identity, retain legacy main fields for existing clients and avoid treating old manual values as verified. Test migration, per-camera authorization, deletion, stale values and cache invalidation. Persist changes without writing every live sample to the configuration database.
- [x] Update Streams table, cards, edit form and Health under `web/js/components/preact/streams/`. Preserve transport and display controls. Show partial failures, unavailable samples, separate profile histories and independent recording failures. Remove stale payload defaults and update translations.
- [x] **Manual recovery validation (formerly 2.5.6)** Follow the [simulator checks](SIMULATOR.md#manual-phase-3-checks). Verify profile isolation and recovery after camera, fleet, simulator and VMS interruptions.

**Exit check** — A camera with no viewers, recording or detection still reports both active profiles. Enabling any combination of consumers leaves FPS and bitrate unchanged for the same input. An offline secondary never replaces main metadata. Closing Health does not interrupt history.

### Maintainability pass

- [x] Share profile history, schedule handling, recorder freshness and UUID-based profile reads. See the [interface map](HANDOFF.md).
- [x] Add a repeatable [graceful VMS restart check](../../tests/performance/ingestion.md#profile-recovery) and focused API, UI and relay checks.
- [x] Verify [abrupt restart and concurrent RTSP consumers](../../tests/performance/ingestion.md#rate-validation-and-abrupt-restart) with recording off and on. The nondefault relay port now survives a VMS restart.
- [ ] Exercise actual Live View and detection together with recording before rollout. The synthetic comparison uses FFmpeg decoders.

## 4. Integrate recording

- [x] Adapt profile selection in `src/video/mp4_recording_core.c`. Resolve main or secondary when the recorder starts. Switch at a clean segment boundary on configuration changes and wait for a valid keyframe of the selected profile.
- [x] Split input ownership from the output work in `src/video/mp4_segment_recorder.c` and `src/video/mp4_writer_thread.c`. Replace direct reads with queued packets and copied descriptors. Preserve timestamps, carried keyframes, codec extradata, segment boundaries, indexing, retention, manual and scheduled recording.
- [x] Exercise audio off, globally disabled, missing, compatible passthrough and supported PCM-to-AAC conversion. Check relay registration and renegotiation when toggling audio. Validate A/V sync and segment playability.
- [x] Handle queue overflow, disconnects and codec changes. Finalize or mark incomplete segments, report gaps, discard old-generation packets and restart at a valid keyframe. Recorder retries must not close the shared input.
- [ ] Stall a real recording volume under load. Unit tests cover a slow consumer overflowing its own queue, with no effect on the reader.
- [x] Verify that stopping recording releases the subscription and leaves both readers running.
- [ ] Retire the legacy recording input after rollout. Until then `LIGHTNVR_LEGACY_RECORDING=1` selects it at VMS startup.

**Exit check** — Starting or switching recording adds no extra FFmpeg input for an active profile. Inspect recorded files with ffprobe and playback. Confirm selected resolution, audio tracks, monotonic timestamps, usable segment starts, correct timeline entries and reported gaps under injected faults. Met on the debug build on 16 December 2026. See the [recording checks](../../tests/performance/ingestion.md#shared-recording-checks).

## 5. Follow up with detection

- [ ] Adapt `src/video/unified_detection_thread.c` to consume the matching profile while preserving inference scheduling, annotation-only mode, trigger handling, replay protection and the pre-event buffer in `src/video/packet_buffer.c`.
- [ ] Retain a distinct reader where a dedicated detection URL supplies different media. Test slow inference, missed frames, reconnects, pre/post-event recording and simultaneous continuous recording. Defer the migration if it puts recording continuity at risk.

## Verification and rollout

- [ ] Add focused `test_<feature>.c` tests in `tests/unit/` and migration tests in `tests/database/`. Register executables in the relevant CMake test lists. Add API, UI and relay coverage in `tests/integration/specs/`.
- [ ] Run `bash scripts/build.sh --debug`, `ctest --test-dir build --output-on-failure` and `clang-tidy -p build/compile_commands.json src/**/*.c` for C changes. Build web assets using `bash scripts/build_web_vite.sh`. Run `npm run test:api`, `npm run test:ui` and `npm run test:go2rtc` against the test setup.
- [ ] Compare main-only, dual-profile, recording on/off and reconnect storms at the intended fleet size against the baseline. Include queue occupancy, dropped packets, shutdown time and upstream versus loopback traffic. Set limits from measured capacity.
- [ ] Roll out profile telemetry before the recording switch. Keep the old recording input selectable during validation. On regression, finalize the current segment and switch back at a safe boundary. Never run two writers for the same recording. Preserve backward-readable primary fields until older clients have migrated.
