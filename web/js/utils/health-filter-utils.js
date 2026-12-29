/** Health tab: which cameras each filter shows, and their order */

// Only cameras that should be recording can be stalled
export const HEALTH_FILTERS = {
  all: () => true,
  // A disabled camera or one still starting is no problem
  problems: (stream) => ['down', 'degraded'].includes(stream.status) || !!stream.recording_stalled,
  down: (stream) => stream.status === 'down',
  degraded: (stream) => stream.status === 'degraded',
  notSaving: (stream) => !!stream.recording_stalled,
};

function rank(stream) {
  if (stream.status === 'down') return 0;
  if (stream.recording_stalled) return 1;
  return stream.status === 'degraded' ? 2 : 3;
}

/** Worst first */
export const compareProblems = (a, b) => rank(a) - rank(b);
