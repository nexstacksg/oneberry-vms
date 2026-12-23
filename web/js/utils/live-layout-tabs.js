/**
 * Live View tabs. The first tab is always the main view: whatever cameras the
 * user puts on it, kept in this browser and never a layout until they choose
 * to save it as one. Every open layout has a tab beside it; changes to a
 * layout stay a draft (shown on the tab) until the user saves.
 *
 * Tab: { key, layoutId, title, draft, temporary }
 *   layoutId  saved layout shown in the tab ('' for the main view)
 *   title     name of a tab without a saved layout
 *   draft     what is on the tab but not saved: { tiles, cellAspect, cellSpacing,
 *             autoGrid, baseline }, or null for a layout shown as it was saved
 *   temporary opened with a single click: the next layout opened takes its place,
 *             unless the user keeps it (double-click) or changes it
 */

export const LIVE_TABS_STORAGE_KEY = 'lightnvr-live-tabs-v1';
export const MAIN_TAB_KEY = 'main';
export const MAIN_TAB_TITLE = 'Main view';
// Changes to a layout that was deleted meanwhile
export const UNSAVED_LAYOUT_TITLE = 'Unsaved layout';

export function createTabKey() {
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** "Unsaved layout", then "Unsaved layout 2"... (first free number). */
export function nextUnsavedTitle(tabs) {
  const used = new Set((tabs || []).filter((tab) => !tab.layoutId).map((tab) => tab.title));
  if (!used.has(UNSAVED_LAYOUT_TITLE)) return UNSAVED_LAYOUT_TITLE;
  for (let number = 2; ; number++) {
    const title = `${UNSAVED_LAYOUT_TITLE} ${number}`;
    if (!used.has(title)) return title;
  }
}

export function createLayoutTab(layoutId = '', tabs = []) {
  return {
    key: createTabKey(),
    layoutId: layoutId || '',
    title: layoutId ? '' : nextUnsavedTitle(tabs),
    draft: null,
  };
}

export function createMainTab(draft = null) {
  return { key: MAIN_TAB_KEY, layoutId: '', title: MAIN_TAB_TITLE, draft };
}

const cameraCount = (tab) => (tab.draft?.tiles || []).length;

/**
 * The main view, first. Before there was one, every camera opened made its own
 * "New Layout" tab: the one in use (or the fullest) becomes the main view,
 * others with several cameras are kept, and the rest are dropped.
 * @returns {{ tabs: Object[], activeKey: string }}
 */
export function withMainTab(tabs, activeKey = '') {
  const list = tabs || [];
  const main = list.find((tab) => tab.key === MAIN_TAB_KEY);
  if (main) {
    return { tabs: [main, ...list.filter((tab) => tab !== main)], activeKey: activeKey || MAIN_TAB_KEY };
  }
  const unsaved = list.filter((tab) => !tab.layoutId && cameraCount(tab) > 0);
  const source = unsaved.find((tab) => tab.key === activeKey) ||
    unsaved.reduce((best, tab) => (!best || cameraCount(tab) > cameraCount(best) ? tab : best), null);
  const others = list.filter((tab) => tab.layoutId || (tab !== source && cameraCount(tab) > 1));
  return {
    tabs: [createMainTab(source?.draft || null), ...others],
    activeKey: others.some((tab) => tab.key === activeKey) ? activeKey : MAIN_TAB_KEY,
  };
}

/** The tab stays open when other layouts are opened. */
export function keepTab(tabs, key) {
  return tabs.map((tab) => (tab.key === key && tab.temporary ? { ...tab, temporary: false } : tab));
}

/**
 * Open a layout: in the tab it has already, else in place of the temporary
 * tab, else in a new one. There is one temporary tab at most.
 * @param {boolean} keep  the tab must stay when another layout is opened
 * @returns {{ tabs: Object[], key: string }}
 */
export function openLayoutTab(tabs, layoutId, { keep = false } = {}) {
  const existing = tabs.find((tab) => tab.layoutId === layoutId);
  if (existing) return { tabs: keep ? keepTab(tabs, existing.key) : tabs, key: existing.key };

  const tab = { ...createLayoutTab(layoutId, tabs), temporary: !keep };
  // One with unsaved changes is not thrown away
  const replaced = tabs.find((candidate) => candidate.temporary && !candidate.draft);
  const others = tabs.map((candidate) => (candidate.temporary && candidate.draft ? { ...candidate, temporary: false } : candidate));
  return {
    tabs: replaced ? others.map((candidate) => (candidate.key === replaced.key ? tab : candidate)) : [...others, tab],
    key: tab.key,
  };
}

/** Tab to show after closing one: the tab to its right, else to its left. */
export function tabKeyAfterClose(tabs, closingKey, activeKey) {
  if (closingKey !== activeKey) return activeKey;
  const index = tabs.findIndex((tab) => tab.key === closingKey);
  const remaining = tabs.filter((tab) => tab.key !== closingKey);
  if (remaining.length === 0) return '';
  return remaining[Math.min(index, remaining.length - 1)].key;
}

function isValidTab(tab) {
  return tab && typeof tab.key === 'string' && tab.key &&
    typeof (tab.layoutId ?? '') === 'string' &&
    (tab.draft === null || tab.draft === undefined || (typeof tab.draft === 'object' && Array.isArray(tab.draft.tiles)));
}

/**
 * Saved tabs for this user, or null when there are none (or they belong to
 * another user who used this browser).
 */
export function loadLayoutTabs(username, storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(LIVE_TABS_STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || (data.user || '') !== (username || '')) return null;
    const tabs = (Array.isArray(data.tabs) ? data.tabs : []).filter(isValidTab).map((tab) => ({
      key: tab.key,
      layoutId: tab.layoutId || '',
      title: tab.layoutId ? '' : (tab.title || UNSAVED_LAYOUT_TITLE),
      // Older drafts may hold empty places from the 2x2, 3x3... presets
      draft: tab.draft ? { ...tab.draft, tiles: (tab.draft.tiles || []).filter((tile) => tile.type !== 'slot') } : null,
      temporary: Boolean(tab.temporary && tab.layoutId),
    }));
    if (tabs.length === 0) return null;
    const activeKey = tabs.some((tab) => tab.key === data.activeKey) ? data.activeKey : tabs[0].key;
    return { tabs, activeKey };
  } catch {
    return null;
  }
}

export function saveLayoutTabs(username, tabs, activeKey, storage = globalThis.localStorage) {
  try {
    storage?.setItem(LIVE_TABS_STORAGE_KEY, JSON.stringify({ user: username || '', tabs, activeKey }));
  } catch {
    // Storage full or blocked: tabs still work for this visit
  }
}

/**
 * Drop tabs of layouts that no longer exist (deleted, or no longer shared with
 * this user). An unsaved draft of a deleted layout is kept as a new layout.
 */
export function reconcileTabsWithLayouts(tabs, layoutIds) {
  const known = new Set(layoutIds || []);
  const next = [];
  (tabs || []).forEach((tab) => {
    if (!tab.layoutId || known.has(tab.layoutId)) {
      next.push(tab);
    } else if (tab.draft && tab.draft.tiles.length > 0) {
      next.push({ ...tab, layoutId: '', title: nextUnsavedTitle(next), temporary: false, draft: { ...tab.draft, baseline: '' } });
    }
  });
  return next;
}
