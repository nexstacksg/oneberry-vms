/**
 * Click / Shift+click selection over an ordered list of names.
 *
 * selected  Set of chosen names
 * anchor    the last name clicked without Shift: where a range starts
 * rangeAdded  names the current range added, so a second Shift+click from the
 *             same anchor can shrink the range without touching earlier picks
 */
export const EMPTY_SELECTION = Object.freeze({ selected: new Set(), anchor: null, rangeAdded: [] });

/**
 * A click toggles the name and starts a new range there. Shift+click selects
 * everything from the anchor to the name, in the order shown; it never clears
 * names picked before the range. Without an anchor, Shift+click is a click.
 */
export function clickSelection(state, name, { shiftKey = false, order = [] } = {}) {
  const selected = new Set(state.selected);
  const from = order.indexOf(state.anchor);
  const to = order.indexOf(name);

  if (!shiftKey || from === -1 || to === -1) {
    if (!selected.delete(name)) selected.add(name);
    return { selected, anchor: name, rangeAdded: [] };
  }

  state.rangeAdded.forEach(added => selected.delete(added));
  const rangeAdded = order
    .slice(Math.min(from, to), Math.max(from, to) + 1)
    .filter(inRange => !selected.has(inRange));
  rangeAdded.forEach(added => selected.add(added));
  return { selected, anchor: state.anchor, rangeAdded };
}

/** Select every name shown, or clear the selection when all already are. */
export function toggleAllSelection(state, order) {
  const allSelected = order.length > 0 && order.every(name => state.selected.has(name));
  return { selected: new Set(allSelected ? [] : order), anchor: null, rangeAdded: [] };
}
