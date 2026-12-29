# Oneberry Quickstart

## Local development with Docker Compose

Run these commands from the repository root. The development image includes
the C toolchain, FFmpeg, Node, Go and the patched go2rtc binary. It starts
idle so you can run each server in its own terminal.

```bash
git submodule update --init --recursive
docker compose -f docker-compose.dev.yml up -d --build
docker compose -f docker-compose.dev.yml exec dev bash .devcontainer/setup.sh
```

Alternatively, after initializing submodules, use **Dev Containers: Reopen in
Container** in VS Code. It runs setup automatically. With VS Code, run the
commands below in container terminals and skip the `docker compose ... exec`
lines. The image defaults to UID/GID 1000. On Linux with other IDs, export
`DEV_UID=$(id -u)` and `DEV_GID=$(id -g)` before the first build.

In terminal 1, configure the debug build once, then build and start the
recorder. It launches go2rtc. This example skips optional LiteRT inference
to keep the first build small.

```bash
docker compose -f docker-compose.dev.yml exec dev bash
cmake -S . -B build/Debug -DCMAKE_BUILD_TYPE=Debug -DBUILD_TESTS=ON -DENABLE_LITERT=OFF
cmake --build build/Debug --parallel 4 --target lightnvr
./build/Debug/bin/lightnvr -c /etc/lightnvr/lightnvr.ini --verbose
```

In terminal 2, start Vite with hot reload.

```bash
docker compose -f docker-compose.dev.yml exec dev bash
npm --prefix web run start
```

Open <http://127.0.0.1:5173> and sign in with `admin` / `testadmin`, the
shared password for local development and testing. A fresh development
database starts with `admin` / `admin`; change the password to `testadmin`
after the first sign-in. Never use it on a real installation. For Playwright
tests, set `LIGHTNVR_ADMIN_PASSWORD=testadmin` and
`LIGHTNVR_URL=http://localhost:5173`. Vite proxies API requests to port 18080. Docker binds
the C backend (18080) and RTSP (18554) to localhost. Vite (5173), go2rtc
HTTP/WebSockets (11984) and WebRTC (18555 TCP/UDP) listen on all host IPv4
interfaces. Restrict access to trusted devices because the direct go2rtc
API is unauthenticated.

For LAN WebRTC, set `LIGHTNVR_GO2RTC_EXTERNAL_IP` before Compose starts.
Use the address the browser can reach, for example the Windows LAN IPv4
address for WSL. You can advertise multiple addresses separated by commas.

```bash
export LIGHTNVR_GO2RTC_EXTERNAL_IP="192.168.1.50,127.0.0.1"
docker compose -f docker-compose.dev.yml up -d
```

Replace the example IP and open `http://<host-ip>:5173`. After container
recreation, restart the recorder and Vite. WSL networking and Windows
firewall rules must also allow the published browser ports.

After C changes, stop the recorder with Ctrl+C and repeat the build and
launch commands. To run C tests, build all targets with
`cmake --build build/Debug --parallel 4` and run
`ctest --test-dir build/Debug --output-on-failure`. Rerun setup after
dependency lockfile changes. Rebuild the image after go2rtc or patch changes.

Use `docker compose -f docker-compose.dev.yml down` on the host to stop.
Named volumes keep the build, dependencies, configuration, SQLite database
and recordings. Setup seeds the INI from `config/lightnvr-test.ini` once.
The development defaults include one-day retention.

## Optional camera simulator

The `camera-simulator` service provides four cameras with seven RTSP profiles.
Run these commands **on the host from the repository root** after building the
development image above. The normal development startup leaves the simulator off.

### Download the sample footage

Skip this step if the clips are already in `tools/camera-simulator/media/` or
you want offline test patterns. Each missing clip gets an eight-second pattern.
The four original WebM files total about 139 MiB. See the [media manifest](tools/camera-simulator/MEDIA.md)
for source pages, credits, licences and SHA-256 checksums.

```bash
(
  set -e
  cd tools/camera-simulator/media
  for clip in \
    '5/53/Shibuya_Crossing,_Tokyo,_Japan_(video).webm' \
    '4/4d/Traffic_on_bridge_at_night.webm' \
    '1/16/Escalator_video.webm' \
    '6/6d/Inbound_train_arriving_at_Orient_Heights_station.webm'
  do
    file=${clip##*/}
    if [ ! -f "$file" ]; then
      curl -fL --retry 3 -o "$file.part" "https://upload.wikimedia.org/wikipedia/commons/$clip"
      mv "$file.part" "$file"
    fi
    sha256sum "$file"
  done
)
```

Compare the printed hashes with the manifest. If a download fails, open its
source page and save **Original file** under the exact filename above.
The media directory is ignored by Git.

### Start and verify the cameras

```bash
docker compose -f docker-compose.dev.yml --profile simulator up -d --no-build camera-simulator
docker compose -f docker-compose.dev.yml logs -f --tail 20 camera-simulator
```

