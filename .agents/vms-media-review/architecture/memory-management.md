# Memory safety and efficiency

[Architecture](overview.md) · [Phase 1](../implementation/phase-1-memory.md)

**Every allocation needs an owner, a bound and a release path.** Protect recording capacity when optional playback, preloading or export work competes for memory.

## Budget model

Set a process budget from the effective host and container constraints. Leave room for the OS, page cache, go2rtc, FFmpeg internals, allocator overhead, stacks, database, conversion processes and other services. Track process RSS, cgroup usage and charged buffer bytes separately to avoid double counting. Compare cold start, peak and steady state after churn.

| Allocation | Bound | Release or overload behaviour |
|---|---|---|
| Input references | Per-camera bytes, packet count and oldest age, plus global limit | Release on consume. On overflow invalidate continuity, report loss and resume at a valid keyframe |
| Mux output | Lazy reusable blocks, hard per-camera and shared byte budgets | Return after final reference. Handle oversized GOPs and packets explicitly |
| Pending writes | Bytes, count, age and outstanding operations per device | Reserve room for finalisation. Release after completion or confirmed cancellation |
| Playback pins and read-ahead | Per-session and global retained bytes, deadlines and request count | Cancel stale seeks, reject optional work, disconnect stalled clients safely |
| Catalog and indexes | Bounded batches, cache entries and total bytes | Evict cold unpinned entries and rebuild from persistent data |
| Conversion | Concurrent workers, working set and cache budget | Defer or refuse when recording capacity is threatened |

A 4 Mbps feed supplies about 0.5 MB/s before overhead. One outstanding 4 MB batch plus a second filling batch can approach 8 MB per camera. At 500 cameras that alone approaches 4 GB. A size target cannot bound a backlog. Charge physical blocks once, while tracking every owner's retained bytes against its own limit. Include allocated capacity, block slack, pinned old generations and queue nodes. Avoid preallocating two full buffers per camera.

## Ownership rules

```mermaid
stateDiagram-v2
    [*] --> Free
    Free --> Filling: reserve bytes
    Filling --> Sealed: freeze contents
    Sealed --> InFlight: enqueue with retained reference
    InFlight --> Published: successful range write
    InFlight --> Failed: terminal error
    Failed --> Retired: account for lost media
    Published --> Retired: switch index to disk
    Retired --> Free: last owner releases
```

- Transfer or acquire an explicit reference before handing data to another thread. Match FFmpeg packet references with the correct unref/free operations. Muxed output can require separate storage.
- Readers acquire a pin under the same synchronisation that protects the location lookup. On write success publish the replacement file range atomically, then release the index's RAM reference. Existing pins remain valid until released.
- Never recycle an outstanding I/O buffer on timeout alone. Confirm completion or cancellation. Reject stale callbacks by generation and release their owned resources. Avoid cycles between recording, index and worker objects.
- Validate lengths, offsets, time conversions, multiplication and addition before allocation or copying. Validate every persisted index against actual file bounds. Treat short writes and errors explicitly.
- Stop low-priority allocations before consuming recording reserves. On sustained overload apply a bounded retry policy, expose the affected interval and recover at a decodable boundary. Never hide a gap or disable protection to keep up.
- On removal, shutdown or revocation stop new access first. Cancel optional readers, release handles and pins, reconcile pending work and prevent reuse across cameras until ownership ends. Never expose uninitialised block capacity.

## Evidence required

Exercise allocation failure at each boundary, reader/writer races, late completion, partial writes, repeated start/stop, slow clients, disk stalls and corrupted indexes. Use ASan/UBSan and separate race checking where supported. Verify no invalid access, leaks, double release or lock-order failures. Check that live allocation counts return to baseline after draining, pooled bytes stay bounded and RSS stabilises under repeated load. Record untested paths explicitly.
