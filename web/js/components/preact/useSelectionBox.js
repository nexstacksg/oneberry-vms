import { useCallback, useEffect, useRef } from 'preact/hooks';

const START_PX = 5;
const EDGE_PX = 24;
const CAMERA_ROWS = '#sidebar-camera-list-panel a[data-camera-id]';

// What a press already does something on: these keep their clicks and drags
const IN_USE = 'a, button, input, form, .sidebar-camera-node, .sidebar-camera-folder, .sidebar-camera-unfile-zone, #sidebar-layouts-panel';

function canStart(event, list) {
  if (event.button !== 0 || event.pointerType === 'touch' || event.target.closest(IN_USE)) return false;
  // The scroll bar
  if (event.clientX >= list.getBoundingClientRect().left + list.clientWidth) return false;
  return Boolean(list.querySelector('#sidebar-camera-list-panel:not([hidden])'));
}

/**
 * Selecting cameras in the sidebar by dragging a box over them, from an empty
 * part of the list. Ctrl or Shift adds to the selection. Near the top or bottom edge the list scrolls along.
 *
 * getSelected() gives the names selected now, onSelect(names, anchor) sets
 * them; anchor is the touched camera nearest to where the box started.
 * The list (positioned, scrolls) takes listProps and holds an element with boxRef.
 */
export function useSelectionBox({ getSelected, onSelect }) {
  const listRef = useRef(null);
  const boxRef = useRef(null);
  const endRef = useRef(null); // ends the press under way
  const calls = useRef(null);
  calls.current = { getSelected, onSelect };

  useEffect(() => () => endRef.current?.(), []);

  const onPointerDown = useCallback((event) => {
    const list = listRef.current;
    endRef.current?.();
    if (!canStart(event, list)) return;

    const base = event.ctrlKey || event.metaKey || event.shiftKey ? [...calls.current.getSelected()] : [];
    const view = list.getBoundingClientRect();
    // Within the list's content, so that the start stays put when it scrolls
    const startX = event.clientX - view.left;
    const startY = event.clientY - view.top + list.scrollTop;
    let pointer = { x: event.clientX, y: event.clientY };
    let shown = null;
    let frame = 0;

    const update = () => {
      const x = Math.min(list.clientWidth, Math.max(0, pointer.x - view.left));
      const y = Math.min(list.clientHeight, Math.max(0, pointer.y - view.top)) + list.scrollTop;
      const top = Math.min(startY, y);
      const bottom = Math.max(startY, y);
      Object.assign(boxRef.current.style, {
        display: 'block',
        left: `${Math.min(startX, x)}px`,
        top: `${top}px`,
        width: `${Math.abs(x - startX)}px`,
        height: `${bottom - top}px`,
      });
      const offset = list.scrollTop - view.top;
      const touched = [...list.querySelectorAll(CAMERA_ROWS)].filter((row) => {
        const rect = row.getBoundingClientRect();
        return rect.top + offset < bottom && rect.bottom + offset > top;
      }).map((row) => row.dataset.cameraId);
      const names = [...new Set([...base, ...touched])];
      if (names.join('\n') === shown) return;
      shown = names.join('\n');
      calls.current.onSelect(names, (y >= startY ? touched[0] : touched[touched.length - 1]) || null);
    };

    // Runs while the box is open, faster the further the mouse is past the edge
    const scroll = () => {
      const above = view.top + EDGE_PX - pointer.y;
      const below = pointer.y - (view.top + list.clientHeight - EDGE_PX);
      const by = above > 0 ? -above : Math.max(0, below);
      const before = list.scrollTop;
      if (by) list.scrollTop += Math.sign(by) * Math.min(16, Math.ceil(Math.abs(by) / 4));
      if (list.scrollTop !== before) update();
      frame = requestAnimationFrame(scroll);
    };

    const move = (moveEvent) => {
      pointer = { x: moveEvent.clientX, y: moveEvent.clientY };
      if (!frame) {
        if (Math.hypot(pointer.x - event.clientX, pointer.y - event.clientY) < START_PX) return;
        frame = requestAnimationFrame(scroll);
      }
      update();
    };
    // No text gets selected along with the cameras
    const prevent = (other) => other.preventDefault();
    const end = () => {
      endRef.current = null;
      cancelAnimationFrame(frame);
      if (boxRef.current) boxRef.current.style.display = 'none';
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', end);
      window.removeEventListener('keydown', cancel, true);
      document.removeEventListener('selectstart', prevent);
    };
    const cancel = (keyEvent) => { if (keyEvent.key === 'Escape') end(); };

    endRef.current = end;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('blur', end);
    window.addEventListener('keydown', cancel, true);
    document.addEventListener('selectstart', prevent);
  }, []);

  return { listProps: { ref: listRef, onPointerDown }, boxRef };
}
