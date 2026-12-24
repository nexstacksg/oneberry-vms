# Storage capacity and scheduling

[Architecture](overview.md) · [Memory contract](memory-management.md) · [Phase 4](../implementation/phase-4-storage.md)

[Packet admission](../../../src/video/recording_file.c) currently reaches [capacity accounting](../../../src/storage/recording_capacity.c) under a shared lock. Keep [placement policy](../../../src/storage/storage_placement.c), camera and server quotas, emergency reserves, free-space floors, mount identity guards and recovery fairness.

## Admission

1. Resolve eligible target and physical contention group. Account for multiple paths on the same device and document unknown RAID mappings.
2. Reserve expected segment growth plus trailer space against maintained camera, server and device totals. Count written and outstanding bytes separately. Offset rewrites cannot be charged as new file growth.
3. Check remaining allowance and current policy generation locally per packet. Extend before exceeding it. Invalidate on policy change, failed probe or expired capacity snapshot. Revalidate device identity before opening and at recovery. Deny safely on stale state.
4. Reconcile reservations, actual file sizes, external disk use, deletion and catalog corrections. Avoid archive scans or blocking I/O while holding a process-wide lock. Account for external writers even with no VMS byte quota.

## Device work

Queue immutable ranges with file generation, sequence, offset, length, deadline and owned reference. Bound queued bytes, task count, age and in-flight work per device. Preserve per-file ordering, allow fair progress across cameras and isolate a slow device. Evaluate modest concurrency on HDD and higher concurrency on SSD with measured latency.

Flush when size, age, rotation or shutdown requires it. Handle partial writes, interruptions, cancellation and stale completions. Keep separate contiguous readable and synced offsets. Never publish past an earlier failed write. Close waits for ordered data, required seeks or trailer updates, error reporting and sync. A queue acknowledgement alone cannot satisfy FFmpeg's synchronous seek or readback requirements. Retain a synchronous adapter until equivalence is tested.

## Priority under pressure

Protect recording writes, finalisation deadlines and emergency space recovery. Then serve interactive seeks, ordinary playback, speculative read-ahead, exports and deferrable maintenance. Use fairness and deadlines to prevent starvation. Reduce optional work early. If storage cannot keep up, report pressure and exact loss, honour policy fallback and protect unrelated devices.

Measure queue age, throughput, logical and device I/O, sync time, per-camera progress and failed write attribution. Compare application scheduling with the existing Linux buffered I/O path before committing to additional workers or asynchronous APIs.
