import { useEffect, useRef, useState } from 'preact/hooks';
import { useQuery } from '../../../../query-client.js';
import { useI18n } from '../../../../i18n.js';
import { countHours, matchPreset, SCHEDULE_PRESETS } from '../../../../utils/recording-schedule.js';

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const clock = (hour) => `${String(hour).padStart(2, '0')}:00`;

function utcOffset(minutes) {
  const size = Math.abs(minutes);
  return `UTC${minutes < 0 ? '-' : '+'}${String(Math.floor(size / 60)).padStart(2, '0')}:${String(size % 60).padStart(2, '0')}`;
}

/**
 * The week a camera records in: presets, then one cell per hour.
 * Drag with a mouse, pen or finger to paint. With the keyboard, arrows move
 * between cells and Space or Enter switches one.
 */
export function RecordingScheduleGrid({ schedule, onChange }) {
  const { t } = useI18n();
  const { data: client } = useQuery(['client-config'], '/api/client-config', { timeout: 10000 });
  const gridRef = useRef(null);
  const painting = useRef(null);
  const [focused, setFocused] = useState(0);

  // A drag can cross several cells before the next render
  const hours = useRef(schedule);
  hours.current = schedule;
  const set = (indexes, on) => {
    const next = hours.current.slice();
    for (const index of indexes) next[index] = on;
    hours.current = next;
    onChange(next);
  };
  const toggleAll = (indexes) => set(indexes, !indexes.every((index) => schedule[index]));

  useEffect(() => {
    const stop = () => { painting.current = null; };
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    return () => {
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
  }, []);

  const cellAt = (event) => {
    const cell = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-hour-index]');
    return cell && gridRef.current.contains(cell) ? Number(cell.dataset.hourIndex) : null;
  };
  const startPaint = (event) => {
    const index = cellAt(event);
    if (index === null || event.button) return;
    painting.current = { on: !hours.current[index], last: index };
    setFocused(index);
    set([index], painting.current.on);
  };
  const paint = (event) => {
    if (!painting.current) return;
    const index = cellAt(event);
    if (index === null || index === painting.current.last) return;
    painting.current.last = index;
    set([index], painting.current.on);
  };
  const moveFocus = (event) => {
    const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -24, ArrowRight: 24 }[event.key];
    const day = Math.floor(focused / 24);
    const next = event.key === 'Home' ? day * 24
      : event.key === 'End' ? day * 24 + 23
      : step && focused + step;
    if (next === undefined) return;
    event.preventDefault();
    // Up and down stay inside the day, left and right inside the week
    if (next < 0 || next >= 168 || (Math.abs(step) === 1 && Math.floor(next / 24) !== day)) return;
    setFocused(next);
    gridRef.current.querySelector(`[data-hour-index="${next}"]`).focus();
  };

  const preset = matchPreset(schedule);
  const chip = (active) => `rounded-full border px-2.5 py-1 text-xs font-medium ${active
    ? 'border-primary bg-primary text-primary-foreground'
    : 'border-border hover:border-primary/40 hover:bg-primary/10'}`;

  return (
    <div className="select-none space-y-3">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('streamsConfig.schedulePresets')}>
        {SCHEDULE_PRESETS.map(({ key, hours: week }) => (
          <button key={key} type="button" data-preset={key} aria-pressed={preset === key} className={chip(preset === key)}
            onClick={() => onChange(week)}>
            {t(`streamsConfig.preset.${key}`)}
          </button>
        ))}
        {preset === 'custom' && (
          <span data-testid="schedule-custom" className={chip(true)}>{t('streamsConfig.preset.custom')}</span>
        )}
        <button type="button" data-testid="schedule-clear" className="btn btn-sm ml-2" disabled={!preset}
          onClick={() => set(HOURS.flatMap((hour) => DAY_KEYS.map((_, day) => day * 24 + hour)), false)}>
          {t('streamsConfig.clearSchedule')}
        </button>
        <span data-testid="schedule-total" aria-live="polite" className="ml-auto text-xs font-semibold tabular-nums">
          {t('streamsConfig.hoursPerWeek', { count: countHours(schedule) })}
        </span>
      </div>

      <div className="ui-card overflow-x-auto p-3">
        <div ref={gridRef} role="grid" aria-label={t('streamsConfig.weeklySchedule')} style={{ minWidth: '340px' }}
          onKeyDown={moveFocus} onPointerDown={startPaint} onPointerMove={paint}>
          <div role="row" className="mb-1 flex">
            <div role="columnheader" aria-label={t('streamsConfig.hour')} className="w-12 flex-shrink-0" />
            {DAY_KEYS.map((key, day) => (
              <div key={key} role="columnheader" className="flex-1">
                <button type="button" title={t('streamsConfig.toggleAllDay', { day: t(`streamsConfig.${key}Short`) })}
                  onClick={() => toggleAll(HOURS.map((hour) => day * 24 + hour))}
                  className="w-full rounded py-1 text-center text-xs font-semibold text-muted-foreground hover:bg-primary/10 hover:text-primary">
                  {t(`streamsConfig.${key}Short`)}
                </button>
              </div>
            ))}
          </div>
          {HOURS.map((hour) => (
            <div key={hour} role="row" className="flex h-[18px] items-stretch">
              <div role="rowheader" className="w-12 flex-shrink-0">
                <button type="button" title={t('streamsConfig.toggleHourAllDays', { hour: clock(hour) })}
                  onClick={() => toggleAll(DAY_KEYS.map((_, day) => day * 24 + hour))}
                  className="h-full w-full pr-2 text-right text-micro leading-none text-muted-foreground hover:text-primary">
                  {clock(hour)}
                </button>
              </div>
              {DAY_KEYS.map((key, day) => {
                const index = day * 24 + hour;
                const on = !!schedule[index];
                return (
                  <button key={key} type="button" role="gridcell" data-hour-index={index} aria-selected={on}
                    aria-label={`${t(`streamsConfig.${key}Short`)} ${clock(hour)}–${clock((hour + 1) % 24)}`}
                    tabIndex={index === focused ? 0 : -1} onFocus={() => setFocused(index)}
                    // The pointer already switched it; this is the keyboard or a screen reader
                    onClick={(event) => { if (event.detail === 0) set([index], !schedule[index]); }}
                    style={{ touchAction: 'none' }}
                    className={`m-px flex-1 rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary ${on
                      ? 'bg-primary/75 hover:bg-primary' : 'bg-muted/60 hover:bg-muted'}`} />
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        {t('streamsConfig.scheduleHelp')}
        {client?.recorder_utc_offset_minutes !== undefined && (
          <> <span data-testid="recorder-timezone">{t('streamsConfig.recorderClock', {
            zone: client.recorder_timezone, offset: utcOffset(client.recorder_utc_offset_minutes),
          })}</span></>
        )}
      </p>
    </div>
  );
}
