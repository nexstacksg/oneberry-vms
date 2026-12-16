"""Build the simulator cache and relay configuration before publishing."""
import hashlib
import json
import os
from pathlib import Path
import subprocess

import yaml

MODE = os.environ.get('SIMULATOR_MODE', 'full')
if MODE not in ('full', 'test'):
    raise ValueError('SIMULATOR_MODE must be full or test')
CACHE = Path('/workspace/build') / MODE
TEST_SECONDS = 8


def valid(path, profile, duration):
    result = subprocess.run([
        'ffprobe', '-v', 'error', '-count_packets', '-show_streams',
        '-of', 'json', path
    ], capture_output=True)
    if result.returncode:
        return False
    video, *others = json.loads(result.stdout)['streams']
    return (
        video['codec_name'] == profile['codec']
        and f"{video['width']}x{video['height']}" == profile['size']
        and video['avg_frame_rate'] == f"{profile['fps']}/1"
        and abs(int(video['nb_read_packets']) - duration * profile['fps']) <= 2
        and [s['codec_name'] for s in others] == (
            [profile['audio']] if profile.get('audio') else [])
    )


def prepare(name, profile, source, digest, duration):
    fps, size, codec = profile['fps'], profile['size'], profile['codec']
    audio = profile.get('audio')
    args = ['ffmpeg', '-nostdin', '-v', 'error', '-y', '-threads', '2']
    if source:
        args += ['-i', str(source)]
    else:
        args += ['-f', 'lavfi', '-i', f'testsrc2=size={size}:rate={fps}']
        if audio:
            args += ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000']
    args += ['-map', '0:v:0']
    if not source or MODE == 'test':
        args += ['-t', str(duration)]
    if audio:
        args += ['-map', '0:a:0' if source else '1:a:0', '-c:a', audio,
                 '-ar', '8000' if audio == 'pcm_mulaw' else '48000', '-ac', '1']
    label = f'{name} {codec} {size} {fps} FPS'
    filters = (
        f'setpts=PTS-STARTPTS,fps={fps},scale={size},'
        'drawtext=font=DejaVuSansMono:fontsize=h/30:fontcolor=white:'
        'box=1:boxcolor=black@0.8:x=20:y=20:'
        f"text='{label}  frame %{{n}}  %{{pts\\:hms}}'"
    )
    args += ['-vf', filters, '-pix_fmt', 'yuv420p', '-c:v',
             {'hevc': 'libx265', 'h264': 'libx264'}[codec],
             '-threads', '2', '-preset', 'ultrafast', '-g', str(2 * fps), '-bf', '0']
    if codec == 'hevc':
        args += ['-x265-params', 'pools=none:frame-threads=2:log-level=error']

    path = CACHE / f'{name}.mkv'
    key = path.with_suffix('.key')
    fingerprint = hashlib.sha256(json.dumps([digest, args]).encode()).hexdigest()
    if key.exists() and key.read_text() == fingerprint and path.exists() and valid(path, profile, duration):
        return
    print(f"Preparing {name} from {source or 'test pattern'}", flush=True)
    tmp = path.with_suffix('.partial.mkv')
    subprocess.run([*args, tmp], check=True)
    if not valid(tmp, profile, duration):
        raise ValueError(f'Unexpected encoded tracks for {name}')
    key.unlink(missing_ok=True)
    tmp.replace(path)
    key.write_text(fingerprint)


def main():
    CACHE.mkdir(exist_ok=True)
    relay = yaml.safe_load(Path('go2rtc.yaml').read_text())
    relay['streams'] = {}
    for camera, settings in yaml.safe_load(Path('cameras.yaml').read_text()).items():
        if not settings['enabled']:
            continue
        source = Path('media') / settings['source'] if settings['source'] else None
        digest = None
        duration = TEST_SECONDS
        if source and source.is_file():
            seconds = float(subprocess.check_output([
                'ffprobe', '-v', 'error', '-show_entries', 'format=duration',
                '-of', 'csv=p=0', source
            ]))
            duration = seconds if MODE == 'full' else min(seconds, TEST_SECONDS)
            with source.open('rb') as clip:
                digest = hashlib.file_digest(clip, 'sha256').hexdigest()
        else:
            source = None
        for role, profile in settings['profiles'].items():
            name = f'{camera}_{role}'
            prepare(name, profile, source, digest, duration)
            relay['streams'][name] = []
    if not relay['streams']:
        raise ValueError('Enable at least one camera')
    (CACHE / 'go2rtc.yaml').write_text(yaml.safe_dump(relay))


if __name__ == '__main__':
    main()
