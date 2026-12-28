/**
 * Nx Witness style Live View scene: tiles sit on a grid of equal cells (x, y,
 * w, h in whole cells). The scene is as large as its tiles need and grows when
 * tiles are added or enlarged; Live View fits it to the screen.
 */

export const SCENE_MAX_SIDE = 16;

// Up to this much wider or narrower than a cell, a camera still takes one cell
const ONE_CELL_MISMATCH = 1.5;

/**
 * Whole cells (w x h) whose shape is closest to a camera picture's shape.
 * Ordinary shapes (16:9, 4:3, 5:4) share one cell size, so a wall stays even;
 * only portrait and panoramic pictures take more cells.
 * @param {number} cameraAspect picture width / height
 * @param {number} cellAspect   cell width / height
 * @returns {{w:number, h:number}}
 */
export function spanForAspect(cameraAspect, cellAspect) {
  if (!(cameraAspect > 0) || !(cellAspect > 0)) return { w: 1, h: 1 };
  if (Math.abs(Math.log(cameraAspect / cellAspect)) < Math.log(ONE_CELL_MISMATCH)) return { w: 1, h: 1 };
  let best = { w: 1, h: 1 };
  let bestScore = Number.POSITIVE_INFINITY;
  for (let w = 1; w <= 3; w++) {
    for (let h = 1; h <= 3; h++) {
      const spanAspect = (w * cellAspect) / h;
      // Shape error, plus a little per extra cell so the smallest fitting span wins
      const score = Math.abs(Math.log(spanAspect / cameraAspect)) + 0.04 * (w * h - 1);
      if (score < bestScore - 1e-9) {
        best = { w, h };
        bestScore = score;
      }
    }
  }
  return best;
}

/** Columns and rows the tiles cover (at least 1 x 1). */
export function sceneBounds(tiles) {
  let cols = 1;
  let rows = 1;
  (tiles || []).forEach((tile) => {
    cols = Math.max(cols, (Number(tile.x) || 0) + (Number(tile.w) || 1));
    rows = Math.max(rows, (Number(tile.y) || 0) + (Number(tile.h) || 1));
  });
  return { cols, rows };
}

/** Move all tiles so the scene starts at the top-left cell. */
export function normalizeSceneOrigin(tiles) {
  if (!tiles || tiles.length === 0) return tiles;
  const minX = Math.min(...tiles.map((tile) => Number(tile.x) || 0));
  const minY = Math.min(...tiles.map((tile) => Number(tile.y) || 0));
  if (minX === 0 && minY === 0) return tiles;
  return tiles.map((tile) => ({ ...tile, x: (Number(tile.x) || 0) - minX, y: (Number(tile.y) || 0) - minY }));
}

export function isAreaFree(tiles, x, y, w, h, ignoreId = '') {
  if (x < 0 || y < 0) return false;
  return !(tiles || []).some((tile) => (
    tile.instanceId !== ignoreId &&
    x < tile.x + tile.w && x + w > tile.x &&
    y < tile.y + tile.h && y + h > tile.y
  ));
}

const sceneScore = (cols, rows, cellAspect, viewportAspect) => (
  Math.abs(Math.log(((cols * cellAspect) / rows) / viewportAspect))
);

/**
 * Where to put a new w x h tile: a free spot inside the scene (nearest the
 * preferred cell if given), otherwise just outside it on the side that keeps
 * the scene's shape closest to the screen's.
 * @returns {{x:number, y:number}}
 */
export function findSceneSpot(tiles, w, h, { preferred = null, cellAspect = 16 / 9, viewportAspect = 16 / 9 } = {}) {
  const list = tiles || [];
  if (list.length === 0) return { x: 0, y: 0 };
  const { cols, rows } = sceneBounds(list);

  let best = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let y = 0; y + h <= rows; y++) {
    for (let x = 0; x + w <= cols; x++) {
      if (!isAreaFree(list, x, y, w, h)) continue;
      const distance = preferred
        ? Math.abs(x - preferred.x) + Math.abs(y - preferred.y)
        : y * 1000 + x;
      if (distance < bestDistance) {
        best = { x, y };
        bestDistance = distance;
      }
    }
  }
  if (best) return best;

  // Grow the scene: a new column on the right or a new row at the bottom
  const candidates = [];
  for (let y = 0; y + h <= Math.max(rows, h); y++) {
    if (isAreaFree(list, cols, y, w, h)) {
      candidates.push({ x: cols, y, cols: cols + w, rows: Math.max(rows, y + h) });
      break;
    }
  }
  for (let x = 0; x + w <= Math.max(cols, w); x++) {
    if (isAreaFree(list, x, rows, w, h)) {
      candidates.push({ x, y: rows, cols: Math.max(cols, x + w), rows: rows + h });
      break;
    }
  }
  candidates.sort((a, b) => (
    sceneScore(a.cols, a.rows, cellAspect, viewportAspect) - sceneScore(b.cols, b.rows, cellAspect, viewportAspect)
  ));
  return candidates[0] ? { x: candidates[0].x, y: candidates[0].y } : { x: cols, y: 0 };
}

