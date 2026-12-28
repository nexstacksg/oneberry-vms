"""The benchmark scripts must not report a failed or unverified run as a pass.

A stand-in for docker replaces the runner. It judges prepared measurements with
the real verdict, so both exit statuses and reasons go the way they do in a run.
"""
import copy
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
TOOLS = ROOT / 'tools/media-review'
sys.path.insert(0, str(TOOLS))
sys.dont_write_bytecode = True
import baseline  # noqa: E402
from verdict import judge, shorten  # noqa: E402

FAKE_DOCKER = f'''#!{sys.executable}
import json, os, runpy, sys
name = sys.argv[-1].rsplit('/', 1)[1]
with open(os.environ['CALLS'], 'a') as calls:
    calls.write(' '.join(sys.argv[1:]) + '\\n')
case = json.load(open(os.environ['CASES'])).get(name) or json.load(open(os.environ['CASES']))['*']
if case.get('print') is not None:
    print(case['print'])
    sys.exit(case['status'])
path = os.environ['CASES'] + '.summary'
json.dump(case['summary'], open(path, 'w'))
sys.argv = ['verdict.py', path]
sys.path.insert(0, {str(TOOLS)!r})
sys.dont_write_bytecode = True
runpy.run_path({str(TOOLS / 'verdict.py')!r}, run_name='__main__')
'''


def camera(checked=True):
    entry = {'files': 3, 'incomplete': 0, 'bytes': 1000, 'first': 940, 'last': 1120, 'formats': {'hybrid': 3},
             'unreadable': [], 'catalog_gaps': [], 'catalog_overlaps': [], 'checked': checked}
    if checked:
        entry.update(continuity={'recorded_frames': 4500, 'unknown': 0, 'breaks': []}, decode_problems={})
    return entry


def clean():
    return {'run': {'format': 'hybrid', 'records': True, 'file_seconds': 60, 'cameras': ['cam01', 'cam02'],
                    'viewers': 0, 'playback_clients': 0, 'outages': [], 'measured_from': 1000.5,
                    'recorded_until': 1120.4},
            'stop': {'exit_code': 0}, 'recordings': {'cam01': camera(), 'cam02': camera(checked=False)}}


def skip(begin, end, kind='skip'):
    return {'file': 1, 'frame': 0, 'kind': kind, 'step': 25, 'at_boundary': True, 'from': begin, 'to': end}


def broken(change):
    summary = clean()
    change(summary)
    return summary


BROKEN = {
    'missing camera': (lambda s: s['recordings'].pop('cam02'), 'cam02: recorded nothing'),
    'camera without footage': (lambda s: s['recordings']['cam02'].update(bytes=0), 'cam02: recorded nothing'),
    'gap': (lambda s: s['recordings']['cam02'].update(catalog_gaps=[{'from': 1000, 'to': 1002}]), 'cam02: gap of 2 s'),
    'overlap': (lambda s: s['recordings']['cam02'].update(catalog_overlaps=[{'from': 1002, 'to': 1000}]), 'overlap'),
    'missing pictures': (lambda s: s['recordings']['cam01']['continuity'].update(breaks=[skip(1000, 1000)]),
                         'cam01: skip of 25 pictures'),
    'foreign pictures': (lambda s: s['recordings']['cam01']['continuity'].update(unknown=1), 'not from the source'),
    'wrong format': (lambda s: s['recordings']['cam02'].update(formats={'faststart': 3}), 'instead of hybrid'),
    'unreadable': (lambda s: s['recordings']['cam01'].update(unreadable=[{'from': 1000, 'to': 1060}]), 'unreadable'),
    'unfinished': (lambda s: s['recordings']['cam01'].update(incomplete=1), 'never finished'),
    'late start': (lambda s: s['recordings']['cam01'].update(first=1030), 'after measuring began'),
    'early end': (lambda s: s['recordings']['cam01'].update(last=1090), 'before the end'),
    'nothing read back': (lambda s: s['recordings'].update(cam01=camera(False)), 'no camera had its pictures checked'),
    'damaged pictures': (lambda s: s['recordings']['cam01'].update(decode_problems={'0': ['bad slice']}), 'decode errors'),
    'server failed': (lambda s: s['stop'].update(exit_code=-11), 'status -11'),
    'viewer left': (lambda s: (s['run'].update(viewers=64), s.update(viewers_alive_at_end=63)), '63 of 64 viewers'),
    'look-back failed': (lambda s: (s['run'].update(playback_clients=4), s.update(load={'errors': {'seek 503': 1}, 'seek': {}})),
                         'look-back requests failed'),
}


