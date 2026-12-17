import { EMPTY_SELECTION, clickSelection, toggleAllSelection } from '../js/utils/range-selection.js';

const order = ['a', 'b', 'c', 'd', 'e', 'f'];
const click = (state, name) => clickSelection(state, name, { order });
const shift = (state, name) => clickSelection(state, name, { order, shiftKey: true });
const names = (state) => [...state.selected].sort().join('');

describe('range selection', () => {
  test('click toggles one name and leaves the rest', () => {
    const two = click(click(EMPTY_SELECTION, 'a'), 'c');
    expect(names(two)).toBe('ac');
    expect(names(click(two, 'a'))).toBe('c');
    expect(EMPTY_SELECTION.selected.size).toBe(0);
  });

  test('Shift+click selects the range in either direction', () => {
    expect(names(shift(click(EMPTY_SELECTION, 'b'), 'd'))).toBe('bcd');
    expect(names(shift(click(EMPTY_SELECTION, 'd'), 'b'))).toBe('bcd');
  });

  test('a second Shift+click resizes the range from the same start', () => {
    const wide = shift(click(EMPTY_SELECTION, 'b'), 'f');
    expect(names(shift(wide, 'c'))).toBe('bc');
    expect(names(shift(wide, 'a'))).toBe('ab');
  });

  test('ranges keep names picked earlier, also when shrinking over them', () => {
    const picked = click(click(EMPTY_SELECTION, 'e'), 'b');
    const wide = shift(picked, 'f');
    expect(names(wide)).toBe('bcdef');
    expect(names(shift(wide, 'c'))).toBe('bce');
  });

  test('after a deselecting click, Shift+click deselects the range', () => {
    const all = toggleAllSelection(EMPTY_SELECTION, order);
    const unpicked = click(all, 'b');
    expect(names(unpicked)).toBe('acdef');
    const cleared = shift(unpicked, 'e');
    expect(names(cleared)).toBe('af');
    expect(names(shift(cleared, 'a'))).toBe('cdef');
  });

  test('a deselecting range gives back names it did not clear', () => {
    const picked = click(click(click(EMPTY_SELECTION, 'b'), 'd'), 'f');
    const unpicked = click(picked, 'f');
    expect(names(unpicked)).toBe('bd');
    const cleared = shift(unpicked, 'c');
    expect(names(cleared)).toBe('b');
    expect(names(shift(cleared, 'e'))).toBe('bd');
  });

  test('Shift+click without a usable start is a plain click', () => {
    expect(names(shift(EMPTY_SELECTION, 'c'))).toBe('c');
    const gone = { ...click(EMPTY_SELECTION, 'a'), anchor: 'removed' };
    expect(names(shift(gone, 'c'))).toBe('ac');
  });

  test('select all completes a partial selection, then clears', () => {
    const all = toggleAllSelection(click(EMPTY_SELECTION, 'a'), order);
    expect(names(all)).toBe('abcdef');
    expect(names(toggleAllSelection(all, order))).toBe('');
    expect(names(toggleAllSelection(EMPTY_SELECTION, []))).toBe('');
  });
});
