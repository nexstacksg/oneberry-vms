/**
 * LightNVR Web Interface Header Component
 * Preact component for the site header
 */

import { useState, useEffect, useCallback, useMemo, useRef } from 'preact/hooks';
import { pickLiveLayoutExtras, pickTileQuality } from '../../utils/live-layout-extras.js';
import { Fragment } from 'preact';
import { memo } from 'preact/compat';
import {VERSION} from '../../version.js';
import { fetchJSON, queryClient, useQuery } from '../../query-client.js';
import { getSettings } from '../../utils/settings-utils.js';
import { showStatusMessage } from './ToastContainer.jsx';
import { ConfirmDialog } from './UI.jsx';
import { EditUserModal } from './users/EditUserModal.jsx';
import { SidebarMenu, getMenuPlace } from './SidebarMenu.jsx';
import { ProblemIcon } from './TileHealth.jsx';
import { useCameraHealth } from './useCameraHealth.js';
import { cameraKind } from '../../utils/live-health.js';
import { CameraDialogs } from './streams/CameraDialogs.jsx';
import { useSelectionBox } from './useSelectionBox.js';
import { setLiveAccount } from '../../utils/live-sessions.js';
import { getAuthHeaders, isDemoMode, validateSession } from '../../utils/auth-utils.js';
import { navigateToAppPage } from '../../utils/navigation-utils.js';
import { getStreamStatusKind } from '../../utils/building-hierarchy.js';
import { matchCameraSearch, parseCameraSearch } from '../../utils/camera-search-utils.js';
import { preloadLiveSnapshots, startLiveWarmup } from '../../utils/live-warmup.js';
import { useI18n } from '../../i18n.js';
import { EMPTY_SELECTION, clickSelection } from '../../utils/range-selection.js';
import {
  SIDEBAR_COLLAPSED_WIDTH_REM,
  SIDEBAR_EXPANDED_WIDTH_REM,
  SIDEBAR_MAX_WIDTH_REM,
  SIDEBAR_MIN_WIDTH_REM,
  SIDEBAR_STORAGE_KEY,
} from '../../utils/theme-init.js';
import LanguageSelector from './common/LanguageSelector.jsx';
import { Button, Checkbox, Dialog, DialogBody, DialogFooter, Input, ThemeToggle } from '../ui/index.js';

const navIcons = {
  'nav-live': (
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" d="M3.75 5.25h16.5v10.5H3.75V5.25ZM8.5 19.25h7M12 15.75v3.5" />
  ),
  'nav-recordings': (
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" d="M6.75 5.25h10.5a2 2 0 0 1 2 2v9.5a2 2 0 0 1-2 2H6.75a2 2 0 0 1-2-2v-9.5a2 2 0 0 1 2-2Zm.75 3.5h9m-9 3.25h5.25m-5.25 3.25h7.25" />
  ),
  'nav-streams': (
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" d="M4.75 8.25a2 2 0 0 1 2-2h7.25a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2H6.75a2 2 0 0 1-2-2v-7.5Zm11.25 2.25 3.25-2v7l-3.25-2v-3Z" />
  ),
  'nav-settings': (
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" d="M12 8.25a3.75 3.75 0 1 1 0 7.5 3.75 3.75 0 0 1 0-7.5Zm7.25 3.75a7.7 7.7 0 0 0-.08-1.1l1.45-1.13-1.75-3.03-1.72.7a7.23 7.23 0 0 0-1.9-1.1L15 4.5h-3.5l-.25 1.84c-.68.26-1.32.63-1.9 1.1l-1.72-.7-1.75 3.03 1.45 1.13a7.7 7.7 0 0 0 0 2.2l-1.45 1.13 1.75 3.03 1.72-.7c.58.47 1.22.84 1.9 1.1l.25 1.84H15l.25-1.84c.68-.26 1.32-.63 1.9-1.1l1.72.7 1.75-3.03-1.45-1.13c.05-.36.08-.73.08-1.1Z" />
  ),
  'nav-camera-access': (
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" d="M7.25 10.25V8.5a4.75 4.75 0 0 1 9.5 0v1.75M6.75 10.25h10.5a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H6.75a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2Zm5.25 3.25v2.25" />
  ),
  'nav-users': (
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" d="M9.25 11.25a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm-5 7.5a5 5 0 0 1 10 0m.5-13a2.75 2.75 0 0 1 0 5.5m1.75 7.5a4.25 4.25 0 0 0-2.25-3.75" />
  ),
  'nav-user-groups': (
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" d="M8.75 10.75a2.75 2.75 0 1 0 0-5.5 2.75 2.75 0 0 0 0 5.5Zm-4.5 7.5a4.5 4.5 0 0 1 9 0m3-10.5v5m-2.5-2.5h5m-3.25 8a3.75 3.75 0 0 0-2.25-3.25" />
  ),
  'nav-system': (
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" d="M5.75 7.25a2 2 0 0 1 2-2h8.5a2 2 0 0 1 2 2v5.5a2 2 0 0 1-2 2h-8.5a2 2 0 0 1-2-2v-5.5Zm3.5 11.5h5.5M12 14.75v4m-3.5-9.5h.01m3.49 0h3.5" />
  ),
  'nav-editProfile': (
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" d="M12 12.25a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm-6.25 6.5a6.25 6.25 0 0 1 12.5 0" />
  ),
  'nav-toggle-list': (
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" d="M4.75 5.25h14.5v13.5H4.75V5.25Zm5 0v13.5" />
  ),
  'nav-login': (
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" d="M14.25 5.75h2a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2h-2m-3.5-3 3.25-3.25-3.25-3.25M14 12H5.75" />
  ),
  'nav-logout': (
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" d="M9.75 5.75h-2a2 2 0 0 0-2 2v8.5a2 2 0 0 0 2 2h2m3.5-3 3.25-3.25-3.25-3.25M18.25 12H10" />
  ),
};

const NavIcon = ({ id }) => (
  <span className="sidebar-nav-icon" aria-hidden="true">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
      {navIcons[id] || navIcons['nav-live']}
    </svg>
  </span>
);

const selectOnly = (name) => ({ ...EMPTY_SELECTION, selected: new Set([name]), anchor: name });

// autoFocus only works for fields that are there when the page loads
const focusOnMount = (element) => element?.focus();

// Name of a folder or layout: Enter saves, Esc or a click elsewhere cancels
const NameForm = ({ label, value, onChange, onSubmit, onCancel, inRow = false }) => {
  const formRef = useRef(null);
  const onCancelRef = useRef(null);
  onCancelRef.current = onCancel;
  useEffect(() => {
    const cancelOnPressOutside = (event) => {
      if (formRef.current?.contains(event.target) || event.target?.closest?.('.sidebar-add-button')) return;
      onCancelRef.current();
    };
    window.addEventListener('pointerdown', cancelOnPressOutside, true);
    return () => window.removeEventListener('pointerdown', cancelOnPressOutside, true);
  }, []);
  return (
    <form
      ref={formRef}
      className={inRow ? 'sidebar-layout-rename-form' : 'sidebar-layout-inline-form'}
      onSubmit={onSubmit}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onCancel();
      }}
    >
      <input
        type="text"
        value={value}
        ref={focusOnMount}
        maxLength="96"
        placeholder={label}
        aria-label={label}
        onInput={(event) => onChange(event.currentTarget.value)}
      />
      {!inRow && <p className="sidebar-form-hint">Enter to save, Esc to cancel</p>}
    </form>
  );
};

const PlusIcon = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <path d="M8 3v10M3 8h10" />
  </svg>
);

const KebabIcon = () => (
  <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <circle cx="8" cy="3.25" r="1.2" />
    <circle cx="8" cy="8" r="1.2" />
    <circle cx="8" cy="12.75" r="1.2" />
  </svg>
);

// Opens the same menu as a right-click on the row
const RowMenuButton = ({ label, isOpen, onOpen }) => (
  <div className="sidebar-layout-menu-wrap sidebar-camera-menu-wrap">
    <button
      type="button"
      className="sidebar-kebab-button"
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={isOpen}
      onClick={onOpen}
    >
      <KebabIcon />
    </button>
  </div>
);

/** Online, offline and so on: the same signal as the camera's tile and its problem icon */
function useSidebarStatus(stream) {
  const { t } = useI18n();
  const { row, camera } = useCameraHealth(stream);
  // Until the first answer, and for cameras it leaves out, what the camera list says
  const isUnreported = camera.state === 'unknown' && !row;
  const statusKind = isUnreported ? getStreamStatusKind(stream) : cameraKind(camera);
  return { statusKind, statusLabel: t(`sidebar.status.${statusKind}`) };
}

function SidebarLayoutCamera({ cameraName, stream }) {
  const status = useSidebarStatus(stream || {});
  const statusKind = stream ? status.statusKind : 'offline';
  return (
    <li className="sidebar-layout-camera" title={`${cameraName}${stream ? ` - ${status.statusLabel}` : ''}`}>
      <span className={`sidebar-camera-status is-${statusKind}`} aria-hidden="true"></span>
      <span className="sidebar-camera-name">{cameraName}</span>
    </li>
  );
}

const readLiveCameras = (detail) => ({
  cameraNames: new Set(detail?.cameraNames),
  shownNames: new Set(detail?.shownNames),
  layoutNames: new Set(detail?.layoutNames),
  unsavedLayoutIds: new Set(detail?.unsavedLayoutIds),
  lockedReason: detail?.lockedReason || '',
});

const SidebarCameraRow = memo(({
  cameraHref,
  cameraName,
  stream,
  isSelected,
  screen,
  onCameraClick,
  onCameraDoubleClick,
  onCameraDragStart,
  onCameraDragEnd,
  menuOpen = false,
  onOpenMenu,
  inFolder = false,
  matchHint = '',
}) => {
  const { statusKind, statusLabel } = useSidebarStatus(stream);
  return (
  <li className={`sidebar-camera-node ${isSelected ? 'is-active' : ''} ${menuOpen ? 'is-menu-open' : ''} ${inFolder ? 'is-in-folder' : ''}`} role="presentation" onContextMenu={(event) => onOpenMenu(event, cameraName)}>
    <a
      href={cameraHref}
      role="option"
      tabIndex={-1}
      className={`sidebar-camera-link ${isSelected ? 'is-active' : ''}`}
      title={`${cameraName} (${statusLabel}). Double-click to show it. Shift or Ctrl-click selects several.`}
      aria-selected={isSelected ? 'true' : 'false'}
      draggable={true}
      data-camera-id={cameraName}
      onDragStart={onCameraDragStart}
      onDragEnd={onCameraDragEnd}
      onClick={onCameraClick}
      onDblClick={onCameraDoubleClick}
    >
      <span className={`sidebar-camera-status is-${statusKind}`} aria-hidden="true"></span>
      <span className="sidebar-camera-text">
        <span className="sidebar-camera-name">{cameraName}</span>
        {/* Found by IP address or RTSP link: show what matched under the name */}
        {matchHint && <span className="sidebar-camera-match" title={matchHint}>{matchHint}</span>}
      </span>
      <ProblemIcon
        stream={stream}
        fallback={(statusKind === 'offline' || statusKind === 'disabled') && (
          <span className={`sidebar-camera-note is-${statusKind}`}>{statusLabel}</span>
        )}
      />
      {screen && (
        // now: on screen; waiting: on the layout, while others are looked at
        <svg className={`sidebar-camera-on-screen is-${screen}`} role="img" aria-label={screen === 'now' ? 'On screen' : 'On the layout, not on screen now'} viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" d="M3 5h18v11H3zM8 20h8M12 16v4" />
        </svg>
      )}
    </a>
    <RowMenuButton label={`Open ${cameraName} camera menu`} isOpen={menuOpen} onOpen={(event) => onOpenMenu(event, cameraName)} />
  </li>
  );
});

const isKnownValue = (value) => Boolean(value) && value !== 'Unknown' && value !== 'NetworkVideoTransmitter';
const hasKnownModel = (device) => isKnownValue(device?.model);

const getDiscoveredDeviceKey = (device) => (
  String(device?.ip_address || device?.device_service || device?.endpoint || device?.name || '').trim()
);

const mergeDiscoveredDevices = (previousDevices, nextDevices) => {
  const devicesByKey = new Map();

  (Array.isArray(previousDevices) ? previousDevices : []).forEach((device) => {
    const key = getDiscoveredDeviceKey(device);
    if (key) devicesByKey.set(key, device);
  });

  (Array.isArray(nextDevices) ? nextDevices : []).forEach((device) => {
    const key = getDiscoveredDeviceKey(device);
    if (key) devicesByKey.set(key, device);
  });

  return Array.from(devicesByKey.values())
    .sort((a, b) => String(a.ip_address || '').localeCompare(String(b.ip_address || '')));
};

