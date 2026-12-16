# Shared stream ingestion handoff

16 December 2026 · Phase 4 recording uses the shared readers. Phase 5 detection is next.
Detection, pre-event recording and Live View still use their existing media paths.
See the [plan](PLAN.md) for remaining validation and rollout.

## Interfaces for recording and detection

| Need | Interface | Ownership |
| --- | --- | --- |
| Reconcile settings | [stream_profiles_refresh](../../src/video/stream_manager.c) | Manager reads committed rows, reconciles readers and binds telemetry. Only the manager starts and stops readers. |
| Select input | [stream_profile_role_t](../../include/video/stream_profile.h) | Pass camera UUID and PROFILE_MAIN or PROFILE_SECONDARY. Relay names stay internal. Keep selected secondary on that role during outages. |
| Consume media | [profile_subscription.h](../../include/video/profile_subscription.h) | Each writer or detector owns a bounded subscription. Only the reader accesses its input context. |
| Read sampled health | [metrics_profiles](../../include/telemetry/stream_metrics.h) | Pass UUID and two-element output array. Use configured roles only. Name-based slots support legacy callers. |
| Evaluate rates, history and recorder freshness | [profile_metrics.c](../../src/telemetry/profile_metrics.c) | Pure functions with caller-supplied time. Sampler owns baselines and history, HTTP reads snapshots. |
| Check weekly schedules | [recording_schedule_allows](../../include/core/recording_schedule.h) | Shared Sunday-first local-time rule. |
| Read packets as an FFmpeg input | [recording_input.h](../../include/video/recording_input.h) | Copies the description into a track-only context and reads with a timeout. EOF means gap, overflow or format change. Derives missing DTS after a connect. |
| Keep an input open for recording | [stream_profiles_recording](../../include/video/stream_manager.h) | Holds the selected role open while streaming is off. Pass NULL to release. Also permits direct fallback. |
| Report writer progress | [metrics_set_recording_active and metrics_record_segment_complete](../../include/telemetry/stream_metrics.h) | Report session changes and completed segments separately from source counters. |
| Persist observed format | [db_camera_observations.c](../../src/database/db_camera_observations.c) | Sampler saves changed observations. Migration 9008 invalidates changed source rows and fences delayed writes with a token. |
| Present observations | [profile_json.h](../../src/web/profile_json.h) and [ProfileMetadata.jsx](../../web/js/components/preact/streams/ProfileMetadata.jsx) | Share metadata fields across authorized responses and views. Null rates indicate missing windows. Zero is measured. |

## Consumer lifecycle

1. Subscribe with explicit audio, byte and queue age limits. A missing handle means the reader is unavailable.
2. Call profile_next on the consumer worker. On PROFILE_DESCRIPTION copy parameters needed beyond the event. Accept only matching-generation packets and wait for a usable video keyframe.
3. On PROFILE_DISCONTINUITY or PROFILE_OVERFLOW discard incompatible state. Surface recording gaps and finalize safely. Detection must resynchronize its decoder. Release every event with profile_event_clear.
4. PROFILE_CLOSED ends a subscription. Re-evaluate committed intent before subscribing to a replacement. For shutdown call profile_cancel, join the worker and call profile_unsubscribe.
5. Recording owns schedules, profile switching at segment boundaries, muxing, audio policy and storage. Detection owns decoding, cadence and pre-event buffering. A distinct detection URL may need a separate input.

## Recording

[select_profile](../../src/video/mp4_writer_thread.c) runs on the writer
thread between segments. It rereads the committed row, so quality and audio
edits apply at the next segment. An offline secondary stays selected and
leaves a gap. The API rejects clearing a secondary selected for recording
unless the same edit switches to main or stops recording.

Starting and stopping a shared recorder follows the saved settings. The
stream state machine can stay inactive after a VMS boot, so it must not gate
recording.

If the local relay refuses connections, a reader with recording demand opens
the RTSP camera URL directly. It checks the relay every five seconds and
hands the camera back once it listens. A missing alias, a source override or
a non-RTSP source never falls back.

`LIGHTNVR_LEGACY_RECORDING=1` restores the old input for all cameras. It is
read when a recorder starts, so restart the VMS after changing it. Triggered
recordings with an explicit URL always open their own input.

## Runtime

The [stream manager](../../src/video/stream_manager.c) starts readers after
go2rtc startup and FFmpeg initialization. It refreshes committed camera rows
after registration, PUT and privacy changes, removes by UUID and stops all
workers before relay cleanup. Disabled, private and non-streaming cameras
have no continuous readers, except a profile held open by recording.

Use [profile_snapshot](../../include/video/profile_reader.h) with the camera
UUID and role. A missing reader returns false. Packet and byte totals span
reconnects within one reader. First and last video use monotonic microseconds
and clear on interruption. Check generation and video availability before
calculating deltas. A replacement reader starts fresh.

## Verification

Run the [recording checks](../../tests/performance/ingestion.md#shared-recording-checks)
after changing the reader, subscriptions or writer. Open items are a stalled
recording volume, release-build fleet measurements and playback in the UI.
When the periodic service check revives a crashed relay, some cameras keep a
stale preload flag and lose Live View warmup until the next relay restart.
Readers and recording are unaffected.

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
