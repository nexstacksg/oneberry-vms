/**
 * Fullscreen functionality for LiveView
 * React component for managing fullscreen mode
 */
import { useState, useEffect, useCallback } from 'preact/hooks';
import { tinykeys } from 'tinykeys';
import { nextTileKey } from '../../utils/tile-navigation.js';


/** The cameras of the grid with their place on screen, whatever the layout */
function gridTiles() {
  return [...document.querySelectorAll('[data-live-tile]')].map((tile) => {
    const { left, top, width, height } = tile.getBoundingClientRect();
    return { key: tile.dataset.liveTile, x: Math.round(left), y: Math.round(top), width, height, cell: tile.querySelector('.video-cell') };
  }).filter((tile) => tile.cell && tile.width > 0);
}

/**
 * Show a brief grid-position overlay inside the newly-fullscreen cell so the
 * user can orient themselves after arrow-key navigation.
 *
 * The overlay is injected directly into the DOM (not via React/Preact) so it
 * works inside the native fullscreen element without needing a portal.
 */
function showGridOverlay(nextCell, nextKey, tiles) {
  // Remove any stale overlay left from rapid navigation.
  const existing = nextCell.querySelector('.fs-grid-overlay');
  if (existing) existing.remove();

  const left = Math.min(...tiles.map(({ x }) => x));
  const top = Math.min(...tiles.map(({ y }) => y));
  const width = Math.max(...tiles.map((tile) => tile.x + tile.width)) - left;
  const height = Math.max(...tiles.map((tile) => tile.y + tile.height)) - top;

  const overlay = document.createElement('div');
  overlay.className = 'fs-grid-overlay';
  Object.assign(overlay.style, {
    position: 'absolute',
    bottom: '20px', left: '20px', top: 'auto', right: 'auto',
    background: 'hsl(var(--overlay) / 0.65)',
    borderRadius: '8px',
    zIndex: '9999',
    width: 'min(180px, 22vw)',
    aspectRatio: `${width} / ${height}`,
    backdropFilter: 'blur(4px)',
    pointerEvents: 'auto',
  });

  // The mini grid: each camera where it is
  tiles.forEach((tile) => {
    const isCurrent = tile.key === nextKey;
    const cell = document.createElement('div');
    Object.assign(cell.style, {
      position: 'absolute',
      left: `${((tile.x - left) / width) * 100}%`,
      top: `${((tile.y - top) / height) * 100}%`,
      width: `${(tile.width / width) * 100}%`,
      height: `${(tile.height / height) * 100}%`,
      background: isCurrent ? 'hsl(var(--on-overlay) / 0.65)' : 'hsl(var(--on-overlay) / 0.18)',
      border: `1px solid ${isCurrent ? 'hsl(var(--on-overlay) / 0.9)' : 'hsl(var(--overlay) / 0.6)'}`,
      borderRadius: '2px',
      boxSizing: 'border-box',
    });
    overlay.appendChild(cell);
  });

  // Cycle through four corners when the user hovers to keep it out of the way.
  const CORNERS = [
    { bottom: '20px', left:  '20px', top:  'auto', right: 'auto' }, // bottom-left (default)
    { bottom: 'auto', left:  'auto', top:  '20px', right: '20px' }, // top-right
    { bottom: '20px', left:  'auto', top:  'auto', right: '20px' }, // bottom-right
    { bottom: 'auto', left:  '20px', top:  '20px', right: 'auto' }, // top-left
  ];
  let cornerIdx = 0;
  overlay.addEventListener('mouseenter', () => {
    cornerIdx = (cornerIdx + 1) % CORNERS.length;
    Object.assign(overlay.style, CORNERS[cornerIdx]);
  });

  nextCell.appendChild(overlay);

  // Auto-remove after 3 s; also clean up when fullscreen changes (nav or exit).
  const hideTimer = setTimeout(() => overlay.remove(), 3000);
  document.addEventListener('fullscreenchange', () => {
    clearTimeout(hideTimer);
    overlay.remove();
  }, { once: true });
}

