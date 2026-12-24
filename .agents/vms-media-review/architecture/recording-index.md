# Recording index and metadata

[Architecture](overview.md) · [Playback](playback-engine.md) · [Phase 5](../implementation/phase-5-indexing.md)

| Lookup | Proposed structure | Invariant |
|---|---|---|
| Camera UUID | Bounded in-memory hash table | Validate identity, authorisation and generation before use |
| Time interval | SQLite B-tree plus bounded sorted cache | Check actual coverage in half-open intervals, including gaps and overlaps |
| Random access point | Compact ordered entries per file or generation | Choose a preceding usable decode point with matching initialisation data |

A hash lookup handles identity. A timestamp usually falls between keys. Use ordered search for the predecessor and verify its end time. If overlapping intervals are possible, resolve all covering candidates using a deterministic policy. Use query plans and cold-cache timing to validate scaling.

## Publication

- Record camera, file identity, generation, timeline origin, time base, codec, dimensions, track config version and sequence. Per entry retain presentation and decode timing where required, offset, length, random access information and discontinuities.
- A sealed RAM entry is volatile. Resolve the location and pin it atomically. After confirmed contiguous write, swap the entry to a readable disk range. Retain old pins safely. Mark synced progress separately.
- Persist recoverable identities, valid ranges and completion state with ordered acknowledgements. Never persist RAM addresses. A bounded metadata writer can group compatible transactions. On restart revalidate catalog claims against surviving media.
- Invalidate entries on retention, replacement, permission change and camera removal. Coordinate open readers with deletion. Verify offset plus length with checked arithmetic and validate the file generation before reading.

## Layout decision

Compare native MP4 metadata with a compact versioned SQLite BLOB or an embedded index. Avoid a database row per frame. A five-minute file with two-second fragments has about 150 entries. A hypothetical 24-byte entry would occupy 3,600 bytes before headers and extra timing fields. Validate the actual representation, corruption handling and rebuild cost. Preserve legacy files without mandatory rewriting.

## Worked seek

For a request at 14:32:47.350, locate the covering file, find the preceding decodable keyframe at 14:32:46 if available, acquire its media range and matching init, then decode forward to the target. A gap returns an explicit interval. Never silently substitute a different camera, generation or timestamp.
