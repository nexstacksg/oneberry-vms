import { cx } from './cx.js';

/**
 * SegmentedControl: pick one of a few options (protocol, grid size, date
 * range). Options are { value, label, href?, title? }; an option with href
 * renders as a link (for options that are separate pages). disabled applies to
 * every button option.
 */
export function SegmentedControl({ options, value, onChange, label, disabled = false, className, class: klass }) {
  return (
    <div role="group" aria-label={label} class={cx('segmented', klass, className)}>
      {options.map((option) => {
        const selected = option.value === value;
        if (option.href && !selected) {
          return (
            <a key={option.value} href={option.href} class="segmented-item" title={option.title}>
              {option.label}
            </a>
          );
        }
        return (
          <button
            key={option.value}
            type="button"
            class="segmented-item"
            aria-pressed={selected}
            disabled={disabled}
            title={option.title}
            onClick={() => !selected && onChange?.(option.value)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Tabs: switch views within a page. Items are
 * { value, label, href?, onClick?, id?, controls?, testId? }; an item with href
 * renders as a link (for views that are separate pages), and controls is the id
 * of the panel the tab shows. variant "underline" suits dialogs; "page" is the
 * filled bar at the top of a page.
 */
export function Tabs({ items, value, onChange, label, variant = 'underline', testId, className, class: klass }) {
  const isPage = variant === 'page';
  const tabProps = (item) => ({
    id: item.id,
    role: 'tab',
    'aria-selected': item.value === value,
    'aria-controls': item.controls,
    'data-testid': item.testId,
    class: isPage ? 'page-tab' : 'ui-tab',
  });
  return (
    <div role="tablist" aria-label={label} data-testid={testId} class={cx(isPage ? 'page-tabs' : 'ui-tabs', klass, className)}>
      {items.map((item) =>
        item.href ? (
          <a key={item.value} href={item.href} {...tabProps(item)} onClick={item.onClick}>
            {item.label}
          </a>
        ) : (
          <button key={item.value} type="button" {...tabProps(item)} onClick={() => onChange?.(item.value)}>
            {item.label}
          </button>
        )
      )}
    </div>
  );
}
