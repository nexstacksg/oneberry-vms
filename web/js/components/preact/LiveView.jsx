/**
 * LightNVR Web Interface LiveView Component
 * Preact component for the HLS live view page
 */

import { useState, useEffect, useMemo, useCallback, useRef, useLayoutEffect } from 'preact/hooks';
import { showStatusMessage } from './ToastContainer.jsx';
import { useFullscreenManager, FullscreenManager } from './FullscreenManager.jsx';
import { nextTileKey } from '../../utils/tile-navigation.js';
import { useQuery } from '../../query-client.js';
import { fetchJSON, queryClient } from '../../query-client.js';
import { SnapshotManager, useSnapshotManager } from './SnapshotManager.jsx';
import { HLSVideoCell } from './HLSVideoCell.jsx';
import { MSEVideoCell } from './MSEVideoCell.jsx';
import { WebRTCVideoCell } from './WebRTCVideoCell.jsx';
import { LiveTileVideo } from './LiveTileVideo.jsx';
import { useLiveFocus } from './useLiveFocus.js';
import { LivePlaybackFrame } from './LivePlaybackFrame.jsx';
import { LiveTimeline } from './LiveTimeline.jsx';
import { getMenuPlace, SidebarMenu } from './SidebarMenu.jsx';
import { isGo2rtcEnabled } from '../../utils/settings-utils.js';
import { useCameraOrder } from './useCameraOrder.js';
import { GridPicker, computeOptimalGrid, MAX_GRID_CELLS } from './GridPicker.jsx';
import { buildBuildingTree } from '../../utils/building-hierarchy.js';
import { getAuthHeaders } from '../../utils/auth-utils.js';
import { useI18n } from '../../i18n.js';
import { LiveTabHeader } from './LiveTabHeader.jsx';
import { Button, ConfirmDialog, Dialog, DialogBody, DialogFooter, Field, Input } from '../ui/index.js';

import { normalizeItemQuality } from './useItemQuality.js';
import {
  createLayoutTab,
  createTabKey,
  keepTab,
  loadLayoutTabs,
  openLayoutTab,
  reconcileTabsWithLayouts,
  saveLayoutTabs,
  tabKeyAfterClose,
  dropEmptyViews,
  isSingleNewView,
  moveTab,
  nextNewViewTitle,
  startingTabs,
} from '../../utils/live-layout-tabs.js';
import { pickLiveLayoutExtras } from '../../utils/live-layout-extras.js';
import { validateSession } from '../../utils/auth-utils.js';
import { returnToLive } from '../../utils/live-playback.js';
import { applyFewPlan, arrangeFewTiles, isSwapOnly, pickCameraTiles, shiftPlan } from '../../utils/few-cameras.js';
import { clearFootage, setFootageCameras } from '../../utils/recorded-footage.js';
import {
  addTileToScene,
  applyScenePlan,
  SCENE_MAX_SIDE,
  convertLegacyAreasToCells,
  findSceneSpot,
  findSequentialSpot,
  inReadingOrder,
  isAreaFree,
  normalizeSceneOrigin,
  CELL_SPACING_OPTIONS,
  CELL_SPACING_PX,
  stepCellSpacing,
  refitScene,
  sceneArea,
  spanForAspect,
} from '../../utils/scene-layout.js';
import {
  areaToShow,
  areaWithSide,
  EDGE_HOLD_MS,
  isOnOpenedSide,
  planMove,
  planResize,
  PREVIEW_PAUSE_MS,
  pushedSide,
  stepsOf,
} from '../../utils/scene-drag.js';
import {
  CELL_ASPECT_OPTIONS,
  cameraPictureAspect,
  computeCellPadding,
  getTileArrangement,
  parseAspectRatio,
} from '../../utils/aspect-ratio-utils.js';

const LIVE_TIMELINE_OPEN_STORAGE_KEY = 'lightnvr-live-timeline-open';
// Cell shape of the unsaved workspace (saved layouts keep their own)
const LIVE_CELL_ASPECT_STORAGE_KEY = 'lightnvr-live-cell-aspect';
// Tabs left recently keep their cameras connected (hidden), so going back is
// instant; this caps how many tabs and cameras stay connected in the background
const MAX_KEPT_ALIVE_TABS = 4;
const MAX_KEPT_ALIVE_CAMERAS = 36;
const LIVE_CELL_SPACING_STORAGE_KEY = 'lightnvr-live-cell-spacing';
// Mouse wheel zoom range: below 1 shows free grid around the cameras (Nx Witness)
// Zooming out stops a little past "fit" and springs back (Nx Witness style)
const SCENE_MIN_ZOOM = 0.7;
const SCENE_FIT_BACK_DELAY_MS = 900;
const SCENE_MAX_ZOOM = 6;
const SCENE_GLIDE_ID = 'scene-glide';
const EXPAND_ID = 'tile-expand';
const EXPAND_MS = 320;
// Live View scene (Nx Witness style): tiles sit in whole cells and the scene is
// as large as they need; these are the most it may grow to in each direction.
const WORKSPACE_GRID_COLS = SCENE_MAX_SIDE;
const WORKSPACE_GRID_ROWS = SCENE_MAX_SIDE;
const DEFAULT_WORKSPACE_TILE_W = 1;
const DEFAULT_WORKSPACE_TILE_H = 1;
// Cell shape and screen shape used when tiles are arranged automatically
// (kept up to date by Live View on every render)
const sceneContext = { cellAspect: 16 / 9, viewportAspect: 16 / 9 };
/**
 * Convert the old single-string layout value to cols/rows for backward compat.
 * Defined as a function declaration so it hoists safely in the bundle.
 */
function legacyLayoutToColsRows(layout) {
  switch (layout) {
    case '1':  return [1, 1];
    case '2':  return [2, 1];
    case '6':  return [3, 2];
    case '9':  return [3, 3];
    case '16': return [4, 4];
    default:   return [2, 2]; // '4' and anything else → 2×2
  }
}

function getLiveInitDelay({ isWebRTC, useMSE, go2rtcAvailable, index, totalStreams }) {
  if (totalStreams <= 1) {
    return 0;
  }

  if (isWebRTC) {
    return index * 350;
  }

  if (useMSE) {
    const immediateCount = Math.min(6, totalStreams);
    if (index < immediateCount) {
      return 0;
    }
    return Math.ceil((index - immediateCount + 1) / 6) * 100;
  }

  if (go2rtcAvailable) {
    const immediateCount = Math.min(12, totalStreams);
    if (index < immediateCount) {
      return 0;
    }
    return Math.ceil((index - immediateCount + 1) / 12) * 75;
  }

  const immediateCount = Math.min(4, totalStreams);
  if (index < immediateCount) {
    return 0;
  }
  return Math.ceil((index - immediateCount + 1) / 4) * 150;
}

const LAYOUT_DRAG_TYPE = 'application/x-oneberry-layout';

function getDraggedCameraNames(dataTransfer) {
  const types = Array.from(dataTransfer?.types || []);
  if (!types.includes('application/x-oneberry-camera')) return [];

  if (types.includes('application/x-oneberry-cameras')) {
    try {
      const parsed = JSON.parse(dataTransfer.getData('application/x-oneberry-cameras'));
      if (Array.isArray(parsed)) {
        const cameraNames = parsed.map((cameraName) => String(cameraName || '').trim()).filter(Boolean);
        if (cameraNames.length > 0) return cameraNames;
      }
    } catch (error) {
      // Fall back to the single-camera drag payload below.
    }
  }

  const cameraName = dataTransfer.getData('application/x-oneberry-camera') || dataTransfer.getData('text/plain');
  return cameraName ? [cameraName] : [];
}

