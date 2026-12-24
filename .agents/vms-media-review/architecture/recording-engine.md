# Per-camera recording

[Architecture](overview.md) · [Memory](memory-management.md) · [Recovery](recovery-and-integrity.md)

Today [profile readers](../../../src/video/profile_reader.c) publish packet references through [bounded subscriptions](../../../src/video/profile_subscription.c). The [supervisor](../../../src/video/mp4_recording_core.c) starts a [writer](../../../src/video/mp4_writer_thread.c). Preserve the shared input selection, independent high/low recording profile, schedule, privacy, trigger, timestamp repair and compatible audio paths.

## Proposed lifecycle

1. Resolve camera UUID, recording intent, profile, tracks and storage policy. Allocate a generation identifier so delayed callbacks cannot mutate a replacement camera or restarted session.
2. Reserve capacity and establish a recoverable recording identity before publishing media. Wait for a usable random access point. Measure the wait separately from source availability.
3. One owner at a time advances timestamps, muxes compressed packets and handles permitted audio conversion. Keep FFmpeg state private. Acknowledge discontinuities and begin a new compatible generation after track changes.
4. Seal complete fragments. Publish immutable media references and timing information for authorised recent playback. Hand ordered writes to the selected device. Continue ingestion within the memory budget.
5. Rotate at an eligible keyframe near the camera's assigned offset. Carry the boundary packet exactly once. Start the first file immediately when decodable. Keep previous-file completion separate from the next file's state.
6. Drain writes and confirm the required file, sync and metadata results. Only then mark completion. Handle failure through reconciliation and gap reporting.

## Concurrency

Retain independent writers for the first comparisons. Keep a separate lifetime for camera state, active file and submitted write. A bounded worker pool may later process ready contexts in batches with a fairness limit. Compare queue age, per-camera starvation, context switches, RSS and last-camera recovery before consolidation. Network reads, disk waits and database work must never hold a global camera registry lock.

Shutdown, removal and privacy changes stop new admission, cancel optional work, drain or account for remaining writes and release references exactly once. Respect policy on any pre-existing pending data.
