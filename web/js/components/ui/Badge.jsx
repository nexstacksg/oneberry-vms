import { cx } from './cx.js';

/**
 * Badge: a short status or count.
 *
 * tone  neutral | muted | success | warning | danger | info
 *       person | vehicle | motion   (detection data colours)
 * dot   shows a leading dot in the tone's colour
 */
export function Badge({ tone = 'neutral', dot = false, className, class: klass, children, ...rest }) {
  return (
    <span class={cx('badge', tone !== 'neutral' && `badge-${tone}`, klass, className)} {...rest}>
      {dot && <StatusDot tone={tone} />}
      {children}
    </span>
  );
}

const DOT_TONES = {
  success: 'is-success',
  warning: 'is-warning',
  danger: 'is-danger',
  info: 'is-info',
  muted: 'is-muted',
};

/** StatusDot: an 8px dot for stream and service states. */
export function StatusDot({ tone = 'muted', label, className, class: klass, ...rest }) {
  return (
    <span
      class={cx('status-dot', DOT_TONES[tone], klass, className)}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : 'true'}
      title={label}
      {...rest}
    />
  );
}

/** Map a stream status string to a StatusDot tone. */
export function streamStatusTone(status) {
  switch (status) {
    case 'Running':
      return 'success';
    case 'Starting':
    case 'Reconnecting':
    case 'Stopping':
      return 'warning';
    case 'Error':
      return 'danger';
    default:
      return 'muted';
  }
}