/**
 * Navigate to an adjacent stream in the native fullscreen grid.
 * Finds the tile of the fullscreen .video-cell and steps to the next one in the
 * requested direction (see tile-navigation.js).
 *
 * IMPORTANT: The browser Fullscreen API is a *stack* — every requestFullscreen()
 * call pushes a new entry, and exitFullscreen() only pops the top.  To avoid
 * building up a stack [A, B, C, D] that forces the user to "unwind" every
 * visited stream, we drain the stack recursively: keep calling exitFullscreen()
 * on each fullscreenchange until document.fullscreenElement is null, then
 * requestFullscreen() on the next cell.  A guard flag prevents overlapping
 * transitions from rapid key presses.
 *
 * @param {'ArrowLeft'|'ArrowRight'|'ArrowUp'|'ArrowDown'} direction
 */

// Guard: true while a fullscreen transition is in progress.
let _fsNavBusy = false;

/** Fullscreen is moving from one camera to another */
export const isFullscreenNavigating = () => _fsNavBusy;

// Navigation is over; tell those who ignored the fullscreen changes in between
function endNavigation() {
  _fsNavBusy = false;
  document.dispatchEvent(new Event('fullscreenchange'));
}

function navigateFullscreenGrid(direction) {
  if (_fsNavBusy) return; // drop key if transition already underway

  const currentKey = document.fullscreenElement?.closest('[data-live-tile]')?.dataset.liveTile;
  if (!currentKey) return;
  const tiles = gridTiles();
  const nextKey = nextTileKey(tiles, currentKey, direction);
  const nextCell = tiles.find(({ key }) => key === nextKey)?.cell;
  if (!nextCell) return;

  _fsNavBusy = true;

  // Recursively drain the fullscreen stack until it is completely empty, then
  // enter fullscreen for the next cell.  This prevents the "reverse-order exit"
  // bug caused by browsers that implement exitFullscreen() as a single-pop.
  const drainAndEnter = () => {
    if (!document.fullscreenElement) {
      // Stack is fully empty — enter fullscreen for the next cell.
      nextCell.requestFullscreen()
        .then(() => showGridOverlay(nextCell, nextKey, tiles))
        .catch(err => console.warn(`Grid nav fullscreen switch failed: ${err.message}`))
        .finally(endNavigation);
    } else {
      // Stack still has entries — keep draining.
      document.addEventListener('fullscreenchange', drainAndEnter, { once: true });
      document.exitFullscreen().catch(err => {
        console.warn(`Grid nav fullscreen drain failed: ${err.message}`);
        endNavigation();
      });
    }
  };

  document.addEventListener('fullscreenchange', drainAndEnter, { once: true });
  document.exitFullscreen().catch(err => {
    console.warn(`Grid nav fullscreen exit failed: ${err.message}`);
    endNavigation();
  });
}

/**
 * Hook: bind arrow keys for grid navigation while a stream is in native
 * fullscreen.
 */
export function useFullscreenGridNav() {
  useEffect(() => {
    // Use a capture-phase listener instead of tinykeys so the handler runs
    // before the browser's native fullscreen-controls overlay can mark the
    // event as defaultPrevented (tinykeys v3 skips events that are already
    // defaultPrevented, which caused arrow keys to be silently ignored).
    const handler = (e) => {
      if (!document.fullscreenElement) return; // only act when a cell is in native fullscreen
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;

      let direction;
      switch (e.key) {
        case 'ArrowLeft':  direction = 'ArrowLeft';  break;
        case 'ArrowRight': direction = 'ArrowRight'; break;
        case 'ArrowUp':    direction = 'ArrowUp';    break;
        case 'ArrowDown':  direction = 'ArrowDown';  break;
        default: return;
      }

      const fullscreenElement = document.fullscreenElement;
      if (
        (direction === 'ArrowLeft' || direction === 'ArrowRight') &&
        fullscreenElement?.getAttribute('data-fullscreen-timeline-arrows') === 'seek'
      ) {
        return;
      }

      // Prevent the browser from scrolling the page or seeking the video.
      e.preventDefault();
      navigateFullscreenGrid(direction);
    };

    window.addEventListener('keydown', handler, { capture: true });
    return () => window.removeEventListener('keydown', handler, { capture: true });
  }, []);
}

/**
 * Custom hook for fullscreen functionality
 * @returns {Object} Fullscreen functions and state
 */
