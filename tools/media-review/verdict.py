"""Decide whether a benchmark run passed, from its measurements alone.

    python3 verdict.py SUMMARY.json    judge a saved run again

Prints the summary with its verdict. Exit status 0 is a pass and 1 a failure.
"""
import json
from pathlib import Path
import re
import sys

# Rows hold whole seconds, and the last file ends at its last picture.
EDGE_SECONDS = 3
AFTER_FAULT_SECONDS = 2
# FFmpeg's null output rounds two times to one value. No picture is missing.
HARMLESS = ('non monotonically increasing dts',)
EXAMPLES = 20  # Entries kept of a long list, once everything has been counted


def planned(run, camera, begin, end):
    """The deliberate outage that explains missing footage from begin to end."""
    for outage in run.get('outages', []):
        if outage.get('cameras') and camera not in outage['cameras']:
            continue
        # A crash also costs what was not on disk yet: a few seconds of a hybrid
        # file, but the whole open file in the other formats.
        lead = 10 if run['format'] == 'hybrid' or outage['kind'] != 'crash' else run['file_seconds'] + 10
        if begin >= outage['from'] - lead and end <= outage['to'] + AFTER_FAULT_SECONDS:
            return outage['kind']
    return None


def decoder_report(lines):
    """Count every message of one file, then keep examples of the real errors."""
    # A repeat belongs to the message before it, which was counted
    lines = [line for line in lines if not line.strip().startswith('Last message repeated')]
    errors = [line for line in lines if not any(text in line for text in HARMLESS)]
    status = next((int(line[5:]) for line in lines if re.fullmatch(r'exit -?\d+', line)), 0)
    return dict(errors=len(errors), warnings=len(lines) - len(errors), exit_status=status, examples=errors[:10])


def decoder_failures(entry):
    files = entry.get('decode_problems', {}).values()
    # Older summaries kept the first ten lines of a file and the number of all
    kept = sum(len(file) for file in files if isinstance(file, list))
    lost = entry.get('decode_errors', 0) - kept if any(isinstance(file, list) for file in files) else 0
    reports = [decoder_report(file) if isinstance(file, list) else file for file in files]
    count = sum(report['errors'] for report in reports)
    if count or any(report['exit_status'] for report in reports):
        first = next((line for report in reports for line in report['examples']), 'exit status')
        return [f'{count} decode errors, first: {first}']
    return [f'{lost} decoder messages were not saved, so they cannot be judged'] if lost > 0 else []


def shorten(summary):
    """Drop most of the long lists of a judged run, but nothing that failed it."""
    for entry in summary.get('recordings', {}).values():
        if entry.get('continuity'):
            breaks = sorted(entry['continuity']['breaks'], key=lambda item: bool(item.get('planned')))
            entry['continuity']['breaks'] = breaks[:EXAMPLES]


def judge_camera(run, name, entry):
    """Failures of one camera, and the seconds each planned outage cost it."""
    failures, losses = [], {}
    if not entry or not entry.get('files') or not entry.get('bytes'):
        return ['recorded nothing'], losses

    def missing(begin, end, what):
        kind = planned(run, name, begin, end)
        if kind:
            losses[kind] = losses.get(kind, 0) + max(0, end - begin)
        else:
            failures.append(what)

    if entry['first'] > run['measured_from'] + EDGE_SECONDS:
        failures.append(f"first footage {entry['first'] - run['measured_from']:.0f} s after measuring began")
    if entry['last'] is None or entry['last'] < run['recorded_until'] - EDGE_SECONDS:
        failures.append('stopped recording before the end')
    for gap in entry['catalog_gaps']:
        missing(gap['from'], gap['to'], f"gap of {gap['to'] - gap['from']} s at {gap['from']}")
    for overlap in entry['catalog_overlaps']:
        failures.append(f"files overlap by {overlap['from'] - overlap['to']} s at {overlap['to']}")
    for file in entry['unreadable']:
        missing(file['from'], file['to'] or file['from'], f"unreadable file at {file['from']}")
    if entry['incomplete']:
        failures.append(f"{entry['incomplete']} files never finished")
    wrong = {kind: count for kind, count in entry['formats'].items() if kind not in (run['format'], 'unreadable')}
    if wrong:
        failures.append(f"wrote {wrong} instead of {run['format']}")

    if entry['checked']:
        pictures = entry.get('continuity')
        if not pictures or not pictures['recorded_frames']:
            failures.append('no picture could be read')
        else:
            if pictures['unknown']:
                failures.append(f"{pictures['unknown']} pictures are not from the source")
            breaks = pictures['breaks']
            total = pictures.get('break_count', len(breaks))
            for item in breaks:
                # Seconds were counted by the catalog gap already
                item['planned'] = planned(run, name, item['from'], item['to']) if item['kind'] == 'skip' else None
            unplanned = [item for item in breaks if not item['planned']]
            if total == len(breaks):
                pictures['unplanned_breaks'] = len(unplanned)
            count = pictures.get('unplanned_breaks')
            if count is None:
                failures.append(f'{total - len(breaks)} breaks were not saved, so they cannot be judged')
            elif count:
                item = unplanned[0]
                more = f', and {count - 1} more breaks' if count > 1 else ''
                failures.append(f"{item['kind']} of {item['step']} pictures at {item['from']}{more}")
        failures += decoder_failures(entry)
    return failures, losses


def judge(summary):
    """Add result, failures, planned losses and which cameras were read back."""
    if summary.get('result') == 'error':
        return False  # It never finished, so what was measured proves nothing
    run, failures, losses = summary['run'], [], {}
    for key in ('stop', 'restart_stop'):
        if summary.get(key, {'exit_code': 0})['exit_code']:
            failures.append(f"server ended with status {summary[key]['exit_code']}")
    if summary.get('viewers_alive_at_end', 0) != run['viewers']:
        failures.append(f"{summary.get('viewers_alive_at_end', 0)} of {run['viewers']} viewers were left")
    if run['playback_clients']:
        load = summary.get('load') or {}
        if load.get('errors'):
            failures.append(f"look-back requests failed: {load['errors']}")
        if not load.get('seek'):
            failures.append('look-back clients played nothing')
    if run['records']:
        entries = summary.get('recordings', {})
        if not run['cameras']:
            failures.append('no cameras were expected')
        for name in run['cameras']:
            found, lost = judge_camera(run, name, entries.get(name))
            failures += [f'{name}: {text}' for text in found]
            for kind, seconds in lost.items():
                losses.setdefault(kind, {})[name] = seconds
        read = [n for n in run['cameras'] if entries.get(n, {}).get('checked')]
        if not read:
            failures.append('no camera had its pictures checked')
        summary['pictures_checked'] = read
        summary['catalog_only'] = [n for n in run['cameras'] if n not in read]
    summary['planned_losses'] = {
        kind: dict(cameras=len(by_camera), total_seconds=sum(by_camera.values()),
                   longest_seconds=max(by_camera.values())) for kind, by_camera in losses.items()}
    summary['failures'] = failures
    summary['result'] = 'fail' if failures else 'pass'
    return not failures


if __name__ == '__main__':
    saved = json.loads(Path(sys.argv[1]).read_text())
    passed = judge(saved)
    print(json.dumps(saved, indent=1))
    sys.exit(0 if passed else 1)
