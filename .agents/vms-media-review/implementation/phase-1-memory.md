# Phase 1 — Bound memory and define ownership

[Roadmap](roadmap.md) · [Design](../architecture/memory-management.md) · [Measurement plan](../benchmarks/methodology.md)

**Complete, 24 December 2026.** [Results](../benchmarks/results/phase-1-2026-12-24.md). Depends on [0 · Establish the baseline](phase-0-baseline.md). The [ownership map](phase-1-ownership.md) covers existing allocations, references and the defects fixed.

**Starting points** — [Subscriptions](../../../src/video/profile_subscription.c), [recording input](../../../src/video/recording_input.c), [reader registry](../../../src/video/profile_reader.c).

## Implementation and verification

- [x] Define context generations, ownership transfer, cancellation, checked sizes and budget accounting. Introduce reusable blocks only where measurements support them.
- [x] Stress repeated start/stop, unsubscribe while publishing, privacy changes, allocation failures, stale callbacks, queue overflow and shutdown. Extend [reader tests](../../../tests/unit/test_profile_reader.c).
- [x] Use sanitizer and race builds separately. Check high-water marks, live object counts, outstanding pins and pool capacity after teardown.
- [x] Record build, workload, regression results and unresolved risks in the [results log](../benchmarks/results/README.md).

## Acceptance

No detected invalid access, leak or double release. Queues remain within limits and optional readers cannot exhaust recording reserves.

## Rollback

Restore the previous allocator and queue implementation as one compatible unit after draining references.

Next phase — [2 · Reduce shared recording contention](phase-2-contention.md)
