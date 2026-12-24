# Phase 6 — Unify recent and historical playback

[Roadmap](roadmap.md) · [Design](../architecture/playback-engine.md) · [Measurement plan](../benchmarks/methodology.md)

**Pending.** Depends on [5 · Index recordings and persist metadata](phase-5-indexing.md). Require stable generation, index and pin contracts.

**Starting points** — [Playback API](../../../src/web/api_handlers_recordings_playback.c), [tile player](../../../web/js/components/preact/LiveTileVideo.jsx), [conversion worker](../../../src/video/recording_transcode.c).

## Implementation and verification

- [ ] Serve authorised sealed RAM and file ranges. Handle init changes, scrubbing, cross-file transitions, multi-camera sync and return to live. Bound conversion and read-ahead.
- [ ] Seek during write completion, revoke access during playback and interrupt downloads. Check actual target frames, codec fallback, old archives and multi-camera drift. Compare cold and warm starts.
- [ ] Cap pinned bytes and lifetime per session. Cancel stale seeks, release abandoned responses and account for browser buffers.
- [ ] Record build, workload, regression results and unresolved risks in the [results log](../benchmarks/results/README.md).

## Acceptance

No unauthorised or incomplete media, duplicates or skipped healthy frames across transitions. Report playback targets and concurrent recording impact.

## Rollback

Disable active-media access, keep completed-file playback for both formats and drain all session pins.

Next phase — [7 · Improve recovery and concurrency](phase-7-concurrency.md)
