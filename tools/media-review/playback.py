"""Record with fragmented files, then play them in a browser while they grow.

Run through playback.sh, inside the recorder service of the bench.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

import baseline

fragmented, warmup, out = sys.argv[1] == '1', int(sys.argv[2]), Path(sys.argv[3])
baseline.write_config([f'storage.mp4_fragmented={"true" if fragmented else "false"}'])
server = baseline.start_server(True)
baseline.add_cameras(True)
baseline.wait_for(baseline.profiles_flowing, 60, 'all profiles')
time.sleep(warmup)
out.mkdir(parents=True, exist_ok=True)
result = subprocess.run(['node', 'tools/media-review/playback.mjs'], capture_output=True, text=True, timeout=150,
                        env=dict(os.environ, SHOT=str(out / 'playback.png')))
print(result.stdout, result.stderr[-1500:])
stop = baseline.stop_server(server)
rows = baseline.verify(baseline.recordings())
print(json.dumps(dict(stop=stop, breaks={k: v['continuity']['break_count'] for k, v in rows.items()},
                      decode_errors={k: v['decode_errors'] for k, v in rows.items()})))
log = (baseline.DATA / 'lightnvr.log').read_text(errors='replace').splitlines()
(out / 'errors.log').write_text('\n'.join(l for l in log if '[ERROR]' in l or '[WARN]' in l))