// Dragging the edge further left than this hides the list, leaving the menu
const SIDEBAR_COLLAPSE_THRESHOLD_REM = 10;
const SIDEBAR_VIEW_STORAGE_KEY = 'oneberry.sidebarView';

const getStoredSidebarState = () => {
  try {
    const stored = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (!stored) {
      return { collapsed: false, width: SIDEBAR_EXPANDED_WIDTH_REM };
    }

    const parsed = JSON.parse(stored);
    const storedWidth = Number(parsed.width);
    const width = Number.isFinite(storedWidth)
      ? Math.min(SIDEBAR_MAX_WIDTH_REM, Math.max(SIDEBAR_MIN_WIDTH_REM, storedWidth))
      : SIDEBAR_EXPANDED_WIDTH_REM;

    return {
      collapsed: parsed.collapsed === true,
      width,
    };
  } catch (error) {
    return { collapsed: false, width: SIDEBAR_EXPANDED_WIDTH_REM };
  }
};

// "2": layouts now start closed; the old key held them open
const LAYOUT_TREE_STORAGE_KEY = 'oneberry.dashboardLayouts2';
const WORKSPACE_GRID_COLS = 48;
const WORKSPACE_GRID_ROWS = 27;

const getCameraNameList = (cameraNames) => (
  Array.isArray(cameraNames)
    ? cameraNames.map((name) => String(name || '').trim()).filter(Boolean)
    : []
);

const getStoredExpandedTree = (storageKey) => {
  try {
    const stored = localStorage.getItem(storageKey);
    const parsed = stored ? JSON.parse(stored) : null;
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed;
  } catch (error) {
    return {};
  }
};

const getStoredSidebarView = () => {
  try {
    return localStorage.getItem(SIDEBAR_VIEW_STORAGE_KEY) === 'layouts' ? 'layouts' : 'cameras';
  } catch (error) {
    return 'cameras';
  }
};

const normalizeLiveLayouts = (data = {}) => ({
  layouts: Array.isArray(data.layouts)
    ? data.layouts
      .filter((layout) => layout && layout.id && layout.name)
      .map((layout) => {
        const legacyCameras = Array.isArray(layout.cameras) ? layout.cameras : [];
        const sourceTiles = Array.isArray(layout.tiles)
          ? layout.tiles
          : legacyCameras.map((camera, index) => ({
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
              x: Number.isFinite(Number(tile?.x)) ? Math.max(0, Math.floor(Number(tile.x))) : index,
              y: Number.isFinite(Number(tile?.y)) ? Math.max(0, Math.floor(Number(tile.y))) : 0,
              w: Number.isFinite(Number(tile?.w)) ? Math.max(1, Math.floor(Number(tile.w))) : 1,
              h: Number.isFinite(Number(tile?.h)) ? Math.max(1, Math.floor(Number(tile.h))) : 1,
              ...pickTileQuality(tile),
            };
          })
          .filter(Boolean);

        return {
          // Keep slots, cell shape, lock, sharing and background set in Live View
          ...pickLiveLayoutExtras(layout),
          id: String(layout.id),
          userId: layout.userId ?? layout.ownerUserId ?? layout.owner_user_id,
          name: String(layout.name).trim(),
          cols: Number.isFinite(Number(layout.cols)) ? Math.max(1, Math.floor(Number(layout.cols))) : undefined,
          rows: Number.isFinite(Number(layout.rows)) ? Math.max(1, Math.floor(Number(layout.rows))) : undefined,
          tiles,
          cameras: tiles.map((tile) => tile.camera),
        };
      })
      .filter((layout) => layout.name)
    : [],
});

const createLayoutId = () => `layout-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const createCameraFolderId = () => `folder-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const CAMERA_FOLDERS_COLLAPSED_STORAGE_KEY = 'oneberry.sidebarCollapsedCameraFolders';
const getStoredCollapsedFolderIds = () => {
  try {
    const parsed = JSON.parse(localStorage.getItem(CAMERA_FOLDERS_COLLAPSED_STORAGE_KEY) || '[]');
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
};
const makeLiveHref = (params = {}) => {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') {
      search.set(key, value);
    }
  });
  const query = search.toString();
  return query ? `index.html?${query}` : 'index.html';
};

const buildProfileFormData = (user = {}) => ({
  username: user.username || '',
  password: '',
  email: user.email || '',
  role: user.role_id ?? 1,
  is_active: user.is_active ?? true,
  password_change_locked: user.password_change_locked ?? false,
  allowed_tags: '',
  allowed_login_cidrs: '',
});

/**
 * Header component
 * @param {Object} props - Component props
 * @param {string} props.version - System version
 * @returns {JSX.Element} Header component
 */
