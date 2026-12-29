import { useCallback, useEffect, useLayoutEffect, useRef } from 'preact/hooks';

const SLIDE_MS = 260;
const DRAG_START_PX = 5;

// Where the outline last stood, by slideKey, for pages that share one set of
// tabs: the next page's tabs carry on from there.
const handover = new Map();
const HANDOVER_MS = 1500;

/** The outline of the tab at x (width w), from the line up, around and back; null if too little of it shows. */
function around({ x, w }, top, base, r) {
  const left = Math.max(0.5, x);
  const right = x + w;
  if (right - left < 2 * r) return null;
  // No line to curve into beside the first tab: its side runs straight down
  const foot = Math.min(r, left - 0.5);
  return {
    from: left - foot,
    to: right + r,
    path: [
      `A${foot} ${foot} 0 0 0 ${left} ${base - foot}`,
      `V${top + r}`,
      `A${r} ${r} 0 0 1 ${left + r} ${top}`,
      `H${right - r}`,
      `A${r} ${r} 0 0 1 ${right} ${top + r}`,
      `V${base - r}`,
      `A${r} ${r} 0 0 0 ${right + r} ${base}`,
    ].join(''),
  };
}

/**
 * The moving parts of folder tabs: a line across the bar that rises around the
 * selected tab and slides to a newly selected one, and a highlight that glides
 * to the tab under the mouse. The caller draws the elements and gives them the
 * refs: bar (positioned, holds the rest), list (role=tablist, not positioned,
 * takes listProps), line, glide and, to give the selected tab the shade of
 * what it opens into, fill.
 *
 * value    the selected tab; the outline slides when it changes
 * watch    anything else that moves or resizes tabs, such as their names
 * slideKey joins the tabs of separate pages, so the outline slides between them
 * inset    how far the highlight stays inside a tab at each side
 * onMove   (tab element, new index): tabs can be dragged to another place; one
 *          that is not selected is selected first, with onSelect(tab element)
 */
