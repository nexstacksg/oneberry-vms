/**
 * Theme selection for Oneberry.
 *
 * All colours live in css/tokens.css. A theme is just the data-theme
 * attribute on <html> ("dark" or "light"); no colours are computed here.
 * Dark is the default because the video wall reads best on a dark ground.
 *
 * getThemeInitScript() is inlined into every page's <head> by
 * vite-plugin-theme-inject.js so the saved theme (and sidebar width) apply
 * before first paint. Keep this module free of top-level DOM access: the
 * Vite plugin imports it in Node.
 */

export const THEME_STORAGE_KEY = 'oneberry.theme';
export const THEMES = ['dark', 'light'];
export const DEFAULT_THEME = 'dark';
export const THEME_CHANGE_EVENT = 'oneberry:themechange';

// Sidebar: the menu (collapsed width) plus the camera and layout list beside it
export const SIDEBAR_STORAGE_KEY = 'oneberry.sidebar';
export const SIDEBAR_EXPANDED_WIDTH_REM = 20;
export const SIDEBAR_COLLAPSED_WIDTH_REM = 4.5;
export const SIDEBAR_MIN_WIDTH_REM = 16;
export const SIDEBAR_MAX_WIDTH_REM = 26;

function normalizeTheme(value) {
  return THEMES.includes(value) ? value : DEFAULT_THEME;
}

/** The theme the page is showing now. */
export function getTheme() {
  if (typeof document === 'undefined') return DEFAULT_THEME;
  return normalizeTheme(document.documentElement.dataset.theme);
}

/** Show and remember a theme. */
export function setTheme(theme) {
  const next = normalizeTheme(theme);
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch (e) {
    // Private mode or storage disabled: the theme still applies to this page.
  }
  window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: { theme: next } }));
  return next;
}

/** Apply the saved theme. Safe to call again after the inline script ran. */
export function initTheme() {
  let saved = null;
  try {
    saved = localStorage.getItem(THEME_STORAGE_KEY);
  } catch (e) {
    saved = null;
  }
  document.documentElement.dataset.theme = normalizeTheme(saved);
}

/**
 * Inline <head> script: restores the theme and the sidebar width before the
 * first paint, so neither flashes.
 */
export function getThemeInitScript() {
  return `
(function () {
  var root = document.documentElement;
  try {
    var t = localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});
    root.dataset.theme = (t === 'light' || t === 'dark') ? t : ${JSON.stringify(DEFAULT_THEME)};
  } catch (e) {
    root.dataset.theme = ${JSON.stringify(DEFAULT_THEME)};
  }
  var width = ${SIDEBAR_EXPANDED_WIDTH_REM};
  try {
    var stored = JSON.parse(localStorage.getItem(${JSON.stringify(SIDEBAR_STORAGE_KEY)}) || 'null');
    // The camera list is part of Live View; other pages have the menu only
    var isLivePage = /^(index|hls)?(\\.html)?$/.test(location.pathname.split('/').pop());
    if (!isLivePage || (stored && stored.collapsed === true)) {
      width = ${SIDEBAR_COLLAPSED_WIDTH_REM};
    } else if (stored && isFinite(Number(stored.width))) {
      width = Math.min(${SIDEBAR_MAX_WIDTH_REM}, Math.max(${SIDEBAR_MIN_WIDTH_REM}, Number(stored.width)));
    }
  } catch (e) {}
  root.style.setProperty('--dashboard-sidebar-width', width + 'rem');
})();
`;
}
