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
 * Tabs: switch views within a dialog; the tabs of a page are FolderTabs. Items
 * are { value, label, id?, controls?, testId? }, and controls is the id of the
 * panel the tab shows.
 */
export function Tabs({ items, value, onChange, label, testId, className, class: klass }) {
  return (
    <div role="tablist" aria-label={label} data-testid={testId} class={cx('ui-tabs', klass, className)}>
      {items.map((item) => (
        <button
          key={item.value}
          type="button"
          role="tab"
          id={item.id}
          aria-selected={item.value === value}
          aria-controls={item.controls}
          data-testid={item.testId}
          class="ui-tab"
          onClick={() => onChange?.(item.value)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
