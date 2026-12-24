# Recording and playback engine, report for review

[Review home](README.md) · [Results](benchmarks/results/README.md) · [Decisions](decisions/README.md)

24 December 2026. Branch `v1-changes`, 17 commits from `df3d6360` up to the one that adds this report. Nothing is pushed.

## Conclusions

1. **Capacity** — On the test machine, 128 cameras at 7.2 Mbit/s recorded without unplanned gaps in every run, using the new fragmented files. 192 cameras passed one valid run and failed another. The disk gave out first, with CPU to spare.
2. **Format** — The normal format lost footage from 64 cameras under viewing load, because it rewrites every file at the end of each minute. Fragmented files avoid that, survive a crash and can be played while recording. They are off by default.
3. **Faults** — A 5 s camera dropout costs 10 to 13 s of footage, before 33 to 35 s.
4. **Response** — With 128 cameras and heavy use, a seek takes 14 ms at the median, before 757 ms.
5. **Not proven** — Everything ran on simulated cameras and a virtual disk. No real hard disk, real camera or power cut was tested. Treat the capacity as a planning figure for this machine, not a promise.

## Changes by phase

| Phase | What changed | Why | Commit | Results |
|---|---|---|---|---|
| 0 | Optional timings and a benchmark that compares recorded pictures with the source | To measure before changing anything | `df3d6360` | [Phase 0](benchmarks/results/phase-0-2026-12-24/README.md) |
| 1 | Thread stop fixed | A stop that timed out could join a thread twice, and the camera might not restart | `077c02c8` | [Phase 1](benchmarks/results/phase-1-2026-12-24.md) |
| 1 | Writers kept alive for status readers | A closing file could be freed while another thread read it, a crash risk | `03a38d40` | |
| 1 | Limits on video held in memory, for all cameras together | The old limit was stored and never applied | `9f2370fb` | |
| 2 | Space check without a shared lock, one relay query per sweep, codec and size saved | At 1,024 synthetic writers the lock was busy nearly all the time. Now at most 0.1% | `9b18ecb1` | [Phase 2](benchmarks/results/phase-2-2026-12-24.md) |
| 3 | Input no longer flushed when a file closes | HTTP-like sources lost a few pictures per file. RTSP was not affected | `bdab9964` | [Phase 3](benchmarks/results/phase-3-2026-12-24.md) |
| 3 | File order at a minute boundary | A file could be listed as ending before it began | `924da5aa` | |
| 3 | Fragmented files, off by default | A crash used to lose the whole open file | `78cec99e` | |
| 4 | No change to the recorder | A shared write queue was no faster, and slower on a strained disk | `8585e343` | [Phase 4](benchmarks/results/phase-4-2026-12-24.md) |
| 5 | Timeline lookups use the existing index | The last hour of one camera took 236 ms in a 30-day archive. Now 8 ms | `7ba1dc85` | [Phase 5](benchmarks/results/phase-5-2026-12-24.md) |
| 6 | Play a recording while it is written | Footage was only viewable after its file closed. Needs fragmented files | `7f666c4e` | [Phase 6](benchmarks/results/phase-6-2026-12-24.md) |
| 7 | Shorter waits after camera, relay and server faults | Four waits were longer than needed | `31d0c292` | [Phase 7](benchmarks/results/phase-7-2026-12-24.md) |
| 8 | First file ends on time | It could end up to 7 s late when a camera was slow to answer | `a43de47a` | [Phase 8](benchmarks/results/phase-8-2026-12-24.md) |
| 8 | Database connections reused | Each request opened up to three to check the login | `b79c3581` | |
| 8 | Relay no longer ends while cameras are added | go2rtc read its stream list without a lock | `db74870f` | |

`33048765` only corrects a test. No database migration was added.

## Behaviour that changes without a setting

These apply as soon as the branch is deployed. Everything else about fragmented files and playing open recordings needs `mp4_fragmented = true`.

- A silent TCP camera is reconnected after 8 s instead of 30 s, unless its URL sets a timeout.
- A camera clock that jumps by more than 2 s ends the current file and starts another.
- 48 recordings start together after a restart, before 8.
- Recorder queues and detection prebuffers have server-wide memory limits. A recorder over the limit drops video and logs a gap.
- Up to eight read-only database connections stay open.
- The relay changes need rebuilt images.

## What to challenge

Ordered by how much it could matter.

1. **Is the capacity figure good enough?** 128 cameras rests on three runs of 1.5 to 3 minutes at full bitrate, and the disk was virtual and shared with the host. Only 8 of the 128 cameras had their pictures read back. The rest were judged by the catalog.
2. **Are 5 s of buffering enough?** At 192 cameras a 20 s disk slowdown lost footage although recorder queues used only 0.6 of the 2.0 GB allowed. A longer buffer would ride out more, at the cost of memory. We did not try it.
3. **Could an 8 s relay timeout hurt?** A real camera that pauses for longer than that, or sends very few pictures, would now reconnect needlessly. Only simulated cameras were used.
4. **Could the 2 s clock rule split files?** A camera that corrects its clock often would produce more and shorter files. The relay already repairs most such clocks.
5. **Is reusing database connections safe everywhere?** Many parts of the server share this helper. The full suite passes, but it was changed late and has had the least running time.
6. **Was the relay fault the one we saw?** The defect is proven by a test. The log of the failed run was not kept, so that it caused that run is likely, not certain.
7. **Should fragmented files be the default?** The results favour it. It depends on a feature that arrived in FFmpeg 7.1, where we already found and worked around one fault that dropped media. Older versions fall back to the normal format.
8. **Is pausing at the size limit what you want?** When `max_size` is reached, recording stops and nothing old is deleted. This is existing, documented behaviour. In the test with a small limit all four cameras stopped within five minutes.
9. **Memory** — 12 to 16 MB per camera. 256 cameras used 4.2 GB, so a small device holds far fewer than the disk would allow.

## How it was tested

- **Recorded pictures** — Each picture was matched to its source by a hash, so a missing or repeated one is counted. The checker was first shown to notice both.
- **Test suite** — 241 tests with memory and overflow checks. None failed at the end, and 2 object detection tests were skipped. Failures on the way are listed per phase.
- **Threads** — Changed parts ran under ThreadSanitizer. This covers those tests, not the whole server. One older warning in `db_transaction.c` remains.
- **Web** — 304 unit tests passed. 14 need a browser driver that is missing here. 5 daylight-saving tests fail in the container's time zone and pass in another.
- **Browser** — Chromium only, 80 seconds.
- **Endurance** — 20 minutes with 128 low-bitrate cameras, viewers and look-backs. No gaps, and memory levelled off. See [Phase 8](benchmarks/results/phase-8-2026-12-24.md#endurance).

**Test errors we made** — A build ran during the first 256-camera run, so only the second counts fully. In Phase 7 a test exceeded its time limit in the suite and was only rerun by hand. The limit is corrected. The 512-camera run overloaded the test machine and says nothing about the server.

## Before release

1. Run [capacity.sh](../../tools/media-review/capacity.sh) on the disk that will be used, for hours.
2. Connect real cameras of each model, including slow and unstable ones.
3. Cut the power while recording, with both formats.
4. Try playback in Safari and Firefox, and over a slow network.
5. Then decide on the default format.

## Rollback

Each commit can be reverted without converting data, but some overlap in the same files, so revert the newest first. The three Phase 1 commits belong together. For the format alone, set `mp4_fragmented = false`. Existing files stay playable either way.
