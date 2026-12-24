"""Run from a disposable Linux directory containing worker and source.mp4."""
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time


def io(pid):
    values = dict(line.split(': ') for line in Path(f'/proc/{pid}/io').read_text().splitlines())
    return [int(values[k]) for k in ('rchar', 'wchar', 'read_bytes', 'write_bytes')]


def batch(count, enabled, trial, folder):
    workers = []
    try:
        for i in range(count):
            path = folder / f'{i}.mp4'
            worker = subprocess.Popen(['./worker', path, str(enabled)], stdout=subprocess.PIPE, text=True)
            workers.append((worker, path))
        for worker, _ in workers:
            status = os.waitid(os.P_PID, worker.pid, os.WSTOPPED | os.WEXITED)
            if status.si_code != os.CLD_STOPPED:
                raise RuntimeError('worker failed before trailer')
        before = [io(worker.pid) for worker, _ in workers]
        start = time.monotonic()
        for worker, _ in workers:
            worker.send_signal(signal.SIGCONT)
        rows = []
        for (worker, path), previous in zip(workers, before):
            status = os.waitid(os.P_PID, worker.pid, os.WSTOPPED | os.WEXITED)
            if status.si_code != os.CLD_STOPPED:
                raise RuntimeError('worker failed at close')
            delta = [a - b for a, b in zip(io(worker.pid), previous)]
            rows.append((*delta, path.stat().st_size))
        elapsed = round(1000 * (time.monotonic() - start), 3)
        for i, (worker, path) in enumerate(workers):
            worker.send_signal(signal.SIGCONT)
            timing, _ = worker.communicate(timeout=10)
            if worker.returncode:
                raise RuntimeError('worker cleanup failed')
            if trial:
                print(count, enabled, trial, i, timing.strip(), *rows[i], elapsed, sep=',', flush=True)
            if not trial and i == 0:
                verify(path, enabled)
    finally:
        for worker, _ in workers:
            if worker.poll() is None:
                worker.kill()
            worker.wait()
            worker.stdout.close()


def verify(path, enabled):
    with path.open('rb') as f:
        header = f.read(128)
    if (b'moov' in header) != bool(enabled):
        raise ValueError('unexpected moov placement')
    for offset in ('0', '58'):
        def decoded(file):
            return subprocess.check_output(['ffmpeg', '-v', 'error', '-xerror', '-ss', offset,
                                            '-i', file, '-frames:v', '25', '-f', 'framemd5', '-'])
        frames = decoded(path)
        if frames != decoded('source.mp4') or len([line for line in frames.splitlines()
                                                  if not line.startswith(b'#')]) != 25:
            raise ValueError('decoded sample mismatch')


if __name__ == '__main__':
    print('writers,faststart,trial,index,trailer_ms,sync_ms,total_ms,rchar,wchar,read_bytes,write_bytes,size,batch_ms')
    for count in map(int, sys.argv[1:]):
        for trial in range(11):
            for enabled in (trial % 2, 1 - trial % 2):
                with tempfile.TemporaryDirectory(dir='.') as tmp:
                    batch(count, enabled, trial, Path(tmp))