export function useFolderOutline({ value, watch, slideKey, radius = 12, inset = 4, onSelect, onMove }) {
  const bar = useRef(null);
  const list = useRef(null);
  const line = useRef(null);
  const fill = useRef(null);
  const glide = useRef(null);
  const drawn = useRef(null); // { x, w } of the outline on screen
  const frame = useRef(0); // of the slide under way, or 0
  const held = useRef(null); // the tab being dragged
  const settling = useRef(null); // a tab let go, on its way to its place

  const selectedTab = () => list.current?.querySelector('[aria-selected="true"]');
  // Scrolls the bar only: scrollIntoView would also move a page that is scrolled down
  const showSelected = () => {
    const tab = selectedTab();
    if (!tab) return;
    const { offsetLeft, offsetWidth, scrollLeft } = list.current;
    const start = tab.offsetLeft - offsetLeft;
    const end = start + tab.offsetWidth - offsetWidth;
    if (start < scrollLeft) list.current.scrollLeft = start;
    else if (end > scrollLeft) list.current.scrollLeft = Math.min(start, end);
  };
  // Only the part that is not scrolled out of the list
  const clip = (left, width) => {
    const { offsetLeft, offsetWidth, scrollLeft } = list.current;
    const x = Math.max(offsetLeft, left - scrollLeft);
    const end = Math.min(offsetLeft + offsetWidth, left - scrollLeft + width);
    return { x, w: Math.max(0, end - x) };
  };
  const place = (tab) => clip(tab.offsetLeft, tab.offsetWidth);

  const draw = useCallback((box) => {
    drawn.current = box;
    const base = bar.current.clientHeight - 0.5;
    const width = bar.current.clientWidth;
    const tab = box && around(box, (selectedTab()?.offsetTop || 0) + 0.5, base, radius);
    line.current?.setAttribute('d', tab ? `M0.5 ${base}H${tab.from}${tab.path}H${width}` : `M0.5 ${base}H${width}`);
    // Half a pixel further down covers the line's place under the tab
    fill.current?.setAttribute('d', tab ? `M${tab.from} ${base}${tab.path}v0.5H${tab.from}Z` : '');
  }, [radius]);

  const moveGlide = ({ x, w }) => {
    const { style } = glide.current;
    style.transform = `translateX(${x + inset}px)`;
    style.width = `${Math.max(0, w - 2 * inset)}px`;
  };

  const stop = () => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
  };

  const snap = useCallback(() => {
    const tab = selectedTab();
    // Not while the bar is hidden
    if (!bar.current?.offsetWidth) return;
    stop();
    draw(tab ? place(tab) : null);
    // Hidden, it must not stay beyond the edge of a bar that became narrower
    if (tab && glide.current.style.opacity !== '1') moveGlide(drawn.current);
  }, [draw]);

  useLayoutEffect(() => {
    const last = slideKey && handover.get(slideKey);
    if (last && performance.now() - last.at < HANDOVER_MS) draw(last.box);
    return () => {
      if (slideKey && drawn.current) handover.set(slideKey, { box: drawn.current, at: performance.now() });
    };
  }, [slideKey, draw]);

  /** Slide the outline from where it stands to the selected tab; a tab let go after dragging comes along. */
  const slide = useCallback(() => {
    stop();
    const tab = selectedTab();
    const from = drawn.current;
    const released = settling.current;
    settling.current = null;
    if (released && released !== tab) released.style.transform = '';
    if (!tab || !from || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      if (released) released.style.transform = '';
      snap();
      return;
    }
    if (released === tab) settling.current = tab;
    const start = performance.now();
    const step = (now) => {
      const progress = Math.min(1, Math.max(0, (now - start) / SLIDE_MS));
      const eased = 1 - (1 - progress) ** 3;
      const to = place(tab);
      draw({ x: from.x + (to.x - from.x) * eased, w: from.w + (to.w - from.w) * eased });
      if (released === tab) tab.style.transform = progress < 1 ? `translateX(${(from.x - to.x) * (1 - eased)}px)` : '';
      if (progress < 1) {
        frame.current = requestAnimationFrame(step);
      } else {
        frame.current = 0;
        settling.current = null;
      }
    };
    step(start);
  }, [draw, snap]);

  useLayoutEffect(() => {
    // The tab under the mouse keeps the outline
    if (held.current?.isMoving) return undefined;
    glide.current.style.opacity = 0;
    showSelected();
    slide();
    return stop;
  }, [value, watch, slide]);

  // The bar or the tabs changed width (sidebar, window, language, font)
  useEffect(() => {
    const measure = () => [bar.current, list.current, ...list.current.children].map((item) => item.offsetWidth).join();
    let sizes = measure();
    const observer = new ResizeObserver(() => {
      if (!bar.current || held.current?.isMoving || measure() === sizes) return;
      sizes = measure();
      showSelected();
      // A slide under way ends at the new place by itself
      if (!frame.current) snap();
    });
    [bar.current, list.current, ...list.current.children].forEach((item) => observer.observe(item));
    return () => observer.disconnect();
  }, [watch, snap]);

  const highlight = (tab) => {
    const { style } = glide.current;
    if (!tab || held.current?.isMoving || tab.getAttribute('aria-selected') === 'true') {
      style.opacity = 0;
      return;
    }
    if (style.opacity !== '1' && drawn.current) {
      // Start from the selected tab
      style.transition = 'none';
      moveGlide(drawn.current);
      void glide.current.offsetWidth;
      style.transition = '';
    }
    style.opacity = 1;
    moveGlide(place(tab));
  };

  // The tab follows the mouse with its outline, and the others make room
  const startDrag = (event) => {
    const tab = event.target.closest('[role="tab"]');
    // A finger scrolls the row
    if (!tab || event.button !== 0 || event.pointerType === 'touch' || event.target.closest('button')) return;
    const startX = event.clientX;
    const drag = { isMoving: false, tabs: [], from: 0, to: 0 };
    held.current = drag;

    const move = ({ clientX }) => {
      if (!drag.isMoving) {
        if (Math.abs(clientX - startX) < DRAG_START_PX || list.current.children.length < 2) return;
        if (tab.getAttribute('aria-selected') !== 'true') {
          // Goes on once it is shown as selected
          if (!drag.isSelecting) onSelect?.(tab);
          drag.isSelecting = true;
          return;
        }
        drag.isMoving = true;
        drag.tabs = [...list.current.children];
        drag.from = drag.tabs.indexOf(tab);
        drag.scroll = list.current.scrollLeft;
        stop();
        highlight(null);
        list.current.dataset.moving = '';
        tab.dataset.held = '';
      }
      const { tabs, from } = drag;
      const row = list.current.getBoundingClientRect();
      if (clientX > row.right) list.current.scrollLeft += 12;
      else if (clientX < row.left) list.current.scrollLeft -= 12;
      const last = tabs[tabs.length - 1];
      const left = Math.max(tabs[0].offsetLeft, Math.min(
        last.offsetLeft + last.offsetWidth - tab.offsetWidth,
        tab.offsetLeft + clientX - startX + list.current.scrollLeft - drag.scroll,
      ));
      const room = tab.offsetWidth + (parseFloat(getComputedStyle(list.current).columnGap) || 0);
      drag.to = from;
      tabs.forEach((other, index) => {
        if (other === tab) return;
        const middle = other.offsetLeft + other.offsetWidth / 2;
        let shift = 0;
        if (index < from && left < middle) {
          shift = room;
          drag.to = Math.min(drag.to, index);
        } else if (index > from && left + tab.offsetWidth > middle) {
          shift = -room;
          drag.to = index;
        }
        other.style.transform = shift ? `translateX(${shift}px)` : '';
      });
      tab.style.transform = `translateX(${left - tab.offsetLeft}px)`;
      draw(clip(left, tab.offsetWidth));
    };

    const end = (isDrop) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', drop);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', cancelOnEscape, true);
      endDrag.current = null;
      held.current = null;
      if (!drag.isMoving || !list.current) return;
      delete list.current.dataset.moving;
      delete tab.dataset.held;
      drag.tabs.forEach((other) => { if (other !== tab) other.style.transform = ''; });
      settling.current = tab;
      if (isDrop && drag.to !== drag.from) onMove(tab, drag.to);
      else slide();
    };
    const drop = () => end(true);
    const cancel = () => end(false);
    const cancelOnEscape = (keyEvent) => {
      if (keyEvent.key !== 'Escape' || !drag.isMoving) return;
      keyEvent.stopPropagation();
      cancel();
    };
    endDrag.current = cancel;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', drop);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', cancelOnEscape, true);
  };
  const endDrag = useRef(null);
  useEffect(() => () => endDrag.current?.(), []);

  const listProps = {
    ref: list,
    role: 'tablist',
    onScroll: () => {
      highlight(null);
      if (!frame.current && !held.current?.isMoving) snap();
    },
    onPointerOver: (event) => event.pointerType === 'mouse' && highlight(event.target.closest('[role="tab"]')),
    onPointerLeave: () => highlight(null),
    onPointerDown: onMove && startDrag,
  };

  return { bar, line, fill, glide, listProps };
}
