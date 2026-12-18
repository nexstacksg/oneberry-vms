// A week is 168 booleans, Sunday 00:00 first, in the recorder's local time.
export const HOURS_PER_WEEK = 168;

const week = (selected) => Array.from({ length: HOURS_PER_WEEK },
  (_, i) => selected(Math.floor(i / 24), i % 24));
const weekday = (day) => day >= 1 && day <= 5;

export const SCHEDULE_PRESETS = [
  { key: 'continuous', hours: week(() => true) },
  { key: 'business', hours: week((day, hour) => weekday(day) && hour >= 8 && hour < 18) },
  { key: 'weekdays', hours: week(weekday) },
  { key: 'weekends', hours: week((day) => !weekday(day)) },
  { key: 'overnight', hours: week((_, hour) => hour >= 20 || hour < 6) },
];

const isWeek = (hours) => Array.isArray(hours) && hours.length === HOURS_PER_WEEK;

export const sameSchedule = (a, b) => a.every((on, i) => !!on === !!b[i]);
export const countHours = (hours) => hours.filter(Boolean).length;

/** The preset these hours match exactly, 'custom', or null when none are selected. */
export function matchPreset(hours) {
  if (!countHours(hours)) return null;
  return SCHEDULE_PRESETS.find((preset) => sameSchedule(preset.hours, hours))?.key || 'custom';
}

/** The hours a saved camera records in. Without a schedule it records all week. */
export function cameraSchedule(stream) {
  return stream.record_on_schedule && isWeek(stream.recording_schedule)
    ? stream.recording_schedule.map(Boolean)
    : SCHEDULE_PRESETS[0].hours;
}

/** True when some hours of the week are left out. */
export const isScheduled = (stream) => countHours(cameraSchedule(stream)) < HOURS_PER_WEEK;

/** API fields for these hours. */
export const scheduleFields = (hours) => ({
  record_on_schedule: countHours(hours) < HOURS_PER_WEEK,
  recording_schedule: hours,
});
