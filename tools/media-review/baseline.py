"""Run one recorder condition in the bench container and write a JSON summary.

Conditions: idle (no cameras), ingest, record, viewer (record plus 64 relay
consumers). Run from the repository root inside the recorder service.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import http.cookiejar
import json
import os
from pathlib import Path
import random
import re
import signal
import sqlite3
import subprocess
import threading
import time
from urllib.error import HTTPError
from urllib.request import HTTPCookieProcessor, Request, build_opener

DATA = Path('/var/lib/lightnvr/data')
API = 'http://127.0.0.1:18080'
RELAY = 'http://127.0.0.1:11984/go2rtc'
CAMERAS = {'cam01': True, 'cam02': True, 'cam03': False, 'cam04': True}
SOURCES = dict(CAMERAS)  # What the simulator offers. More cameras share these.
VIEWERS = 64
DECODE_ALL = bool(os.environ.get('DECODE_ALL'))
opener = build_opener(HTTPCookieProcessor(http.cookiejar.CookieJar()))


def source_of(name):
    return list(SOURCES)[(int(name[3:]) - 1) % len(SOURCES)]


def use_cameras(count):
    CAMERAS.clear()
    for number in range(1, count + 1):
        name = f'cam{number:02d}'
        CAMERAS[name] = SOURCES[source_of(name)]


def call(path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    request = Request(API + path, data, {'Content-Type': 'application/json'})
    with opener.open(request, timeout=20) as response:
        return response.read().decode()


def wait_for(check, seconds, what):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        try:
            if check():
                return
        except OSError:
            pass
        time.sleep(0.5)
    for log in ('lightnvr.log', 'go2rtc.log'):
        if (DATA / log).exists():
            print(*(DATA / log).read_text(errors='replace').splitlines()[-25:], sep='\n')
    raise SystemExit(f'Timed out waiting for {what}')


def write_config(overrides):
    ini = Path('config/lightnvr-test.ini').read_text()
    ini = ini.replace('/tmp/lightnvr-test/go2rtc', '/etc/lightnvr/go2rtc')
    ini = ini.replace('/tmp/lightnvr-test', str(DATA))
    ini = re.sub(r'(?m)^binary_path = .*', 'binary_path = /usr/local/bin/go2rtc', ini)
    ini = re.sub(r'(?m)^root = .*', 'root = /workspace/web/dist', ini)
    ini = re.sub(r'(?m)^log_level = .*', 'log_level = 2', ini)
    for item in overrides:
        section, key, value = re.fullmatch(r'(\w+)\.(\w+)=(.*)', item).groups()
        head, body = re.search(rf'(?ms)^\[{section}\]\n(.*?)(?=^\[|\Z)', ini).span()
        block = re.sub(rf'(?m)^{key} *=.*\n', '', ini[head:body])
        ini = ini[:head] + block.replace(']\n', f']\n{key} = {value}\n', 1) + ini[body:]
    for path in ('recordings/mp4', 'recordings/hls', 'models'):
        (DATA / path).mkdir(parents=True, exist_ok=True)
    Path('/etc/lightnvr/go2rtc').mkdir(parents=True, exist_ok=True)
    Path('/etc/lightnvr/lightnvr.ini').write_text(ini)


def start_server(diagnostics, build='Release'):
    env = dict(os.environ, LIGHTNVR_MEDIA_DIAGNOSTICS='1' if diagnostics else '0')
    server = subprocess.Popen([f'build/{build}/bin/lightnvr', '-c', '/etc/lightnvr/lightnvr.ini'],
                              env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    wait_for(lambda: call('/api/auth/login', {'username': 'admin', 'password': 'admin'}), 25, 'login')
    wait_for(lambda: opener.open(RELAY + '/api/streams', timeout=3), 25, 'relay')
    return server


def stop_server(server):
    begin = time.monotonic()
    server.send_signal(signal.SIGTERM)
    code = server.wait(timeout=90)
    return dict(exit_code=code, seconds=round(time.monotonic() - begin, 2))


def add_cameras(record):
    for name, low in CAMERAS.items():
        source = f'rtsp://camera-simulator:8554/{source_of(name)}'
        body = dict(name=name, url=f'{source}_main', enabled=True, streaming_enabled=True,
                    record=record, record_audio=True, detection_based_recording=False,
                    allow_duplicate=True)
        if low:
            body['secondary_url'] = f'{source}_low'
        try:
            call('/api/streams', body)
        except HTTPError as error:
            raise SystemExit(f'{name}: {error.read().decode()[:300]}') from None


def switch_camera(name, action):
    request = Request(f'http://camera-simulator:5174/api/{name}/{action}', b'',
                      {'Host': 'localhost:5174', 'X-Simulator': '1'})
    opener.open(request, timeout=20).read()


def profiles_flowing():
    streams = json.loads(opener.open(RELAY + '/api/streams', timeout=3).read())
    flowing = sum(any(p.get('bytes_recv', 0) for p in s.get('producers') or [])
                  for s in streams.values())
    return flowing >= len(CAMERAS) + sum(CAMERAS.values())


def processes():
    found = {}
    for path in Path('/proc').glob('[0-9]*'):
        try:
            name = (path / 'comm').read_text().strip()
        except OSError:
            continue
        if name in ('lightnvr', 'go2rtc'):
            found[name] = path
    return found


def sample():
    ticks = os.sysconf('SC_CLK_TCK')
    row = {'time': time.time()}
    for name, path in processes().items():
        try:
            fields = (path / 'stat').read_text().rsplit(')', 1)[1].split()
            status = dict(line.split(':', 1) for line in (path / 'status').read_text().splitlines())
            io = dict(line.split(': ') for line in (path / 'io').read_text().splitlines())
            fds = len(list((path / 'fd').iterdir()))
        except OSError:
            continue
        kb = lambda key: int(status[key].split()[0])
        row[name] = dict(cpu=(int(fields[11]) + int(fields[12])) / ticks,
                         user=int(fields[11]) / ticks,
                         rss_kb=kb('VmRSS'), peak_rss_kb=kb('VmHWM'),
                         threads=int(status['Threads']), fds=fds, virtual_kb=kb('VmSize'),
                         write_bytes=int(io['write_bytes']), wchar=int(io['wchar']),
                         read_bytes=int(io['read_bytes']))
    for key in ('memory.current', 'memory.peak'):
        path = Path('/sys/fs/cgroup') / key
        if path.exists():
            row[key] = int(path.read_text())
    return row


def viewers():
    """Pull compressed relay streams. This loads delivery, not a browser."""
    urls = [f'rtsp://127.0.0.1:18554/{name}' + ('__low' if low else '')
            for name, low in CAMERAS.items()] * -(-VIEWERS // len(CAMERAS))
    urls = urls[:VIEWERS]
    return [subprocess.Popen(['ffmpeg', '-nostdin', '-v', 'error', '-rtsp_transport', 'tcp',
                              '-i', url, '-map', '0', '-c', 'copy', '-f', 'null', '-'],
                             stderr=subprocess.DEVNULL) for url in urls]


class Load:
    """People looking back while cameras record: timelines, seeks and downloads."""

    def __init__(self, workers):
        self.times, self.errors, self.bytes = {'timeline': [], 'seek': [], 'download': []}, {}, 0
        self.stop, self.lock = threading.Event(), threading.Lock()
        self.threads = [threading.Thread(target=self.run, args=(n,)) for n in range(workers)]
        for thread in self.threads:
            thread.start()

    def fetch(self, kind, path, headers=None):
        begin = time.monotonic()
        try:
            with opener.open(Request(API + path, headers=headers or {}), timeout=30) as response:
                size = 0
                while chunk := response.read(1 << 20):
                    size += len(chunk)
            with self.lock:
                self.times[kind].append(time.monotonic() - begin)
                self.bytes += size
        except OSError as error:
            with self.lock:
                key = f'{kind} {getattr(error, "code", type(error).__name__)}'
                self.errors[key] = self.errors.get(key, 0) + 1

    def run(self, seed):
        pick = random.Random(seed)
        while not self.stop.wait(pick.uniform(0.1, 0.4)):
            name = pick.choice(list(CAMERAS))
            stamp = lambda t: time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(t))
            now = time.time()
            self.fetch('timeline', f'/api/timeline/segments?stream={name}&start={stamp(now - 3600)}&end={stamp(now)}')
            done = [r for r in recordings() if r['stream_name'] == name and r['is_complete'] and r['size_bytes']]
            if not done:
                continue
            row = pick.choice(done[-20:])
            if seed == 0:
                self.fetch('download', f"/api/recordings/download/{row['id']}")
            else:
                at = pick.randrange(max(1, row['size_bytes'] - 1))
                self.fetch('seek', f"/api/recordings/play/{row['id']}?pieces=1", {'Range': f'bytes={at}-{at + 524287}'})

    def finish(self):
        self.stop.set()
        for thread in self.threads:
            thread.join()
        report = dict(errors=self.errors, mb=round(self.bytes / 1e6))
        for kind, times in self.times.items():
            times.sort()
            if times:
                report[kind] = dict(count=len(times), p50_ms=round(1000 * times[len(times) // 2], 1),
                                    p99_ms=round(1000 * times[int(len(times) * 0.99)], 1), max_ms=round(1000 * times[-1], 1))
        return report


def parse_metrics(text):
    values = {}
    for line in text.splitlines():
        if line.startswith('lightnvr_media_'):
            key, value = line.rsplit(' ', 1)
            values[key] = float(value)
    return values


def summarise(before, after):
    """Differences between two scrapes, with quantiles read off the buckets."""
    groups = {}
    for key, value in after.items():
        match = re.match(r'lightnvr_media_(\w+)_(bucket|count|sum|max)\{(.*)\}$', key)
        if not match:
            continue  # A gauge, reported by itself.
        name, kind, labels = match.groups()
        labels = re.sub(r',?le="[^"]*"', '', labels)
        group = groups.setdefault(f'{name}{{{labels}}}', {'buckets': []})
        if kind == 'bucket':
            bound = re.search(r'le="([^"]*)"', key).group(1)
            group['buckets'].append((float(bound.replace('+Inf', 'inf')), key, value))
        elif kind == 'max':
            group['max_since_start'] = value
        else:
            group[kind] = value - before.get(key, 0)
    result = {}
    for name, group in groups.items():
        if not group['count']:
            continue
        # Buckets absent from the first scrape inherit the count below them.
        earlier, counts = 0, []
        for bound, key, value in sorted(group['buckets']):
            earlier = max(earlier, before.get(key, 0))
            counts.append((bound, value - earlier))
        entry = dict(count=int(group['count']), mean=group['sum'] / group['count'],
                     sum=group['sum'], max_since_start=group['max_since_start'])
        for q, needed in ((0.5, 20), (0.95, 100), (0.99, 500)):
            if group['count'] >= needed:
                entry[f'p{int(q * 100)}'] = next(b for b, c in counts if c >= q * group['count'])
        result[name] = entry
    return result


def frames(path, codec):
    """Hash each coded picture. RTSP and MP4 framing differ, slices do not."""
    fmt = 'h264' if codec == 'h264' else 'hevc'
    data = subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-i', str(path), '-map', '0:v:0',
                           '-c', 'copy', '-bsf:v', f'{fmt}_mp4toannexb', '-f', fmt, '-'],
                          check=True, capture_output=True).stdout
    result = []
    for unit in re.split(b'\x00\x00\x00?\x01', data):
        if len(unit) < 3:
            continue
        if codec == 'h264':
            picture, first = unit[0] & 31 in (1, 5), unit[1] & 0x80
        else:
            picture, first = (unit[0] >> 1) & 63 < 32, unit[2] & 0x80
        if not picture:
            continue
        digest = hashlib.blake2b(unit.rstrip(b'\x00'), digest_size=12).digest()
        if first:
            result.append(digest)
        else:
            result[-1] = hashlib.blake2b(result[-1] + digest, digest_size=12).digest()
    return result


def codec_of(path):
    """Empty when the file cannot be read, such as a normal MP4 after a crash."""
    return subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries',
                           'stream=codec_name', '-of', 'csv=p=0', str(path)],
                          capture_output=True, text=True).stdout.strip()


def continuity(name, paths):
    """Compare recorded pictures, in catalog order, with the looping source."""
    clip = Path(f'/clips/full/{source_of(name)}_main.mkv')
    source = frames(clip, codec_of(clip))
    with ThreadPoolExecutor(2) as pool:
        files = list(pool.map(lambda p: frames(p, codec_of(p)), paths))
    where = {}
    for index, digest in enumerate(source):
        where.setdefault(digest, []).append(index)
    report = dict(source_frames=len(source), repeated_in_source=len(source) - len(where),
                  recorded_frames=sum(map(len, files)), unknown=0, breaks=[])
    position = None
    for number, pictures in enumerate(files):
        for offset, digest in enumerate(pictures):
            options = where.get(digest)
            if not options:
                report['unknown'] += 1
                position = None if position is None else (position + 1) % len(source)
                continue
            if position is None:
                position = options[0]
                continue
            expected = (position + 1) % len(source)
            if expected not in options:
                actual = options[0]
                step = (actual - position) % len(source)
                kind = 'duplicate' if step == 0 else 'skip'
                report['breaks'].append(dict(file=number, frame=offset, kind=kind,
                                             step=step, at_boundary=offset < 2 and number > 0))
                position = actual
            else:
                position = expected
    report['break_count'] = len(report['breaks'])
    report['breaks'] = report['breaks'][:20]
    return report


def decode_errors(path):
    result = subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-threads', '2', '-i', str(path),
                             '-map', '0:v:0', '-f', 'null', '-'], capture_output=True, text=True)
    return result.stderr.splitlines() + ([f'exit {result.returncode}'] if result.returncode else [])


def recordings():
    db = sqlite3.connect(f'file:{DATA}/lightnvr.db?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    rows = [dict(r) for r in db.execute(
        'SELECT id, stream_name, file_path, start_time, end_time, size_bytes, is_complete, codec,'
        ' width, height FROM recordings ORDER BY stream_name, start_time, id')]
    db.close()
    return rows


def verify(rows, limit=1000):
    """Check every row. Read the footage of at most `limit` cameras."""
    with ThreadPoolExecutor(4) as pool:
        return dict(pool.map(lambda item: (item[1], verify_camera(rows, item[1], item[0] < limit)), enumerate(CAMERAS)))


def verify_camera(rows, name, read):
    mine = [r for r in rows if r['stream_name'] == name]
    paths = [r['file_path'] for r in mine if r['is_complete']]
    readable = [p for p in paths if codec_of(p)] if read else paths
    entry = dict(rows=[[r['id'], r['start_time'], r['end_time'], r['size_bytes']] for r in mine][:20],
                 files=len(mine), incomplete=sum(not r['is_complete'] for r in mine),
                 bytes=sum(r['size_bytes'] or 0 for r in mine),
                 unreadable=len(paths) - len(readable),
                 missing_codec=sum(not r['codec'] for r in mine),
                 missing_size=sum(not r['width'] for r in mine),
                 catalog_gaps=[b['start_time'] - a['end_time'] for a, b in zip(mine, mine[1:])
                               if b['start_time'] != a['end_time']],
                 largest_file=max((r['size_bytes'] or 0 for r in mine), default=0))
    paths = readable
    if paths and read:
        entry['continuity'] = continuity(name, paths)
        # Independent decode across the first and last sampled boundaries.
        chosen = paths if DECODE_ALL else list(dict.fromkeys(paths[:2] + paths[-2:]))
        entry['decoded_files'] = len(chosen)
        problems = {paths.index(p): decode_errors(p) for p in chosen}
        entry['decode_errors'] = sum(map(len, problems.values()))
        entry['decode_problems'] = {k: v[:10] for k, v in problems.items() if v}
    return entry


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('condition', choices=['idle', 'ingest', 'record', 'viewer'])
    parser.add_argument('--seconds', type=int, default=600)
    parser.add_argument('--warmup', type=int, default=60)
    parser.add_argument('--no-diagnostics', action='store_true')
    parser.add_argument('--restart', action='store_true', help='restart the recorder halfway')
    parser.add_argument('--build', default='Release', help='directory under build/ to run')
    parser.add_argument('--fault', choices=['crash', 'relay', 'camera'],
                        help='after measuring, kill the recorder and start it again, kill the relay, or switch cam03 off')
    parser.add_argument('--off', type=int, nargs='+', default=[5, 5, 5, 90], help='seconds cam03 is off, one per outage')
    parser.add_argument('--cameras', type=int, default=4)
    parser.add_argument('--source', choices=list(SOURCES), help='make every camera a copy of this one')
    parser.add_argument('--load', type=int, default=0, help='people looking back during the measurement')
    parser.add_argument('--check', type=int, default=1000, help='read the footage of at most this many cameras')
    parser.add_argument('--start-at', type=float, help='add the cameras this many seconds past a minute')
    parser.add_argument('--stop-at', type=float, help='stop this many seconds past a minute')
    parser.add_argument('--set', action='append', default=[], metavar='SECTION.KEY=VALUE',
                        help='change a setting of the test configuration')
    parser.add_argument('--out', required=True)
    args = parser.parse_args()

    if args.source:
        for name in set(SOURCES) - {args.source}:
            del SOURCES[name]
    use_cameras(args.cameras)
    if args.cameras > 16:
        args.set.insert(0, f'streams.max_streams={args.cameras}')
    write_config(args.set)
    server = start_server(not args.no_diagnostics, args.build)
    summary = dict(condition=args.condition, diagnostics=not args.no_diagnostics,
                   seconds=args.seconds, warmup=args.warmup)
    players = []
    if args.condition != 'idle':
        if args.start_at is not None:
            time.sleep((args.start_at - time.time()) % 60)
        add_cameras(args.condition in ('record', 'viewer'))
        wait_for(profiles_flowing, 180, 'all profiles')
    if args.condition == 'viewer':
        players = viewers()
    time.sleep(args.warmup)

    before = parse_metrics(call('/api/metrics'))
    rows = [sample()]
    load = Load(args.load) if args.load else None
    end = time.monotonic() + args.seconds
    while time.monotonic() < end:
        time.sleep(min(5, max(0, end - time.monotonic())))
        rows.append(sample())
    after = parse_metrics(call('/api/metrics'))
    if load:
        summary['load'] = load.finish()
    summary['relay_inventory_bytes_now'] = len(opener.open(RELAY + '/api/streams', timeout=5).read())
    summary['health'] = [dict((k, s.get(k)) for k in ('name', 'recording_state', 'last_write_at'))
                         for s in json.loads(call('/api/streams'))] if args.condition != 'idle' else []
    summary['checked_at'] = time.time()
    if players:
        summary['viewers_alive_at_end'] = sum(p.poll() is None for p in players)
        for player in players:
            player.kill()
    if args.fault == 'relay':
        old = processes()['go2rtc']
        os.kill(int(old.name), signal.SIGKILL)
        killed = time.time()
        wait_for(lambda: processes().get('go2rtc', old) != old and profiles_flowing(), 90, 'the relay')
        summary['relay_back_after'] = round(time.time() - killed, 1)
        time.sleep(30)
    if args.fault == 'camera':
        summary['outages'] = []
        for seconds in args.off:
            switch_camera('cam03', 'stop')
            time.sleep(seconds)
            switch_camera('cam03', 'start')
            back = time.time()
            try:
                wait_for(lambda: any(r['stream_name'] == 'cam03' and r['start_time'] >= int(back)
                                     for r in recordings()), 400, 'cam03 to record again')
                resumed = min(r['start_time'] for r in recordings()
                              if r['stream_name'] == 'cam03' and r['start_time'] >= int(back))
                summary['outages'].append(dict(off=seconds, recording_after=round(resumed - back, 1)))
            except SystemExit:
                summary['outages'].append(dict(off=seconds, recording_after=None))
            time.sleep(15)
    if args.restart or args.fault == 'crash':
        if args.restart:
            summary['restart_stop'] = stop_server(server)
        else:
            server.kill()
            server.wait()
        restarted = time.time()
        server = start_server(not args.no_diagnostics, args.build)
        wait_for(lambda: all(any(r['stream_name'] == n and r['start_time'] >= int(restarted)
                                 for r in recordings()) for n in CAMERAS), 120, 'recording to resume')
        summary['restart_resumed_after'] = round(time.time() - restarted, 1)
        first = {n: min(r['start_time'] for r in recordings() if r['stream_name'] == n and r['start_time'] >= int(restarted))
                 for n in CAMERAS}
        delays = sorted(round(t - restarted, 1) for t in first.values())
        summary['restart_first_picture_after'] = dict(first=delays[0], median=delays[len(delays) // 2], last=delays[-1])
        time.sleep(75)
    if args.stop_at is not None:
        time.sleep((args.stop_at - time.time()) % 60)  # Files begin on the minute.
    summary['stop'] = stop_server(server)

    first, last = rows[0], rows[-1]
    span = last['time'] - first['time']
    summary['processes'] = {}
    for name in ('lightnvr', 'go2rtc'):
        a, b = first[name], last[name]
        summary['processes'][name] = dict(
            cpu_percent=round(100 * (b['cpu'] - a['cpu']) / span, 2),
            system_percent=round(100 * (b['cpu'] - b['user'] - a['cpu'] + a['user']) / span, 2),
            rss_mb_first=round(a['rss_kb'] / 1024, 1), rss_mb_last=round(b['rss_kb'] / 1024, 1),
            rss_mb_peak=round(b['peak_rss_kb'] / 1024, 1), virtual_mb=round(b['virtual_kb'] / 1024),
            threads=b['threads'], fds=b['fds'],
            wchar_mb_per_s=round((b['wchar'] - a['wchar']) / span / 1e6, 3),
            device_write_mb_per_s=round((b['write_bytes'] - a['write_bytes']) / span / 1e6, 3),
            device_read_mb_per_s=round((b['read_bytes'] - a['read_bytes']) / span / 1e6, 3))
    summary['cgroup_mb'] = {k: round(last[k] / 2**20, 1) for k in ('memory.current', 'memory.peak') if k in last}
    # Keep the raw data first, so a reporting fault cannot cost a whole run.
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / 'samples.json').write_text(json.dumps(rows))
    summary['gauges'] = {k: v for k, v in after.items() if not re.search(r'_(bucket|count|sum|max)\{', k)}
    summary['diagnostics_values'] = summarise(before, after)
    if args.condition in ('record', 'viewer'):
        summary['recordings'] = verify(recordings(), args.check)
    log = (DATA / 'lightnvr.log').read_text(errors='replace').splitlines()
    summary['log_errors'] = sum('[ERROR]' in line for line in log)
    summary['log_gap_lines'] = sum('Recording gap' in line for line in log)
    (out / 'summary.json').write_text(json.dumps(summary, indent=1))
    (out / 'errors.log').write_text('\n'.join(l for l in log if '[ERROR]' in l or '[WARN]' in l))
    relay = (DATA / 'go2rtc.log').read_text(errors='replace').splitlines() if (DATA / 'go2rtc.log').exists() else []
    (out / 'relay.log').write_text('\n'.join(relay[-2000:]))
    print(json.dumps(summary, indent=1))


if __name__ == '__main__':
    main()
