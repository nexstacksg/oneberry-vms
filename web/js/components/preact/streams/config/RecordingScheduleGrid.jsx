import { useEffect, useRef, useCallback } from 'preact/hooks';
import { useI18n } from '../../../../i18n.js';

const HOURS_PER_DAY = 24;
export const HOURS_PER_WEEK = 7 * HOURS_PER_DAY;

/**
 * Recording Schedule Grid Component
 * Interactive 7-day × 24-hour weekly grid for scheduling continuous recording
 */
export function RecordingScheduleGrid({ schedule, onChange }) {
  const { t } = useI18n();
  const isDragging = useRef(false);
  const dragValue = useRef(true);

  const DAYS = [
    t('streamsConfig.sunShort'),
    t('streamsConfig.monShort'),
    t('streamsConfig.tueShort'),
    t('streamsConfig.wedShort'),
    t('streamsConfig.thuShort'),
    t('streamsConfig.friShort'),
    t('streamsConfig.satShort')
  ];
  const HOURS = Array.from({ length: HOURS_PER_DAY }, (_, i) => {
    if (i === 0) return '12am';
    if (i < 12) return `${i}am`;
    if (i === 12) return '12pm';
    return `${i - 12}pm`;
  });

  useEffect(() => {
    const handleMouseUp = () => { isDragging.current = false; };
    window.addEventListener('mouseup', handleMouseUp);
    return () => window.removeEventListener('mouseup', handleMouseUp);
  }, []);

  const handleCellMouseDown = useCallback((e, dayIdx, hourIdx) => {
    e.preventDefault();
    const newVal = !schedule[dayIdx * HOURS_PER_DAY + hourIdx];
    dragValue.current = newVal;
    isDragging.current = true;
    const s = schedule.slice();
    s[dayIdx * HOURS_PER_DAY + hourIdx] = newVal;
    onChange(s);
  }, [schedule, onChange]);

  const handleCellMouseEnter = useCallback((dayIdx, hourIdx) => {
    if (!isDragging.current) return;
    const s = schedule.slice();
    s[dayIdx * HOURS_PER_DAY + hourIdx] = dragValue.current;
    onChange(s);
  }, [schedule, onChange]);

  const toggleDay = useCallback((dayIdx) => {
    const allOn = Array.from({ length: HOURS_PER_DAY }).every(
      (_, h) => schedule[dayIdx * HOURS_PER_DAY + h]
    );
    const s = schedule.slice();
    for (let h = 0; h < HOURS_PER_DAY; h++) s[dayIdx * HOURS_PER_DAY + h] = !allOn;
    onChange(s);
  }, [schedule, onChange]);

  const toggleHour = useCallback((hourIdx) => {
    const allOn = Array.from({ length: 7 }).every((_, d) => schedule[d * HOURS_PER_DAY + hourIdx]);
    const s = schedule.slice();
    for (let d = 0; d < 7; d++) s[d * HOURS_PER_DAY + hourIdx] = !allOn;
    onChange(s);
  }, [schedule, onChange]);

  /** Build the boolean pattern array for a given preset key */
  const getPresetPattern = useCallback((preset) => {
    const p = Array(HOURS_PER_WEEK).fill(false);
    if (preset === 'weekdays') {
      for (let d = 1; d <= 5; d++) for (let h = 0; h < HOURS_PER_DAY; h++) p[d * HOURS_PER_DAY + h] = true;
    } else if (preset === 'business') {
      for (let d = 1; d <= 5; d++) for (let h = 8; h < 18; h++) p[d * HOURS_PER_DAY + h] = true;
    } else if (preset === 'nights') {
      for (let d = 0; d < 7; d++) {
        for (let h = 0; h < 6; h++) p[d * HOURS_PER_DAY + h] = true;
        for (let h = 20; h < HOURS_PER_DAY; h++) p[d * HOURS_PER_DAY + h] = true;
      }
    } else if (preset === 'weekends') {
      for (const d of [0, 6]) for (let h = 0; h < HOURS_PER_DAY; h++) p[d * HOURS_PER_DAY + h] = true;
    }
    return p;
  }, []);

  /** Check if every hour in a preset's pattern is currently enabled */
  const isPresetActive = useCallback((presetKey) => {
    const pattern = getPresetPattern(presetKey);
    return pattern.some(Boolean) && pattern.every((on, i) => !on || schedule[i]);
  }, [schedule, getPresetPattern]);

  const applyPreset = useCallback((preset) => {
    // Absolute presets — always replace the entire schedule
    if (preset === 'all') { onChange(Array(HOURS_PER_WEEK).fill(true)); return; }
    if (preset === 'none') { onChange(Array(HOURS_PER_WEEK).fill(false)); return; }

    // Toggleable presets — OR on / remove off
    const pattern = getPresetPattern(preset);
    const active = isPresetActive(preset);
    const s = schedule.slice();
    for (let i = 0; i < HOURS_PER_WEEK; i++) {
      if (pattern[i]) s[i] = !active;
    }
    onChange(s);
  }, [schedule, onChange, getPresetPattern, isPresetActive]);

  const scheduledHours = schedule.filter(Boolean).length;
  const PRESETS = [
    { key: 'all', label: '24/7' },
    { key: 'weekdays', label: t('streamsConfig.weekdays') },
    { key: 'business', label: t('streamsConfig.businessHours') },
    { key: 'nights', label: t('streamsConfig.nights') },
    { key: 'weekends', label: t('streamsConfig.weekends') },
    { key: 'none', label: t('streamsConfig.clearAll') },
  ];

  return (
    <div className="space-y-2 select-none" style={{ userSelect: 'none' }}>
      {/* Presets & counter */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs text-muted-foreground font-medium">{t('streamsConfig.quickSelect')}:</span>
        {PRESETS.map(p => {
          const toggleable = p.key !== 'all' && p.key !== 'none';
          const active = toggleable && isPresetActive(p.key);
          return (
            <button
              key={p.key}
              type="button"
              onClick={() => applyPreset(p.key)}
              className={`px-2 py-0.5 text-xs rounded-full border transition-all duration-150 font-medium ${
                active
                  ? 'bg-primary text-primary-foreground border-primary shadow-sm'
                  : 'border-border hover:bg-primary/10 hover:border-primary/40 hover:text-primary'
              }`}
            >
              {p.label}
            </button>
          );
        })}
        <span className="ml-auto text-xs font-semibold text-primary tabular-nums">
          {t('streamsConfig.hoursPerWeek', { count: scheduledHours })}
        </span>
      </div>

      {/* Grid */}
      <div className="ui-card overflow-x-auto p-3">
        <div style={{ minWidth: '340px' }}>
          {/* Day header row */}
          <div className="flex mb-1">
            <div className="flex-shrink-0" style={{ width: '28px' }} />
            {DAYS.map((day, dayIdx) => (
              <button
                key={day}
                type="button"
                title={t('streamsConfig.toggleAllDay', { day })}
                onClick={() => toggleDay(dayIdx)}
                className="flex-1 text-center text-micro font-semibold text-muted-foreground hover:text-primary hover:bg-primary/10 rounded transition-colors py-0.5 leading-none"
              >
                {day}
              </button>
            ))}
          </div>

          {/* Hour rows */}
          {HOURS.map((hourLabel, hourIdx) => (
            <div key={hourIdx} className="flex items-center" style={{ height: '13px', marginBottom: '1px' }}>
              {/* Hour label — clickable to toggle row */}
              <button
                type="button"
                title={t('streamsConfig.toggleHourAllDays', { hour: hourLabel })}
                onClick={() => toggleHour(hourIdx)}
                className="flex-shrink-0 flex items-center justify-end pr-1.5 hover:text-primary transition-colors"
                style={{ width: '28px', height: '13px' }}
              >
                {hourIdx % 3 === 0 && (
                  <span className="text-micro text-muted-foreground leading-none">{hourLabel}</span>
                )}
              </button>
              {/* Day cells */}
              {DAYS.map((_, dayIdx) => {
                const isActive = !!schedule[dayIdx * HOURS_PER_DAY + hourIdx];
                return (
                  <div
                    key={dayIdx}
                    className={`flex-1 rounded-sm cursor-pointer transition-colors ${
                      isActive
                        ? 'bg-primary/70 hover:bg-primary'
                        : 'bg-muted/40 hover:bg-muted/80'
                    }`}
                    style={{ height: '12px', margin: '0 1px' }}
                    onMouseDown={(e) => handleCellMouseDown(e, dayIdx, hourIdx)}
                    onMouseEnter={() => handleCellMouseEnter(dayIdx, hourIdx)}
                  />
                );
              })}
            </div>
          ))}

          {/* Legend */}
          <div className="flex items-center justify-end gap-3 mt-2 pt-2 border-t border-border/50">
            <div className="flex items-center gap-1">
              <div className="w-3 h-2.5 rounded-sm bg-muted/40 border border-border/30" />
              <span className="text-micro text-muted-foreground">{t('streamsConfig.noRecording')}</span>
            </div>
            <div className="flex items-center gap-1">
              <div className="w-3 h-2.5 rounded-sm bg-primary/70" />
              <span className="text-micro text-muted-foreground">{t('streamsConfig.recordingActive')}</span>
            </div>
            <span className="text-micro text-muted-foreground italic">{t('streamsConfig.clickHeadersOrDragCells')}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
