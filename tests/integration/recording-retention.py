"""Run in an isolated dev image on the simulator network with test ports free."""

import base64
from contextlib import closing
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[2]
DAY = 86400
MIB = 1024 * 1024


def api(route, data=None, method=None):
    auth = base64.b64encode(b"admin:admin").decode()
    request = Request("http://127.0.0.1:18080/api/" + route,
                      None if data is None else json.dumps(data).encode(),
                      {"Authorization": "Basic " + auth, "Content-Type": "application/json"},
                      method=method)
    with urlopen(request, timeout=10) as response:
        return json.load(response)


def wait_for(label, check, timeout=85):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if check():
            print(label, flush=True)
            return
        time.sleep(1)
    raise AssertionError(label)


def exercise(db, root):
    names = ("Continuous", "Scheduled")
    for name, profile in zip(names, ("cam01_low", "cam02_low")):
        api("streams", dict(name=name, enabled=True, record=False,
                            retention_days=30, max_storage_bytes=str(20 * MIB),
                            url="rtsp://camera-simulator:8554/" + profile))
        with db:
            for i in range(20):
                path = root / f"{name}-{i}.mp4"
                path.write_bytes(bytes(MIB))
                start = int(time.time()) - (20 - i) * DAY
                db.execute("""INSERT INTO recordings(stream_name,camera_uuid,file_path,
                    start_time,end_time,size_bytes,is_complete,protected)
                    SELECT name,camera_uuid,?,?,?,?,1,? FROM streams WHERE name=?""",
                           (str(path), start, start + 60, MIB, i == 19, name))
        api("streams/" + name, {"record": True}, "PUT")

    def status(name):
        return api("streams/" + name)

    def both(state):
        return all(status(name)["recording_state"] == state for name in names)

    wait_for("Camera quotas reached", lambda: both("paused"))
    gaps = {}
    for name in names:
        camera = status(name)
        assert camera["recording_pause_reason"] == "camera_limit"
        gaps[name] = camera["gap_started_at"]
        assert gaps[name] and not camera["gap_ended_at"]
    log = root.parent / "server.log"
    cleanups = log.read_text().count("Retention policy complete:")
    api("storage/cleanup", {})
    wait_for("Cleanup ran before expiry",
             lambda: log.read_text().count("Retention policy complete:") > cleanups)
    assert len(list(root.glob("*.mp4"))) == 40 and both("paused")

    # Close one schedule before expiry, leaving one distant hour selected.
    hour = (int(time.strftime("%w")) * 24 + time.localtime().tm_hour + 80) % 168
    api("streams/Scheduled", dict(record_on_schedule=True,
                                  recording_schedule=[i == hour for i in range(168)]), "PUT")
    wait_for("Schedule closed", lambda: status("Scheduled")["recording_state"] == "outside_schedule")
    # SQLite uses its own wall clock. Shift only fixture ages, never the host clock.
    with db:
        age = 19 * DAY + 600
        db.execute("UPDATE recordings SET start_time=start_time-?,end_time=end_time-?", (age, age))
    api("storage/cleanup", {})
    wait_for("Ten expired files per camera removed", lambda: len(list(root.glob("*.mp4"))) == 20)
    for name in names:
        for i in range(20):
            assert (root / f"{name}-{i}.mp4").exists() == (i >= 10)
    wait_for("Continuous resumed after expiry", lambda: status("Continuous")["recording_state"] == "recording")
    # The simulator can consume the recovered 10 MiB in seconds. Keep the
    # first writer running while waiting for the other schedule to open.
    api("streams/Continuous/retention", {"max_storage_bytes": "0"}, "PUT")
    # Let two retry intervals pass with enough space but a closed schedule.
    time.sleep(11)
    assert status("Scheduled")["recording_state"] == "outside_schedule"
    assert not list(root.rglob("Scheduled/**/*.mp4"))
    assert status("Scheduled")["gap_ended_at"] >= gaps["Scheduled"]
    # Change only persisted hours, so no API start request can mask a missing scheduler retry.
    with db:
        db.execute("UPDATE streams SET recording_schedule=? WHERE name='Scheduled'",
                   (",".join(["1"] * 168),))
    wait_for("Scheduler started the second writer", lambda: both("recording"))
    for name in names:
        camera = status(name)
        assert camera["gap_started_at"] == gaps[name] and camera["gap_ended_at"] >= gaps[name]

    def clips(name):
        return db.execute("SELECT file_path,is_complete FROM recordings WHERE stream_name=? "
                          "AND file_path LIKE ? ORDER BY id DESC", (name, f"%/{name}/%")).fetchall()

    def active(name):
        rows = clips(name)
        return (rows and not rows[0][1] and Path(rows[0][0]).stat().st_size > 65536
                and time.time() % 60 < 54)

    def verify(name, path):
        wait_for(name + " metadata finalized", lambda: (path, 1) in clips(name), 10)
        subprocess.run(["ffmpeg", "-v", "error", "-xerror", "-i", path,
                        "-map", "0:v:0", "-f", "null", "-"], check=True)
        print(name, "finalized and decoded", flush=True)

    wait_for("Both writing", lambda: all(active(n) for n in names))
    path = clips("Continuous")[0][0]
    api("streams/Continuous/retention", {"max_storage_bytes": "1"}, "PUT")
    wait_for("Camera paused", lambda: status("Continuous")["recording_state"] == "paused")
    assert status("Scheduled")["recording_state"] == "recording"
    assert status("Continuous")["recording_pause_reason"] == "camera_limit"
    verify("Continuous", path)
    api("streams/Continuous/retention", {"max_storage_bytes": "0"}, "PUT")
    api("streams/Scheduled/retention", {"max_storage_bytes": "0"}, "PUT")
    wait_for("Both resumed", lambda: both("recording") and all(active(n) for n in names))
    paths = {name: clips(name)[0][0] for name in names}
    api("settings", {"max_storage_bytes": "1"})
    wait_for("Server paused both writers", lambda: both("paused"))
    for name in names:
        assert status(name)["recording_pause_reason"] == "server_limit"
        verify(name, paths[name])
    api("settings", {"max_storage_bytes": "0"})
    wait_for("Both cameras recording again", lambda: both("recording"))


def main():
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        root = work / "recordings"
        root.mkdir()
        (work / "go2rtc").mkdir()
        config = (ROOT / "config/lightnvr-test.ini").read_text()
        ini = work / "test.ini"
        ini.write_text(config.replace("/tmp/lightnvr-test", temp)
                       .replace("./go2rtc/go2rtc", shutil.which("go2rtc")))
        with (work / "server.log").open("w") as log:
            server = subprocess.Popen([sys.argv[1], "-c", ini], stdout=log, stderr=log)
            try:
                def ready():
                    assert server.poll() is None
                    try:
                        return api("settings")["storage_path"] == str(root)
                    except OSError:
                        return False

                wait_for("Fresh recorder ready", ready, 30)
                with closing(sqlite3.connect(work / "lightnvr.db")) as db:
                    exercise(db, root)
            finally:
                server.terminate()
                try:
                    server.wait(timeout=60)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait()
                    raise


if __name__ == "__main__":
    main()
