import { useCallback, useEffect, useLayoutEffect, useRef } from 'preact/hooks';

const SLIDE_MS = 260;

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
 */
export function useFolderOutline({ value, watch, slideKey, radius = 12, inset = 4 }) {
  const bar = useRef(null);
  const list = useRef(null);
  const line = useRef(null);
  const fill = useRef(null);
  const glide = useRef(null);
  const drawn = useRef(null); // { x, w } of the outline on screen
  const frame = useRef(0); // of the slide under way, or 0

  const selectedTab = () => list.current?.querySelector('[aria-selected="true"]');
  // Only the part of a tab that is not scrolled out of the list
  const place = (tab) => {
    const { offsetLeft, offsetWidth, scrollLeft } = list.current;
    const x = Math.max(offsetLeft, tab.offsetLeft - scrollLeft);
    const end = Math.min(offsetLeft + offsetWidth, tab.offsetLeft - scrollLeft + tab.offsetWidth);
    return { x, w: Math.max(0, end - x) };
  };

  const draw = useCallback((box) => {
    drawn.current = box;
    const base = bar.current.clientHeight - 0.5;
    const width = bar.current.clientWidth;
    const tab = around(box, (selectedTab()?.offsetTop || 0) + 0.5, base, radius);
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
    if (!tab || !bar.current?.offsetWidth) return;
    stop();
    draw(place(tab));
    // Hidden, it must not stay beyond the edge of a bar that became narrower
    if (glide.current.style.opacity !== '1') moveGlide(drawn.current);
  }, [draw]);

  useLayoutEffect(() => {
    const last = slideKey && handover.get(slideKey);
    if (last && performance.now() - last.at < HANDOVER_MS) draw(last.box);
    return () => {
      if (slideKey && drawn.current) handover.set(slideKey, { box: drawn.current, at: performance.now() });
    };
  }, [slideKey, draw]);

  useLayoutEffect(() => {
    glide.current.style.opacity = 0;
    const tab = selectedTab();
    const from = drawn.current;
    tab?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (!tab || !from || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      snap();
      return undefined;
    }
    const start = performance.now();
    const step = (now) => {
      const progress = Math.min(1, Math.max(0, (now - start) / SLIDE_MS));
      const eased = 1 - (1 - progress) ** 3;
      const to = place(tab);
      draw({ x: from.x + (to.x - from.x) * eased, w: from.w + (to.w - from.w) * eased });
      frame.current = progress < 1 ? requestAnimationFrame(step) : 0;
    };
    frame.current = requestAnimationFrame(step);
    return stop;
  }, [value, watch, draw, snap]);

  // The bar or the tabs changed width (sidebar, window, language, font)
  useEffect(() => {
    const measure = () => [bar.current, list.current, ...list.current.children].map((item) => item.offsetWidth).join();
    let sizes = measure();
    const observer = new ResizeObserver(() => {
      if (!bar.current || measure() === sizes) return;
      sizes = measure();
      selectedTab()?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      // A slide under way ends at the new place by itself
      if (!frame.current) snap();
    });
    [bar.current, list.current, ...list.current.children].forEach((item) => observer.observe(item));
    return () => observer.disconnect();
  }, [watch, snap]);

  const highlight = (tab) => {
    const { style } = glide.current;
    if (!tab || tab.getAttribute('aria-selected') === 'true') {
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

  const listProps = {
    ref: list,
    role: 'tablist',
    onScroll: () => {
      highlight(null);
      if (!frame.current) snap();
    },
    onPointerOver: (event) => event.pointerType === 'mouse' && highlight(event.target.closest('[role="tab"]')),
    onPointerLeave: () => highlight(null),
  };

  return { bar, line, fill, glide, listProps };
}
