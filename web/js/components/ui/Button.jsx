import { cx } from './cx.js';

const VARIANTS = {
  primary: 'btn-primary',
  secondary: 'btn-secondary',
  ghost: 'btn-ghost',
  danger: 'btn-danger',
  success: 'btn-success',
  warning: 'btn-warning',
  info: 'btn-info',
};

const SIZES = { xs: 'btn-xs', sm: 'btn-sm', md: '', lg: 'btn-lg' };

/**
 * Button: every clickable action in the app.
 *
 * variant  primary   the one main action of a view (ink fill)
 *          secondary default, raised neutral
 *          ghost     toolbar and tertiary actions
 *          danger    destructive actions
 * size     xs | sm | md | lg
 * href     renders a link styled as a button
 * pressed  for toggle buttons (sets aria-pressed)
 */
export function Button({
  variant = 'secondary',
  size = 'md',
  href,
  pressed,
  loading = false,
  icon,
  className,
  class: klass,
  children,
  type = 'button',
  ...rest
}) {
  const classes = cx('btn', VARIANTS[variant], SIZES[size], klass, className);
  const content = (
    <>
      {loading ? <span class="loading loading-spinner loading-xs" aria-hidden="true" /> : icon}
      {children}
    </>
  );

  if (href) {
    return (
      <a href={href} class={classes} aria-pressed={pressed} {...rest}>
        {content}
      </a>
    );
  }

  return (
    <button type={type} class={classes} aria-pressed={pressed} aria-busy={loading || undefined} {...rest}>
      {content}
    </button>
  );
}

/**
 * IconButton: a round button holding only an icon. `label` is required and
 * becomes the accessible name and tooltip.
 */
export function IconButton({ label, variant = 'ghost', size = 'md', className, class: klass, children, title, ...rest }) {
  return (
    <Button
      variant={variant}
      size={size}
      class={cx('btn-circle', klass, className)}
      aria-label={label}
      title={title ?? label}
      {...rest}
    >
      {children}
    </Button>
  );
}
