# Phase 2 — Reduce shared recording contention

[Roadmap](roadmap.md) · [Design](../architecture/storage-scheduler.md) · [Measurement plan](../benchmarks/methodology.md)

**Done, 24 December 2026.** [Results](../benchmarks/results/phase-2-2026-12-24.md). Depended on [1 · Bound memory and define ownership](phase-1-memory.md). Keep the conventional writer and baseline media timings.

**Starting points** — [Capacity checks](../../../src/storage/recording_capacity.c), [file admission](../../../src/video/recording_file.c), [relay sweep](../../../src/video/go2rtc/go2rtc_integration.c).

## Implementation and verification

- [x] Replace repeated claim scans with maintained reservation totals. Cache and invalidate policy safely. Move slow probes outside shared locks. Separately test one indexed relay inventory per sweep with rechecks before repair. Populate missing track metadata.
- [x] Extend [capacity tests](../../../tests/unit/test_recording_capacity.c) for concurrent extensions, quota changes, stale volumes, low space, failed writes and reopen. Test failed relay queries versus missing aliases and resolution changes.
- [x] Bound policy snapshots and inventory size. Retire old generations only when readers release them.
- [x] Record build, workload, regression results and unresolved risks in the [results log](../benchmarks/results/README.md).

## Acceptance

Demonstrate lower measured contention or inventory work under the same load, accurate quotas and no new gaps or false relay repairs.

## Rollback

Revert individual optimisations independently. Reconcile open reservations before switching accounting paths.

Next phase — [3 · Prototype progressive MP4](phase-3-recording.md)
