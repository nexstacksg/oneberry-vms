# Phase 2.5 — Virtual camera simulator

[Implementation plan](PLAN.md) · [Handoff](HANDOFF.md) · Functionally complete, 16 December 2026

The simulator supplies known video and audio inputs for Phase 3. Publisher
controls have been verified. VMS recovery checks remain part of Phase 3.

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

## Verified four-camera setup

See the [media manifest](../../tools/camera-simulator/MEDIA.md) for attribution
and [camera configuration](../../tools/camera-simulator/cameras.yaml) for filenames.
With dev running, start the simulator and wait for go2rtc to start after encoding.

```bash
docker compose -f docker-compose.dev.yml --profile simulator up -d --no-build camera-simulator
docker compose -f docker-compose.dev.yml logs --tail 12 camera-simulator
docker compose -f docker-compose.dev.yml exec -T dev python3 tools/camera-simulator/probe.py --seconds 62
docker compose -f docker-compose.dev.yml --profile simulator stop camera-simulator
```

Full mode loops the complete local clips. For short tests prefix the up command
with `SIMULATOR_MODE=test` and omit `--seconds 62` from the probe. This uses
eight-second clips and an 18-second probe. Run the original up command to switch back.
The named `simulator_cache` volume holds separate full and test directories.
Startup verifies each cached profile before FFmpeg publishes it with stream copy.

On 16 December 2026 all seven profiles passed the 62-second full probe and the
18-second test probe with increasing video timestamps. Switching back to full
started seven publishers without encoding again. No VMS streams were registered.

## Local control panel

Open [Camera simulator](http://127.0.0.1:5174) after cache validation.
Every tab controls the same publishers. Use the header for the fleet,
the scene heading for a camera, or the individual main and secondary rows.
Start leaves running publishers alone. Restart replaces every selected publisher
and leaves the relay running. Stop persists across container restarts in the
current mode’s cache until Start or Restart includes that profile.

The settings are configured targets. Flowing means the simulator go2rtc video
packet counter advanced within three seconds on the same receiver. Waiting means
progress has yet to be observed. Stalled means progress ceased on a connected
receiver. Unknown means the relay query failed. Check downstream playback separately.

Read JSON with `GET /api/status`. Use `POST /api/{target}/{action}` with header
`X-Simulator: 1` from localhost. Targets include `cam01_low`, `cam01` and `all`.
Actions are `start`, `stop` and `restart`.

With all seven profiles flowing, run `python3 tools/camera-simulator/check-controls.py`
on the host. This interrupts all simulated feeds. The full-mode check passed for
cam01_low, cam02 and all publishers. Unaffected processes kept their PIDs and
video packet counts advanced. Chromium also confirmed secondary stop and recovery.

## Development workflow

Use an opt-in `simulator` profile in [docker-compose.dev.yml](../../docker-compose.dev.yml).
With the existing dev container running, the intended commands are

```bash
docker compose -f docker-compose.dev.yml --profile simulator up -d camera-simulator
docker compose -f docker-compose.dev.yml --profile simulator stop camera-simulator
```

| Consumer | Address |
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
| cam03 | Escalator | H.264 720p 5 FPS | None | None |
| cam04 | Orient Heights train | H.265 1080p 15 FPS | H.264 360p 10 FPS | AAC on main, G.711 μ-law on secondary |

This gives seven profiles. Add a corridor, warehouse, busy road and optional 4K
profile later for capacity testing.

### Media preparation

- Candidate footage includes [Shibuya Crossing by Basile Morin](https://commons.wikimedia.org/wiki/File:Shibuya_Crossing,_Tokyo,_Japan_(video).webm) and [Traffic on bridge at night](https://commons.wikimedia.org/wiki/File:Traffic_on_bridge_at_night.webm). Review reuse terms before acquisition or redistribution. Track the author, source URL, licence, changes and checksum in a media manifest.
- Keep downloaded footage and generated encodes in a dedicated volume or ignored directory. Allow authorized local footage. Generate substitutes for missing clips so a fresh checkout can run offline once the image is available.
- Extend the [fixture approach](../../tests/performance/ingestion-fixtures.sh) with camera ID, role, expected format, frame number and playback time overlays. Frame numbers and media time wrap with the clip.
- Prepare profiles once and validate them with ffprobe. Regenerate when source content or settings change. Use independent FFmpeg publishers with `-re -stream_loop -1 -c copy` and RTSP over TCP. Stop and reap child processes on shutdown.

## Manual Phase 3 checks

Copy the profile URLs from the [panel](http://127.0.0.1:5174) into the
[Oneberry VMS](http://127.0.0.1:5173) Streams form. Use test cameras only.
Leave recording and detection off. Compare the panel with reader snapshots
and, once migrated, Health. The following are expected outcomes to verify.

| Action | Evidence to capture |
| --- | --- |
| Close Live View with recording and detection off | Reader snapshots show advancing video with zero subscribers. Distinguish relay preloads from ingestion readers. |
| Stop only cam01_low, then restore it | Main packet counts advance with unchanged generation and start time. Secondary retries and resumes in a new generation. |
| Remove the secondary URL in Streams | The secondary reader disappears. Re-adding the URL restores it without resetting main uptime. |
| Restart one camera | Only its profiles lose video and reconnect. |
| Stop all, then Start all | All profiles lose video and recover while the simulator relay stays up. |
| Stop and start the simulator container using Compose | The RTSP server itself disappears. Readers reconnect when the server and publishers return. |
| Restart the VMS | Simulator publishers stay up. The VMS reconnects to all configured profiles. |

Use the internal [snapshot interface](../../include/video/profile_reader.h) in a test
probe for generation and uptime checks. The current Health UI cannot verify these.

## Deferred automation

- **2.5.7** Use a disposable VMS database. Preview additions, skip matches, report conflicts and keep recording off by default. Register twice and verify no duplicates or changes to existing cameras. Keep credentials out of logs.
- **2.5.8** Cover offline fallbacks, default Compose startup without the simulator, RTSP probes across loop boundaries and the recovery scenarios above. Record CPU, memory, descriptors, session counts and recovery times alongside the [Phase 2 measurements](../../tests/performance/ingestion.md). Publish verified startup and cleanup commands in [quickstart.md](../../quickstart.md).

## Follow-up scenarios

Add controlled FPS reduction, stalls, frozen images, format changes and audio
loss after basic recovery works. A stopped publisher tests disconnection.
A stall keeps the connection open without video progress. A frozen scene still
delivers packets and requires image analysis to distinguish it from normal video.
Record whether a test changes the RTSP session so Phase 3 can distinguish
an in-session slowdown from a reconnect.
