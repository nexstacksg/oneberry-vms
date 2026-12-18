# Local recording development and testing

Use the [Docker Compose quickstart](../../quickstart.md#local-development-with-docker-compose) for the [implementation checklist](TASKS.md). This is a test procedure. Record actual results against the checklist when running it.

## Prepare an isolated environment

Run host commands from the repository root. Use a separate Compose project for disposable configuration, SQLite data and recordings. The commands below add a project name to the quickstart. **Export the same name in every host terminal** before running Compose. Choose a fresh name for a clean run. Stop other stacks using the same ports first.

```bash
export COMPOSE_PROJECT_NAME=oneberry-recording-test
```

On Linux, follow the quickstart's UID/GID instructions if either ID differs from 1000. Use a trusted network. Vite, the unauthenticated go2rtc API and WebRTC listen on all host IPv4 interfaces.

```bash
git submodule update --init --recursive
docker compose -f docker-compose.dev.yml up -d --build
docker compose -f docker-compose.dev.yml exec dev bash .devcontainer/setup.sh
```

Setup seeds the INI once from [the test configuration](../../config/lightnvr-test.ini). Check the active configuration inside the container at `/etc/lightnvr/lightnvr.ini`. The development baseline has **one-day retention**. Record the effective policy for each test. Never connect this stack to a real archive. Compose volumes share host disk capacity, so simulate low space and write failures without filling the host.

## Start the application

In terminal 1, enter the dev container, build the debug recorder and launch it. The recorder starts go2rtc.

```bash
docker compose -f docker-compose.dev.yml exec dev bash
cmake -S . -B build/Debug -DCMAKE_BUILD_TYPE=Debug -DBUILD_TESTS=ON -DENABLE_LITERT=OFF
cmake --build build/Debug --parallel 4 --target lightnvr
./build/Debug/bin/lightnvr -c /etc/lightnvr/lightnvr.ini --verbose
```

In terminal 2, start Vite.

```bash
docker compose -f docker-compose.dev.yml exec dev bash
npm --prefix web run start
```

Open [Oneberry VMS](http://127.0.0.1:5173). Use the fresh development login documented in the quickstart. Vite proxies the API to port 18080. The [Compose configuration](../../docker-compose.dev.yml) sets the recorder timezone to Asia/Singapore. Check schedule boundaries against recorder time. After changing C code, stop the recorder, rebuild and relaunch it.

## Exercise recording with simulated cameras

From a host terminal with the same project name, run the [optional simulator](../../quickstart.md#optional-camera-simulator). Missing media uses offline patterns. Wait for [the simulator panel](http://127.0.0.1:5174) to show seven flowing profiles before running the probe.

```bash
docker compose -f docker-compose.dev.yml --profile simulator up -d --no-build camera-simulator
docker compose -f docker-compose.dev.yml exec -T dev python3 tools/camera-simulator/probe.py --seconds 62
```

- **E07 · Opt-in** — Add a simulated camera from the panel without visiting Recording. Check live view, recording files and database rows before and after restart. The planned result is no recording. Log automatic recording as a baseline failure until D7 is implemented.
- **E03–E04 · Timing** — Explicitly enable recording. Check the 60-second default, a changed system duration, preset counts and custom schedules. Use multiple cameras to verify system-wide changes.
- **E01–E02 · Capacity** — Use controlled timestamps and disposable fixtures for the 20-day capacity and 30-day expiry scenario. Simulate quota, reserve and mount failures separately. Verify preserved footage, independent camera activity and recovery.

## Run automated checks

The [Playwright setup](../../tests/integration/global-setup.ts) checks the recorder binary and requires `go2rtc/go2rtc` before reusing a running recorder. The dev image places go2rtc in `/usr/local/bin`. For full suites, ensure a project-local go2rtc binary is available first. For focused tests that do not need the automatic go2rtc fixtures, set `LIGHTNVR_SKIP_GO2RTC=1` and select only those specs. Setup can change streams and users, so run on disposable data.

In a third dev container shell, build all targets before CTest. Run Playwright with the recorder and Vite running. The UI project requires Chromium and its system dependencies. Install the matching browser with `npx playwright install chromium` if missing.

```bash
docker compose -f docker-compose.dev.yml exec dev bash
cmake --build build/Debug --parallel 4
ctest --test-dir build/Debug --output-on-failure
export LIGHTNVR_TEST_BIN="$PWD/build/Debug/bin/lightnvr"
LIGHTNVR_URL=http://127.0.0.1:18080 npx playwright test --project=api
LIGHTNVR_URL=http://127.0.0.1:5173 npx playwright test --project=ui
```

For E05–E06, record the revision, project name, fresh database or restart state, effective limits, commands, results and any skipped checks. Keep credentials and identifying footage out of test evidence.

## Stop the stack

Stop foreground processes with Ctrl+C. On the host, with the same project name, run the following command.

```bash
docker compose -f docker-compose.dev.yml --profile simulator down
```

Named volumes persist across shutdown. Reuse the project for restart tests or choose a fresh project name for clean installation tests.
