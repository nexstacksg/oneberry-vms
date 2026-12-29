import { HEALTH_FILTERS, compareProblems } from '../js/utils/health-filter-utils.js';

const cameras = [
  { name: 'ok', status: 'up', recording_stalled: false },
  { name: 'idle', status: 'up', recording_expected: false },
  { name: 'off', status: 'disabled' },
  { name: 'slow', status: 'degraded' },
  { name: 'unsaved', status: 'up', recording_stalled: true },
  { name: 'gone', status: 'down' },
];
const names = (filter) => cameras.filter(HEALTH_FILTERS[filter]).map(({ name }) => name);

test('filters', () => {
  expect(names('all')).toHaveLength(6);
  expect(names('problems')).toEqual(['slow', 'unsaved', 'gone']);
  expect(names('down')).toEqual(['gone']);
  expect(names('degraded')).toEqual(['slow']);
  // A camera that is not meant to record is no problem
  expect(names('notSaving')).toEqual(['unsaved']);
});

test('worst first, equal ones keep their order', () => {
  expect([...cameras].sort(compareProblems).map(({ name }) => name)).toEqual(['gone', 'unsaved', 'slow', 'ok', 'idle', 'off']);
});
