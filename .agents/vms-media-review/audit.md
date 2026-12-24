# Single-server streaming and recording audit

Source revision `a8b7f627` · [Review plan](README.md) · [Earlier findings](findings.md)

**Capacity verdict** — The full build accepts up to 1,024 configured cameras. Sustained recording at that scale and smooth 64-tile viewing remain unverified. The most important risks to measure are shared work on every recorded packet, repeated full relay inventory downloads and recovery time after a restart. Keep 60-second segments and current defaults during baseline work.

Scope covers CPU-only operation, local HDD or SSD, continuous and scheduled MP4, camera ingest and live display. Detection, backup, product comparisons and deployment changes are outside this review. No load, outage, switch-over or browser tests were run for this audit.

## What the dev system actually did

Read-only observations from the running Compose dev services and existing simulated-camera recordings. Counts are from separate snapshots. Build flags show go2rtc enabled, a 1,024-camera ceiling and Debug address/undefined behaviour sanitizers. The INI specifies eight stream slots, 60-second segments, hardware acceleration off and no server byte quota. No per-camera byte quotas were set.

- Four enabled cameras had four main and three secondary profiles. The relay reported seven aliases with two consumers apiece in one 13,297-byte inventory. A consumer may be a local reader or preload. This does not establish 14 upstream camera sessions or 14 viewers.
- Logs showed four shared main-profile starts and four scheduled stops. At inspection the record flags were off, all 60 scheduled rows were complete and no MP4 file descriptors were open. This was a post-recording snapshot.
- All 60 files had front metadata. FFprobe identified 15 each of 1080p HEVC with AAC, 1080p HEVC without audio, 1080p H.264 with AAC and 720p H.264 without audio. Recorded sizes totalled 2,990,489,844 bytes. The 56 adjacent end/start pairs matched to the second. Segments ranged from 13 to 60 seconds by catalog timestamps. Header probes and matching times cannot establish frame continuity, seek correctness or durability.
- **Catalog discrepancy** — All 60 rows had empty codec and zero width and height despite readable video tracks. [Creation](../../src/video/mp4_writer_thread.c#L230) zeroes the metadata and supplies times and placement. [Completion](../../src/video/mp4_writer_thread.c#L719) updates timing and size. Verify consumers of these fields and test filling them from the negotiated track on each segment, including a resolution change. Avoid probing every file on the recording path.
- LightNVR reported 36 threads, 28 descriptors, eight sockets and about 829 MiB RSS. go2rtc reported 16 threads, 25 descriptors, 18 sockets and about 48 MiB RSS. The container PID limit was 9,287 and each process had an open-file limit of 1,048,576. Sanitizers, background services, allocator history and inactive writers prevent a per-camera extrapolation.

To reproduce the observations, use the [dev quickstart](../../quickstart.md). Inspect build flags, aggregate process status and descriptor types, then count aliases and consumers from the configured relay API base path. Query SQLite read-only, group recordings by trigger and completion, and compare start times with the preceding end time partitioned by stream. Probe closed files with `ffprobe -v error -show_entries stream=codec_name,width,height -of json`. Keep identifiers, URLs, logs and footage local.

## Features present today

| Area | Behaviour and source |
|---|---|
| Camera capacity | [CMake](../../CMakeLists.txt#L36) caps full at 1,024 and embedded at 16. [Configuration](../../src/core/config.c#L1713) can grow runtime slots up to the compiled ceiling. [Database load](../../src/core/config.c#L1879) truncates excess rows. Disabled cameras still occupy configured slots. A secondary profile does not consume a second camera slot. |
| Ingest | [Profile selection](../../src/video/stream_profile.c#L28) keeps configured profiles active for enabled, non-private cameras even with no viewer. [Readers](../../src/video/profile_input.c#L77) use local RTSP/TCP, inspect stream information, track received packets and publish compressed packet references. [Low-profile warmup](../../src/video/go2rtc/go2rtc_integration.c#L809) controls an extra preload consumer. Turning it off alone does not stop the secondary reader. |
| Recording source | [Managed recording](../../src/video/mp4_recording_core.c#L448) subscribes to the shared reader, with explicit URL and legacy exceptions. [Profile selection](../../src/video/mp4_writer_thread.c#L362) reuses a continuous subscription across files and can select low quality independently of the viewer. Source audio can still enter the queue when the individual recording excludes audio. |
| Media | [MP4 writer](../../src/video/mp4_segment_recorder.c#L796) normally remuxes compressed video. Stream probing and the fallback for missing dimensions may use decoders. Audio can pass through or require AAC conversion. [Rotation](../../src/video/mp4_segment_recorder.c#L1305) carries a boundary keyframe to the next file. [Schedule checks](../../src/video/stream_manager.c#L185) run on a roughly minute cadence. |
| Live delivery | [Live View](../../web/js/components/preact/LiveView.jsx#L3691) supports WebRTC, MSE and HLS. [WebRTC fallback](../../web/js/components/preact/WebRTCVideoCell.jsx#L2027) may use native MSE or request an H.264 rendition on codec mismatch. A browser decodes each visible stream. Hardware support depends on its device and codec. |
| Acceleration | [go2rtc registration](../../src/video/go2rtc/go2rtc_stream.c#L448) can request hardware H.264 conversion with software fallback. [On-demand variant creation](../../src/video/go2rtc/go2rtc_stream.c#L763) uses a separate FFmpeg source without the hardware flag. [Playback conversion](../../src/video/recording_transcode.c#L181) tries VAAPI where available and supports software x264. No render device was present in the dev container. No encoder was validated. |
| Recovery | Readers have a video deadline and backoff. A supervisor restarts individual writers. The relay monitor can repair an alias or restart the shared process. [Startup reconciliation](../../src/storage/storage_manager.c#L1410) checks unfinished files. None of these guarantees recovery of footage lost during an outage. |

## Priorities and evidence

### 1. Measure the storage lock before changing the MP4 format

[Packet admission](../../src/video/mp4_segment_recorder.c#L1175) calls [recording_file_admit_packet](../../src/video/recording_file.c#L25) for each eligible packet. [recording_claim_check](../../src/storage/recording_capacity.c#L655) takes one process-wide mutex. Normal admission calls [capacity](../../src/storage/recording_capacity.c#L500) even when the segment already has a reservation.

- Under that lock the code checks directory identity, filesystem space and permissions, then walks other active reservations across devices. Each active claim also refreshes policy about once per second through the [database mutex](../../src/database/db_streams.c#L1930). A slow filesystem operation or database wait can delay unrelated cameras. Payload writes and final sync occur outside this lock.
- At 1,024 active claims and 25 video packets/s each, healthy admission alone implies 25,600 checks/s and about 26.2 million other-claim visits/s. A single serialized path has about 39 microseconds per admission on average before saturation, ignoring audio, opens and other lock users. This is a workload model, not measured latency.
- When byte quotas apply, [usage measurement](../../src/storage/recording_capacity.c#L397) can aggregate the recording catalog under the same lock, with a five-second cache. At 1,024 cameras and 60-second files, 30 days can contain 44,236,800 rows. The dev configuration did not exercise that quota path.
- Measure lock wait and hold distributions, filesystem calls, policy query time, queue age and overflows. Test quotas on and off and a slow second local disk. Evaluate running reservation totals per device, camera and server, plus policy snapshots. Preserve immediate denial, free-space floors, mount checks, trailer space and fair recovery. Never skip checks simply to improve throughput.

### 2. Avoid repeated full relay inventories

The [monitor loop](../../src/video/go2rtc/go2rtc_integration.c#L1422) calls [check_stream_data_flow](../../src/video/go2rtc/go2rtc_integration.c#L503) for each eligible stream after warmup. Each call downloads and parses the entire alias map. At 1,024 eligible cameras this can mean 1,024 full downloads per sweep. A hypothetical 2 MB response would move about 2 GB over loopback per sweep. Inventory size depends on profiles and consumers. The 30-second sleep excludes sweep time. [Missing alias repair](../../src/video/go2rtc/go2rtc_integration.c#L1036) can issue further full queries.

Measure response bytes, request count, parsing CPU and sweep duration. First candidate for a contained change is one immutable indexed inventory per sweep, with a fresh check before disruptive repair. Preserve the distinction between a failed query and a confirmed missing alias. Test partial outages, slow responses and concurrent configuration changes.

### 3. Budget for restart and thread count

[Reader creation](../../src/video/profile_reader.c#L103) spaces initial attempts 50 ms apart. A burst of 1,024 main profiles spans about 51 seconds, or 102 seconds with secondaries. The [service check](../../src/core/main.c#L2267) sleeps one second between batches of eight successful starts, adding 127 seconds if that path starts all 1,024. Other paths can overlap. Do not add these figures or treat them as measured downtime.

| Resource at 1,024 continuous cameras | Main only | Main and secondary |
|---|---:|---:|
| Reader threads and local RTSP sessions when connected | 1,024 | 2,048 |
| [Supervisors](../../src/video/mp4_recording_core.c#L870) and [writer threads](../../src/video/mp4_writer_thread.c#L1130) | 2,048 | 2,048 |
| Total for those three roles | 3,072 | 4,096 |
| LightNVR descriptors for those sessions plus two open file handles per active segment | 3,072 | 4,096 |

These are structural estimates. Add relay endpoints, upstream connections, viewers, auxiliary threads, databases and temporary opens. The [file handle for cache release](../../src/video/mp4_segment_recorder.c#L976) is separate from the write descriptor. Thread stack reservations are virtual memory. Measure RSS and task limits on the intended release host.

[Profile lookup](../../src/video/profile_reader.c#L11) scans a linked list. Unsubscribe visits every reader and retirement joins a worker while holding the registry mutex. Per-packet publishing uses a reader-local mutex. Test mass reconfiguration separately from steady recording. Measure time to first packet, first successful write and first playable close for the **last** camera after restart.

### 4. Preserve continuity and expose actual write progress

[Subscription overflow](../../src/video/profile_subscription.c#L165) clears queued packets and [signals a recording gap](../../src/video/recording_input.c#L48). The continuous queue is bounded by 16 MiB or five seconds. At 4 Mbps five seconds is about 2.5 MB of video per camera. Simultaneous five-second backlogs would hold about 2.56 GB before overhead at 1,024 cameras. The 16 GiB aggregate byte ceiling is not preallocated.

[File growth](../../src/storage/recording_capacity.c#L671) already advances last_write_at on successful growth after video is marked. [Health JSON](../../src/web/api_handlers_health.c#L518) exposes it alongside pause and gap information. [Stream status handling](../../web/js/components/preact/streams/hooks/useStreamStatuses.js#L76) drops the timestamp while recording. A successful write can still be buffered in the kernel. Track source freshness, file growth, successful final sync, playable completion and decoded-frame age separately. Suppress expected inactivity during schedule and privacy changes.

[Cache release](../../src/video/mp4_segment_recorder.c#L142) uses [fdatasync and cache advice](../../src/utils/memory.c#L127) every 32 MiB and at close. A 60-second file crosses 32 MiB near 4.47 Mbps before overhead. Compare both sides of this threshold on HDD and SSD, with faststart on and off, including aligned rotation bursts. Verify missing frames using source sequence markers and independent decode across boundaries. A standalone mux benchmark omits the shared admission lock.

### 5. Verify 64 tiles on the actual display

[Auto quality](../../web/js/components/preact/useItemQuality.js#L40) chooses main for a single or fullscreen tile and for cameras without a secondary. Otherwise it switches up above 182 CSS pixels and down at 162 or below. High and Low overrides exist. A tall 8×8 grid can therefore select 64 mains. At 4 Mbps versus 512 Kbps that is 256 versus 32.8 Mbps per viewer before overhead. A native H.264 secondary avoids many compatibility conversions.

[WebRTC startup](../../web/js/components/preact/LiveView.jsx#L119) applies 350 ms per index outside workspace mode, a 22.05-second delay for tile 64 before negotiation. [Workspace mode](../../web/js/components/preact/LiveView.jsx#L3694) passes zero delay. Measure both bursts and slow starts. Compare Auto and forced Low at actual CSS heights, recording the selected profile, conversion processes, first and last decoded tile, dropped frames, client CPU and recording gaps. Test hidden, frozen and restored tiles separately.

## Next decision

Start with an isolated release build and deterministic sources. Compare idle, ingest only, recording only and recording plus a 64-tile client. Increase from 4 to 16, 64, 128, 256, 512 and 1,024 only while preserving source integrity. Check that the simulator itself keeps up. Collect per-camera deltas for CPU, memory, tasks, connections and descriptors, plus the lock, monitor, close and recovery metrics above. Repeat with a populated catalog. At 1,024 × 4 Mbps, plan for 4.096 Gbps incoming main video and 512 MB/s payload writes before overhead.

Prioritise the measured source of recording gaps or saturation. Keep the initial guardrails in [test_profile_reader](../../tests/unit/test_profile_reader.c) and [test_recording_capacity](../../tests/unit/test_recording_capacity.c). Add multi-writer contention, inventory request-count, metadata and frame-continuity coverage before changing behaviour.
