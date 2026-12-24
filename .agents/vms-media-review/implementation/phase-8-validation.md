# Phase 8 — Establish single-server capacity

[Roadmap](roadmap.md) · [Design](../architecture/overview.md) · [Measurement plan](../benchmarks/methodology.md)

**Done, 24 December 2026.** [Results](../benchmarks/results/phase-8-2026-12-24.md). Depended on [7 · Improve recovery and concurrency](phase-7-concurrency.md). Freeze the candidate build, configuration and client workload.

**Starting points** — [Audit](../audit.md), [environment](../benchmarks/environment.md), [results](../benchmarks/results/README.md).

## Implementation and verification

- [x] *Virtual disk only. HDD, SSD and full-bitrate endurance are untested.* Run the scale ladder, refine around the first failure and repeat the highest passing load under endurance and recovery conditions. Compare local HDD and SSD.
- [x] *Viewers were relay connections. Retention under load is untested.* Combine 64 live tiles, repeated seeks, exports, retention and controlled faults. Verify source throughput and independently decode saved footage.
- [x] *At a low bitrate.* Measure long-run RSS, retained references, queue age, page cache, CPU, task and descriptor headroom. Repeat churn after warmup.
- [x] Record build, workload, regression results and unresolved risks in the [results log](../benchmarks/results/README.md).

## Acceptance

Publish the highest repeatable passing workload, first failure, limiting resource, tested duration and recommended headroom. Mark untested limits explicitly.

## Rollback

Return to the last passing configuration. Preserve the failure trace and reopen the responsible phase.

Publish the [decision](../decisions/README.md) and update the [review status](../README.md).
