/**
 * A few cameras of a layout looked at together. They get their own arrangement;
 * the layout itself is never touched.
 */

import { applyScenePlan, inReadingOrder, isAreaFree, SCENE_MAX_SIDE, sceneBounds } from './scene-layout.js';

function packInColumns(tiles, cols) {
  const placed = [];
  tiles.forEach((tile) => {
    for (let y = 0; ; y++) {
      for (let x = 0; x + tile.w <= cols; x++) {
        if (!isAreaFree(placed, x, y, tile.w, tile.h)) continue;
        placed.push({ ...tile, x, y });
        return;
      }
    }
  });
  return placed;
}

/** A last row that is not full stands in the middle: `shift` is in cells. */
function centerLastRow(tiles) {
  const { cols, rows } = sceneBounds(tiles);
  const inLastRow = (tile) => tile.y + tile.h === rows;
  const last = tiles.filter(inLastRow);
  const free = cols - last.reduce((sum, tile) => sum + tile.w, 0);
  // A camera standing in two rows would end up over another one
  const shift = last.every((tile) => tile.h === 1) ? free / 2 : 0;
  return tiles.map((tile) => ({ ...tile, shift: inLastRow(tile) ? shift : 0 }));
}

/**
 * The arrangement with the largest pictures, in the order given. If two are as
 * good, the wider one: two cameras side by side.
 * @param {{w: number, h: number}[]} tiles
 */
export function arrangeFewTiles(tiles, { cellAspect = 16 / 9, viewportAspect = 16 / 9 } = {}) {
  if (tiles.length === 0) return [];
  const widest = Math.max(...tiles.map((tile) => tile.w));
  const cells = tiles.reduce((sum, tile) => sum + tile.w * tile.h, 0);
  let best = null;
  for (let cols = widest; cols <= Math.min(SCENE_MAX_SIDE, Math.max(widest, cells)); cols++) {
    const placed = packInColumns(tiles, cols);
    const bounds = sceneBounds(placed);
    if (bounds.rows > SCENE_MAX_SIDE) continue;
    // The larger this is, the smaller each cell shows on the screen
    const shrink = Math.max((bounds.cols * cellAspect) / viewportAspect, bounds.rows);
    const empty = bounds.cols * bounds.rows - cells;
    const isBetter = !best || shrink < best.shrink * 0.999 || (shrink < best.shrink * 1.001 && empty <= best.empty);
    if (isBetter) best = { shrink, empty, placed };
  }
  return centerLastRow(best.placed);
}

const placeOf = (tile) => `${tile.x},${tile.y},${tile.w},${tile.h}`;

/** Whether cameras only took over each other's place */
export function isSwapOnly(tiles, plan) {
  const places = new Set(tiles.map(placeOf));
  return plan.every((tile) => places.has(placeOf(tile)));
}

/**
 * Where tiles go when the user moves or resizes them. Swapped ones take over
 * each other's place, also in a row that stands in the middle; after any other
 * change all stand on the cells.
 */
export function shiftPlan(tiles, plan) {
  const shifts = new Map(isSwapOnly(tiles, plan) ? tiles.map((tile) => [placeOf(tile), tile.shift]) : []);
  return plan.map((tile) => ({ ...tile, shift: shifts.get(placeOf(tile)) || 0 }));
}

/** The plan once it is let go (see applyScenePlan) */
export function applyFewPlan(tiles, plan) {
  const shifts = new Map(shiftPlan(tiles, plan).map((tile) => [tile.instanceId, tile.shift]));
  return applyScenePlan(tiles, plan).map((tile) => ({ ...tile, shift: shifts.get(tile.instanceId) ?? tile.shift }));
}

/**
 * The tiles of these cameras, each camera once: in the order of the layout, then
 * the ones that only joined the few. A camera that is in neither is left out.
 */
export function pickCameraTiles(layoutTiles, fewTiles, cameraNames) {
  const wanted = new Set(cameraNames);
  return [...inReadingOrder(layoutTiles), ...(fewTiles || [])].filter((tile) => wanted.delete(tile.cameraId));
}
