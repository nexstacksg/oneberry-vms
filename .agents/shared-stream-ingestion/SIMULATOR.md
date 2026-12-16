# Phase 2.5 — Virtual camera simulator

[Implementation plan](PLAN.md) · [Handoff](HANDOFF.md) · Proposed design, 16 December 2026

Give developers a repeatable way to test Oneberry VMS without physical IP cameras. The simulator supplies known video and audio inputs. Phase 3 will compare those inputs against the measurements shown in Health. The commands, files and endpoints below describe the proposed implementation.

## How the pieces fit together

```mermaid
flowchart LR
    subgraph Simulator["Optional camera-simulator service"]
        Sources["Clips and test patterns"] --> Prepare["Encode and cache profiles"]
        Prepare --> Main["Main publisher"]
        Prepare --> Low["Secondary publisher"]
        Panel["Control panel"] --> Main
        Panel --> Low
        Main --> Origin["Simulator go2rtc"]
        Low --> Origin
    end
    subgraph Dev["Existing dev service"]
        Relay["VMS go2rtc"] --> Readers["Phase 2 readers"]
        Relay --> Live["Live View"]
        Relay --> Recorder["Legacy recording"]
        Readers -.-> Health["Phase 3 Health"]
    end
    Origin -->|RTSP| Relay
```

Keep the simulator under `tools/camera-simulator/`. Reuse the development image's
FFmpeg, Python and patched go2rtc. Give the simulator its own relay configuration,
processes and media cache. Starting or stopping it must leave the VMS relay,
database and recording volumes intact. The production backend needs no simulator code.

## Proposed development workflow

Use an opt-in `simulator` profile in [docker-compose.dev.yml](../../docker-compose.dev.yml).
With the existing dev container running, the intended commands are

```bash
docker compose -f docker-compose.dev.yml --profile simulator up -d camera-simulator
docker compose -f docker-compose.dev.yml --profile simulator stop camera-simulator
```

| Consumer | Proposed address |
| --- | --- |
| Developer opening the simulator panel | `http://127.0.0.1:5174` |
| Developer opening the existing VMS | `http://127.0.0.1:5173` |
| VMS connecting to the simulated main profile | `rtsp://camera-simulator:8554/cam01_main` |
| VMS connecting to the simulated secondary | `rtsp://camera-simulator:8554/cam01_low` |

Keep the simulator's RTSP listener and relay management API inside the Compose
network. Only the simulator control panel needs a new loopback port. Copy the
`camera-simulator` URLs above into the VMS Streams form.

### Check playback through Oneberry go2rtc

Once the VMS registers the camera, open its relay URL in VLC or another RTSP
client using the [existing development RTSP port](../../docker-compose.dev.yml).
For a camera named `Entrance`, use these URLs from the development host.

| Profile | Oneberry go2rtc URL |
| --- | --- |
| Main | `rtsp://127.0.0.1:18554/Entrance` |
| Secondary | `rtsp://127.0.0.1:18554/Entrance__low` |

The relay path follows the registered camera name. The secondary alias adds
`__low` when a secondary URL is configured. Close VLC before measuring idle
relay consumer counts.

## First four cameras

Store the camera ID, display name, enabled flag, source and per-profile settings
in `cameras.yaml`. Use the same source timeline for both profiles of a camera.
Rates below are targets. Measure the actual encoded streams before evaluating VMS results.

| ID | Scene | Main | Secondary | Audio |
| --- | --- | --- | --- | --- |
| cam01 | Daytime pedestrians | H.264 1080p 25 FPS | H.264 360p 10 FPS | AAC on main |
| cam02 | Night traffic | H.265 1080p 15 FPS | H.264 360p 5 FPS | None |
| cam03 | Low-rate test pattern | H.264 720p 5 FPS | None | None |
| cam04 | Moving test pattern | H.265 1080p 15 FPS | H.264 360p 10 FPS | AAC on main, G.711 μ-law on secondary |

This gives seven profiles. Add a corridor, warehouse, busy road and optional 4K
profile later for capacity testing.

### Media preparation

- Candidate footage includes [Shibuya Crossing by Basile Morin](https://commons.wikimedia.org/wiki/File:Shibuya_Crossing,_Tokyo,_Japan_(video).webm) and [Traffic on bridge at night](https://commons.wikimedia.org/wiki/File:Traffic_on_bridge_at_night.webm). Review reuse terms before acquisition or redistribution. Track the author, source URL, licence, changes and checksum in a media manifest.
- Keep downloaded footage and generated encodes in a dedicated volume or ignored directory. Allow authorized local footage. Generate substitutes for missing clips so a fresh checkout can run offline once the image is available.
- Extend the [fixture approach](../../tests/performance/ingestion-fixtures.sh) with camera ID, role, expected format, frame number and playback time overlays. Frame numbers and media time wrap with the clip.
- Prepare profiles once and validate them with ffprobe. Regenerate when source content or settings change. Use independent FFmpeg publishers with `-re -stream_loop -1 -c copy` and RTSP over TCP. Stop and reap child processes on shutdown.

## Controls and registration

Show configured targets, publisher state and verified media progress separately.
A running process alone cannot confirm that video is arriving. Provide copyable RTSP URLs
and start, stop and restart actions for a profile, a camera or the entire fleet.
Keep intentionally stopped profiles offline until explicitly resumed.

Manual setup uses the existing Streams form. Make API registration an explicit
optional action. Preview proposed additions, skip matching entries and report
conflicts without overwriting existing cameras. Keep credentials out of source
control and logs. Disable recording by default to avoid filling storage.

## Acceptance checks before Phase 3

Use an isolated test backend for automated changes. Start with the existing
[Phase 2 measurements](../../tests/performance/ingestion.md) for comparison.

| Action | Evidence to capture |
| --- | --- |
| Start the simulator without downloaded media | Four cameras expose seven profiles using generated fallbacks. Ordinary Compose startup still omits the simulator. |
| Probe each URL from the dev container | Verify dimensions, codec, audio tracks and frame counts over elapsed time. Check advancing timestamps through at least two loop boundaries. |
| Register cameras twice | The second run creates no duplicates. Existing user cameras and recording settings remain unchanged. |
| Close Live View with recording and detection off | Reader snapshots show advancing video with zero subscribers. Distinguish relay preloads from ingestion readers. |
| Stop only cam01_low, then restore it | Main packet counts advance with unchanged generation and start time. Secondary retries and resumes in a new generation. |
| Remove the secondary URL in Streams | The secondary reader disappears. Re-adding the URL restores it without resetting main uptime. |
| Restart one camera, then the entire simulator | Only affected profiles lose video. Readers recover automatically when publishers return. |
| Restart the VMS | Simulator publishers stay up. The VMS reconnects to all configured profiles. |

Use the internal [snapshot interface](../../include/video/profile_reader.h) in a test
probe for generation and uptime checks. The current Health UI cannot verify these.
Record CPU, memory, descriptors, session counts and recovery times alongside the
fixture settings. Publish verified startup and cleanup instructions in
[quickstart.md](../../quickstart.md) once the service exists.

## Follow-up scenarios

Add controlled FPS reduction, stalls, frozen images, format changes and audio
loss after basic recovery works. A stopped publisher tests disconnection.
A stall keeps the connection open without video progress. A frozen scene still
delivers packets and requires image analysis to distinguish it from normal video.
Record whether a test changes the RTSP session so Phase 3 can distinguish
an in-session slowdown from a reconnect.
