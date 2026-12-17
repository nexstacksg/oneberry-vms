"""Measure synthetic streams through a private relay or a disposable LightNVR backend."""
import argparse
import base64
import configparser
import json
import os
import shutil
from pathlib import Path
import signal
import socket
import sqlite3
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request
from contextlib import ExitStack, suppress

HOST = "127.0.0.1"
# Point this at another build tree to leave a running dev server's binary alone.
BINARY = os.getenv("LIGHTNVR_BIN", "./build/Debug/bin/lightnvr")
NAMES = ("single", "dual", "dual__low")


def port():
    with socket.socket() as sock:
        sock.bind((HOST, 0))
        return sock.getsockname()[1]


def stop(proc):
    try:
        os.killpg(proc.pid, signal.SIGTERM)
        proc.wait(timeout=4)
    except ProcessLookupError:
        pass
    except subprocess.TimeoutExpired:
        os.killpg(proc.pid, signal.SIGKILL)
        proc.wait()


def launch(stack, cwd, *args, env=None):
    proc = subprocess.Popen(args, cwd=cwd, start_new_session=True, env=env,
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
    stack.callback(stop, proc)
    return proc


def streams(api):
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(f"http://{HOST}:{api}/api/streams", timeout=2) as response:
        return json.load(response)


def relay(stack, cwd, sources):
    api, rtsp = port(), port()
    path = cwd / f"{api}.yaml"
    path.write_text(f'api:\n  listen: "{HOST}:{api}"\nrtsp:\n  listen: "{HOST}:{rtsp}"\n'
                    'webrtc:\n  listen: ""\nstreams:\n' +
                    "".join(f"  {n}: {json.dumps(source)}\n" for n, source in sources.items()))
    proc = launch(stack, cwd, "go2rtc", "-config", str(path))
    for _ in range(50):
        if proc.poll() is not None:
            raise RuntimeError("test relay exited")
        try:
            data = streams(api)
            if set(sources).issubset(data):
                return proc, api, f"rtsp://{HOST}:{rtsp}"
        except OSError:
            pass
        time.sleep(.1)
    raise TimeoutError("test relay startup")


def sample(proc, api, upstream):
    info = streams(api)
    origin = streams(upstream)
    root = Path(f"/proc/{proc.pid}")
    ticks = (root / "stat").read_text().split()
    return dict(cpu=sum(map(int, ticks[13:15])) / os.sysconf("SC_CLK_TCK"),
                rss_kib=int((root / "statm").read_text().split()[1]) * os.sysconf("SC_PAGE_SIZE") // 1024,
                fds=len(list((root / "fd").iterdir())),
                consumers=[len(info[n].get("consumers") or []) for n in NAMES],
                upstream=[len(origin[n].get("consumers") or []) for n in NAMES],
                received=sum(p.get("bytes_recv", 0) for n in NAMES for p in info[n].get("producers") or []))


def measure(proc, api, upstream, seconds):
    start = time.monotonic()
    first = sample(proc, api, upstream)
    remaining = seconds
    while remaining > 30:
        time.sleep(30)
        remaining -= 30
        current = sample(proc, api, upstream)
        print("sample", seconds - remaining, current, flush=True)
        if current["consumers"] != first["consumers"] or current["upstream"] != first["upstream"]:
            raise RuntimeError("Session count changed during sampling")
    time.sleep(remaining)
    last = sample(proc, api, upstream)
    elapsed = time.monotonic() - start
    last["cpu_pct"] = round(100 * (last.pop("cpu") - first["cpu"]) / elapsed, 2)
    last["rx_kbps"] = round(.008 * (last.pop("received") - first["received"]) / elapsed)
    return last


def check_secondary(api, url):
    """Replace, remove and restore the low alias with a live main consumer."""
    def main_id():
        return streams(api)["dual"]["producers"][0]["id"]

    original = main_id()
    for source in ("single", None, "dual__low"):
        query = {"src": "dual__low"} if not source else {
            "name": "dual__low", "src": f"{url}/{source}"}
        request = urllib.request.Request(
            f"http://{HOST}:{api}/api/streams?" + urllib.parse.urlencode(query),
            method="PUT" if source else "DELETE")
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=3):
            pass
        current = streams(api)
        if main_id() != original or ("dual__low" in current) != bool(source):
            raise RuntimeError("relay lifecycle mismatch")
        if source and current["dual__low"]["producers"][0]["url"] != query["src"]:
            raise RuntimeError("stale secondary source")
    print("Secondary replacement, removal and restore kept the main producer ID")


def wait_for(check, label, timeout=20):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            if check():
                return
        except (OSError, KeyError, IndexError):
            pass
        time.sleep(.25)
    raise TimeoutError(label)


def probe(path):
    return json.loads(subprocess.check_output([
        "ffprobe", "-v", "error", "-show_packets", "-show_data_hash", "sha256",
        "-show_entries", "stream=codec_type,codec_name,start_time,duration,width,height:"
        "packet=stream_index,pts_time,dts,flags,data_hash", "-of", "json", path]))


def check_playback(path, result):
    for i, track in enumerate(result["streams"]):
        packets = [p for p in result["packets"] if p["stream_index"] == i]
        if track["codec_type"] == "video" and "K" not in packets[0]["flags"]:
            raise RuntimeError("Segment did not start at a keyframe")
        if any(a["dts"] >= b["dts"] for a, b in zip(packets, packets[1:])):
            raise RuntimeError("Non-monotonic DTS")
    subprocess.run(["ffmpeg", "-v", "error", "-xerror", "-i", path, "-f", "null", "-"],
                   check=True, timeout=20)


