import { Fragment } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

const EDGE = 8;

/**
 * Where to open a menu: under a menu button, or at the pointer for a right-click.
 * Opened with the keyboard, its first item gets the focus.
 */
export function getMenuPlace(event) {
  const { currentTarget: opener, type } = event;
  const rect = opener.getBoundingClientRect();
  // The row, or what was pressed inside the list: the menu closes when it scrolls away
  const anchor = event.target;
  const anchorTop = anchor.getBoundingClientRect().top;
  if (type === 'contextmenu') {
    const atPointer = event.clientX > 0 || event.clientY > 0;
    return {
      anchor,
      anchorTop,
      x: atPointer ? event.clientX : rect.left + EDGE,
      y: atPointer ? event.clientY : rect.bottom,
      byKeyboard: event.button !== 2 && !event.ctrlKey,
      returnFocus: document.activeElement,
    };
  }
  return {
    anchor,
    anchorTop,
    x: rect.right,
    y: rect.bottom + 4,
    alignRight: true,
    button: opener,
    byKeyboard: event.detail === 0,
    returnFocus: opener,
  };
}

const enabledItems = (menu) => [...(menu?.children || [])].filter((el) => el.matches('[role="menuitem"]:not(:disabled)'));

/**
 * The menu of a camera, folder, layout or tab: the same one for a right-click
 * and for its menu button.
 *
 * sections: lists of items, with a line between them. Falsy items and empty
 *           lists are left out. Order: open or view, change, delete last.
 * item: { label, onSelect(event), danger, disabled, title, shortcut, testId }, or
 *       { label, items } for a submenu
 */