class Verdict(unittest.TestCase):
    def test_clean_run_passes_and_names_what_was_not_read(self):
        summary = clean()
        self.assertTrue(judge(summary))
        self.assertEqual(('pass', [], ['cam01'], ['cam02']), (
            summary['result'], summary['failures'], summary['pictures_checked'], summary['catalog_only']))

    def test_rounding_notes_of_the_checker_are_no_damage(self):
        note = 'Application provided invalid, non monotonically increasing dts to muxer'
        self.assertTrue(judge(broken(lambda s: s['recordings']['cam01'].update(decode_problems={'0': [note]}))))

    def test_every_defect_fails_with_its_reason(self):
        for name, (change, reason) in BROKEN.items():
            with self.subTest(name):
                summary = broken(change)
                self.assertFalse(judge(summary))
                self.assertIn(reason, ' '.join(summary['failures']))

    def test_planned_outage_is_counted_apart(self):
        summary = clean()
        summary['run']['outages'] = [{'kind': 'crash', 'from': 1050, 'to': 1065}]
        for entry in summary['recordings'].values():
            entry['catalog_gaps'] = [{'from': 1046, 'to': 1062}]
        summary['recordings']['cam01']['continuity']['breaks'] = [skip(1046, 1062)]
        self.assertTrue(judge(summary), summary['failures'])
        self.assertEqual({'crash': {'cameras': 2, 'total_seconds': 32, 'longest_seconds': 16}}, summary['planned_losses'])

        for gap in ({'from': 1000, 'to': 1062}, {'from': 1046, 'to': 1080}, {'from': 1100, 'to': 1102}):
            other = copy.deepcopy(summary)
            other['recordings']['cam02']['catalog_gaps'].append(gap)
            self.assertFalse(judge(other), gap)
        # Repeated pictures are never explained by an outage
        summary['recordings']['cam01']['continuity']['breaks'] = [skip(1046, 1062, 'duplicate')]
        self.assertFalse(judge(summary))

    def test_outage_of_one_camera_excuses_no_other(self):
        summary = clean()
        summary['run']['outages'] = [{'kind': 'camera', 'cameras': ['cam01'], 'from': 1050, 'to': 1065}]
        summary['recordings']['cam02']['catalog_gaps'] = [{'from': 1050, 'to': 1060}]
        self.assertFalse(judge(summary))

    def test_format_is_read_from_the_file(self):
        box = lambda kind, body=b'': (8 + len(body)).to_bytes(4) + kind + body
        files = {'hybrid': box(b'free') + box(b'mdat', b'iso5' + box(b'moov') + box(b'moof')) + box(b'moov'),
                 'faststart': box(b'ftyp') + box(b'moov') + box(b'free') + box(b'mdat', b'x' * 9),
                 'plain': box(b'ftyp') + box(b'free') + box(b'mdat', b'x' * 9) + box(b'moov'),
                 'unreadable': box(b'ftyp') + box(b'free') + b'\0\0\0\0mdat' + b'x' * 9}
        with tempfile.TemporaryDirectory() as folder:
            for kind, data in files.items():
                path = Path(folder) / kind
                path.write_bytes(data)
                self.assertEqual(kind, baseline.format_of(path))
            self.assertEqual('unreadable', baseline.format_of(Path(folder) / 'absent'))

    def test_saved_settings_hold_nothing_private(self):
        kept = baseline.settings('[storage]\npath = /srv/video\nswap_file = /srv/swap\nmp4_fragmented = true ; on\ns3_secret = abc\n'
                                 '[web]\npassword = admin\n')
        self.assertEqual({'storage': {'mp4_fragmented': 'true'}}, kept)


ROUNDING = 'Application provided invalid, non monotonically increasing dts to muxer'


def verified(decoder_output, breaks=()):
    """A run whose first camera went through the real checks, with this output."""
    row = {'id': 1, 'stream_name': 'cam01', 'file_path': 'a.mp4', 'start_time': 940, 'end_time': 1120,
           'size_bytes': 1000, 'is_complete': 1, 'codec': 'h264', 'width': 640, 'height': 360}
    frames = {'recorded_frames': 4500, 'unknown': 0, 'breaks': list(breaks), 'break_count': len(breaks)}
    summary = clean()
    with mock.patch.multiple(baseline, format_of=lambda path: 'hybrid', codec_of=lambda path: 'h264',
                             continuity=lambda name, paths: frames, decode_errors=lambda path: list(decoder_output)):
        summary['recordings']['cam01'] = baseline.verify_camera([row], 'cam01', True)
    return summary


