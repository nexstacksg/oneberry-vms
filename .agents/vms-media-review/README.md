# Oneberry recording and playback engine

**Design direction agreed. [Phase 0 results](benchmarks/results/phase-0-2026-12-24/README.md) and [Phase 1](benchmarks/results/phase-1-2026-12-24.md) are done, and so are [Phase 2](benchmarks/results/phase-2-2026-12-24.md), [Phase 3](benchmarks/results/phase-3-2026-12-24.md), [Phase 4](benchmarks/results/phase-4-2026-12-24.md), [Phase 5](benchmarks/results/phase-5-2026-12-24.md), [Phase 6](benchmarks/results/phase-6-2026-12-24.md), [Phase 7](benchmarks/results/phase-7-2026-12-24.md) and [Phase 8](benchmarks/results/phase-8-2026-12-24.md). All phases are complete.** The [source review](findings.md) and [single-server audit](audit.md) describe the existing system at `a8b7f627`. The design below describes proposed changes. The four-camera dev sample and isolated mux tests cannot establish capacity.

## Start here

Reviewers can start with the [report](report.md).

1. Read the [architecture](architecture/overview.md), [memory contract](architecture/memory-management.md) and [phase gates](implementation/roadmap.md). Check the working revision against the audited paths.
2. See [what is still untested](benchmarks/results/phase-8-2026-12-24.md#not-tested) before relying on the capacity numbers. Buffer owners and limits are in the [ownership map](implementation/phase-1-ownership.md). For new measurements use the [environment checklist](benchmarks/environment.md) and [measurement plan](benchmarks/methodology.md). Compare against the Phase 0 baseline.
3. Save sanitized [results](benchmarks/results/README.md), record [decisions](decisions/README.md) and update the phase status here. Leave rollback instructions for each change.

## Progress

- [x] Trace existing media paths and audit single-server risks.
- [x] Agree on the design direction and implementation sequence.
- [x] [0 · Establish the baseline](implementation/phase-0-baseline.md)
- [x] [1 · Bound memory and define ownership](implementation/phase-1-memory.md)
- [x] [2 · Reduce recording contention](implementation/phase-2-contention.md)
- [x] [3 · Prototype progressive recording](implementation/phase-3-recording.md)
- [x] [4 · Coordinate storage writes](implementation/phase-4-storage.md)
- [x] [5 · Index recordings and persist metadata](implementation/phase-5-indexing.md)
- [x] [6 · Unify playback](implementation/phase-6-playback.md)
- [x] [7 · Improve recovery and concurrency](implementation/phase-7-concurrency.md)
- [x] [8 · Establish sustainable server capacity](implementation/phase-8-validation.md)

## Scope

Optimise a single CPU-only server with local HDD or SSD. Preserve existing recordings, permissions, privacy, schedules, live ingest and export compatibility. Measure the impact of a 64-tile viewer. The current full build caps camera configuration at 1,024. Report any ceiling encountered and avoid extrapolating beyond tested loads.

Detection redesign, backup, edge backfill, distributed servers, live protocol changes and new export formats are deferred. The [original investigation plan](benchmarks/earlier-test-plan.md) retains the broader test ideas. The phase roadmap governs this work.
