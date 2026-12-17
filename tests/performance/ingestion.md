# Shared ingestion baseline

Run inside the Compose dev container from the repository root. Use a new
directory so the generator cannot overwrite an earlier run.

```bash
bash tests/performance/ingestion-fixtures.sh /tmp/ingestion-media
```

Each file contains ten seconds of motion and a tone. The generator prints
decoded frame counts and track metadata. For a repeatable test, serve the
files on loop from a separate local RTSP publisher at real time with stream
copy. Configure one main-only camera and one dual-profile camera on an
isolated test instance.

| File | Video | Frames | Audio |
| --- | --- | ---: | --- |
| single.mkv | H.264 1280×720 at 25 fps | 250 | AAC 48 kHz |
| dual.mkv | HEVC 1920×1080 at 15 fps | 150 | AAC 48 kHz |
| dual__low.mkv | H.264 640×360 at 10 fps | 100 | G.711 μ-law 8 kHz |

Fixture validation alone does not measure relay or recorder performance.
For each run record the build revision, preload settings and sample window.
Count upstream sessions at the publisher and consumers at the relay separately.
Compare idle, Live View, scheduled recording and secondary disconnects. Collect
CPU, RSS, open descriptors and traffic per process, plus segment gaps and
audio/video timestamp offsets. Keep raw relay responses out of reports.

## Current lifecycle and migration boundary

- Use the stream manager as the future reconciliation owner, keyed by
  camera_uuid and role. It registers existing cameras during initialization
  and new cameras during creation. Apply changes after persistence and relay
  registration. A rename changes the relay alias while preserving identity.
- The modify handler stops a running stream on the restart path,
  clears HLS segments on either URL change and reloads the whole registration.
  The relay unregister operation removes both aliases and their H.264 variants.
  Secondary-only changes can use a separate relay operation to avoid
  the whole-stream restart.
- Keep fleet monitoring's _sub lookup separate from the __low relay alias.
  Secondary registration disables backchannel and audio transcoding.
- Stream state starts HLS and MP4 independently. Keep scheduled recording
  intent separate from continuous reader eligibility. The MP4 input still
  selects main if low is requested without a secondary, retries relay lookup
  and supports direct input. Resolve those compatibility choices before
  switching the recorder to subscriptions.

## Loopback relay measurements

Run `python3 tests/performance/ingestion-baseline.py` in the Compose dev
container. It creates temporary fixtures, publishes them with FFmpeg to a
private origin, and reads through a second go2rtc instance. Both use
loopback listeners. Each step adds one FFmpeg stream-copy consumer and
keeps previous consumers running. The script also tests changing the
secondary alias while the dual camera's main producer remains connected.

One five-second sample per step on 15 December 2026, before the recorder
migration, gave these results for the downstream relay alone. CPU is a
percentage of one core. Received bitrate sums producer byte counters.

| Active inputs | Consumers | Upstream sessions | CPU | RSS KiB | FDs | Received kbit/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Idle | 0 | 0 | 0% | 18976 | 8 | 0 |
| Single | 1 | 1 | 0.80% | 23716 | 10 | 6572 |
| Single + dual main | 2 | 2 | 0.80% | 23748 | 12 | 9233 |
| All three | 3 | 3 | 1.19% | 23920 | 14 | 10190 |

These short samples exclude preload, WebRTC, the C backend and MP4 writing.
Repeat with the recorder before drawing capacity or continuity conclusions.

## Lifecycle trace

- Startup calls `init_stream_manager` to register configured cameras.
  `check_and_ensure_services` can start recording independently of the
  stream state. The schedule monitor reads fresh database settings every
  minute and starts or stops recording without a reader lifecycle change.
- The PUT worker persists configuration, updates runtime state and chooses
  between dynamic changes and restart. For a dynamic secondary URL edit
  with main recording selected, update the low alias and its warmup only.
  Simultaneous restart-sensitive changes, low recording selection and
  YAML overrides retain the legacy path.
- Disable stops stream features. Delete removes the manager entry and the
  caller unregisters relay aliases. Rename unregisters the old name before
  renaming the database record. A future reader owner must interrupt both
  roles before teardown and reconcile the committed name on success.

## Backend baseline and compatibility checks

Build the debug target as in quickstart.md, then run from the host. Each
command starts a disposable container without published ports. The harness
derives a temporary INI from config/lightnvr-test.ini and uses a fresh
database, a managed relay and a separate synthetic origin.