class LongLists(unittest.TestCase):
    """A summary keeps only examples. That must not change the verdict."""

    def both(self, summary):
        live = judge(summary)
        shorten(summary)
        saved = json.loads(json.dumps(summary))
        self.assertLess(len(json.dumps(saved)), 20000)
        self.assertEqual(live, judge(saved), 'the saved run is judged differently')
        self.assertEqual(summary['failures'], saved['failures'])
        return live, ' '.join(summary['failures'])

    def test_decoder_errors_after_many_warnings(self):
        for output, reason in (([ROUNDING] * 10 + ['bad slice', 'exit 1'], '2 decode errors, first: bad slice'),
                               ([ROUNDING] * 500 + ['bad slice'], '1 decode errors, first: bad slice'),
                               (['bad slice'] * 500, '500 decode errors'),
                               ([ROUNDING] * 10 + ['exit 1'], 'exit 1'), (['exit -11'], 'exit -11')):
            passed, failures = self.both(verified(output))
            self.assertFalse(passed, output[-2:])
            self.assertIn(reason, failures)

    def test_warnings_alone_pass(self):
        for output in ([], [ROUNDING], [ROUNDING] * 500, [ROUNDING, '    Last message repeated 7 times']):
            self.assertEqual((True, ''), self.both(verified(output)))

    def test_unplanned_break_after_many_planned_ones(self):
        planned = [dict(skip(0, 0), file=0, at_boundary=False) for _ in range(40)]
        summary = verified([], planned + [dict(skip(0, 0, 'duplicate'), file=0, at_boundary=False)])
        summary['run']['outages'] = [{'kind': 'crash', 'from': 950, 'to': 1120}]
        passed, failures = self.both(summary)
        self.assertFalse(passed)
        self.assertIn('duplicate of 25 pictures', failures)
        summary = verified([], planned)
        summary['run']['outages'] = [{'kind': 'crash', 'from': 950, 'to': 1120}]
        self.assertEqual((True, ''), self.both(summary))

    def test_older_summary_that_lost_its_errors_is_no_pass(self):
        summary = clean()
        summary['recordings']['cam01'].update(decode_errors=12, decode_problems={'0': [ROUNDING] * 10})
        self.assertFalse(judge(summary))
        summary = clean()
        summary['recordings']['cam01']['continuity']['break_count'] = 21
        self.assertFalse(judge(summary))

    def test_run_that_ended_in_an_error_stays_one(self):
        summary = dict(clean(), result='error', failures=['TimeoutError: no recordings'])
        self.assertFalse(judge(summary))
        self.assertEqual(('error', ['TimeoutError: no recordings']), (summary['result'], summary['failures']))


class Scripts(unittest.TestCase):
    def script(self, cases, *arguments, name='capacity.sh', **env):
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            (folder / 'docker').write_text(FAKE_DOCKER)
            (folder / 'docker').chmod(0o755)
            (folder / 'cases').write_text(json.dumps(cases))
            result = subprocess.run(['bash', str(TOOLS / name), *arguments], cwd=ROOT, capture_output=True, text=True,
                                    env=dict(os.environ, PATH=f'{folder}:{os.environ["PATH"]}',
                                             CASES=str(folder / 'cases'), CALLS=str(folder / 'calls'), **env))
            return result, (folder / 'calls').read_text().splitlines()

    def test_single_run_and_ladder_report_every_kind_of_failure(self):
        good = {'summary': clean()}
        bad = {name: {'summary': broken(change)} for name, (change, _) in BROKEN.items()}
        bad['late decoder error'] = {'summary': verified([ROUNDING] * 10 + ['bad slice', 'exit 1'])}
        bad['runner failed'] = {'print': '', 'status': 1}
        bad['no summary'] = {'print': '', 'status': 0}
        bad['summary of a failed run'] = {'print': json.dumps({'result': 'fail'}, indent=1), 'status': 0}
        self.assertEqual(0, self.script({'*': good}, 'one', 'record')[0].returncode)
        for name, case in bad.items():
            with self.subTest(name):
                self.assertNotEqual(0, self.script({'*': case}, 'one', 'record')[0].returncode)
        for name in ('gap', 'late decoder error', 'runner failed', 'no summary'):
            with self.subTest(f'ladder, {name}'):
                result, calls = self.script({'*': good, 'ladder-hybrid-4': bad[name]}, LADDER='4 8', LIGHT_LADDER='')
                self.assertEqual(1, result.returncode)
                self.assertEqual(4, len(calls), 'the ladder must go on')
                self.assertIn('ladder-hybrid-4 FAILED', result.stdout)
                self.assertIn('ladder-hybrid-8 passed', result.stdout)

    def test_ladder_pairs_both_formats_at_every_load(self):
        result, calls = self.script({'*': {'summary': clean()}})
        self.assertEqual(0, result.returncode, result.stdout + result.stderr)
        self.assertEqual(14, len(calls))
        for first, second in zip(calls[::2], calls[1::2]):
            self.assertIn('--format faststart', first)
            self.assertEqual(first.replace('faststart', 'hybrid'), second)

    def test_phase_0_script_keeps_failures_too(self):
        result, _ = self.script({'*': {'summary': clean()}, 'viewer': {'print': '', 'status': 1}}, name='baseline.sh')
        self.assertEqual(1, result.returncode)


if __name__ == '__main__':
    unittest.main()