def inspect_segments(directory, media, audio):
    for name in NAMES[:2]:
        # Exclude the open file and the initial partial segment.
        files = sorted((directory / name).rglob("*.mp4"))[1:-1]
        if len(files) < 2:
            raise RuntimeError(f"Too few completed segments for {name}")
        # Packet order survives remuxing even when HEVC presentation order differs.
        source = probe(media / f"{name}.mkv")
        hashes = [p["data_hash"] for p in source["packets"] if p["stream_index"] == 0]
        if len(set(hashes)) != len(hashes):
            raise RuntimeError("Fixture packets must identify unique frame positions")
        position = {digest: i for i, digest in enumerate(hashes)}
        previous = None
        breaks = 0
        for path in files:
            result = probe(path)
            check_playback(path, result)
            tracks = result["streams"]
            if [t["codec_type"] for t in tracks] != (["video", "audio"] if audio else ["video"]):
                raise RuntimeError(f"Unexpected tracks for {name}")
            video = [p for p in result["packets"] if p["stream_index"] == 0]
            for packet in video:
                index = position[packet["data_hash"]]
                if previous is not None and index != (previous + 1) % len(hashes):
                    breaks += 1
                previous = index
            pts = sorted(float(p["pts_time"]) for p in video)
            gap = max(b - a for a, b in zip(pts, pts[1:]))
            print(name, "frames", len(pts), "max video PTS step ms", round(gap * 1000, 2),
                  "tracks", [t["codec_name"] for t in tracks])
            if audio:
                start = [float(t["start_time"]) for t in tracks]
                end = [t0 + float(t["duration"]) for t0, t in zip(start, tracks)]
                print("absolute A/V start and end differences ms",
                      round(abs(start[1] - start[0]) * 1000, 2),
                      round(abs(end[1] - end[0]) * 1000, 2))
        print(name, "video sequence breaks including segment boundaries", breaks)


def check_profile_recovery(camera, restart, url):
    import yaml
    inventory = yaml.safe_load(Path("tools/camera-simulator/cameras.yaml").read_text())
    expected = {}
    for name, config in inventory.items():
        if not config["enabled"]:
            continue
        profiles = config["profiles"]
        expected[name] = {"secondary" if k == "low" else k: v for k, v in profiles.items()}
        camera(data=dict(name=name, url=f"{url}/{name}_main", record=False,
                         detection_based_recording=False, enabled=True, streaming_enabled=True,
                         secondary_url=f"{url}/{name}_low" if "low" in profiles else ""))

    def health():
        rows = camera(endpoint="health?sparklines=true")["streams_detail"]
        return {row["name"]: row["profiles"] for row in rows}

    def ready():
        data = health()
        return data.keys() == expected.keys() and all(
            data[name].keys() == roles.keys() and all(
                p["status"] == "up" and p["subscribers"] == 0 and
                p["video_bitrate_bps"] and p["current_fps"] and
                abs(p["current_fps"] - roles[role]["fps"]) < 1 and
                p.get("codec") == roles[role]["codec"] and
                f"{p.get('width')}x{p.get('height')}" == roles[role]["size"]
                for role, p in data[name].items())
            for name, roles in expected.items())

    wait_for(ready, "initial profile rates", 75)
    name = next(n for n, roles in expected.items() if "secondary" in roles)
    initial = health()[name]["main"]
    camera(name, {"secondary_url": ""})
    wait_for(lambda: "secondary" not in health()[name], "secondary removal")
    camera(name, {"secondary_url": f"{url}/{name}_low"})
    wait_for(ready, "secondary recovery", 75)
    current = health()[name]["main"]
    if current["generation"] != initial["generation"] or current["uptime_seconds"] <= initial["uptime_seconds"]:
        raise RuntimeError("Main reader interrupted by secondary edit")
    print("Secondary replacement preserved main uptime", flush=True)
    restart()
    wait_for(ready, "profile rates after VMS restart", 90)
    print("Recovered", sum(map(len, expected.values())), "profiles after VMS restart")


def track_test_relay(stack, proc, binary):
    # The managed relay has its own process group. Pin its identity before
    # crashing the parent so cleanup can stop only this test's orphan.
    for children in Path(f"/proc/{proc.pid}/task").glob("*/children"):
        for child in children.read_text().split():
            with suppress(ProcessLookupError, FileNotFoundError):
                fd = os.pidfd_open(int(child))
                stack.callback(os.close, fd)
                if Path(f"/proc/{child}/exe").samefile(binary):
                    def cleanup():
                        with suppress(ProcessLookupError):
                            signal.pidfd_send_signal(fd, signal.SIGTERM)
                    stack.callback(cleanup)
                    return
    raise RuntimeError("Managed test relay missing")


