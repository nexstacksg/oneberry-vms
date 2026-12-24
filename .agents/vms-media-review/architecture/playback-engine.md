# Unified playback

[Architecture](overview.md) · [Index](recording-index.md) · [Phase 6](../implementation/phase-6-playback.md)

Preserve the [original range endpoint](../../../src/web/api_handlers_recordings_playback.c), [compatibility conversion](../../../src/video/recording_transcode.c) and [existing tile player](../../../web/js/components/preact/LiveTileVideo.jsx) while adding an authorised path for indexed active media.

```mermaid
flowchart TD
    A[Camera and requested time] --> B{Access permitted?}
    B -->|No| X[Deny]
    B -->|Yes| C[Find interval and decode point]
    C --> D[Sealed RAM fragment]
    C --> E[Readable active file range]
    C --> F[Completed archive]
    C --> G[Gap or beyond playable edge]
    D --> H[Pin media and resolve init]
    E --> H
    F --> H
    H --> I[Deliver and decode up to target]
    I --> J[Release pin or file handle]
```

## Delivery rules

- Authorise each session and enforce revocation, privacy, schedule and recording permissions on subsequent reads. No implicit history from an unrecorded live feed.
- Serve validated complete fragments with compatible initialisation metadata. Test browser MSE delivery and native byte ranges separately. Never expose partially written data. Offer the latest playable boundary when a fragment is still open.
- At RAM-to-file handoff use the same sequence and generation. Existing readers can finish pinned data. New reads resolve the new location. Never duplicate or skip a fragment. Bound session lifetime, outstanding requests and retained bytes.
- Cancel stale scrubs and preloads. Prioritise visible seeks. Use keyframes for previews, measure selective GOP delivery at high speeds and decode forward within GOPs for reverse playback. These are extensions after basic continuity.
- Synchronise cameras by presentation time. Display authentic gaps, account for drift and avoid holding every tile behind a failed camera. Preserve independent return to live.
- Prefer native playback. Limit software conversions, concurrent jobs and cache size. Expose pending and failed work. Test H.264 and HEVC compatibility on real clients. Verify single downloads and batch exports remain valid for both recording generations.

Measure first decoded frame, request-to-target latency, displayed timestamp error, transition gap, memory per session and impact on recording under simultaneous seeks. Compare cold and warm caches.
