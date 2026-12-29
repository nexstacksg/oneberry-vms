import {
  LIVE_TABS_STORAGE_KEY,
  createLayoutTab,
  keepTab,
  openLayoutTab,
  dropEmptyViews,
  isSingleNewView,
  loadLayoutTabs,
  moveTab,
  nextNewViewTitle,
  reconcileTabsWithLayouts,
  saveLayoutTabs,
  tabKeyAfterClose,
  startingTabs,
} from '../js/utils/live-layout-tabs.js';

const memoryStorage = () => {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
  };
};

describe('layout tabs', () => {
  it('names new views New 1, New 2, ...', () => {
    expect(nextNewViewTitle([])).toBe('New 1');
    const first = createLayoutTab('', []);
    const second = createLayoutTab('', [first]);
    expect(second.title).toBe('New 2');
    // a saved layout tab has no title of its own
    expect(createLayoutTab('abc', [first]).title).toBe('');
    // the first free number is reused
    expect(nextNewViewTitle([{ layoutId: '', title: 'New 2' }])).toBe('New 1');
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
      { key: 'b', layoutId: '', title: 'New 1', draft: { tiles: [{ instanceId: 't1' }], cellAspect: 'auto', cellSpacing: 'medium', autoGrid: true, baseline: '' }, temporary: false },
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

  it('drops tabs of deleted layouts, but keeps an unsaved draft as a new view', () => {
    const tabs = [
      { key: 'a', layoutId: 'kept', title: '', draft: null },
      { key: 'b', layoutId: 'gone', title: '', draft: null },
      { key: 'c', layoutId: 'gone2', title: '', draft: { tiles: [{ instanceId: 't' }], baseline: 'x' } },
    ];
    const next = reconcileTabsWithLayouts(tabs, ['kept']);
    expect(next.map((tab) => [tab.key, tab.layoutId, tab.title])).toEqual([['a', 'kept', ''], ['c', '', 'New 1']]);
    expect(next[1].draft.baseline).toBe('');
  });

  describe('temporary tabs', () => {
    const start = [createLayoutTab()];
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

  describe('new views', () => {
    const tab = (key, cameras, layoutId = '', title = layoutId ? '' : key) => ({
      key, layoutId, title, draft: cameras ? { tiles: cameras.map((cameraId) => ({ cameraId })) } : null,
    });
    const shown = ({ tabs, activeKey }) => [tabs.map((t) => t.title || t.key), activeKey];

    it('starts with one empty view', () => {
      const { tabs, activeKey } = startingTabs([]);
      expect(tabs).toEqual([{ key: activeKey, layoutId: '', title: 'New 1', draft: null }]);
      expect(isSingleNewView(tabs)).toBe(true);
      expect(isSingleNewView([tab('a', null, 'l1')])).toBe(false);
    });

    it('keeps empty views only while they are open', () => {
      const tabs = [tab('n1', null), tab('l', null, 'l1'), tab('n2', ['A'])];
      expect(dropEmptyViews(tabs, 'l').map((t) => t.key)).toEqual(['l', 'n2']);
      expect(dropEmptyViews(tabs, 'n1')).toHaveLength(3);
    });

    it('takes over the main view of earlier versions, in its place', () => {
      const main = tab('main', ['A', 'B'], '', 'Main view');
      expect(shown(startingTabs([main, tab('l', null, 'l1'), tab('n', ['C'], '', 'New 1')], 'l'))).toEqual([['New 2', 'l', 'New 1'], 'l']);
      expect(startingTabs([main], 'main').tabs[0].draft.tiles).toHaveLength(2);
      // An empty one goes, unless it is what was open
      const empty = tab('main', null, '', 'Main view');
      expect(shown(startingTabs([empty, tab('l', null, 'l1')], 'l'))).toEqual([['l'], 'l']);
      expect(shown(startingTabs([empty, tab('l', null, 'l1')], 'main'))).toEqual([['New 1', 'l'], 'main']);
    });

    it('moves a tab', () => {
      const tabs = ['a', 'b', 'c'].map((key) => tab(key, null, key));
      const keys = (key, index) => moveTab(tabs, key, index).map((t) => t.key).join('');
      expect([keys('a', 2), keys('c', 0), keys('b', 1), keys('a', 9), keys('x', 0)]).toEqual(['bca', 'cab', 'abc', 'bca', 'abc']);
    });
  });
});
