# Recording and playback architecture

[Review home](../README.md) · [Roadmap](../implementation/roadmap.md) · [Decision log](../decisions/README.md)

Keep the shared go2rtc readers. Give each camera its own media state and let shared services coordinate memory, storage and metadata. Preserve ordering per camera and isolate delays between devices. Continuous video stays compressed throughout the normal recording path.

```mermaid
flowchart TB
    G[go2rtc] --> R[Existing profile readers]
    R --> Q[Bounded packet queues]
    Q --> C[Per-camera context and muxer]
    C --> B[Sealed fragments in shared memory]
    C --> I[Active time and keyframe index]
    B --> W[Ordered writes per device]
    A[Capacity and policy manager] --> W
    W --> D[(Local disks)]
    W -->|Completed ranges| I
    I --> M[Bounded metadata writer]
    M --> DB[(SQLite catalog)]
    P[Authorised playback request] --> L[Playback lookup]
    DB --> L
    I --> L
    L -->|Pinned RAM or readable file range| V[Media delivery]
    B --> V
    D --> V
    V --> U[Browser]
    S[Supervisor] -.-> C
    S -.-> W
```

## Design contracts

- [Recording context](recording-engine.md) owns packet order, timing, track generations and the muxer. A context can move between workers only with exclusive ownership.
- [Memory management](memory-management.md) budgets every queue, pool, cache and retained reader. Give recording first claim on resources.
- [Recording format](recording-format.md) separates independently accessible media, write size, file lifetime and durability. Fragmented MP4 is the preferred candidate pending compatibility tests.
- [Storage scheduling](storage-scheduler.md) controls reservations, fair device access and write completion. Storage errors must reach the recorder.
- [Recording index](recording-index.md) maps camera and time to a valid decode point and media location. Persistent state must be recoverable.
- [Playback](playback-engine.md) serves authorised requests through the same timeline across memory, active files and completed archives.
- [Recovery and integrity](recovery-and-integrity.md) distinguish reception, readable media, persistence, completion and viewer progress.

## Release boundaries

Keep legacy MP4 reading available throughout. Prototype new writing on isolated cameras first. Enable operational use only after playback, export, recovery and memory gates pass. A rollback must preserve readers for any new media already created. Keep schema changes additive where possible and test upgrades against a copy of an existing catalog.

## Engineering references

The [audit](../audit.md) maps current code. External design references include [Network Optix buffering](https://support.networkoptix.com/hc/en-us/articles/205501378-How-does-Nx-Witness-manage-storage), [Milestone storage architecture](https://doc.milestonesys.com/wp/pdf/en-US/XProtectStorageArchitectureAndRecommendations_2023-09.pdf) and [Moonfire indexing](https://github.com/scottlamb/moonfire-nvr/blob/master/design/schema.md). Their tuning values and implementations require independent validation here.
