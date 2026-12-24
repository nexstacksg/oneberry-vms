# Phase 0 baseline, 24 December 2026

[Results](../README.md) · [Phase 0](../../../implementation/phase-0-baseline.md) · [Methodology](../../methodology.md)

**Outcome** — Four cameras recorded without a lost frame and used about 9% of one CPU core, so no resource limit was reached. In a separate synthetic test the recording capacity lock was busy 28–31% of the time at 512 writers and 75–79% at 1,024. That makes it the first shared limit to address, but it is not a measured camera capacity.

## Setup

- Source `6beaaddc` plus the uncommitted Phase 0 diagnostics. Release build (`-O3`), no sanitizers, LiteRT off, 1,024-camera ceiling, eight configured slots.
- Docker on WSL2, 12 logical CPUs, 7.6 GiB RAM. Recorder and relay limited to CPUs 0–5, simulator to 6–11. ext4 on a virtual disk, so the storage class is unknown.
- Four simulated cameras, seven profiles. Mains are 1080p25 H.264 at 21 Mbps, 1080p15 HEVC at 1.2 and 2.9 Mbps, and 720p5 H.264 at 3.6 Mbps. Two mains carry AAC.
- Defaults kept: 60 s segments, faststart on, no byte quotas. Logging at INFO. Each run began with an empty catalog.
- Run with [baseline.sh](../../../../../tools/media-review/baseline.sh). Recording runs warmed up for 150 s, then measured 600 s and ten rotations per camera.

## Runs

| Condition | LightNVR CPU | go2rtc CPU | LightNVR RSS | Threads | Descriptors |
|---|---:|---:|---:|---:|---:|
| Idle, no cameras | 0.6% | 0.0% | 81 MB | 29 | 18 |
| Ingest only | 3.2% | 3.8% | 147 MB | 36 | 25 |
| Record, first run | 5.3% | 4.1% | 216 MB | 44 | 33 |
| Record, diagnostics off | 5.2% | 4.0% | 213 MB | 44 | 33 |
| Record with 64 relay viewers | 5.2% | 6.6% | 216 MB | 44 | 33 |
| Record, second run | 5.1% | 3.9% | 214 MB | 44 | 33 |

CPU is a percentage of one core. RSS moved by less than 1 MB during each ten-minute window. That is too short to rule out a slow leak.

**Continuity** — Every recorded picture was matched to its source by payload hash. Apart from the planned restart, the four recording runs had no missing, repeated or unknown pictures and no catalog gaps. The first two and last two files per camera decoded without errors. The checker was first shown to catch dropped, skipped and repeated pictures.

**Restart** — Clean stop took 3.8 s. New recordings began 9.6 s after launch. Each camera lost 12 to 13 s of footage.

## Where the time goes

| Measurement | Record, first run | With 64 viewers |
|---|---:|---:|
| Capacity checks per second, all cameras | 154 | 154 |
| Lock busy | 0.28% | 0.29% |
| Lock wait for a packet, p99 / longest | 0.8 µs / 0.3 ms | 0.8 µs / 0.5 ms |
| Recorder queue age, p99 / longest | 0.9 ms / 0.29 s | 1.6 ms / 0.23 s |
| Queue overflows | 0 | 0 |
| Segment close, median / longest | 42 ms / 324 ms | 42 ms / 258 ms |
| Relay inventory size | 13.3 KB | 59 KB |
| Relay sweep, median | 6.3 ms | 12.6 ms |

- Longest values cover the whole process life, including startup.
- About 3.6 MB/s of media became 7.3 MB/s of file writes plus 2.2 MB/s read back from disk. That fits the faststart rewrite, though faststart off was not run for comparison.
- The relay monitor downloads the whole inventory once per camera per sweep, as the audit predicted. Inventory size grows with viewers as well as cameras. These runs made about ten inventory requests per 30 s. Four came from the sweep. The rest were not attributed, and readiness checks are the likely source.
- All 224 recording rows lacked codec and dimensions, matching the audit.

## Capacity lock scaling

[admission.c](../../../../../tools/media-review/admission.c) runs the real capacity check from many threads at 25 checks per second each, with no cameras, muxing or payload writes. Three runs of 3 s per size.

| Writers | Lock busy | Mean hold | Mean wait | p99 wait |
|---:|---:|---:|---:|---:|
| 4 | 0.3% | 28–34 µs | 1 µs | under 0.01 ms |
| 64 | 2% | 12–13 µs | 1 µs or less | under 0.01 ms |
| 256 | 8–9% | 13 µs | 1–7 µs | 0.04–0.06 ms |
| 512 | 28–31% | 22–24 µs | 0.07–0.24 ms | 2–8 ms |
| 768 | 51–60% | 27–31 µs | 0.4–1.0 ms | 10–25 ms |
| 1,024 | 75–79% | 30–31 µs | 4–7 ms | 59–84 ms |

- From 64 writers up, filesystem calls stay near 5–8 µs per check and policy queries are 4–5% of the hold at 1,024. The walk over other active recordings is the remaining work that grows with writers.
- The real fixture made about 38 checks per second per camera including audio, so 25 is optimistic. Quotas, slow disks and a populated catalog were not exercised and would add time under the lock.
- At 1,024 writers 3–6% of checks finished more than one frame late. The container's default 1,024-descriptor limit also stopped this size from starting until raised.

## Diagnostics overhead

Recording CPU was 5.2% with diagnostics off and 5.1–5.3% with them on, which is within run-to-run variation. In a tight loop a check cost 2.4 µs off and 2.6 µs on. Memory is fixed, about 50 KB. Roll back by leaving `LIGHTNVR_MEDIA_DIAGNOSTICS` unset.

## Not established

- Capacity beyond four real cameras, HDD versus SSD, faststart off, and behaviour with a large catalog or quotas.
- 64 browser tiles. The viewers only pulled compressed streams from the relay on the same host.
- Fault recovery other than a clean restart, and memory over hours.

## Files

The JSON files are the per-run summaries. Five-second samples and probe output stay in the local `oneberry-bench_build` volume.
