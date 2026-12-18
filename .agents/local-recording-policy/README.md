# Local recording and storage policy

Decision record · 17 December 2026 · Section 0 reviewed 18 December 2026 · [Phase 1 verified](SECTION-1.md) · [Phase 2 verified](SECTION-2.md) · [Phase 3 verified](SECTION-3.md)

[Implementation checklist and acceptance tests](TASKS.md) · [Development and testing](TESTING.md)

## Executive decision

Preserve existing footage for its configured retention period, even when that means missing new footage. Age determines when recordings may expire. Available capacity determines whether recording can continue. Operators must be able to see when and why footage was missed.

**Recording segment duration belongs in System Settings, with a default of 60 seconds.** An administrator can tune the duration for the server. Camera operators should have one consistent recording configuration across cameras. Remove the control from StreamConfig entirely, including Advanced. The system value governs existing and new continuous and scheduled recordings. It is more than a default copied at camera creation.

These decisions cover recordings on the server's local storage. NAS and cloud policies, backup cleanup and remote migration are outside this plan.

## Agreed behaviour

| ID | Decision | Operator impact |
| --- | --- | --- |
| D1 | Automatically expire eligible footage by age. Preserve protected footage. Keep authorised manual deletion separate. | A full disk, a quota reduction or a low-space alarm cannot shorten retention. |
| D2 | Pause affected writes when capacity runs out. Continue checking for expired footage while paused. | A full camera quota affects that camera. Shared limits affect cameras using the constrained resource. Other cameras keep recording where possible. |
| D3 | Recheck capacity after space is freed. Resume automatically when writable, within limits, enabled and inside the schedule. | A pause preserves recording intent and schedule. A restart cannot bypass the pause. |
| D4 | Put local recording location, default retention, server recording limit and segment duration in System Settings. | Operators can see inherited values and camera-specific retention and quota settings in StreamConfig. |
| D5 | Use one configurable segment duration across cameras, initially 60 seconds. | Larger segments reduce file count. Smaller segments give finer expiry and recovery granularity. Changing duration does little to reduce total video bytes at the same bitrate. |
| D6 | Make the weekly schedule the default editor under one recording switch. Continuous is a preset selecting all 168 hours. | Users can configure scheduled recording directly. Continuous is preselected for a fresh camera when recording is enabled. |
| D7 | **New cameras default to recording off.** Recording starts only when explicitly enabled and permitted by the schedule and storage policy. | Adding a camera allows live view without saving footage. A preset alone never enables recording. Existing cameras retain their saved recording state. |

### Example for acceptance

A camera fills its quota after 20 days with a 30-day retention period. Pause that camera. Its earliest eligible clip expires once it reaches 30 days of age, even while recording is paused. Delete eligible expired clips, verify the space actually recovered and resume if all conditions permit. If the schedule is closed, wait for the next selected hour. Never delete an additional unexpired clip to make room.

This workload cannot sustain 30 days of uninterrupted coverage. The first gap is about ten days. Gaps can recur until capacity, bitrate, schedule or retention changes. Show that risk before the quota fills. With no age-based expiry, recovery may require manual deletion or additional capacity.

## Product details

Use these design targets alongside the decisions below.

### Settings and limits

| Setting | System Settings | Camera |
| --- | --- | --- |
| Recording location | Validate local path, expected mount, writability and free space | Inherited |
| Recording retention | Days or no age-based expiry | Inherit by default, custom days or no age-based expiry |
| Recording quota | Total local recording limit or no limit | Individual limit or no individual limit |
| Free-space reserve and alerts | Shared safety margin for the filesystem | Show relevant reason when paused |
| Recording segment duration | 60 seconds by default, configurable by authorised settings users | No override or editable field |

Use explicit choices in the UI. Display the effective inherited retention. A camera without a quota remains subject to the server limit and available disk space. No age-based expiry can leave recording paused indefinitely. A quota is a ceiling and does not guarantee reserved space.

Show physical free space and recording usage separately. Keep bytes internally with checked conversions and clearly labelled units across System Settings, setup, APIs and camera settings. Preview the impact of shortening retention, including inherited cameras and estimated eligible footage, before confirmation. Lowering a quota below current usage pauses affected writes without deleting footage.

### Recording status

Keep camera connectivity, configured recording intent and actual capture activity separate. An online camera may have a recording gap. Keep live view and existing playback available where the underlying resources allow.

