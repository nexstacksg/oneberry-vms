"""Local simulator control plane. Only the main loop mutates publishers."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import signal
import subprocess
import time
from urllib.request import urlopen

import yaml

from prepare import CACHE, MODE


class Publisher:
    def __init__(self, name, camera, role, settings):
        self.name = name
        self.camera = camera
        self.info = dict(id=name, camera=camera, scene=settings['name'], role=role,
                         target=settings['profiles'][role],
                         url=f'rtsp://camera-simulator:8554/{name}')
        self.process = None
        self.stopped = CACHE / f'{name}.stopped'
        self.reset_video()

    def reset_video(self):
        self.receiver = self.packets = self.last_progress = None

    def start(self):
        if self.process and self.process.poll() is None:
            return
        self.stopped.unlink(missing_ok=True)
        self.reset_video()
        self.process = subprocess.Popen([
            'ffmpeg', '-nostdin', '-v', 'error', '-re', '-stream_loop', '-1',
            '-i', CACHE / f'{self.name}.mkv', '-map', '0', '-c', 'copy',
            '-f', 'rtsp', '-rtsp_transport', 'tcp', f'rtsp://127.0.0.1:8554/{self.name}'
        ])

    def close(self):
        if self.process and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        self.process = None
        self.reset_video()

    def sample(self, streams):
        self.update_video(streams)
        if not self.process:
            state, video = 'Stopped', 'Offline'
        elif self.process.poll() is not None:
            state, video = 'Exited', 'Offline'
        else:
            state = 'Running'
            if streams is None:
                video = 'Unknown'
            elif self.last_progress is None:
                video = 'Waiting'
            elif time.monotonic() - self.last_progress > 3:
                video = 'Stalled'
            else:
                video = 'Flowing'
        return dict(self.info, publisher=state, video=video, packets=self.packets,
                    pid=self.process.pid if state == 'Running' else None)

    def update_video(self, streams):
        if streams is not None and self.process and self.process.poll() is None:
            for producer in streams.get(self.name, {}).get('producers') or []:
                for track in producer.get('receivers') or []:
                    if track['codec'].get('codec_type') != 'video':
                        continue
                    count = track.get('packets', 0)
                    if track['id'] != self.receiver or count < self.packets:
                        self.last_progress = None
                    elif count > self.packets:
                        self.last_progress = time.monotonic()
                    self.receiver, self.packets = track['id'], count
                    return
        self.reset_video()


def control(fleet, target, action):
    selected = [p for p in fleet if target in ('all', p.camera, p.name)]
    if not selected or action not in ('start', 'stop', 'restart'):
        raise ValueError
    for publisher in selected:
        if action == 'stop':
            publisher.stopped.touch()
        if action != 'start':
            publisher.close()
        if action != 'stop':
            publisher.start()


def snapshot(fleet):
    try:
        with urlopen('http://127.0.0.1:1984/api/streams', timeout=0.6) as response:
            streams = json.load(response)
    except (OSError, ValueError):
        streams = None
    return json.dumps(dict(mode=MODE, profiles=[p.sample(streams) for p in fleet])).encode()


class Panel(BaseHTTPRequestHandler):
    timeout = 2

    def log_request(self, *args):
        pass

    def reply(self, body, mime='application/json'):
        self.send_response(200)
        self.send_header('Content-Type', mime)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Frame-Options', 'DENY')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == '/':
            self.reply(Path('index.html').read_bytes(), 'text/html; charset=utf-8')
        elif self.path == '/api/status':
            self.reply(self.server.status)
        else:
            self.send_error(404)

    def do_POST(self):
        if (self.headers.get('Host') not in ('127.0.0.1:5174', 'localhost:5174')
                or self.headers.get('X-Simulator') != '1'):
            return self.send_error(403)
        parts = self.path.split('/')
        if len(parts) != 4 or parts[:2] != ['', 'api']:
            return self.send_error(404)
        try:
            control(self.server.fleet, *parts[2:])
        except ValueError:
            return self.send_error(400)
        except OSError:
            return self.send_error(500)
        self.server.status = snapshot(self.server.fleet)
        self.reply(self.server.status)


def main():
    fleet = [Publisher(f'{camera}_{role}', camera, role, settings)
             for camera, settings in yaml.safe_load(Path('cameras.yaml').read_text()).items()
             if settings['enabled'] for role in settings['profiles']]
    stopping = False

    def shutdown(*args):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    with HTTPServer(('', 5174), Panel) as server:
        server.fleet = fleet
        server.timeout = 0.2
        try:
            for publisher in fleet:
                if not publisher.stopped.exists():
                    publisher.start()
            next_sample = 0
            while not stopping:
                if time.monotonic() >= next_sample:
                    server.status = snapshot(fleet)
                    next_sample = time.monotonic() + 1
                server.handle_request()
        finally:
            for publisher in fleet:
                publisher.close()


if __name__ == '__main__':
    main()