def validate_profiles(cwd, camera, proc, api, upstream, rtsp, restart):
    # Compare one full loop (two consecutive sampler windows) to decoded video.
    expected = {}
    for name, count in zip(NAMES, (200, 150, 100)):
        path = cwd / "media" / f"{name}.mkv"
        frames = json.loads(subprocess.check_output([
            "ffprobe", "-v", "error", "-select_streams", "v:0", "-show_frames",
            "-show_entries", "frame=pkt_size,pts", "-of", "json", path]))["frames"]
        if len(frames) != count or max(int(f["pkt_size"]) for f in frames) <= 512:
            raise RuntimeError(f"Invalid fixture for {name}")
        if name == "single":
            intervals = [b["pts"] - a["pts"] for a, b in zip(frames, frames[1:])]
            if max(intervals) < 1.5 * min(intervals):
                raise RuntimeError("Expected variable frame intervals")
        expected[name] = (count / 10, sum(int(f["pkt_size"]) for f in frames) * 8 / 10)

    def profiles():
        rows = camera(endpoint="health?sparklines=true")["streams_detail"]
        data = {row["name"]: row["profiles"] for row in rows}
        return [data["single"]["main"], data["dual"]["main"], data["dual"]["secondary"]]

    def check(label, consumers):
        def connected():
            state = sample(proc, api, upstream)
            return state["consumers"] == consumers and state["upstream"] == [1, 1, 1]

        wait_for(connected, label + " sessions", 60)
        wait_for(lambda: all(p["current_fps"] for p in profiles()), label + " rates", 60)
        previous = profiles()
        windows = []
        # Drop the window straddling the consumer change.
        for _ in range(3):
            wait_for(lambda: all(p["uptime_seconds"] > old["uptime_seconds"]
                                 for p, old in zip(profiles(), previous)), label + " sample")
            current = profiles()
            if not connected() or any(
                    p["generation"] != old["generation"] or
                    not 4 <= p["uptime_seconds"] - old["uptime_seconds"] <= 6 or
                    not p["current_fps"] or not p["video_bitrate_bps"]
                    for p, old in zip(current, previous)):
                raise RuntimeError(label + " interrupted")
            windows.append(current)
            previous = current
        for name, a, b in zip(NAMES, *windows[-2:]):
            fps, bps = expected[name]
            measured = (a["current_fps"] + b["current_fps"]) / 2
            bitrate = (a["video_bitrate_bps"] + b["video_bitrate_bps"]) / 2
            print(label, name, round(measured, 2), "fps", round(bitrate / 1000), "kbit/s", flush=True)
            if abs(measured - fps) >= 1 or abs(bitrate / bps - 1) > .1:
                raise RuntimeError(f"{name} expected {fps} fps and {bps} bit/s")

    check("idle", [2, 2, 2])
    print("Killing disposable VMS process group", flush=True)
    proc = restart()
    check("restart", [2, 2, 2])
    with ExitStack() as decoders:
        for name in NAMES:
            launch(decoders, cwd, "ffmpeg", "-v", "error", "-rtsp_transport", "tcp",
                   "-i", f"rtsp://{HOST}:{rtsp}/{name}", "-map", "0:v", "-f", "null", "-")
        check("decode", [3, 3, 3])
        for name in NAMES[:2]:
            camera(name, {"record": True})

        # Relay consumer counts cannot show a shared recorder starting.
        def recorders(field):
            rows = camera(endpoint="health?sparklines=true")["streams_detail"]
            return {row["name"] for row in rows if row[field]} == set(NAMES[:2])

        wait_for(lambda: recorders("recorder_session_active"), "recording start after restart", 10)
        check("decode + recording", [3, 3, 3])
    check("recording", [2, 2, 2])
    wait_for(lambda: recorders("recorder_writing"), "completed segments", 25)


