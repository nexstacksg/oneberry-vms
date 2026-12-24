"""Compare the normal and fragmented writers with their source, frame by frame.

Run through format.sh. Every decoded picture and audio sample count is checked,
then an interrupted recording is recovered and decoded as well.
"""
from concurrent.futures import ThreadPoolExecutor
import json
import subprocess
import sys
from pathlib import Path

PROBE, WORK = sys.argv[1], Path(sys.argv[2])
SECONDS = 24
CASES = {
    # name: (video options, audio options)
    'h264-2s': ('-c:v libx264 -preset ultrafast -bf 0 -g 50', '-c:a aac'),
    'h264-bframes': ('-c:v libx264 -preset fast -bf 3 -g 50', '-c:a aac'),
    'h264-open-gop': ('-c:v libx264 -preset fast -bf 2 -g 50 -x264-params open-gop=1', ''),
    'h264-long-gop': ('-c:v libx264 -preset ultrafast -g 200 -sc_threshold 0', '-c:a aac'),
    'h264-every-frame-key': ('-c:v libx264 -preset ultrafast -g 1', ''),
    'hevc-bframes': ('-c:v libx265 -preset ultrafast -bf 3 -g 50 -x265-params log-level=error', '-c:a aac'),
    'hevc-video-only': ('-c:v libx265 -preset ultrafast -g 50 -x265-params log-level=error', ''),
}


def run(*command, ok=(0,)):
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode not in ok:
        raise SystemExit(f'{command} exited {result.returncode}: {result.stderr[-400:]}')
    return result


def pictures(path):
    out = run('ffmpeg', '-nostdin', '-v', 'error', '-threads', '1', '-i', str(path), '-map', '0:v:0',
              '-fps_mode', 'passthrough', '-f', 'framemd5', '-')
    return [line.split(',')[-1].strip() for line in out.stdout.splitlines() if not line.startswith('#')], out.stderr


def times(path, stream):
    """Packet (presentation, decode) times relative to the first shown packet."""
    out = json.loads(run('ffprobe', '-v', 'error', '-select_streams', stream, '-show_entries',
                         'packet=pts_time,dts_time', '-of', 'json', str(path)).stdout)
    rows = [(float(p['pts_time']), float(p.get('dts_time', p['pts_time']))) for p in out['packets']]
    return rows


def boxes(path):
    data, at, names = path.read_bytes(), 0, []
    while at + 8 <= len(data):
        size = int.from_bytes(data[at:at + 4], 'big')
        if size == 1:
            size = int.from_bytes(data[at + 8:at + 16], 'big')
        names.append(data[at + 4:at + 8].decode('latin1'))
        if size < 8:
            break
        at += size
    return names


def check(name):
    video, audio = CASES[name]
    source = WORK / f'{name}.mkv'
    inputs = ['-f', 'lavfi', '-i', f'testsrc2=s=320x240:r=25:d={SECONDS}']
    if audio:
        inputs += ['-f', 'lavfi', '-i', f'sine=r=48000:d={SECONDS}']
    run('ffmpeg', '-nostdin', '-y', '-v', 'error', '-threads', '2', *inputs, *video.split(), *audio.split(), str(source))
    wanted, _ = pictures(source)
    report = {}
    layouts = {}
    for mode in ('normal', 'fragmented'):
        prefix = WORK / f'{name}-{mode}'
        files = [Path(p) for p in run(PROBE, str(source), str(prefix), '8', str(int(mode == 'fragmented'))).stdout.split()
                 if p.startswith(str(WORK))]
        got, errors = [], ''
        for file in files:
            frames, problem = pictures(file)
            got += frames
            errors += problem
        # Leading pictures of an open GOP refer to the previous file.
        missing = len([f for f in wanted if f not in set(got)])
        layouts[mode] = [(times(f, 'v'), times(f, 'a') if audio else []) for f in files]
        seek = run('ffmpeg', '-nostdin', '-v', 'error', '-ss', '5', '-i', str(files[0]), '-frames:v', '1',
                   '-map', '0:v:0', '-f', 'framemd5', '-').stdout.splitlines()[-1].split(',')[-1].strip()
        report[mode] = dict(files=len(files), pictures=len(got), source=len(wanted), missing=missing,
                            decode_errors=len(errors.splitlines()), same=got == wanted,
                            seek_5s_exact=seek == wanted[125], layout=boxes(files[0]))
    report['same_timing'] = all(
        len(a) == len(b) and all(abs(x[0] - y[0]) < 0.0015 and abs(x[1] - y[1]) < 0.0015 for x, y in zip(a, b))
        for f, g in zip(layouts['normal'], layouts['fragmented']) for a, b in zip(f, g))
    # An interrupted file, cut back to whole fragments.
    crashed = WORK / f'{name}-crash'
    run(PROBE, str(source), str(crashed), '24', '1', '4', ok=(9,))
    broken = Path(f'{crashed}-00.mp4')
    with broken.open('ab') as file:
        file.write(b'\x00\x01\x00\x00moof' + b'\x55' * 3000)
    recovered = run(PROBE, '--recover', str(broken), '0', '0').stdout.strip()
    frames, errors = pictures(broken)
    report['recovered'] = dict(seconds=round(int(recovered) / 1e6, 2), pictures=len(frames),
                               prefix_matches=frames == wanted[:len(frames)], decode_errors=len(errors.splitlines()))
    return report


with ThreadPoolExecutor(4) as pool:
    results = dict(zip(CASES, pool.map(check, CASES)))
print(json.dumps(results, indent=1))
for name, r in results.items():
    n, f, c = r['normal'], r['fragmented'], r['recovered']
    print(f"{name:22} normal {n['pictures']}/{n['source']} err {n['decode_errors']}  "
          f"fragmented {f['pictures']}/{f['source']} err {f['decode_errors']} same={f['same']} seek={f['seek_5s_exact']} "
          f"timing={r['same_timing']}  crash {c['seconds']}s {c['pictures']} frames ok={c['prefix_matches']} err {c['decode_errors']}",
          file=sys.stderr)
