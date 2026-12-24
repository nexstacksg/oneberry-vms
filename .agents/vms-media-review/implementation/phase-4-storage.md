# Phase 4 — Coordinate storage writes

[Roadmap](roadmap.md) · [Design](../architecture/storage-scheduler.md) · [Measurement plan](../benchmarks/methodology.md)

**Done, 24 December 2026.** [Results](../benchmarks/results/phase-4-2026-12-24.md). Depended on [3 · Prototype progressive MP4](phase-3-recording.md). Validate ordered synchronous fragmented output before queueing device operations.

**Starting points** — [Write adapter](../../../src/video/recording_file.c), [cache release](../../../src/utils/memory.c), [placement](../../../src/storage/storage_placement.c).

## Implementation and verification

- [x] *Compared and not adopted.* Introduce bounded per-device work, size and age submission, fairness, ordered acknowledgements, explicit sync and isolated finalisation. Benchmark different HDD and SSD settings. *Real disks remain open.*
- [x] Inject short writes, slow and failing disks, quota reduction, late cancellation, full queues and interruption before sync. Verify no early close or out-of-order publication.
- [x] *Not needed without a queue.* Track per-device queued and in-flight bytes plus reader pins. Drain or confirm cancellation before releasing buffers.
- [x] Record build, workload, regression results and unresolved risks in the [results log](../benchmarks/results/README.md).

## Acceptance

Improve measured latency or throughput over synchronous output without weakening durability, integrity, fairness or memory limits. Keep the simpler path if gains are absent.

## Rollback

Stop new submissions, drain or reconcile outstanding work, then return to synchronous I/O.

Next phase — [5 · Index recordings and persist metadata](phase-5-indexing.md)
