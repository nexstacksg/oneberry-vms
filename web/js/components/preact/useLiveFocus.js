import { useEffect, useRef, useState } from 'preact/hooks';
import { createFocus } from '../../utils/live-focus.js';

/**
 * Whether the other cameras of the grid have given up their connections while
 * one camera is looked at alone.
 * @param {string|null} key  the expanded camera
 */
export function useLiveFocus(key) {
  const [othersReleased, setOthersReleased] = useState(false);
  const controllerRef = useRef(null);
  useEffect(() => {
    const controller = createFocus((focus) => setOthersReleased(focus.othersReleased));
    controllerRef.current = controller;
    return () => controller.destroy();
  }, []);
  useEffect(() => {
    if (key) controllerRef.current.enter(key);
    else controllerRef.current.exit();
  }, [key]);
  return othersReleased;
}
