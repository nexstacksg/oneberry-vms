import { useEffect, useState } from 'preact/hooks';
import { createFocus } from '../../utils/live-focus.js';
import { isFullscreenNavigating } from './FullscreenManager.jsx';

/**
 * The camera of the grid that is looked at alone (its tile is fullscreen), and
 * whether the others have given up their connections meanwhile.
 * @returns {{key: string|null, othersReleased: boolean}}
 */
export function useLiveFocus() {
  const [focus, setFocus] = useState({ key: null, othersReleased: false });
  useEffect(() => {
    const controller = createFocus(setFocus);
    const sync = () => {
      const element = document.fullscreenElement || document.webkitFullscreenElement;
      const key = element?.closest('[data-live-tile]')?.dataset.liveTile;
      if (key) controller.enter(key);
      // Between two cameras, fullscreen ends for a moment: still the same session
      else if (!isFullscreenNavigating()) controller.exit();
    };
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('webkitfullscreenchange', sync);
      controller.destroy();
    };
  }, []);
  return focus;
}
