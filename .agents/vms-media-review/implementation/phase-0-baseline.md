# Phase 0 — Establish the baseline

[Roadmap](roadmap.md) · [Design](../architecture/overview.md) · [Measurement plan](../benchmarks/methodology.md)

**Complete, 24 December 2026.** [Results](../benchmarks/results/phase-0-2026-12-24/README.md). Use the audited implementation and isolated test storage. Record the exact release build and effective settings.

**Starting points** — [Audit](../audit.md), [capacity](../../../src/storage/recording_capacity.c), [monitor](../../../src/video/go2rtc/go2rtc_integration.c), [writer](../../../src/video/mp4_writer_thread.c).

## Implementation and verification

- [x] Collect aggregate diagnostics for admission lock waits and holds, relay requests and bytes per sweep, queue age and rotation. Validate overhead with diagnostics disabled.
- [x] Reproduce the four-camera profile mix. Check shared input, write freshness, missing codec and dimensions, source frame continuity and clean restart. Compare idle, ingest, record and record with a viewer.
- [x] Bound sampling and log volume. Measure RSS, queue bytes, stack reservations and process limits separately. Keep sanitizer timing out of release results.
- [x] Record build, workload, regression results and unresolved risks in the [results log](../benchmarks/results/README.md).

## Acceptance

Preserve raw observations, repeated controls and independent frame checks. Identify the first limiting resource or document uncertainty.

## Rollback

Disable diagnostics and restore isolated settings. Keep the evidence.

Next phase — [1 · Bound memory and define ownership](phase-1-memory.md)