function createWorkspaceTile(cameraId, tile = {}) {
  return {
    type: 'camera',
    // Item resolution in Live View: 'auto' (by tile size), 'high' or 'low'
    quality: normalizeItemQuality(tile.quality),
    instanceId: tile.id || `tile-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    cameraId,
    x: Number.isFinite(Number(tile.x)) ? Math.max(0, Math.floor(Number(tile.x))) : 0,
    y: Number.isFinite(Number(tile.y)) ? Math.max(0, Math.floor(Number(tile.y))) : 0,
    w: Number.isFinite(Number(tile.w)) ? Math.max(1, Math.floor(Number(tile.w))) : DEFAULT_WORKSPACE_TILE_W,
    h: Number.isFinite(Number(tile.h)) ? Math.max(1, Math.floor(Number(tile.h))) : DEFAULT_WORKSPACE_TILE_H,
  };
}

// The grid's area inside its padding (Live View pads it to keep the cell shape)
function getGridContentRect(grid, zoom = 1) {
  const rect = grid.getBoundingClientRect();
  const styles = window.getComputedStyle(grid);
  // Padding is in unzoomed pixels; the rect is on screen (zoomed)
  const left = (Number.parseFloat(styles.paddingLeft) || 0) * zoom;
  const right = (Number.parseFloat(styles.paddingRight) || 0) * zoom;
  const top = (Number.parseFloat(styles.paddingTop) || 0) * zoom;
  const bottom = (Number.parseFloat(styles.paddingBottom) || 0) * zoom;
  return {
    left: rect.left + left,
    top: rect.top + top,
    width: Math.max(1, rect.width - left - right),
    height: Math.max(1, rect.height - top - bottom),
  };
}

// Keep a zoomed scene covering the viewport (no empty space dragged in)
function clampSceneZoom(zoom, viewport) {
  if (!viewport || zoom.scale === 1) return { scale: 1, x: 0, y: 0 };
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  if (zoom.scale < 1) {
    // Zoomed out: the whole scene is centred with free grid around it
    return { scale: zoom.scale, x: (width - width * zoom.scale) / 2, y: (height - height * zoom.scale) / 2 };
  }
  return {
    scale: zoom.scale,
    x: Math.min(0, Math.max(width - width * zoom.scale, zoom.x)),
    y: Math.min(0, Math.max(height - height * zoom.scale, zoom.y)),
  };
}

function createLiveLayoutId() {
  return `layout-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeLiveLayouts(data = {}) {
  return {
    layouts: Array.isArray(data.layouts)
      ? data.layouts
        .filter((layout) => layout && layout.id && layout.name)
        .map((layout) => {
          const sourceTiles = Array.isArray(layout.tiles)
            ? layout.tiles
            : (Array.isArray(layout.cameras) ? layout.cameras : []).map((camera, index) => ({
              id: `tile-${index + 1}`,
              camera,
              x: index,
              y: 0,
              w: 1,
              h: 1,
            }));
          const tiles = sourceTiles
            .map((tile, index) => {
              const camera = String(tile?.camera || tile?.cameraName || '').trim();
              if (!camera) return null;
              return {
                id: String(tile?.id || `tile-${index + 1}`).trim() || `tile-${index + 1}`,
                camera,
                quality: normalizeItemQuality(tile?.quality),
                x: Number.isFinite(Number(tile?.x)) ? Math.max(0, Math.floor(Number(tile.x))) : index,
                y: Number.isFinite(Number(tile?.y)) ? Math.max(0, Math.floor(Number(tile.y))) : 0,
                w: Number.isFinite(Number(tile?.w)) ? Math.max(1, Math.floor(Number(tile.w))) : 1,
                h: Number.isFinite(Number(tile?.h)) ? Math.max(1, Math.floor(Number(tile.h))) : 1,
              };
            })
            .filter(Boolean);
          const slots = (Array.isArray(layout.slots) ? layout.slots : [])
            .map((slot, index) => ({
              id: String(slot?.id || `slot-${index + 1}`).trim() || `slot-${index + 1}`,
              x: Number.isFinite(Number(slot?.x)) ? Math.max(0, Math.floor(Number(slot.x))) : index,
              y: Number.isFinite(Number(slot?.y)) ? Math.max(0, Math.floor(Number(slot.y))) : 0,
              w: Number.isFinite(Number(slot?.w)) ? Math.max(1, Math.floor(Number(slot.w))) : 1,
              h: Number.isFinite(Number(slot?.h)) ? Math.max(1, Math.floor(Number(slot.h))) : 1,
            }));

          return {
            // Lock, sharing and background (slots and cell shape are set below)
            ...pickLiveLayoutExtras(layout),
            id: String(layout.id),
            userId: layout.userId ?? layout.ownerUserId ?? layout.owner_user_id,
            name: String(layout.name).trim(),
            cols: Number.isFinite(Number(layout.cols)) ? Math.max(1, Math.floor(Number(layout.cols))) : undefined,
            cellAspect: CELL_ASPECT_OPTIONS.includes(layout.cellAspect) ? layout.cellAspect : 'auto',
            units: layout.units === 'cells' ? 'cells' : undefined,
            cellSpacing: CELL_SPACING_OPTIONS.includes(layout.cellSpacing) ? layout.cellSpacing : undefined,
            rows: Number.isFinite(Number(layout.rows)) ? Math.max(1, Math.floor(Number(layout.rows))) : undefined,
            tiles,
            slots,
            cameras: tiles.map((tile) => tile.camera),
          };
        })
        .filter((layout) => layout.name)
      : [],
  };
}

function tilesOverlap(a, b) {
  return (
    a.x < b.x + b.w &&
    a.x + a.w > b.x &&
    a.y < b.y + b.h &&
    a.y + a.h > b.y
  );
}

function findTileCollision(candidate, workspaceTiles, ignoredInstanceId = '') {
  return workspaceTiles.find((tile) => (
    tile.instanceId !== ignoredInstanceId && tilesOverlap(candidate, tile)
  )) || null;
}

function findOpenWorkspaceSlot(workspaceTiles, width, height, cols, rows) {
  const w = Math.max(1, Math.min(cols, width));
  const h = Math.max(1, Math.min(rows, height));
  for (let y = 0; y <= rows - h; y += 1) {
    for (let x = 0; x <= cols - w; x += 1) {
      const candidate = { x, y, w, h };
      if (!findTileCollision(candidate, workspaceTiles)) {
        return { x, y };
      }
    }
  }
  return null;
}

function buildWorkspaceOccupancyPrefix(workspaceTiles, cols, rows) {
  const safeCols = Math.max(1, cols || 1);
  const safeRows = Math.max(1, rows || 1);
  const occupied = Array.from({ length: safeRows }, () => Array(safeCols).fill(0));

  workspaceTiles.forEach((tile) => {
    const bounded = normalizeWorkspaceBounds(tile, safeCols, safeRows);
    for (let y = bounded.y; y < bounded.y + bounded.h; y += 1) {
      for (let x = bounded.x; x < bounded.x + bounded.w; x += 1) {
        occupied[y][x] = 1;
      }
    }
  });

  const prefix = Array.from({ length: safeRows + 1 }, () => Array(safeCols + 1).fill(0));
  for (let y = 0; y < safeRows; y += 1) {
    for (let x = 0; x < safeCols; x += 1) {
      prefix[y + 1][x + 1] = occupied[y][x] + prefix[y][x + 1] + prefix[y + 1][x] - prefix[y][x];
    }
  }
  return prefix;
}

function isWorkspaceRectEmpty(prefix, x, y, w, h) {
  const x2 = x + w;
  const y2 = y + h;
  return (prefix[y2][x2] - prefix[y][x2] - prefix[y2][x] + prefix[y][x]) === 0;
}

function findBestOpenWorkspaceArea(workspaceTiles, cols, rows, preferredPoint = null) {
  const safeCols = Math.max(1, cols || 1);
  const safeRows = Math.max(1, rows || 1);
  const prefix = buildWorkspaceOccupancyPrefix(workspaceTiles, safeCols, safeRows);
  const preferred = preferredPoint
    ? {
      x: Math.max(0, Math.min(safeCols - 1, Math.floor(Number(preferredPoint.x) || 0))),
      y: Math.max(0, Math.min(safeRows - 1, Math.floor(Number(preferredPoint.y) || 0))),
    }
    : null;
  const mustContainPreferred = preferred && isWorkspaceRectEmpty(prefix, preferred.x, preferred.y, 1, 1);

  let best = null;
  for (let y = 0; y < safeRows; y += 1) {
    for (let x = 0; x < safeCols; x += 1) {
      for (let h = 1; y + h <= safeRows; h += 1) {
        for (let w = 1; x + w <= safeCols; w += 1) {
          if (mustContainPreferred) {
            const containsPreferred =
              preferred.x >= x && preferred.x < x + w &&
              preferred.y >= y && preferred.y < y + h;
            if (!containsPreferred) continue;
          }
          if (!isWorkspaceRectEmpty(prefix, x, y, w, h)) continue;

          const area = w * h;
          const distance = preferred
            ? Math.abs(x + (w / 2) - preferred.x) + Math.abs(y + (h / 2) - preferred.y)
            : x + y;
          if (
            !best ||
            area > best.area ||
            (area === best.area && distance < best.distance)
          ) {
            best = { x, y, w, h, area, distance };
          }
        }
      }
    }
  }

  return best ? { x: best.x, y: best.y, w: best.w, h: best.h } : null;
}

function normalizeWorkspaceBounds(tile, cols, rows) {
  const safeCols = Math.max(1, cols || 1);
  const safeRows = Math.max(1, rows || 1);
  const w = Math.max(1, Math.min(safeCols, Math.floor(Number(tile.w) || 1)));
  const h = Math.max(1, Math.min(safeRows, Math.floor(Number(tile.h) || 1)));
  return {
    ...tile,
    w,
    h,
    x: Math.max(0, Math.min(safeCols - w, Math.floor(Number(tile.x) || 0))),
    y: Math.max(0, Math.min(safeRows - h, Math.floor(Number(tile.y) || 0))),
  };
}

function buildWorkspaceInsertionCells(count, cols, rows) {
  const [layoutCols, layoutRows] = computeOptimalGrid(count);
  return Array.from({ length: count }, (_, index) => {
    const col = index % layoutCols;
    const row = Math.floor(index / layoutCols);
    const x = Math.floor((col * cols) / layoutCols);
    const y = Math.floor((row * rows) / layoutRows);
    const nextX = Math.floor(((col + 1) * cols) / layoutCols);
    const nextY = Math.floor(((row + 1) * rows) / layoutRows);
    return {
      x,
      y,
      w: Math.max(1, nextX - x),
      h: Math.max(1, nextY - y),
    };
  });
}

function getWorkspaceInsertionIndex(cells, placement) {
  if (!placement) return cells.length - 1;

  const pointX = Number(placement.x) || 0;
  const pointY = Number(placement.y) || 0;
  let bestIndex = cells.length - 1;
  let bestDistance = Number.POSITIVE_INFINITY;
  cells.forEach((cell, index) => {
    const centerX = cell.x + (cell.w / 2);
    const centerY = cell.y + (cell.h / 2);
    const distance = Math.abs(centerX - pointX) + Math.abs(centerY - pointY);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  });
  return bestIndex;
}

function insertWorkspaceTileWithBalancedSpace(workspaceTiles, tile, cols, rows, placement = null) {
  const safeCols = Math.max(1, cols || 1);
  const safeRows = Math.max(1, rows || 1);
  const nextCount = Math.max(1, workspaceTiles.length + 1);
  const cells = buildWorkspaceInsertionCells(nextCount, safeCols, safeRows);
  const insertIndex = getWorkspaceInsertionIndex(cells, placement);
  const orderedTiles = workspaceTiles
    .map((workspaceTile, index) => ({ workspaceTile, index }))
    .sort((a, b) => (
      (Number(a.workspaceTile.y) || 0) - (Number(b.workspaceTile.y) || 0) ||
      (Number(a.workspaceTile.x) || 0) - (Number(b.workspaceTile.x) || 0) ||
      a.index - b.index
    ))
    .map(({ workspaceTile }) => workspaceTile);

  orderedTiles.splice(insertIndex, 0, tile);
  return orderedTiles.map((workspaceTile, index) => normalizeWorkspaceBounds({
    ...workspaceTile,
    ...cells[index],
  }, safeCols, safeRows));
}

function scaleLayoutTileToWorkspace(tile, layoutCols, layoutRows) {
  const sourceCols = Number.isFinite(Number(layoutCols)) && Number(layoutCols) > 0 ? Number(layoutCols) : WORKSPACE_GRID_COLS;
  const sourceRows = Number.isFinite(Number(layoutRows)) && Number(layoutRows) > 0 ? Number(layoutRows) : WORKSPACE_GRID_ROWS;
  if (sourceCols === WORKSPACE_GRID_COLS && sourceRows === WORKSPACE_GRID_ROWS) {
    return normalizeWorkspaceBounds(tile, WORKSPACE_GRID_COLS, WORKSPACE_GRID_ROWS);
  }

  const scaleX = WORKSPACE_GRID_COLS / sourceCols;
  const scaleY = WORKSPACE_GRID_ROWS / sourceRows;
  return normalizeWorkspaceBounds({
    ...tile,
    x: Math.round((Number(tile.x) || 0) * scaleX),
    y: Math.round((Number(tile.y) || 0) * scaleY),
    w: Math.max(DEFAULT_WORKSPACE_TILE_W, Math.round((Number(tile.w) || 1) * scaleX)),
    h: Math.max(DEFAULT_WORKSPACE_TILE_H, Math.round((Number(tile.h) || 1) * scaleY)),
  }, WORKSPACE_GRID_COLS, WORKSPACE_GRID_ROWS);
}

function serializeWorkspaceTilesForSave(workspaceTiles) {
  return workspaceTiles.filter((tile) => tile.cameraId).map((tile) => ({
    id: tile.instanceId,
    camera: tile.cameraId,
    ...(tile.quality && tile.quality !== 'auto' ? { quality: tile.quality } : {}),
    x: Number.isFinite(Number(tile.x)) ? tile.x : 0,
    y: Number.isFinite(Number(tile.y)) ? tile.y : 0,
    w: Number.isFinite(Number(tile.w)) ? tile.w : DEFAULT_WORKSPACE_TILE_W,
    h: Number.isFinite(Number(tile.h)) ? tile.h : DEFAULT_WORKSPACE_TILE_H,
  }));
}

/** One string for what a layout looks like; a different string means unsaved changes. */
function layoutPayloadKey(layoutId, cellAspect, cellSpacing, workspaceTiles) {
  return JSON.stringify({
    id: layoutId || '',
    units: 'cells',
    cellAspect,
    cellSpacing,
    tiles: serializeWorkspaceTilesForSave(workspaceTiles),
  });
}

function reflowWorkspaceTiles(workspaceTiles, cols) {
  const safeCols = Math.max(1, cols || 1);
  return workspaceTiles.map((tile, index) => ({
    ...tile,
    x: index % safeCols,
    y: Math.floor(index / safeCols),
    w: tile.w || 1,
    h: tile.h || 1,
  }));
}

/** One row of choices in the Display menu. */
function renderDisplayOptions(label, options, className = '') {
  return (
    <div className="live-display-group" role="group" aria-label={label}>
      <span className="live-display-label">{label}</span>
      <div className={`live-display-options ${className}`}>
        {options.map((option) => (
          <button
            key={option.label}
            type="button"
            aria-pressed={option.isActive}
            title={option.title}
            className={option.isActive ? 'is-active' : ''}
            onClick={option.onSelect}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Name for a new or renamed layout. Stays open if saving fails. */
function LayoutNameDialog({ title, confirmLabel, name: initialName, run, onClose }) {
  const [name, setName] = useState(initialName || '');
  const [isSaving, setIsSaving] = useState(false);
  const trimmed = name.trim();
  const submit = async (event) => {
    event.preventDefault();
    if (!trimmed || isSaving) return;
    setIsSaving(true);
    try {
      await run(trimmed);
    } catch {
      // The reason is already shown in a message
      setIsSaving(false);
      return;
    }
    onClose(true);
  };
  return (
    <Dialog
      as="form"
      size="sm"
      title={title}
      data-testid="layout-name-dialog"
      onSubmit={submit}
      onClose={isSaving ? undefined : () => onClose(false)}
    >
      <DialogBody>
        <Field label="Layout name">
          <Input
            value={name}
            maxLength={96}
            autoComplete="off"
            onFocus={(event) => event.currentTarget.select()}
            onInput={(event) => setName(event.currentTarget.value)}
          />
        </Field>
      </DialogBody>
      <DialogFooter>
        <Button disabled={isSaving} onClick={() => onClose(false)}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={!trimmed} loading={isSaving}>{confirmLabel}</Button>
      </DialogFooter>
    </Dialog>
  );
}

function LiveEmptyState({ t, title, message, actionHref, actionLabel, actionOnClick, secondaryText }) {
  return (
    <div className="live-empty-state col-span-full row-span-full">
      <div className="live-empty-visual" aria-hidden="true">
        <div className="live-empty-camera-wall">
          <span></span>
          <span></span>
          <span></span>
          <span></span>
        </div>
        <div className="live-empty-lens">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" d="M15 10l4.55-2.28A1 1 0 0 1 21 8.62v6.76a1 1 0 0 1-1.45.9L15 14" />
            <rect x="3" y="6" width="12" height="12" rx="2.2" strokeWidth="1.8" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" d="M7 10h3" />
          </svg>
        </div>
      </div>

      <div className="live-empty-content">
        <p className="live-empty-eyebrow">{t('live.liveView')}</p>
        <h3>{title}</h3>
        <p>{message}</p>
      </div>

      {actionOnClick && actionLabel ? (
        <button type="button" className="btn btn-primary live-empty-action" onClick={actionOnClick}>
          {actionLabel}
        </button>
      ) : actionHref && actionLabel && (
        <a href={actionHref} className="btn btn-primary live-empty-action">
          {actionLabel}
        </a>
      )}

      {secondaryText && (
        <p className="live-empty-secondary">{secondaryText}</p>
      )}
    </div>
  );
}

/**
 * Shared live camera grid for HLS, MSE, and WebRTC modes.
 * @returns {JSX.Element} LiveView component
 */
export function LiveView({ isWebRTCDisabled, mode = 'hls' }) {
  const { t } = useI18n();
  const isWebRTC = mode === 'webrtc';
  const storagePrefix = isWebRTC ? 'webrtc' : 'hls';
  const logLabel = isWebRTC ? 'WebRTC' : 'HLS';
  // Use the snapshot manager hook
  useSnapshotManager();

  // Use the fullscreen manager hook
  const { isFullscreen, setIsFullscreen, toggleFullscreen } = useFullscreenManager();

  // State for streams and layout
  const [streams, setStreams] = useState([]);
  const [workspaceTiles, setWorkspaceTiles] = useState([]);
  const [workspaceStarted, setWorkspaceStarted] = useState(true);
  const [workspaceAutoGrid, setWorkspaceAutoGrid] = useState(true);
  // Shape of the layout's cells, like Nx Witness: 'auto' follows the first camera
  const [layoutCellAspect, setLayoutCellAspect] = useState(() => {
    try {
      const stored = localStorage.getItem(LIVE_CELL_ASPECT_STORAGE_KEY);
      return CELL_ASPECT_OPTIONS.includes(stored) ? stored : 'auto';
    } catch {
      return 'auto';
    }
  });
  // Space between cameras (Nx Witness "Cell Spacing"; Ctrl + mouse wheel)
  const [layoutCellSpacing, setLayoutCellSpacing] = useState(() => {
    try {
      const stored = localStorage.getItem(LIVE_CELL_SPACING_STORAGE_KEY);
      return CELL_SPACING_OPTIONS.includes(stored) ? stored : 'medium';
    } catch {
      return 'medium';
    }
  });
  // While a camera is moved or resized: where everything would go
  // ({ tiles, area: cells shown }), and the edge it is pushed against
  const [dragScene, setDragScene] = useState(null);
  const [pushedEdge, setPushedEdge] = useState('');
  // Largest picture each camera sent, reported by the video cells. Not the last
  // one: low streams often have another shape than the camera.
  const [largestPictures, setLargestPictures] = useState({});
  // Item resolution per camera for the classic grid (layout tiles keep their own)
  const [classicItemQuality, setClassicItemQuality] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('lightnvr-live-item-quality') || '{}') || {};
    } catch {
      return {};
    }
  });
  const [isAdminUser, setIsAdminUser] = useState(false);
  const [layoutToShare, setLayoutToShare] = useState(null);
  const [shareUsers, setShareUsers] = useState([]);
  const [shareSelection, setShareSelection] = useState([]);
  const backgroundInputRef = useRef(null);
  const [movingTileId, setMovingTileId] = useState('');
  // Selected cameras in the layout (click, Ctrl+click, Ctrl+A) and the right-click menu
  const [selectedTileIds, setSelectedTileIds] = useState([]);
  const [tileContextMenu, setTileContextMenu] = useState(null);
  const lastPointerDraggedRef = useRef(false);
  const [selectionBox, setSelectionBox] = useState(null);
  const selectedTileIdsRef = useRef([]);
  selectedTileIdsRef.current = selectedTileIds;
  const [resizingTileId, setResizingTileId] = useState('');
  // Where tiles were on screen just before a change, so they can glide to their new place
  const flipFromRef = useRef(null);
  // Scene zoom and pan (mouse wheel / drag on empty space), like Nx Witness
  const [sceneZoom, setSceneZoom] = useState({ scale: 1, x: 0, y: 0 });
  const sceneZoomRef = useRef(sceneZoom);
  // Zoomed out past "fit": animate back to the whole layout, centred
  const springBackToFit = () => {
    if (sceneZoomRef.current.scale >= 1) return;
    const viewport = sceneViewportRef.current;
    viewport?.classList.add('is-fitting-back');
    window.setTimeout(() => viewport?.classList.remove('is-fitting-back'), 360);
    setSceneZoom({ scale: 1, x: 0, y: 0 });
  };
  sceneZoomRef.current = sceneZoom;
  const sceneViewportRef = useRef(null);
  const [activeLayoutId, setActiveLayoutId] = useState(() => {
    const p = new URLSearchParams(window.location.search);
    const layoutParam = p.get('layout');
    if (layoutParam === 'none' || layoutParam === 'workspace') {
      return '';
    }
    return layoutParam || localStorage.getItem(`lightnvr-${storagePrefix}-last-layout`) || '';
  });
  const [hydratedLayoutId, setHydratedLayoutId] = useState('');
  const saveLayoutTimeoutRef = useRef(null);
  const workspaceGridRef = useRef(null);
  const workspacePointerRef = useRef(null);
  const workspaceTilesRef = useRef([]);
  const cameraSpanRef = useRef(() => ({ w: 1, h: 1 }));
  const getCameraAspectRef = useRef(() => null);
  const workspaceLockedRef = useRef(false);
  const wheelSpacingAtRef = useRef(0);
  const fitBackTimerRef = useRef(null);
  const [displayMenuOpen, setDisplayMenuOpen] = useState(false);
  // Layout tabs (Nx Witness style); changes stay a draft until saved
  const [currentUsername, setCurrentUsername] = useState(null);
  const [layoutTabs, setLayoutTabs] = useState([]);
  // Known from the start, so the cameras on screen keep their identity when
  // the saved tabs load
  const [activeTabKey, setActiveTabKey] = useState(() => createTabKey());
  const [tabsReady, setTabsReady] = useState(false);
  const initialSearchRef = useRef(typeof window !== 'undefined' ? window.location.search : '');
  // Cameras asked for before the view was ready: [{ names, layoutId }]
  const cameraRequestsRef = useRef([]);
  // Cameras shown before the saved tabs came back; they join a new view
  const earlyCamerasRef = useRef([]);
  // Cameras being dragged from the sidebar, and where they would land
  const [draggedCameras, setDraggedCameras] = useState([]);
  // A layout dragged from the sidebar: { name, isOver }
  const [draggedLayout, setDraggedLayout] = useState(null);
  const [cameraDropPreview, setCameraDropPreview] = useState(null);
  // What the open layout looked like when it was opened or last saved
  const [savedPayloadKey, setSavedPayloadKey] = useState('');
  const [tabContextMenu, setTabContextMenu] = useState(null);
  const [closeTabPrompt, setCloseTabPrompt] = useState(null);
  // Name a layout: { title, confirmLabel, name, run(name), done(saved) }
  const [layoutNameRequest, setLayoutNameRequest] = useState(null);
  // The dialogs call the latest version of these: layouts can refresh while one is open
  const layoutActionsRef = useRef({});
  // Tabs that were left, with their cameras still connected: [{ tabKey, view }]
  const [keptAliveTabs, setKeptAliveTabs] = useState([]);
  const [removingTileIds, setRemovingTileIds] = useState(new Set());
  const [isMobileViewport, setIsMobileViewport] = useState(false);
  // Sound of the selected camera, live and in playback
  const [isSoundOn, setIsSoundOn] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(() => {
    try { return localStorage.getItem(LIVE_TIMELINE_OPEN_STORAGE_KEY) !== 'false'; } catch { return true; }
  });
  const removeTimeoutsRef = useRef(new Map());

  useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 768px)');
    const updateMobileViewport = () => setIsMobileViewport(mediaQuery.matches);

    updateMobileViewport();
    mediaQuery.addEventListener?.('change', updateMobileViewport);
    mediaQuery.addListener?.(updateMobileViewport);

    return () => {
      mediaQuery.removeEventListener?.('change', updateMobileViewport);
      mediaQuery.removeListener?.(updateMobileViewport);
    };
  }, []);

  // Tag filter: '' means "All"
  const [tagFilter, setTagFilter] = useState(() => {
    const p = new URLSearchParams(window.location.search);
    return p.get('tag') || localStorage.getItem(`lightnvr-${storagePrefix}-tag-filter`) || '';
  });

  // State for toggling controls visibility
  const [showControls, setShowControls] = useState(() => {
    const p = new URLSearchParams(window.location.search);
    const u = p.get('controls');
    if (u !== null) return u !== '0';
    const stored = localStorage.getItem('lightnvr-show-controls');
    return stored !== null ? stored === 'true' : true;
  });
  // Global detection overlay toggle (persisted to localStorage)
  const [showDetections, setShowDetections] = useState(() => {
    const stored = localStorage.getItem('lightnvr-show-detections');
    return stored !== null ? stored === 'true' : true;
  });
  const [isLoading, setIsLoading] = useState(true);

  // State for go2rtc availability
  const [go2rtcAvailable, setGo2rtcAvailable] = useState(false);

  // State for go2rtc mode - determines whether to use MSE or HLS
  // Initialize from URL param if present
  const [useMSE, setUseMSE] = useState(() => {
    if (isWebRTC) return false;
    const urlParams = new URLSearchParams(window.location.search);
    return urlParams.get('mode') === 'mse';
  });

  // Initialize cols/rows from URL params, shared localStorage key, or legacy per-view keys.
  // All live views (WebRTC / HLS / MSE) share 'lightnvr-live-cols' / 'lightnvr-live-rows'
  // so a layout change on one page carries over to the others.
  // autoGrid stays true when no preference exists — streams-load effect will
  // auto-size the grid to fit the available camera count.
  const [autoGrid, setAutoGrid] = useState(() => {
    const p = new URLSearchParams(window.location.search);
    return p.get('cols') === null
      && localStorage.getItem('lightnvr-live-cols') === null
      && localStorage.getItem(`lightnvr-${storagePrefix}-cols`) === null
      && localStorage.getItem(`lightnvr-${storagePrefix}-layout`) === null;
  });
  const [cols, setCols] = useState(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const cp = urlParams.get('cols');
    if (cp) return Math.max(1, Math.min(9, parseInt(cp, 10) || 2));
    const shared = localStorage.getItem('lightnvr-live-cols');
    if (shared) return Math.max(1, Math.min(9, parseInt(shared, 10) || 2));
    const legacy = localStorage.getItem(`lightnvr-${storagePrefix}-cols`);
    if (legacy) return Math.max(1, Math.min(9, parseInt(legacy, 10) || 2));
    const oldLayout = localStorage.getItem(`lightnvr-${storagePrefix}-layout`);
    if (oldLayout) return legacyLayoutToColsRows(oldLayout)[0];
    return 2; // placeholder until autoGrid resolves
  });
  const [rows, setRows] = useState(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const rp = urlParams.get('rows');
    if (rp) return Math.max(1, Math.min(9, parseInt(rp, 10) || 2));
    const shared = localStorage.getItem('lightnvr-live-rows');
    if (shared) return Math.max(1, Math.min(9, parseInt(shared, 10) || 2));
    const legacy = localStorage.getItem(`lightnvr-${storagePrefix}-rows`);
    if (legacy) return Math.max(1, Math.min(9, parseInt(legacy, 10) || 2));
    const oldLayout = localStorage.getItem(`lightnvr-${storagePrefix}-layout`);
    if (oldLayout) return legacyLayoutToColsRows(oldLayout)[1];
    return 2; // placeholder until autoGrid resolves
  });

  // Total streams per page — derived immediately so URL-sync useEffect can reference
  // isSingleStream in its dependency array without TDZ issues.
  const maxStreams = cols * rows;
  // A few cameras of the open tab looked at together: { tabKey, tiles, isArranged }.
  // Never saved; the layout waits behind it, unchanged (see showOnly).
  // isArranged: the user moved or resized them, so they keep their places.
  const [fewView, setFewView] = useState(null);
  const fewTiles = workspaceStarted && fewView?.tabKey === activeTabKey ? fewView.tiles : null;
  const fewTilesRef = useRef(fewTiles);
  fewTilesRef.current = fewTiles;
  const sceneTiles = fewTiles || workspaceTiles;
  // The scene is as big as its tiles; during a drag also as the preview needs
  const shownArea = dragScene?.area || sceneArea(sceneTiles);
  const workspaceGridCols = workspaceStarted ? Math.min(SCENE_MAX_SIDE, shownArea.x1 - shownArea.x0) : cols;
  const workspaceGridRows = workspaceStarted ? Math.min(SCENE_MAX_SIDE, shownArea.y1 - shownArea.y0) : rows;
  const gridDimsRef = useRef({ cols: workspaceGridCols, rows: workspaceGridRows });
  gridDimsRef.current = { cols: workspaceGridCols, rows: workspaceGridRows };

  // Clamp cols×rows to MAX_GRID_CELLS — guards against stale URL params or
  // localStorage values written before the 64-stream cap was enforced.
  useEffect(() => {
    if (cols * rows > MAX_GRID_CELLS) {
      setRows(Math.max(1, Math.floor(MAX_GRID_CELLS / cols)));
    }
  }, [cols, rows]);

  // True when we're in single-stream mode
  const isSingleStream = maxStreams === 1;

  // Initialize selectedStream from URL or sessionStorage if available
  const [selectedStream, setSelectedStream] = useState(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const streamParam = urlParams.get('stream');
    if (streamParam) {
      return streamParam;
    }
    // Check sessionStorage as a backup
    const storedStream = sessionStorage.getItem(`${storagePrefix}_selected_stream`);
    return storedStream || '';
  });

  // Initialize currentPage from URL or sessionStorage if available (URL uses 1-based indexing, internal state uses 0-based)
  const [currentPage, setCurrentPage] = useState(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const pageParam = urlParams.get('page');
    if (pageParam) {
      // Convert from 1-based (URL) to 0-based (internal)
      return Math.max(0, parseInt(pageParam, 10) - 1);
    }
    // Check sessionStorage as a backup
    const storedPage = sessionStorage.getItem(`${storagePrefix}_current_page`);
    if (storedPage) {
      // Convert from 1-based (stored) to 0-based (internal)
      return Math.max(0, parseInt(storedPage, 10) - 1);
    }
    return 0;
  });

  // Check if go2rtc is enabled (for showing mode toggle)
  useEffect(() => {
    const checkGo2rtcMode = async () => {
      try {
        const go2rtcEnabled = await isGo2rtcEnabled();
        console.log(`[${logLabel}View] go2rtc enabled: ${go2rtcEnabled}`);
        setGo2rtcAvailable(go2rtcEnabled);
        // If user requested MSE via URL but go2rtc is not enabled, fall back to HLS
        if (!isWebRTC && useMSE && !go2rtcEnabled) {
          console.log('[LiveView] MSE requested but go2rtc not enabled, falling back to HLS');
          setUseMSE(false);
        }
      } catch (error) {
        console.error(`[${logLabel}View] Error checking go2rtc status:`, error);
        setGo2rtcAvailable(false);
        if (!isWebRTC) setUseMSE(false);
      }
    };
    checkGo2rtcMode();
  }, [isWebRTC, logLabel, useMSE]);

  // Fetch streams using preact-query, and periodically refresh so stream
  // status (Running / Reconnecting / Stopped etc.) stays up-to-date.
  const {
    data: streamsData,
    isLoading: isLoadingStreams,
    error: streamsError
  } = useQuery(
    'streams',
    '/api/streams',
    {
      timeout: 15000, // 15 second timeout
      retries: 2,     // Retry twice
      retryDelay: 1000 // 1 second between retries
    },
    isWebRTC ? {} : {
      refetchInterval: 30000 // Re-poll stream list (and status) every 30 s
    }
  );

  const {
    data: locationCatalog = { buildings: [] }
  } = useQuery(
    ['locations'],
    '/api/locations',
    {
      timeout: 10000,
      retries: 1,
      retryDelay: 1000
    }
  );

  const {
    data: liveLayoutsData = { layouts: [] },
    isSuccess: liveLayoutsLoaded,
    isError: liveLayoutsFailed,
  } = useQuery(
    ['live-layouts'],
    '/api/live-layouts',
    {
      headers: getAuthHeaders(),
      timeout: 10000,
      retries: 1,
      retryDelay: 1000
    },
    {
      refetchInterval: 30000
    }
  );

  // Per-camera display settings (forced picture shape)
  const { data: cameraDisplayData } = useQuery(
    ['camera-display'],
    '/api/camera-display',
    {
      timeout: 10000,
      retries: 1,
      retryDelay: 1000
    },
    {
      refetchInterval: 60000
    }
  );
  const cameraDisplay = cameraDisplayData?.cameras || {};

  // Most cameras one layout may hold (Settings > Web Interface; Nx Witness default 64)
  const { data: liveSettingsData } = useQuery(
    ['settings'],
    '/api/settings',
    {
      timeout: 10000,
      retries: 1,
      retryDelay: 1000
    }
  );
  const layoutMaxItems = Math.max(1, Number(liveSettingsData?.live_layout_max_items) || 64);
  const layoutMaxItemsRef = useRef(layoutMaxItems);
  layoutMaxItemsRef.current = layoutMaxItems;
  useEffect(() => {
    let cancelled = false;
    validateSession().then((session) => {
      if (!cancelled) {
        setIsAdminUser(session?.role === 'admin');
        setCurrentUsername(session?.username || '');
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const showLayoutFullMessage = () => showStatusMessage(
    `A layout can hold at most ${layoutMaxItemsRef.current} cameras. An admin can change this in Settings (Cameras per layout).`,
    'error',
    6000
  );

  const setTileItemQuality = useCallback((tileInstanceId, cameraName, quality) => {
    const nextQuality = normalizeItemQuality(quality);
    if (tileInstanceId) {
      const withQuality = (tiles) => tiles.map((tile) => (
        tile.instanceId === tileInstanceId ? { ...tile, quality: nextQuality } : tile
      ));
      if (fewTilesRef.current) setFewView((view) => view && { ...view, tiles: withQuality(view.tiles) });
      else setWorkspaceTiles(withQuality);
      return;
    }
    setClassicItemQuality((previous) => {
      const next = { ...previous, [cameraName]: nextQuality };
      try {
        localStorage.setItem('lightnvr-live-item-quality', JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const handleVideoDimensions = useCallback((cameraName, width, height) => {
    if (!cameraName || !(width > 0) || !(height > 0)) return;
    setLargestPictures((previous) => {
      const largest = previous[cameraName];
      return largest && largest.width * largest.height >= width * height
        ? previous : { ...previous, [cameraName]: { width, height } };
    });
  }, []);

  // Update loading state based on streams query status
  useEffect(() => {
    setIsLoading(isLoadingStreams);
  }, [isLoadingStreams]);

  // Process streams data when it's loaded
  useEffect(() => {
    if (streamsData && Array.isArray(streamsData)) {
      // Process the streams data
      const processStreams = async () => {
        try {
          const filteredStreams = await filterStreamsForLiveView(streamsData);

          if (filteredStreams.length > 0) {
            setFootageCameras(filteredStreams);
            setStreams(filteredStreams);

            // Auto-size the grid to fit the stream count when no preference is stored
            if (autoGrid) {
              const [optCols, optRows] = computeOptimalGrid(filteredStreams.length);
              setCols(optCols);
              setRows(optRows);
              setAutoGrid(false);
            }

            if (!selectedStream || !filteredStreams.some(stream => stream.name === selectedStream)) {
              // Otherwise use the first stream if selectedStream is not set or invalid
              setSelectedStream(filteredStreams[0].name);
            }
          } else {
            console.warn(`No streams available for ${logLabel} view after filtering`);
          }
        } catch (error) {
          console.error('Error processing streams:', error);
          showStatusMessage(t('live.errorProcessingStreams', { message: error.message }));
        }
      };

      processStreams();
    }
    // Note: We intentionally only re-run when streamsData changes
    // selectedStream is read but we don't want to trigger refetch when it changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamsData, autoGrid, activeLayoutId]);

  // Sync layout/page/stream to URL — only meaningful once streams are loaded.
  useEffect(() => {
    if (streams.length === 0) return;

    const url = new URL(window.location);

    // Page (1-based in URL, omit on first page)
    if (currentPage === 0) url.searchParams.delete('page');
    else url.searchParams.set('page', currentPage + 1);

    // cols/rows — omit from URL when at the default (2×2)
    if (cols !== 2 || rows !== 2) {
      url.searchParams.set('cols', cols);
      url.searchParams.set('rows', rows);
    } else {
      url.searchParams.delete('cols');
      url.searchParams.delete('rows');
    }
    url.searchParams.delete('layout'); // remove legacy param
    url.searchParams.delete('camera'); // no longer used

    if (activeLayoutId) {
      url.searchParams.set('layout', activeLayoutId);
      url.searchParams.delete('stream');
    } else {
      url.searchParams.delete('layout');
      // ?stream= only opens a camera once (see below); keeping it would open it again on every reload
      url.searchParams.delete('stream');
    }

    window.history.replaceState({}, '', url);

    // Persist to storage
    if (currentPage > 0) sessionStorage.setItem(`${storagePrefix}_current_page`, (currentPage + 1).toString());
    else sessionStorage.removeItem(`${storagePrefix}_current_page`);
    localStorage.setItem('lightnvr-live-cols', String(cols));
    localStorage.setItem('lightnvr-live-rows', String(rows));
    // Clean up old per-view keys so reads don't fall back to stale values
    localStorage.removeItem(`lightnvr-${storagePrefix}-cols`);
    localStorage.removeItem(`lightnvr-${storagePrefix}-rows`);
    localStorage.removeItem(`lightnvr-${storagePrefix}-layout`);
    sessionStorage.removeItem(`${storagePrefix}_selected_stream`);
  }, [activeLayoutId, currentPage, cols, rows, isSingleStream, selectedStream, streams.length]);

  // Sync UI preference controls (group, labels, controls) to URL and localStorage.
  // Runs independently of streams-loaded state so the URL is always accurate.
  useEffect(() => {
    const url = new URL(window.location);

    if (tagFilter) url.searchParams.set('tag', tagFilter);
    else url.searchParams.delete('tag');

    // Omit params when at their defaults (true) to keep URL clean
    if (!showControls) url.searchParams.set('controls', '0');
    else url.searchParams.delete('controls');

    window.history.replaceState({}, '', url);

    // Persist to localStorage for sessions without URL
    if (tagFilter) localStorage.setItem(`lightnvr-${storagePrefix}-tag-filter`, tagFilter);
    else localStorage.removeItem(`lightnvr-${storagePrefix}-tag-filter`);
    localStorage.setItem('lightnvr-show-controls', String(showControls));
    localStorage.setItem('lightnvr-show-detections', String(showDetections));
  }, [tagFilter, showControls, showDetections, storagePrefix]);

  const filterStreamsForLiveView = async (sourceStreams) => {
    try {
      if (!sourceStreams || !Array.isArray(sourceStreams)) {
        console.warn('No streams data provided to filter');
        return [];
      }

      const filteredStreams = sourceStreams.filter(stream => {
        if (stream.is_deleted) {
          console.log(`Stream ${stream.name} is soft deleted, filtering out`);
          return false;
        }
        if (!stream.enabled) {
          console.log(`Stream ${stream.name} is administratively disabled, filtering out`);
          return false;
        }
        if (!stream.streaming_enabled) {
          console.log(`Stream ${stream.name} is not configured for streaming, filtering out`);
          return false;
        }
        return true;
      });

      console.log(`Filtered streams for ${logLabel} view:`, filteredStreams);
      return filteredStreams;
    } catch (error) {
      console.error(`Error filtering streams for ${logLabel} view:`, error);
      showStatusMessage(t('live.errorProcessingStreams', { message: error.message }));
      return [];
    }
  };

  const streamByName = useMemo(() => (
    new Map(streams.map((stream) => [stream.name, stream]))
  ), [streams]);
  const liveLayouts = useMemo(() => normalizeLiveLayouts(liveLayoutsData), [liveLayoutsData]);
  const activeLayout = useMemo(() => (
    activeLayoutId
      ? liveLayouts.layouts.find((layout) => layout.id === activeLayoutId) || null
      : null
  ), [activeLayoutId, liveLayouts]);
  // Shared with me by someone else: read-only. Locked by its owner: no editing until unlocked.
  const isSharedLayout = Boolean(activeLayout?.sharedWithMe);
  const isLockedLayout = Boolean(activeLayout?.locked);
  // Layouts can be changed any time (changes are a draft until saved), except
  // a locked layout, or one shared by someone else
  const workspaceLocked = Boolean(activeLayoutId) && (isSharedLayout || isLockedLayout);
  workspaceLockedRef.current = workspaceLocked;
  const lockedReasonRef = useRef('');
  lockedReasonRef.current = isSharedLayout
    ? 'This layout is shared with you (view only). Use Save a copy in the layout list to make your own.'
    : 'This layout is locked. Unlock it to make changes.';
  const showLockedLayoutMessage = () => showStatusMessage(lockedReasonRef.current, 'error', 5000);

  const saveLiveLayouts = useCallback(async (nextLayouts, previousLayouts = liveLayouts) => {
    const normalized = normalizeLiveLayouts(nextLayouts);
    queryClient.setQueryData(['live-layouts'], normalized);

    try {
      const saved = await fetchJSON('/api/live-layouts', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders(),
        },
        body: JSON.stringify(normalized),
        timeout: 10000,
        retries: 1,
        retryDelay: 1000,
      });
      const savedLayouts = normalizeLiveLayouts(saved);
      queryClient.setQueryData(['live-layouts'], savedLayouts);
      return savedLayouts;
    } catch (error) {
      queryClient.setQueryData(['live-layouts'], previousLayouts);
      showStatusMessage(error.message || 'Failed to save layouts', 'error', 8000);
      throw error;
    }
  }, [liveLayouts]);

  useEffect(() => {
    if (!activeLayoutId) {
      localStorage.removeItem(`lightnvr-${storagePrefix}-last-layout`);
      return;
    }
    localStorage.setItem(`lightnvr-${storagePrefix}-last-layout`, activeLayoutId);
  }, [activeLayoutId, storagePrefix]);

  useEffect(() => {
    if (!activeLayoutId || isLoadingStreams || liveLayouts.layouts.length === 0) return;
    if (activeLayout) return;
    setActiveLayoutId('');
    setHydratedLayoutId('');
    setSavedPayloadKey('');
  }, [activeLayout, activeLayoutId, isLoadingStreams, liveLayouts.layouts.length]);

  // A saved layout as Live View shows it, and what "no changes" looks like for it
  const savedLayoutView = (layout) => {
    const rawTiles = layout.tiles
      .filter((tile) => streamByName.has(tile.camera))
      .map((tile, index) => createWorkspaceTile(tile.camera, {
        ...tile,
        id: tile.id || `tile-${index + 1}`,
      }));
    // Layouts saved before the scene used whole cells are converted on open
    const placed = layout.units === 'cells' ? normalizeSceneOrigin(rawTiles) : convertLegacyAreasToCells(rawTiles);
    // Older layouts may have empty places (from the 2x2, 3x3... presets): close them up
    const tiles = layout.slots?.length > 0 ? refitScene(placed, sceneContext) : placed;
    const cellAspect = layout.cellAspect || 'auto';
    const cellSpacing = layout.cellSpacing || 'medium';
    return { tiles, cellAspect, cellSpacing, baseline: layoutPayloadKey(layout.id, cellAspect, cellSpacing, tiles) };
  };

  useEffect(() => {
    if (!activeLayoutId || !activeLayout || streams.length === 0 || hydratedLayoutId === activeLayoutId) return;

    const { tiles: areas, baseline } = savedLayoutView(activeLayout);
    setWorkspaceTiles(areas);
    setWorkspaceStarted(true);
    setWorkspaceAutoGrid(areas.length === 0);
    setLayoutCellAspect(activeLayout.cellAspect || 'auto');
    setLayoutCellSpacing(activeLayout.cellSpacing || 'medium');
    setCurrentPage(0);

    setSavedPayloadKey(baseline);
    setHydratedLayoutId(activeLayoutId);
  }, [activeLayout, activeLayoutId, hydratedLayoutId, streamByName, streams.length]);

  // ---- Layout tabs ---------------------------------------------------------
  // The open tab is what Live View shows; other tabs keep their unsaved changes
  // (draft) until they are opened again. Nothing is saved until the user saves.
  const activeLayoutPayloadKey = useMemo(() => (
    layoutPayloadKey(activeLayoutId, layoutCellAspect, layoutCellSpacing, workspaceTiles)
  ), [activeLayoutId, layoutCellAspect, layoutCellSpacing, workspaceTiles]);
  const isActiveDraft = activeLayoutId
    ? hydratedLayoutId === activeLayoutId && Boolean(savedPayloadKey) && activeLayoutPayloadKey !== savedPayloadKey
    : workspaceTiles.length > 0;
  const activeTabIndex = layoutTabs.findIndex((tab) => tab.key === activeTabKey);
  const activeTab = layoutTabs[activeTabIndex] || null;
  const viewHasCameras = workspaceTiles.some((tile) => tile.cameraId);

  // Unsaved changes of the open tab, as kept in its tab
  const currentTabDraft = () => (isActiveDraft ? {
    tiles: workspaceTiles,
    cellAspect: layoutCellAspect,
    cellSpacing: layoutCellSpacing,
    autoGrid: workspaceAutoGrid,
    baseline: activeLayoutId ? savedPayloadKey : '',
  } : null);

  const tabStateRef = useRef({});
  tabStateRef.current = {
    layoutTabs,
    activeTabKey,
    activeLayoutId,
    isDraft: isActiveDraft,
    draft: currentTabDraft,
    keptAliveTabs,
    view: {
      layoutId: activeLayoutId || '',
      tiles: workspaceTiles,
      cellAspect: layoutCellAspect,
      cellSpacing: layoutCellSpacing,
      autoGrid: workspaceAutoGrid,
      baseline: savedPayloadKey,
      hydratedLayoutId,
    },
  };

  // The open tab joins the tabs kept alive (most recent first, within the limits)
  function keptAliveWithActiveTab() {
    const state = tabStateRef.current;
    let next = state.keptAliveTabs.filter((entry) => entry.tabKey !== state.activeTabKey);
    const cameraCount = state.view.tiles.filter((tile) => tile.cameraId).length;
    if (state.activeTabKey && cameraCount > 0) {
      next = [{ tabKey: state.activeTabKey, cameraCount, view: state.view }, ...next];
    }
    const limited = [];
    let cameras = 0;
    next.forEach((entry) => {
      if (limited.length >= MAX_KEPT_ALIVE_TABS || cameras + entry.cameraCount > MAX_KEPT_ALIVE_CAMERAS) return;
      limited.push(entry);
      cameras += entry.cameraCount;
    });
    return limited;
  }

  // The open tab with its latest changes, ready to be put away
  function tabsWithCurrentDraft() {
    const state = tabStateRef.current;
    return state.layoutTabs.map((tab) => (
      tab.key === state.activeTabKey
        ? { ...tab, layoutId: state.activeLayoutId || '', draft: state.draft() }
        : tab
    ));
  }

  // Show a tab: its draft if it has one, otherwise the saved layout
  function showTabContents(tab, keptView = null) {
    setSelectedTileIds([]);
    setTileContextMenu(null);
    setCurrentPage(0);
    setWorkspaceStarted(true);
    captureTileRects();
    if (keptView) {
      // Exactly as it was left: the same tiles, so their video keeps playing
      setActiveLayoutId(keptView.layoutId || '');
      setWorkspaceTiles(keptView.tiles);
      setLayoutCellAspect(keptView.cellAspect || 'auto');
      setLayoutCellSpacing(keptView.cellSpacing || 'medium');
      setWorkspaceAutoGrid(Boolean(keptView.autoGrid));
      setSavedPayloadKey(keptView.baseline || '');
      setHydratedLayoutId(keptView.hydratedLayoutId || '');
    } else if (tab.draft) {
      setActiveLayoutId(tab.layoutId || '');
      setWorkspaceTiles(tab.draft.tiles || []);
      setLayoutCellAspect(tab.draft.cellAspect || 'auto');
      setLayoutCellSpacing(tab.draft.cellSpacing || 'medium');
      setWorkspaceAutoGrid(Boolean(tab.draft.autoGrid));
      setSavedPayloadKey(tab.draft.baseline || '');
      setHydratedLayoutId(tab.layoutId || '');
    } else if (tab.layoutId) {
      setActiveLayoutId(tab.layoutId);
      setWorkspaceTiles([]);
      setSavedPayloadKey('');
      // Loads the saved layout
      setHydratedLayoutId('');
    } else {
      setActiveLayoutId('');
      setWorkspaceTiles([]);
      setLayoutCellAspect('auto');
      setLayoutCellSpacing('medium');
      setWorkspaceAutoGrid(true);
      setSavedPayloadKey('');
      setHydratedLayoutId('');
    }
  }

  function switchToLayoutTab(key, tabs = null, { fresh = false } = {}) {
    const state = tabStateRef.current;
    const nextTabs = dropEmptyViews(tabs || tabsWithCurrentDraft(), key);
    const target = nextTabs.find((tab) => tab.key === key);
    if (!target) return;
    setLayoutTabs(nextTabs);
    if (key === state.activeTabKey && !tabs) return;
    let keptView = null;
    if (key !== state.activeTabKey) {
      // A tab being closed is not kept alive
      const leavingTabStays = nextTabs.some((tab) => tab.key === state.activeTabKey);
      const kept = leavingTabStays
        ? keptAliveWithActiveTab()
        : state.keptAliveTabs.filter((entry) => entry.tabKey !== state.activeTabKey);
      keptView = (!fresh && kept.find((entry) => entry.tabKey === key)?.view) || null;
      // A kept view of a saved layout is only used if it still matches the tab
      if (keptView && (keptView.layoutId || '') !== (target.layoutId || '')) keptView = null;
      setKeptAliveTabs(kept.filter((entry) => entry.tabKey !== key));
    } else {
      setKeptAliveTabs((entries) => entries.filter((entry) => entry.tabKey !== key));
    }
    setActiveTabKey(key);
    showTabContents(target, keptView);
  }

  // Cameras added to what a tab shows; those it already shows are not added twice
  function withCameras(draft, names) {
    let tiles = draft.tiles || [];
    const missing = names.filter((name) => !tiles.some((tile) => tile.cameraId === name));
    const room = layoutMaxItemsRef.current - tiles.length;
    if (missing.length > room) showLayoutFullMessage();
    missing.slice(0, Math.max(0, room)).forEach((name) => {
      const span = cameraSpanRef.current(name, tiles);
      const tile = createWorkspaceTile(name, { w: span.w, h: span.h });
      tiles = addTileToScene(tiles, tile, Boolean(draft.autoGrid));
    });
    return { ...draft, tiles };
  }

  // Put cameras on screen: on the view that is open, or on the layout given.
  // A layout only changes on disk when the user saves it.
  function openCameras(cameraNames, layoutId = '') {
    const names = [...new Set((cameraNames || []).map((name) => String(name || '').trim()))]
      .filter((name) => streamByName.has(name));
    if (names.length === 0) {
      showStatusMessage('This camera cannot be shown in Live View: it is disabled or no longer exists', 'error', 5000);
      return;
    }
    if (fewTilesRef.current && !layoutId) {
      addToFew(names);
      return;
    }
    const state = tabStateRef.current;
    if (!tabsReady) earlyCamerasRef.current.push(...names);

    const onScreen = !layoutId || layoutId === state.activeLayoutId;
    const missing = names.filter((name) => !state.view.tiles.some((tile) => tile.cameraId === name));
    if (onScreen && (missing.length === 0 || !workspaceLockedRef.current)) {
      missing.forEach((name) => addWorkspaceTile(name));
      // Adding is done, so nothing stays selected. Nothing to add: show where they are
      setSelectedTileIds(missing.length > 0 || layoutId ? [] : state.view.tiles
        .filter((tile) => names.includes(tile.cameraId))
        .map((tile) => tile.instanceId));
      return;
    }

    let tabs = tabsWithCurrentDraft();
    let tab;
    if (layoutId) {
      const layout = liveLayouts.layouts.find((candidate) => candidate.id === layoutId);
      if (!layout || layout.sharedWithMe || layout.locked) return;
      tab = tabs.find((candidate) => candidate.layoutId === layoutId);
      if (!tab) {
        tab = createLayoutTab(layoutId, tabs);
        tabs = [...tabs, tab];
      }
      const saved = savedLayoutView(layout);
      tab = { ...tab, draft: withCameras(tab.draft || { ...saved, autoGrid: saved.tiles.length === 0 }, names) };
    } else {
      // The layout on screen cannot be changed (locked or shared): use a new view
      tab = tabs.find((candidate) => !candidate.layoutId);
      if (!tab) {
        tab = createLayoutTab('', tabs);
        tabs = [...tabs, tab];
      }
      showStatusMessage(`This layout cannot be changed, so the camera${names.length > 1 ? 's' : ''} opened in "${tab.title}"`);
      tab = {
        ...tab,
        draft: withCameras(tab.draft || { tiles: [], cellAspect: 'auto', cellSpacing: 'medium', autoGrid: true, baseline: '' }, names),
      };
    }
    switchToLayoutTab(tab.key, tabs.map((candidate) => (candidate.key === tab.key ? tab : candidate)), { fresh: true });
  }
  const openCamerasRef = useRef(null);
  openCamerasRef.current = openCameras;

  // A saved layout opens in a tab. Unless it is to be kept, the next layout
  // opened takes the place of that tab.
  function openLayoutInTab(layoutId, keep = false) {
    const { tabs, key } = openLayoutTab(tabsWithCurrentDraft(), layoutId, { keep });
    // On screen already: nothing to load again
    if (key === tabStateRef.current.activeTabKey) setLayoutTabs(tabs);
    else switchToLayoutTab(key, tabs);
  }

  // A new view: the one that is open or has cameras, or an empty one
  function showNewView({ empty = false } = {}) {
    const tabs = tabsWithCurrentDraft();
    const found = tabs.find((tab) => !tab.layoutId && !(empty && tab.draft));
    if (found) {
      if (found.key !== tabStateRef.current.activeTabKey) switchToLayoutTab(found.key, tabs);
      return;
    }
    const tab = createLayoutTab('', tabs);
    switchToLayoutTab(tab.key, [...tabs, tab]);
  }

  function closeLayoutTab(key, { force = false } = {}) {
    const tabs = tabsWithCurrentDraft();
    const closing = tabs.find((tab) => tab.key === key);
    if (!closing) return;
    if (!force && closing.draft) {
      // Unsaved changes: ask first (Save / Don't Save / Cancel)
      if (key !== tabStateRef.current.activeTabKey) switchToLayoutTab(key, tabs);
      setCloseTabPrompt({ key });
      return;
    }
    setKeptAliveTabs((entries) => entries.filter((entry) => entry.tabKey !== key));
    const nextActive = tabKeyAfterClose(tabs, key, tabStateRef.current.activeTabKey);
    const remaining = tabs.filter((tab) => tab.key !== key);
    if (remaining.length === 0) remaining.push(createLayoutTab());
    const nextKey = remaining.some((tab) => tab.key === nextActive) ? nextActive : remaining[0].key;
    if (nextKey === tabStateRef.current.activeTabKey) {
      setLayoutTabs(remaining);
    } else {
      switchToLayoutTab(nextKey, remaining);
    }
  }

  function discardActiveTabChanges() {
    const state = tabStateRef.current;
    const tabs = state.layoutTabs.map((tab) => (
      tab.key === state.activeTabKey ? { ...tab, layoutId: state.activeLayoutId || '', draft: null } : tab
    ));
    const tab = tabs.find((candidate) => candidate.key === state.activeTabKey);
    setLayoutTabs(tabs);
    if (tab) showTabContents(tab);
  }

  // Open tabs come back from this browser once we know who is signed in
  useEffect(() => {
    if (tabsReady || currentUsername === null || !liveLayoutsLoaded) return;
    const layoutIds = liveLayouts.layouts.map((layout) => layout.id);
    const stored = loadLayoutTabs(currentUsername);
    const restored = startingTabs(reconcileTabsWithLayouts(stored?.tabs || [], layoutIds), stored?.activeKey);
    let { tabs } = restored;
    // The address as it was when the page opened (it is tidied up while loading)
    const urlParams = new URLSearchParams(initialSearchRef.current);
    const urlLayout = urlParams.get('layout') || '';
    const wantsNewView = urlLayout === 'workspace' || urlLayout === 'none' ||
      (!urlLayout && urlParams.has('stream')) || earlyCamerasRef.current.length > 0;
    const wantedLayoutId = !wantsNewView && layoutIds.includes(activeLayoutId) ? activeLayoutId : '';
    let active = tabs.find((tab) => tab.key === restored.activeKey);
    if (wantsNewView && active.layoutId) {
      active = tabs.find((tab) => !tab.layoutId);
      if (!active) {
        active = createLayoutTab('', tabs);
        tabs = [...tabs, active];
      }
    }
    if (wantedLayoutId) {
      active = tabs.find((tab) => tab.layoutId === wantedLayoutId);
      if (!active) {
        active = createLayoutTab(wantedLayoutId, tabs);
        tabs = [...tabs, active];
      }
    }
    if (earlyCamerasRef.current.length > 0) {
      const empty = { tiles: [], cellAspect: 'auto', cellSpacing: 'medium', autoGrid: true, baseline: '' };
      active = { ...active, draft: withCameras(active.draft || empty, earlyCamerasRef.current) };
      tabs = tabs.map((tab) => (tab.key === active.key ? active : tab));
      earlyCamerasRef.current = [];
    }
    tabs = dropEmptyViews(tabs, active.key);
    // Show the tab unless Live View already shows exactly that saved layout
    const mustShow = active.draft || !active.layoutId || active.layoutId !== activeLayoutId;
    if (!mustShow) {
      // Keep the cameras already on screen: the tab takes the current key
      const currentKey = activeTabKey;
      tabs = tabs.map((tab) => (tab.key === active.key ? { ...tab, key: currentKey } : tab));
      active = { ...active, key: currentKey };
    }
    setLayoutTabs(tabs);
    setActiveTabKey(active.key);
    if (mustShow) showTabContents(active);
    setTabsReady(true);
  }, [currentUsername, liveLayoutsLoaded, liveLayouts, tabsReady]);

  // Changing a layout keeps its tab
  useEffect(() => {
    if (tabsReady && isActiveDraft) setLayoutTabs((tabs) => (tabs.some((tab) => tab.key === activeTabKey && tab.temporary) ? keepTab(tabs, activeTabKey) : tabs));
  }, [activeTabKey, isActiveDraft, tabsReady]);

  // Keep the open tab pointing at the layout it shows (e.g. after Save As)
  useEffect(() => {
    if (!tabsReady) return;
    setLayoutTabs((tabs) => {
      let changed = false;
      const next = tabs.map((tab) => {
        if (tab.key !== activeTabKey || (tab.layoutId || '') === (activeLayoutId || '')) return tab;
        changed = true;
        return { ...tab, temporary: false, layoutId: activeLayoutId || '', title: activeLayoutId ? '' : (tab.title || nextNewViewTitle(tabs)) };
      });
      return changed ? next : tabs;
    });
  }, [activeLayoutId, activeTabKey, tabsReady]);

  // Layouts deleted elsewhere (or no longer shared) lose their tabs
  useEffect(() => {
    if (!tabsReady || !liveLayoutsLoaded) return;
    const layoutIds = liveLayouts.layouts.map((layout) => layout.id);
    const tabs = tabsWithCurrentDraft();
    const next = reconcileTabsWithLayouts(tabs, layoutIds);
    if (next.length === tabs.length && next.every((tab, index) => tab.layoutId === tabs[index].layoutId)) return;
    setKeptAliveTabs((entries) => entries.filter((entry) => next.some((tab) => tab.key === entry.tabKey && tab.layoutId === entry.view.layoutId)));
    const activeStill = next.find((tab) => tab.key === activeTabKey);
    if (activeStill) {
      setLayoutTabs(next);
      if ((activeStill.layoutId || '') !== (activeLayoutId || '')) showTabContents(activeStill);
    } else {
      if (next.length === 0) next.push(createLayoutTab());
      switchToLayoutTab(next[0].key, next);
    }
  }, [liveLayouts, liveLayoutsLoaded, tabsReady]);

  // Tabs and drafts are kept in this browser (they survive a reload)
  useEffect(() => {
    if (!tabsReady || currentUsername === null) return undefined;
    const timeoutId = window.setTimeout(() => {
      saveLayoutTabs(currentUsername, tabsWithCurrentDraft(), activeTabKey);
    }, 250);
    return () => window.clearTimeout(timeoutId);
  }, [activeLayoutPayloadKey, activeTabKey, currentUsername, isActiveDraft, layoutTabs, savedPayloadKey, tabsReady, workspaceAutoGrid]);

  // Ctrl+S saves the open layout
  useEffect(() => {
    const handleKeyDown = (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 's') return;
      event.preventDefault();
      saveActiveTabRef.current?.();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);
  const saveActiveTabRef = useRef(null);

  // One camera expanded over the whole view. Any change to which cameras are on
  // the layout, or another tab, shows them all again.
  const [expandedKey, setExpandedKey] = useState(null);
  const expandedTile = sceneTiles.length > 1
    ? sceneTiles.find((tile) => `${activeTabKey}|${tile.instanceId}` === expandedKey) || null
    : null;
  const expandedTileRef = useRef(expandedTile);
  expandedTileRef.current = expandedTile;
  const expandFromRef = useRef(null);
  const scrollBeforeRef = useRef(0);
  const expandTile = useCallback((instanceId) => {
    const current = expandedTileRef.current?.instanceId;
    if (!current && !instanceId) return;
    const moving = instanceId || current;
    // From one camera to the next there is nothing to grow from: they cross-fade
    const frame = !(current && instanceId)
      && workspaceGridRef.current?.querySelector(`[data-tile-id="${CSS.escape(moving)}"] .live-tile-frame`);
    expandFromRef.current = frame ? { frame, rect: frame.getBoundingClientRect() } : null;
    if (!current) scrollBeforeRef.current = window.scrollY;
    if (instanceId) setSelectedTileIds([instanceId]);
    setExpandedKey(instanceId ? `${activeTabKey}|${instanceId}` : null);
  }, [activeTabKey]);
  const closedLargeAtRef = useRef(-Infinity);
  const expandTileRef = useRef(expandTile);
  expandTileRef.current = expandTile;
  const shownCameraIds = workspaceTiles.map((tile) => tile.instanceId).sort().join('|');
  // A few cameras can be moved and joined by others also when the layout is locked
  const isViewLocked = workspaceLocked && !fewTiles;
  const isAddingCamera = draggedCameras.length > 0 && !isViewLocked;
  const shownBeforeRef = useRef('');
  useLayoutEffect(() => {
    const shown = `${activeTabKey}|${shownCameraIds}`;
    const isOtherLayout = shownBeforeRef.current !== shown;
    if (isAddingCamera || isOtherLayout) expandTileRef.current(null);
    if (isOtherLayout) setFewView(null);
    shownBeforeRef.current = shown;
  }, [activeTabKey, isAddingCamera, shownCameraIds]);

  const captureTileRects = useCallback(() => {
    const grid = workspaceGridRef.current;
    if (!grid) return;
    const rects = {};
    grid.querySelectorAll('[data-tile-id]').forEach((element) => {
      rects[element.dataset.tileId] = element.getBoundingClientRect();
    });
    // Out of sight: they have no place to come from
    grid.querySelectorAll('[data-waiting-tile]').forEach((element) => { rects[element.dataset.waitingTile] = null; });
    flipFromRef.current = rects;
  }, []);

  // Looking at a few cameras of the layout. Esc goes back one step: from one
  // camera to the few, from the few to the layout.
  const showFew = (tiles) => {
    const cellAspect = parseAspectRatio(layoutCellAspect) || getCameraAspectRef.current(tiles[0].cameraId) || sceneContext.cellAspect;
    const view = sceneViewportRef.current?.getBoundingClientRect();
    captureTileRects();
    setFewView({
      tabKey: activeTabKey,
      tiles: arrangeFewTiles(
        tiles.map((tile) => ({ ...tile, ...spanForAspect(getCameraAspectRef.current(tile.cameraId), cellAspect) })),
        { cellAspect, viewportAspect: view?.height > 0 ? view.width / view.height : sceneContext.viewportAspect },
      ),
    });
  };
  // Selected again once the layout is back (Esc also clears the selection of the list)
  const selectAfterFewRef = useRef(null);
  const showWholeLayout = () => {
    if (fewTilesRef.current) {
      captureTileRects();
      selectAfterFewRef.current = fewTilesRef.current.map((tile) => tile.instanceId)
        .filter((id) => workspaceTiles.some((tile) => tile.instanceId === id));
      setExpandedKey(null);
      setFewView(null);
    } else {
      expandTile(null);
    }
  };
  useEffect(() => {
    if (fewView || !selectAfterFewRef.current) return;
    setSelectedTileIds(selectAfterFewRef.current);
    selectAfterFewRef.current = null;
  }, [fewView]);
  const showOnly = (tiles) => {
    if (tiles.length === 0) return;
    setTileContextMenu(null);
    setDisplayMenuOpen(false);
    if (tiles.length === 1) {
      const [{ instanceId }] = tiles;
      if (!sceneTiles.some((tile) => tile.instanceId === instanceId)) setFewView(null);
      expandTile(instanceId);
      return;
    }
    if (tiles.length === workspaceTiles.length && tiles.every((tile) => workspaceTiles.some(({ instanceId }) => instanceId === tile.instanceId))) {
      showWholeLayout();
      return;
    }
    setExpandedKey(null);
    setSelectedTileIds([]);
    showFew(tiles);
  };
  const showOnlyIds = (ids) => showOnly(inReadingOrder(sceneTiles).filter((tile) => ids.includes(tile.instanceId)));
  // Others joined or left: what the user arranged stays, the rest fits the screen again
  const changeFew = (tiles, added = []) => {
    if (!fewView.isArranged) {
      showFew([...inReadingOrder(tiles), ...added]);
      return;
    }
    captureTileRects();
    const cellAspect = sceneContext.cellAspect;
    setFewView({
      ...fewView,
      tiles: added.reduce(
        (list, tile) => addTileToScene(list, { ...tile, ...spanForAspect(getCameraAspectRef.current(tile.cameraId), cellAspect), shift: 0 }, false),
        added.length > 0 ? tiles : refitScene(tiles, sceneContext),
      ),
    });
  };
  const addToFew = (names) => {
    const isShown = (name) => fewTiles.some((tile) => tile.cameraId === name);
    const missing = names.filter((name) => !isShown(name));
    setExpandedKey(null);
    if (missing.length === 0) {
      setSelectedTileIds(fewTiles.filter((tile) => names.includes(tile.cameraId)).map((tile) => tile.instanceId));
      return;
    }
    const room = Math.max(0, layoutMaxItemsRef.current - fewTiles.length);
    if (missing.length > room) showLayoutFullMessage();
    setSelectedTileIds([]);
    if (room === 0) return;
    changeFew(fewTiles, missing.slice(0, room).map((name) => (
      // On the layout too: the same tile, so its picture is there at once
      workspaceTiles.find((tile) => tile.cameraId === name) || createWorkspaceTile(name)
    )));
  };
  const removeFromFew = (ids) => {
    const rest = fewTiles.filter((tile) => !ids.includes(tile.instanceId));
    if (rest.length === fewTiles.length) return;
    setTileContextMenu(null);
    setSelectedTileIds([]);
    setExpandedKey(null);
    if (rest.length > 0) {
      changeFew(rest);
      return;
    }
    // None left to look at: back to the layout
    captureTileRects();
    setFewView(null);
  };
  // A camera that only joined the few was disabled or deleted
  const isFewOutdated = Boolean(fewTiles) && streamByName.size > 0 && fewTiles.some((tile) => !streamByName.has(tile.cameraId));
  useEffect(() => {
    if (!isFewOutdated) return;
    const rest = fewTiles.filter((tile) => streamByName.has(tile.cameraId));
    if (rest.length > 0) changeFew(rest);
    else setFewView(null);
  }, [isFewOutdated]);
  // Cameras selected in the list that are not on screen; they can't be shown with the others
  const selectedElsewhere = useRef('');
  const [, redrawSelection] = useState(null);
  const canShowSelected = selectedTileIds.length > 1 && !expandedTile && selectedTileIds.length < sceneTiles.length
    && selectedElsewhere.current !== selectedTileIds.join();
  const fewActionsRef = useRef({});
  fewActionsRef.current = { canShowSelected, isFew: Boolean(fewTiles), showOnly, showOnlyIds, showWholeLayout, removeFromFew };

  const getWorkspaceGridPoint = useCallback((event) => {
    const grid = workspaceGridRef.current;
    const { cols: gridCols, rows: gridRows } = gridDimsRef.current;
    if (!grid) return { x: 0, y: 0 };
    const rect = getGridContentRect(grid, sceneZoomRef.current.scale);
    const x = Math.floor(((event.clientX - rect.left) / rect.width) * gridCols);
    const y = Math.floor(((event.clientY - rect.top) / rect.height) * gridRows);
    return {
      x: Math.max(0, Math.min(gridCols - 1, x)),
      y: Math.max(0, Math.min(gridRows - 1, y)),
    };
  }, []);

  // Where cameras dragged over the view would land, in pixels of the view
  const previewCameraDrop = (event) => {
    const viewport = sceneViewportRef.current?.getBoundingClientRect();
    const grid = workspaceGridRef.current;
    const tiles = workspaceTilesRef.current;
    if (!viewport || !grid || tiles.length === 0 || isMobileViewport || fewTiles) {
      setCameraDropPreview({ area: null });
      return;
    }
    const point = getWorkspaceGridPoint(event);
    const span = cameraSpanRef.current(draggedCameras[0], tiles);
    const cells = {
      ...(isAreaFree(tiles, point.x, point.y, span.w, span.h)
        ? point
        : findSceneSpot(tiles, span.w, span.h, { preferred: point, ...sceneContext })),
      ...span,
    };
    const rect = getGridContentRect(grid, sceneZoomRef.current.scale);
    const cellW = rect.width / gridDimsRef.current.cols;
    const cellH = rect.height / gridDimsRef.current.rows;
    // A new column or row starts at the edge: keep a strip of it in sight
    const edge = 28;
    const left = Math.max(0, Math.min(viewport.width - edge, rect.left - viewport.left + cells.x * cellW));
    const top = Math.max(0, Math.min(viewport.height - edge, rect.top - viewport.top + cells.y * cellH));
    const right = Math.min(viewport.width, Math.max(left + edge, rect.left - viewport.left + (cells.x + cells.w) * cellW));
    const bottom = Math.min(viewport.height, Math.max(top + edge, rect.top - viewport.top + (cells.y + cells.h) * cellH));
    const area = [left, top, right - left, bottom - top].map(Math.round);
    setCameraDropPreview((previous) => (previous?.area?.join() === area.join() ? previous : { area }));
  };

  const updateWorkspaceTile = useCallback((instanceId, updater) => {
    setWorkspaceTiles((previousTiles) => {
      const currentTile = previousTiles.find((tile) => tile.instanceId === instanceId);
      if (!currentTile) return previousTiles;

      const proposedTile = normalizeWorkspaceBounds(
        typeof updater === 'function' ? updater(currentTile) : { ...currentTile, ...updater },
        SCENE_MAX_SIDE,
        SCENE_MAX_SIDE
      );
      const collision = findTileCollision(proposedTile, previousTiles, instanceId);

      if (!collision) {
        return previousTiles.map((tile) => (
          tile.instanceId === instanceId ? proposedTile : tile
        ));
      }

      if (proposedTile.w === collision.w && proposedTile.h === collision.h) {
        return previousTiles.map((tile) => {
          if (tile.instanceId === instanceId) return { ...proposedTile, x: collision.x, y: collision.y };
          if (tile.instanceId === collision.instanceId) return { ...collision, x: currentTile.x, y: currentTile.y };
          return tile;
        });
      }

      return previousTiles;
    });
  }, []);

  const addWorkspaceTile = useCallback((cameraName, placement = null, options = {}) => {
    const cameraId = String(cameraName || '').trim();
    if (!cameraId) return;

    if (workspaceLocked && !options.force) {
      showLockedLayoutMessage();
      return;
    }

    if (!streamByName.has(cameraId)) {
      showStatusMessage(`Camera "${cameraId}" is not available in Live View`, 'error', 5000);
      return;
    }

    captureTileRects();
    setWorkspaceStarted(true);
    setWorkspaceTiles((previousTiles) => {
      const cameraTileCount = previousTiles.filter((tile) => tile.cameraId).length;
      if (cameraTileCount >= layoutMaxItemsRef.current) {
        window.setTimeout(showLayoutFullMessage, 0);
        return previousTiles;
      }
      // Cells shaped like the camera's picture (Nx Witness style)
      const span = cameraSpanRef.current(cameraId, previousTiles);
      const candidateTile = createWorkspaceTile(cameraId, { w: span.w, h: span.h });
      if (!placement) {
        return addTileToScene(previousTiles, candidateTile, workspaceAutoGrid && options.autoFit !== false);
      }

      const spot = isAreaFree(previousTiles, placement.x, placement.y, span.w, span.h)
        ? placement
        : findSceneSpot(previousTiles, span.w, span.h, { preferred: placement, ...sceneContext });
      return normalizeSceneOrigin([...previousTiles, { ...candidateTile, x: spot.x, y: spot.y }]);
    });
    if (placement) setWorkspaceAutoGrid(false);
    setCurrentPage(0);
    setSelectedStream(cameraId);
  }, [streamByName, workspaceAutoGrid, workspaceLocked]);

  const removeWorkspaceTiles = useCallback((instanceIds) => {
    if (workspaceLocked) {
      showLockedLayoutMessage();
      return;
    }
    const ids = instanceIds.filter((id) => id && !removeTimeoutsRef.current.has(id));
    if (ids.length === 0) return;

    setRemovingTileIds((previousIds) => new Set([...previousIds, ...ids]));

    const timeoutId = window.setTimeout(() => {
      captureTileRects();
      // All at once, so the others move at most one time
      setWorkspaceTiles((previousTiles) => (
        refitScene(previousTiles.filter((tile) => !ids.includes(tile.instanceId)), sceneContext)
      ));
      setRemovingTileIds((previousIds) => new Set([...previousIds].filter((id) => !ids.includes(id))));
      ids.forEach((id) => removeTimeoutsRef.current.delete(id));
    }, 190);

    ids.forEach((id) => removeTimeoutsRef.current.set(id, timeoutId));
  }, [captureTileRects, workspaceLocked]);

  const removeSelectedTiles = useCallback((instanceIds) => {
    setTileContextMenu(null);
    removeWorkspaceTiles(instanceIds);
    if (!workspaceLocked) setSelectedTileIds([]);
  }, [removeWorkspaceTiles, workspaceLocked]);

  const selectTileFromClick = useCallback((event, instanceId) => {
    if (lastPointerDraggedRef.current) return;
    if (event.target?.closest?.('button, input, select, textarea, a, .stream-controls, .live-workspace-resize-handle')) return;
    const additive = event.ctrlKey || event.metaKey || event.shiftKey;
    setSelectedTileIds((previousIds) => {
      if (!additive) return [instanceId];
      return previousIds.includes(instanceId)
        ? previousIds.filter((id) => id !== instanceId)
        : [...previousIds, instanceId];
    });
  }, []);

  const openTileContextMenu = useCallback((event, instanceId) => {
    event.preventDefault();
    event.stopPropagation();
    // Right-click on a camera outside the selection selects just that camera
    let ids = selectedTileIds;
    if (!ids.includes(instanceId)) {
      ids = (event.ctrlKey || event.metaKey) ? [...ids, instanceId] : [instanceId];
      setSelectedTileIds(ids);
    }
    setTileContextMenu({ place: getMenuPlace(event), ids });
  }, [selectedTileIds]);

  // Rubber-band selection: drag a box over empty space, cameras it touches are selected
  const startSelectionBox = useCallback((event) => {
    const viewport = sceneViewportRef.current;
    if (!viewport) return;
    event.preventDefault();
    const additive = event.ctrlKey || event.metaKey || event.shiftKey;
    const startIds = additive ? selectedTileIdsRef.current : [];
    const startX = event.clientX;
    const startY = event.clientY;
    let active = false;
    if (!additive) setSelectedTileIds((previousIds) => (previousIds.length ? [] : previousIds));

    const move = (moveEvent) => {
      if (!active && Math.abs(moveEvent.clientX - startX) + Math.abs(moveEvent.clientY - startY) < 5) return;
      active = true;
      lastPointerDraggedRef.current = true;
      const view = viewport.getBoundingClientRect();
      const left = Math.max(view.left, Math.min(startX, moveEvent.clientX));
      const top = Math.max(view.top, Math.min(startY, moveEvent.clientY));
      const right = Math.min(view.right, Math.max(startX, moveEvent.clientX));
      const bottom = Math.min(view.bottom, Math.max(startY, moveEvent.clientY));
      setSelectionBox({ left: left - view.left, top: top - view.top, width: right - left, height: bottom - top });
      const touched = [];
      viewport.querySelectorAll('.live-workspace-tile[data-tile-id]').forEach((tileElement) => {
        // The picture frame, not the cell around it
        const frame = (tileElement.querySelector('.live-tile-frame') || tileElement).getBoundingClientRect();
        if (frame.left < right && frame.right > left && frame.top < bottom && frame.bottom > top) {
          touched.push(tileElement.dataset.tileId);
        }
      });
      const nextIds = [...startIds, ...touched.filter((id) => !startIds.includes(id))];
      setSelectedTileIds((previousIds) => (previousIds.join() === nextIds.join() ? previousIds : nextIds));
    };
    const up = () => {
      setSelectionBox(null);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }, []);

  // Forget selected cameras that are no longer in the layout
  useEffect(() => {
    setSelectedTileIds((previousIds) => {
      const nextIds = previousIds.filter((id) => sceneTiles.some((tile) => tile.instanceId === id));
      return nextIds.length === previousIds.length ? previousIds : nextIds;
    });
  }, [sceneTiles]);

  // Ctrl+A selects every camera in the layout, Delete removes the selection, Esc clears it
  useEffect(() => {
    if (!workspaceStarted) return undefined;
    const handleKeyDown = (event) => {
      const target = event.target;
      const isDelete = event.key === 'Delete' || event.key === 'Backspace';
      if (target?.closest?.('input, textarea, [contenteditable="true"], [role="dialog"], .modal')) return;
      if (document.fullscreenElement) return;
      const expanded = expandedTileRef.current;
      if (expanded) {
        // The other cameras are out of sight: no key may select or remove them
        if (document.querySelector('[role="dialog"], .sidebar-menu, .tile-info.is-open')) return;
        if (event.key === 'Escape') {
          expandTileRef.current(null);
        } else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.altKey && !event.ctrlKey && !event.metaKey
          && !target?.closest?.('select, .dashboard-sidebar, [role="tablist"]')) {
          event.preventDefault();
          const next = nextTileKey(workspaceTilesRef.current.map(({ instanceId, x, y }) => ({ key: instanceId, x, y })), expanded.instanceId, event.key);
          if (next) expandTileRef.current(next);
        }
        return;
      }
      // Delete acts on the selected cameras, whichever button or list was used last
      if (isDelete && document.querySelector('[role="dialog"]')) return;
      if (!isDelete && target?.closest?.('select')) return;
      if (!isDelete && event.key !== 'Escape' && target?.closest?.('.sidebar-panel')) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'a') {
        const cameraIds = workspaceTilesRef.current
          .map((tile) => tile.instanceId);
        if (cameraIds.length === 0) return;
        event.preventDefault();
        setSelectedTileIds(cameraIds);
      } else if (isDelete && selectedTileIdsRef.current.length > 0) {
        event.preventDefault();
        if (fewActionsRef.current.isFew) fewActionsRef.current.removeFromFew(selectedTileIdsRef.current);
        else removeSelectedTiles(selectedTileIdsRef.current);
      } else if (event.key === 'Enter' && selectedTileIdsRef.current.length > 0 && !event.defaultPrevented) {
        if (target?.closest?.('button, a, [role="tablist"], [role="menu"]') || document.querySelector('[role="dialog"], .sidebar-menu')) return;
        const { canShowSelected: canShow, showOnlyIds: show } = fewActionsRef.current;
        if (canShow || selectedTileIdsRef.current.length === 1) show(selectedTileIdsRef.current);
      } else if (event.key === 'Escape' && fewActionsRef.current.isFew) {
        if (document.querySelector('[role="dialog"], .sidebar-menu, .tile-info.is-open')) return;
        fewActionsRef.current.showWholeLayout();
      } else if (event.key === 'Escape') {
        setTileContextMenu(null);
        setTabContextMenu(null);
        setSelectedTileIds([]);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [removeSelectedTiles, selectedTileIds, workspaceStarted]);

  // Display menu: a click elsewhere or Esc closes it
  useEffect(() => {
    if (!displayMenuOpen) return undefined;
    const handlePointerDown = (event) => {
      if (!event.target?.closest?.('.live-display-menu-wrap')) setDisplayMenuOpen(false);
    };
    const handleKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.stopImmediatePropagation();
      setDisplayMenuOpen(false);
    };
    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [displayMenuOpen]);

  // The menus close themselves on a click elsewhere; zooming or leaving the window closes them too
  useEffect(() => {
    if (!tileContextMenu && !tabContextMenu) return undefined;
    const close = (event) => {
      if (event?.target?.closest?.('.sidebar-menu')) return;
      setTileContextMenu(null);
      setTabContextMenu(null);
    };
    window.addEventListener('wheel', close, true);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('wheel', close, true);
      window.removeEventListener('blur', close);
    };
  }, [tileContextMenu, tabContextMenu]);

  // Move a camera, or resize it from a corner. The others show where they would
  // go while dragging; nothing is changed until the camera is let go.
  const startWorkspacePointer = useCallback((event, tile, mode = 'move', edges = '') => {
    lastPointerDraggedRef.current = false;
    // Only the main button moves or resizes; right-click opens the camera menu
    if (event.button !== undefined && event.button !== 0) return;
    // Shift + drag over a camera draws a selection box instead of moving it
    if (mode === 'move' && event.shiftKey) return;
    if (!workspaceStarted || !tile || workspacePointerRef.current) return;
    if (isViewLocked || expandedTileRef.current) return;
    if (isMobileViewport) return;

    if (
      mode === 'move' &&
      event.target?.closest?.('button, input, select, textarea, a, .stream-controls, .live-workspace-tile-close, .live-workspace-resize-handle')
    ) {
      return;
    }

    const grid = workspaceGridRef.current;
    const viewport = sceneViewportRef.current;
    const element = event.currentTarget.closest?.('.live-workspace-tile') || event.currentTarget;
    if (!grid || !viewport) return;

    event.preventDefault();
    event.stopPropagation();
    window.clearTimeout(fitBackTimerRef.current);

    const { instanceId } = tile;
    const tiles = workspaceTilesRef.current;
    const area = sceneArea(tiles);
    const resizing = mode === 'resize';
    // Smallest span with the camera's shape (e.g. 1x1 for 16:9 in 16:9 cells, 1x3 for portrait)
    const tileAspect = tile.cameraId ? getCameraAspectRef.current(tile.cameraId) : null;
    const base = tileAspect ? spanForAspect(tileAspect, sceneContext.cellAspect) : { w: 1, h: 1 };
    const growsLeft = edges.includes('w');
    // A row that stands in the middle, not on the cells (see few-cameras.js)
    const shift = tile.shift || 0;
    const shiftedRow = tiles.find((item) => item.shift);
    const onCells = (at) => (shiftedRow && Math.floor(at.y) === shiftedRow.y ? { ...at, x: at.x - shiftedRow.shift } : at);
    const growsUp = edges.includes('n');
    const tileGap = Number.parseFloat(window.getComputedStyle(grid).getPropertyValue('--tile-gap-px')) || 0;

    let pointer = { x: event.clientX, y: event.clientY };
    let isDragging = false;
    let plan = tiles;          // where everything goes if let go now
    let shown = { tiles, area }; // what is on screen
    let openedSide = '';       // extra row or column opened by holding at an edge
    let pushedBigger = null;   // resize: pointer position when it was held at an edge
    let waitingFor = null;     // edge change that happens if the pointer stays
    let holdTimer = null;
    let previewTimer = null;

    // Cells on screen, in window pixels, as last drawn
    const measure = () => {
      const rect = getGridContentRect(grid, sceneZoomRef.current.scale);
      return {
        left: rect.left,
        top: rect.top,
        cellW: rect.width / Math.max(1, shown.area.x1 - shown.area.x0),
        cellH: rect.height / Math.max(1, shown.area.y1 - shown.area.y0),
      };
    };
    let cells = measure();
    const startCells = cells;
    const startPointer = pointer;
    const grab = {
      x: (pointer.x - cells.left - (tile.x + shift) * cells.cellW) / (tile.w * cells.cellW),
      y: (pointer.y - cells.top - tile.y * cells.cellH) / (tile.h * cells.cellH),
    };
    const pointerCell = () => ({
      x: shown.area.x0 + (pointer.x - cells.left) / cells.cellW,
      y: shown.area.y0 + (pointer.y - cells.top) / cells.cellH,
    });

    // The dragged camera itself stays with the pointer
    const followPointer = () => {
      const zoom = sceneZoomRef.current.scale || 1;
      const place = shown.tiles.find((item) => item.instanceId === instanceId) || tile;
      const at = pointerCell();
      let x = at.x - grab.x * tile.w - (place.shift || 0);
      let y = at.y - grab.y * tile.h;
      if (resizing) {
        const fixedX = growsLeft ? tile.x + tile.w : tile.x;
        const fixedY = growsUp ? tile.y + tile.h : tile.y;
        const size = Math.max(0.3, Math.abs(at.x - shift - fixedX) / tile.w, Math.abs(at.y - fixedY) / tile.h);
        x = growsLeft ? fixedX - size * tile.w : fixedX;
        y = growsUp ? fixedY - size * tile.h : fixedY;
        element.style.width = `${Math.max(1, (size * tile.w * cells.cellW) / zoom - tileGap)}px`;
        element.style.height = `${Math.max(1, (size * tile.h * cells.cellH) / zoom - tileGap)}px`;
        element.style.justifySelf = 'start';
        element.style.alignSelf = 'start';
      }
      element.style.transform = `translate(${((x - place.x) * cells.cellW) / zoom}px, ${((y - place.y) * cells.cellH) / zoom}px)`;
    };

    const show = (nextTiles) => {
      const nextArea = areaToShow(areaWithSide(area, openedSide), nextTiles);
      captureTileRects();
      // Taken over once drawn (see onDrawn), so the camera does not jump in between
      setDragScene({ tiles: shiftPlan(tiles, nextTiles), area: nextArea });
    };

    const updatePlan = () => {
      let next;
      if (resizing) {
        const across = ((growsLeft ? -1 : 1) * (pointer.x - startPointer.x)) / (startCells.cellW * base.w);
        const down = ((growsUp ? -1 : 1) * (pointer.y - startPointer.y)) / (startCells.cellH * base.h);
        // Follow the direction dragged most, so dragging straight down or sideways also resizes
        const current = stepsOf(tile, base);
        const steps = Math.round(current + (Math.abs(across) >= Math.abs(down) ? across : down));
        next = planResize(tiles, instanceId, base, edges, pushedBigger ? Math.max(steps, current + 1) : steps, area, sceneContext);
      } else {
        next = planMove(tiles, instanceId, onCells(pointerCell()), grab, areaWithSide(area, openedSide));
      }
      const key = (list) => list.map((item) => [item.instanceId, item.x, item.y, item.w, item.h].join()).join(' ');
      if (key(next) === key(plan)) return;
      plan = next;
      window.clearTimeout(previewTimer);
      previewTimer = window.setTimeout(() => show(plan), PREVIEW_PAUSE_MS);
    };

    // Holding at an edge opens a row or column there; going back closes it
    const watchEdges = () => {
      const view = viewport.getBoundingClientRect();
      const inView = { x: pointer.x - view.left, y: pointer.y - view.top };
      const left = cells.left - view.left + (area.x0 - shown.area.x0) * cells.cellW;
      const top = cells.top - view.top + (area.y0 - shown.area.y0) * cells.cellH;
      const side = pushedSide(inView, view, {
        left,
        top,
        right: left + (area.x1 - area.x0) * cells.cellW,
        bottom: top + (area.y1 - area.y0) * cells.cellH,
      }, resizing ? { edges, tile, area } : null);

      let wanted;
      let current;
      if (resizing) {
        const stayed = pushedBigger && Math.abs(pointer.x - pushedBigger.x) + Math.abs(pointer.y - pushedBigger.y) < 24;
        wanted = side || stayed ? 'bigger' : '';
        current = pushedBigger ? 'bigger' : '';
      } else {
        wanted = side;
        if (openedSide) wanted = isOnOpenedSide(pointerCell(), area, openedSide) ? openedSide : '';
        current = openedSide;
      }
      if (wanted === current) {
        window.clearTimeout(holdTimer);
        waitingFor = null;
        setPushedEdge('');
        return;
      }
      if (waitingFor === wanted) return;
      window.clearTimeout(holdTimer);
      waitingFor = wanted;
      setPushedEdge(wanted ? side : '');
      holdTimer = window.setTimeout(() => {
        waitingFor = null;
        setPushedEdge('');
        if (resizing) {
          pushedBigger = wanted ? pointer : null;
          updatePlan();
        } else {
          openedSide = wanted;
          // The plan follows once the new cells are on screen
          show(shown.tiles);
        }
      }, EDGE_HOLD_MS);
    };

    const onMove = (moveEvent) => {
      moveEvent.preventDefault();
      pointer = { x: moveEvent.clientX, y: moveEvent.clientY };
      if (!isDragging) {
        if (Math.abs(pointer.x - startPointer.x) + Math.abs(pointer.y - startPointer.y) <= 4) return;
        isDragging = true;
        lastPointerDraggedRef.current = true;
        if (resizing) {
          setResizingTileId(instanceId);
          document.body.classList.add(edges === 'ne' || edges === 'sw' ? 'is-scene-resizing-nesw' : 'is-scene-resizing-nwse');
        } else {
          setMovingTileId(instanceId);
        }
        setDragScene(shown);
      }
      followPointer();
      updatePlan();
      watchEdges();
    };

    const end = (keep) => {
      window.clearTimeout(holdTimer);
      window.clearTimeout(previewTimer);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKeyDown, true);
      document.body.classList.remove('is-scene-resizing-nwse', 'is-scene-resizing-nesw');
      workspacePointerRef.current = null;
      if (isDragging) {
        // Start the glide from where the tiles are now
        captureTileRects();
        ['transform', 'width', 'height', 'justifySelf', 'alignSelf'].forEach((name) => { element.style[name] = ''; });
        setMovingTileId('');
        setResizingTileId('');
        setPushedEdge('');
        setDragScene(null);
        if (keep && plan !== tiles) {
          // Swapping keeps an automatic layout; other changes make it the user's own
          const isSwap = isSwapOnly(tiles, plan);
          const finished = plan;
          if (fewTilesRef.current) {
            setFewView((view) => view && {
              ...view, isArranged: view.isArranged || !isSwap, tiles: applyFewPlan(view.tiles, finished),
            });
          } else {
            if (!isSwap) setWorkspaceAutoGrid(false);
            setWorkspaceTiles((previousTiles) => applyScenePlan(previousTiles, finished));
          }
        }
      }
      // Zoomed out: back to fit now
      if (sceneZoomRef.current.scale < 1) window.setTimeout(springBackToFit, 120);
    };
    const onUp = () => end(true);
    const onCancel = () => end(false);
    const onKeyDown = (keyEvent) => {
      if (keyEvent.key !== 'Escape' || !isDragging) return;
      // Only cancels the drag: does not also clear the selection or leave full screen
      keyEvent.preventDefault();
      keyEvent.stopImmediatePropagation();
      end(false);
    };

    workspacePointerRef.current = {
      instanceId,
      cancel: onCancel,
      onDrawn: (scene) => {
        shown = scene;
        cells = measure();
        followPointer();
        updatePlan();
        watchEdges();
      },
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKeyDown, true);
  }, [captureTileRects, isMobileViewport, isViewLocked, workspaceStarted]);

  useEffect(() => () => {
    workspacePointerRef.current?.cancel();
    removeTimeoutsRef.current.forEach((timeoutId) => window.clearTimeout(timeoutId));
    removeTimeoutsRef.current.clear();
    if (saveLayoutTimeoutRef.current) {
      window.clearTimeout(saveLayoutTimeoutRef.current);
      saveLayoutTimeoutRef.current = null;
    }
  }, []);

  // Cameras opened from the sidebar, dropped on one of its layouts, or asked for
  // in the address (?stream=). Kept until cameras and tabs are loaded.
  const layoutsUnavailable = liveLayoutsFailed && !liveLayoutsLoaded;
  const viewReady = streamByName.size > 0 && (tabsReady || (layoutsUnavailable && currentUsername !== null));
  useEffect(() => {
    const openRequested = () => {
      if (!viewReady) return;
      cameraRequestsRef.current.splice(0).forEach(({ names, layoutId }) => openCamerasRef.current(names, layoutId));
    };
    const handleOpenCameras = (event) => {
      cameraRequestsRef.current.push({ names: event.detail?.cameraNames, layoutId: event.detail?.layoutId || '' });
      openRequested();
    };
    openRequested();
    window.addEventListener('oneberry:open-cameras', handleOpenCameras);
    return () => window.removeEventListener('oneberry:open-cameras', handleOpenCameras);
  }, [viewReady]);

  useEffect(() => {
    const params = new URLSearchParams(initialSearchRef.current);
    const layout = params.get('layout') || '';
    if (params.get('stream') && (!layout || layout === 'none')) {
      cameraRequestsRef.current.push({ names: [params.get('stream')], layoutId: '' });
    }
  }, []);

  // The sidebar and the view share one selection
  useEffect(() => {
    const handleSelect = (event) => {
      const names = new Set(event.detail?.cameraNames || []);
      const cameraTiles = workspaceTilesRef.current.filter((tile) => tile.cameraId);
      const selected = new Set(cameraTiles
        .filter((tile) => selectedTileIdsRef.current.includes(tile.instanceId))
        .map((tile) => tile.cameraId));
      const wanted = new Set(cameraTiles.map((tile) => tile.cameraId).filter((name) => names.has(name)));
      const wantedIds = cameraTiles.filter((tile) => names.has(tile.cameraId)).map((tile) => tile.instanceId);
      const elsewhere = names.size > wanted.size ? wantedIds.join() : '';
      if (elsewhere !== selectedElsewhere.current) {
        selectedElsewhere.current = elsewhere;
        redrawSelection({});
      }
      if (selected.size === wanted.size && [...wanted].every((name) => selected.has(name))) return;
      setSelectedTileIds(wantedIds);
    };
    const handleDrag = (event) => {
      setDraggedCameras(event.detail?.cameraNames || []);
      setCameraDropPreview(null);
    };
    const handleLayoutDrag = (event) => {
      const name = event.detail?.name;
      setDraggedLayout(name ? { name, isOver: false } : null);
    };
    // A renamed camera keeps its place, in the open view and in the other tabs
    const handleRenamed = (event) => {
      const { from, to } = event.detail || {};
      if (!from || !to) return;
      const rename = (tiles) => tiles.map((tile) => (tile.cameraId === from ? { ...tile, cameraId: to } : tile));
      const renameKey = (key) => String(key || '').split(JSON.stringify(from)).join(JSON.stringify(to));
      setWorkspaceTiles(rename);
      setFewView((view) => view && { ...view, tiles: rename(view.tiles) });
      setSavedPayloadKey(renameKey);
      setKeptAliveTabs([]);
      setLayoutTabs((tabs) => tabs.map((tab) => (tab.draft
        ? { ...tab, draft: { ...tab.draft, tiles: rename(tab.draft.tiles), baseline: renameKey(tab.draft.baseline) } }
        : tab)));
    };
    const handleShowOnly = (event) => fewActionsRef.current.showOnly(
      pickCameraTiles(tabStateRef.current.view.tiles, fewTilesRef.current, event.detail?.cameraNames || []),
    );
    window.addEventListener('oneberry:show-only-cameras', handleShowOnly);
    window.addEventListener('oneberry:select-live-cameras', handleSelect);
    window.addEventListener('oneberry:camera-drag', handleDrag);
    window.addEventListener('oneberry:layout-drag', handleLayoutDrag);
    window.addEventListener('oneberry:camera-renamed', handleRenamed);
    return () => {
      window.removeEventListener('oneberry:show-only-cameras', handleShowOnly);
      window.removeEventListener('oneberry:select-live-cameras', handleSelect);
      window.removeEventListener('oneberry:camera-drag', handleDrag);
      window.removeEventListener('oneberry:layout-drag', handleLayoutDrag);
      window.removeEventListener('oneberry:camera-renamed', handleRenamed);
    };
  }, []);

  // Tell the sidebar which cameras are on screen, which are selected, and
  // which layouts have changes that are not saved
  const unsavedLayoutIds = layoutTabs
    .filter((tab) => tab.layoutId && (tab.key === activeTabKey ? isActiveDraft : tab.draft))
    .map((tab) => tab.layoutId);
  const unsavedLayoutKey = unsavedLayoutIds.join('\n');
  useEffect(() => {
    const tiles = sceneTiles.filter((tile) => tile.cameraId);
    const namesOf = (list) => list.map((tile) => tile.cameraId);
    window.dispatchEvent(new CustomEvent('oneberry:live-cameras', {
      detail: {
        cameraNames: namesOf(tiles),
        // In sight now, and on the layout behind it
        shownNames: expandedTile ? [expandedTile.cameraId] : namesOf(tiles),
        layoutNames: namesOf(workspaceTiles),
        lockedReason: isViewLocked ? lockedReasonRef.current : '',
        selected: tiles.filter((tile) => selectedTileIds.includes(tile.instanceId)).map((tile) => tile.cameraId),
        unsavedLayoutIds,
      },
    }));
  }, [selectedTileIds, unsavedLayoutKey, sceneTiles, workspaceTiles, expandedTile?.cameraId, isViewLocked]);
  useEffect(() => () => {
    window.dispatchEvent(new CustomEvent('oneberry:live-cameras', { detail: {} }));
  }, []);

  useEffect(() => {
    const handleShowLayout = (event) => {
      const layoutId = String(event.detail?.layoutId || '').trim();
      setDisplayMenuOpen(false);
      if (layoutId) openLayoutInTab(layoutId, Boolean(event.detail?.keep));
    };

    const handleNavigate = () => {
      const layoutParam = new URLSearchParams(window.location.search).get('layout') || '';
      if (layoutParam === 'workspace') {
        if (tabStateRef.current.activeLayoutId) showNewView();
      } else if (layoutParam && layoutParam !== tabStateRef.current.activeLayoutId) {
        openLayoutInTab(layoutParam);
      }
    };
    window.addEventListener('oneberry:navigate', handleNavigate);
    window.addEventListener('popstate', handleNavigate);
    window.addEventListener('oneberry:show-live-layout', handleShowLayout);
    return () => {
      window.removeEventListener('oneberry:show-live-layout', handleShowLayout);
      window.removeEventListener('oneberry:navigate', handleNavigate);
      window.removeEventListener('popstate', handleNavigate);
    };
  }, []);

  const saveCurrentWorkspaceAsLayout = useCallback(async (layoutName) => {
    const name = String(layoutName || '').trim();
    if (!name) return null;

    const tiles = serializeWorkspaceTilesForSave(workspaceTiles);
    const nextLayout = {
      id: createLiveLayoutId(),
      name,
      units: 'cells',
      cellAspect: layoutCellAspect,
      cellSpacing: layoutCellSpacing,
      tiles,
      cameras: tiles.map((tile) => tile.camera),
    };
    const previousLayouts = liveLayouts;
    const saved = await saveLiveLayouts({
      layouts: [...liveLayouts.layouts, nextLayout],
    }, previousLayouts);
    const savedLayout = saved.layouts.find((layout) => layout.id === nextLayout.id) || nextLayout;
    // The tab stays where it is and now shows the saved layout, with no unsaved changes
    setActiveLayoutId(savedLayout.id);
    setHydratedLayoutId(savedLayout.id);
    setSavedPayloadKey(layoutPayloadKey(savedLayout.id, layoutCellAspect, layoutCellSpacing, workspaceTiles));
    showStatusMessage(`Layout "${savedLayout.name}" saved`);
    return savedLayout;
  }, [layoutCellAspect, layoutCellSpacing, liveLayouts, saveLiveLayouts, workspaceTiles]);

  // Disabled cameras are not shown, but saving must not take them out of the
  // layout: they keep their place, or get the next free one
  const withHiddenCameras = (tiles, layout) => {
    const hidden = layout.tiles.filter((tile) => (
      !streamByName.has(tile.camera) &&
      (streamsData || []).some((stream) => stream.name === tile.camera && !stream.is_deleted)
    ));
    return hidden.reduce((placed, tile) => {
      const { w, h } = layout.units === 'cells' ? tile : { w: 1, h: 1 };
      const spot = layout.units === 'cells' && isAreaFree(placed, tile.x, tile.y, w, h)
        ? { x: tile.x, y: tile.y }
        : findSequentialSpot(placed, w, h);
      return [...placed, { ...tile, ...spot, w, h }];
    }, tiles);
  };

  // Ask for a name and save what is on screen as a new layout. Resolves to
  // whether it was saved.
  const askForLayoutCopy = (name) => new Promise((resolve) => {
    setLayoutNameRequest({
      title: 'Save as layout',
      confirmLabel: 'Save',
      name,
      run: (newName) => layoutActionsRef.current.saveAs(newName),
      done: resolve,
    });
  });

  const saveCurrentWorkspaceLayout = useCallback(async () => {
    if (!activeLayoutId || !activeLayout) {
      return askForLayoutCopy('');
    }
    if (activeLayout.sharedWithMe || activeLayout.locked) {
      showLockedLayoutMessage();
      return false;
    }

    const tiles = withHiddenCameras(serializeWorkspaceTilesForSave(workspaceTiles), activeLayout);
    const previousLayouts = liveLayouts;
    const nextLayouts = {
      layouts: liveLayouts.layouts.map((layout) => (
        layout.id === activeLayoutId
          ? {
            ...layout,
            units: 'cells',
            cellAspect: layoutCellAspect,
            cellSpacing: layoutCellSpacing,
            tiles,
            slots: [],
            cameras: tiles.map((tile) => tile.camera),
          }
          : layout
      )),
    };
    await saveLiveLayouts(nextLayouts, previousLayouts);
    setSavedPayloadKey(layoutPayloadKey(activeLayoutId, layoutCellAspect, layoutCellSpacing, workspaceTiles));
    showStatusMessage('Layout saved');
    return true;
  }, [activeLayout, activeLayoutId, layoutCellAspect, layoutCellSpacing, liveLayouts, saveCurrentWorkspaceAsLayout, saveLiveLayouts, streamByName, streamsData, workspaceTiles]);

  saveActiveTabRef.current = () => {
    // The buttons to save are not on screen either
    if (layoutNameRequest || closeTabPrompt || fewTiles || expandedTile) return;
    if (workspaceLocked) {
      if (activeLayoutId) showLockedLayoutMessage();
      return;
    }
    saveCurrentWorkspaceLayout();
  };

  // Change settings of a saved layout (lock, sharing, background) and save
  const updateLayout = useCallback(async (layoutId, changes, message) => {
    const layout = liveLayouts.layouts.find((candidate) => candidate.id === layoutId);
    if (!layout || layout.sharedWithMe) return false;
    try {
      await saveLiveLayouts({
        layouts: liveLayouts.layouts.map((candidate) => (
          candidate.id === layoutId ? { ...candidate, ...changes } : candidate
        )),
      }, liveLayouts);
      if (message) showStatusMessage(message);
      return true;
    } catch {
      return false;
    }
  }, [liveLayouts, saveLiveLayouts]);

  const askForLayoutName = (layout) => setLayoutNameRequest({
    title: 'Rename layout',
    confirmLabel: 'Rename',
    name: layout.name,
    run: async (name) => {
      if (name !== layout.name && !(await updateLayout(layout.id, { name }))) throw new Error('Not renamed');
    },
    done: () => {},
  });

  const toggleLayoutLock = async (layout) => {
    if (!layout.locked && unsavedLayoutIds.includes(layout.id)) {
      showStatusMessage(`"${layout.name}" has unsaved changes. Save or discard them, then lock it.`, 'error', 5000);
      return;
    }
    const locked = !layout.locked;
    await updateLayout(layout.id, { locked }, locked ? `"${layout.name}" locked. Unlock it to make changes.` : `"${layout.name}" unlocked`);
  };

  // A copy of a layout as it was saved; the one on screen is copied as it is shown
  const copyLayout = (layout) => {
    const name = `${layout.name} copy`;
    if (layout.id === activeLayoutId) {
      askForLayoutCopy(name);
      return;
    }
    setLayoutNameRequest({
      title: 'Save a copy',
      confirmLabel: 'Save',
      name,
      run: async (newName) => {
        const { units, cellAspect, cellSpacing, tiles, slots, cameras } = layout;
        const copy = { id: createLiveLayoutId(), name: newName, units, cellAspect, cellSpacing, tiles, slots, cameras };
        await saveLiveLayouts({ layouts: [...liveLayouts.layouts, copy] }, liveLayouts);
        showStatusMessage(`Layout "${newName}" saved`);
        return copy;
      },
      done: () => {},
    });
  };

  const openShareDialog = async (layout) => {
    try {
      const data = await fetchJSON('/api/auth/users', { headers: getAuthHeaders(), timeout: 10000, retries: 1 });
      const ownerId = Number(layout.userId);
      setShareUsers((data?.users || []).filter((user) => user.is_active !== false && Number(user.id) !== ownerId));
      setShareSelection(Array.isArray(layout.sharedWith) ? layout.sharedWith : []);
      setLayoutToShare({ id: layout.id, name: layout.name });
    } catch (error) {
      showStatusMessage(error.message || 'Could not load users', 'error', 6000);
    }
  };

  // Lock, share and copy are chosen in the layout list (sidebar)
  layoutActionsRef.current = {
    saveAs: saveCurrentWorkspaceAsLayout,
    lock: toggleLayoutLock,
    share: openShareDialog,
    copy: copyLayout,
  };
  const liveLayoutsRef = useRef(liveLayouts);
  liveLayoutsRef.current = liveLayouts;
  useEffect(() => {
    const handleLayoutAction = (event) => {
      const { action, layoutId } = event.detail || {};
      const layout = liveLayoutsRef.current.layouts.find((candidate) => candidate.id === layoutId);
      if (layout && ['lock', 'share', 'copy'].includes(action)) layoutActionsRef.current[action](layout);
    };
    window.addEventListener('oneberry:layout-action', handleLayoutAction);
    return () => window.removeEventListener('oneberry:layout-action', handleLayoutAction);
  }, []);

  const saveShareSelection = useCallback(async () => {
    const ok = await updateLayout(
      layoutToShare.id,
      { sharedWith: shareSelection },
      shareSelection.length > 0 ? `Layout shared with ${shareSelection.length} user${shareSelection.length === 1 ? '' : 's'}` : 'Layout is no longer shared'
    );
    if (ok) setLayoutToShare(null);
  }, [layoutToShare, shareSelection, updateLayout]);

  // Background picture (map or floor plan): shrunk in the browser to fit the 1 MB upload limit
  const uploadLayoutBackground = useCallback(async (file) => {
    if (!file || !activeLayoutId) return;
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      let blob = null;
      for (const quality of [0.85, 0.7, 0.55, 0.4]) {
        blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (blob && blob.size <= 1000 * 1000) break;
      }
      if (!blob || blob.size > 1000 * 1000) throw new Error('The picture is too large even after shrinking it');
      const response = await fetch(`/api/live-layouts/${encodeURIComponent(activeLayoutId)}/background`, {
        method: 'POST',
        headers: { 'Content-Type': 'image/jpeg', ...getAuthHeaders() },
        body: blob,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.error || `Upload failed (${response.status})`);
      queryClient.setQueryData(['live-layouts'], (previous) => normalizeLiveLayouts({
        layouts: (previous?.layouts || []).map((layout) => (
          layout.id === activeLayoutId ? { ...layout, background: data.background } : layout
        )),
      }));
      showStatusMessage('Background set');
    } catch (error) {
      showStatusMessage(error.message || 'Could not set the background', 'error', 6000);
    }
  }, [activeLayoutId, queryClient]);

  const removeLayoutBackground = useCallback(async () => {
    if (!activeLayoutId) return;
    const response = await fetch(`/api/live-layouts/${encodeURIComponent(activeLayoutId)}/background`, {
      method: 'DELETE',
      headers: getAuthHeaders(),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      showStatusMessage(data?.error || 'Could not remove the background', 'error', 6000);
      return;
    }
    queryClient.setQueryData(['live-layouts'], (previous) => normalizeLiveLayouts({
      layouts: (previous?.layouts || []).map((layout) => {
        if (layout.id !== activeLayoutId) return layout;
        const { background, ...rest } = layout;
        return rest;
      }),
    }));
    showStatusMessage('Background removed');
  }, [activeLayoutId, queryClient]);

  const resetCurrentWorkspaceLayout = useCallback(() => {
    setWorkspaceTiles([]);
    setWorkspaceStarted(true);
    setCurrentPage(0);
    setWorkspaceAutoGrid(true);
  }, [activeLayoutId]);

  useEffect(() => {
    if (workspaceStarted || !workspaceAutoGrid || workspaceTiles.length === 0) return;

    const targetCells = Math.min(
      MAX_GRID_CELLS,
      workspaceTiles.length <= 2 ? workspaceTiles.length : workspaceTiles.length + 1
    );
    const [optCols, optRows] = computeOptimalGrid(targetCells);
    setCols(optCols);
    setRows(optRows);
    setWorkspaceTiles((previousTiles) => reflowWorkspaceTiles(previousTiles, optCols));
  }, [workspaceAutoGrid, workspaceTiles.length]);

  useEffect(() => {
    if (workspaceStarted || workspaceTiles.length <= 2 || rows > 1 || cols <= 3) return;

    const targetCells = Math.min(MAX_GRID_CELLS, Math.max(4, workspaceTiles.length + 1));
    const [optCols, optRows] = computeOptimalGrid(targetCells);
    setCols(optCols);
    setRows(optRows);
    setWorkspaceTiles((previousTiles) => reflowWorkspaceTiles(previousTiles, optCols));
    setWorkspaceAutoGrid(true);
  }, [cols, rows, workspaceStarted, workspaceTiles.length]);

  const buildingTree = useMemo(() => buildBuildingTree(
    streams,
    {
      unassignedBuilding: t('sidebar.unassignedBuilding'),
      generalArea: t('sidebar.generalArea'),
    },
    locationCatalog
  ).filter((building) => building.tag), [locationCatalog, streams, t]);
  const selectedBuilding = useMemo(() => {
    if (!tagFilter) return null;
    return buildingTree.find((building) => (
      building.tag === tagFilter || building.areas.some((area) => area.tag === tagFilter)
    )) || null;
  }, [buildingTree, tagFilter]);
  const selectedAreaTag = selectedBuilding?.areas.some((area) => area.tag === tagFilter) ? tagFilter : '';
  const selectedBuildingTag = selectedBuilding?.tag || '';

  // Apply tag filter before passing to the order hook
  const tagFilteredStreams = useMemo(() => {
    if (!tagFilter) return streams;
    return streams.filter(s => s.tags && s.tags.split(',').some(t => t.trim() === tagFilter));
  }, [streams, tagFilter]);

  // Camera ordering hook (operates on group-filtered streams)
  const {
    orderedStreams,
    reorderMode,
    toggleReorderMode,
    resetOrder,
    handleDragStart,
    handleDragOver,
    handleDrop,
    handleDragEnd,
  } = useCameraOrder(tagFilteredStreams, storagePrefix);

  // Ensure current page is valid when orderedStreams or layout changes
  useEffect(() => {
    if (workspaceTiles.length > 0) {
      const totalPages = Math.ceil(workspaceTiles.length / maxStreams);

      if (currentPage >= totalPages) {
        setCurrentPage(Math.max(0, totalPages - 1));
      }
      return;
    }

    if (orderedStreams.length === 0) return;

    const totalPages = Math.ceil(orderedStreams.length / maxStreams);

    if (currentPage >= totalPages) {
      setCurrentPage(Math.max(0, totalPages - 1));
    }
  }, [workspaceTiles.length, orderedStreams.length, maxStreams, currentPage]);

  /** The expand button of a tile, and a double-click on its live picture */
  const toggleTileExpanded = useCallback((_streamName, event) => {
    event?.preventDefault();
    const button = event?.target?.closest?.('button');
    // A mouse click must not leave the keys (space, arrows) with the button
    if (button && event.detail > 0) button.blur();
    const instanceId = event?.target?.closest?.('[data-tile-id]')?.dataset.tileId;
    // The tile takes care of a double-click
    if (!button || !instanceId) return;
    const { canShowSelected: canShow, showOnlyIds: show } = fewActionsRef.current;
    if (canShow && selectedTileIdsRef.current.includes(instanceId)) show(selectedTileIdsRef.current);
    else expandTileRef.current(expandedTileRef.current ? null : instanceId);
  }, []);

  const workspaceStreamsToShow = useMemo(() => {
    if (workspaceStarted) {
      if (sceneTiles.length === 0) {
        return [];
      }

      return sceneTiles
        .map((tile) => {
          const stream = streamByName.get(tile.cameraId);
          return stream ? { stream, tile, tileInstanceId: tile.instanceId } : null;
        })
        .filter(Boolean);
    }

    return [];
  }, [workspaceStarted, sceneTiles, streamByName]);

  // Memoize the streams to show to prevent unnecessary re-renders
  const streamsToShow = useMemo(() => {
    if (workspaceStarted) {
      const result = workspaceStreamsToShow.map((item) => item.stream);

      console.log(`[${logLabel}View] workspace streamsToShow computed: ${result.length} tiles`, workspaceStreamsToShow.map(item => `${item.stream.name}:${item.tileInstanceId}`));
      console.log(`[${logLabel}View] cols=${cols}, rows=${rows}, currentPage=${currentPage}, totalTiles=${workspaceTiles.length}`);
      return result;
    }

    // Filter streams based on layout and selected stream
    let result;
    if (isSingleStream && selectedStream) {
      result = orderedStreams.filter(stream => stream.name === selectedStream);
    } else {
      // Apply pagination
      const totalPages = Math.ceil(orderedStreams.length / maxStreams);

      // Ensure current page is valid
      if (currentPage >= totalPages && totalPages > 0) {
        result = []; // Will be handled by the effect that watches currentPage
      } else {
        // Get streams for current page
        const startIdx = currentPage * maxStreams;
        const endIdx = Math.min(startIdx + maxStreams, orderedStreams.length);
        result = orderedStreams.slice(startIdx, endIdx);
      }
    }

    console.log(`[${logLabel}View] streamsToShow computed: ${result.length} streams`, result.map(s => s.name));
    console.log(`[${logLabel}View] cols=${cols}, rows=${rows}, currentPage=${currentPage}, totalStreams=${orderedStreams.length}`);
    return result;
  }, [workspaceStarted, workspaceStreamsToShow, workspaceTiles.length, orderedStreams, isSingleStream, selectedStream, currentPage, maxStreams, cols, rows, logLabel]);

  // Hidden cameras of the tabs kept alive (rendered with the visible ones)
  const keptAliveTileEntries = useMemo(() => keptAliveTabs.flatMap((entry) => (
    entry.view.tiles
      .filter((tile) => tile.cameraId)
      .map((tile) => ({ ...tile, keptAliveTabKey: entry.tabKey, keptAliveOnlyItem: entry.cameraCount === 1, keptAliveCount: entry.cameraCount }))
  )), [keptAliveTabs]);

  // One camera looked at alone, and the others that give way to it
  const expandedLiveKey = expandedTile ? expandedKey : null;
  const othersReleased = useLiveFocus(expandedLiveKey);
  // What decodes on screen: Auto quality weighs the whole wall. A camera that
  // is reconnecting still counts, so the others do not change with it.
  const visibleTileCount = useMemo(() => streamsToShow.filter((stream) => (
    stream.enabled !== false && !stream.privacy_mode
  )).length, [streamsToShow]);

  const isWorkspaceMode = workspaceStarted;
  const orderedTotalPages = Math.ceil(orderedStreams.length / maxStreams);
  const visibleWorkspaceTileCount = isWorkspaceMode ? streamsToShow.length : 0;
  workspaceTilesRef.current = sceneTiles;

  // Cell shape: chosen for the layout, or (auto) the shape of the first camera's picture
  const firstCameraName = isWorkspaceMode
    ? [...sceneTiles]
      .filter((tile) => tile.cameraId)
      .sort((a, b) => (a.y - b.y) || (a.x - b.x))[0]?.cameraId
    : streamsToShow[0]?.name;
  const firstCameraStream = firstCameraName ? streamByName.get(firstCameraName) : null;
  const effectiveCellAspect =
    parseAspectRatio(layoutCellAspect) ||
    parseAspectRatio(cameraDisplay[firstCameraName]?.aspectRatio) ||
    cameraPictureAspect(firstCameraStream, largestPictures[firstCameraName]) ||
    16 / 9;
  const cellArrangement = isWorkspaceMode
    ? { cols: workspaceGridCols, rows: workspaceGridRows }
    : { cols, rows };

  // Grid cells of a tile on screen: during a drag, where it would go
  const dragPlaces = dragScene ? new Map(dragScene.tiles.map((tile) => [tile.instanceId, tile])) : null;
  const shownCells = (tile) => {
    const { x, y, w, h, shift } = dragPlaces?.get(tile.instanceId) || tile;
    const column = x - shownArea.x0;
    const row = y - shownArea.y0;
    return {
      gridColumn: `${Math.min(workspaceGridCols, column + 1)} / span ${Math.max(1, Math.min(workspaceGridCols - column, w || DEFAULT_WORKSPACE_TILE_W))}`,
      gridRow: `${Math.min(workspaceGridRows, row + 1)} / span ${Math.max(1, Math.min(workspaceGridRows - row, h || DEFAULT_WORKSPACE_TILE_H))}`,
      ...(shift && !expandedTile && !isMobileViewport ? { left: `${(shift / w) * 100}%` } : {}),
    };
  };
  const dragTarget = dragPlaces?.get(movingTileId || resizingTileId) || null;

  // Shape of each camera's picture: forced in its settings, else what it sends
  const getCameraAspect = (cameraName) => {
    const stream = streamByName.get(cameraName);
    return parseAspectRatio(cameraDisplay[cameraName]?.aspectRatio) ||
      cameraPictureAspect(stream, largestPictures[cameraName]);
  };
  getCameraAspectRef.current = getCameraAspect;
  // Cells a new camera takes; the first camera on an "auto" layout sets the cell shape
  cameraSpanRef.current = (cameraName, existingTiles) => {
    const cameraTiles = (existingTiles || [])
      .filter((tile) => tile.cameraId)
      .sort((a, b) => (a.y - b.y) || (a.x - b.x));
    if (cameraTiles.length === 0 && layoutCellAspect === 'auto') return { w: 1, h: 1 };
    // Auto cells take the shape of the layout's first camera
    const cellAspect = parseAspectRatio(layoutCellAspect) ||
      getCameraAspect(cameraTiles[0]?.cameraId) ||
      effectiveCellAspect;
    sceneContext.cellAspect = cellAspect;
    return spanForAspect(getCameraAspect(cameraName), cellAspect);
  };
  sceneContext.cellAspect = effectiveCellAspect;
  if (typeof window !== 'undefined' && window.innerHeight > 0) {
    sceneContext.viewportAspect = window.innerWidth / window.innerHeight;
  }

  // Black space around the grid so every cell keeps the cell shape (before
  // paint, so tiles glide straight to their final place)
  useLayoutEffect(() => {
    const grid = workspaceGridRef.current;
    if (!grid) return undefined;
    const applied = { x: 0, y: 0 };
    const apply = (next) => {
      if (Math.abs(next.x - applied.x) < 0.5 && Math.abs(next.y - applied.y) < 0.5) return;
      applied.x = next.x;
      applied.y = next.y;
      grid.style.setProperty('--cell-pad-x', `${next.x.toFixed(1)}px`);
      grid.style.setProperty('--cell-pad-y', `${next.y.toFixed(1)}px`);
    };
    grid.style.setProperty('--cell-pad-x', '0px');
    grid.style.setProperty('--cell-pad-y', '0px');
    if (isMobileViewport) return undefined;

    const compute = () => {
      const styles = window.getComputedStyle(grid);
      const basePadX = (Number.parseFloat(styles.paddingLeft) || 0) - applied.x;
      const basePadY = (Number.parseFloat(styles.paddingTop) || 0) - applied.y;
      apply(computeCellPadding({
        width: grid.clientWidth - (2 * basePadX),
        height: grid.clientHeight - (2 * basePadY),
        cols: cellArrangement.cols,
        rows: cellArrangement.rows,
        // Workspace tiles are spaced by margins (--tile-gap); the classic grid by CSS gap
        gap: (Number.parseFloat(styles.getPropertyValue('--tile-gap-px')) || 0) + (Number.parseFloat(styles.columnGap) || 0),
        aspect: effectiveCellAspect,
      }));
    };
    compute();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(compute);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [cellArrangement.cols, cellArrangement.rows, effectiveCellAspect, isMobileViewport, isWorkspaceMode, layoutCellSpacing, streamsToShow.length]);

  // Mouse wheel zooms the scene around the pointer (Nx Witness style)
  useEffect(() => {
    const viewport = sceneViewportRef.current;
    if (!viewport || !isWorkspaceMode || isMobileViewport) return undefined;
    const handleWheel = (event) => {
      if (event.deltaY === 0) return;
      event.preventDefault();
      // The grid stays still while a camera is moved or resized
      if (workspacePointerRef.current || expandedTileRef.current || fewTilesRef.current) return;
      if (event.ctrlKey || event.metaKey) {
        // Ctrl + wheel: more or less space between cameras (Nx Witness cell spacing)
        if (workspaceLockedRef.current) return;
        const now = Date.now();
        if (now - (wheelSpacingAtRef.current || 0) < 180) return;
        wheelSpacingAtRef.current = now;
        captureTileRects();
        setLayoutCellSpacing((previous) => stepCellSpacing(previous, event.deltaY < 0 ? 1 : -1));
        return;
      }
      const rect = viewport.getBoundingClientRect();
      const pointerX = event.clientX - rect.left;
      const pointerY = event.clientY - rect.top;
      // Past "fit" the view resists and springs back once the wheel stops
      window.clearTimeout(fitBackTimerRef.current);
      fitBackTimerRef.current = window.setTimeout(springBackToFit, SCENE_FIT_BACK_DELAY_MS);
      setSceneZoom((previous) => {
        const zoomingOut = event.deltaY > 0;
        const factor = !zoomingOut ? 1.15 : (previous.scale <= 1 ? 1 / 1.06 : 1 / 1.15);
        let scale = Math.max(SCENE_MIN_ZOOM, Math.min(SCENE_MAX_ZOOM, previous.scale * factor));
        // Zooming out from a zoomed-in view stops at "fit" first
        if (zoomingOut && previous.scale > 1 && scale < 1) scale = 1;
        if (Math.abs(scale - 1) < 0.04) scale = 1;
        if (scale === 1) return { scale: 1, x: 0, y: 0 };
        // Keep the point under the pointer where it is
        const ratio = scale / previous.scale;
        return clampSceneZoom({
          scale,
          x: pointerX - (pointerX - previous.x) * ratio,
          y: pointerY - (pointerY - previous.y) * ratio,
        }, viewport);
      });
    };
    viewport.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      viewport.removeEventListener('wheel', handleWheel);
      window.clearTimeout(fitBackTimerRef.current);
    };
  }, [captureTileRects, isMobileViewport, isWorkspaceMode]);

  // Zoom resets when another layout is opened
  useEffect(() => {
    setSceneZoom({ scale: 1, x: 0, y: 0 });
  }, [activeLayoutId]);

  // A dragged camera's preview is on screen: measure it, before the glide starts
  useLayoutEffect(() => {
    if (dragScene) workspacePointerRef.current?.onDrawn(dragScene);
  }, [dragScene]);

  // Glide tiles from where they were to their new cells (FLIP)
  useLayoutEffect(() => {
    const from = flipFromRef.current;
    const grid = workspaceGridRef.current;
    flipFromRef.current = null;
    if (!from || !grid || typeof Element === 'undefined' || !Element.prototype.animate) return;
    const zoom = sceneZoomRef.current.scale || 1;
    const easing = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
    // New cameras fade in one after another, in the order they were added
    let entering = 0;
    const elements = [...grid.querySelectorAll('[data-tile-id]')]
      // A dragged camera follows the pointer
      .filter((element) => element.dataset.tileId !== workspacePointerRef.current?.instanceId);
    // A glide still running would be measured as the final place
    elements.forEach((element) => element.getAnimations().forEach((animation) => {
      if (animation.id === SCENE_GLIDE_ID) animation.cancel();
    }));
    elements.forEach((element) => {
      const first = from[element.dataset.tileId];
      const last = element.getBoundingClientRect();
      if (!last.width || !last.height) return;
      if (!first) {
        const isBack = first === null;
        element.animate([{ opacity: 0, transform: 'scale(0.92)' }, { opacity: 1, transform: 'none' }], {
          duration: 280,
          delay: isBack ? 0 : Math.min(entering, 12) * 70,
          easing,
          fill: 'backwards',
        });
        if (!isBack) entering += 1;
        return;
      }
      const dx = (first.left - last.left) / zoom;
      const dy = (first.top - last.top) / zoom;
      const sx = first.width / last.width;
      const sy = first.height / last.height;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.01 && Math.abs(sy - 1) < 0.01) return;
      element.animate([
        { transformOrigin: '0 0', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
        { transformOrigin: '0 0', transform: 'none' },
      ], { id: SCENE_GLIDE_ID, duration: 260, easing });
    });
  }, [dragScene, sceneTiles, workspaceGridCols, workspaceGridRows, effectiveCellAspect, layoutCellSpacing]);

  // A camera grows out of its place, and shrinks back into it
  useLayoutEffect(() => {
    const from = expandFromRef.current;
    const grid = workspaceGridRef.current;
    expandFromRef.current = null;
    // On a phone the cameras are a list: back to where it was
    if (from && isMobileViewport) window.scrollTo(0, expandedTile ? 0 : scrollBeforeRef.current);
    if (!from || !grid?.contains(from.frame) || !from.rect.width || typeof from.frame.animate !== 'function') return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const { frame, rect: first } = from;
    const tile = frame.closest('.live-workspace-tile');
    frame.getAnimations().forEach((animation) => { if (animation.id === EXPAND_ID) animation.cancel(); });
    // Before measuring: a zoomed scene must be at its final zoom
    grid.dataset.growing = 'true';
    tile.dataset.growing = 'true';
    const last = frame.getBoundingClientRect();
    const zoom = expandedTile ? 1 : sceneZoomRef.current.scale || 1;
    const animation = frame.animate([
      { transformOrigin: '0 0', transform: `translate(${(first.left - last.left) / zoom}px, ${(first.top - last.top) / zoom}px) scale(${first.width / last.width}, ${first.height / last.height})` },
      { transformOrigin: '0 0', transform: 'none' },
    ], { id: EXPAND_ID, duration: EXPAND_MS, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
    const done = () => {
      // Turned around halfway: the next one is running
      if (frame.getAnimations().some(({ id, playState }) => id === EXPAND_ID && playState === 'running')) return;
      delete grid.dataset.growing;
      delete tile.dataset.growing;
    };
    animation.onfinish = done;
    animation.oncancel = done;
  }, [expandedLiveKey]);

  // The unsaved workspace remembers its cell shape and spacing in this browser
  useEffect(() => {
    if (activeLayoutId) return;
    try {
      localStorage.setItem(LIVE_CELL_ASPECT_STORAGE_KEY, layoutCellAspect);
      localStorage.setItem(LIVE_CELL_SPACING_STORAGE_KEY, layoutCellSpacing);
    } catch {}
  }, [activeLayoutId, layoutCellAspect, layoutCellSpacing]);

  // The timeline shows the expanded or selected camera, or the only one on the layout; otherwise
  // all together. The same camera is the one the user hears.
  const cameraTiles = sceneTiles.filter((tile) => streamByName.has(tile.cameraId));
  const timelineTile = expandedTile || (cameraTiles.length === 1
    ? cameraTiles[0]
    : (selectedTileIds.length === 1 && cameraTiles.find((tile) => tile.instanceId === selectedTileIds[0])) || null);

  // Only what is looked at: the others must not decide what can be played
  const timelineCameras = expandedTile ? [expandedTile.cameraId] : [...new Set(cameraTiles.map((tile) => tile.cameraId))];

  // The layout is behind what is looked at: nothing here may change it
  const isLayoutBehind = Boolean(fewTiles || expandedTile);
  const crumbs = [
    fewTiles && { label: `${fewTiles.length} camera${fewTiles.length === 1 ? '' : 's'}`, onSelect: expandedTile ? () => expandTile(null) : null },
    expandedTile && { label: expandedTile.cameraId },
  ].filter(Boolean);
  // One list, always in the same order: a video that moves in the page stops
  const fewById = new Map((fewTiles || []).map((tile) => [tile.instanceId, tile]));
  const renderedTiles = !fewTiles ? workspaceTiles : [
    ...workspaceTiles.map((tile) => fewById.get(tile.instanceId) || { ...tile, isWaiting: true, keptAliveCount: workspaceTiles.length }),
    ...fewTiles.filter((tile) => !workspaceTiles.some(({ instanceId }) => instanceId === tile.instanceId)),
  ];

  // Coming back to Live View always starts live
  useEffect(() => () => {
    returnToLive();
    clearFootage();
  }, []);

  const gridHasEmptySlots = !isWorkspaceMode
    && !isLoadingStreams
    && !isLoading
    && !streamsError
    && streams.length > 0
    && streamsToShow.length > 0
    && streamsToShow.length < maxStreams;

  return (
    <section
      id="live-page"
      className={`page ${isFullscreen ? 'fullscreen-mode' : ''} ${isWorkspaceMode ? `has-timeline ${timelineOpen ? '' : 'is-timeline-closed'}` : ''}`}
    >
      {/* Include the SnapshotManager component */}
      <SnapshotManager />
      {/* Include the FullscreenManager component */}
      <FullscreenManager
        isFullscreen={isFullscreen}
        setIsFullscreen={setIsFullscreen}
        targetId="live-page"
      />

      <div className="ui-card page-header live-toolbar flex justify-between items-center mb-4 p-4" style={{ position: 'relative', zIndex: 10, pointerEvents: 'auto' }}>
        <div className="flex items-center gap-3">
          <h2 className="ui-page-title whitespace-nowrap">{t('live.liveView')}</h2>
          {/* View-mode tab strip: WebRTC | HLS | MSE */}
          <div className="segmented" role="group" aria-label="Stream protocol" style={{ position: 'relative', zIndex: 50 }}>
            {isWebRTC ? (
              <span className="segmented-item is-active select-none" aria-current="true">
                WebRTC
              </span>
            ) : !isWebRTCDisabled && (
              <a
                href="/index.html"
                className="segmented-item"
              >
                WebRTC
              </a>
            )}
            {isWebRTC ? (
              <a
                href="/hls.html"
                className="segmented-item"
              >
                {t('live.hlsShort')}
              </a>
            ) : (
              <button
                type="button"
                className="segmented-item"
                aria-pressed={!useMSE}
                onClick={() => {
                  if (useMSE) {
                    setUseMSE(false);
                    const url = new URL(window.location);
                    url.searchParams.delete('mode');
                    window.history.replaceState({}, '', url);
                  }
                }}
              >
                {t('live.hlsShort')}
              </button>
            )}
            {go2rtcAvailable && (
              isWebRTC ? (
                <a
                  href="/hls.html?mode=mse"
                  className="segmented-item"
                >
                  {t('live.mseShort')}
                </a>
              ) : (
                <button
                  type="button"
                  className="segmented-item"
                  aria-pressed={useMSE}
                  onClick={() => {
                    if (!useMSE) {
                      setUseMSE(true);
                      const url = new URL(window.location);
                      url.searchParams.set('mode', 'mse');
                      window.history.replaceState({}, '', url);
                    }
                  }}
                >
                  {t('live.mseShort')}
                </button>
              )
            )}
          </div>
        </div>
        <div className="controls flex items-center space-x-2">
          {buildingTree.length > 0 && (
            <div className="flex items-center gap-1.5">
              <label htmlFor="building-filter" className="text-xs text-muted-foreground whitespace-nowrap">{t('sidebar.buildings')}</label>
              <select
                id="building-filter"
                className="select"
                value={selectedBuildingTag}
                onChange={(e) => { setTagFilter(e.target.value); setCurrentPage(0); }}
              >
                <option value="">{t('live.allBuildings')}</option>
                {buildingTree.map((building) => (
                  <option key={building.key} value={building.tag}>{building.name} ({building.cameraCount})</option>
                ))}
              </select>
            </div>
          )}

          {selectedBuilding?.areas?.some((area) => area.tag) && (
            <div className="flex items-center gap-1.5">
              <label htmlFor="area-filter" className="text-xs text-muted-foreground whitespace-nowrap">{t('streamsConfig.area')}</label>
              <select
                id="area-filter"
                className="select"
                value={selectedAreaTag}
                onChange={(e) => { setTagFilter(e.target.value || selectedBuildingTag); setCurrentPage(0); }}
              >
                <option value="">{t('live.allAreas')}</option>
                {selectedBuilding.areas.filter((area) => area.tag).map((area) => (
                  <option key={area.key} value={area.tag}>{area.name} ({area.cameras.length})</option>
                ))}
              </select>
            </div>
          )}

          {!isWorkspaceMode && (
            <div className="flex items-center gap-1.5">
              <label className="text-sm whitespace-nowrap">{t('live.layout')}:</label>
              <GridPicker
                cols={cols}
                rows={rows}
                onSelect={(c, r) => {
                  setCols(c);
                  setRows(r);
                  setWorkspaceTiles((previousTiles) => reflowWorkspaceTiles(previousTiles, c));
                  setCurrentPage(0);
                  setAutoGrid(false);
                  setWorkspaceAutoGrid(false);
                }}
                maxCells={orderedStreams.length}
              />
            </div>
          )}

          {!isWorkspaceMode && isSingleStream && (
            <div className="flex items-center gap-1.5">
              <label htmlFor="stream-selector" className="text-sm whitespace-nowrap">{isWebRTC ? t('live.stream') : t('nav.streams')}:</label>
              <select
                id="stream-selector"
                className="select"
                value={selectedStream}
                onChange={(e) => setSelectedStream(e.target.value)}
              >
                {orderedStreams.map(stream => (
                  <option key={stream.name} value={stream.name}>{stream.name}</option>
                ))}
              </select>
            </div>
          )}

          <button
            type="button"
            className="btn btn-ghost btn-circle"
            aria-pressed={showControls}
            onClick={() => setShowControls(v => !v)}
            title={showControls ? t('live.hideStreamControls') : t('live.showStreamControls')}
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none"
                 stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="4" y1="21" x2="4" y2="14"></line>
              <line x1="4" y1="10" x2="4" y2="3"></line>
              <line x1="12" y1="21" x2="12" y2="12"></line>
              <line x1="12" y1="8" x2="12" y2="3"></line>
              <line x1="20" y1="21" x2="20" y2="16"></line>
              <line x1="20" y1="12" x2="20" y2="3"></line>
              <line x1="1" y1="14" x2="7" y2="14"></line>
              <line x1="9" y1="8" x2="15" y2="8"></line>
              <line x1="17" y1="16" x2="23" y2="16"></line>
              {!showControls && <line x1="2" y1="22" x2="22" y2="2" stroke="currentColor" strokeWidth="2"></line>}
            </svg>
          </button>

          {/* Deferred for this version: detection UI hidden, backend kept */}
          {
          // <button
          //   type="button"
          //   className="btn btn-ghost btn-circle"
          //   aria-pressed={showDetections}
          //   onClick={() => setShowDetections(v => !v)}
          //   title={showDetections ? t('live.hideAllDetectionOverlays') : t('live.showAllDetectionOverlays')}
          // >
          //   {/* Eye icon for detection overlay toggle */}
          //   <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none"
          //        stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          //     <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
          //     <circle cx="12" cy="12" r="3"/>
          //     {!showDetections && <line x1="2" y1="22" x2="22" y2="2" stroke="currentColor" strokeWidth="2"></line>}
          //   </svg>
          // </button>
          }

          {!isWorkspaceMode && orderedStreams.length > 1 && (
            <button
              type="button"
            className="btn btn-ghost btn-circle"
            aria-pressed={reorderMode}
              onClick={toggleReorderMode}
              title={reorderMode ? t('live.exitReorderMode') : t('live.dragToReorderCameras')}
            >
              {/* Drag-handle dots icon */}
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24"
                   fill="currentColor" stroke="none">
                <circle cx="9"  cy="5"  r="1.6"/><circle cx="15" cy="5"  r="1.6"/>
                <circle cx="9"  cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/>
                <circle cx="9"  cy="19" r="1.6"/><circle cx="15" cy="19" r="1.6"/>
              </svg>
            </button>
          )}

          {reorderMode && (
            <button
              className="btn btn-ghost btn-circle"
              onClick={resetOrder}
              title={t('live.resetCameraOrder')}
            >
              {/* Reset / circular-arrow icon */}
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24"
                   fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="1 4 1 10 7 10"/>
                <path d="M3.51 15a9 9 0 1 0 .49-4.95"/>
              </svg>
            </button>
          )}

          <button
            id="fullscreen-btn"
            className="btn btn-ghost btn-circle"
            onClick={() => toggleFullscreen()}
            title={isWebRTC ? t('live.toggleFullscreen') : t('timeline.fullscreen')}
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"
                 stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path
                d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"></path>
            </svg>
          </button>
        </div>
      </div>

      <div className="live-workspace-shell">
        <div className="live-workspace-main">
          <LiveTabHeader
            tabs={layoutTabs.map((tab) => {
              const tabLayout = tab.layoutId ? liveLayouts.layouts.find((layout) => layout.id === tab.layoutId) : null;
              return {
                key: tab.key,
                layoutId: tab.layoutId,
                name: tabLayout?.name || tab.title,
                isDraft: tab.key === activeTabKey ? isActiveDraft : Boolean(tab.draft),
                isTemporary: tab.temporary,
                isLocked: tabLayout?.locked,
              };
            })}
            activeKey={activeTabKey}
            onSelect={switchToLayoutTab}
            onKeep={(key) => setLayoutTabs((tabs) => keepTab(tabs, key))}
            onClose={closeLayoutTab}
            onMove={(key, index) => setLayoutTabs((tabs) => moveTab(tabs, key, index))}
            onNew={() => showNewView({ empty: true })}
            isPlain={isSingleNewView(layoutTabs)}
            crumbs={crumbs}
            onShowAll={showWholeLayout}
            onMenu={(event, key) => {
              if (key !== activeTabKey) switchToLayoutTab(key);
              setTabContextMenu(getMenuPlace(event));
            }}
          >
            <div className="live-workspace-header-actions">
              {canShowSelected && (
                <button type="button" className="live-layout-save" data-testid="show-selected-cameras" title="Show only these cameras (Enter)" onClick={() => showOnlyIds(selectedTileIds)}>
                  Show {selectedTileIds.length} cameras
                </button>
              )}
              {isLayoutBehind && (
                <button type="button" className="live-layout-discard" data-testid="show-all-cameras" title="Go back (Esc)" onClick={() => (expandedTile ? expandTile(null) : showWholeLayout())}>
                  {expandedTile && fewTiles ? `Back to ${fewTiles.length} cameras` : `Show all ${workspaceTiles.length} cameras`}
                </button>
              )}
              {isLayoutBehind ? null : isSharedLayout ? (
                <span className="live-layout-status" title="Shared with you: view only. Use Save a copy in the layout list to make your own.">View only</span>
              ) : isLockedLayout ? (
                <span className="live-layout-status" title="Unlock it from its menu in the layout list to change it">Locked</span>
              ) : !activeLayoutId ? (viewHasCameras && (
                <div className="live-layout-draft-actions" data-testid="new-view-actions">
                  <button type="button" className="live-layout-discard" data-testid="new-view-clear" title="Take all cameras off this view" onClick={() => resetCurrentWorkspaceLayout()}>
                    Clear
                  </button>
                  <button type="button" className="live-layout-discard" data-testid="new-view-save" title="Keep this set of cameras as a layout (Ctrl+S)" onClick={() => saveCurrentWorkspaceLayout()}>
                    Save as layout
                  </button>
                </div>
              )) : isActiveDraft ? (
                <div className="live-layout-draft-actions" data-testid="layout-draft-actions">
                  <span className="live-layout-status is-draft">Unsaved changes</span>
                  <button type="button" className="live-layout-discard" data-testid="layout-discard" onClick={() => discardActiveTabChanges()}>
                    Discard
                  </button>
                  <button type="button" className="live-layout-save" data-testid="layout-save" title="Save (Ctrl+S)" onClick={() => saveCurrentWorkspaceLayout()}>
                    Save
                  </button>
                </div>
              ) : null}
              {!isLayoutBehind && <div className="live-display-menu-wrap">
                <button
                  type="button"
                  className="live-display-button"
                  data-testid="display-menu-button"
                  aria-haspopup="dialog"
                  aria-expanded={displayMenuOpen}
                  disabled={workspaceLocked}
                  title={workspaceLocked ? lockedReasonRef.current : 'Cell shape, spacing and background'}
                  onClick={() => setDisplayMenuOpen((open) => !open)}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
                    <path d="M2.5 5h5M11.5 5h2M2.5 11h2M8.5 11h5" />
                    <circle cx="9.5" cy="5" r="1.8" />
                    <circle cx="6.5" cy="11" r="1.8" />
                  </svg>
                  <span>Display</span>
                </button>
                {displayMenuOpen && !workspaceLocked && (
                  // Stays open, so options can be compared on the cameras behind it
                  <div className="live-display-menu" role="dialog" aria-label="Display" data-testid="display-menu">
                    {renderDisplayOptions('Cell shape', CELL_ASPECT_OPTIONS.map((option) => ({
                      label: option === 'auto' ? 'Auto' : option,
                      title: option === 'auto' ? 'Same shape as the first camera' : `${option} cells`,
                      isActive: layoutCellAspect === option,
                      onSelect: () => { captureTileRects(); setLayoutCellAspect(option); },
                    })))}
                    {renderDisplayOptions('Spacing', CELL_SPACING_OPTIONS.map((option) => ({
                      label: option.charAt(0).toUpperCase() + option.slice(1),
                      title: 'Also Ctrl + mouse wheel',
                      isActive: layoutCellSpacing === option,
                      onSelect: () => { captureTileRects(); setLayoutCellSpacing(option); },
                    })), 'is-four')}
                    {activeLayoutId && activeLayout?.background && renderDisplayOptions('Background opacity', [0.3, 0.6, 1].map((opacity) => ({
                      label: `${Math.round(opacity * 100)}%`,
                      isActive: Math.abs((activeLayout.background.opacity || 0.6) - opacity) < 0.01,
                      onSelect: () => updateLayout(activeLayoutId, { background: { ...activeLayout.background, opacity } }),
                    })))}
                    {activeLayoutId && (
                      <div className="live-display-background">
                        <button type="button" data-testid="layout-background-set" onClick={() => backgroundInputRef.current?.click()}>
                          {activeLayout?.background ? 'Change background…' : 'Set background…'}
                        </button>
                        {activeLayout?.background && (
                          <button type="button" data-testid="layout-background-remove" onClick={() => removeLayoutBackground()}>
                            Remove background
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>}
            </div>
          </LiveTabHeader>

        <input
          ref={backgroundInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          data-testid="layout-background-file"
          style={{ display: 'none' }}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) uploadLayoutBackground(file);
          }}
        />
        {tabContextMenu && (
          <SidebarMenu
            place={tabContextMenu}
            testId="layout-tab-menu"
            onClose={() => setTabContextMenu(null)}
            sections={[
              [
                activeLayout && {
                  label: 'Rename',
                  testId: 'layout-tab-rename',
                  disabled: workspaceLocked,
                  title: workspaceLocked ? lockedReasonRef.current : undefined,
                  onSelect: () => askForLayoutName(activeLayout),
                },
                {
                  label: 'Save layout as…',
                  onSelect: () => askForLayoutCopy(activeLayout?.name ? `${activeLayout.name} Copy` : ''),
                },
              ],
              layoutTabs.length > 1 && [
                { label: 'Move left', disabled: activeTabIndex === 0, onSelect: () => setLayoutTabs((tabs) => moveTab(tabs, activeTabKey, activeTabIndex - 1)) },
                { label: 'Move right', disabled: activeTabIndex === layoutTabs.length - 1, onSelect: () => setLayoutTabs((tabs) => moveTab(tabs, activeTabKey, activeTabIndex + 1)) },
              ],
              [{
                label: 'Close other tabs',
                disabled: layoutTabs.length < 2,
                onSelect: () => {
                  // Tabs with unsaved changes stay open
                  const tabs = tabsWithCurrentDraft();
                  setLayoutTabs(tabs.filter((tab) => tab.key === activeTabKey || tab.draft));
                },
              }],
            ].filter(Boolean)}
          />
        )}
        {closeTabPrompt && (
          <Dialog
            data-testid="close-tab-dialog"
            title={`Save changes to "${activeLayout?.name || activeTab?.title}"?`}
            onClose={() => setCloseTabPrompt(null)}
          >
            <DialogBody>
              <p>{activeLayout ? 'This layout has unsaved changes.' : 'These cameras are not saved as a layout.'} If you close it without saving, they are lost.</p>
            </DialogBody>
            <DialogFooter>
              <Button data-testid="close-tab-cancel" onClick={() => setCloseTabPrompt(null)}>Cancel</Button>
              <Button data-testid="close-tab-discard" onClick={() => {
                const { key } = closeTabPrompt;
                setCloseTabPrompt(null);
                closeLayoutTab(key, { force: true });
              }}>Don't save</Button>
              <Button variant="primary" data-testid="close-tab-save" onClick={async () => {
                const { key } = closeTabPrompt;
                const saved = await saveCurrentWorkspaceLayout();
                if (!saved) return;
                setCloseTabPrompt(null);
                closeLayoutTab(key, { force: true });
              }}>Save</Button>
            </DialogFooter>
          </Dialog>
        )}
        {layoutNameRequest && (
          <LayoutNameDialog
            {...layoutNameRequest}
            onClose={(saved) => {
              setLayoutNameRequest(null);
              layoutNameRequest.done(saved);
            }}
          />
        )}
        {layoutToShare && (
          <div className="live-share-dialog-backdrop" role="presentation" onClick={() => setLayoutToShare(null)}>
            <div className="live-share-dialog" role="dialog" aria-modal="true" aria-labelledby="live-share-title" onClick={(event) => event.stopPropagation()}>
              <h3 id="live-share-title">Share "{layoutToShare.name}"</h3>
              <p>People you share with see this layout in their list. They can watch it but not change it.</p>
              {shareUsers.length === 0 ? (
                <p className="live-share-empty">There are no other users yet. Add users under Users.</p>
              ) : (
                <ul>
                  {shareUsers.map((user) => (
                    <li key={user.id}>
                      <label>
                        <input
                          type="checkbox"
                          data-share-user={user.username}
                          checked={shareSelection.includes(Number(user.id))}
                          onChange={(event) => {
                            const id = Number(user.id);
                            setShareSelection((previous) => (event.currentTarget.checked
                              ? [...previous.filter((value) => value !== id), id]
                              : previous.filter((value) => value !== id)));
                          }}
                        />
                        <span>{user.username}</span>
                        <span className="live-share-role">{user.role_name || ''}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
              <div className="live-share-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setLayoutToShare(null)}>Cancel</button>
                <button type="button" className="btn btn-primary" data-testid="layout-share-save" onClick={saveShareSelection}>Save</button>
              </div>
            </div>
          </div>
        )}
        {tileContextMenu && (
          <SidebarMenu
            place={tileContextMenu.place}
            testId="tile-context-menu"
            title={tileContextMenu.ids.length === 1
              ? (sceneTiles.find((tile) => tile.instanceId === tileContextMenu.ids[0])?.cameraId || '1 camera selected')
              : `${tileContextMenu.ids.length} cameras selected`}
            onClose={() => setTileContextMenu(null)}
            sections={[
              [tileContextMenu.ids.length < sceneTiles.length && {
                label: tileContextMenu.ids.length === 1 ? 'Show only this camera' : `Show only these ${tileContextMenu.ids.length}`,
                shortcut: 'Enter',
                testId: 'tile-context-show-only',
                onSelect: () => showOnlyIds(tileContextMenu.ids),
              }, tileContextMenu.ids.length < sceneTiles.length && {
                label: 'Select all',
                shortcut: 'Ctrl+A',
                onSelect: () => setSelectedTileIds(sceneTiles.map((tile) => tile.instanceId)),
              }],
              [fewTiles ? {
                label: 'Remove from this view',
                shortcut: 'Del',
                testId: 'tile-context-remove',
                onSelect: () => removeFromFew(tileContextMenu.ids),
              } : {
                label: 'Remove from layout',
                shortcut: 'Del',
                testId: 'tile-context-remove',
                disabled: workspaceLocked,
                title: workspaceLocked ? lockedReasonRef.current : undefined,
                onSelect: () => removeSelectedTiles(tileContextMenu.ids),
              }],
            ]}
          />
        )}
        <div
          ref={sceneViewportRef}
          className={`live-scene-viewport ${isWorkspaceMode && sceneZoom.scale > 1.001 ? 'is-zoomed' : ''} ${dragScene ? 'is-editing-scene' : ''}`}
          onPointerDownCapture={(event) => {
            // Dragging keeps the browser from moving the focus here, so keys would
            // still go to the button or search box used before
            if (!event.target.closest('button, input, select, textarea, a')) document.activeElement?.blur?.();
          }}
          onPointerDown={(event) => {
            if (!isWorkspaceMode || expandedTile) return;
            const onEmptySpace = !event.target.closest('.live-workspace-tile, button, input, select, textarea, .sidebar-menu, .live-scene-zoom-badge');
            const onCamera = Boolean(event.target.closest('.live-workspace-tile')) &&
              !event.target.closest('button, input, select, textarea, .stream-controls, .live-workspace-resize-handle');
            if (event.button === 0 && (onEmptySpace || (event.shiftKey && onCamera))) {
              // Drag a box to select cameras (Shift also starts it over a camera).
              // Ctrl/Shift keep the cameras already selected.
              startSelectionBox(event);
              return;
            }
            // Right or middle drag on empty space moves around a zoomed scene
            if (!onEmptySpace || sceneZoomRef.current.scale <= 1.001 || (event.button !== 1 && event.button !== 2)) return;
            event.preventDefault();
            const startX = event.clientX;
            const startY = event.clientY;
            const startZoom = sceneZoomRef.current;
            let panned = false;
            sceneViewportRef.current?.classList.add('is-panning');
            const move = (moveEvent) => {
              if (Math.abs(moveEvent.clientX - startX) + Math.abs(moveEvent.clientY - startY) > 4) panned = true;
              setSceneZoom(clampSceneZoom({
                ...startZoom,
                x: startZoom.x + (moveEvent.clientX - startX),
                y: startZoom.y + (moveEvent.clientY - startY),
              }, sceneViewportRef.current));
            };
            const up = () => {
              sceneViewportRef.current?.classList.remove('is-panning');
              window.removeEventListener('pointermove', move);
              window.removeEventListener('pointerup', up);
              // No browser menu after a right-drag pan
              if (panned) {
                const block = (menuEvent) => menuEvent.preventDefault();
                window.addEventListener('contextmenu', block, { capture: true, once: true });
                window.setTimeout(() => window.removeEventListener('contextmenu', block, { capture: true }), 300);
              }
            };
            window.addEventListener('pointermove', move);
            window.addEventListener('pointerup', up);
          }}
          onDragOver={(event) => {
            if (Array.from(event.dataTransfer.types || []).includes(LAYOUT_DRAG_TYPE)) {
              event.preventDefault();
              event.dataTransfer.dropEffect = 'copy';
              setDraggedLayout((current) => (current && !current.isOver ? { ...current, isOver: true } : current));
              return;
            }
            if (reorderMode || !Array.from(event.dataTransfer.types || []).includes('application/x-oneberry-camera')) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = isViewLocked ? 'none' : 'copy';
            previewCameraDrop(event);
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget)) return;
            setCameraDropPreview(null);
            setDraggedLayout((current) => (current ? { ...current, isOver: false } : current));
          }}
          onDrop={(event) => {
            setCameraDropPreview(null);
            setDraggedCameras([]);
            setDraggedLayout(null);
            const layoutId = event.dataTransfer.getData(LAYOUT_DRAG_TYPE);
            if (layoutId) {
              event.preventDefault();
              openLayoutInTab(layoutId, true);
              return;
            }
            if (reorderMode || isViewLocked) return;
            const cameraNames = getDraggedCameraNames(event.dataTransfer);
            if (cameraNames.length === 0) return;
            event.preventDefault();
            if (fewTiles) {
              addToFew(cameraNames.filter((name) => streamByName.has(name)));
              return;
            }
            const placement = getWorkspaceGridPoint(event);
            setSelectedTileIds([]);
            cameraNames.forEach((cameraName, index) => {
              addWorkspaceTile(cameraName, index === 0 ? placement : null, { autoFit: false });
            });
          }}
          onDblClick={(event) => {
            if (!isWorkspaceMode || event.target.closest('.live-workspace-tile')) return;
            setSceneZoom({ scale: 1, x: 0, y: 0 });
          }}
        >
        {draggedLayout && (
          <div className={`live-drop-area ${draggedLayout.isOver ? 'is-over' : ''}`} data-testid="live-layout-drop-area" aria-hidden="true">
            <span className="live-drop-label">{draggedLayout.isOver ? 'Release' : 'Drag here'} to open {draggedLayout.name}</span>
          </div>
        )}
        {draggedCameras.length > 0 && (
          <div
            className={`live-drop-area ${cameraDropPreview ? 'is-over' : ''} ${isViewLocked ? 'is-locked' : ''}`}
            data-testid="live-drop-area"
            aria-hidden="true"
          >
            {!isViewLocked && cameraDropPreview?.area && (
              <div
                className="live-drop-cell"
                data-testid="live-drop-cell"
                style={{
                  left: `${cameraDropPreview.area[0]}px`,
                  top: `${cameraDropPreview.area[1]}px`,
                  width: `${cameraDropPreview.area[2]}px`,
                  height: `${cameraDropPreview.area[3]}px`,
                }}
              />
            )}
            <span className="live-drop-label">
              {isViewLocked
                ? lockedReasonRef.current
                : `${cameraDropPreview ? 'Release' : 'Drag here'} to add ${draggedCameras.length === 1 ? draggedCameras[0] : `${draggedCameras.length} cameras`}${fewTiles ? ' to this view' : ''}`}
            </span>
          </div>
        )}
        {isWorkspaceMode && selectionBox && (
          <div
            className="live-scene-selection-box"
            aria-hidden="true"
            data-testid="scene-selection-box"
            style={{
              left: `${selectionBox.left}px`,
              top: `${selectionBox.top}px`,
              width: `${selectionBox.width}px`,
              height: `${selectionBox.height}px`,
            }}
          />
        )}
        {isWorkspaceMode && pushedEdge && (
          // A row or column opens here if the camera is held a moment longer
          <div className={`live-scene-edge is-${pushedEdge}`} aria-hidden="true" data-testid="scene-edge" />
        )}
        <div
          // Without a key, elements shown before it (edge bar, selection box) could
          // take its place, and every camera would reconnect
          key="video-grid"
          id="video-grid"
          ref={workspaceGridRef}
          className={`video-container ${isWorkspaceMode ? 'is-workspace-grid' : gridHasEmptySlots ? 'is-partial-grid' : 'is-filled-grid'} ${visibleWorkspaceTileCount === 1 ? 'is-single-camera' : ''} ${isMobileViewport && isWorkspaceMode ? 'is-mobile-workspace-stack' : ''} ${movingTileId ? 'is-moving-tile' : ''} ${expandedTile ? 'has-expanded' : ''}`}
          style={{
            '--grid-cols': workspaceGridCols,
            '--grid-rows': workspaceGridRows,
            ...(isWorkspaceMode ? { '--tile-gap-px': `${CELL_SPACING_PX[layoutCellSpacing] ?? 8}px` } : {}),
            ...(isWorkspaceMode ? {
              transform: !isLayoutBehind && Math.abs(sceneZoom.scale - 1) > 0.001 ? `translate(${sceneZoom.x}px, ${sceneZoom.y}px) scale(${sceneZoom.scale})` : 'none',
              transformOrigin: '0 0',
            } : {}),
            ...(activeLayout?.background && !isLayoutBehind ? {
              // Map or floor plan behind the cameras, dimmed by its opacity
              backgroundImage: `linear-gradient(rgba(0, 0, 0, ${(1 - (activeLayout.background.opacity || 0.6)).toFixed(2)}), rgba(0, 0, 0, ${(1 - (activeLayout.background.opacity || 0.6)).toFixed(2)})), url(/api/live-layouts/${encodeURIComponent(activeLayout.id)}/background?v=${activeLayout.background.version})`,
              backgroundSize: 'contain',
              backgroundPosition: 'center',
              backgroundRepeat: 'no-repeat',
              backgroundOrigin: 'content-box',
              backgroundClip: 'content-box',
              backgroundColor: '#000',
            } : {}),
          }}
          data-has-background={activeLayout?.background ? 'true' : undefined}
        >
          {isLoadingStreams ? (
              <div className="flex justify-center items-center col-span-full row-span-full h-64 w-full" style={{ pointerEvents: 'none', zIndex: 1 }}>
                <div className="flex flex-col items-center justify-center py-8">
                <div
                  className="inline-block animate-spin rounded-full border-4 border-secondary border-t-primary w-16 h-16"></div>
                <p className="mt-4 text-muted-foreground">{t('live.loadingStreams')}</p>
              </div>
            </div>
          ) : isLoading ? (
            <div
                className="flex justify-center items-center col-span-full row-span-full h-64 w-full"
                style={{
                  pointerEvents: 'none',
                  position: 'relative',
                  zIndex: 1
                }}
            >
              <div className="flex flex-col items-center justify-center py-8">
                <div
                  className="inline-block animate-spin rounded-full border-4 border-secondary border-t-primary w-16 h-16"></div>
                <p className="mt-4 text-muted-foreground">{t('live.loadingStreams')}</p>
              </div>
            </div>
          ) : (streamsError) ? (
            <LiveEmptyState
              t={t}
              title={t('live.unableToLoadCameraViews')}
              message={t('live.errorLoadingStreams', { message: streamsError.message })}
              actionOnClick={() => window.location.reload()}
              actionLabel={t('common.retry')}
            />
          ) : streams.length === 0 ? (
            <LiveEmptyState
              t={t}
              title={t('live.noCameraViewsTitle')}
              message={t('live.noCameraViewsMessage')}
              actionOnClick={() => window.dispatchEvent(new CustomEvent('oneberry:camera-dialog', { detail: { action: 'add' } }))}
              actionLabel={t('live.configureStreams')}
              secondaryText={t('live.noCameraViewsSecondary')}
            />
          ) : isWorkspaceMode && workspaceTiles.length === 0 ? (
            <LiveEmptyState
              t={t}
              title={t('live.emptyWorkspaceTitle')}
              message={t('live.emptyWorkspaceMessage')}
              secondaryText={t('live.emptyWorkspaceSecondary')}
            />
          ) : !isWorkspaceMode && streamsToShow.length === 0 ? (
            <LiveEmptyState
              t={t}
              title={t('live.noVisibleCameraViewsTitle')}
              message={t('live.noVisibleCameraViewsMessage')}
              secondaryText={t('live.noVisibleCameraViewsSecondary')}
            />
          ) : null}
          {/* One list for the cameras on screen and the hidden cameras of tabs
              kept alive, so a camera keeps playing when its tab comes back */}
          {!isLoadingStreams && !isLoading && !streamsError && streams.length > 0 && (
            [...(isWorkspaceMode ? renderedTiles : streamsToShow), ...(isWorkspaceMode ? keptAliveTileEntries : [])].map((item, index) => {
                const keptAliveTabKey = isWorkspaceMode ? (item?.keptAliveTabKey || '') : '';
                // Behind a few cameras: as in a tab in the background
                const isWaiting = isWorkspaceMode && Boolean(item?.isWaiting);
                const isKeptAlive = Boolean(keptAliveTabKey) || isWaiting;
                const workspaceTile = isWorkspaceMode ? item : null;
                const cell = workspaceTile && !isKeptAlive ? shownCells(workspaceTile) : null;
                const stream = isWorkspaceMode ? streamByName.get(workspaceTile?.cameraId) : item;
                const tileInstanceId = isWorkspaceMode ? workspaceTile?.instanceId : '';
                if (!stream) return null;
                const VideoCell = isWebRTC ? WebRTCVideoCell : useMSE ? MSEVideoCell : HLSVideoCell;
                const initDelay = isWorkspaceMode
                  ? 0
                  : getLiveInitDelay({
                    isWebRTC,
                    useMSE,
                    go2rtcAvailable,
                    index,
                    totalStreams: streamsToShow.length,
                  });
                const liveKey = isWorkspaceMode ? `${keptAliveTabKey || activeTabKey}|${tileInstanceId}` : stream.name;
                // Global index in orderedStreams for drag-and-drop (pagination offset)
                const globalIndex = currentPage * maxStreams + index;

                return (
                  <div
                    key={liveKey}
                    data-live-tile={isKeptAlive ? undefined : liveKey}
                    data-tile-id={!isKeptAlive && tileInstanceId ? tileInstanceId : undefined}
                    data-kept-alive-tab={keptAliveTabKey || undefined}
                    data-waiting-tile={isWaiting ? tileInstanceId : undefined}
                    className={isKeptAlive ? 'live-workspace-tile-kept-alive' : `live-workspace-tile ${removingTileIds.has(tileInstanceId) ? 'is-removing' : ''} ${tileInstanceId && selectedTileIds.includes(tileInstanceId) ? 'is-selected' : ''} ${tileInstanceId && movingTileId === tileInstanceId ? 'is-moving' : ''} ${tileInstanceId && resizingTileId === tileInstanceId ? 'is-resizing' : ''} ${expandedLiveKey === liveKey ? 'is-expanded' : ''}`}
                    style={{
                      position: 'relative',
                      ...(cell || {}),
                    }}
                    draggable={!isWorkspaceMode && reorderMode}
                    onDragStart={!isWorkspaceMode && reorderMode ? () => handleDragStart(globalIndex) : undefined}
                    onDragOver={!isWorkspaceMode && reorderMode ? (e) => handleDragOver(e, globalIndex) : undefined}
                    onDrop={!isWorkspaceMode && reorderMode ? handleDrop : undefined}
                    onDragEnd={!isWorkspaceMode && reorderMode ? handleDragEnd : undefined}
                    onPointerDown={!isKeptAlive && isWorkspaceMode && workspaceTile ? (event) => startWorkspacePointer(event, workspaceTile, 'move') : undefined}
                    onClick={!isKeptAlive && isWorkspaceMode && tileInstanceId ? (event) => selectTileFromClick(event, tileInstanceId) : undefined}
                    onContextMenu={!isKeptAlive && isWorkspaceMode && tileInstanceId ? (event) => (
                      expandedTile ? event.preventDefault() : openTileContextMenu(event, tileInstanceId)
                    ) : undefined}
                    onDblClick={!isKeptAlive && isWorkspaceMode && tileInstanceId ? (event) => {
                      // The second click on the x that closed the large view
                      if (event.timeStamp - closedLargeAtRef.current < 600) return;
                      // Not a double-click on the controls, or two quick clicks to select several
                      if (event.ctrlKey || event.metaKey || event.shiftKey || event.target.closest('button, input, select, textarea, a, .stream-controls')) return;
                      expandTile(expandedTile ? null : tileInstanceId);
                    } : undefined}
                  >
                    {!isWorkspaceMode && reorderMode && (
                      <div
                        style={{
                          position: 'absolute', top: 0, left: 0, right: 0, zIndex: 20,
                          background: 'hsl(var(--overlay) / 0.55)', color: '#fff',
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                          padding: '6px 8px', cursor: 'grab', fontSize: '13px', gap: '6px',
                          userSelect: 'none',
                        }}
                      >
                        {/* Drag handle bars icon */}
                        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"
                             fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/>
                        </svg>
                        {t('live.dragToReorder')}
                      </div>
                    )}
                    <div
                      className={`live-tile-frame ${isWorkspaceMode && (!isMobileViewport || expandedLiveKey === liveKey) ? 'is-fitted' : ''}`}
                      style={(() => {
                        const aspect = isWorkspaceMode && (!isMobileViewport || expandedLiveKey === liveKey) ? getCameraAspect(stream.name) : null;
                        return aspect ? {
                          width: `min(100cqw, calc(100cqh * ${aspect.toFixed(4)}))`,
                          height: `min(100cqh, calc(100cqw / ${aspect.toFixed(4)}))`,
                        } : undefined;
                      })()}
                    >
                    {isWorkspaceMode && tileInstanceId && !isKeptAlive && !expandedTile && !isViewLocked && (
                      <button
                        type="button"
                        className="live-workspace-tile-close"
                        aria-label={`Remove ${stream.name} tile`}
                        title={fewTiles ? `Remove ${stream.name} from this view (the layout stays as it is)` : `Remove ${stream.name}`}
                        onClick={() => (fewTiles ? removeFromFew([tileInstanceId]) : removeWorkspaceTiles([tileInstanceId]))}
                      >
                        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 4l8 8M12 4l-8 8" />
                        </svg>
                      </button>
                    )}
                    {expandedLiveKey === liveKey && !isKeptAlive && (
                      // In the same corner, but it only leaves this large view
                      <button
                        type="button"
                        className="live-workspace-tile-close is-back"
                        data-testid="close-expanded"
                        aria-label={`Close the large view of ${stream.name}`}
                        title={`Back to ${fewTiles ? `${fewTiles.length} cameras` : 'all cameras'} (Esc)`}
                        onClick={(event) => {
                          closedLargeAtRef.current = event.timeStamp;
                          expandTile(null);
                        }}
                      >
                        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 4l8 8M12 4l-8 8" />
                        </svg>
                      </button>
                    )}
                    {isWorkspaceMode && workspaceTile && !isKeptAlive && !isViewLocked && !isMobileViewport && !expandedTile && (
                      // Resize from the corners of the picture, like Nx Witness
                      ['ne', 'se', 'sw', 'nw'].map((handle) => (
                        <span
                          key={handle}
                          className={`live-workspace-resize-handle is-${handle}`}
                          aria-hidden="true"
                          onPointerDown={(event) => startWorkspacePointer(event, workspaceTile, 'resize', handle)}
                        />
                      ))
                    )}
                    <LiveTileVideo
                      tileKey={isWorkspaceMode ? liveKey : ''}
                      visible={!isKeptAlive}
                      soundOn={isSoundOn && !isKeptAlive && timelineTile?.instanceId === tileInstanceId}
                      onSoundBlocked={() => setIsSoundOn(false)}
                      VideoCell={VideoCell}
                      stream={stream}
                      onToggleFullscreen={toggleTileExpanded}
                      streamId={stream.name}
                      initDelay={initDelay}
                      showControls={showControls}
                      globalShowDetections={showDetections}
                      forcedAspectRatio={cameraDisplay[stream.name]?.aspectRatio || 'auto'}
                      onVideoDimensions={handleVideoDimensions}
                      itemQuality={workspaceTile ? workspaceTile.quality : (classicItemQuality[stream.name] || 'auto')}
                      onItemQualityChange={(quality) => setTileItemQuality(tileInstanceId, stream.name, quality)}
                      isOnlyItem={isKeptAlive ? item.keptAliveOnlyItem : visibleTileCount === 1}
                      visibleTileCount={isKeptAlive ? item.keptAliveCount : visibleTileCount}
                      isFocused={expandedLiveKey === liveKey}
                      isReleased={othersReleased && expandedLiveKey !== null && expandedLiveKey !== liveKey}
                    />
                    </div>
                  </div>
                );
              })
          )}
          {/* After the cameras and with a key, so it never takes a camera's place */}
          {isWorkspaceMode && dragTarget && (
            // Where the dragged camera goes, and how large, if it is let go now
            <div
              key="drag-target"
              data-tile-id="drag-target" // glides along with the cameras
              className="live-scene-snap-preview"
              aria-hidden="true"
              data-testid="scene-snap-preview"
              data-cells={`${dragTarget.x},${dragTarget.y},${dragTarget.w},${dragTarget.h}`}
              style={shownCells(dragTarget)}
            />
          )}
        </div>
        {isWorkspaceMode && <LivePlaybackFrame cameras={timelineCameras} />}
        {isWorkspaceMode && !isLayoutBehind && Math.abs(sceneZoom.scale - 1) > 0.001 && (
          <div className="live-scene-zoom-badge" data-testid="scene-zoom-badge">
            <span>{Math.round(sceneZoom.scale * 100)}%</span>
            <button type="button" onClick={() => setSceneZoom({ scale: 1, x: 0, y: 0 })}>Fit</button>
          </div>
        )}
        </div>
        {isWorkspaceMode && !isFullscreen && (
          <LiveTimeline
            cameras={timelineCameras}
            cameraName={timelineTile?.cameraId || ''}
            groupName={fewTiles ? `${fewTiles.length} cameras` : 'All cameras'}
            message="Open a camera to see its recordings"
            soundOn={isSoundOn}
            onToggleSound={() => setIsSoundOn((on) => !on)}
            isOpen={timelineOpen}
            onToggleOpen={() => setTimelineOpen((open) => {
              try { localStorage.setItem(LIVE_TIMELINE_OPEN_STORAGE_KEY, String(!open)); } catch { /* not remembered */ }
              return !open;
            })}
          />
        )}

        {!isWorkspaceMode && !isSingleStream && orderedStreams.length > maxStreams ? (
          <div className="pagination-controls flex justify-center items-center space-x-4 mt-4">
            <button
              className="btn btn-primary"
              onClick={() => {
                console.log('Changing to previous page');
                setCurrentPage(Math.max(0, currentPage - 1));
              }}
              disabled={currentPage === 0}
            >
              {t('common.previous')}
            </button>

            <span className="text-foreground">
              {t('live.pageOf', { current: currentPage + 1, total: orderedTotalPages })}
            </span>

            <button
              className="btn btn-primary"
              onClick={() => {
                console.log('Changing to next page');
                setCurrentPage(Math.min(orderedTotalPages - 1, currentPage + 1));
              }}
              disabled={currentPage >= orderedTotalPages - 1}
            >
              {t('common.next')}
            </button>
          </div>
        ) : null}
      </div>
      </div>
    </section>
  );
}