def validate_faults(cwd, camera, proc, api, upstream, url, db_path, relay_binary, restart,
                    publishers, publish):
    """Interrupt inputs under a recorder. Check gaps, isolation and release."""
    def row(name):
        rows = camera(endpoint="health?sparklines=true")["streams_detail"]
        return next(r for r in rows if r["name"] == name)

    db = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)

    def recordings(name):
        return db.execute("SELECT id, file_path, start_time, end_time, is_complete FROM recordings "
                          "WHERE stream_name=? ORDER BY id", (name,)).fetchall()

    def completed(name, after=0, count=1):
        return len([r for r in recordings(name) if r[0] > after and r[4]]) >= count

    def newest(name):
        return recordings(name)[-1][0]

    def video(path):
        result = probe(path)
        check_playback(path, result)
        return next(t for t in result["streams"] if t["codec_type"] == "video")

    def sessions(consumers, label, timeout=60):
        wait_for(lambda: (s := sample(proc, api, upstream))["consumers"] == consumers
                 and s["upstream"] == [1, 1, 1], label, timeout)

    def relay_api(method, name):
        request = urllib.request.Request(
            f"http://{HOST}:{api}/api/streams?" + urllib.parse.urlencode({"src": name}), method=method)
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=5):
            pass

    def check_transitions():
        """Walk the dual camera through every schedule and trigger change."""
        hours = [False] * 168
        now = time.localtime()
        # Include the next hour so a run crossing the hour stays inside.
        slot = ((now.tm_wday + 1) % 7) * 24 + now.tm_hour
        current = [i in (slot, (slot + 1) % 168) for i in range(168)]

        def runtime():
            state = camera("dual/recording")
            return state["capture_method"] if state["recording_active"] else None

        def trigger(expected, label):
            """A new segment and the runtime API agree on the trigger."""
            last = newest("dual")
            wait_for(lambda: newest("dual") > last and runtime() == expected and db.execute(
                "SELECT trigger_type FROM recordings WHERE id=?", (newest("dual"),)).fetchone()[0]
                == expected, label, 40)

        def idle(label):
            wait_for(lambda: runtime() is None, label, 30)
            last = newest("dual")
            time.sleep(4)
            if newest("dual") != last:
                raise RuntimeError(label + ": recorded while idle")

        camera("dual", {"record": False, "record_on_schedule": False})
        idle("automatic recording off")
        camera("dual/recording", {"action": "start"}, method="POST")
        trigger("manual", "manual start")
        session = newest("dual")
        camera("dual", {"recording_schedule": hours})
        camera("dual", {"record_on_schedule": True, "recording_schedule": current, "record": False})
        trigger("manual", "manual session after schedule edits")
        contiguous("dual", session)
        camera("dual/recording", {"action": "stop"}, method="POST")
        idle("manual stop")

        camera("dual", {"record": True, "record_on_schedule": False})
        trigger("continuous", "continuous start")
        session = newest("dual")
        camera("dual", {"record_on_schedule": True, "recording_schedule": current})
        trigger("scheduled", "continuous to scheduled")
        camera("dual", {"record_on_schedule": False})
        trigger("continuous", "scheduled to continuous")
        wait_for(lambda: completed("dual", session, 2), "reclassified segments", 40)
        contiguous("dual", session)
        if db.execute("SELECT trigger_type FROM recordings WHERE id=?", (session,)).fetchone()[0] != "continuous":
            raise RuntimeError("An earlier segment was reclassified")
        camera("dual", {"record_on_schedule": True, "recording_schedule": hours})
        idle("schedule excluding now")
        camera("dual", {"recording_schedule": current})
        trigger("scheduled", "allowed hour")
        if db.execute("SELECT COUNT(*) FROM recordings WHERE stream_name='dual' AND is_complete=0").fetchone()[0] > 1:
            raise RuntimeError("More than one automatic writer")
        camera("dual", {"record_on_schedule": False})
        trigger("continuous", "schedule restriction removed")
        print("Manual, continuous and scheduled transitions matched", flush=True)

    try:
        camera("dual", {"record": True, "recording_quality": "low"})
        camera("single", {"record": True})
        wait_for(lambda: completed("single") and completed("dual"), "first segments", 45)

        # Audio edits renegotiate tracks. A silent source records video only.
        def audio_tracks(expected, label):
            def settled():
                done = [r for r in recordings("single") if r[4]]
                kinds = [t["codec_type"] for t in probe(done[-1][1])["streams"]]
                return kinds == ["video"] + ["audio"] * expected
            wait_for(settled, label, 60)

        audio_tracks(1, "audio on")
        readers = row("single")["profiles"]["main"]["generation"]
        first = newest("single")
        camera("single", {"record_audio": False})
        audio_tracks(0, "audio off")
        camera("single", {"record_audio": True})
        audio_tracks(1, "audio restored")
        if row("single")["profiles"]["main"]["generation"] != readers:
            raise RuntimeError("Audio edit interrupted the reader")
        done = [r for r in recordings("single") if r[0] >= first and r[4]]
        if any(b[2] - a[3] > 1 for a, b in zip(done, done[1:])):
            raise RuntimeError("Audio edit left a recording gap")
        stop(publishers["single"])
        publish("single", "single", "-an")
        audio_tracks(0, "video-only source")
        sessions([2, 2, 2], "audio changes left extra inputs")
        print("Audio off, on and missing recorded the expected tracks", flush=True)

        # The source disappears, then returns with a different codec and size.
        low = row("dual")["profiles"]["secondary"]["generation"]
        gaps = row("single")["recording_gaps"]
        stop(publishers["single"])
        wait_for(lambda: recordings("single")[-1][4], "segment finalized on disconnect", 30)
        last = newest("single")
        time.sleep(8)
        if newest("single") != last:
            raise RuntimeError("Recorded a segment without video")
        publish("single", "dual")
        wait_for(lambda: completed("single", last, 2), "recording after format change", 90)
        track = video(next(r[1] for r in recordings("single") if r[0] > last and r[4]))
        if (track["codec_name"], track["width"]) != ("hevc", 1920):
            raise RuntimeError(f"Stale codec after reconnect: {track}")
        before = next(r for r in recordings("single") if r[0] == last)
        after = next(r for r in recordings("single") if r[0] > last)
        if video(before[1])["codec_name"] != "h264" or after[2] - before[3] < 8:
            raise RuntimeError("Timeline hides the outage")
        if row("single")["recording_gaps"] <= gaps:
            raise RuntimeError("Recording gap was not reported")
        if row("dual")["profiles"]["secondary"]["generation"] != low:
            raise RuntimeError("One camera's outage interrupted another")
        print("Disconnect and codec change: finalized, gap", after[2] - before[3], "s, resumed as hevc", flush=True)

        # An unreachable secondary must not turn into a main recording.
        stop(publishers["dual__low"])
        wait_for(lambda: recordings("dual")[-1][4], "secondary segment finalized", 30)
        last, main = newest("dual"), row("dual")["profiles"]["main"]["generation"]
        time.sleep(12)
        if newest("dual") != last or camera("dual")["recording_quality"] != "low":
            raise RuntimeError("Offline secondary changed the selected profile")
        publish("dual__low", "dual__low")
        wait_for(lambda: completed("dual", last), "secondary recovery", 60)
        if video(next(r[1] for r in recordings("dual") if r[0] > last))["width"] != 640:
            raise RuntimeError("Recovered with the wrong profile")
        if row("dual")["profiles"]["main"]["generation"] != main:
            raise RuntimeError("Secondary outage interrupted main")
        print("Secondary outage kept its selection and the main reader", flush=True)

        # Live View is one output. Turning it off must not touch the readers,
        # the recorder or health reporting.
        def playback(name):
            try:
                camera(endpoint=f"stream.m3u8?src={name}", base="go2rtc/api", raw=True)
            except urllib.error.HTTPError as exc:
                return exc.code
            return 200

        def steady(label, seconds=12):
            """Both readers keep their session and keep receiving video."""
            first = row("dual")["profiles"]
            time.sleep(seconds)
            last = row("dual")["profiles"]
            for role in ("main", "secondary"):
                if (last[role]["generation"] != generations[role] or not last[role]["current_fps"]
                        or last[role]["uptime_seconds"] <= first[role]["uptime_seconds"]):
                    raise RuntimeError(f"{label}: {role} reader interrupted")
            if sample(proc, api, upstream)["upstream"] != [1, 1, 1]:
                raise RuntimeError(f"{label}: camera session count changed")

        def contiguous(name, first):
            done = [r for r in recordings(name) if r[0] >= first and r[4]]
            if len(done) < 2 or any(b[2] - a[3] > 1 for a, b in zip(done, done[1:])):
                raise RuntimeError(f"Recording gap: {[r[2:4] for r in done]}")

        generations = {k: v["generation"] for k, v in row("dual")["profiles"].items()}
        wait_for(lambda: playback("dual") == 200, "live playback", 30)
        last = newest("dual")
        camera("dual", {"streaming_enabled": False})
        wait_for(lambda: playback("dual") == 403 and playback("dual__low") == 403,
                 "live playback refused")
        steady("Live View off")
        wait_for(lambda: completed("dual", last, 2), "segments with Live View off", 45)
        contiguous("dual", last)
        camera("dual", {"record": False})
        wait_for(lambda: not row("dual")["recorder_session_active"], "recorder stop", 30)
        steady("No outputs")
        if any(p["subscribers"] for p in row("dual")["profiles"].values()):
            raise RuntimeError("Recorder left its subscription behind")
        camera("dual", {"record": True})
        last = newest("dual")
        wait_for(lambda: completed("dual", last), "recording started with Live View off", 45)
        camera("dual", {"streaming_enabled": True})
        wait_for(lambda: playback("dual") == 200, "live playback restored", 30)
        steady("Live View restored", 6)
        print("Live View off refused playback and left both readers and recording alone", flush=True)

        check_transitions()

        # Losing one relay alias is repaired without touching the other role.
        before = row("dual")["profiles"]
        relay_api("DELETE", "dual__low")
        wait_for(lambda: "dual__low" not in streams(api), "alias removal")
        wait_for(lambda: (p := row("dual")["profiles"])["secondary"]["generation"]
                 > before["secondary"]["generation"] and p["secondary"]["current_fps"],
                 "secondary alias repair", 240)
        current = row("dual")["profiles"]["main"]
        if (current["generation"] != before["main"]["generation"] or
                current["uptime_seconds"] <= before["main"]["uptime_seconds"]):
            raise RuntimeError("Secondary repair interrupted main")
        last = newest("dual")
        wait_for(lambda: completed("dual", last), "recording after alias repair", 60)
        print("Missing secondary alias repaired without interrupting main", flush=True)

        # Hold the relay down across several retries. Cameras must see no VMS
        # connection until the relay is back.
        last = newest("single")
        children = [c for f in Path(f"/proc/{proc.pid}/task").glob("*/children") for c in f.read_text().split()]
        relays = [int(c) for c in children if Path(f"/proc/{c}/exe").samefile(relay_binary)]
        held = relay_binary.with_name("held")
        relay_binary.rename(held)
        os.kill(relays[0], signal.SIGKILL)

        def origin():
            data = streams(upstream)
            return [len(data[n].get("consumers") or []) for n in NAMES]

        wait_for(lambda: origin() == [0, 0, 0], "relay sessions closed", 20)
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            if origin() != [0, 0, 0]:
                raise RuntimeError("VMS opened a direct camera session")
            time.sleep(.2)
        for name in NAMES[:2]:
            for role, profile in row(name)["profiles"].items():
                if profile["failure"] != "relay_unavailable":
                    raise RuntimeError(f"{name} {role} reported {profile['failure']}")
        if newest("single") != last:
            raise RuntimeError("Recorded a segment without the relay")
        held.rename(relay_binary)
        # A revived relay may omit a Live View preload. Require readers only.
        wait_for(lambda: (s := sample(proc, api, upstream))["upstream"] == [1, 1, 1]
                 and min(s["consumers"]), "relay recovery", 240)
        wait_for(lambda: completed("single", last, 2) and completed("dual", last, 1),
                 "recording after relay loss", 90)
        wait_for(lambda: not any(p["failure"] for n in NAMES[:2] for p in row(n)["profiles"].values()),
                 "failures cleared")
        ranges = [r for r in recordings("single") if r[0] >= last]
        print("Relay held down 60 s: no camera sessions, gap",
              [b[2] - a[3] for a, b in zip(ranges, ranges[1:]) if a[3]], "s, recovered", flush=True)

        # A disk that stops accepting writes costs its recorder footage only.
        last = newest("single")
        before = {n: row(n)["profiles"] for n in NAMES[:2]}
        rss = sample(proc, api, upstream)["rss_kib"]
        (cwd / "stall").write_text("/single/")
        time.sleep(20)
        grown = sample(proc, api, upstream)["rss_kib"] - rss
        stalled = newest("single")
        (cwd / "stall").unlink()
        wait_for(lambda: completed("single", stalled, 2), "recording after the disk stall", 60)
        for name in NAMES[:2]:
            for role, profile in row(name)["profiles"].items():
                if profile["generation"] != before[name][role]["generation"]:
                    raise RuntimeError("Disk stall interrupted a reader")
        done = [r for r in recordings("single") if r[0] >= last and r[4]]
        gap, preceding = max((b[2] - a[3], a) for a, b in zip(done, done[1:]))
        media_seconds = float(video(preceding[1])["duration"])
        indexed_seconds = preceding[3] - preceding[2]
        # The timeline has whole-second precision. A blocked write must not
        # extend the indexed range past the MP4's last presentation time.
        if indexed_seconds > media_seconds + 1:
            raise RuntimeError(f"Stalled segment indexed {indexed_seconds}s for {media_seconds}s of video")
        if gap < 5:
            raise RuntimeError(f"Timeline hides the disk stall: {[r[2:4] for r in done]}")
        # One queue is capped at 16 MiB. The rest is allocator noise under ASan.
        if grown > 96 * 1024:
            raise RuntimeError(f"Stalled recorder grew RSS by {grown} KiB")
        contiguous("dual", next(r[0] for r in recordings("dual") if r[2] >= done[0][2]))
        print("Disk stall 20 s: gap", gap, "s, RSS growth", grown, "KiB, peers unaffected", flush=True)

        # Saved state alone must bring the readers back.
        camera("single", {"record": False})
        camera("dual", {"streaming_enabled": False, "record": False})
        wait_for(lambda: not row("dual")["recorder_session_active"], "recorders stopped", 30)
        proc = restart()
        wait_for(lambda: all(p["current_fps"] and not p["subscribers"]
                             for p in row("dual")["profiles"].values()),
                 "readers after restart with Live View off", 90)
        generations = {k: v["generation"] for k, v in row("dual")["profiles"].items()}
        steady("Restart with Live View off", 6)
        if playback("dual") != 403:
            raise RuntimeError("Restart ignored the saved Live View setting")
        check_transitions()
        steady("Transitions after restart", 6)
        camera("single", {"record": True})
        camera("dual", {"record": True, "streaming_enabled": True})
        wait_for(lambda: row("single")["recorder_session_active"], "recording after restart", 30)
        print("Restart with Live View off started both readers and repeated the transitions", flush=True)

        camera("dual", {"enabled": False})
        wait_for(lambda: not row("dual")["recorder_session_active"], "recorder stop on disable", 30)
        camera("single", {"record": False})
        wait_for(lambda: not db.execute("SELECT 1 FROM recordings WHERE is_complete=0").fetchone(),
                 "no unfinished recordings", 20)
        files = {r[1] for r in recordings("single") + recordings("dual")}
        for path in files:
            video(path)
        if "Error writing" in (cwd / "lightnvr.log").read_text(errors="replace"):
            raise RuntimeError("The muxer rejected frames")
        print("All", len(files), "segments decode cleanly with keyframe starts")
    finally:
        db.close()


