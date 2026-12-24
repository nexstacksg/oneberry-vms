# Benchmark environment checklist

[Methodology](methodology.md) · [Phase 0](../implementation/phase-0-baseline.md)

Follow the [project quickstart](../../../quickstart.md) for Compose, the dev toolchain and the simulator. Check for existing services and volumes first. Use a separate project, non-conflicting ports, private test network, disposable database and isolated local media directories for load and fault tests. Verify the effective mounts and service endpoints before injecting failures.

- Record commit, build profile, optimisations, sanitizer status, FFmpeg and relay versions, stream ceiling and actual runtime camera count. Use a dedicated release build for throughput. Keep the Debug build for correctness tests.
- Start from [test INI](../../../config/lightnvr-test.ini) and [test relay config](../../../config/go2rtc/go2rtc-test.yaml). Verify shared main or secondary input, effective segment duration, faststart, schedules, quotas, cache and sync policy. Record acceleration and any active conversions.
- Describe CPU, memory limit, swap, CPU quota, file and task limits, filesystem, storage device class, array layout, free space, mount options and whether the source shares resources with the recorder. Identify disks by anonymous labels.
- Verify the four-camera, seven-profile fixture with `python3 tools/camera-simulator/probe.py --seconds 62` inside dev. Record codec, FPS, GOP, bitrate distribution, audio and source sequence markers. Use synthetic or authorised fixtures. Verify independent stream instances before claiming a camera count.
- Establish separate generator capacity for higher loads. Duplicating a single relay subscription cannot demonstrate independent upstream connections. Measure client hardware, decoder use, browser, CSS tile dimensions and network conditions.
- Record initial catalog size, cache state, run length, clock alignment, disk reserve and teardown procedure. Keep credentials, identifying media, absolute host paths and private URLs out of artifacts.
