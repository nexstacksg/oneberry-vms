import { cx } from './cx.js';

/** Chip: a removable filter value. */
export function Chip({ children, onRemove, removeLabel = 'Remove', className, class: klass }) {
  return (
    <span class={cx('chip', klass, className)}>
      {children}
      {onRemove && (
        <button type="button" class="btn btn-ghost btn-circle btn-xs" aria-label={removeLabel} onClick={onRemove}>
          <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
          </svg>
        </button>
      )}
    </span>
  );
}

/** Spinner: an inline loading indicator. */
export function Spinner({ size = 'sm', label, className, class: klass }) {
  return (
    <span
      class={cx('loading loading-spinner', `loading-${size}`, klass, className)}
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : 'true'}
    />
  );
}
