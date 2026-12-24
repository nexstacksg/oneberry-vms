# Engineering decisions

[Architecture](../architecture/overview.md) · [Roadmap](../implementation/roadmap.md)

## Agreed direction

Preserve shared compressed ingest, isolate per-camera media state, budget memory globally and locally, coordinate shared storage and generate playback information during recording. Support existing archives and authorised playback across recent and persisted media. Treat recording integrity, bounded memory and safe ownership as release criteria.

## Pending decisions

| Question | Evidence needed | Phase |
|---|---|---|
| Can cheaper reservations preserve quota, mount and fairness guarantees? | Lock profiles and concurrent denial/recovery tests | 2 |
| Should fragmented MP4 become the default? | Boundary decode, crash recovery, compatibility, seek and export results | 3–6 |
| Which fragment, file and batch sizes, maximum age and sync policy? | HDD/SSD workload and durability comparisons across bitrates | 3–4 |
| How should indexes be persisted? | Native metadata versus compact index size, query latency, reconstruction and migration | 5 |
| Which recent playback delivery path works across clients? | RAM handoff tests, codec matrix, permission revocation and display timing | 6 |
| Should we consolidate writers or adopt asynchronous I/O? | Measured contention, fairness, memory and error handling versus independent writers | 7 |
| What can one server sustain? | Repeatable release endurance and failure results per hardware and workload | 8 |

## Recording a decision

Use one dated entry per decision. Capture status, options, assumptions, evidence links, safety implications, compatibility, selected approach, rollback and conditions for revisiting it. Mark superseded decisions and link replacements. Never silently convert an experimental value into a production default.
