# Shared stream ingestion handoff

16 December 2026 · **Phase 2 implemented. Phase 2.5 is next.**

See the [plan](PLAN.md), [design](README.md) and [performance checks](../../tests/performance/ingestion.md).
Keep recording and Live View on their existing paths through Phase 3.

## Next task — Virtual camera simulator

Start with the [simulator design and acceptance checks](SIMULATOR.md).
The simulator is planned. Only the temporary [fixture generator](../../tests/performance/ingestion-fixtures.sh)
and [benchmark harness](../../tests/performance/ingestion-baseline.py) exist today.

First bring up a separate, opt-in go2rtc origin on the dev Compose network.
Publish a generated main/secondary pair and verify both from the dev container
before adding the other cameras and controls. Use a disposable VMS database
for automated registration and fault tests. Leave the user's cameras alone.

Complete the Phase 2.5 checklist before moving telemetry to the readers.
Record the expected inputs and observed results so Phase 3 can replay them.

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
