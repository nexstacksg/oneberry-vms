# Engineering decisions

[Architecture](../architecture/overview.md) · [Roadmap](../implementation/roadmap.md)

## Agreed direction

Preserve shared compressed ingest, isolate per-camera media state, budget memory globally and locally, coordinate shared storage and generate playback information during recording. Support existing archives and authorised playback across recent and persisted media. Treat recording integrity, bounded memory and safe ownership as release criteria.

## Pending decisions

| Question | Evidence needed | Phase |
|---|---|---|
| Should fragmented MP4 become the default? | Power-cut test, real cameras and more browsers | 8 |
| Which fragment, file and batch sizes, maximum age and sync policy? | HDD/SSD workload and durability comparisons across bitrates | 3–4 |
| How should indexes be persisted? | Native metadata versus compact index size, query latency, reconstruction and migration | 5 |
| Which recent playback delivery path works across clients? | RAM handoff tests, codec matrix, permission revocation and display timing | 6 |
| Should we consolidate writers or adopt asynchronous I/O? | Measured contention, fairness, memory and error handling versus independent writers | 7 |
| What can one server sustain? | Repeatable release endurance and failure results per hardware and workload | 8 |

## Decisions

### 24 December 2026 — Check recording capacity without a lock

**Status** — Adopted.

- **Options** — Keep the locked check, split the lock per camera, or let a writer check its own reservation and take the lock only to extend it.
- **Chosen** — The third. Totals are maintained as files open, grow and close. Archive scans run on a read snapshot outside the lock.
- **Evidence** — [Phase 2 results](../benchmarks/results/phase-2-2026-12-24.md). Lock use at 1,024 writers fell from 95–103% to at most 0.1%.
- **Safety** — A writer cannot pass its reservation. Free space and the volume are still probed before every write. Quotas are checked when the reservation is extended, when a limit changes and once a second.
- **Compatibility** — No change to files, settings or the catalog.
- **Rollback** — Revert the commit.
- **Revisit** — If a quota is ever exceeded by more than the outstanding reservations.

### 24 December 2026 — One relay inventory per sweep

**Status** — Adopted.

- **Options** — One request per camera, or one shared request with a recheck before acting.
- **Chosen** — The shared request. A camera that looks missing or stuck is checked again if the inventory is more than one second old. A failed request means unknown, never missing.
- **Evidence** — [Phase 2 results](../benchmarks/results/phase-2-2026-12-24.md) and the [relay tests](../../../tests/unit/test_go2rtc_stream_activity.c).
- **Safety** — A failed or oversized answer cannot trigger a repair. The answer is limited to 64 MiB.
- **Rollback** — Revert the commit.
- **Revisit** — If the relay offers a cheaper change feed.

### 24 December 2026 — Offer fragmented recording, off by default

**Status** — Adopted as an experimental setting.

- **Options** — Keep normal MP4 only, write plain fragmented MP4, or use FFmpeg's hybrid format, which is fragmented while open and an ordinary MP4 once closed.
- **Chosen** — The hybrid format. Fragments of about 1 s with limits of 4 s and 4 MiB, and a sync at least every 5 s.
- **Evidence** — [Phase 3 results](../benchmarks/results/phase-3-2026-12-24.md). Disk writes fell by about 40% against faststart, with nothing read back. A crash kept the open file.
- **Safety** — Recovery only shortens an interrupted file to its last whole fragment. It never touches a finished file or one that a recorder has open. A failed sync ends the file and starts another.
- **Compatibility** — Finished files are ordinary MP4s with the index at the end. FFmpeg older than 7.1 keeps the normal format.
- **Rollback** — Set `mp4_fragmented = false`.
- **Revisit** — Make it the default after a power-cut test, a trial with real cameras and playback checks in the supported browsers.

## Recording a decision

Use one dated entry per decision. Capture status, options, assumptions, evidence links, safety implications, compatibility, selected approach, rollback and conditions for revisiting it. Mark superseded decisions and link replacements. Never silently convert an experimental value into a production default.
