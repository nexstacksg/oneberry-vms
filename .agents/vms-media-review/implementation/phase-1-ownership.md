# Phase 1 — Buffer and context ownership today

[Phase 1](phase-1-memory.md) · [Memory contract](../architecture/memory-management.md)

Source reading at `6beaaddc` plus the uncommitted Phase 0 diagnostics. Defect 1 has been reproduced and fixed. The others come from reading only. Line numbers refer to that tree.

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
2. **The writer can be read while it is being freed.** The recorder thread clears `ctx->mp4_writer` and closes the writer [without the contexts lock](../../../src/video/mp4_recording_core.c#L668). `get_mp4_recording_runtime_info` and `claim_start_for_stream` read that pointer under the lock and call into it. `running` is also a plain `int` shared between threads.
3. **The prebuffer pool limit is not enforced.** `total_memory_limit` is only ever assigned. The pool's `current_memory_usage` is subtracted from when a buffer is destroyed but never added to, so it can wrap below zero.

Also worth covering: `stop_mp4_recording` empties the slot before joining, so after a timeout a second recorder for the same camera can start beside the first. A failed disk prebuffer directory leaves an active slot with a destroyed mutex, though only memory mode is used today.

## Existing coverage and gaps

[test_profile_reader](../../../tests/unit/test_profile_reader.c) covers subscriptions, format change, queue limits, cancel during backoff, relay outage, shutdown and missing timestamps. Not covered: unsubscribe racing publish, allocation failure, repeated start and stop of recording contexts, privacy changes while recording, and a global byte limit. There is no ThreadSanitizer build option.

## Proposed order

1. Done: defect 1.
2. Close defects 2 and 3 with focused tests, and add a separate race-checking build.
3. Add counters for live packets, queue bytes and contexts, then a process-wide queue budget. Set the budget from Phase 0 measurements.
4. Consider pooled blocks only if those measurements show allocation cost matters.