export function SidebarMenu({ place, title, sections, hint, testId, onClose }) {
  const shownSections = sections.map((section) => section.filter(Boolean)).filter((section) => section.length > 0);
  const items = shownSections.flat();
  const menuRef = useRef(null);
  const submenuRef = useRef(null);
  const [position, setPosition] = useState(null);
  const [openSubmenu, setOpenSubmenu] = useState(null); // { label, rect, byKeyboard }
  const [submenuPosition, setSubmenuPosition] = useState(null);
  const onCloseRef = useRef(null);
  onCloseRef.current = onClose;

  // Keep the menus on screen
  useLayoutEffect(() => {
    const { offsetWidth, offsetHeight } = menuRef.current;
    const left = place.alignRight ? place.x - offsetWidth : place.x;
    setPosition({
      left: Math.max(EDGE, Math.min(left, window.innerWidth - offsetWidth - EDGE)),
      top: Math.max(EDGE, Math.min(place.y, window.innerHeight - offsetHeight - EDGE)),
    });
    (place.byKeyboard ? enabledItems(menuRef.current)[0] : menuRef.current)?.focus({ preventScroll: true });
  }, [place]);

  useLayoutEffect(() => {
    if (!openSubmenu) {
      setSubmenuPosition(null);
      return;
    }
    const { rect } = openSubmenu;
    const { offsetWidth, offsetHeight } = submenuRef.current;
    const fitsRight = rect.right + offsetWidth + EDGE <= window.innerWidth;
    setSubmenuPosition({
      left: Math.max(EDGE, fitsRight ? rect.right : Math.min(rect.left - offsetWidth, window.innerWidth - offsetWidth - EDGE)),
      top: Math.max(EDGE, Math.min(rect.top - 5, window.innerHeight - offsetHeight - EDGE)),
    });
    if (openSubmenu.byKeyboard) enabledItems(submenuRef.current)[0]?.focus({ preventScroll: true });
  }, [openSubmenu]);

  useEffect(() => {
    const isInside = (target) => menuRef.current?.contains(target) || submenuRef.current?.contains(target);
    const closeOutside = (event) => {
      // Its own menu button closes it with the click that follows
      if (!isInside(event.target) && !place.button?.contains(event.target)) onCloseRef.current();
    };
    // The end of an earlier scroll can still arrive after the menu opened
    const closeWhenScrolledAway = () => {
      if (Math.abs(place.anchor.getBoundingClientRect().top - place.anchorTop) > 2) onCloseRef.current();
    };
    const close = () => onCloseRef.current();
    window.addEventListener('pointerdown', closeOutside, true);
    window.addEventListener('scroll', closeWhenScrolledAway, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('pointerdown', closeOutside, true);
      window.removeEventListener('scroll', closeWhenScrolledAway, true);
      window.removeEventListener('resize', close);
    };
  }, [place]);

  const closeAndReturnFocus = () => {
    if (place.returnFocus?.isConnected) place.returnFocus.focus({ preventScroll: true });
    onClose();
  };

  const showSubmenu = (button, item, byKeyboard = false) => {
    setOpenSubmenu({ label: item.label, rect: button.getBoundingClientRect(), byKeyboard });
  };

  const closeSubmenu = () => {
    const parent = menuRef.current?.querySelector('[aria-expanded="true"]');
    setOpenSubmenu(null);
    parent?.focus({ preventScroll: true });
  };

  const handleKeyDown = (event) => {
    const inSubmenu = Boolean(submenuRef.current?.contains(event.target));
    const choices = enabledItems(inSubmenu ? submenuRef.current : menuRef.current);
    const index = choices.indexOf(document.activeElement);
    const focusAt = (next) => choices[(next + choices.length) % choices.length]?.focus();
    // Keys here are for the menu only, not for the list or the view behind it
    event.stopPropagation();
    switch (event.key) {
      case 'ArrowDown': focusAt(index + 1); break;
      case 'ArrowUp': focusAt(index < 0 ? -1 : index - 1); break;
      case 'Home': focusAt(0); break;
      case 'End': focusAt(-1); break;
      case 'ArrowRight': {
        const item = items.find((candidate) => candidate.items && candidate.label === choices[index]?.dataset.label);
        if (!inSubmenu && item) showSubmenu(choices[index], item, true);
        break;
      }
      case 'ArrowLeft': if (inSubmenu) closeSubmenu(); break;
      case 'Escape': if (inSubmenu) closeSubmenu(); else closeAndReturnFocus(); break;
      case 'Tab': closeAndReturnFocus(); break;
      default: return; // Enter and Space press the item
    }
    event.preventDefault();
  };

  const renderItem = (item, inSubmenu) => {
    const isOpen = !inSubmenu && Boolean(item.items) && openSubmenu?.label === item.label;
    return (
      <button
        type="button"
        role="menuitem"
        tabIndex={-1}
        key={item.key || item.label}
        className={item.danger ? 'is-danger' : ''}
        disabled={item.disabled}
        title={item.title}
        data-testid={item.testId}
        data-label={item.label}
        aria-haspopup={item.items ? 'menu' : undefined}
        aria-expanded={item.items ? isOpen : undefined}
        onPointerEnter={(event) => {
          if (inSubmenu || event.pointerType === 'touch') return;
          if (item.items) showSubmenu(event.currentTarget, item);
          else setOpenSubmenu(null);
        }}
        onClick={(event) => {
          if (item.items) {
            showSubmenu(event.currentTarget, item, event.detail === 0);
            return;
          }
          // A dialog opened by the item gives the focus back to the list
          closeAndReturnFocus();
          item.onSelect(event);
        }}
      >
        <span className="sidebar-menu-label">{item.label}</span>
        {item.shortcut && <span className="sidebar-menu-shortcut" aria-hidden="true">{item.shortcut}</span>}
        {item.items && (
          <svg className="sidebar-menu-arrow" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.6" d="M6 4l4 4-4 4" />
          </svg>
        )}
      </button>
    );
  };

  const styleAt = (at) => (at ? { left: `${at.left}px`, top: `${at.top}px` } : { left: 0, top: 0, opacity: 0 });
  const submenuItems = openSubmenu && items.find((item) => item.label === openSubmenu.label)?.items;
  const shared = {
    role: 'menu',
    tabIndex: -1,
    className: 'sidebar-camera-context-menu sidebar-menu',
    onKeyDown: handleKeyDown,
    onContextMenu: (event) => event.preventDefault(),
  };
  return (
    <>
      <div {...shared} ref={menuRef} aria-label={title || 'Menu'} data-testid={testId} style={styleAt(position)}>
        {title && <div className="sidebar-camera-context-title">{title}</div>}
        {shownSections.map((section, index) => (
          <Fragment key={section[0].key || section[0].label}>
            {(index > 0 || title) && <div className="sidebar-menu-divider" role="separator" />}
            {section.map((item) => renderItem(item, false))}
          </Fragment>
        ))}
        {hint && <div className="sidebar-layout-menu-hint">{hint}</div>}
      </div>
      {submenuItems && (
        <div {...shared} ref={submenuRef} aria-label={openSubmenu.label} style={styleAt(submenuPosition)}>
          {submenuItems.map((item) => renderItem(item, true))}
        </div>
      )}
    </>
  );
}
