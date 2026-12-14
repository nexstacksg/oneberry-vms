/**
 * Vite Plugin: Theme Injection
 *
 * Replaces the <!-- THEME_INIT_SCRIPT --> placeholder in every HTML entry
 * with a small inline script (from js/utils/theme-init.js) that restores the
 * saved light/dark theme and sidebar width before first paint. Colours
 * themselves live in css/tokens.css.
 */

import { getThemeInitScript } from './js/utils/theme-init.js';

export default function themeInjectPlugin() {
  const themeScript = `<script>${getThemeInitScript()}</script>`;

  return {
    name: 'theme-inject',
    transformIndexHtml(html) {
      if (html.includes('<!-- THEME_INIT_SCRIPT -->')) {
        return html.replace('<!-- THEME_INIT_SCRIPT -->', themeScript);
      }
      return html;
    },
  };
}
