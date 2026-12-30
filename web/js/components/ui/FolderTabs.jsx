import { useFolderOutline } from './folder-outline.js';

/**
 * FolderTabs: the tabs at the top of a page, drawn as a folder whose selected
 * tab opens into the page below. The outline slides to a newly selected tab,
 * and a highlight glides from it to the tab under the mouse. Items are
 * { value, label, href?, onClick?, id?, controls?, testId? }; one with href is
 * a separate page, and slideKey joins the tabs of such pages so that the
 * outline slides from one to the other. Children sit at the end of the row.
 */
export function FolderTabs({ items, value, onChange, label, testId, slideKey, children }) {
  const { bar, line, glide, listProps } = useFolderOutline({ value, watch: items.length, slideKey });

  const tabProps = (item) => ({
    id: item.id,
    role: 'tab',
    'aria-selected': item.value === value,
    'aria-controls': item.controls,
    'data-testid': item.testId,
    class: 'folder-tab',
  });

  // The tabs stay in view while the page scrolls: another tab starts at its top
  const select = (next) => {
    if (next !== value) window.scrollTo(0, 0);
    onChange?.(next);
  };

  return (
    <div ref={bar} class="folder-tabs">
      <svg class="folder-tabs-line" aria-hidden="true"><path ref={line} /></svg>
      <span ref={glide} class="folder-tabs-glide" aria-hidden="true" />
      <div {...listProps} aria-label={label} data-testid={testId} class="folder-tabs-list">
        {items.map((item) =>
          item.href ? (
            <a key={item.value} href={item.href} {...tabProps(item)} onClick={item.onClick}>
              {item.label}
            </a>
          ) : (
            <button key={item.value} type="button" {...tabProps(item)} onClick={() => select(item.value)}>
              {item.label}
            </button>
          )
        )}
      </div>
      {children && <div class="folder-tabs-end">{children}</div>}
    </div>
  );
}
