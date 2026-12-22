import {
  LIVE_TABS_STORAGE_KEY,
  MAIN_TAB_KEY,
  createLayoutTab,
  keepTab,
  openLayoutTab,
  createMainTab,
  loadLayoutTabs,
  nextUnsavedTitle,
  reconcileTabsWithLayouts,
  saveLayoutTabs,
  tabKeyAfterClose,
  withMainTab,
} from '../js/utils/live-layout-tabs.js';

const memoryStorage = () => {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
  };
};

describe('layout tabs', () => {
  it('names tabs without a saved layout Unsaved layout, Unsaved layout 2, ...', () => {
    expect(nextUnsavedTitle([])).toBe('Unsaved layout');
    const first = createLayoutTab('', []);
    const second = createLayoutTab('', [first]);
    expect(second.title).toBe('Unsaved layout 2');
    // a saved layout tab has no title of its own
    expect(createLayoutTab('abc', [first]).title).toBe('');
    // the first free number is reused
    expect(nextUnsavedTitle([{ layoutId: '', title: 'Unsaved layout 2' }])).toBe('Unsaved layout');
  });

  it('after closing the active tab, the one to its right is shown, else the left one', () => {
    const tabs = [{ key: 'a' }, { key: 'b' }, { key: 'c' }];
    expect(tabKeyAfterClose(tabs, 'b', 'b')).toBe('c');
    expect(tabKeyAfterClose(tabs, 'c', 'c')).toBe('b');
    expect(tabKeyAfterClose(tabs, 'a', 'c')).toBe('c');
    expect(tabKeyAfterClose([{ key: 'a' }], 'a', 'a')).toBe('');
  });

  it('tabs and drafts are kept per user in this browser', () => {
    const storage = memoryStorage();
    const tabs = [
      { key: 'a', layoutId: 'l1', title: '', draft: null, temporary: true },
      { key: 'b', layoutId: '', title: 'Unsaved layout', draft: { tiles: [{ instanceId: 't1' }], cellAspect: 'auto', cellSpacing: 'medium', autoGrid: true, baseline: '' }, temporary: false },
    ];
    saveLayoutTabs('alice', tabs, 'b', storage);
    expect(loadLayoutTabs('alice', storage)).toEqual({ tabs, activeKey: 'b' });
    expect(loadLayoutTabs('bob', storage)).toBeNull();
  });

  it('ignores broken saved data', () => {
    const storage = memoryStorage();
    storage.setItem(LIVE_TABS_STORAGE_KEY, '{not json');
    expect(loadLayoutTabs('alice', storage)).toBeNull();
    storage.setItem(LIVE_TABS_STORAGE_KEY, JSON.stringify({ user: 'alice', tabs: [{ nokey: 1 }], activeKey: 'x' }));
    expect(loadLayoutTabs('alice', storage)).toBeNull();
  });

  it('drops tabs of deleted layouts, but keeps an unsaved draft as an unsaved layout', () => {
    const tabs = [
      { key: 'a', layoutId: 'kept', title: '', draft: null },
      { key: 'b', layoutId: 'gone', title: '', draft: null },
      { key: 'c', layoutId: 'gone2', title: '', draft: { tiles: [{ instanceId: 't' }], baseline: 'x' } },
    ];
    const next = reconcileTabsWithLayouts(tabs, ['kept']);
    expect(next.map((tab) => [tab.key, tab.layoutId, tab.title])).toEqual([['a', 'kept', ''], ['c', '', 'Unsaved layout']]);
    expect(next[1].draft.baseline).toBe('');
  });

  describe('temporary tabs', () => {
    const start = [createMainTab()];
    const ids = (tabs) => tabs.map((tab) => tab.layoutId);

    test('the next layout replaces a temporary tab, in the same place', () => {
      const first = openLayoutTab(start, 'a');
      const both = openLayoutTab(first.tabs, 'b', { keep: true });
      expect(ids(both.tabs)).toEqual(['', 'b']);
      const kept = openLayoutTab(both.tabs, 'c');
      expect(ids(kept.tabs)).toEqual(['', 'b', 'c']);
      expect(ids(openLayoutTab(kept.tabs, 'd').tabs)).toEqual(['', 'b', 'd']);
    });

    test('a kept tab stays, and an open layout is not opened twice', () => {
      const first = openLayoutTab(start, 'a');
      const kept = openLayoutTab(first.tabs, 'a', { keep: true });
      expect(kept.key).toBe(first.key);
      expect(ids(openLayoutTab(kept.tabs, 'b').tabs)).toEqual(['', 'a', 'b']);
      expect(ids(openLayoutTab(keepTab(first.tabs, first.key), 'b').tabs)).toEqual(['', 'a', 'b']);
    });

    test('unsaved changes are never replaced', () => {
      const { tabs, key } = openLayoutTab(start, 'a');
      const changed = tabs.map((tab) => (tab.key === key ? { ...tab, draft: { tiles: [] } } : tab));
      const next = openLayoutTab(changed, 'b').tabs;
      expect(ids(next)).toEqual(['', 'a', 'b']);
      expect(next.filter((tab) => tab.temporary)).toHaveLength(1);
    });
  });

  describe('main view', () => {
    const tab = (key, cameras, layoutId = '') => ({
      key, layoutId, title: layoutId ? '' : key, draft: cameras ? { tiles: cameras.map((cameraId) => ({ cameraId })) } : null,
    });
    const shown = ({ tabs, activeKey }) => [tabs.map((t) => t.key), activeKey];

    it('is there on a first visit, and is always first', () => {
      expect(withMainTab([])).toEqual({ tabs: [createMainTab()], activeKey: MAIN_TAB_KEY });
      const main = createMainTab({ tiles: [{ cameraId: 'Lobby' }] });
      expect(withMainTab([tab('a', null, 'l1'), main], 'a')).toEqual({ tabs: [main, tab('a', null, 'l1')], activeKey: 'a' });
    });

    it('takes over the "New Layout" tabs of earlier versions', () => {
      const old = [tab('n1', null), tab('n2', ['A']), tab('l', null, 'l1'), tab('n3', ['A', 'B', 'C']), tab('n4', ['D', 'E'])];
      const fromLayout = withMainTab(old, 'l');
      expect(shown(fromLayout)).toEqual([[MAIN_TAB_KEY, 'l', 'n4'], 'l']);
      expect(fromLayout.tabs[0].draft.tiles).toHaveLength(3);
      const fromNew = withMainTab(old, 'n2');
      expect(shown(fromNew)).toEqual([[MAIN_TAB_KEY, 'l', 'n3', 'n4'], MAIN_TAB_KEY]);
      expect(fromNew.tabs[0].draft.tiles).toEqual([{ cameraId: 'A' }]);
    });
  });
});
