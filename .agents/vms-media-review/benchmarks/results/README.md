# Run records

[Methodology](../methodology.md) · [Decisions](../../decisions/README.md)

- [Phase 0 baseline, 24 December 2026](phase-0-2026-12-24/README.md) — four cameras, no lost frames, capacity lock scaling.
- [Phase 1, 24 December 2026](phase-1-2026-12-24.md) — memory limits and ownership fixes.
- [Phase 2, 24 December 2026](phase-2-2026-12-24.md) — capacity lock, relay inventory and track metadata.
- [Phase 3, 24 December 2026](phase-3-2026-12-24.md) — fragmented recording, crash recovery and format comparison.
- [Phase 4, 24 December 2026](phase-4-2026-12-24.md) — direct writes compared with a shared queue.
- [Phase 5, 24 December 2026](phase-5-2026-12-24.md) — recording lookup in a 30-day archive.
- [Phase 6, 24 December 2026](phase-6-2026-12-24.md) — playing a file while it is recorded.
- [Phase 7, 24 December 2026](phase-7-2026-12-24.md) — recovery after camera, relay and recorder faults.
- [Phase 8, 24 December 2026](phase-8-2026-12-24.md) — how many cameras one server can record.

The [audit](../../audit.md) contains earlier post-recording observations. No standalone mux result establishes end-to-end throughput.

Create a directory per run with a short summary and sanitized samples. Record the following.

- Run identifier, phase, commit, exact commands, configuration changes, environment and control.
- Hypothesis, acceptance threshold, duration, sample count, repetitions, warmup and cache state.
- Workload, client mix, source validation, device layout and catalog size.
- Observations, units, distributions, missing samples, frame-level evidence and memory after drain.
- Failure timeline, confounding factors, highest passing load and first failed condition if reached.
- Decision, rollback verification, links to regression tests and open questions.

Keep raw footage, credentials, private endpoints, host paths and identifying data out of the repository.
