/**
 * Moving and resizing cameras on the Live View grid. The grid keeps its size
 * during a drag; holding the pointer against one of its edges opens a new row
 * or column there. These functions decide what a drag does; Live View draws it.
 */
import { findTileAtPoint, swapTilePlaces } from './aspect-ratio-utils.js';
import { planTilePlace, refitScene, SCENE_MAX_SIDE } from './scene-layout.js';

// How long the pointer stays at an edge before a row or column opens (or closes)
export const EDGE_HOLD_MS = 350;
// Pause before other cameras move aside, so they do not jump as the pointer passes
export const PREVIEW_PAUSE_MS = 140;
// Distance from the edge of the view that counts as being against it (px)
const EDGE_REACH_PX = 22;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/** The grid's cells with the extra row or column of `side` ('', left, right, top, bottom). */
export function areaWithSide(area, side) {
  return {
    x0: area.x0 - (side === 'left' ? 1 : 0),
    y0: area.y0 - (side === 'top' ? 1 : 0),
    x1: area.x1 + (side === 'right' ? 1 : 0),
    y1: area.y1 + (side === 'bottom' ? 1 : 0),
  };
}

/** Cells to show so that both the area and every tile are in sight. */
export function areaToShow(area, tiles) {
  return tiles.reduce((shown, tile) => ({
    x0: Math.min(shown.x0, tile.x),
    y0: Math.min(shown.y0, tile.y),
    x1: Math.max(shown.x1, tile.x + tile.w),
    y1: Math.max(shown.y1, tile.y + tile.h),
  }), area);
}

/**
 * The side of the grid the pointer is pushed against, or ''.
 * @param {{x:number,y:number}} point pointer, in pixels of the view
 * @param {{width:number,height:number}} view size of the view (px)
 * @param {{left:number,top:number,right:number,bottom:number}} grid edges of the grid in the view (px)
 * @param {Object} [resize] { edges, tile, area }: only sides the resized camera touches and grows towards
 */
export function pushedSide(point, view, grid, resize = null) {
  // An edge out of sight (zoomed in) cannot be pushed
  const sides = [
    ['left', grid.left > -2 ? Math.max(EDGE_REACH_PX, grid.left) - point.x : 0],
    ['right', grid.right < view.width + 2 ? point.x - Math.min(view.width - EDGE_REACH_PX, grid.right) : 0],
    ['top', grid.top > -2 ? Math.max(EDGE_REACH_PX, grid.top) - point.y : 0],
    ['bottom', grid.bottom < view.height + 2 ? point.y - Math.min(view.height - EDGE_REACH_PX, grid.bottom) : 0],
  ].filter(([side, depth]) => {
    if (depth <= 0) return false;
    if (!resize) return true;
    const { edges, tile, area } = resize;
    if (side === 'left') return edges.includes('w') && tile.x === area.x0;
    if (side === 'right') return edges.includes('e') && tile.x + tile.w === area.x1;
    if (side === 'top') return edges.includes('n') && tile.y === area.y0;
    return edges.includes('s') && tile.y + tile.h === area.y1;
  });
  sides.sort((a, b) => b[1] - a[1]);
  return sides[0]?.[0] || '';
}

/** True while the pointer is still in the row or column opened on `side`. */
export function isOnOpenedSide(cell, area, side) {
  if (side === 'left') return cell.x < area.x0;
  if (side === 'right') return cell.x >= area.x1;
  if (side === 'top') return cell.y < area.y0;
  if (side === 'bottom') return cell.y >= area.y1;
  return false;
}

/**
 * Move a camera: over one of the same size they swap, otherwise it keeps its
 * size and the others make room.
 * @param {{x:number,y:number}} cell  pointer position in cells (fractional)
 * @param {{x:number,y:number}} grab  where the camera is held (0 to 1 of its width and height)
 * @param {Object} area cells it may be moved to
 */
export function planMove(tiles, tileId, cell, grab, area) {
  const tile = tiles.find((item) => item.instanceId === tileId);
  if (!tile) return tiles;
  const x = clamp(Math.floor(cell.x), area.x0, area.x1 - 1);
  const y = clamp(Math.floor(cell.y), area.y0, area.y1 - 1);
  const over = findTileAtPoint(tiles, { x, y }, tileId);
  if (over && over.w === tile.w && over.h === tile.h) {
    return swapTilePlaces(tiles, tileId, over.instanceId);
  }
  // The cell of the camera that is held goes under the pointer
  const heldX = clamp(Math.floor(grab.x * tile.w), 0, tile.w - 1);
  const heldY = clamp(Math.floor(grab.y * tile.h), 0, tile.h - 1);
  const place = {
    x: clamp(x - heldX, area.x0, Math.max(area.x0, area.x1 - tile.w)),
    y: clamp(y - heldY, area.y0, Math.max(area.y0, area.y1 - tile.h)),
  };
  if (place.x === tile.x && place.y === tile.y) return tiles;
  return planTilePlace(tiles, tileId, place, area) || tiles;
}

/**
 * Resize a camera from a corner to `steps` times its smallest span; the
 * opposite corner stays. Growing pushes others aside, shrinking re-fits the grid.
 * @param {{w:number,h:number}} base smallest span with the camera's shape
 * @param {string} edges corner dragged: 'nw', 'ne', 'sw' or 'se'
 */
export function planResize(tiles, tileId, base, edges, steps, area, context) {
  const tile = tiles.find((item) => item.instanceId === tileId);
  if (!tile) return tiles;
  const current = stepsOf(tile, base);
  const most = Math.max(1, Math.floor(SCENE_MAX_SIDE / Math.max(base.w, base.h)));
  for (let count = clamp(steps, 1, most); count !== current; count += count > current ? -1 : 1) {
    const w = base.w * count;
    const h = base.h * count;
    const plan = planTilePlace(tiles, tileId, {
      x: edges.includes('w') ? tile.x + tile.w - w : tile.x,
      y: edges.includes('n') ? tile.y + tile.h - h : tile.y,
      w,
      h,
    }, area);
    if (plan) return count < current ? refitScene(plan, context) : plan;
  }
  return tiles;
}

/** Size of a camera, counted in its smallest span. */
export function stepsOf(tile, base) {
  return Math.max(1, Math.round(Math.max(tile.w / base.w, tile.h / base.h)));
}
