import { useEffect, useRef, useState } from 'preact/hooks';
import { clientCapacity } from '../../utils/live-capacity.js';
import {
  getStreamQualitySource,
  hasLowQualityStream,
} from '../../utils/stream-quality-utils.js';

/**
 * Live View item resolution, like Nx Witness: each tile is Auto, High or Low.
 * Auto uses the camera's main (high) stream when the tile is the only one or
 * shown fullscreen. Otherwise it weighs the whole wall: the more cameras are on
 * screen, the larger a tile must be to get its main stream, and a dense wall
 * plays sub (low) streams only. A camera without a sub stream always uses main.
 */
export const ITEM_QUALITY = {
  AUTO: 'auto',
  HIGH: 'high',
  LOW: 'low',
};

export const ITEM_QUALITY_OPTIONS = [ITEM_QUALITY.AUTO, ITEM_QUALITY.HIGH, ITEM_QUALITY.LOW];

// Tile height (CSS px) above which Auto plays the main stream, by the number of
// cameras on screen. Nx Witness uses 172px whatever that number is.
export const AUTO_HIGH_MIN_HEIGHT = 172;
const AUTO_BANDS = [
  { tiles: 4, minHeight: AUTO_HIGH_MIN_HEIGHT },
  { tiles: 9, minHeight: 360, needsCapacity: true },
  { tiles: 16, minHeight: 720, needsCapacity: true },
];
// A small band around it stops a tile near that size from flipping streams on
// every resize
const AUTO_HYSTERESIS = 10;

/** Height a tile must exceed for the main stream; Infinity: never */
export function autoHighMinHeight(visibleTileCount, isConstrained = false) {
  const band = AUTO_BANDS.find(({ tiles }) => !(visibleTileCount > tiles));
  return !band || (band.needsCapacity && isConstrained) ? Infinity : band.minHeight;
}

export function normalizeItemQuality(value) {
  return ITEM_QUALITY_OPTIONS.includes(value) ? value : ITEM_QUALITY.AUTO;
}

/**
 * @param {Object} options
 * @param {string} options.itemQuality      'auto' | 'high' | 'low'
 * @param {boolean} options.hasLowQuality   camera has a sub stream
 * @param {boolean} options.isOnlyItem      the only camera on the layout
 * @param {boolean} options.isFullscreen    tile shown fullscreen
 * @param {number} options.tileHeight       tile height on screen (CSS px)
 * @param {number} [options.visibleTileCount]  live cameras on screen, this one included
 * @param {boolean} [options.isConstrained]    this workstation cannot take more main streams
 * @param {'high'|'low'} [options.previous] stream used so far (for hysteresis)
 * @returns {'high'|'low'}
 */
export function resolveItemQuality({ itemQuality, hasLowQuality, isOnlyItem, isFullscreen, tileHeight, visibleTileCount, isConstrained, previous }) {
  if (!hasLowQuality) return ITEM_QUALITY.HIGH;
  const quality = normalizeItemQuality(itemQuality);
  if (quality !== ITEM_QUALITY.AUTO) return quality;
  if (isOnlyItem || isFullscreen) return ITEM_QUALITY.HIGH;
  const minHeight = autoHighMinHeight(visibleTileCount, isConstrained);
  if (minHeight === Infinity) return ITEM_QUALITY.LOW;
  if (!(tileHeight > 0)) return previous || ITEM_QUALITY.LOW;

  const threshold = previous === ITEM_QUALITY.HIGH ? minHeight - AUTO_HYSTERESIS : minHeight + AUTO_HYSTERESIS;
  return tileHeight > threshold ? ITEM_QUALITY.HIGH : ITEM_QUALITY.LOW;
}

/**
 * Stream a Live View tile should play.
 * @param {Object} stream
 * @param {Object} options
 * @param {string} [options.itemQuality]  the tile's setting ('auto' default)
 * @param {boolean} [options.isOnlyItem]
 * @param {boolean} [options.isFullscreen]
 * @param {number} [options.visibleTileCount]
 * @param {{current: HTMLElement|null}} options.sizeRef  element whose height is measured
 */
export function useItemQuality(stream, { itemQuality = ITEM_QUALITY.AUTO, isOnlyItem = false, isFullscreen = false, visibleTileCount, sizeRef }) {
  const hasLowQuality = hasLowQualityStream(stream);
  const [tileHeight, setTileHeight] = useState(0);
  // Auto picks main or sub stream by tile size: wait for the first size reading
  // so a tile does not start on one stream and switch to the other right away
  const [measured, setMeasured] = useState(!sizeRef);
  const previousRef = useRef(null);
  const [isConstrained, setIsConstrained] = useState(() => clientCapacity.isConstrained());
  useEffect(() => clientCapacity.subscribe(() => setIsConstrained(clientCapacity.isConstrained())), []);

  useEffect(() => {
    const element = sizeRef?.current;
    if (!element) {
      setMeasured(true);
      return undefined;
    }
    const measure = () => {
      setTileHeight(Math.round(element.getBoundingClientRect().height));
      setMeasured(true);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [sizeRef]);

  const effectiveQuality = resolveItemQuality({
    itemQuality,
    hasLowQuality,
    isOnlyItem,
    isFullscreen,
    tileHeight,
    visibleTileCount,
    isConstrained,
    previous: previousRef.current,
  });
  previousRef.current = effectiveQuality;

  const qualityPending = !measured && hasLowQuality &&
    normalizeItemQuality(itemQuality) === ITEM_QUALITY.AUTO && !isOnlyItem && !isFullscreen;

  return {
    hasLowQuality,
    qualityPending,
    itemQuality: normalizeItemQuality(itemQuality),
    effectiveQuality,
    selectedStreamSource: getStreamQualitySource(stream, effectiveQuality),
  };
}
