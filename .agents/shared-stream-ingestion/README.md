# Shared stream ingestion for Oneberry VMS

Design agreed on 15 December 2026 · [Implementation plan](PLAN.md)

**Next step** · [Phase 3 — Move metadata and Health to the reader](PLAN.md#3-move-metadata-and-health-to-the-reader). Phase 2 readers are implemented and Phase 2.5 is functionally complete. Use the [simulator](SIMULATOR.md) for manual recovery checks during Phase 3.

## Decision

Run one continuous FFmpeg reader per configured source profile of each enabled, streaming camera. The main profile follows the primary URL. **Adding a secondary URL starts a second reader. Clearing that URL stops it.** An unreachable secondary stays configured and retries independently. Viewer count, recording schedules, detection and an open Health tab have no bearing on reader lifetime.

For v1 the priority is reliable Live View, camera management and recording. Keep go2rtc as the camera relay and browser delivery service. Use the FFmpeg libraries already linked into the C backend. The reader owns the input through demuxing. Each service owns its processing after that point.

```text
Camera main ── go2rtc main ──┬── Live View (existing WebRTC / MSE)
                             └── main reader ──── main stats + packet subscriptions
Camera sub ─── go2rtc __low ─┬── Live View (existing low-quality selection)
                             └── sub reader ───── sub stats + packet subscriptions

Selected profile ── bounded recording queue ── MP4 writer
Selected profile ── bounded detection queue ── decoder / inference / event buffer (later)
```

## Why change

- The Streams form can write resolution, FPS and codec as metadata. These fields do not change camera encoding. A guessed codec or saved manual FPS can mislead the operator and influence health thresholds.
- Recording, unified detection and HLS count demuxed video packets separately. The telemetry sampler takes the largest counter change every five seconds and smooths it. The effective source depends on which consumers run.
- In the development check, all four observed go2rtc video receivers supplied bytes and RTP packets, with no explicit frame counter. RTP packets can fragment a frame. The relay path explained the available bitrate and missing live FPS. The Health handler reviewed also required recent internal video metrics to expose stream uptime.
- Recording can select the low-quality source and persist measurements under the camera name. Primary and secondary observations need independent identities. Existing low-quality recording uses `__low`. Fleet monitoring also references `_sub`. Resolve aliases centrally and preserve any separate legacy use of `_sub`.

A periodic probe can refresh metadata but misses short outages and FPS drops. The proposed 30-minute probe is superseded by continuous reading, connection-time discovery and format-change handling. A permanent additional monitor alongside the recorder would duplicate relay traffic. Passing compressed packets in memory lets recording reuse the same input without process-level pipes, a go2rtc fork or a separate FFmpeg executable per consumer.

## Profile lifecycle

Use a stable camera ID and profile role (main or secondary) as the proposed identity. Resolve mutable names and relay URLs separately. Reconcile desired profiles on startup and after committed camera changes. Replaying the same configuration must be harmless.

| Event | Required behaviour |
| --- | --- |
| Startup or enable streaming | Start main and any configured secondary after relay registration. Stagger fleet startup. |
| Add secondary URL | Start secondary even with no subscribers. Preserve the main session. |
| Change a source URL or transport | Reopen affected inputs and discard stale samples. A shared transport change can affect both profiles. |
| Clear secondary URL | Close affected subscriptions cleanly, stop retries, release the reader and remove it from health aggregation. |
| A profile stalls or disconnects | Mark that profile stale, interrupt blocked I/O, retry with bounded backoff and jitter. Keep the other profile running. |
| Start or stop a viewer, recorder or detector | Change only the relevant consumer. Do not reset source uptime or counters. |
| Disable camera or streaming, delete camera, shut down | Stop affected readers, wake subscribers, finalize recordings and release queues and references. |

A configured secondary failure counts as partial failure. A camera with only a main URL can be fully healthy. A low-quality recording must never silently switch profiles on failure. The [plan](PLAN.md) defines migration rules for clearing a selected secondary and recording while streaming is disabled.

## Packet and ownership contract

- Only the reader touches its live `AVFormatContext` and calls `av_read_frame`. Publish an immutable description of stream indexes, copied codec parameters including extradata, time bases, dimensions and available audio tracks.
- Associate the description and packets with a session generation. On reconnect or incompatible format change, signal discontinuity, retire queued old packets and deliver the new description before new media. Never retain pointers to freed input streams.
- Measure once before dispatch. Use `av_packet_ref` or `av_packet_clone` for private packet headers with shared, read-only compressed data. Consumers may rescale their own timestamps. Unreference on success, drop, cancellation and shutdown. Release immediately when nobody subscribes.
- Give each consumer a bounded queue. Disk writes, decoding and callbacks must not block the reader. On recording overflow, surface a gap, close the affected segment safely and resume at a valid keyframe. Detection may discard stale work and resynchronize. Never silently lose recording data.
- No routine decode or transcode for monitoring. Preserve a bounded fallback for missing dimensions if needed. Recording selects its profile and owns schedules, audio inclusion, codec compatibility, audio conversion, keyframe alignment, segmentation, indexing and storage. Current go2rtc registration can depend on audio settings, so confirm track availability before treating audio changes as output-only.
- Detection later consumes the same profile when applicable. Its inference cadence and pre-event buffer remain independent. A genuinely different detection URL needs a separate input.

## One measurement source per profile

| Value | Definition and timing |
| --- | --- |
| Resolution, codec, source FPS | Discover on connect, reconnect and confirmed format change. Store last valid values with observation time and provenance. Keep absent values unknown. |
| Live FPS | Every five seconds divide newly observed video units by actual monotonic elapsed time. Treat demuxed packet counts as an estimate until validated for each supported codec. Never count raw RTP packets or reuse nominal FPS as live FPS. |
| Video bitrate | Sum compressed video payload bytes once at ingestion, multiply by eight and divide by elapsed seconds. Exclude audio and transport overhead. Label the scope consistently. |
| Uptime | Elapsed time since the first advancing video of the current session. Reset on confirmed interruption or replacement. A successful RTSP handshake alone is insufficient. |
| Last video and reconnects | Track video progress separately from audio activity, and count reconnections per profile. |
| Recording health | Report writer progress, completed segments and gaps independently of source health. |

Retain history per profile. Distinguish unavailable samples from a measured zero. Reset rate baselines across interruptions. Use a credible source rate for low-FPS alerts. A transient slowdown must never lower its own expected rate. Show degraded camera health for partial failure, down when all configured profiles are down, and preserve disabled and starting states.

### Operator experience

Show read-only resolution, source FPS and codec on Streams rows and cards with clear main and secondary labels. Mark stale values as last known and display unknown values as a dash. Stop submitting guessed metadata during unrelated edits. Keep RTSP TCP/UDP editable and label the display override **Live View aspect ratio**. Keep recording profile and audio choices editable. Health should show per-profile live FPS, expected FPS when known, bitrate, uptime, last video and history without requiring recording or an open browser.

## Capacity assumptions

An illustrative 8 Mbps main plus 512 Kbps secondary adds 6.4% compressed payload bandwidth over main alone. At 25 and 15 FPS, packet handling could increase by roughly 60% if each demuxed packet represents one frame. Two profiles also require two reader contexts and relay sessions. Activating an idle secondary can increase camera traffic. Reusing an already active producer still adds local delivery to the reader. During migration the old recorder temporarily adds another local reader. These are estimates, not benchmark results. Measure both network paths, CPU, memory, queue depth and file descriptors before rollout.