def run_backend(stack, cwd, upstream, url, disable_audio, recovery=False, validate=False,
                faults=None):
    # Use a fresh database and random ports. The managed relay uses /go2rtc.
    cfg = configparser.ConfigParser(inline_comment_prefixes=(";",))
    cfg.read_string(Path("config/lightnvr-test.ini").read_text().replace("/tmp/lightnvr-test", str(cwd)))
    web = cfg["web"]
    web.update({"port": str(port()), "audio_disabled": str(disable_audio).lower()})
    relay_cfg = cfg["go2rtc"]
    # A private copy lets a test hold the relay down by moving it away.
    relay_binary = cwd / "bin" / "go2rtc"
    relay_binary.parent.mkdir()
    shutil.copy2(shutil.which("go2rtc"), relay_binary)
    env = dict(os.environ)
    if faults:
        # Block writes to recordings whose path contains the text in cwd/stall.
        library = cwd / "stall.so"
        subprocess.run(["cc", "-shared", "-fPIC", "-o", library,
                        "tests/performance/stall-writes.c", "-ldl"], check=True)
        env.update(LD_PRELOAD=str(library), STALL_FILE=str(cwd / "stall"),
                   ASAN_OPTIONS=env.get("ASAN_OPTIONS", "") + ":verify_asan_link_order=0")
    relay_cfg.update({"binary_path": str(relay_binary), "api_port": str(port()),
                      "rtsp_port": str(port()), "webrtc_port": str(port())})
    api = relay_cfg["api_port"] + "/go2rtc"
    ini = cwd / "test.ini"
    with ini.open("w") as output:
        cfg.write(output)
    proc = launch(stack, Path.cwd(), BINARY, "-c", str(ini), env=env)
    auth = base64.b64encode(f'{web["username"]}:{web["password"]}'.encode()).decode()
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def camera(name="", data=None, *, endpoint="streams", base="api", method=None, raw=False):
        if proc.poll() is not None:
            raise RuntimeError("Test backend exited")
        endpoint = f'http://{HOST}:{web["port"]}/{base}/{endpoint}'
        req = urllib.request.Request(endpoint + ("/" + name if name else ""),
                                     data=json.dumps(data).encode() if data else None,
                                     method=method or (("PUT" if name else "POST") if data else "GET"),
                                     headers={"Authorization": "Basic " + auth,
                                              "Content-Type": "application/json"})
        with client.open(req, timeout=10) as response:
            return response.read() if raw else json.load(response)

    wait_for(lambda: streams(api) is not None and camera() is not None, "backend startup", 45)

    def restart():
        nonlocal proc
        if validate:
            track_test_relay(stack, proc, relay_cfg["binary_path"])
            os.killpg(proc.pid, signal.SIGKILL)
            if proc.wait(timeout=10) != -signal.SIGKILL:
                raise RuntimeError("Expected abrupt VMS exit")
        else:
            proc.terminate()
            if proc.wait(timeout=60) != 0:
                raise RuntimeError("VMS shutdown failed")
        proc = launch(stack, Path.cwd(), BINARY, "-c", str(ini), env=env)
        wait_for(lambda: streams(api) is not None and camera() is not None, "VMS restart", 60)
        return proc

    if recovery:
        check_profile_recovery(camera, restart, url)
        return

    for name in NAMES[:2]:
        camera(data=dict(name=name, url=f"{url}/{name}", record=False, record_audio=True,
                         enabled=True, streaming_enabled=True, segment_duration=10,
                         codec="h264" if name == "single" else "h265",
                         secondary_url=f"{url}/dual__low" if name == "dual" else ""))

    if validate:
        validate_profiles(cwd, camera, proc, api, upstream, relay_cfg["rtsp_port"], restart)
        return

    if faults:
        validate_faults(cwd, camera, proc, api, upstream, url, cfg["database"]["path"],
                        relay_binary, restart, *faults)
        return

    for recording, seconds in ((False, int(os.getenv("INGESTION_IDLE_SECONDS", "10"))), (True, 35)):
        if recording:
            for name in NAMES[:2]:
                camera(name, {"record": True})
        # Each profile has one relay preload and one ingestion reader.
        expected = [2, 2, 2]
        wait_for(lambda: sample(proc, api, upstream)["consumers"] == expected, "relay consumers")
        time.sleep(5)
        print("before", sample(proc, api, upstream), flush=True)
        last = measure(proc, api, upstream, seconds)
        print("record", recording, last, flush=True)
        if last["consumers"] != expected or last["upstream"] != [1, 1, 1]:
            raise RuntimeError("Unexpected session count")

    inspect_segments(Path(cfg["storage"]["mp4_path"]), cwd / "media", not disable_audio)
    # Replay the restart-sensitive settings sent unchanged by the Streams form.
    saved = camera("dual")
    fields = ("segment_duration", "detection_based_recording", "detection_model",
              "detection_threshold", "detection_interval", "pre_detection_buffer",
              "post_detection_buffer", "record", "record_audio", "streaming_enabled")
    unchanged = {k: saved[k] for k in fields}
    main = streams(api)["dual"]["producers"][0]
    for source in ("single", "", "dual__low"):
        target = f"{url}/{source}" if source else ""
        camera("dual", dict(unchanged, secondary_url=target))

        def applied():
            state = streams(api)
            low = state.get("dual__low")
            if not target:
                return low is None
            return (low and low["producers"][0].get("url") == target
                    and len(low.get("consumers") or []) == 2)

        wait_for(applied, "secondary relay update")
        current = streams(api)["dual"]["producers"][0]
        if current.get("id") != main["id"] or (camera("dual").get("secondary_url") or "") != target:
            raise RuntimeError("Secondary edit interrupted main or failed to persist")
    print("Secondary updates preserved the main producer", flush=True)

    with sqlite3.connect(f"file:{cfg['database']['path']}?mode=ro", uri=True) as db:
        def rows():
            return db.execute("SELECT id, file_path, start_time, end_time, is_complete "
                              "FROM recordings WHERE stream_name='dual' ORDER BY id DESC").fetchall()

        def switch(quality, width):
            previous_id = rows()[0][0]
            camera("dual", {"recording_quality": quality})
            wait_for(lambda: camera("dual")["recording_quality"] == quality, "quality PUT")
            if quality == "low":
                try:
                    camera("dual", {"secondary_url": ""})
                except urllib.error.HTTPError as exc:
                    if exc.code != 400:
                        raise
                else:
                    raise RuntimeError("Removed the active recording profile")
            wait_for(lambda: any(r[0] > previous_id and r[4] for r in rows()), "new segment", 35)
            _, path, start, end, _ = next(r for r in rows() if r[0] > previous_id and r[4])
            result = probe(path)
            check_playback(path, result)
            tracks = result["streams"]
            if tracks[0]["width"] != width or end <= start:
                raise RuntimeError("Unexpected profile or timeline range")
            if [t["codec_name"] for t in tracks[1:]] != ([] if disable_audio else ["aac"]):
                raise RuntimeError("Unexpected recording audio")
            if sample(proc, api, upstream)["consumers"] != [2, 2, 2]:
                raise RuntimeError("Quality switch opened another input")
            print("Recorded", quality, width, "tracks", [t["codec_name"] for t in tracks],
                  "duration", [t["duration"] for t in tracks], flush=True)

        switch("low", 640)
        switch("high", 1920)
        camera("dual", {"record_on_schedule": True, "recording_schedule": [False] * 168})
        wait_for(lambda: all(r[4] for r in rows()), "scheduled stop", 20)
        camera("single", {"record": False})
        wait_for(lambda: not db.execute("SELECT 1 FROM recordings WHERE is_complete=0").fetchone(),
                 "recording stop", 20)
        if sample(proc, api, upstream)["consumers"] != [2, 2, 2]:
            raise RuntimeError("Stopping recording interrupted ingestion")
        print("Schedule and explicit stop preserved readers")


