import { useFolderOutline } from '../ui/folder-outline.js';

/**
 * The bar above the video: one tab per open layout (Nx Witness), drawn as a
 * folder that opens into the video area. Children sit at the end of the bar.
 * isPlain: there is nothing to switch between, so no tabs, only the name
 * (and the camera that is expanded, if any).
 *
 * Tab: { key, layoutId, name, isDraft, isTemporary, isLocked }
 */
export function LiveTabHeader({ tabs, activeKey, isPlain, expandedCamera, onSelect, onKeep, onClose, onMove, onNew, onMenu, children }) {
  const shownTabs = isPlain ? [] : tabs;
  const { bar, line, fill, glide, listProps } = useFolderOutline({
    value: activeKey,
    // Anything that changes how wide the tabs are
    watch: JSON.stringify(shownTabs.map((tab) => [tab.key, tab.name, tab.isDraft, tab.isLocked])),
    radius: 8,
    inset: 1,
    onSelect: (tab) => onSelect(tab.dataset.tabKey),
    onMove: (tab, index) => onMove(tab.dataset.tabKey, index),
  });

  return (
    <div ref={bar} className="live-workspace-header">
      <svg className="live-layout-outline" aria-hidden="true">
        <path ref={fill} className="live-layout-outline-fill" />
        <path ref={line} className="live-layout-outline-line" />
      </svg>
      <span ref={glide} className="live-layout-glide" aria-hidden="true" />
      {isPlain && <span className="live-layout-plain" data-testid="live-view-plain">Live view{expandedCamera && <span className="live-layout-crumb">{expandedCamera}</span>}</span>}
      <div
        {...listProps}
        hidden={shownTabs.length === 0}
        className="live-layout-tabs"
        aria-label="Open layouts"
        data-testid="layout-tabs"
        onWheel={(event) => { if (!event.ctrlKey && !event.deltaX) event.currentTarget.scrollLeft += event.deltaY; }}
      >
        {shownTabs.map(({ key, layoutId, name, isDraft, isTemporary, isLocked }) => {
          const isActive = key === activeKey;
          return (
            <div
              key={key}
              role="tab"
              tabIndex={isActive ? 0 : -1}
              aria-selected={isActive}
              data-tab-key={key}
              data-layout-id={layoutId || ''}
              className={`live-layout-tab ${isActive ? 'is-active' : ''} ${isDraft ? 'is-draft' : ''} ${isTemporary && !isDraft ? 'is-temporary' : ''}`}
              title={isDraft ? `${name} (unsaved changes)` : isTemporary ? `${name}. The next layout you open replaces this tab. Double-click to keep it.` : name}
              onClick={() => { if (!isActive) onSelect(key); }}
              onDblClick={() => onKeep(key)}
              onAuxClick={(event) => { if (event.button === 1) { event.preventDefault(); onClose(key); } }}
              onContextMenu={(event) => { event.preventDefault(); onMenu(event, key); }}
            >
              {isLocked && (
                <svg className="live-layout-tab-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-label="Locked">
                  <rect x="3.5" y="7" width="9" height="6.5" rx="1.2" strokeWidth="1.4" />
                  <path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7" strokeWidth="1.4" />
                </svg>
              )}
              <span className="live-layout-tab-name">{name}</span>
              {isDraft && <span className="live-layout-tab-draft" aria-label="Unsaved changes">*</span>}
              <button
                type="button"
                className="live-layout-tab-close"
                aria-label={`Close ${name}`}
                title="Close"
                onClick={(event) => { event.stopPropagation(); onClose(key); }}
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
                  <path strokeLinecap="round" strokeWidth="1.8" d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
                </svg>
              </button>
            </div>
          );
        })}
      </div>
      {shownTabs.length > 0 && (
        <button type="button" className="live-layout-new" data-testid="new-view" aria-label="New view" title="New view" onClick={onNew}>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
            <path strokeLinecap="round" strokeWidth="1.6" d="M8 3.5v9M3.5 8h9" />
          </svg>
        </button>
      )}
      {children}
    </div>
  );
}
