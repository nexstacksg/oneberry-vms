# VMS live video and recording reliability and performance

**Status — Source review complete at `a5898f97`. Baseline measurements and implementation are open.**

The goal is to keep recordings continuous, show operators when footage is missing or frozen, and deliver low-latency live video, responsive historical playback and fast exports as camera counts grow. [Findings and source map](findings.md) explains the current behaviour and trade-offs. No backend, frontend or configuration changes were made. Only the live retry delay and retry limit helpers were checked with Node assertions. No camera, storage or load benchmarks were run.

## Start the next session here

1. Read [findings.md](findings.md) and the repository guidelines. Compare the current revision to `a5898f97` for changes to the cited paths. Verify the running build uses go2rtc shared input and inspect effective settings.
2. **First experiment — measure the cost of closing one-minute MP4s with faststart on and off.** Keep the 60-second duration fixed. Use disposable test storage, test configuration and repeatable video sources. Leave production defaults unchanged during evaluation.
3. **First reliability task — distinguish camera reception, browser decoding and successful recording writes.** Record a failure timeline for each independently before modifying timeouts.
4. Save benchmark instructions, environment, results and decisions beside this file. Check off completed work below and update the next step. Keep credentials, private URLs, host paths and identifying footage out of artifacts.

## Work queue

Priority reflects proposed investigation order. Proposed timings are hypotheses for a controlled LAN, not agreed service levels.

- [x] Trace live delivery, recorder rotation and recovery, health, playback and exports.
- [ ] **P0 · Segment I/O.** Measure faststart and rotation bursts. Compare local disk and NAS if available. Decide whether to keep the default, recommend a storage-specific setting or investigate a different muxing strategy. Require playable files, correct seeking and no additional recording gaps.
- [ ] **P0 · Recording health.** Track successful byte growth, last segment close, close duration, queue overflow and storage errors separately. Show recording, finalising, delayed, recovering, stalled, storage unavailable and scheduled off where supported. Test idle schedules, privacy mode and event-only recording to prevent false alarms.
- [ ] **P0 · Live recovery.** Warn on frozen decoded video within 3–5 s and evaluate reconnect at 8–15 s. Try jittered 2–30 s backoff for previously healthy sources. Preserve permanent-error handling, manual retry and hidden/paused tile behaviour. Verify mass recovery does not overload cameras or disrupt healthy recordings.
- [ ] **P1 · Native delivery.** Expose profile, transport and actual conversion activity. Compare H.264 secondary grids with main-stream grids. Measure audio, detection and idle secondary-reader costs independently.
- [ ] **P1 · Playback.** Compare native and compatibility playback with cold and warm caches. Evaluate bounded conversion scheduling, prioritising visible seeks over preloads, hardware acceleration, cache limits and keyframe sampling at high speeds. Protect recording throughput.
- [ ] **P1 · Export.** Test ZIP limits, slow archive retrieval and concurrent recording. Evaluate ZIP64 streaming with explicit failure reporting and original-file integrity checks. Consider a separate continuous MP4 remux export with gap reporting, codec changes, audio changes and frame-accurate trims covered. Preserve original evidence and audit information.
- [ ] **P2 · Scale and resilience.** Measure database query plans, retention, storage placement and timeline latency at 30-day scale. Evaluate fragmented MP4 for crash resilience, camera edge-storage backfill and recording failover. Check player/export compatibility and deduplication before adoption.

## Repeatable test plan

### Segment baseline

Start with one camera, then 16, 32, 64 and 100 as resources permit. Record the build, camera count, codec, bitrate, GOP, FPS, audio, detection, storage type, client and available acceleration. Use the same inputs per comparison. Warm up first, then collect at least ten rotations per condition and repeat for longer runs before drawing conclusions about tail latency.

- Compare `[storage] mp4_faststart = true` and `false`. Verify resulting MP4 metadata placement and independently decode samples around consecutive boundaries.
- Capture per-second logical read/write traffic and physical device or NAS traffic separately. Align samples to wall-clock minute boundaries. Track CPU, disk latency, queue age/overflow, database latency, segment close time, file count, duration, gaps and missing keyframes.
- Test cold and warm playback startup, seeking near the end, transitions, and downloads in each configuration. Repeat under concurrent export load. Only then compare 60, 120 and 300 s segments if rotation overhead remains material.
- Preserve raw samples and report sample count, median, p95, p99 where meaningful and worst case. Document how caches, alignment and dataset size affect interpretation.

### Failure matrix

Use an isolated test deployment. Capture fault start, detection, warning, retry, source restoration, first decoded frame, first successful write, first playable closed segment and exact missing media interval. Verify actual footage independently of UI timestamps.

| Injected condition | Check |
|---|---|
| Disconnect one camera for 30 s, then restore | Reconnect delay, keyframe wait, precise gap and impact on other cameras |
| Block one viewer while the camera stays available | Frozen warning and viewer recovery while recording continues |
| Interrupt go2rtc or restore many cameras together | Restart safeguards, reconnect bursts and unaffected streams |
| Simulate full, read-only, slow or unavailable test storage | Timely recording alert, policy fallback, queue overflow and recovery |
| Terminate test recorder mid-segment and during finalisation | Previous files playable, active file reconciliation and clear damage reporting |
| Stop/start schedules and trigger event recording | Expected inactivity distinguished from failure |

### Viewer and export matrix

Test 1, 16 and 64 live tiles. Measure camera-to-screen latency with a visible reference clock separately from time to first frame. Compare four simultaneous native and incompatible HEVC playbacks at 1×, 4×, 8× and 16×. Seek repeatedly across segments. Test exports below and above ZIP32 capacity, the 200-ID boundary, unavailable sources and interrupted downloads. Track time to first byte, throughput, temporary space and recording impact.

Suggested initial targets include WebRTC latency under 500 ms, live startup under 2 s, recovery within 15 s of source restoration, write-stall warning within 15 s, native playback startup under 1 s, seeks under 500 ms, transitions under 100 ms and zero missing media in healthy continuous recording.

## Verification and handoff

Use `config/lightnvr-test.ini` and `config/go2rtc/go2rtc-test.yaml` as starting points. Existing coverage includes `tests/unit/test_profile_reader.c` and the live-error, live-progress, recorded-footage and live-timeline specs in `web/tests/`. Add targeted regression tests for any behaviour changed. Run applicable CTest, frontend Jest and Playwright subsets per repository guidance.

For each completed experiment, record the commit, setup, command, expected and observed behaviour, resource impact, decision, rollback and open questions. The investigation is complete when the major bottlenecks are measured, recovery is verified against actual footage and each proposed change has a recorded decision.
