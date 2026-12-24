# Phase 5 — Index recordings and persist metadata

[Roadmap](roadmap.md) · [Design](../architecture/recording-index.md) · [Measurement plan](../benchmarks/methodology.md)

**Done, 24 December 2026.** [Results](../benchmarks/results/phase-5-2026-12-24.md). Depended on [4 · Coordinate storage writes](phase-4-storage.md). Use verified fragment offsets and ordered write progress.

**Starting points** — [Recording metadata](../../../src/video/mp4_writer_thread.c), [timeline query](../../../src/web/api_handlers_timeline.c), [migrations](../../../db/migrations).

## Implementation and verification

- [x] *Existing index used. No stored seek entries or batching.* Implement generation-safe camera lookup, interval search and compact random access entries. Benchmark index layouts. Add bounded transactional updates and idempotent reconciliation.
- [x] Test legacy upgrade, overlapping intervals, backward clocks, damaged entries, deletion during seeks, catalog lag and repeated recovery. Compare query plans with a 30-day catalog.
- [x] *In-memory index only.* Bound caches, BLOB lengths and transaction batches. Validate every offset and guard concurrent eviction.
- [x] Record build, workload, regression results and unresolved risks in the [results log](../benchmarks/results/README.md).

## Acceptance

Seek results match independent decode and never cross cameras or gaps. Rebuilt indexes agree with valid media. Document measured lookup cost.

## Rollback

Disable new lookup and batch paths. Preserve compatible metadata and readers. Verify rollback on a copied catalog.

Next phase — [6 · Unify recent and historical playback](phase-6-playback.md)
