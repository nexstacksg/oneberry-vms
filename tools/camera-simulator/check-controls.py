"""Exercise the running four-camera simulator from the host. Interrupts all feeds."""
import json
import time
from urllib.request import Request, urlopen


def request(path='status'):
    req = Request('http://127.0.0.1:5174/api/' + path,
                  method='GET' if path == 'status' else 'POST',
                  headers={'X-Simulator': '1'})
    with urlopen(req, timeout=20) as response:
        return {p['id']: p for p in json.load(response)['profiles']}


def flowing():
    for _ in range(15):
        profiles = request()
        if all(p['video'] == 'Flowing' for p in profiles.values()):
            return profiles
        time.sleep(1)
    raise RuntimeError('Expected all profiles flowing')


def main():
    before = flowing()
    assert len(before) == 7
    try:
        for target in ('cam01_low', 'cam02', 'all'):
            affected = {key for key, p in before.items() if target in ('all', key, p['camera'])}
            assert affected
            stopped = request(target + '/stop')
            time.sleep(3)
            for key, p in request().items():
                if key in affected:
                    assert stopped[key]['publisher'] == p['publisher'] == 'Stopped'
                    assert p['video'] == 'Offline'
                else:
                    assert p['pid'] == before[key]['pid']
                    assert p['packets'] > before[key]['packets']
            request(target + '/start')
            resumed = flowing()
            request(target + '/restart')
            after = flowing()
            for key in before:
                assert (before[key]['pid'] != resumed[key]['pid']) == (key in affected)
                assert (resumed[key]['pid'] != after[key]['pid']) == (key in affected)
            before = after
            print(target, 'passed')
    finally:
        request('all/start')


if __name__ == '__main__':
    main()
