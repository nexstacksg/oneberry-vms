# Recording format and file boundaries

[Architecture](overview.md) · [Phase 3](../implementation/phase-3-recording.md)

The current [segment recorder](../../../src/video/mp4_segment_recorder.c) writes conventional MP4. Use 60-second conventional MP4 with the existing faststart setting as the control. Test disabling faststart separately. Moving metadata to the front after close can reread and rewrite the payload. Turning it off alone does not make an unfinished MP4 seekable.

## Independent controls

| Control | Initial experiment | What to measure |
|---|---|---|
| Fragment boundary | Keyframe-aligned, roughly 1–2 s where the source permits | First decodable frame, live-edge lag, audio alignment |
| Write batch | Test smaller blocks through about 4 MB and age limits of 1–4 s | Queue age, calls, device latency, memory |
| File rotation | Compare 60, 300 and 900 s, with stable camera offsets | Lifecycle cost, deletion granularity, recovery |
| Durability | Explicit sync deadlines and final close policy | Unsynced age and bytes, failure exposure, latency spikes |

At 4 Mbps a two-second fragment is about 1 MB. A size-only 4 MB target takes about eight seconds. A four-second age deadline will usually submit less. Preserve maximum age across queueing. Record values in bytes and distinguish decimal MB from binary MiB.

## Candidate layout

```text
One growing file
[ftyp + moov][moof + mdat][moof + mdat][moof + mdat] ...
     init       fragment 1    fragment 2    fragment 3
                 └──── batch A ─────┘          └─ batch B ...
```

Keep track initialisation accessible for each generation. Confirm actual random access points, decode order, presentation timestamps, audio priming and codec configuration. A fragment boundary alone cannot guarantee decoding. Long GOPs can exceed the desired delay. Use explicit limits and gap handling for missing keyframes. Test H.264 and HEVC with reordered frames, AAC, converted audio and video-only sources.

Separate partial bytes from published complete fragments. Write a new initialisation generation at incompatible track changes and record its timeline relationship. Verify that each committed prefix is recoverable and that a torn tail never appears playable.

## Adoption gate

Independently decode across boundaries, seek with supported players and browsers, test open-file delivery and export, and simulate interrupted finalisation. Validate actual FFmpeg muxer seek and trailer requirements against the storage adapter. Keep the conventional writer selectable and retain readers for both formats. Preserve originals on export. Any compatibility remux produces a separate derivative.