```bash
docker compose -f docker-compose.dev.yml run --rm dev python3 tests/performance/ingestion-baseline.py --backend
docker compose -f docker-compose.dev.yml run --rm dev python3 tests/performance/ingestion-baseline.py --backend --disable-audio
```

The two cameras run together. Main-only uses single, dual-profile uses dual
and dual__low. Video preload is active on all three inputs. Both recorders
select main with audio requested and ten-second segments. There are no
viewers during the samples. CPU is LightNVR process time as a percentage of
one core. RSS and descriptor counts are end samples for LightNVR alone.
Bandwidth is aggregate relay producer input from the origin. It excludes
relay-to-recorder traffic. Counts are in single, dual, dual__low order.

### Measurements on 15 December 2026

Debug build from d70666f0 plus the working tree Phase 1 changes. A five-second
settling period preceded each window. These are single samples, suitable for
comparison with the same test setup only.

| Global audio | Recording | Window | CPU | RSS KiB | FDs | Received kbit/s | Relay consumers | Origin sessions |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Allowed | Off | 10 s | 0.80% | 449344 | 18 | 10229 | 1/1/1 | 1/1/1 |
| Allowed | On | 35 s | 3.05% | 550272 | 24 | 10401 | 2/2/1 | 1/1/1 |
| Disabled | Off | 10 s | 1.00% | 449208 | 18 | 10248 | 1/1/1 | 1/1/1 |
| Disabled | On | 35 s | 2.83% | 560968 | 24 | 10252 | 2/2/1 | 1/1/1 |

The harness skips the first and currently open files. It matches compressed
video packet SHA-256 hashes in demux order against unique fixture positions,
including across segment boundaries. Both runs had zero sequence breaks in
the sampled files. A separate five-segment check spanning the browser edits
also had zero breaks across 1,200 single and 720 dual packets. A loss of
an entire fixture loop cannot be distinguished by hashes alone.

| Main input | Completed files sampled with audio | Largest video PTS step | Maximum absolute A/V start difference | Maximum absolute A/V end difference |
| --- | ---: | ---: | ---: | ---: |
| H.264 | 3 | 40 ms | 0 ms | 132.67 ms |
| HEVC | 2 | 159 ms | 0 ms | 43 ms |

Track timestamps measure alignment at the file boundaries. They cannot
establish perceptual sync. The HEVC step exceeds the nominal 66.7 ms
interval. Check timestamp handling again during recorder migration.
With global audio disabled all four sampled files were video-only. That
run logged one dual segment retry before the measured files. Startup
continuity remains unverified.

### Client and schedule observations

- With both main recorders active, PUT just secondary_url on dual, first
  pointing it to the single fixture, then clearing and restoring it. Check
  the saved value and relay alias after each asynchronous update. The main
  producer ID stayed fixed and received bytes increased.
- Repeated in Chromium via streams.html?edit=dual, changing only the
  secondary URL and clicking Update Camera. Each save submitted 42 fields,
  returned 202 and reloaded with the correct value. Initially all three
  saves restarted main. After comparing segment duration and detection
  settings by value, all three preserved the same producer and writer.
  The backend harness replays the relevant unchanged fields as a regression
  check. This browser exercise used an isolated test backend and built UI.
- Relay snapshot requests returned 1280×720, 1920×1080 and 640×360 JPEGs.
  Live View quality selection and warmup use secondary_url and __low.
  The separate sub_stream_url registers _sub for legacy grid and fleet
  lookups. The proxy recognises both suffixes and __h264 derivatives.
- A writer started with record_on_schedule enabled and all 168 slots open
  stopped after closing all slots and resumed when reopened. The main
  producer stayed connected. A writer already started as continuous kept
  recording when moved to a closed schedule. The monitor stops only writers
  tagged scheduled. Re-evaluate this transition when migrating recording.
- Setting streaming_enabled false while record remained true left the MP4
  consumer active even though the stream reported Stopped. Keep recording
  eligibility separate from Live View.
- Selecting low moved the MP4 consumer to __low. Two completed segments had
  640×360 H.264 and 8 kHz AAC from the μ-law input. Clearing the selected
  secondary currently normalizes recording_quality to high and restarts main.
  This explicit removal differs from a configured source going offline.
