import { useEffect, useState } from 'preact/hooks';
import { EMPTY_SELECTION, clickSelection, toggleAllSelection } from '../../../../utils/range-selection.js';

export function useStreamSelection({ visibleStreams, isSearchingStreams }) {
  const [selectionMode, setSelectionMode] = useState(false);
  const [selection, setSelection] = useState(EMPTY_SELECTION);
  const selectedStreams = selection.selected;

  const order = visibleStreams.map(stream => stream.name);
  const orderKey = JSON.stringify(order);

  const exitSelectionMode = () => {
    setSelectionMode(false);
    setSelection(EMPTY_SELECTION);
  };

  // A click on a camera's card or row (or Space on its checkbox, which the
  // browser also sends as a click)
  const selectStream = (event, name) => {
    const { shiftKey } = event;
    setSelection(current => clickSelection(current, name, { shiftKey, order }));
  };

  // Only the cameras shown (all of them, or those matching the search)
  const toggleSelectAll = () => setSelection(current => toggleAllSelection(current, order));

  // A range must not span an order the user has not seen: start over when the
  // search, sort or list changes. Bulk actions only apply to cameras that are
  // shown, so a search also drops the hidden ones.
  useEffect(() => {
    const shown = new Set(order);
    setSelection(({ selected }) => ({
      ...EMPTY_SELECTION,
      selected: isSearchingStreams ? new Set([...selected].filter(name => shown.has(name))) : selected,
    }));
  }, [isSearchingStreams, orderKey]);

  // Escape leaves selection mode, unless a dialog or a field wants the key
  useEffect(() => {
    if (!selectionMode) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      if (event.target.closest?.('input:not([type="checkbox"]), textarea, select')) return;
      exitSelectionMode();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectionMode]);

  // Cameras an action failed on stay selected, to try again
  const keepSelected = (names) => setSelection({ ...EMPTY_SELECTION, selected: new Set(names) });

  return {
    selectionMode,
    enterSelectionMode: () => setSelectionMode(true),
    exitSelectionMode,
    selectedStreams,
    selectStream,
    toggleSelectAll,
    keepSelected
  };
}
