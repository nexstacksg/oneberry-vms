# Recovery and recording integrity

[Architecture](overview.md) · [Failure matrix](../benchmarks/methodology.md)

## Signals per camera

Track last incoming video, last sealed fragment, last write submitted, successful file growth, highest contiguous readable time, last successful sync, last completed segment and browser decoded-frame progress separately. Use monotonic clocks for durations and documented wall-clock mappings for media time.

Reuse [last_write_at](../../../src/storage/recording_capacity.c) and [recorder health](../../../src/telemetry/profile_metrics.c). Preserve active progress in the [status hook](../../../web/js/components/preact/streams/hooks/useStreamStatuses.js). A thread heartbeat, retry or cached packet cannot establish storage progress.

## Failures and recovery

| Condition | Required response |
|---|---|
| Scheduled off, disabled or privacy mode | Suppress expected inactivity alarms and enforce access policy |
| Source lost or track change | Terminate the old generation safely, log the discontinuity and wait for a valid start |
| Slow device or queue overflow | Alert on oldest age, reduce optional work, record actual gaps and isolate unrelated devices |
| Full, missing or read-only disk | Preserve floor and mount policy, expose reason and retry only eligible targets |
| Delayed database | Bound the backlog, retain recoverable media identity and reconcile missing or stale rows |
| Process or worker interruption | Reject stale completion, recover valid fragments and protect earlier files |
| Viewer freeze or cancellation | Release playback resources without restarting healthy writers |
| Memory pressure | Cancel optional work before recording reserves are exhausted. Report unavoidable gaps |

## Restart protocol

Build on [existing reconciliation](../../../src/storage/storage_manager.c). Resolve incomplete records and candidate orphan files, verify identity and parse only validated complete media. Rebuild indexes up to the last readable boundary. Preserve damaged originals for policy-controlled handling. Reconcile reservations and metadata idempotently. Resume recording with a new generation and report the missing interval using actual media evidence. Test a second restart during repair.

Measure time to first and last healthy camera, including first successful write and playable close. Separately test process crashes and storage power-loss durability. An application crash does not simulate loss of the kernel page cache.
