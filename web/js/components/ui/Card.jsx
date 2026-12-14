import { cx } from './cx.js';

/**
 * Card: the standard surface for grouped content (settings groups, panels).
 * padding  none | sm | md | lg
 */
const PADDING = { none: '', sm: 'p-3', md: 'p-4', lg: 'p-6' };

export function Card({ as: Tag = 'div', padding = 'md', className, class: klass, children, ...rest }) {
  return (
    <Tag class={cx('ui-card', PADDING[padding], klass, className)} {...rest}>
      {children}
    </Tag>
  );
}

/** Section heading inside a card or page. */
export function SectionTitle({ as: Tag = 'h3', className, class: klass, children, ...rest }) {
  return (
    <Tag class={cx('ui-section-title', klass, className)} {...rest}>
      {children}
    </Tag>
  );
}

/** Page title with optional description and actions on the right. */
export function PageHeader({ title, description, actions, className, class: klass, children }) {
  return (
    <div class={cx('flex flex-wrap items-end justify-between gap-3 mb-4', klass, className)}>
      <div class="flex flex-col gap-1 min-w-0">
        <h1 class="ui-page-title">{title}</h1>
        {description && <p class="text-sm text-muted-foreground">{description}</p>}
        {children}
      </div>
      {actions && <div class="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
