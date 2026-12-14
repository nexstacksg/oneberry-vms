import { cx } from './cx.js';
import { Icon } from './Icon.jsx';

const BANNER_TONES = {
  info: 'border-border bg-muted/40 text-muted-foreground',
  success: 'border-success/30 bg-success/10 text-success-muted-foreground',
  warning: 'border-warning/30 bg-warning/10 text-warning-muted-foreground',
  danger: 'border-destructive/30 bg-destructive/10 text-destructive',
};
const BANNER_ICONS = { info: 'info', success: 'check', warning: 'alert', danger: 'alert' };

/**
 * Banner: a message inside a page or dialog (an error, a warning, a result).
 * tone  info | success | warning | danger (danger is announced at once)
 * icon  an Icon name; defaults to one that fits the tone
 */
export function Banner({ tone = 'info', icon, className, class: klass, children, ...rest }) {
  return (
    <div
      class={cx('flex items-start gap-2 rounded-md border px-3 py-2 text-sm', BANNER_TONES[tone], klass, className)}
      role={tone === 'danger' ? 'alert' : 'status'}
      {...rest}
    >
      <Icon name={icon || BANNER_ICONS[tone]} class="mt-0.5" />
      <div class="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/**
 * EmptyState: what an empty list or panel shows instead of content.
 * icon    an Icon name
 * title   one line saying what is (not) here
 * action  optional button
 */
export function EmptyState({ icon, title, action, className, class: klass, children, ...rest }) {
  return (
    <div class={cx('flex flex-col items-center justify-center text-center py-12', klass, className)} {...rest}>
      {icon && (
        <div class="flex h-14 w-14 items-center justify-center rounded-full bg-muted text-muted-foreground mb-4">
          <Icon name={icon} size={28} />
        </div>
      )}
      <p class="font-medium">{title}</p>
      {children && <p class="text-sm text-muted-foreground mt-1 max-w-md">{children}</p>}
      {action && <div class="mt-4">{action}</div>}
    </div>
  );
}

const PROGRESS_TONES = {
  primary: 'bg-primary',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-destructive',
};

/**
 * ProgressBar: how far a task has got.
 * value  0–max
 * label  accessible name, e.g. "Scan progress"
 * tone   primary | success | warning | danger
 */
export function ProgressBar({ value = 0, max = 100, label, tone = 'primary', size = 'md', className, class: klass, ...rest }) {
  const percent = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div
      class={cx('rounded-full bg-muted overflow-hidden', size === 'sm' ? 'h-1.5' : 'h-2', klass, className)}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.round(value)}
      {...rest}
    >
      <div class={cx('h-full rounded-full transition-all duration-500', PROGRESS_TONES[tone])} style={{ width: `${percent}%` }} />
    </div>
  );
}
