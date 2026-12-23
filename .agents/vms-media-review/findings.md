# Live video and recording findings

[Task and test plan](README.md) · Source snapshot `a5898f97`. Timers are code thresholds. Scheduling, outage type, keyframes, storage and client behaviour affect elapsed recovery time.

## Architecture

Camera main and optional secondary streams feed go2rtc. The relay serves live consumers and local RTSP profile readers. Readers observe compressed packets for health and supply the continuous MP4 writer. Browser decoding, profile reception and recording progress can fail independently.

Shared recording normally requires a go2rtc build, enabled relay, camera UUID and no legacy override or explicit recording URL. Detection recording follows a separate path with a memory prebuffer and possible frame decoding. Avoid generalising continuous recorder costs to detection.

Sources include [input selection](../../src/video/mp4_recording_core.c#L106), [profile selection](../../src/video/stream_profile.c), [reader lifecycle](../../src/video/profile_reader.c#L138) and [event recording](../../src/video/unified_detection_thread.c#L1361).

## Live recovery

| Layer | Observed behaviour |
|---|---|
| [Profile reader](../../src/video/profile_input.c#L151) | Local RTSP over TCP. Video deadline 10 s. Retries from 0.5 s doubling to 15 s plus up to 250 ms jitter. Progress resets backoff. No direct camera bypass during relay outages. |
| [Relay monitor](../../src/video/go2rtc/go2rtc_integration.c#L72) | Checks every 30 s. Three consecutive stream failures can trigger re-registration. Cooldown grows from 60 s to 15 min. Stuck-byte detection has 120 s warmup and three stalled checks. |
| [Process restart](../../src/video/go2rtc/go2rtc_integration.c#L1359) | Three failed API probes trigger a majority-failure check, waived for fewer than two streams. Restart cooldown 120 s, maximum five per ten minutes. Separate guarded escalation exists for persistent stream failures. |
| [Browser signalling](../../web/js/components/preact/WebRTCVideoCell.jsx#L1901) | Eligible transient offers retry at 100, 200, 400, 750, 1000, 1500, 2000 and 3000 ms plus jitter. Known permanent failures and codec mismatches follow different paths. |
| [Browser retry](../../web/js/utils/live-error.js#L8) | Retryable tile errors wait 1 min then 2 min repeatedly. Never-played tiles stop after three automatic reconnects. Previously playing tiles keep retrying. Network restoration can accelerate recovery. |
| [Frozen video](../../web/js/components/preact/WebRTCVideoCell.jsx#L2390) | Playing tiles sample decoded-frame counts every 2 s and reconnect after 60 s without progress where counts are available. Hidden, paused and suspended tiles have guards. Initial no-data monitoring is separate, up to about 60 s. |

The primary operator risk is a frozen picture that looks live. A static scene can still produce decoded frames. Use decoded-frame progress for the viewer, packet freshness for the source and successful output writes for the recorder.

## Live performance

[Live player](../../web/js/components/preact/WebRTCVideoCell.jsx#L2027) prefers WebRTC. On codec mismatch it can try native MSE for H.264/HEVC and remember successful selections. A separate H.264 conversion source can be requested when needed. [HLS](../../web/js/components/preact/HLSVideoCell.jsx#L269) uses two or three segments of live sync with low-latency mode disabled. [Relay registration](../../src/video/go2rtc/go2rtc_stream.c#L420) can also offer AAC/Opus audio conversion. Verify active processes and consumers before attributing CPU use to a registered source.

Try a high-detail main stream for recording and a native H.264 secondary for grids, initially 360p–720p at 8–15 FPS. Test 1–2 s keyframe intervals and AAC where audio is needed. Shorter GOPs can improve joins and seeks at a bitrate cost. Compare 16 × 4 Mbps main streams (64 Mbps) with 16 × 512 Kbps secondary streams (8.2 Mbps) per viewer, excluding overhead. Configured readers can keep both profiles active even without viewers, adding about 51.2 Mbps for 100 such secondaries.

## Recording recovery and health

- [Writer retry](../../src/video/mp4_writer_thread.c#L920) uses 1 s for unavailable shared input returning EAGAIN and 5 s for ENOSPC, ENODEV, EROFS or EIO. General retry delays rise through 1, 2, 4, 8, 16, 30 and 60 s. Retry activity can refresh the watchdog timestamp.
- [Writer inactivity](../../src/video/mp4_writer_thread.c#L1305) allows 60 s for initial activity, then max(45 s, segment duration + 15 s). [Supervisor](../../src/video/mp4_recording_core.c#L531) restarts after five consecutive unhealthy seconds, with up to five self-restarts before a 300 s cooldown. This is separate from segment retries.
- [Storage placement](../../src/storage/storage_placement.c#L30) can choose eligible alternatives under policy at start or rotation. [Startup reconciliation](../../src/storage/storage_manager.c#L1410) examines incomplete rows, probes surviving files and can finalise metadata, report playback issues or prune unusable entries. An interrupted MP4 may lack its trailer. No automatic camera SD-card gap retrieval was identified on this path.
- [Profile health](../../src/telemetry/profile_metrics.c#L7) measures incoming video packets. Freshness is 5 s, down threshold 10 s, degraded below half the FPS baseline when available. Session loss can clear freshness earlier. Mixed profile states can yield degraded overall health.
- [Recorder health](../../src/telemetry/profile_metrics.c#L66) uses the last completed segment and max(90 s, twice expected duration + 30 s). A typical 60 s segment gives 150 s. Expected duration can follow the last observed segment. Stalled requires recording to have been expected beyond the window. An active thread or recent completion cannot prove current disk progress.
- [Gap telemetry](../../src/telemetry/stream_metrics.c#L643) counts gaps over 5 s between completions. [Timeline display](../../web/js/utils/live-timeline.js#L6) joins nearby finished spans within 2 s and playback can pass gaps up to 10 s. Preserve exact missing intervals for investigations.

Inspect [GET /api/health](../../src/web/api_handlers_health.c#L463) and [Streams Health](../../web/js/components/preact/streams/health/HealthView.jsx#L139). Compare per-profile status, observed/expected FPS, bitrate, reconnects, last frame, video_advancing, recording_expected, recorder_session_active, recorder_writing, recording_stalled and last_completed_segment_ts. Also check /api/system/health, /api/system/health/incidents, /api/storage/health and /api/health/hls. Proposed operator additions include decoded-frame age, last successful byte growth, storage failure reason, transport, conversion state and next retry.

## One-minute segments and scale

1. [Configuration](../../config/lightnvr.ini#L33) sets storage segment_duration to 60 s. The separate mp4_segment_duration value of 900 does not determine this writer's normal cadence. [Writer setup](../../src/video/mp4_recording_core.c#L435) starts with recording_segment_seconds and the loop refreshes configuration.
2. [Writer subscription](../../src/video/mp4_writer_thread.c#L363) selects main or secondary for low quality and reuses a continuous subscription. [Packet references](../../src/video/profile_subscription.c#L165) bound buffering by 16 MiB and 5 s for this consumer. Slow storage can cause overflow and discontinuity.
3. [MP4 muxing](../../src/video/mp4_segment_recorder.c#L796) copies compressed video parameters and writes timestamp-adjusted packets without normal video re-encoding. Compatible audio can pass through. Incompatible PCM-family audio may be encoded to AAC.
4. [Rotation](../../src/video/mp4_writer_thread.c#L620) uses wall-clock slots and media timing. Metadata begins incomplete at the first usable frame. [Keyframe handling](../../src/video/mp4_segment_recorder.c#L1305) saves a boundary keyframe for the next file only. The normal wait threshold is 2 s with an integer greater-than check, so elapsed wait can be longer. Long GOPs can produce gaps. Completion updates size, end time, storage cache and telemetry.
5. [Faststart](../../src/video/mp4_segment_recorder.c#L920) defaults on and moves MP4 metadata to the front for easier playback startup. The extra read and rewrite can raise logical media I/O to roughly three times the original write. At 4 Mbps a minute is about 30 MB. At 100 cameras that is 50 MB/s payload, potentially 150 MB/s logical traffic and 4.32 TB/day stored before overhead. Physical traffic depends on caching and storage. Wall-clock alignment may concentrate close operations around each minute. Measure the bursts.
6. Continuous 60 s recording produces 1,440 files per camera per day. At 100 cameras that is 4.32 million files in 30 days. Five-minute segments reduce lifecycle operations 80% while increasing unfinished-file exposure and individual rewrite size. Total rewritten payload may stay similar. Check retention, inode capacity, SQLite indexes and query plans before changing duration.

## Playback and exports

[Timeline SQL](../../src/web/api_handlers_timeline.c#L106) uses time overlap. [Live View footage](../../web/js/utils/recorded-footage.js#L1) shares 3-hour metadata blocks, up to 40 per camera, fetching groups of up to 64 cameras. Recent blocks refresh after 10 s with 5 min overlap, older blocks after 5 min. [Tile playback](../../web/js/components/preact/LiveTileVideo.jsx#L311) alternates two video elements and preloads the adjacent finished clip with about 8 s of playback remaining. The timeline need not concatenate files.

[Playback API](../../src/web/api_handlers_recordings_playback.c#L103) serves originals with byte ranges by default. Compatibility requests can prepare cached HEVC-to-H.264 copies. [Conversion worker](../../src/video/recording_transcode.c#L290) has one global active job, VAAPI or constrained software x264. Other uncached requests can remain pending and need retry. At 8× a 60 s segment lasts only 7.5 s, at 16× only 3.75 s. Test contention across users and cameras.

[Single downloads](../../src/web/api_handlers_recordings_download.c) deliver originals. [Batch exports](../../src/web/api_handlers_recordings_batch_download.c#L145) copy originals sequentially per job into an uncompressed temporary ZIP with CRC32. There are eight job slots, 200 IDs per request and a ZIP32 ceiling below 4 GiB including overhead. A 4 Mbps camera reaches that size around 143 minutes, an 8 Mbps camera around 71. Source preparation can delay a job. All members must succeed before publication. A 3 GB export implies roughly 9 GB of logical reads and writes including download. Measure competition with recording.
