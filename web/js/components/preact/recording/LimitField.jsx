import { useEffect, useRef, useState } from 'preact/hooks';
import { Input, Select } from '../../ui/index.js';

/**
 * A named choice, or a number. `choices` are the values with a name (such as
 * '0' for no limit); any other value is the number. An unfinished number is
 * reported as '', so "0." on the way to "0.5" never turns into "no limit".
 */
export function LimitField({ id, label, value, onChange, choices, customLabel, unit, defaultNumber = '', disabled, describedBy, ...number }) {
  const current = String(value);
  const named = choices.some((choice) => choice.value === current);
  const [text, setText] = useState(named ? '' : current);
  const reported = useRef(current);

  useEffect(() => {
    if (current === reported.current) return;
    reported.current = current;
    if (!choices.some((choice) => choice.value === current)) setText(current);
  }, [current]);

  const report = (next) => {
    reported.current = next;
    onChange(next);
  };
  const type = (next) => {
    setText(next);
    report(Number(next) > 0 ? next : '');
  };

  return (
    <div class="flex flex-wrap items-center gap-2">
      <Select id={`${id}-mode`} class="!w-auto min-w-[12rem]" aria-label={label} aria-describedby={describedBy}
        disabled={disabled} value={named ? current : 'number'}
        onChange={(event) => (event.currentTarget.value === 'number' ? type(text || defaultNumber) : report(event.currentTarget.value))}>
        {choices.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
        <option value="number">{customLabel}</option>
      </Select>
      {!named && (
        <span class="inline-flex items-center gap-2 text-sm">
          <Input id={id} type="number" class="!w-28" aria-label={`${label} (${unit})`} aria-invalid={current === ''}
            disabled={disabled} value={text} onInput={(event) => type(event.currentTarget.value)} {...number} />
          {unit}
        </span>
      )}
    </div>
  );
}
