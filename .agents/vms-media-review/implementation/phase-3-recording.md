# Phase 3 — Prototype progressive MP4

[Roadmap](roadmap.md) · [Design](../architecture/recording-format.md) · [Measurement plan](../benchmarks/methodology.md)

**Done, 24 December 2026.** [Results](../benchmarks/results/phase-3-2026-12-24.md). Depended on [2 · Reduce shared recording contention](phase-2-contention.md). Use isolated output and preserve the conventional writer.

**Starting points** — [Muxer](../../../src/video/mp4_segment_recorder.c), [timing](../../../src/video/recording_input.c), [metadata creation](../../../src/video/mp4_writer_thread.c).

## Implementation and verification

- [x] Introduce a selectable fragmented writer with explicit track generations and sealed ranges. Generate basic in-memory seek entries for testing. Compare rotation offsets and durations independently.
- [x] Decode H.264, HEVC, AAC and video-only captures across boundaries. Include long GOP, reordered frames, codec change, interrupted writes, recovery, seeking and original downloads.
- [x] Cap incomplete fragments and muxer growth. Exercise missing random access points, corrupt lengths and failed trailer writes.
- [x] Record build, workload, regression results and unresolved risks in the [results log](../benchmarks/results/README.md).

## Acceptance

Independent decode matches source timing and sequence. Existing files remain readable. Document any browser or export restrictions before proceeding.

## Rollback

Route new captures to the conventional writer at a safe boundary. Retain test media and its compatible reader.

Next phase — [4 · Coordinate storage writes](phase-4-storage.md)
