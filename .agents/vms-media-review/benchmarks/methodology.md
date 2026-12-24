# Single-server measurement plan

[Environment](environment.md) · [Results template](results/README.md) · [Earlier test ideas](earlier-test-plan.md)

## Baseline and workload ladder

1. Measure idle services, ingest only, continuous recording, recording with a 64-tile viewer and then playback, export and retention separately. Repeat combined load after isolating each contribution. Record viewer and server results separately.
2. Begin with one camera and the four-camera fixture. Increase through 16, 64, 128, 256, 512 and higher counts as resources permit. Refine near the first failing load. Hold aggregate bitrate constant while varying stream count, then hold count constant while varying bitrate, FPS and GOP.
3. Warm up. Capture at least ten rotations per condition for initial comparisons. Repeat and extend before interpreting tails. Align per-second samples with wall-clock boundaries and retain individual close and queue events. Include start and end observations for memory after draining.
4. Compare local HDD and SSD. Run faststart on/off at 60 s with files above and below the 32 MiB cache-release threshold. Verify metadata location, independent boundary decode, seeks, downloads and transitions. Only then change format, duration, rotation offsets, buffering, concurrency or durability one at a time.
5. Extend the highest passing condition to endurance testing with a populated catalog. Specify duration and permitted service thresholds in advance. Report the limiting factor, first failing condition, highest repeated pass and separate recommended operating headroom. A source, network or configuration ceiling limits what can be inferred about the server.

The local standalone close harness (`tools/media-review/run.sh`, when present) measures a narrower mux and sync workload. It bypasses the recorder's capacity, subscription and database paths. Keep its samples separate. Review its temporary storage use before execution.

## Tools

- `LIGHTNVR_MEDIA_DIAGNOSTICS=1` adds `lightnvr_media_*` timings to `/api/metrics` for the capacity lock, recorder queue, segment close and relay inventory. It is off by default and read at startup.
- [baseline.sh](../../../tools/media-review/baseline.sh) runs each condition in an isolated Compose project with no published ports and checks recorded pictures against the source.
- [admission.sh](../../../tools/media-review/admission.sh) loads only the capacity lock.
- [race.sh](../../../tools/media-review/race.sh) runs the recording tests under ThreadSanitizer.
- [storage.sh](../../../tools/media-review/storage.sh) compares ways to write many recordings to one disk.
- [catalog.sh](../../../tools/media-review/catalog.sh) times recording lookups in a large synthetic archive.
- [format.sh](../../../tools/media-review/format.sh) compares both MP4 writers with their source, including recovery after a crash.
- [playback.sh](../../../tools/media-review/playback.sh) plays open recordings in Chromium and measures pauses, missing pictures and drift.
- [capacity.sh](../../../tools/media-review/capacity.sh) raises the number of cameras until footage is lost, or runs one load with viewers, look-backs and faults.

## Capture

| Area | Observations |
|---|---|
| Source and recording | Independent source sequence, packet rate, media bytes, missing and duplicate frames, keyframe spacing, A/V drift, exact gap intervals |
| CPU and contention | User/system CPU, context switches, admission lock wait and hold, relay inventory bytes, request count and sweep duration |
| Memory | RSS and peak, pool capacity and usage, live objects, pins, per-camera and global queue bytes and oldest age, task and descriptor counts |
| Storage | Logical bytes versus device bytes, IOPS, latency, active reservations, sync and close distributions, unsynced bytes and age, database wait, checkpoint and catalog cost |
| Playback | Cold/warm first frame, seek-to-displayed-target, timestamp error, transitions, latest playable time, dropped frames, conversion jobs and client CPU |

Use source markers and independent decoded output across every sampled boundary. Report sample counts, median, maximum and p95/p99 only where supported. Catalog continuity alone cannot prove intact media.

## Recovery matrix

In isolation, interrupt a single camera for 30 s, interrupt the relay, restore many cameras, block a viewer, stall one disk, simulate full/read-only/unavailable storage, delay SQLite, exhaust a test allocation budget and kill the test recorder during write, sync and finalisation. Repeat with schedule and privacy transitions. Verify unaffected devices, bounded memory, retries and cancellation.

Record fault onset, detection, warning, retries, restoration, first successful packet, write, sync, playable frame and closed file. Report the last recovered camera, exact lost footage and any duplicate or corrupt media. Test recovery twice to check idempotence.

## Proposed targets

Healthy continuous recording requires zero unexplained missing media, queue overflow, unsafe memory access or unbounded growth. No normal video re-encoding or GPU dependency. Preserve access policy and existing media.

Initial controlled-environment hypotheses include recent footage within 2–4 s of live where GOP permits, native playback startup under 1 s, seek under 500 ms, transition interruption under 100 ms, write-stall warning within 15 s and recovery within 15 s of source restoration where the source permits. Report misses, including long GOPs and unsupported codecs. These are provisional targets, not measured guarantees.
