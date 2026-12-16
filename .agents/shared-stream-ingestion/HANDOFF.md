# Shared stream ingestion handoff

16 December 2026 · Phase 3 rate and crash recovery checks passed. Phase 4 recording integration is next.
Recording, detection and Live View still use their existing media paths.
See the [plan](PLAN.md) for remaining validation and Phase 4 scope.

## Interfaces for recording and detection

| Need | Interface | Ownership |
| --- | --- | --- |
| Reconcile settings | [stream_profiles_refresh](../../src/video/stream_manager.c) | Manager reads committed rows, reconciles readers and binds telemetry. Only the manager starts and stops readers. |
| Select input | [stream_profile_role_t](../../include/video/stream_profile.h) | Pass camera UUID and PROFILE_MAIN or PROFILE_SECONDARY. Relay names stay internal. Keep selected secondary on that role during outages. |
| Consume media | [profile_subscription.h](../../include/video/profile_subscription.h) | Each writer or detector owns a bounded subscription. Only the reader accesses its input context. |
| Read sampled health | [metrics_profiles](../../include/telemetry/stream_metrics.h) | Pass UUID and two-element output array. Use configured roles only. Name-based slots support legacy callers. |
| Evaluate rates, history and recorder freshness | [profile_metrics.c](../../src/telemetry/profile_metrics.c) | Pure functions with caller-supplied time. Sampler owns baselines and history, HTTP reads snapshots. |
| Check weekly schedules | [recording_schedule_allows](../../include/core/recording_schedule.h) | Shared Sunday-first local-time rule. |
| Report writer progress | [metrics_set_recording_active and metrics_record_segment_complete](../../include/telemetry/stream_metrics.h) | Report session changes and completed segments separately from source counters. |
| Persist observed format | [db_camera_observations.c](../../src/database/db_camera_observations.c) | Sampler saves changed observations. Migration 9008 invalidates changed source rows and fences delayed writes with a token. |
| Present observations | [profile_json.h](../../src/web/profile_json.h) and [ProfileMetadata.jsx](../../web/js/components/preact/streams/ProfileMetadata.jsx) | Share metadata fields across authorized responses and views. Null rates indicate missing windows. Zero is measured. |

## Consumer lifecycle

1. Subscribe with explicit audio, byte and queue age limits. A missing handle means the reader is unavailable.
2. Call profile_next on the consumer worker. On PROFILE_DESCRIPTION copy parameters needed beyond the event. Accept only matching-generation packets and wait for a usable video keyframe.
3. On PROFILE_DISCONTINUITY or PROFILE_OVERFLOW discard incompatible state. Surface recording gaps and finalize safely. Detection must resynchronize its decoder. Release every event with profile_event_clear.
4. PROFILE_CLOSED ends a subscription. Re-evaluate committed intent before subscribing to a replacement. For shutdown call profile_cancel, join the worker and call profile_unsubscribe.
5. Recording owns schedules, profile switching at segment boundaries, muxing, audio policy and storage. Detection owns decoding, cadence and pre-event buffering. A distinct detection URL may need a separate input.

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
calculating deltas. A replacement reader starts fresh.

## Verification

Run the [repeatable simulator test](../../tests/performance/ingestion.md#profile-recovery)
against a disposable VMS. Leave existing cameras untouched.

The simulator produced the expected 25, 15, 10 and 5 FPS rates across seven
H.264 and HEVC profiles with recording and detection off. Secondary-only,
single-camera, fleet and simulator-container outages recovered in manual
checks. The repeatable test covers secondary removal, re-addition and graceful
VMS restart. The [synthetic comparison](../../tests/performance/ingestion.md#rate-validation-and-abrupt-restart)
reproduced the abrupt restart timeout. A surviving relay bypasses managed
startup, so process initialization now seeds the configured RTSP port.
All three profiles recovered after SIGKILL. Rates matched decoded video
with concurrent FFmpeg reads and legacy recording. Before rollout, check
actual Live View and inference together and measure release-build fleet
memory, descriptors and queue pressure.