def run_readers(stack, cwd, url):
    # Keep sanitizer quarantine and unrelated backend services out of RSS.
    binary = cwd / "readers"
    subprocess.run(["cc", "-O2", "-Iinclude", "-ffunction-sections", "-Wl,--gc-sections",
                    "tests/performance/ingestion-readers.c", "src/core/url_utils.c",
                    "src/video/stream_profile.c", "src/video/profile_reader.c",
                    "src/video/stream_frame_rate.c", "src/video/profile_input.c", "src/video/profile_subscription.c",
                    "-lavformat", "-lavcodec", "-lavutil", "-lcurl", "-lpthread", "-o", binary], check=True)
    proc = subprocess.Popen([binary, str(urllib.parse.urlparse(url).port)],
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            text=True, start_new_session=True)
    stack.callback(stop, proc)
    if proc.stdout.readline().strip() != "ready":
        raise RuntimeError("Reader startup failed")
    root = Path(f"/proc/{proc.pid}")
    for i in range(1, 7):
        time.sleep(20)
        proc.stdin.write("s")
        proc.stdin.flush()
        if proc.stdout.readline().strip() != "advancing":
            raise RuntimeError("Reader stopped advancing or reconnected")
        rss = int((root / "statm").read_text().split()[1]) * os.sysconf("SC_PAGE_SIZE") // 1024
        print(i * 20, "seconds, RSS KiB", rss, "fds", len(list((root / "fd").iterdir())), flush=True)
    proc.stdin.write("q")
    proc.stdin.flush()
    if proc.wait(timeout=5):
        raise RuntimeError("Secondary removal failed")