- The main relay can advertise an AAC/Opus conversion source for audio.
  The secondary avoids extra audio workers. Global audio disable suppresses
  relay audio and overrides record_audio in the writer. The MP4 input can
  use a configured URL directly when relay recording is disabled or after
  five unsuccessful relay URL lookups with two-second sleeps. This code
  path does not guarantee fallback on a later RTSP read failure.

## Phase 2 reader checks on 16 December 2026

The standalone probe compiles the reader modules with optimization and
samples two real RTSP inputs with zero subscribers. Run it inside the dev
container. Use a disposable backend for the second command.

```bash
docker compose -f docker-compose.dev.yml exec -T dev python3 tests/performance/ingestion-baseline.py --readers
docker compose -f docker-compose.dev.yml run --rm -T -e INGESTION_IDLE_SECONDS=180 dev python3 tests/performance/ingestion-baseline.py --backend
```

All six 20-second samples of the standalone process showed 37,620 KiB RSS
and five descriptors. Both packet counters advanced with unchanged session
start times. Clearing the secondary removed its snapshot and kept the main
start time. The unit tests inject secondary open failures, blocked reads,
format changes and concurrent shutdown.

| Debug backend | Window | CPU | RSS KiB at end | FDs | Relay consumers | Origin sessions |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| Recording off | 180 s | 5.11% | 567964 | 21 | 2/2/2 | 1/1/1 |
| Recording on | 35 s | 9.24% | 636924 | 27 | 3/3/2 | 1/1/1 |

Each profile had one preload and one reader. Legacy recording added one
local connection to each main. Both sampled recordings had zero video
sequence breaks. Secondary replacement, removal and restoration preserved
the main producer ID. The restored secondary had two local consumers.

The full debug process includes ASan, UBSan and other services. During the
180-second idle window RSS grew from 485508 to 567964 KiB. With
`ASAN_OPTIONS=quarantine_size_mb=16`, a separate 210-second idle run grew
from 190800 to 229552 KiB and retained 21 descriptors. These short runs
do not establish long-term backend memory stability. Repeat with a release
build at fleet scale before rollout.

## Rate validation and abrupt restart

Build the debug backend first. Run this in a disposable Linux dev container.
It generates its own publishers and uses a fresh database and random ports.

```sh
docker compose -f docker-compose.dev.yml run --rm --no-deps -T dev python3 tests/performance/ingestion-baseline.py --validate
```

This variant drops every third frame from a 30 Hz source. The resulting
H.264 file advertises 30 FPS but decodes to 200 frames in ten seconds.
The two other files have 150 HEVC and 100 H.264 frames. Publishers limit
RTP packets to 512 bytes to exercise fragmentation. The test compares
Health with decoded frame counts and compressed video sizes from ffprobe.
It discards a transition window and averages two consecutive five-second
windows. Allow less than one FPS error and up to 10% bitrate variation for
loop timing, keyframe placement and repackaging.

The test sends SIGKILL to the disposable backend process group. Its managed
relay runs in a separate group and survives. The restarted backend must
recover all three profiles on the same nondefault RTSP port. The harness
retains a Linux pidfd to clean up the surviving relay on exit.

The consumer checks require one upstream session per profile throughout
each measurement. Each profile has a preload and reader. Extra FFmpeg
decoders add one local connection per profile. Recording adds none. The decoders exercise concurrent RTSP reads. Browser
playback, inference and fleet capacity require separate tests.

On 16 December 2026 the debug backend produced these two-window averages
in FPS and video kbit/s. Both main recorders completed segments.

| Consumers | Variable H.264 | HEVC main | H.264 secondary |
| --- | ---: | ---: | ---: |
| Idle | 20.0 / 5328 | 14.9 / 2736 | 10.0 / 890 |
| After SIGKILL and restart | 19.9 / 5302 | 15.0 / 2778 | 10.0 / 890 |
| Decode | 20.0 / 5328 | 14.9 / 2767 | 10.0 / 890 |
| Decode and record | 20.0 / 5328 | 15.0 / 2778 | 10.0 / 890 |
| Record | 19.9 / 5301 | 14.9 / 2766 | 10.0 / 890 |

## Shared recording checks

Build the debug backend and run each mode in the dev container. All use
disposable cameras, databases and ports.

```sh
docker compose -f docker-compose.dev.yml run --rm --no-deps -T dev python3 tests/performance/ingestion-baseline.py --backend
docker compose -f docker-compose.dev.yml run --rm --no-deps -T dev python3 tests/performance/ingestion-baseline.py --backend --disable-audio
docker compose -f docker-compose.dev.yml run --rm --no-deps -T dev python3 tests/performance/ingestion-baseline.py --faults
```