The first run encodes the profiles before opening the panel. Later starts
reuse validated files in the `simulator_cache` volume. Press Ctrl+C to leave
the log view. Open [Camera simulator](http://127.0.0.1:5174) and look for
**7 of 7 profiles flowing**. Use **Start all** to resume previously stopped profiles.

With the dev container running, verify all seven RTSP feeds from inside the
Compose network. The probe takes about a minute.

```bash
docker compose -f docker-compose.dev.yml exec -T dev python3 tools/camera-simulator/probe.py --seconds 62
```

In [Oneberry VMS](http://127.0.0.1:5173), open **Streams** and add each
camera manually. Copy the main and secondary URLs from the simulator panel,
for example `rtsp://camera-simulator:8554/cam01_main` and
`rtsp://camera-simulator:8554/cam01_low`. Leave the secondary blank for
`cam03`. Keep recording and detection off for ingestion tests.

### Stop or restart the simulator

Stop just the simulator and keep its cache and the VMS running.

```bash
docker compose -f docker-compose.dev.yml --profile simulator stop camera-simulator
```

Repeat the startup command to bring it back. If you added or replaced clips
while the simulator was running, restart it to check the files and rebuild
affected profiles.

```bash
docker compose -f docker-compose.dev.yml --profile simulator restart camera-simulator
```

For short loops, prefix the startup command with `SIMULATOR_MODE=test`.
This uses a separate cache with up to eight seconds per clip. Omit
`--seconds 62` for the shorter probe. Repeat the original startup command
to return to full clips.

## Native server installation

This guide gets the project running from source on a server and makes it accessible from another device. It also enables built-in motion detection recording.

## What You Need

- Linux host or server
- A separate client device with a browser
- Git
- Node.js and npm for the web build
- Build tools and libraries required by the backend
- FFmpeg libraries, SQLite, libuv, libcurl, mbedTLS, and cJSON

For Debian / Ubuntu, the project build doc lists:

```bash
sudo apt-get update
sudo apt-get install -y \
  build-essential \
  cmake \
  pkg-config \
  git \
  libsqlite3-dev \
  libavcodec-dev \
  libavformat-dev \
  libavutil-dev \
  libswscale-dev \
  libcurl4-openssl-dev \
  libmbedtls-dev \
  libuv1-dev \
  libcjson-dev \
  curl \
  wget
```

If you are connecting from another device, make sure the server can accept inbound traffic on the ports you plan to use:

- `8080` for the web UI and API
- `8554` for RTSP
- `8555` for WebRTC
- `1984` for go2rtc, if installed

## Build and Install

```bash
git clone https://github.com/opensensor/lightnvr.git
cd lightnvr
git submodule update --init --recursive

# Build the web UI
bash scripts/build_web_vite.sh

# Build the backend
bash scripts/build.sh --release

# Install the service and config
sudo bash scripts/install.sh

# Optional: install go2rtc for WebRTC/HLS restreaming
sudo bash scripts/install_go2rtc.sh
```

The main install script installs the service, config, and any built web assets found in `web/dist/`. If you rebuild the web UI later, rerun `bash scripts/build_web_vite.sh` before reinstalling.

If you are using the packaged install, the service name remains `lightnvr`.

## Start the Service

```bash
sudo systemctl enable --now lightnvr
sudo systemctl status lightnvr
```

Open the web UI in your browser:

- `http://<server-ip>:8080`

If you changed the web port in the config, use that port instead.
If you are on the server itself, `localhost` will work too. From another device, always use the server IP or hostname.

If you use a firewall, allow the same ports on the server.

## Motion Detection Setup

For built-in motion recording, configure each camera stream in the web UI:

1. Open `Streams`
2. Add a stream or edit an existing one
3. Enable `Detection Recording`
4. Set `Detection Model` to `Built-in Motion Detection`
5. Adjust the motion sensitivity if needed
6. Save the stream

Important:

- `Built-in Motion Detection` uses the local frame-based motion detector.
- You do not need ONVIF motion events for this mode.
- If you want motion-triggered clips only, disable continuous recording.
- If you want continuous recording plus motion annotations, keep continuous recording enabled.

## Verify It Works

1. Open the live view for the camera.
2. Move an object in the scene.
3. Confirm the motion grid / overlay appears.
4. Check `Recordings` for a detection recording or event marker.

If motion does not trigger:

- Confirm the stream is running.
- Confirm `Detection Recording` is enabled.
- Confirm the model is exactly `motion` / `Built-in Motion Detection`.
- Lower the sensitivity if the scene is too static.
- Make sure the camera feed has normal keyframes and decoded video.

## Optional Docker Path

If you prefer Docker, follow `docs/INSTALLATION.md` and the repository's Docker instructions instead of the source build path above. Keep the config and data directories mounted as persistent volumes so recordings and the database survive container restarts.

## Notes

- The backend service, config paths, and package names still use `lightnvr`.
- The web UI branding has been updated to `Oneberry`.
- Internal storage keys and config identifiers were left unchanged.
