# Shared stream ingestion handoff

16 December 2026 · **Phase 2 implemented. Phase 2.5 is functionally complete. Phase 3 is next.**

See the [plan](PLAN.md), [design](README.md) and [performance checks](../../tests/performance/ingestion.md).
Keep recording and Live View on their existing paths through Phase 3.

## Next task — Phase 3 metadata and Health

Start by validating reader frame rates against the seven verified profiles from
four simulated cameras. Then move per-profile telemetry and Health to the readers.
The simulator controls passed check-controls.py in full mode. VMS recovery
remains to be verified during [manual Phase 3 checks](SIMULATOR.md#manual-phase-3-checks).

Use the Streams form to add test cameras with recording and detection off.
Leave existing cameras alone. Automated registration and regression testing
are deferred and do not block Phase 3.

## Runtime

The [stream manager](../../src/video/stream_manager.c) starts readers after
go2rtc startup and FFmpeg initialization. It refreshes committed camera rows
after registration, PUT and privacy changes, removes by UUID and stops all
workers before relay cleanup. Disabled, private and non-streaming cameras
have no continuous readers. Direct fallback remains with legacy consumers.

Use [profile_snapshot](../../include/video/profile_reader.h) with the camera
UUID and role. A missing reader returns false. Packet and byte totals span
reconnects within one reader. First and last video use monotonic microseconds
and clear on interruption. Check generation and video availability before
calculating deltas. A replacement reader starts fresh. No API or Health
handler consumes these counters yet. Phase 3 needs last-known metadata,
rate validation, history and aggregation.

[Subscriptions](../../include/video/profile_subscription.h) deliver copied
descriptions and referenced packets. Release every event. Consumers must
handle gaps and overflow, wait for a usable keyframe and resubscribe after
replacement closes the old handle. Cancel before joining a blocked consumer,
then unsubscribe. Only the reader touches its input context.

## Verification

Build and run CTest as in [quickstart](../../quickstart.md). The focused
targets are test_stream_profile and test_profile_reader. The performance
harness has --readers for a standalone dual-profile run and --backend for
temporary cameras in a disposable Compose container. Separate relay preload
from ingestion and legacy recording when counting consumers. The shared
debug binary has been rebuilt. The standalone dual-profile probe held
37,620 KiB RSS and five descriptors for six samples. Full backend RSS rose
during both sanitizer runs. Verify release-build memory at fleet scale.

The full suite exposed a race between detached PUT and manager shutdown.
The manager now waits for an active update and rejects queued workers during
teardown. The revised API regression passed on rerun. Two SOD executables
require arguments missing from CTest. The storage target watermark test
also failed independently on rerun.
