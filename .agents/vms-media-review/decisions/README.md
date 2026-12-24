# Engineering decisions

[Architecture](../architecture/overview.md) · [Roadmap](../implementation/roadmap.md)

## Agreed direction

Preserve shared compressed ingest, isolate per-camera media state, budget memory globally and locally, coordinate shared storage and generate playback information during recording. Support existing archives and authorised playback across recent and persisted media. Treat recording integrity, bounded memory and safe ownership as release criteria.

## Pending decisions

| Question | Evidence needed | Phase |
|---|---|---|
| Should fragmented MP4 become the default? | Power-cut test, real cameras and more browsers | 8 |
| Do real hard disks need a write queue or other sync settings? | The Phase 4 comparison on real HDDs and SSDs | 8 |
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

### 24 December 2026 — Keep direct writes

**Status** — Adopted. No code change.

- **Options** — Each recorder writes and syncs its own file, a limit on simultaneous syncs, or a shared queue per disk.
- **Chosen** — Direct writes.
- **Evidence** — [Phase 4 results](../benchmarks/results/phase-4-2026-12-24.md). All three were equal at normal load. On a slowed disk the queue nearly tripled the slowest writes.
- **Rollback** — None needed.
- **Revisit** — A real hard disk that cannot keep up.

### 24 December 2026 — Find recordings through the existing camera and time index

**Status** — Adopted.

- **Options** — Rewrite the query, add an index, or store a separate seek index.
- **Chosen** — Rewrite the query, and share one connection per request. Finished files keep their own MP4 index. Open files are indexed in memory.
- **Evidence** — [Phase 5 results](../benchmarks/results/phase-5-2026-12-24.md). The last hour of one camera went from 236 ms to 8 ms in a 30-day archive, with the same rows returned.
- **Migration** — None.
- **Rollback** — Revert the commit.
- **Revisit** — Archives far beyond 30 days, or lookups that are slow on a cold hard disk.

### 24 December 2026 — Play open recordings from the file

**Status** — Adopted. Has an effect only with `mp4_fragmented = true`.

- **Options** — Reload a longer version of the file, feed new pieces to the browser, or serve recent media from memory.
- **Chosen** — Feed new pieces, read from the file.
- **Evidence** — [Phase 6 results](../benchmarks/results/phase-6-2026-12-24.md). No pauses over two file changes, against up to 9.5 s with reloading.
- **Safety** — Only complete fragments are served, and permission is checked on every request.
- **Rollback** — Set `mp4_fragmented = false`.
- **Revisit** — After tests in Safari, Firefox and on slow networks.

### 24 December 2026 — Shorter waits after a fault

**Status** — Adopted.

- **Options** — Tune the existing waits, or replace the per-camera supervisors with a shared one.
- **Chosen** — Tune the waits. Reconnect to a silent TCP camera after 8 s, start 48 recordings at once, and restart a dead relay within a second.
- **Evidence** — [Phase 7 results](../benchmarks/results/phase-7-2026-12-24.md). A 5 s camera dropout now costs 10 to 13 s of footage instead of 33 to 35 s.
- **Safety** — A camera clock that jumps by more than 2 s now ends the file. Limits on repeated relay restarts are unchanged.
- **Rollback** — Revert the commit. `#timeout=30` in a camera URL restores the old relay wait for that camera.
- **Revisit** — If a real camera that sends few pictures reconnects without need.

### 24 December 2026 — Single-server capacity

**Status** — Adopted as a planning figure for this test machine only.

- **Options** — Quote the highest load that ever passed, 192 cameras, or the highest that passed every time.
- **Chosen** — 128 cameras at 7.2 Mbit/s with fragmented files, and half of that for planning.
- **Evidence** — [Phase 8 results](../benchmarks/results/phase-8-2026-12-24.md). The disk gives out first, not the CPU.
- **Default format** — Fragmented files stay opt-in until they are tried with real cameras, a real disk, a power cut, Safari and Firefox. The results favour making them the default after that.
- **Rollback** — Set `mp4_fragmented = false`.
- **Revisit** — After a run on the disk that will be used.

## Recording a decision

Use one dated entry per decision. Capture status, options, assumptions, evidence links, safety implications, compatibility, selected approach, rollback and conditions for revisiting it. Mark superseded decisions and link replacements. Never silently convert an experimental value into a production default.
