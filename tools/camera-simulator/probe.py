"""Run from dev to check playback for 18 seconds or a custom interval."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess

import yaml


def probe(item, seconds):
    name, expected = item
    result = subprocess.check_output([
        'ffprobe', '-v', 'error', '-rtsp_transport', 'tcp', '-read_intervals', f'%+{seconds}',
        '-show_entries', 'stream=index,codec_type,codec_name,width,height:packet=stream_index,pts_time',
        '-of', 'json', f'rtsp://camera-simulator:8554/{name}'
    ], timeout=seconds + 17)
    data = json.loads(result)
    video, = [s for s in data['streams'] if s['codec_type'] == 'video']
    audio = [s for s in data['streams'] if s['codec_type'] == 'audio']
    times = [float(p['pts_time']) for p in data['packets']
             if p['stream_index'] == video['index'] and 'pts_time' in p]
    size = f"{video['width']}x{video['height']}"
    tracks = [a['codec_name'] for a in audio]
    print(name, video['codec_name'], size, tracks, len(times), 'video packets')
    if (video['codec_name'] != expected['codec'] or size != expected['size']
            or tracks != ([expected['audio']] if 'audio' in expected else [])
            or len(times) < (seconds - 1) * expected['fps'] or len(times) > (seconds + 1) * expected['fps']
            or times[-1] - times[0] < seconds - 2
            or any(b <= a for a, b in zip(times, times[1:]))):
        raise ValueError(f'Unexpected stream or timestamp discontinuity for {name}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--seconds', type=int, default=18)
    seconds = parser.parse_args().seconds
    if seconds < 3:
        parser.error('Probe for at least three seconds')
    cameras = yaml.safe_load(Path(__file__).with_name('cameras.yaml').read_text())
    profiles = [(f'{camera}_{role}', profile)
                for camera, settings in cameras.items() if settings['enabled']
                for role, profile in settings['profiles'].items()]
    with ThreadPoolExecutor() as pool:
        list(pool.map(lambda item: probe(item, seconds), profiles))