| Operator sees | Meaning | Recovery |
| --- | --- | --- |
| Recording paused · Camera limit | This camera has used its allowance | Expiry, manual deletion or a higher limit |
| Recording paused · Server limit | Total recording allowance exhausted | Free recording capacity or raise the limit |
| Recording paused · Disk full | Volume accessible, remaining capacity at safety reserve | Restore enough free space |
| Recording paused · Storage unavailable | Expected drive missing, read-only or inaccessible | Restore and verify the intended writable volume |
| Recording error · Write failed | Writer failed despite initial checks | Diagnose the error and verify successful recording before clearing |

Also distinguish disabled, outside schedule and recording. Record the start, cause, affected cameras and recovery time for interruptions. Exclude intentionally unscheduled hours from missed coverage. Alert on low space, pauses and recovery without repeated notifications every retry.

### Schedule interaction

Presets replace the full week. Reapplying a preset leaves it unchanged. Highlight only an exact match, otherwise show Custom. Clear is a separate action. Block saving enabled recording with no hours selected. Preserve selections while disabled. Display recorder-local time and the selected hour count. Support keyboard, pointer and touch input.

| Preset | Recorder-local interval, end excluded | Hours/week |
| --- | --- | ---: |
| Continuous | Every day, all hours | 168 |
| Business hours | Mon–Fri 08:00–18:00 | 50 |
| Weekdays | Mon–Fri, all hours | 120 |
| Weekends | Sat–Sun, all hours | 48 |
| Overnight | Every day 20:00–06:00 | 70 |

Keep recorded stream, record audio, retention and quota together in Recording. Consider moving two-way audio to live communication settings. Keep Advanced video transport and aspect ratio controls.

## Section 0 decisions · 18 December 2026

**The product owner confirmed there are no deployments to migrate.** These rules apply to the first local-policy build after the [development baseline](SECTION-0.md). Use a fresh database and matching config, server and client. No legacy client, upgrade or downgrade support is required. Recreate disposable development state when switching incompatible builds. Keep normal schema setup working from empty. Never automatically reset operator data.

See the [implementation checklist](TASKS.md) for progress against these decisions.

### Q1 · Retention

Keep the shipped 30-day global default. Global 0 disables age expiry. Camera −1 inherits by default, 0 disables age expiry and positive whole days override the global setting. Only inherited cameras follow global changes. Use named choices in the UI. Reject invalid writes and preserve omitted fields. Keep the one-day test config explicit.

### Q2 · Eligibility

Count elapsed 24-hour days from verified segment end. At or after the deadline a completed clip may expire. Apply the same camera policy to continuous, scheduled and detection video. Keep event metadata separate. Remove implicit detection and tier adjustments so displayed retention holds across all tiers.

Locks, no expiry and indefinite clip holds block automatic deletion. Take the latest deadline across camera retention, positive clip overrides and minimums. Flag conflicting maximums for review. Preserve active copy and migration safeguards. Snapshot effective policy before camera removal. Hold incomplete or uncertain records until reconciliation verifies identity and timestamps. File modification time alone cannot establish expiry.

### Q3 · Capacity and recovery

Count each local recording file once, including protected, historical and open files. Charge camera and server quotas for written bytes. Reserve additional space for concurrent writes and finalisation without double counting. Report cache, database and unrelated use separately. They affect physical free space only.

Keep the current 8% warning and 6% reserve per volume. Propose resuming at 7% and clearing the warning at 9% to avoid rapid cycling. Apply thresholds after outstanding commitments and the proposed write. Pause before crossing the reserve or either quota. Require room for the next segment and finalisation before resuming. Recheck measured capacity after deletion and during writes. Admit eligible cameras in rotating order with atomic reservations. Validate margins under load in E02.

### Q4 · Segment duration

Use one system setting for continuous and scheduled recording, default 60 seconds, integer range 60–3,600 inclusive. Apply at the next safe boundary and preserve completed files. Reject camera duration writes. No mapping from 30 or 900 is needed. Keep detection chunking independent at the shipped 900 seconds by default with a 60-second test override. Keep HLS separate.

### Q5 · Local path changes

Require an authorised change. Verify volume identity, directory, test write and headroom before committing. Finish active files and revalidate before opening new ones. Preserve previous configuration on failure. Pause on mount loss. Keep old locations indexed for playback, accounting and expiry without moving files or writing through a missing mount.

### Q6 · Quotas and confirmation

Start with unlimited server and camera quotas (0). Use explicit byte fields with unsigned decimal strings in JSON for exact 64-bit values, checked integer bytes internally and GiB in both forms and setup (1 GiB = 1,073,741,824 bytes). Reject ambiguous fields, negatives, fractional bytes and overflow. No legacy unit inference is needed. Preview affected cameras and eligible footage and require confirmation before shortening retention, including enabling expiry. Show affected writers before reducing quotas. Quota changes alone never authorise deletion.
