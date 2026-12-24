# Phase 7 — Improve recovery and concurrency

[Roadmap](roadmap.md) · [Design](../architecture/recovery-and-integrity.md) · [Measurement plan](../benchmarks/methodology.md)

**Pending.** Depends on [6 · Unify recent and historical playback](phase-6-playback.md). Use the integrated pipeline to identify remaining bottlenecks.

**Starting points** — [Supervisor](../../../src/video/mp4_recording_core.c), [startup batches](../../../src/core/main.c), [reader lifecycle](../../../src/video/profile_reader.c).

## Implementation and verification

- [ ] Evaluate shared supervision, bounded ready-context workers, restart pacing and workload priorities individually. Prototype asynchronous device APIs only for a demonstrated limit.
- [ ] Restart all cameras, flap one source, stall one disk, interrupt the relay and run concurrent playback and exports. Measure last-camera recovery and starvation.
- [ ] Count blocked tasks, stacks, abandoned contexts and stale completion references. Race-test ownership transfer and shutdown.
- [ ] Record build, workload, regression results and unresolved risks in the [results log](../benchmarks/results/README.md).

## Acceptance

Adopt only changes that improve measured recovery or resource cost without harming independent camera progress.

## Rollback

Revert scheduling policies one at a time after draining work. Preserve stable writer and file formats.

Next phase — [8 · Establish single-server capacity](phase-8-validation.md)