def run(backend=False, disable_audio=False, readers=False, validate=False, faults=False):
    with tempfile.TemporaryDirectory() as directory, ExitStack() as stack:
        cwd = Path(directory)
        subprocess.run(["bash", str(Path(__file__).with_name("ingestion-fixtures.sh")),
                        str(cwd / "media"), *(["--variable"] if validate else [])], check=True)
        _, upstream, url = relay(stack, cwd, {n: [] for n in NAMES})
        publishers = {}

        def publish(name, media, *options):
            publishers[name] = launch(
                stack, cwd, "ffmpeg", "-v", "error", "-re", "-stream_loop", "-1",
                "-i", str(cwd / "media" / f"{media}.mkv"), "-c", "copy", *options,
                "-rtsp_transport", "tcp", *(["-pkt_size", "512"] if validate else []),
                "-f", "rtsp", f"{url}/{name}")

        for name in NAMES:
            publish(name, name)
        if readers:
            wait_for(lambda: all(streams(upstream)[n].get("producers") for n in NAMES), "publishers")
            run_readers(stack, cwd, url)
            return
        if backend or validate or faults:
            run_backend(stack, cwd, upstream, url, disable_audio, validate=validate,
                        faults=(publishers, publish) if faults else None)
            return
        proc, api, local = relay(stack, cwd, {n: f"{url}/{n}" for n in NAMES})
        for index, name in enumerate(("idle", *NAMES)):
            if name == "dual__low":
                check_secondary(api, url)
            if index:
                launch(stack, cwd, "ffmpeg", "-v", "error", "-rtsp_transport", "tcp",
                       "-i", f"{local}/{name}", "-map", "0", "-c", "copy", "-f", "null", "-")
                time.sleep(4)
            last = measure(proc, api, upstream, 5)
            print(name, last, flush=True)
            expected = [int(i < index) for i in range(len(NAMES))]
            if last["consumers"] != expected or last["upstream"] != expected:
                raise RuntimeError("unexpected session count")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--readers", action="store_true", help="measure two isolated profile readers")
    modes.add_argument("--recovery", action="store_true", help="verify simulator profiles in a disposable VMS")
    modes.add_argument("--validate", action="store_true", help="check rates, crash recovery and concurrent consumers")
    modes.add_argument("--faults", action="store_true", help="interrupt inputs, streaming and the relay while recording")
    modes.add_argument("--backend", action="store_true", help="run in a disposable Compose container")
    parser.add_argument("--disable-audio", action="store_true", help="check global audio suppression with --backend")
    options = parser.parse_args()
    if options.disable_audio and not options.backend:
        parser.error("--disable-audio requires --backend")
    if options.recovery:
        with tempfile.TemporaryDirectory() as directory, ExitStack() as stack:
            run_backend(stack, Path(directory), None, "rtsp://camera-simulator:8554", False, recovery=True)
    else:
        run(options.backend, options.disable_audio, options.readers, options.validate, options.faults)
