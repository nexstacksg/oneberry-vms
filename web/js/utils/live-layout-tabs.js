/**
 * Live View tabs. Every open layout has one, and so has every new view: cameras
 * put on screen without a layout, kept in this browser until the user saves
 * them as one. There is always at least one tab; a new view that is the only
 * one is shown without tabs. Changes to a layout stay a draft (shown on the
 * tab) until the user saves.
 *
 * Tab: { key, layoutId, title, draft, temporary }
 *   layoutId  saved layout shown in the tab ('' for a new view)
 *   title     name of a new view: "New 1", "New 2"...
 *   draft     what is on the tab but not saved: { tiles, cellAspect, cellSpacing,
 *             autoGrid, baseline }, or null for a layout shown as it was saved
 *             and for a new view without cameras
 *   temporary opened with a single click: the next layout opened takes its place,
 *             unless the user keeps it (double-click) or changes it
 */

export const LIVE_TABS_STORAGE_KEY = 'lightnvr-live-tabs-v1';
const NEW_VIEW_TITLE = /^New \d+$/;

export function createTabKey() {
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** "New 1", then "New 2"... (first free number). */
export function nextNewViewTitle(tabs) {
  const used = new Set((tabs || []).filter((tab) => !tab.layoutId).map((tab) => tab.title));
  let number = 1;
  while (used.has(`New ${number}`)) number += 1;
  return `New ${number}`;
}

/** A tab for a saved layout, or without layoutId a new view. */
export function createLayoutTab(layoutId = '', tabs = []) {
  return {
    key: createTabKey(),
    layoutId: layoutId || '',
    title: layoutId ? '' : nextNewViewTitle(tabs),
    draft: null,
  };
}

const isEmptyView = (tab) => !tab.layoutId && !(tab.draft?.tiles?.length > 0);

/** Without the new views that hold no cameras, unless one is the open tab. */
export function dropEmptyViews(tabs, activeKey) {
  return tabs.filter((tab) => tab.key === activeKey || !isEmptyView(tab));
}

/** Is this one new view and nothing else? Then there is nothing to switch between. */
export const isSingleNewView = (tabs) => tabs.length === 1 && !tabs[0].layoutId;

/**
 * The tabs to start with, from those saved earlier. The main view of earlier
 * versions, always there and first, becomes a new view like any other.
 * @returns {{ tabs: Object[], activeKey: string }}
 */
export function startingTabs(saved, activeKey = '') {
  const tabs = [];
  dropEmptyViews(saved || [], activeKey).forEach((tab) => {
    tabs.push(tab.layoutId || NEW_VIEW_TITLE.test(tab.title) ? tab : { ...tab, title: nextNewViewTitle([...tabs, ...saved]) });
  });
  if (tabs.length === 0) tabs.push(createLayoutTab());
  return { tabs, activeKey: tabs.some((tab) => tab.key === activeKey) ? activeKey : tabs[0].key };
}

/** Move a tab to another place in the row. */
export function moveTab(tabs, key, toIndex) {
  const tab = tabs.find((candidate) => candidate.key === key);
  if (!tab) return tabs;
  const next = tabs.filter((candidate) => candidate !== tab);
  next.splice(Math.max(0, Math.min(next.length, toIndex)), 0, tab);
  return next;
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
      title: tab.layoutId ? '' : (tab.title || ''),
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
 * this user). An unsaved draft of a deleted layout is kept as a new view.
 */
export function reconcileTabsWithLayouts(tabs, layoutIds) {
  const known = new Set(layoutIds || []);
  const next = [];
  (tabs || []).forEach((tab) => {
    if (!tab.layoutId || known.has(tab.layoutId)) {
      next.push(tab);
    } else if (tab.draft && tab.draft.tiles.length > 0) {
      next.push({ ...tab, layoutId: '', title: nextNewViewTitle(next), temporary: false, draft: { ...tab.draft, baseline: '' } });
    }
  });
  return next;
}