`--backend` compares recorded packets with the source, switches quality both
ways, rejects clearing the selected secondary and closes a schedule.
Set `LIGHTNVR_BIN` to test a binary outside `build/Debug`.

`--faults` covers the Phase 4.1 rules. It fails if a segment starts without
a keyframe, has non-monotonic DTS, fails to decode or lost rejected frames.
It also checks that

- audio edits change the recorded tracks without a gap or a new reader session
- a lost source or codec change leaves a visible gap, and an offline secondary
  never becomes a main recording
- Live View off refuses playback while both readers, recording and health
  continue, including after a restart with the setting saved
- manual, continuous and scheduled transitions match the plan, before and
  after a VMS restart
- a deleted secondary alias is repaired without interrupting main
- a relay held down for 60 seconds causes no direct camera session, then
  recording recovers
- a recording disk stalled for 20 seconds leaves a gap for that recorder only.
  The harness preloads `stall-writes.c` to block its writes.

The Phase 4.1 version of `--faults` has not completed a run yet. Treat a first
failure as a possible harness error as well as a product fault.

### Phase 4.1 results on 17 December 2026

Debug build of the working tree on 94e050cf. Both `--backend` runs passed, at
the same time on one host. These are single samples.

| Global audio | Recording | CPU | RSS KiB | FDs | Relay consumers | Origin sessions |
| --- | --- | ---: | ---: | ---: | --- | --- |
| Allowed | Off | 2.49% | 487588 | 21 | 2/2/2 | 1/1/1 |
| Allowed | On | 3.00% | 562780 | 25 | 2/2/2 | 1/1/1 |
| Disabled | Off | 2.29% | 482888 | 21 | 2/2/2 | 1/1/1 |
| Disabled | On | 2.63% | 555756 | 25 | 2/2/2 | 1/1/1 |

Sampled files had zero video sequence breaks. The largest HEVC PTS step was
72 ms, previously 93 ms. Audio and video ended within 89 ms. The largest
H.264 step was 66 ms against a nominal 40 ms.

### Phase 4 results on 16 December 2026

Debug build. Earlier legacy runs opened
one more relay connection per recorded camera.

| Global audio | Recording | CPU | RSS KiB | FDs | Relay consumers | Origin sessions |
| --- | --- | ---: | ---: | ---: | --- | --- |
| Allowed | Off | 4.38% | 510196 | 21 | 2/2/2 | 1/1/1 |
| Allowed | On | 5.81% | 565156 | 25 | 2/2/2 | 1/1/1 |
| Disabled | Off | 3.98% | 504268 | 21 | 2/2/2 | 1/1/1 |
| Disabled | On | 4.79% | 557808 | 25 | 2/2/2 | 1/1/1 |

Sampled files had zero video sequence breaks. The largest HEVC PTS step was
93 ms, previously 159 ms. Audio and video ended within 128 ms. Killing the
relay left a three second gap and never opened a second camera session. All
39 segments from the fault run decoded.

## Profile recovery

Build the debug backend in the development container and start the simulator
publishers as in [quickstart](../../quickstart.md). From the repository root run

```sh
docker compose -f docker-compose.dev.yml run --rm --no-deps -T dev python3 tests/performance/ingestion-baseline.py --recovery
```

This mode creates a private temporary database, configuration and relay on
random ports. It reads enabled profiles from the simulator manifest and checks
codec, size, FPS within one frame per second, positive video bitrate and zero
subscribers. It removes and restores a secondary, checks main generation and
uptime, then sends SIGTERM to the VMS, waits for a clean exit and starts it
again with the same database. All profiles must recover. The simulator remains
running. This test assumes at least one dual-profile fixture.

For deterministic coverage inside the build container run

```sh
cmake --build build/Debug --parallel 4 --target lightnvr test_profile_metadata test_stream_metrics test_authorization test_api_handlers_fleet test_profile_reader test_stream_profile
ctest --test-dir build/Debug -R 'test_(profile_metadata|stream_metrics|authorization|api_handlers_fleet|profile_reader|stream_profile)$' --output-on-failure
```

Run `npx playwright test profile-health --reporter=list` in an isolated integration
environment with the test binary, go2rtc and built web assets available. The
global setup provisions cameras on the configured test server.