/**
 * Rearrange tiles (keeping their sizes and order) into the scene whose shape
 * best matches the screen. Used by the automatic layout.
 */
export function packSceneTiles(tiles, { cellAspect = 16 / 9, viewportAspect = 16 / 9 } = {}) {
  const list = tiles || [];
  if (list.length === 0) return list;
  const widest = Math.max(...list.map((tile) => tile.w || 1));
  const totalCells = list.reduce((sum, tile) => sum + (tile.w || 1) * (tile.h || 1), 0);
  const maxCols = Math.min(SCENE_MAX_SIDE, Math.max(widest, totalCells));

  let best = null;
  for (let cols = widest; cols <= maxCols; cols++) {
    const placed = [];
    list.forEach((tile) => {
      const w = tile.w || 1;
      const h = tile.h || 1;
      for (let y = 0; ; y++) {
        let done = false;
        for (let x = 0; x + w <= cols; x++) {
          if (isAreaFree(placed, x, y, w, h)) {
            placed.push({ ...tile, x, y, w, h });
            done = true;
            break;
          }
        }
        if (done) break;
      }
    });
    const bounds = sceneBounds(placed);
    const empty = bounds.cols * bounds.rows - totalCells;
    const score = sceneScore(bounds.cols, bounds.rows, cellAspect, viewportAspect) + empty * 0.15;
    if (!best || score < best.score - 1e-9) best = { score, placed };
  }
  return best.placed;
}

/**
 * Columns for a grid that fills in reading order as cameras are added:
 * 1, 2, 2x2, 3x2, 3x3, 4x3, 4x4 ... (by cells used, so big tiles count more).
 */
export function sequenceColumns(cellCount) {
  return Math.max(1, Math.min(SCENE_MAX_SIDE, Math.ceil(Math.sqrt(Math.max(1, cellCount)))));
}

/** First free w x h spot in reading order (row by row, left to right) within `cols` columns. */
function firstFreeInReadingOrder(tiles, w, h, cols) {
  for (let y = 0; ; y++) {
    for (let x = 0; x + w <= Math.max(cols, w); x++) {
      if (isAreaFree(tiles, x, y, w, h)) return { x, y };
    }
  }
}

/**
 * Automatic layout: tiles keep the order they were added and fill the grid
 * row by row; the grid widens step by step as more cameras come in.
 */
export function packSequentialTiles(tiles) {
  const list = tiles || [];
  if (list.length === 0) return list;
  const widest = Math.max(...list.map((tile) => tile.w || 1));
  const totalCells = list.reduce((sum, tile) => sum + (tile.w || 1) * (tile.h || 1), 0);
  const cols = Math.max(widest, sequenceColumns(totalCells));
  const placed = [];
  list.forEach((tile) => {
    const w = tile.w || 1;
    const h = tile.h || 1;
    const spot = firstFreeInReadingOrder(placed, w, h, cols);
    placed.push({ ...tile, x: spot.x, y: spot.y, w, h });
  });
  return placed;
}

/**
 * Where a new camera goes in an arranged layout, without moving any camera:
 * the first free cell in reading order; when the scene is full, a new column
 * while the scene is narrower than the sequence grid, otherwise a new row.
 * @returns {{x:number, y:number}}
 */
export function findSequentialSpot(tiles, w, h) {
  const list = tiles || [];
  if (list.length === 0) return { x: 0, y: 0 };
  const { cols, rows } = sceneBounds(list);
  for (let y = 0; y + h <= rows; y++) {
    for (let x = 0; x + w <= cols; x++) {
      if (isAreaFree(list, x, y, w, h)) return { x, y };
    }
  }
  const usedCells = list.reduce((sum, tile) => sum + (tile.w || 1) * (tile.h || 1), 0);
  if (cols < sequenceColumns(usedCells + w * h) && cols + w <= SCENE_MAX_SIDE) {
    // New column on the right, from the top
    for (let y = 0; ; y++) {
      if (isAreaFree(list, cols, y, w, h)) return { x: cols, y };
    }
  }
  // New row at the bottom, from the left
  return firstFreeInReadingOrder(list, w, h, Math.max(cols, w));
}

