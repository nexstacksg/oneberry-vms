# Phase 1 — Buffer and context ownership today

[Phase 1](phase-1-memory.md) · [Memory contract](../architecture/memory-management.md)

Source reading at `6beaaddc` plus the uncommitted Phase 0 diagnostics. The three defects below have since been reproduced and fixed. The tables describe the tree as it was read.

## Packet path

| Holder | Owner and release | Bound today |
|---|---|---|
| Demuxer packet | Profile worker. Unreferenced after publishing, [profile_input.c](../../../src/video/profile_input.c#L151) | One packet, plus FFmpeg internals |
| Subscription queue | The subscriber owns the handle, the reader only links to it. Each node holds a cloned reference, [profile_subscription.c](../../../src/video/profile_subscription.c#L177) | 16 MiB and 5 s per recorder, [set here](../../../src/video/mp4_writer_thread.c#L381). No packet count or process-wide limit |
| Boundary keyframe | Writer thread, carried in `segment_info` between files | One packet, outside the queue's byte count |
| Muxer interleaving | FFmpeg, inside `av_interleaved_write_frame` | FFmpeg default delay. The recorder sets no `max_interleave_delta` and does not count these bytes |
| MP4 sample tables | FFmpeg, until the trailer | Grows with samples per file |
| Write buffer | [recording_file.c](../../../src/video/recording_file.c) | 32 KiB per open file |
| Detection prebuffer | [packet_buffer.c](../../../src/video/packet_buffer.c) slot per stream | Time window and slot count. No byte limit, see defect 3 |

Queue bytes count `packet->size` only. Nodes, packet structs, side data and any spare capacity in the underlying buffer are not charged. Clones share payload, so two subscribers to one reader each charge the same physical bytes.

## Contexts and threads

| Object | Created and freed by | Stop behaviour |
|---|---|---|
| Profile reader | `profile_reconcile` / `retire` | Joined while holding the registry lock, so one slow exit delays lookups for every camera |
| Subscription | Writer thread, `release_profile` | Reader removal closes it, the writer frees it later. Safe in either order |
| Writer thread context | `mp4_writer_start_recording_thread` / `mp4_writer_stop_recording_thread` | Waits 10 s, then waits without limit. Never detached |
| Recording context | `start_mp4_recording*` / stop, reap or cleanup | 15 s timed join, then detached and deliberately leaked |

Generations already exist for input sessions: every description, packet and gap carries one and the recorder rejects a mismatch. Recording contexts, writers and prebuffer slots have none.

## Defects to fix or disprove first

1. **Fixed: a late exit was reported as a timeout.** If a recorder exited during the timed join's extra one-second wait, `pthread_join_with_timeout` had already joined it but still returned `ETIMEDOUT`. The stop and cleanup paths then detached a joined thread, and the restart path joined it again, both undefined. [test_thread_utils](../../../tests/unit/test_thread_utils.c) reproduced this under AddressSanitizer. The function now uses `pthread_timedjoin_np`, so a reported timeout always leaves the thread joinable. The limit is now exactly 15 s rather than up to 16 s.
2. **Fixed: the writer could be read while it was being freed.** Status checks looked a writer up under a lock, dropped the lock and then used it. Four cases in [test_recording_writer_lifetime](../../../tests/unit/test_recording_writer_lifetime.c) failed first, two of them as use-after-free from ordinary status checks. Readers now borrow a counted reference and never hold the contexts lock while waiting for an RTSP reader to stop. Shutdown stops each recorder and lets it close its own file.
3. **Fixed: the prebuffer pool limit was not enforced.** [media_memory.c](../../../src/video/media_memory.c) now charges every prebuffered packet. The old figure assumed 0.1 bits per pixel, about a quarter of the rate of the 21 Mbps test camera, so enforcing it would have cut pre-roll. The ceiling follows available memory instead.

Also fixed: a recorder that outlives its 15 s stop keeps its slot, so a second one cannot start beside it. A failed disk prebuffer directory no longer leaves an active slot with a destroyed mutex.

## Limits now

| Holder | Limit |
|---|---|
| One recorder queue | 16 MiB and 5 s, unchanged |
| All recorder queues | A quarter of host or container memory, including queue nodes. At the ceiling a queue under 1 MiB still gets its packets, so a stalled one cannot starve the rest |
| All detection prebuffers | A separate quarter. At the ceiling a camera drops its own oldest pre-roll |

Usage, peak and packet counts appear as `lightnvr_media_memory_*` when `LIGHTNVR_MEDIA_DIAGNOSTICS=1`.

## Not covered

- Shared payloads are charged once per holder, so the totals can exceed physical memory in use. Packet side data and FFmpeg interleaving are not charged.
- Allocation failure is handled in code but not injected in tests.
- Pooled blocks were not added. Phase 0 showed no allocation cost worth pooling.
