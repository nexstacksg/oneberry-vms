/**
 * Click / Shift+click selection over an ordered list of names.
 *
 * selected      Set of chosen names
 * anchor        the last name clicked without Shift: where a range starts
 * anchorSelects whether that click selected (true) or deselected (false) the
 *               anchor; a Shift+click applies the same to the whole range
 * rangeChanged  names the current range flipped, so a second Shift+click from
 *               the same anchor can resize the range and give those names
 *               back their earlier state without touching anything else
 */
export const EMPTY_SELECTION = Object.freeze({
  selected: new Set(), anchor: null, anchorSelects: true, rangeChanged: [],
});

/**
 * A click toggles the name and starts a new range there. Shift+click then
 * does what that click did (select or deselect) to everything from the anchor
 * to the name, in the order shown; names outside the range keep their state.
 * Without an anchor, Shift+click is a click.
 */
export function clickSelection(state, name, { shiftKey = false, order = [] } = {}) {
  const selected = new Set(state.selected);
  const from = order.indexOf(state.anchor);
  const to = order.indexOf(name);

  if (!shiftKey || from === -1 || to === -1) {
    const anchorSelects = !selected.delete(name);
    if (anchorSelects) selected.add(name);
    return { selected, anchor: name, anchorSelects, rangeChanged: [] };
  }

  // Undo the previous range from this anchor, then apply the new one
  const { anchorSelects } = state;
  state.rangeChanged.forEach(changed => (anchorSelects ? selected.delete(changed) : selected.add(changed)));
  const rangeChanged = order
    .slice(Math.min(from, to), Math.max(from, to) + 1)
    .filter(inRange => selected.has(inRange) !== anchorSelects);
  rangeChanged.forEach(changed => (anchorSelects ? selected.add(changed) : selected.delete(changed)));
  return { selected, anchor: state.anchor, anchorSelects, rangeChanged };
}

/** Select every name shown, or clear the selection when all already are. */
export function toggleAllSelection(state, order) {
  const allSelected = order.length > 0 && order.every(name => state.selected.has(name));
  return { ...EMPTY_SELECTION, selected: new Set(allSelected ? [] : order) };
}