/**
 * Layouts saved before the scene used whole cells (48-unit grid): scale them
 * so their smallest tile becomes one cell.
 * @param {Object[]} areas tiles with x, y, w, h
 */
export function convertLegacyAreasToCells(areas) {
  const list = areas || [];
  if (list.length === 0) return list;
  const unitW = Math.max(1, Math.min(...list.map((area) => Number(area.w) || 1)));
  const unitH = Math.max(1, Math.min(...list.map((area) => Number(area.h) || 1)));
  const converted = [];
  list.forEach((area) => {
    let x = Math.round((Number(area.x) || 0) / unitW);
    let y = Math.round((Number(area.y) || 0) / unitH);
    const w = Math.max(1, Math.round((Number(area.w) || 1) / unitW));
    const h = Math.max(1, Math.round((Number(area.h) || 1) / unitH));
    if (!isAreaFree(converted, x, y, w, h)) {
      const spot = findSceneSpot(converted, w, h);
      x = spot.x;
      y = spot.y;
    }
    converted.push({ ...area, x, y, w, h });
  });
  return normalizeSceneOrigin(converted);
}

const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** Tiles in the order they are read on screen: top to bottom, left to right. */
export function inReadingOrder(tiles) {
  return [...(tiles || [])].sort((a, b) => (a.y - b.y) || (a.x - b.x));
}

/** Close every fully empty row and column; the arrangement stays the same. */
export function trimScene(tiles) {
  const list = tiles || [];
  const { cols, rows } = sceneBounds(list);
  const emptyBefore = (size, start, span) => {
    const removed = [];
    let count = 0;
    for (let line = 0; line < size; line++) {
      removed.push(count);
      if (!list.some((tile) => tile[start] <= line && tile[start] + tile[span] > line)) count += 1;
    }
    return removed;
  };
  const left = emptyBefore(cols, 'x', 'w');
  const above = emptyBefore(rows, 'y', 'h');
  if (!list.some((tile) => left[tile.x] || above[tile.y])) return list;
  return list.map((tile) => ({ ...tile, x: tile.x - left[tile.x], y: tile.y - above[tile.y] }));
}

// A rearrangement must make pictures at least this much bigger to be worth moving cameras
const WORTHWHILE_GAIN = 0.85;

/**
 * After a camera is removed or made smaller: close empty rows and columns, and
 * rearrange the rest only if that makes the pictures clearly bigger, or gets
 * rid of empty cells with a smaller grid. Otherwise cameras stay where they
 * are, because users remember them by place. Cameras keep their size.
 */
export function refitScene(tiles, { cellAspect = 16 / 9, viewportAspect = 16 / 9 } = {}) {
  const list = tiles || [];
  if (list.length === 0) return list;
  const trimmed = trimScene(list);
  const byId = new Map(packSequentialTiles(inReadingOrder(trimmed)).map((tile) => [tile.instanceId, tile]));
  const packed = trimmed.map((tile) => byId.get(tile.instanceId));
  // The larger this is, the smaller each cell shows on the screen
  const shrink = ({ cols, rows }) => Math.max((cols * cellAspect) / viewportAspect, rows);
  const before = sceneBounds(trimmed);
  const after = sceneBounds(packed);
  const bigger = shrink(after) < shrink(before) * WORTHWHILE_GAIN;
  const tidier = after.cols * after.rows < before.cols * before.rows && shrink(after) <= shrink(before) * 1.001;
  return bigger || tidier ? packed : trimmed;
}

/**
 * Add a camera: into the first free cell if there is one. A full automatic
 * layout grows in reading order; an arranged one grows without moving cameras.
 */
export function addTileToScene(tiles, tile, automatic) {
  const list = tiles || [];
  const spot = findSequentialSpot(list, tile.w, tile.h);
  const { cols, rows } = sceneBounds(list);
  const fits = list.length > 0 && spot.x + tile.w <= cols && spot.y + tile.h <= rows;
  if (automatic && !fits) return packSequentialTiles([...inReadingOrder(list), tile]);
  return normalizeSceneOrigin([...list, { ...tile, x: spot.x, y: spot.y }]);
}

