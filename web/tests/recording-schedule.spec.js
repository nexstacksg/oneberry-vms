import {
  cameraSchedule, countHours, isScheduled, matchPreset, SCHEDULE_PRESETS, scheduleFields,
} from '../js/utils/recording-schedule.js';

const preset = (key) => SCHEDULE_PRESETS.find((item) => item.key === key).hours;
const FRIDAY = 5;

describe('recording schedule', () => {
  test.each([['continuous', 168], ['business', 50], ['weekdays', 120], ['weekends', 48], ['overnight', 70]])(
    '%s covers %i hours and is recognised only when exact', (key, total) => {
      expect(preset(key)).toHaveLength(168);
      expect(countHours(preset(key))).toBe(total);
      expect(matchPreset(preset(key))).toBe(key);
      const edited = preset(key).slice();
      edited[0] = !edited[0];
      expect(matchPreset(edited)).toBe('custom');
    });

  test('business hours are 08:00 to 18:00, Monday to Friday', () => {
    const hours = preset('business');
    expect([7, 8, 17, 18].map((hour) => hours[FRIDAY * 24 + hour])).toEqual([false, true, true, false]);
    expect(hours.slice(0, 24).some(Boolean)).toBe(false);
    expect(hours.slice(6 * 24).some(Boolean)).toBe(false);
  });

  test('an empty week matches no preset', () => {
    expect(matchPreset(new Array(168).fill(false))).toBeNull();
  });

  test('open and save keeps full, partial and disabled schedules', () => {
    const partial = new Array(168).fill(false);
    partial[30] = true;
    for (const record of [true, false]) {
      for (const hours of [preset('continuous'), partial]) {
        const saved = { record, ...scheduleFields(hours) };
        expect(cameraSchedule(saved)).toEqual(hours);
        expect({ record, ...scheduleFields(cameraSchedule(saved)) }).toEqual(saved);
      }
    }
  });

  test('a full week is continuous, anything less is scheduled', () => {
    expect(isScheduled({ record: true, ...scheduleFields(preset('continuous')) })).toBe(false);
    expect(isScheduled({ record: true, ...scheduleFields(preset('weekdays')) })).toBe(true);
  });
});