export function useFullscreenManager() {
  const [isFullscreen, setIsFullscreen] = useState(false);

  /**
   * Exit fullscreen mode
   * @param {Event} e - Optional event object
   */
  const exitFullscreenMode = useCallback((e) => {
    // If this was called from an event, stop propagation
    if (e) {
      e.stopPropagation();
      e.preventDefault();
    }

    console.log("Exit fullscreen mode called");
    setIsFullscreen(false);
  }, []);

  /**
   * Toggle fullscreen mode
   */
  const toggleFullscreen = useCallback(() => {
    setIsFullscreen(prevState => {
      const nextState = !prevState;
      console.log("Toggle fullscreen called, new state:", nextState);
      return nextState;
    });
  }, []);

  return {
    isFullscreen,
    setIsFullscreen,
    exitFullscreenMode,
    toggleFullscreen
  };
}

/**
 * FullscreenManager component
 * @param {Object} props Component props
 * @param {boolean} props.isFullscreen Whether fullscreen mode is active
 * @param {Function} props.onExit Function to call when exiting fullscreen mode
 * @returns {JSX.Element} FullscreenManager component
 */
export function FullscreenExitButton({ isFullscreen, onExit }) {
  if (!isFullscreen) return null;

  return (
    <button 
      className="fullscreen-exit fixed top-4 right-4 w-10 h-10 bg-black/70 text-white rounded-full flex justify-center items-center cursor-pointer z-50 transition-all duration-200 hover:bg-black/85 hover:scale-110 shadow-md"
      onClick={onExit}
    >
      ✕
    </button>
  );
}

/**
 * FullscreenButton component
 * @param {Object} props Component props
 * @param {boolean} props.isFullscreen Whether fullscreen mode is active
 * @param {Function} props.onToggle Function to call when toggling fullscreen mode
 * @returns {JSX.Element} FullscreenButton component
 */
export function FullscreenButton({ isFullscreen, onToggle }) {
  if (isFullscreen) return null;

  return (
    <button 
      id="fullscreen-btn"
      className="btn btn-primary fullscreen-btn"
      onClick={onToggle}
    >
      <svg 
        xmlns="http://www.w3.org/2000/svg" 
        width="24" 
        height="24" 
        viewBox="0 0 24 24" 
        fill="none" 
        stroke="currentColor" 
        strokeWidth="2" 
        strokeLinecap="round" 
        strokeLinejoin="round"
      >
        <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"></path>
      </svg>
    </button>
  );
}

/**
 * FullscreenManager component
 * @param {Object} props Component props
 * @param {boolean} props.isFullscreen Whether fullscreen mode is active
 * @param {Function} props.setIsFullscreen Function to set fullscreen state
 * @param {string} props.targetId ID of the element to make fullscreen
 * @returns {JSX.Element} FullscreenManager component
 */
export function FullscreenManager({ isFullscreen, setIsFullscreen, targetId = 'live-page' }) {
  // Handle escape key (via tinykeys) and apply/remove fullscreen CSS
  useEffect(() => {
    if (!isFullscreen) return;

    const targetElement = document.getElementById(targetId);
    if (targetElement) {
      targetElement.classList.add('fullscreen-mode');
      document.body.style.overflow = 'hidden';
    }

    const unsub = tinykeys(window, {
      Escape: (e) => {
        console.log("Escape key pressed in fullscreen mode");
        e.preventDefault();
        setIsFullscreen(false);
      },
    });

    return () => {
      unsub();

      // Remove fullscreen styles when component unmounts or fullscreen is exited
      if (targetElement) {
        targetElement.classList.remove('fullscreen-mode');
        document.body.style.overflow = '';
      }
    };
  }, [isFullscreen, setIsFullscreen, targetId]);

  // Register the toggleFullscreen function globally for backward compatibility
  useEffect(() => {
    // Create a wrapper function that uses the current setIsFullscreen
    const toggleFullscreenWrapper = (currentIsFullscreen, setterFunc) => {
      // If setterFunc is provided, use it (for backward compatibility)
      if (typeof setterFunc === 'function') {
        setterFunc(!currentIsFullscreen);
      } else {
        // Otherwise toggle our internal state
        setIsFullscreen(prev => !prev);
      }
    };

    // Expose the wrapper globally for backward compatibility with existing code
    if (typeof window !== 'undefined') {
      window.toggleFullscreen = toggleFullscreenWrapper;
    }

    // Cleanup on unmount or when dependencies change
    return () => {
      if (typeof window !== 'undefined' && window.toggleFullscreen === toggleFullscreenWrapper) {
        delete window.toggleFullscreen;
      }
    };
  }, [setIsFullscreen]);

  return null;
}