/** Place cameras within `room` around the fixed one, or null if they do not fit. */
function makeRoom(cameras, fixed, room, home) {
  const placed = [fixed];
  // Big cameras choose first, then the ones that are not in the way
  const others = cameras
    .filter((tile) => tile.instanceId !== fixed.instanceId)
    .sort((a, b) => (
      (b.w * b.h - a.w * a.h) ||
      (Number(overlaps(a, fixed)) - Number(overlaps(b, fixed))) ||
      (a.y - b.y) || (a.x - b.x)
    ));
  for (const tile of others) {
    let best = null;
    let bestCost = Number.POSITIVE_INFINITY;
    for (let y = room.y0; y + tile.h <= room.y1; y++) {
      for (let x = room.x0; x + tile.w <= room.x1; x++) {
        const outside = x < home.x0 || y < home.y0 || x + tile.w > home.x1 || y + tile.h > home.y1;
        // Nearest place, inside the current grid if possible
        const cost = Math.abs(x - tile.x) + Math.abs(y - tile.y) + (outside ? 1000 : 0);
        if (cost >= bestCost) continue;
        const candidate = { ...tile, x, y };
        if (placed.some((item) => overlaps(item, candidate))) continue;
        best = candidate;
        bestCost = cost;
      }
    }
    if (!best) return null;
    placed.push(best);
  }
  return placed;
}

/** The cells of a scene: { x0, y0, x1, y1 }, end not included. */
export function sceneArea(tiles) {
  const { cols, rows } = sceneBounds(tiles);
  return { x0: 0, y0: 0, x1: cols, y1: rows };
}

/**
 * Give one camera a new place or size; cameras in the way move to the nearest
 * cells that fit them and keep their size. Stays within `area` if possible,
 * else the grid grows by as little as needed. Cells may be negative (left of or
 * above the scene).
 * @returns {Object[]|null} null if the grid would get too large
 */
export function planTilePlace(tiles, tileId, rect, area = sceneArea(tiles)) {
  const list = tiles || [];
  const tile = list.find((item) => item.instanceId === tileId);
  if (!tile) return null;
  const fixed = { ...tile, ...rect };
  const home = {
    x0: Math.min(area.x0, fixed.x),
    y0: Math.min(area.y0, fixed.y),
    x1: Math.max(area.x1, fixed.x + fixed.w),
    y1: Math.max(area.y1, fixed.y + fixed.h),
  };
  const cells = list.reduce((sum, item) => sum + (item === tile ? fixed.w * fixed.h : item.w * item.h), 0);
  const rooms = [];
  for (let cols = home.x1 - home.x0; cols <= SCENE_MAX_SIDE; cols++) {
    for (let rows = home.y1 - home.y0; rows <= SCENE_MAX_SIDE; rows++) {
      if (cols * rows >= cells) rooms.push({ cols, rows });
    }
  }
  rooms.sort((a, b) => (Math.max(a.cols, a.rows) - Math.max(b.cols, b.rows)) || (a.cols * a.rows - b.cols * b.rows));
  for (const { cols, rows } of rooms) {
    const room = { x0: home.x0, y0: home.y0, x1: home.x0 + cols, y1: home.y0 + rows };
    const placed = makeRoom(list, fixed, room, home);
    if (placed) {
      const byId = new Map(placed.map((item) => [item.instanceId, item]));
      return list.map((item) => byId.get(item.instanceId));
    }
  }
  return null;
}

/**
 * Use the places of a finished plan. Unchanged if cameras were added or removed
 * since the plan was made.
 */
export function applyScenePlan(tiles, plan) {
  const byId = new Map((plan || []).map((tile) => [tile.instanceId, tile]));
  if (tiles.length !== byId.size || !tiles.every((tile) => byId.has(tile.instanceId))) return tiles;
  return normalizeSceneOrigin(tiles.map((tile) => {
    const { x, y, w, h } = byId.get(tile.instanceId);
    return { ...tile, x, y, w, h };
  }));
}

// Space between cameras (Nx Witness "Cell Spacing"), in pixels
export const CELL_SPACING_OPTIONS = ['none', 'small', 'medium', 'large'];
export const CELL_SPACING_PX = { none: 0, small: 4, medium: 8, large: 16 };

/** One step more (+1) or less (-1) spacing, as Ctrl + mouse wheel does. */
export function stepCellSpacing(current, direction) {
  const index = Math.max(0, CELL_SPACING_OPTIONS.indexOf(current));
  const next = Math.max(0, Math.min(CELL_SPACING_OPTIONS.length - 1, index + (direction > 0 ? 1 : -1)));
  return CELL_SPACING_OPTIONS[next];
}