export function Header({ version = VERSION, activeNav: activeNavProp }) {
  // Get active navigation from data attribute on header container
  const headerContainer = document.getElementById('header-container');
  const activeNav = activeNavProp || headerContainer?.dataset?.activeNav || '';
  // Cameras and layouts belong to Live View; other pages only have the menu
  const hasPanel = activeNav === 'nav-live';
  const [username, _setUsername] = useState(localStorage.getItem('username') || '');
  const [currentUser, setCurrentUser] = useState(null);
  const [profileFormData, setProfileFormData] = useState(() => buildProfileFormData());
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [authEnabled, setAuthEnabled] = useState(true); // Default to true while loading
  const [demoMode, setDemoMode] = useState(false); // Demo mode state
  const [userRole, _setUserRole] = useState(localStorage.getItem('userrole') || null); // null = still loading
  const [sidebarState, setSidebarState] = useState(getStoredSidebarState);
  const [isDraggingSidebar, setIsDraggingSidebar] = useState(false);
  const [sidebarView, setSidebarView] = useState(getStoredSidebarView); // 'cameras' or 'layouts'
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [expandedLayouts, setExpandedLayouts] = useState(() => getStoredExpandedTree(LAYOUT_TREE_STORAGE_KEY));
  const [liveLayouts, setLiveLayouts] = useState({ layouts: [] });
  // The open menu: { type, id, key, place }. One at a time.
  const [sidebarMenu, setSidebarMenu] = useState(null);
  const openSidebarMenu = useCallback((event, type, id = '') => {
    // Fields keep the browser's own menu, to paste
    if (event.type === 'contextmenu' && event.target.closest('input')) return;
    event.preventDefault();
    event.stopPropagation();
    const key = `${type}:${id}`;
    const place = getMenuPlace(event);
    setSidebarMenu((current) => (place.button && current?.key === key ? null : { type, id, key, place }));
  }, []);
  const [creatingLayout, setCreatingLayout] = useState(false);
  const [newLayoutName, setNewLayoutName] = useState('');
  const [renamingLayoutId, setRenamingLayoutId] = useState('');
  const [renameLayoutName, setRenameLayoutName] = useState('');
  const [dragOverLayoutId, setDragOverLayoutId] = useState('');
  // Camera drag onto folders: target folder id ('__unfiled__' = out of folders)
  const [dragOverFolderId, setDragOverFolderId] = useState('');
  const [draggingCameraNames, setDraggingCameraNames] = useState([]);
  // While cameras are dragged over the Layouts button, the layouts are shown to drop on
  const [dragShowsLayouts, setDragShowsLayouts] = useState(false);
  // Cameras selected in the list, to open, drag or file together. The ones on
  // screen are selected in Live View as well.
  const [cameraSelection, setCameraSelection] = useState(EMPTY_SELECTION);
  const cameraSelectionRef = useRef(cameraSelection);
  cameraSelectionRef.current = cameraSelection;
  const selectedCameraNames = cameraSelection.selected;
  const selectCameras = useCallback((next) => {
    const selection = typeof next === 'function' ? next(cameraSelectionRef.current) : next;
    cameraSelectionRef.current = selection;
    setCameraSelection(selection);
    window.dispatchEvent(new CustomEvent('oneberry:select-live-cameras', {
      detail: { cameraNames: [...selection.selected] },
    }));
  }, []);
  const selectionBox = useSelectionBox({
    getSelected: () => cameraSelectionRef.current.selected,
    onSelect: (names, anchor) => selectCameras({ ...EMPTY_SELECTION, selected: new Set(names), anchor }),
  });
  // The cameras of the view that is open (a layout, or a few cameras of it), those
  // in sight now, those of the layout, why none can be added, and the layouts
  // with changes that are not saved
  const [liveCameras, setLiveCameras] = useState(() => readLiveCameras());
  // Add, edit or delete a camera in a dialog over Live View
  const [cameraDialogRequest, setCameraDialogRequest] = useState(null);
  const [locationSearch, setLocationSearch] = useState(() => (typeof window !== 'undefined' ? window.location.search : ''));
  const [discoveredDevices, setDiscoveredDevices] = useState([]);
  // Discovered addresses the admin removed from the list (saved server-side
  // in onvif_discovery_ignored so they stay hidden after later scans)
  const [ignoredDiscoveryAddresses, setIgnoredDiscoveryAddresses] = useState(() => new Set());
  const [discoveredDeviceToRemove, setDiscoveredDeviceToRemove] = useState(null);
  // Discovered (not yet added) devices sit behind a "Found cameras" toggle, closed by default
  const [foundCamerasExpanded, setFoundCamerasExpanded] = useState(false);
  // Camera folders (saved server-side via /api/camera-folders)
  const [cameraFolders, setCameraFolders] = useState([]);
  const [collapsedFolderIds, setCollapsedFolderIds] = useState(getStoredCollapsedFolderIds);
  // Camera list search (name, IP address, RTSP link)
  const [cameraSearch, setCameraSearch] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingFolderId, setRenamingFolderId] = useState('');
  const [renameFolderName, setRenameFolderName] = useState('');
  const [folderToDelete, setFolderToDelete] = useState(null);
  const [layoutToDelete, setLayoutToDelete] = useState(null);
  const [folderPicker, setFolderPicker] = useState(null); // { folderId, selected: Set }
  const [layoutCameraPicker, setLayoutCameraPicker] = useState(null); // { layoutId ('' = the layout open in Live View), title, existing: Set, selected: Set, search }
  const [isDiscoveringCameras, setIsDiscoveringCameras] = useState(false);
  const closeNameForms = useCallback(() => {
    setCreatingFolder(false);
    setNewFolderName('');
    setCreatingLayout(false);
    setNewLayoutName('');
  }, []);
  const { t } = useI18n();
  const suppressNextCameraClickRef = useRef(false);
  const sidebarAutoDiscoveryStartedRef = useRef(false);
  const sidebarCollapsed = !hasPanel || sidebarState.collapsed;
  const { data: sidebarStreams = [] } = useQuery(
    'streams',
    '/api/streams',
    {
      headers: getAuthHeaders(),
      timeout: 15000,
      retries: 1,
      retryDelay: 1000,
    },
    {
      refetchInterval: 30000,
    }
  );
  const { data: liveLayoutsData = { layouts: [] } } = useQuery(
    ['live-layouts'],
    '/api/live-layouts',
    {
      headers: getAuthHeaders(),
      timeout: 10000,
      retries: 1,
      retryDelay: 1000,
    },
    {
      refetchInterval: 30000,
    }
  );

  const { data: cameraFoldersData } = useQuery(
    ['camera-folders'],
    '/api/camera-folders',
    {
      headers: getAuthHeaders(),
      timeout: 10000,
      retries: 1,
      retryDelay: 1000,
    },
    {
      refetchInterval: 30000,
    }
  );

  useEffect(() => {
    if (Array.isArray(cameraFoldersData?.folders)) {
      setCameraFolders(cameraFoldersData.folders);
    }
  }, [cameraFoldersData]);

  useEffect(() => {
    try {
      localStorage.setItem(CAMERA_FOLDERS_COLLAPSED_STORAGE_KEY, JSON.stringify(Array.from(collapsedFolderIds)));
    } catch {
      // Collapsed state is a convenience only
    }
  }, [collapsedFolderIds]);

  useEffect(() => {
    startLiveWarmup();
  }, []);

  useEffect(() => {
    preloadLiveSnapshots(sidebarStreams);
  }, [sidebarStreams]);

  const sidebarCameraList = useMemo(() => (
    Array.isArray(sidebarStreams)
      ? sidebarStreams
        .filter((stream) => stream && !stream.is_deleted)
        .slice()
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
      : []
  ), [sidebarStreams]);
  const sidebarDiscoveredCameraList = useMemo(() => (
    discoveredDevices
      .filter((device) => device?.ip_address && !ignoredDiscoveryAddresses.has(device.ip_address))
      .filter((device) => !sidebarCameraList.some((stream) => {
        if (!stream) return false;
        return [stream.url, stream.secondary_url].some((streamUrl) => {
          if (!streamUrl) return false;
          try {
            return new URL(streamUrl).hostname === device.ip_address;
          } catch {
            return String(streamUrl).includes(device.ip_address);
          }
        });
      }))
      .slice()
      .sort((a, b) => String(a.ip_address || '').localeCompare(String(b.ip_address || '')))
  ), [discoveredDevices, ignoredDiscoveryAddresses, sidebarCameraList]);
  const streamByName = useMemo(() => new Map(sidebarCameraList.map((stream) => [stream.name, stream])), [sidebarCameraList]);

  // Folders with their (visible) cameras, the cameras not in any folder, and
  // the on-screen order used for keyboard navigation
  const cameraSearchTerms = useMemo(() => parseCameraSearch(cameraSearch), [cameraSearch]);
  const isSearchingCameras = cameraSearchTerms.length > 0;
  // What each camera matched (name / IP / RTSP link); missing = no match
  const cameraSearchMatches = useMemo(() => {
    const matches = new Map();
    sidebarCameraList.forEach((stream) => {
      const match = matchCameraSearch(stream, cameraSearchTerms);
      if (match) matches.set(stream.name, match);
    });
    return matches;
  }, [cameraSearchTerms, sidebarCameraList]);
  const allCameraFolders = useMemo(() => cameraFolders.map((folder) => ({
    ...folder,
    streams: (folder.cameras || []).map((name) => streamByName.get(name)).filter(Boolean),
  })), [cameraFolders, streamByName]);
  const camerasInFolders = useMemo(() => new Set(
    allCameraFolders.flatMap((folder) => folder.streams.map((stream) => stream.name))
  ), [allCameraFolders]);
  // While searching: only matching cameras, in folders that have any (a folder
  // whose name matches shows all its cameras), folders opened
  const cameraFolderView = useMemo(() => {
    if (!isSearchingCameras) return allCameraFolders;
    return allCameraFolders
      .map((folder) => {
        const folderName = String(folder.name || '').toLowerCase();
        const folderMatches = cameraSearchTerms.every((term) => folderName.includes(term));
        return folderMatches
          ? folder
          : { ...folder, streams: folder.streams.filter((stream) => cameraSearchMatches.has(stream.name)) };
      })
      .filter((folder) => folder.streams.length > 0);
  }, [allCameraFolders, cameraSearchMatches, cameraSearchTerms, isSearchingCameras]);
  const isCameraFolderCollapsed = useCallback((folderId) => (
    !isSearchingCameras && collapsedFolderIds.has(folderId)
  ), [collapsedFolderIds, isSearchingCameras]);
  const ungroupedSidebarCameras = useMemo(() => (
    sidebarCameraList.filter((stream) => (
      !camerasInFolders.has(stream.name) && (!isSearchingCameras || cameraSearchMatches.has(stream.name))
    ))
  ), [cameraSearchMatches, camerasInFolders, isSearchingCameras, sidebarCameraList]);
  const navigableSidebarCameras = useMemo(() => [
    ...cameraFolderView.flatMap((folder) => (isCameraFolderCollapsed(folder.id) ? [] : folder.streams)),
    ...ungroupedSidebarCameras,
  ], [cameraFolderView, isCameraFolderCollapsed, ungroupedSidebarCameras]);
  const navigableCameraNames = useMemo(() => [...new Set(navigableSidebarCameras.map((stream) => stream.name))], [navigableSidebarCameras]);
  const visibleCameraCount = navigableCameraNames.length;
  const selectedCameraNameList = useMemo(() => (
    sidebarCameraList
      .map((stream) => stream.name)
      .filter((name) => selectedCameraNames.has(name))
  ), [selectedCameraNames, sidebarCameraList]);
  const liveSelection = useMemo(() => {
    if (activeNav !== 'nav-live' || typeof window === 'undefined') {
      return { tag: '', stream: '' };
    }
    const params = new URLSearchParams(locationSearch);
    const layout = params.get('layout') || '';
    return {
      tag: params.get('tag') || '',
      stream: params.get('stream') || '',
      layout: layout === 'none' || layout === 'workspace' ? '' : layout,
    };
  }, [activeNav, locationSearch]);

  useEffect(() => {
    if (sidebarCameraList.length === 0) return;

    const availableNames = new Set(sidebarCameraList.map((stream) => stream.name));
    setCameraSelection((selection) => {
      const selected = new Set([...selection.selected].filter((cameraName) => availableNames.has(cameraName)));
      return selected.size === selection.selected.size ? selection : { ...EMPTY_SELECTION, selected };
    });
  }, [sidebarCameraList]);

  // Esc, or pressing anywhere outside the list, clears the selection
  const hasSelection = selectedCameraNames.size > 0;
  const liveCameraNamesRef = useRef(null);
  liveCameraNamesRef.current = liveCameras.cameraNames;
  useEffect(() => {
    if (!hasSelection) return undefined;
    const clearOnEscape = (event) => {
      if (event.key === 'Escape' && !event.target?.closest?.('input, textarea, [role="dialog"]')) selectCameras(EMPTY_SELECTION);
    };
    const clearOnPressOutside = (event) => {
      const { target } = event;
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || !target?.closest) return;
      // The cameras, and what acts on them or helps to select more
      if (target.closest('#sidebar-camera-list-panel li, .sidebar-search-row, .sidebar-selection-bar, .sidebar-camera-context-menu, .sidebar-resize-handle, [role="dialog"]')) return;
      // The list's scroll bar
      if (target.matches('.sidebar-panel-list') && event.clientX >= target.getBoundingClientRect().left + target.clientWidth) return;
      // Live View handles presses on its cameras and buttons (e.g. "Remove
      // selected") itself, and the sidebar's buttons (e.g. "Hide list") leave
      // the view as it is: there, only cameras that are not on screen go
      const { selected } = cameraSelectionRef.current;
      const kept = target.closest('.live-workspace-tile, .live-timeline, #live-page button, #live-page [role="menu"], .dashboard-sidebar button')
        ? [...selected].filter((name) => liveCameraNamesRef.current.has(name))
        : [];
      if (kept.length < selected.size) selectCameras({ ...EMPTY_SELECTION, selected: new Set(kept) });
    };
    window.addEventListener('keydown', clearOnEscape);
    window.addEventListener('pointerdown', clearOnPressOutside, true);
    return () => {
      window.removeEventListener('keydown', clearOnEscape);
      window.removeEventListener('pointerdown', clearOnPressOutside, true);
    };
  }, [hasSelection, selectCameras]);

  useEffect(() => {
    const handleLiveCameras = (event) => {
      const next = readLiveCameras(event.detail);
      const { cameraNames } = next;
      setLiveCameras(next);
      // Selected in Live View: selected here too. Cameras that are not on
      // screen stay selected until something else is.
      const selectedOnScreen = new Set(event.detail?.selected || []);
      setCameraSelection((selection) => {
        const known = [...selection.selected].filter((name) => cameraNames.has(name));
        if (known.length === selectedOnScreen.size && known.every((name) => selectedOnScreen.has(name))) return selection;
        return {
          ...EMPTY_SELECTION,
          selected: selectedOnScreen,
          anchor: selectedOnScreen.size === 1 ? [...selectedOnScreen][0] : null,
        };
      });
    };
    const handleCameraDialog = (event) => setCameraDialogRequest({ ...event.detail });
    window.addEventListener('oneberry:live-cameras', handleLiveCameras);
    window.addEventListener('oneberry:camera-dialog', handleCameraDialog);
    return () => {
      window.removeEventListener('oneberry:live-cameras', handleLiveCameras);
      window.removeEventListener('oneberry:camera-dialog', handleCameraDialog);
    };
  }, []);

  // Leaving Live View
  useEffect(() => {
    if (hasPanel) return;
    closeNameForms();
    setCameraSelection(EMPTY_SELECTION);
    setSidebarMenu(null);
    // The sidebar outlives the page: a kept request would open its dialog again on return
    setCameraDialogRequest(null);
  }, [closeNameForms, hasPanel]);

  const setUsername = (username) => {
    _setUsername(username);
    localStorage.setItem('username', username);
    setLiveAccount(username);
  };

  const setUserRole = (userrole) => {
    _setUserRole(userrole);
    localStorage.setItem('userrole', userrole);
  };

  const syncSessionState = useCallback((session) => {
    if (session.valid && session.role) {
      setUserRole(session.role);
    } else {
      setUserRole(session.auth_enabled === false ? 'admin' : 'viewer');
    }

    const isSessionDemoMode = session.demo_mode === true;
    setDemoMode(isSessionDemoMode);

    if (session.username) {
      setUsername(session.username);
    } else {
      setUsername('');
    }

    if (session.id) {
      const nextUser = {
        id: session.id,
        username: session.username || '',
        email: session.email || '',
        role: session.role,
        role_id: session.role_id,
        is_active: session.is_active,
        password_change_locked: session.password_change_locked,
      };
      setCurrentUser(nextUser);
      setProfileFormData(buildProfileFormData(nextUser));
    } else {
      setCurrentUser(null);
      setProfileFormData(buildProfileFormData());
    }
  }, []);

  // Get the current username, role, and check if auth is enabled
  useEffect(() => {
    validateSession()
      .then(syncSessionState)
      .catch(() => {
        setUserRole('viewer');
        if (isDemoMode()) {
          setDemoMode(true);
        } else {
          setUsername('');
        }
      });

    // Fetch settings to check if auth is enabled
    async function checkAuthEnabled() {
      try {
        const settings = await getSettings();
        console.log('Header: Fetched settings:', settings);
        console.log('Header: web_auth_enabled value:', settings.web_auth_enabled);
        const isAuthEnabled = settings.web_auth_enabled === true;
        console.log('Header: Setting authEnabled to:', isAuthEnabled);
        setAuthEnabled(isAuthEnabled);
      } catch (error) {
        console.error('Error fetching auth settings:', error);
        // Default to true on error to avoid hiding logout button unnecessarily
        setAuthEnabled(true);
      }
    }
    checkAuthEnabled();

    // Also check demo mode from global state (set during session validation)
    const checkDemoMode = () => {
      if (window._demoMode === true) {
        setDemoMode(true);
        if (!currentUser?.id) {
          setUsername('');
        }
      }
    };
    // Check initially and also set up a listener for changes
    checkDemoMode();
    // Check periodically in case demo mode was set after initial load
    const intervalId = setInterval(checkDemoMode, 1000);
    // Clean up after first successful detection
    setTimeout(() => clearInterval(intervalId), 5000);
    return () => clearInterval(intervalId);
  }, [currentUser?.id, syncSessionState]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const updateLocationSearch = () => setLocationSearch(window.location.search);
    const wrapHistoryMethod = (methodName) => {
      const original = window.history[methodName];
      window.history[methodName] = function wrappedHistoryMethod(...args) {
        const result = original.apply(this, args);
        window.dispatchEvent(new Event('oneberry:locationchange'));
        return result;
      };
      return original;
    };

    const originalPushState = wrapHistoryMethod('pushState');
    const originalReplaceState = wrapHistoryMethod('replaceState');

    window.addEventListener('popstate', updateLocationSearch);
    window.addEventListener('oneberry:locationchange', updateLocationSearch);

    return () => {
      window.history.pushState = originalPushState;
      window.history.replaceState = originalReplaceState;
      window.removeEventListener('popstate', updateLocationSearch);
      window.removeEventListener('oneberry:locationchange', updateLocationSearch);
    };
  }, []);

  useEffect(() => {
    const sidebarWidth = sidebarCollapsed ? SIDEBAR_COLLAPSED_WIDTH_REM : sidebarState.width;
    document.documentElement.style.setProperty('--dashboard-sidebar-width', `${sidebarWidth}rem`);
    document.body.classList.toggle('dashboard-sidebar-collapsed', sidebarCollapsed);
    document.body.classList.toggle('dashboard-sidebar-dragging', isDraggingSidebar);

    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, JSON.stringify({
        collapsed: sidebarState.collapsed,
        width: sidebarState.width,
      }));
    } catch (error) {
      // localStorage can fail in private browsing or locked-down embedded views.
    }

    return () => {
      document.body.classList.remove('dashboard-sidebar-dragging');
    };
  }, [isDraggingSidebar, sidebarCollapsed, sidebarState.collapsed, sidebarState.width]);

  useEffect(() => {
    setLiveLayouts(normalizeLiveLayouts(liveLayoutsData));
  }, [liveLayoutsData]);

  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_TREE_STORAGE_KEY, JSON.stringify(expandedLayouts));
    } catch (error) {
      // Ignore storage failures.
    }
  }, [expandedLayouts]);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_VIEW_STORAGE_KEY, sidebarView);
    } catch (error) {
      // Ignore storage failures.
    }
  }, [sidebarView]);

  useEffect(() => {
    const closeMenus = (event) => {
      if (!event.target?.closest?.('.sidebar-account')) setAccountMenuOpen(false);
    };
    const closeOnEscape = (event) => {
      if (event.key !== 'Escape') return;
      setAccountMenuOpen(false);
    };
    window.addEventListener('click', closeMenus);
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      window.removeEventListener('click', closeMenus);
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, []);

  const toggleLayoutNode = useCallback((nodeKey) => {
    setExpandedLayouts((prevState) => ({
      ...prevState,
      [nodeKey]: prevState[nodeKey] !== true,
    }));
  }, []);

  const handleProfileInputChange = useCallback((e) => {
    const { name, value, type, checked } = e.target;
    setProfileFormData(prevData => ({
      ...prevData,
      [name]: type === 'checkbox' ? checked : value,
    }));
  }, []);

  const openProfileModal = useCallback(() => {
    if (!currentUser?.id) {
      return;
    }

    setProfileFormData(buildProfileFormData(currentUser));
    setIsProfileModalOpen(true);
    setAccountMenuOpen(false);
    setMobileMenuOpen(false);
  }, [currentUser]);

  const closeProfileModal = useCallback(() => {
    setIsProfileModalOpen(false);
  }, []);

  const handleProfileSave = useCallback(async (e) => {
    if (e) {
      e.preventDefault();
    }

    if (!currentUser?.id || isSavingProfile) {
      return;
    }

    setIsSavingProfile(true);
    try {
      const payload = {
        username: profileFormData.username.trim(),
        email: profileFormData.email.trim(),
      };
      if (profileFormData.password) {
        payload.password = profileFormData.password;
      }
      const updatedUser = await fetchJSON(`/api/auth/users/${currentUser.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders(),
        },
        body: JSON.stringify(payload),
        timeout: 15000,
        retries: 1,
        retryDelay: 1000,
      });

      const nextUser = {
        id: updatedUser.id,
        username: updatedUser.username,
        email: updatedUser.email || '',
        role: currentUser.role,
        role_id: updatedUser.role,
        is_active: updatedUser.is_active,
        password_change_locked: updatedUser.password_change_locked,
      };

      setCurrentUser(nextUser);
      setProfileFormData(buildProfileFormData(nextUser));
      setUsername(updatedUser.username);
      setIsProfileModalOpen(false);
      showStatusMessage(t('auth.profileUpdated'), 'success', 5000);
    } catch (error) {
      console.error('Error updating current user:', error);
      showStatusMessage(t('auth.profileUpdateError', { message: error.message }), 'error', 8000);
    } finally {
      setIsSavingProfile(false);
    }
  }, [currentUser, isSavingProfile, profileFormData.email, profileFormData.password, profileFormData.username, t]);

  // Toggle mobile menu
  const toggleMobileMenu = () => {
    setMobileMenuOpen(!mobileMenuOpen);
  };

  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarState((prevState) => ({
      collapsed: !prevState.collapsed,
      width: Math.min(SIDEBAR_MAX_WIDTH_REM, Math.max(SIDEBAR_MIN_WIDTH_REM, prevState.width || SIDEBAR_EXPANDED_WIDTH_REM)),
    }));
  }, []);

  const handleSidebarDragStart = useCallback((event) => {
    if (window.innerWidth < 1024) {
      return;
    }

    event.preventDefault();
    setIsDraggingSidebar(true);

    const getRootFontSize = () => parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 16;

    const handlePointerMove = (moveEvent) => {
      const nextWidthRem = moveEvent.clientX / getRootFontSize();

      if (nextWidthRem <= SIDEBAR_COLLAPSE_THRESHOLD_REM) {
        setSidebarState((prevState) => ({
          ...prevState,
          collapsed: true,
        }));
        return;
      }

      setSidebarState({
        collapsed: false,
        width: Math.min(SIDEBAR_MAX_WIDTH_REM, Math.max(SIDEBAR_MIN_WIDTH_REM, Number(nextWidthRem.toFixed(2)))),
      });
    };

    const stopDragging = () => {
      setIsDraggingSidebar(false);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', stopDragging);
      window.removeEventListener('pointercancel', stopDragging);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopDragging);
    window.addEventListener('pointercancel', stopDragging);
  }, []);

  // Determine if the current user has admin access for nav filtering.
  // While the role is still loading (null) we conservatively show all items
  // so the nav doesn't flash/reorder after load.
  const isAdmin = userRole === null || userRole === 'admin';
  const canDiscoverSidebarCameras = hasPanel && userRole === 'admin' && !demoMode;
  // Same rule as the Streams page: admins and users may edit/delete, viewers may not
  const canManageSidebarCameras = (userRole === null || userRole === 'admin' || userRole === 'user') && !demoMode;
  const canEditCurrentUser = authEnabled && !demoMode && Boolean(currentUser?.id);
  const displayUsername = username || (demoMode ? t('auth.demoViewer') : t('auth.user'));

  // Navigation items - don't preserve query parameters when navigating via header
  // Admin-only tabs (System, Users) are hidden from non-admin roles.
  const navItems = [
    { id: 'nav-live', href: 'index.html', label: t('nav.live') },
    { id: 'nav-recordings', href: 'recordings.html', label: t('nav.recordings') },
    { id: 'nav-streams', href: 'streams.html', label: t('nav.streams'), title: t('live.manageCameras') },
    ...(isAdmin ? [{ id: 'nav-camera-access', href: 'camera-access.html', label: t('nav.cameraAccess') }] : []),
    ...(isAdmin ? [{ id: 'nav-users', href: 'users.html', label: t('nav.users') }] : []),
    { id: 'nav-settings', href: 'settings.html', label: t('nav.settings') },
    ...(isAdmin ? [{ id: 'nav-system', href: 'system.html', label: t('nav.system') }] : []),
  ];

  const loadSidebarDiscoveryStatus = useCallback(async () => {
    if (!canDiscoverSidebarCameras) {
      setDiscoveredDevices([]);
      setIsDiscoveringCameras(false);
      return null;
    }

    try {
      const data = await fetchJSON('/api/discovery/cameras/status', {
        timeout: 5000,
        retries: 0,
      });
      setDiscoveredDevices((previousDevices) => mergeDiscoveredDevices(previousDevices, data.devices || []));
      setIsDiscoveringCameras(data.running === true && !data.completed);
      return data;
    } catch (error) {
      console.warn('Unable to load sidebar camera discovery status:', error);
      return null;
    }
  }, [canDiscoverSidebarCameras]);

  useEffect(() => {
    if (!canDiscoverSidebarCameras) return undefined;
    let cancelled = false;
    fetchJSON('/api/settings', { timeout: 5000, retries: 0 })
      .then((settings) => {
        if (cancelled) return;
        const saved = String(settings?.onvif_discovery_ignored || '')
          .split(',')
          .map((address) => address.trim())
          .filter(Boolean);
        setIgnoredDiscoveryAddresses(new Set(saved));
      })
      .catch((error) => console.warn('Could not load removed discovery addresses:', error));
    return () => { cancelled = true; };
  }, [canDiscoverSidebarCameras]);

  const removeDiscoveredDevice = useCallback(async (device) => {
    const address = device?.ip_address;
    if (!address) return;

    const previous = ignoredDiscoveryAddresses;
    const next = new Set(previous);
    next.add(address);
    setIgnoredDiscoveryAddresses(next);

    try {
      await fetchJSON('/api/settings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders(),
        },
        body: JSON.stringify({ onvif_discovery_ignored: Array.from(next).join(',') }),
        timeout: 10000,
        retries: 0,
      });
      showStatusMessage(`Removed ${device.name || address} from the camera list`, 'success', 3000);
    } catch (error) {
      setIgnoredDiscoveryAddresses(previous);
      showStatusMessage(`Could not remove ${address}: ${error.message}`, 'error', 5000);
    }
  }, [ignoredDiscoveryAddresses]);

  const startSidebarCameraDiscovery = useCallback(async () => {
    if (!canDiscoverSidebarCameras) {
      return null;
    }

    let discoveryNetwork = 'auto';
    try {
      const settings = await fetchJSON('/api/settings', { timeout: 5000 });
      if (settings?.onvif_discovery_network) {
        discoveryNetwork = settings.onvif_discovery_network;
      }
    } catch (error) {
      console.warn('Could not fetch camera discovery network setting, using auto', error);
    }

    try {
      setIsDiscoveringCameras(true);
      const data = await fetchJSON('/api/discovery/cameras', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders(),
        },
        body: JSON.stringify({
          network: discoveryNetwork,
          include_onvif: true,
          include_rtsp: false,
        }),
        timeout: 15000,
        retries: 0,
      });
      setDiscoveredDevices((previousDevices) => mergeDiscoveredDevices(previousDevices, data.devices || []));
      setIsDiscoveringCameras(data.running === true && !data.completed);
      return data;
    } catch (error) {
      console.warn('Sidebar camera discovery failed:', error);
      setIsDiscoveringCameras(false);
      return null;
    }
  }, [canDiscoverSidebarCameras]);

  useEffect(() => {
    let cancelled = false;

    const hydrateDiscovery = async () => {
      const status = await loadSidebarDiscoveryStatus();
      if (cancelled || sidebarAutoDiscoveryStartedRef.current || !canDiscoverSidebarCameras) {
        return;
      }

      sidebarAutoDiscoveryStartedRef.current = true;
      if (!status?.running) {
        await startSidebarCameraDiscovery();
      }
    };

    hydrateDiscovery();
    const intervalId = window.setInterval(loadSidebarDiscoveryStatus, 15000);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [canDiscoverSidebarCameras, loadSidebarDiscoveryStatus, startSidebarCameraDiscovery]);

  useEffect(() => {
    if (!isDiscoveringCameras) return undefined;

    const intervalId = window.setInterval(loadSidebarDiscoveryStatus, 1500);
    return () => window.clearInterval(intervalId);
  }, [isDiscoveringCameras, loadSidebarDiscoveryStatus]);

  // Render navigation item
  const renderNavItem = (item, mobile = false) => {
    const isActive = activeNav === item.id;
    const baseClasses = "sidebar-nav-link no-underline cursor-pointer border-0 font-medium " + (item.baseClasses || "");
    const activeClass = isActive ? 'is-active' : '';

    const isDisabled = item.disabled === true;
    return (
        <li className={item.classNameLi || ""}>
          <a
              href={isDisabled ? undefined : item.href}
              id={item.id}
              title={item.title || item.label}
              aria-disabled={isDisabled || undefined}
              aria-current={isActive ? 'page' : undefined}
              className={`${baseClasses} ${mobile ? 'is-mobile' : ''} ${activeClass}${isDisabled ? ' is-disabled' : ''}`}
              onClick={(e) => {
                if (isDisabled) return;
                setAccountMenuOpen(false);

                // Live View is open already: keep its layout
                if (item.id === 'nav-live' && isActive) {
                  e.preventDefault();
                  setMobileMenuOpen(false);
                  return;
                }

                // Force navigation and prevent default behavior
                if (item.href) {
                  navigateToAppPage(item.href, e);
                }

                // Call onClick function if provided
                if (item.onClick) {
                  item.onClick(e);
                }

                // Close mobile menu if open
                if (mobileMenuOpen) {
                  toggleMobileMenu();
                }
              }}
          >
            <NavIcon id={item.id} />
            <span className="sidebar-nav-label">{item.label}</span>
          </a>
        </li>
    );
  };

  const renderEditProfile = (mobile = false) => {
    return renderNavItem({
      id: 'nav-editProfile',
      onClick: openProfileModal,
      label: t('auth.editProfile'),
    }, mobile);
  };

  const renderCreateUserGroup = (mobile = false) => {
    return renderNavItem({
      id: 'nav-user-groups',
      href: 'camera-access.html?tab=user&action=create',
      title: t('cameraAccess.createUserGroup'),
      label: t('cameraAccess.newUserGroup'),
    }, mobile);
  };

  const renderLoginLogout = (login = false, mobile = false) => {
    return renderNavItem({
      id: login ? 'nav-login' : 'nav-logout',
      href: login ? "/login.html" : "/logout",
      label: login ? t('auth.login') : t('auth.logout'),
      baseClasses: (mobile ? 'text-right ' : '') + (login ? 'login-link' : 'logout-link'),
    }, mobile);
  };

  const saveLiveLayouts = useCallback(async (nextLayouts, previousLayouts = liveLayouts) => {
    const normalized = normalizeLiveLayouts(nextLayouts);
    setLiveLayouts(normalized);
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
      setLiveLayouts(savedLayouts);
      queryClient.setQueryData(['live-layouts'], savedLayouts);
      return savedLayouts;
    } catch (error) {
      const rollback = normalizeLiveLayouts(previousLayouts);
      setLiveLayouts(rollback);
      queryClient.setQueryData(['live-layouts'], rollback);
      showStatusMessage(error.message || 'Failed to save layouts', 'error', 8000);
      return rollback;
    }
  }, [liveLayouts]);

  const handleCreateLayout = useCallback(async (event) => {
    if (event) event.preventDefault();
    const name = newLayoutName.trim();
    if (!name) return;

    const previous = liveLayouts;
    const next = {
      layouts: [
        ...liveLayouts.layouts,
        {
          id: createLayoutId(),
          name,
          cols: WORKSPACE_GRID_COLS,
          rows: WORKSPACE_GRID_ROWS,
          tiles: [],
          cameras: [],
        },
      ],
    };
    setCreatingLayout(false);
    setNewLayoutName('');
    await saveLiveLayouts(next, previous);
  }, [liveLayouts, newLayoutName, saveLiveLayouts]);

  // The + button opens the name field, and closes it again
  const startCreateLayout = useCallback(() => {
    setCameraSearch('');
    setNewLayoutName('');
    setCreatingLayout((open) => !open);
  }, []);

  const startRenameLayout = useCallback((layout) => {
    setRenamingLayoutId(layout.id);
    setRenameLayoutName(layout.name);
  }, []);

  const handleRenameLayout = useCallback(async (event) => {
    if (event) event.preventDefault();
    const name = renameLayoutName.trim();
    if (!name || !renamingLayoutId) return;

    const previous = liveLayouts;
    const next = {
      layouts: liveLayouts.layouts.map((layout) => (
        layout.id === renamingLayoutId ? { ...layout, name } : layout
      )),
    };
    setRenamingLayoutId('');
    setRenameLayoutName('');
    await saveLiveLayouts(next, previous);
  }, [liveLayouts, renameLayoutName, renamingLayoutId, saveLiveLayouts]);

  const deleteLayout = useCallback(async (layoutId) => {
    const previous = liveLayouts;
    const next = {
      layouts: liveLayouts.layouts.filter((layout) => layout.id !== layoutId),
    };
    await saveLiveLayouts(next, previous);
  }, [liveLayouts, saveLiveLayouts]);

  // Layouts shared by someone else, or locked, cannot be changed
  const canChangeLayout = (layout) => !layout.sharedWithMe && !layout.locked;

  // Show cameras in Live View: on the view that is open, or added to a layout.
  // Live View opens that layout with the change unsaved, for the user to keep
  // or discard.
  const openCameras = useCallback((cameraNames, layoutId = '') => {
    const names = getCameraNameList(cameraNames);
    if (names.length === 0) return;
    setMobileMenuOpen(false);
    window.dispatchEvent(new CustomEvent('oneberry:open-cameras', { detail: { cameraNames: names, layoutId } }));
  }, []);

  // Look at some cameras of the view only; the layout stays as it is
  const showOnlyCameras = (cameraNames) => {
    setMobileMenuOpen(false);
    window.dispatchEvent(new CustomEvent('oneberry:show-only-cameras', { detail: { cameraNames } }));
  };

  // Lock, share or copy a layout: Live View does it and shows the dialog
  const requestLayoutAction = (action, layoutId) => {
    setMobileMenuOpen(false);
    window.dispatchEvent(new CustomEvent('oneberry:layout-action', { detail: { action, layoutId } }));
  };

  // "Add camera" in a sidebar layout's menu: pick cameras for that saved layout
  const openLayoutCameraPicker = useCallback((layout) => {
    setLayoutCameraPicker({
      layoutId: layout.id,
      title: layout.name,
      existing: new Set((layout.tiles || []).map((tile) => tile.camera)),
      selected: new Set(),
      search: '',
    });
  }, []);

  const saveLayoutCameraPicker = useCallback(() => {
    if (!layoutCameraPicker) return;
    // Keep the sidebar's camera order
    const cameraNames = sidebarCameraList.map((stream) => stream.name).filter((name) => layoutCameraPicker.selected.has(name));
    setLayoutCameraPicker(null);
    if (cameraNames.length === 0) return;
    openCameras(cameraNames, layoutCameraPicker.layoutId);
  }, [layoutCameraPicker, openCameras, sidebarCameraList]);

  // A click shows the layout in a temporary tab, which the next one replaces.
  // keep: the tab stays (double-click).
  const handleOpenLayout = useCallback((layoutId, event, keep = false) => {
    const href = makeLiveHref({ layout: layoutId });
    if (activeNav !== 'nav-live' || typeof window === 'undefined') {
      setMobileMenuOpen(false);
      navigateToAppPage(href, event);
      return;
    }

    event.preventDefault();
    setMobileMenuOpen(false);
    window.dispatchEvent(new CustomEvent('oneberry:show-live-layout', {
      detail: { layoutId, keep },
    }));
  }, [activeNav]);

  // Drag a layout onto the view to open it
  const handleLayoutDragStart = (layout, event) => {
    event.dataTransfer.clearData();
    event.dataTransfer.effectAllowed = 'copy';
    event.dataTransfer.setData('application/x-oneberry-layout', layout.id);
    window.dispatchEvent(new CustomEvent('oneberry:layout-drag', { detail: { name: layout.name } }));
  };

  const handleLayoutDragEnd = () => {
    window.dispatchEvent(new CustomEvent('oneberry:layout-drag', { detail: { name: '' } }));
  };

  const handleCameraDragStart = useCallback((event) => {
    const cameraName = event.currentTarget?.dataset?.cameraId || '';
    if (!cameraName) return;

    suppressNextCameraClickRef.current = true;
    const cameraNames = selectedCameraNames.has(cameraName) ? selectedCameraNameList : [cameraName];
    if (!selectedCameraNames.has(cameraName)) selectCameras(selectOnly(cameraName));
    // copy onto layouts, move into folders
    event.dataTransfer.effectAllowed = 'copyMove';
    event.dataTransfer.setData('text/plain', cameraNames[0]);
    event.dataTransfer.setData('application/x-oneberry-camera', cameraNames[0]);
    event.dataTransfer.setData('application/x-oneberry-cameras', JSON.stringify(cameraNames));
    setDraggingCameraNames(cameraNames);
    // Live View shows where they can be dropped
    window.dispatchEvent(new CustomEvent('oneberry:camera-drag', { detail: { cameraNames } }));
  }, [selectCameras, selectedCameraNameList, selectedCameraNames]);

  const handleCameraDragEnd = useCallback(() => {
    window.dispatchEvent(new CustomEvent('oneberry:camera-drag', { detail: { cameraNames: [] } }));
    setDraggingCameraNames([]);
    setDragOverFolderId('');
    setDragOverLayoutId('');
    setDragShowsLayouts(false);
    window.setTimeout(() => {
      suppressNextCameraClickRef.current = false;
    }, 50);
  }, []);

  // Click selects, Ctrl-click adds or removes, Shift-click selects a range,
  // double-click opens. A finger has no double-click, so a tap opens.
  const handleSourceCameraClick = useCallback((event) => {
    const cameraName = event.currentTarget?.dataset?.cameraId || '';
    if (!cameraName) return;

    event.preventDefault();
    if (suppressNextCameraClickRef.current) return;

    const { shiftKey } = event;
    if (shiftKey || event.ctrlKey || event.metaKey) {
      selectCameras((selection) => clickSelection(selection, cameraName, { shiftKey, order: navigableCameraNames }));
      return;
    }
    // Enter on a camera arrives as a click without a mouse button (detail 0)
    if (event.detail === 0) {
      openCameras(selectedCameraNames.has(cameraName) ? selectedCameraNameList : [cameraName]);
      return;
    }
    if (event.detail === 1) selectCameras(selectOnly(cameraName));
    if (event.pointerType === 'touch') openCameras([cameraName]);
  }, [navigableCameraNames, openCameras, selectCameras, selectedCameraNameList, selectedCameraNames]);

  const handleSourceCameraDoubleClick = useCallback((event) => {
    const cameraName = event.currentTarget?.dataset?.cameraId || '';
    event.preventDefault();
    if (!cameraName || event.shiftKey || event.ctrlKey || event.metaKey || event.pointerType === 'touch') return;
    openCameras([cameraName]);
  }, [openCameras]);

  // Arrows select the next camera (with Shift, a range), Space adds or removes
  // one, Enter opens (as a click)
  const handleSourceCameraKeyDown = useCallback((event) => {
    const cameraName = event.target?.dataset?.cameraId || '';
    if (event.key === ' ' && cameraName) {
      event.preventDefault();
      selectCameras((selection) => clickSelection(selection, cameraName, { order: navigableCameraNames }));
      return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;

    const links = [...event.currentTarget.querySelectorAll('a[data-camera-id]')];
    if (links.length === 0) return;
    event.preventDefault();
    const index = links.indexOf(event.target);
    const nextIndex = event.key === 'ArrowDown'
      ? Math.min(links.length - 1, index + 1)
      : (index < 0 ? links.length - 1 : Math.max(0, index - 1));
    links[nextIndex].focus();
    const nextName = links[nextIndex].dataset.cameraId;
    selectCameras((selection) => (event.shiftKey
      ? clickSelection(selection, nextName, { shiftKey: true, order: navigableCameraNames })
      : selectOnly(nextName)));
  }, [navigableCameraNames, selectCameras]);

  // The menu acts on all selected cameras; one that is not selected becomes the selection
  const openCameraMenu = useCallback((event, cameraName) => {
    if (!cameraSelectionRef.current.selected.has(cameraName)) selectCameras(selectOnly(cameraName));
    openSidebarMenu(event, 'camera', cameraName);
  }, [openSidebarMenu, selectCameras]);

  const saveCameraFolders = useCallback(async (nextFolders) => {
    const previous = cameraFolders;
    setCameraFolders(nextFolders);
    try {
      const saved = await fetchJSON('/api/camera-folders', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders(),
        },
        body: JSON.stringify({ folders: nextFolders }),
        timeout: 10000,
        retries: 0,
      });
      setCameraFolders(saved?.folders || nextFolders);
      queryClient.setQueryData(['camera-folders'], saved);
      return true;
    } catch (error) {
      setCameraFolders(previous);
      showStatusMessage(error.message || 'Failed to save camera folders', 'error', 6000);
      return false;
    }
  }, [cameraFolders]);

  const startCreateFolder = useCallback(() => {
    setCameraSearch('');
    setSidebarView('cameras');
    setCreatingFolder(true);
  }, []);

  const handleCreateFolder = useCallback(async (event) => {
    if (event) event.preventDefault();
    const name = newFolderName.trim();
    if (!name) return;
    if (cameraFolders.some((folder) => folder.name.toLowerCase() === name.toLowerCase())) {
      showStatusMessage(`A folder named "${name}" already exists`, 'error', 5000);
      return;
    }
    setCreatingFolder(false);
    setNewFolderName('');
    await saveCameraFolders([...cameraFolders, { id: createCameraFolderId(), name, cameras: [] }]);
  }, [cameraFolders, newFolderName, saveCameraFolders]);

  const toggleFolderCollapsed = useCallback((folderId) => {
    setCollapsedFolderIds((previous) => {
      const next = new Set(previous);
      if (next.has(folderId)) next.delete(folderId); else next.add(folderId);
      return next;
    });
  }, []);

  // Open the Add Camera form with this folder selected
  const addNewCameraToFolder = useCallback((folder) => {
    setCollapsedFolderIds((previous) => {
      const next = new Set(previous);
      next.delete(folder.id);
      return next;
    });
    setCameraDialogRequest({ action: 'add', folderId: folder.id });
  }, []);

  const openFolderCameraPicker = useCallback((folder) => {
    setFolderPicker({ folderId: folder.id, selected: new Set(folder.cameras || []) });
  }, []);

  // Save the picker: the folder holds exactly the checked cameras; a checked
  // camera is moved out of any other folder (a camera is in one folder only)
  const saveFolderCameraPicker = useCallback(async () => {
    if (!folderPicker) return;
    const { folderId, selected } = folderPicker;
    const ordered = sidebarCameraList.map((stream) => stream.name).filter((name) => selected.has(name));
    const nextFolders = cameraFolders.map((folder) => (
      folder.id === folderId
        ? { ...folder, cameras: ordered }
        : { ...folder, cameras: (folder.cameras || []).filter((name) => !selected.has(name)) }
    ));
    setFolderPicker(null);
    if (await saveCameraFolders(nextFolders)) {
      setCollapsedFolderIds((previous) => {
        const next = new Set(previous);
        next.delete(folderId);
        return next;
      });
    }
  }, [cameraFolders, folderPicker, saveCameraFolders, sidebarCameraList]);

  // Move cameras into a folder (folderId) or out of all folders (null). A
  // camera is only ever in one folder, so it leaves any other folder first.
  const moveCamerasToFolder = useCallback(async (folderId, cameraNames) => {
    const names = Array.from(new Set(cameraNames)).filter((name) => streamByName.has(name));
    if (names.length === 0) return;
    const moving = new Set(names);
    const target = folderId ? cameraFolders.find((folder) => folder.id === folderId) : null;
    if (folderId && !target) return;
    const alreadyThere = target && names.every((name) => (target.cameras || []).includes(name));
    const inAnyFolder = names.some((name) => cameraFolders.some((folder) => (folder.cameras || []).includes(name)));
    if (alreadyThere || (!folderId && !inAnyFolder)) return;

    const nextFolders = cameraFolders.map((folder) => {
      const kept = (folder.cameras || []).filter((name) => !moving.has(name));
      return folder.id === folderId ? { ...folder, cameras: [...kept, ...names] } : { ...folder, cameras: kept };
    });
    if (await saveCameraFolders(nextFolders)) {
      if (folderId) {
        setCollapsedFolderIds((previous) => {
          const next = new Set(previous);
          next.delete(folderId);
          return next;
        });
      }
      const label = names.length === 1 ? names[0] : `${names.length} cameras`;
      showStatusMessage(folderId ? `Moved ${label} to ${target.name}` : `Removed ${label} from its folder`, 'success', 2500);
    }
  }, [cameraFolders, saveCameraFolders, streamByName]);

  const readDraggedCameraNames = (event) => {
    const types = Array.from(event.dataTransfer.types || []);
    if (types.includes('application/x-oneberry-cameras')) {
      try {
        const names = getCameraNameList(JSON.parse(event.dataTransfer.getData('application/x-oneberry-cameras')));
        if (names.length > 0) return names;
      } catch {
        // fall back to the single camera below
      }
    }
    const single = event.dataTransfer.getData('application/x-oneberry-camera') || event.dataTransfer.getData('text/plain');
    return single ? [single] : [];
  };

  // Drag-and-drop handlers for a folder row (or, with null, the "out of folders" zone)
  const folderDropProps = (folderId) => (canManageSidebarCameras ? {
    onDragOver: (event) => {
      if (!Array.from(event.dataTransfer.types || []).includes('application/x-oneberry-camera')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const key = folderId || '__unfiled__';
      if (dragOverFolderId !== key) setDragOverFolderId(key);
    },
    onDragLeave: (event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setDragOverFolderId('');
    },
    onDrop: (event) => {
      if (!Array.from(event.dataTransfer.types || []).includes('application/x-oneberry-camera')) return;
      event.preventDefault();
      setDragOverFolderId('');
      setDraggingCameraNames([]);
      moveCamerasToFolder(folderId, readDraggedCameraNames(event));
      selectCameras(EMPTY_SELECTION);
    },
  } : {});

  const startRenameFolder = (folder) => {
    setRenamingFolderId(folder.id);
    setRenameFolderName(folder.name);
  };

  const cancelRenameFolder = () => {
    setRenamingFolderId('');
    setRenameFolderName('');
  };

  const handleRenameFolder = async (event) => {
    event.preventDefault();
    const name = renameFolderName.trim();
    const folder = cameraFolders.find((item) => item.id === renamingFolderId);
    if (!name || !folder) return;
    if (cameraFolders.some((item) => item.id !== folder.id && item.name.toLowerCase() === name.toLowerCase())) {
      showStatusMessage(`A folder named "${name}" already exists`, 'error', 5000);
      return;
    }
    cancelRenameFolder();
    if (name === folder.name) return;
    await saveCameraFolders(cameraFolders.map((item) => (item.id === folder.id ? { ...item, name } : item)));
  };

  const requestDeleteFolder = useCallback((folder) => {
    if (folder.streams.length > 0) {
      showStatusMessage(`"${folder.name}" still has cameras. Remove them from the folder first.`, 'error', 5000);
      return;
    }
    setFolderToDelete(folder);
  }, []);

  const deleteFolder = useCallback((folder) => {
    if (!folder) return;
    saveCameraFolders(cameraFolders.filter((item) => item.id !== folder.id));
  }, [cameraFolders, saveCameraFolders]);

  // The dialogs open over Live View, which keeps playing
  const editCameraFromSidebar = useCallback((cameraName) => {
    setMobileMenuOpen(false);
    setCameraDialogRequest({ action: 'edit', cameraName });
  }, []);

  const deleteCameraFromSidebar = useCallback((cameraName) => {
    setMobileMenuOpen(false);
    setCameraDialogRequest({ action: 'delete', cameraName });
  }, []);

  const openBulkCameraDialog = (action, cameraNames) => {
    setMobileMenuOpen(false);
    setCameraDialogRequest({ action, cameraNames });
  };

  const getScreenState = (name) => {
    if (liveCameras.shownNames.has(name)) return 'now';
    return liveCameras.cameraNames.has(name) || liveCameras.layoutNames.has(name) ? 'waiting' : '';
  };

  const renderSidebarCameraRow = (stream, inFolder) => {
    const cameraHref = makeLiveHref({ cols: 1, rows: 1, stream: stream.name });
    return (
      <SidebarCameraRow
        key={stream.name}
        cameraHref={cameraHref}
        cameraName={stream.name}
        stream={stream}
        isSelected={selectedCameraNames.has(stream.name)}
        screen={getScreenState(stream.name)}
        onCameraClick={handleSourceCameraClick}
        onCameraDoubleClick={handleSourceCameraDoubleClick}
        onCameraDragStart={handleCameraDragStart}
        onCameraDragEnd={handleCameraDragEnd}
        menuOpen={sidebarMenu?.key === `camera:${stream.name}`}
        onOpenMenu={openCameraMenu}
        inFolder={inFolder}
        matchHint={isSearchingCameras ? (cameraSearchMatches.get(stream.name)?.hint || '') : ''}
      />
    );
  };

  const renderCameraFolder = (folder) => {
    const expanded = !isCameraFolderCollapsed(folder.id);
    const menuOpen = sidebarMenu?.key === `folder:${folder.id}`;
    const isEmpty = folder.streams.length === 0;
    return (
      <Fragment key={`folder-${folder.id}`}>
        <li
          className={`sidebar-camera-folder ${menuOpen ? 'is-menu-open' : ''} ${dragOverFolderId === folder.id ? 'is-drop-target' : ''}`}
          role="presentation"
          data-folder-id={folder.id}
          {...folderDropProps(folder.id)}
          onContextMenu={canManageSidebarCameras ? (event) => openSidebarMenu(event, 'folder', folder.id) : undefined}
        >
          {renamingFolderId === folder.id ? (
            <NameForm
              inRow
              label="Folder name"
              value={renameFolderName}
              onChange={setRenameFolderName}
              onSubmit={handleRenameFolder}
              onCancel={cancelRenameFolder}
            />
          ) : (
            <button
              type="button"
              className="sidebar-camera-folder-toggle"
              aria-expanded={expanded}
              onClick={() => toggleFolderCollapsed(folder.id)}
              title={folder.name}
            >
              <span className="sidebar-camera-folder-chevron" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 6l6 6-6 6" />
                </svg>
              </span>
              <span className="sidebar-camera-name">{folder.name}</span>
              <span className="sidebar-tree-count">{folder.streams.length}</span>
            </button>
          )}
          {canManageSidebarCameras && renamingFolderId !== folder.id && (
            <RowMenuButton label={`Open ${folder.name} folder menu`} isOpen={menuOpen} onOpen={(event) => openSidebarMenu(event, 'folder', folder.id)} />
          )}
        </li>
        {expanded && folder.streams.map((stream) => renderSidebarCameraRow(stream, true))}
        {expanded && isEmpty && (
          <li className="sidebar-camera-folder-empty" role="presentation">Empty folder</li>
        )}
      </Fragment>
    );
  };

  const renderCameraList = () => {
    const createFolderForm = creatingFolder && (
      <NameForm label="Folder name" value={newFolderName} onChange={setNewFolderName} onSubmit={handleCreateFolder} onCancel={closeNameForms} />
    );

    if (sidebarCameraList.length === 0 && allCameraFolders.length === 0) {
      return (
        <>
          {createFolderForm}
          <div className="sidebar-building-empty">No cameras</div>
        </>
      );
    }

    return (
      <>
        {createFolderForm}
        <ul
          className="sidebar-camera-tree sidebar-live-camera-list"
          role="listbox"
          aria-label="Camera list"
          aria-multiselectable="true"
          tabIndex={0}
          onKeyDown={handleSourceCameraKeyDown}
        >
          {cameraFolderView.map(renderCameraFolder)}
          {canManageSidebarCameras && draggingCameraNames.some((name) => camerasInFolders.has(name)) && (
            <li
              role="presentation"
              data-testid="sidebar-unfile-zone"
              className={`sidebar-camera-unfile-zone ${dragOverFolderId === '__unfiled__' ? 'is-drop-target' : ''}`}
              {...folderDropProps(null)}
            >
              Drop here to remove from folder
            </li>
          )}
          {ungroupedSidebarCameras.map((stream) => renderSidebarCameraRow(stream, false))}
        </ul>
      </>
    );
  };

  const addFoundCamera = (device) => {
    setMobileMenuOpen(false);
    setCameraDialogRequest({ action: 'add', view: 'manual', host: device.ip_address });
  };

  const renderFoundCameras = () => {
    const foundCount = sidebarDiscoveredCameraList.length;
    if (foundCount === 0 && !isDiscoveringCameras) {
      return null;
    }

    return (
      <div className="sidebar-found-cameras">
        <button
          type="button"
          className="sidebar-found-cameras-toggle"
          aria-expanded={foundCamerasExpanded}
          aria-controls="sidebar-found-cameras-panel"
          onClick={() => setFoundCamerasExpanded((expanded) => !expanded)}
          title="Cameras found on the network that are not added yet. Click one to add it."
        >
          <span className="sidebar-camera-folder-chevron" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 6l6 6-6 6" />
            </svg>
          </span>
          <span className="sidebar-camera-name">
            {isDiscoveringCameras && foundCount === 0 ? 'Scanning for cameras…' : 'Found cameras'}
          </span>
          {foundCount > 0 && <span className="sidebar-tree-count">{foundCount}</span>}
        </button>
        {foundCamerasExpanded && foundCount > 0 && (
          <ul
            id="sidebar-found-cameras-panel"
            className="sidebar-camera-tree sidebar-live-camera-list"
            aria-label="Found cameras"
          >
          {sidebarDiscoveredCameraList.map((device) => (
            <li
              key={`discovered-${device.ip_address}`}
              className={`sidebar-camera-node ${sidebarMenu?.key === `found:${device.ip_address}` ? 'is-menu-open' : ''}`}
              onContextMenu={(event) => openSidebarMenu(event, 'found', device.ip_address)}
            >
              <button
                type="button"
                className="sidebar-camera-link sidebar-network-camera-link"
                title={`${device.ip_address}${hasKnownModel(device) ? ` - ${[device.manufacturer, device.model].filter(isKnownValue).join(' ')}` : ''} - Found on the network. Click to add.`}
                onClick={() => addFoundCamera(device)}
              >
                <span className="sidebar-camera-status is-warning" aria-hidden="true"></span>
                <span className="sidebar-camera-name">{device.name || device.ip_address}</span>
                {hasKnownModel(device) && <span className="sidebar-camera-auth-badge">{device.model}</span>}
              </button>
              <RowMenuButton
                label={`Open ${device.name || device.ip_address} menu`}
                isOpen={sidebarMenu?.key === `found:${device.ip_address}`}
                onOpen={(event) => openSidebarMenu(event, 'found', device.ip_address)}
              />
            </li>
          ))}
          </ul>
        )}
      </div>
    );
  };

  // Layouts whose name has every word of the search
  const layoutMatches = isSearchingCameras
    ? liveLayouts.layouts.filter((layout) => cameraSearchTerms.every((term) => layout.name.toLowerCase().includes(term)))
    : liveLayouts.layouts;

  const shownView = dragShowsLayouts ? 'layouts' : sidebarView;

  const renderViewButton = (view, label, count) => (
    <button
      type="button"
      className="sidebar-view-button"
      aria-pressed={shownView === view}
      aria-controls={view === 'cameras' ? 'sidebar-camera-list-panel' : 'sidebar-layouts-panel'}
      onClick={() => {
        setSidebarView(view);
        setCameraSearch('');
        closeNameForms();
      }}
      onDragOver={(event) => {
        // Dragging cameras over Layouts shows the layouts to drop them on
        if (!Array.from(event.dataTransfer.types || []).includes('application/x-oneberry-camera')) return;
        setDragShowsLayouts(view === 'layouts' && !isSearchingCameras);
      }}
    >
      <span>{label}</span>
      <span className="sidebar-view-count" data-testid={view === 'cameras' ? 'sidebar-camera-count' : 'sidebar-layout-count'}>{count}</span>
    </button>
  );

  const renderAddButton = () => {
    if (sidebarView === 'layouts') {
      return (
        <button
          type="button"
          className="sidebar-add-button"
          data-testid="sidebar-create-layout"
          aria-label="Create new layout"
          title="Create new layout"
          onClick={startCreateLayout}
        >
          <PlusIcon />
        </button>
      );
    }
    if (!canManageSidebarCameras) return null;
    return (
      <button
        type="button"
        className="sidebar-add-button"
        aria-label="Add camera or folder"
        title="Add camera or folder"
        aria-haspopup="menu"
        aria-expanded={sidebarMenu?.key === 'add:'}
        onClick={(event) => openSidebarMenu(event, 'add')}
      >
        <PlusIcon />
      </button>
    );
  };

  const renderSearch = () => (
    <div className="sidebar-camera-search" role="search">
      <input
        type="search"
        value={cameraSearch}
        placeholder="Search cameras and layouts"
        aria-label="Search cameras and layouts"
        title="Cameras are found by name, tag, IP address or RTSP link"
        data-testid="sidebar-camera-search"
        autoComplete="off"
        spellCheck={false}
        onInput={(event) => setCameraSearch(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            setCameraSearch('');
            event.currentTarget.blur();
          } else if (event.key === 'ArrowDown') {
            // Down arrow moves into the list of results
            event.preventDefault();
            event.currentTarget.closest('.sidebar-panel')?.querySelector('a[data-camera-id], .sidebar-layout-title')?.focus();
          }
        }}
      />
      {cameraSearch && (
        <button
          type="button"
          className="sidebar-camera-search-clear"
          aria-label="Clear search"
          title="Clear search"
          onClick={() => setCameraSearch('')}
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
            <path strokeLinecap="round" strokeWidth="1.6" d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
          </svg>
        </button>
      )}
    </div>
  );

  // Cameras | Layouts, one search over both, and the list
  const renderPanel = () => {
    const searchText = cameraSearch.trim();
    const showCameras = isSearchingCameras ? visibleCameraCount > 0 : shownView === 'cameras';
    const showLayouts = isSearchingCameras ? layoutMatches.length > 0 : shownView === 'layouts';
    const camerasPart = (
      // Browsers end a drag when the dragged row is hidden, so while the layouts
      // take its place the list is only moved out of sight
      <div
        key="cameras"
        id="sidebar-camera-list-panel"
        className={dragShowsLayouts ? 'is-out-of-sight' : ''}
        hidden={!dragShowsLayouts && !showCameras}
      >
        {isSearchingCameras && <div className="sidebar-result-heading">Cameras</div>}
        {(showCameras || dragShowsLayouts) && renderCameraList()}
        {!isSearchingCameras && renderFoundCameras()}
      </div>
    );
    const layoutsPart = (showLayouts || dragShowsLayouts) && (
      <div key="layouts" id="sidebar-layouts-panel">
        {isSearchingCameras && !dragShowsLayouts && <div className="sidebar-result-heading">Layouts</div>}
        {renderLayouts()}
      </div>
    );
    return (
      <section className="sidebar-panel" aria-label="Cameras and layouts">
        <div className="sidebar-panel-head">
          <div className="sidebar-view-switch" role="group" aria-label="Show cameras or layouts">
            {renderViewButton('cameras', 'Cameras', isSearchingCameras ? visibleCameraCount : sidebarCameraList.length)}
            {renderViewButton('layouts', 'Layouts', layoutMatches.length)}
          </div>
          <div className="sidebar-search-row">
            {renderSearch()}
            {renderAddButton()}
          </div>
        </div>
        <div
          {...selectionBox.listProps}
          className="sidebar-panel-list"
          onContextMenu={(event) => {
            // Empty space: what the + button offers
            if (event.target.closest('.sidebar-layout-camera')) event.preventDefault();
            else if (sidebarView === 'layouts') openSidebarMenu(event, 'new-layout');
            else if (canManageSidebarCameras) openSidebarMenu(event, 'add');
          }}
        >
          {isSearchingCameras && !showCameras && !showLayouts && (
            <div className="sidebar-building-empty" data-testid="sidebar-camera-search-empty">
              Nothing matches "{searchText}"
            </div>
          )}
          {sidebarView === 'layouts' ? [layoutsPart, camerasPart] : [camerasPart, layoutsPart]}
          <div ref={selectionBox.boxRef} className="sidebar-selection-box" data-testid="sidebar-selection-box" aria-hidden="true" />
        </div>
        {selectedCameraNames.size > 1 && (
          <div className="sidebar-selection-bar" data-testid="sidebar-selection-bar" role="status">
            {selectedCameraNames.size} cameras selected
          </div>
        )}
      </section>
    );
  };

  // What the open menu offers: { title, items, hint }, or null when its
  // camera, folder or layout is gone
  const getSidebarMenu = () => {
    const { type, id } = sidebarMenu;
    if (type === 'camera') {
      if (!streamByName.has(id)) return null;
      const names = selectedCameraNames.has(id) ? selectedCameraNameList : [id];
      const isSingle = names.length === 1;
      const isInView = names.every((name) => liveCameras.cameraNames.has(name));
      const canShowOnly = names.every((name) => liveCameras.cameraNames.has(name) || liveCameras.layoutNames.has(name));
      const isShownOnly = names.length === liveCameras.shownNames.size && names.every((name) => liveCameras.shownNames.has(name));
      return {
        title: isSingle ? names[0] : `${names.length} cameras selected`,
        sections: [
          [
            {
              label: 'Add to view',
              testId: 'camera-menu-add',
              disabled: isInView || Boolean(liveCameras.lockedReason),
              title: isInView ? 'Already in this view' : liveCameras.lockedReason || undefined,
              onSelect: () => openCameras(names),
            },
            {
              label: isSingle ? 'Show only this camera' : `Show only these ${names.length}`,
              testId: 'camera-menu-show-only',
              disabled: !canShowOnly || isShownOnly,
              title: !canShowOnly ? 'Add to view first' : isShownOnly ? 'Shown now' : undefined,
              onSelect: () => showOnlyCameras(names),
            },
          ],
          canManageSidebarCameras && [
            isSingle
              ? { label: 'Edit', onSelect: () => editCameraFromSidebar(names[0]) }
              : { label: 'Edit recording', testId: 'camera-menu-edit-recording', onSelect: () => openBulkCameraDialog('recording', names) },
            names.some((name) => camerasInFolders.has(name)) && {
              label: 'Remove from folder',
              onSelect: () => moveCamerasToFolder(null, names),
            },
          ],
          canManageSidebarCameras && [isSingle
            ? { label: 'Delete', danger: true, onSelect: () => deleteCameraFromSidebar(names[0]) }
            : { label: `Delete ${names.length} cameras`, testId: 'camera-menu-delete', danger: true, onSelect: () => openBulkCameraDialog('delete', names) }],
        ],
      };
    }
    if (type === 'folder') {
      const folder = allCameraFolders.find((item) => item.id === id);
      if (!folder) return null;
      const isEmpty = folder.streams.length === 0;
      return {
        title: folder.name,
        sections: [
          [
            isAdmin && { label: 'Add new camera', onSelect: () => addNewCameraToFolder(folder) },
            { label: 'Move cameras here', onSelect: () => openFolderCameraPicker(folder) },
          ],
          [{ label: 'Rename', onSelect: () => startRenameFolder(folder) }],
          [{ label: 'Delete folder', danger: true, disabled: !isEmpty, onSelect: () => requestDeleteFolder(folder) }],
        ],
        hint: isEmpty ? '' : 'Only empty folders can be deleted',
      };
    }
    if (type === 'layout') {
      const layout = liveLayouts.layouts.find((item) => item.id === id);
      if (!layout) return null;
      const canChange = canChangeLayout(layout);
      return {
        title: layout.name,
        sections: [
          [{ label: 'Open', onSelect: (event) => handleOpenLayout(layout.id, event, true) }],
          [
            canChange && { label: 'Add camera', testId: 'layout-menu-add-camera', onSelect: () => openLayoutCameraPicker(layout) },
            canChange && { label: 'Rename', onSelect: () => startRenameLayout(layout) },
            !layout.sharedWithMe && { label: layout.locked ? 'Unlock' : 'Lock', testId: 'layout-menu-lock', onSelect: () => requestLayoutAction('lock', layout.id) },
          ],
          [
            { label: 'Save a copy', testId: 'layout-menu-copy', onSelect: () => requestLayoutAction('copy', layout.id) },
            !layout.sharedWithMe && isAdmin && { label: 'Share', testId: 'layout-menu-share', onSelect: () => requestLayoutAction('share', layout.id) },
          ],
          [canChange && { label: 'Delete', danger: true, onSelect: () => setLayoutToDelete(layout) }],
        ],
        hint: canChange ? '' : (layout.sharedWithMe ? 'Shared with you, to watch only' : 'Locked. Unlock it to change it.'),
      };
    }
    if (type === 'found') {
      const device = sidebarDiscoveredCameraList.find((item) => item.ip_address === id);
      return device ? {
        title: device.name || device.ip_address,
        sections: [
          [{ label: 'Add', onSelect: () => addFoundCamera(device) }],
          [{ label: 'Remove from list', danger: true, onSelect: () => setDiscoveredDeviceToRemove(device) }],
        ],
      } : null;
    }
    if (type === 'new-layout') return { sections: [[{ label: 'Create layout', onSelect: startCreateLayout }]] };
    return {
      sections: [[
        isAdmin && {
          label: 'Add camera',
          onSelect: () => {
            setMobileMenuOpen(false);
            setCameraDialogRequest({ action: 'add' });
          },
        },
        { label: 'Create folder', onSelect: startCreateFolder },
      ]],
    };
  };

  const renderSidebarMenu = () => {
    const menu = sidebarMenu && getSidebarMenu();
    if (!menu) return null;
    return (
      <SidebarMenu
        key={sidebarMenu.key}
        place={sidebarMenu.place}
        title={menu.title}
        sections={menu.sections.filter(Boolean)}
        hint={menu.hint}
        onClose={() => setSidebarMenu(null)}
      />
    );
  };

  const renderLayoutRow = (layout) => {
    const expanded = expandedLayouts[layout.id] === true;
    const canDrop = canChangeLayout(layout);
    const isDropTarget = canDrop && dragOverLayoutId === layout.id;
    const isActive = activeNav === 'nav-live' && liveSelection.layout === layout.id;

    return (
      <li
        key={layout.id}
        className={`sidebar-layout-node ${sidebarMenu?.key === `layout:${layout.id}` ? 'is-menu-open' : ''} ${isDropTarget ? 'is-drop-target' : ''} ${draggingCameraNames.length > 0 && !canDrop ? 'is-not-droppable' : ''}`}
        onDragOver={(event) => {
          if (!canDrop) return;
          const types = Array.from(event.dataTransfer.types || []);
          if (!types.includes('application/x-oneberry-camera')) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          setDragOverLayoutId(layout.id);
        }}
        onDragLeave={() => setDragOverLayoutId('')}
        onDrop={(event) => {
          if (!canDrop) return;
          const types = Array.from(event.dataTransfer.types || []);
          if (!types.includes('application/x-oneberry-camera')) return;
          event.preventDefault();
          setDragOverLayoutId('');
          openCameras(readDraggedCameraNames(event), layout.id);
          selectCameras(EMPTY_SELECTION);
        }}
      >
        <div className="sidebar-layout-row" onContextMenu={(event) => openSidebarMenu(event, 'layout', layout.id)}>
          <button
            type="button"
            className="sidebar-tree-toggle"
            onClick={() => toggleLayoutNode(layout.id)}
            aria-label={expanded ? `Collapse ${layout.name}` : `Expand ${layout.name}`}
            aria-expanded={expanded}
          >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d={expanded ? 'M4 6l4 4 4-4' : 'M6 4l4 4-4 4'} />
            </svg>
          </button>
          {renamingLayoutId === layout.id ? (
            <NameForm
              inRow
              label="Layout name"
              value={renameLayoutName}
              onChange={setRenameLayoutName}
              onSubmit={handleRenameLayout}
              onCancel={() => {
                setRenamingLayoutId('');
                setRenameLayoutName('');
              }}
            />
          ) : (
            <a
              href={makeLiveHref({ layout: layout.id })}
              className={`sidebar-layout-title no-underline ${isActive ? 'is-active' : ''}`}
              title={`${layout.name}, ${layout.tiles.length} ${layout.tiles.length === 1 ? 'camera' : 'cameras'}. Double-click to keep it open in its own tab.`}
              aria-current={isActive ? 'true' : undefined}
              draggable={true}
              onDragStart={(event) => handleLayoutDragStart(layout, event)}
              onDragEnd={handleLayoutDragEnd}
              onClick={(event) => handleOpenLayout(layout.id, event)}
              onDblClick={(event) => handleOpenLayout(layout.id, event, true)}
            >
              <span className="sidebar-tree-label">{layout.name}</span>
              {liveCameras.unsavedLayoutIds.has(layout.id) && <span className="sidebar-layout-unsaved">Unsaved</span>}
              <span className="sidebar-tree-count">{layout.tiles.length}</span>
            </a>
          )}
          {renamingLayoutId !== layout.id && (
            <RowMenuButton
              label={`Open ${layout.name} layout menu`}
              isOpen={sidebarMenu?.key === `layout:${layout.id}`}
              onOpen={(event) => openSidebarMenu(event, 'layout', layout.id)}
            />
          )}
        </div>
        {expanded && (
          <ul className="sidebar-layout-camera-tree">
            {layout.tiles.map((tile, index) => {
              const cameraName = tile.camera;
              const stream = streamByName.get(cameraName);
              return <SidebarLayoutCamera key={`${tile.id}-${index}`} cameraName={cameraName} stream={stream} />;
            })}
          </ul>
        )}
      </li>
    );
  };

  const renderLayouts = () => {
    const shared = layoutMatches.filter((layout) => layout.sharedWithMe);
    const mine = layoutMatches.filter((layout) => !layout.sharedWithMe);
    return (
      <>
        {creatingLayout && (
          <NameForm label="Layout name" value={newLayoutName} onChange={setNewLayoutName} onSubmit={handleCreateLayout} onCancel={closeNameForms} />
        )}
        {liveLayouts.layouts.length === 0 && !creatingLayout && (
          <div className="sidebar-building-empty">
            No layouts yet. Put cameras on the view, then choose Save as layout.
          </div>
        )}
        {[['Shared', shared], ['Mine', mine]].map(([title, layouts]) => layouts.length > 0 && (
          <Fragment key={title}>
            {/* Headings only matter once there are two kinds */}
            {shared.length > 0 && <div className="sidebar-result-heading">{title === 'Shared' ? 'Shared with me' : title}</div>}
            <ul className="sidebar-layout-tree">{layouts.map(renderLayoutRow)}</ul>
          </Fragment>
        ))}
      </>
    );
  };

  return (
      <>
      <header className={`app-header dashboard-sidebar ${hasPanel ? '' : 'is-menu-only'} ${mobileMenuOpen ? 'is-mobile-open' : ''} ${sidebarCollapsed ? 'is-collapsed' : ''} ${isDraggingSidebar ? 'is-resizing' : ''}`}>
        {/* Top bar on small screens; the menu below replaces it on wide ones */}
        <div className="sidebar-brand-row">
          <div className="logo sidebar-brand">
            <span className="sidebar-brand-mark">O</span>
            <h1>Oneberry</h1>
          </div>
          <button
              type="button"
              className="mobile-menu-toggle"
              onClick={toggleMobileMenu}
              aria-label={t('nav.toggleMenu')}
              aria-expanded={mobileMenuOpen}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d={mobileMenuOpen ? "M6 18L18 6M6 6l12 12" : "M4 7h16M4 12h16M4 17h16"} />
            </svg>
          </button>
        </div>

        <div className="sidebar-content">
          <div className="sidebar-rail">
            <span className="sidebar-brand-mark sidebar-rail-mark" title={`Oneberry v${version}`} aria-hidden="true">O</span>
            <nav className="sidebar-main-nav" aria-label="Primary navigation">
              <ul>
                {navItems.map((navItem) => renderNavItem(navItem, true))}
              </ul>
            </nav>
            <div className="sidebar-rail-foot">
              {hasPanel && <button
                type="button"
                className="sidebar-nav-link sidebar-collapse-toggle"
                onClick={toggleSidebarCollapsed}
                aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                title={sidebarCollapsed ? 'Show cameras and layouts' : 'Hide cameras and layouts'}
              >
                <NavIcon id="nav-toggle-list" />
                <span className="sidebar-nav-label">{sidebarCollapsed ? 'Show list' : 'Hide list'}</span>
              </button>}
              <div className="sidebar-account">
                <button
                  type="button"
                  className={`sidebar-nav-link ${accountMenuOpen ? 'is-active' : ''}`}
                  data-testid="sidebar-account-button"
                  title={displayUsername}
                  aria-haspopup="true"
                  aria-expanded={accountMenuOpen}
                  onClick={() => setAccountMenuOpen((open) => !open)}
                >
                  <NavIcon id="nav-editProfile" />
                  <span className="sidebar-nav-label">{displayUsername}</span>
                </button>
                {accountMenuOpen && (
                  <div className="sidebar-account-popover" data-testid="sidebar-account-menu">
                    <div className="sidebar-account-head">
                      <strong>{displayUsername}</strong>
                      <span className="version">Oneberry v{version}</span>
                      {demoMode && !localStorage.getItem('auth') && (
                        <span className="sidebar-demo-badge">{t('auth.demoMode')}</span>
                      )}
                    </div>
                    <div className="sidebar-account-tools">
                      <ThemeToggle className="sidebar-theme-toggle" />
                      <LanguageSelector mobile={true}/>
                    </div>
                    <ul className="sidebar-user-actions">
                      {canEditCurrentUser && renderEditProfile(true)}
                      {isAdmin && renderCreateUserGroup(true)}
                      {authEnabled && (
                        demoMode && !localStorage.getItem('auth') ? renderLoginLogout(true, true) : renderLoginLogout(false, true)
                      )}
                    </ul>
                  </div>
                )}
              </div>
            </div>
          </div>
          {hasPanel && renderPanel()}
        </div>
        {hasPanel && <div
          className="sidebar-resize-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          title="Drag to resize. Drag left to collapse."
          onPointerDown={handleSidebarDragStart}
        />}
      </header>
      {renderSidebarMenu()}
      {hasPanel && cameraDialogRequest && <CameraDialogs request={cameraDialogRequest} streams={sidebarCameraList} />}
      <ConfirmDialog
        isOpen={discoveredDeviceToRemove !== null}
        onClose={() => setDiscoveredDeviceToRemove(null)}
        onConfirm={() => removeDiscoveredDevice(discoveredDeviceToRemove)}
        title="Are you sure?"
        message={`Remove ${discoveredDeviceToRemove?.name || discoveredDeviceToRemove?.ip_address || ''} from the camera list? It will no longer be shown here, even after the next network scan.`}
        confirmLabel="Remove"
      />
      <ConfirmDialog
        isOpen={layoutToDelete !== null}
        onClose={() => setLayoutToDelete(null)}
        onConfirm={() => deleteLayout(layoutToDelete.id)}
        title="Delete layout?"
        message={`"${layoutToDelete?.name || ''}" is removed for good. Its cameras are not affected.`}
        confirmLabel="Delete"
      />
      <ConfirmDialog
        isOpen={folderToDelete !== null}
        onClose={() => setFolderToDelete(null)}
        onConfirm={() => deleteFolder(folderToDelete)}
        title="Are you sure?"
        message={`Delete the folder "${folderToDelete?.name || ''}"?`}
        confirmLabel="Delete"
      />
      {folderPicker && (
        <Dialog portal size="md" data-testid="folder-picker" dismissOnBackdrop onClose={() => setFolderPicker(null)}
          title={`Move cameras to "${cameraFolders.find((folder) => folder.id === folderPicker.folderId)?.name}"`}
          description="Checked cameras are shown in this folder. A camera can only be in one folder.">
          <DialogBody>
            <div className="border border-border rounded-md divide-y divide-border">
              {sidebarCameraList.length === 0 && (
                <div className="p-3 text-sm text-muted-foreground">No cameras</div>
              )}
              {sidebarCameraList.map((stream) => {
                const otherFolder = cameraFolders.find((folder) => (
                  folder.id !== folderPicker.folderId && (folder.cameras || []).includes(stream.name)
                ));
                const checked = folderPicker.selected.has(stream.name);
                return (
                  <label key={stream.name} className="flex items-center gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-muted">
                    <Checkbox
                      checked={checked}
                      onChange={() => setFolderPicker((current) => {
                        const selected = new Set(current.selected);
                        if (selected.has(stream.name)) selected.delete(stream.name); else selected.add(stream.name);
                        return { ...current, selected };
                      })}
                    />
                    <span className="flex-1 truncate">{stream.name}</span>
                    {otherFolder && (
                      <span className="text-xs text-muted-foreground truncate">
                        {checked ? `moves from ${otherFolder.name}` : `in ${otherFolder.name}`}
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button onClick={() => setFolderPicker(null)}>Cancel</Button>
            <Button variant="primary" onClick={saveFolderCameraPicker}>Save</Button>
          </DialogFooter>
        </Dialog>
      )}
      {layoutCameraPicker && (() => {
        const inLayout = layoutCameraPicker.existing;
        const terms = parseCameraSearch(layoutCameraPicker.search);
        const shown = terms.length > 0
          ? sidebarCameraList.filter((stream) => matchCameraSearch(stream, terms))
          : sidebarCameraList;
        const close = () => setLayoutCameraPicker(null);
        return (
          <Dialog portal size="md" data-testid="layout-camera-picker" dismissOnBackdrop onClose={close}
            title={layoutCameraPicker.title ? `Add cameras to "${layoutCameraPicker.title}"` : 'Add cameras to layout'}>
            <DialogBody className="space-y-3">
              <Input
                type="search"
                placeholder="Search cameras"
                aria-label="Search cameras"
                autoFocus
                value={layoutCameraPicker.search}
                onInput={(event) => {
                  const search = event.currentTarget.value;
                  setLayoutCameraPicker((current) => (current ? { ...current, search } : current));
                }}
              />
              <div className="border border-border rounded-md divide-y divide-border">
                {shown.length === 0 && (
                  <div className="p-3 text-sm text-muted-foreground">
                    {sidebarCameraList.length === 0 ? 'No cameras' : `No cameras match "${layoutCameraPicker.search.trim()}"`}
                  </div>
                )}
                {shown.map((stream) => {
                  const already = inLayout.has(stream.name);
                  return (
                    <label
                      key={stream.name}
                      className={`flex items-center gap-3 px-3 py-2 text-sm ${already ? 'opacity-60' : 'cursor-pointer hover:bg-muted'}`}
                    >
                      <Checkbox
                        checked={already || layoutCameraPicker.selected.has(stream.name)}
                        disabled={already}
                        onChange={() => setLayoutCameraPicker((current) => {
                          if (!current) return current;
                          const selected = new Set(current.selected);
                          if (selected.has(stream.name)) selected.delete(stream.name); else selected.add(stream.name);
                          return { ...current, selected };
                        })}
                      />
                      <span className="flex-1 truncate">{stream.name}</span>
                      {already && <span className="text-xs text-muted-foreground">already in layout</span>}
                    </label>
                  );
                })}
              </div>
            </DialogBody>
            <DialogFooter align="between">
              <span className="text-sm text-muted-foreground">{layoutCameraPicker.selected.size} selected</span>
              <div className="flex gap-3">
                <Button onClick={close}>Cancel</Button>
                <Button variant="primary" disabled={layoutCameraPicker.selected.size === 0} onClick={saveLayoutCameraPicker}>
                  Add
                </Button>
              </div>
            </DialogFooter>
          </Dialog>
        );
      })()}
      {isProfileModalOpen && currentUser && (
        <EditUserModal
          currentUser={currentUser}
          formData={profileFormData}
          handleInputChange={handleProfileInputChange}
          handleEditUser={handleProfileSave}
          onClose={closeProfileModal}
          title={t('auth.editProfileTitle')}
          submitLabel={isSavingProfile ? t('common.saving') : t('common.saveChanges')}
          showPasswordField={true}
          showRoleField={false}
          showActiveField={false}
          showPasswordLockField={false}
          showAllowedTagsField={false}
          showAllowedLoginCidrsField={false}
          showClearLoginLockoutButton={false}
        />
      )}
      </>
  );
}
