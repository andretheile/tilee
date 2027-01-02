// Lite drawing, for slow devices (an old tablet's weak graphics chip): no background, no blur, no
// soft shadows or glow, no animations. It belongs to this browser, never to the board: `?lite=1` in
// the address keeps it, `?lite=0` drops it, the Look settings' "Drawing" loads the page with one of
// them; theme.json is never touched. It is decided once, when the page loads, and a change loads the page again, so
// nothing here needs to follow it while the page runs. A browser that refuses storage follows the
// address for that load. lite.css holds its rules, under `:root[data-lite]`.

import { resolveTheme, type ThemeFile, type ThemeTokens } from '../shared/index.ts';

const STORAGE_KEY = 'board-lite';

function decide(): boolean {
  const asked = new URLSearchParams(window.location.search).get('lite');
  try {
    if (asked === '1') localStorage.setItem(STORAGE_KEY, '1');
    else if (asked === '0') localStorage.removeItem(STORAGE_KEY);
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return asked === '1';
  }
}

/** Whether this load draws lite. */
export const lite = decide();
// Marked before the page is drawn, so that the stylesheet holds from the first frame.
if (lite) document.documentElement.dataset.lite = '';

/** The Look settings' choice: the page loads again with it in the address, which keeps it as above. */
export function chooseLite(on: boolean): void {
  const url = new URL(window.location.href);
  url.searchParams.set('lite', on ? '1' : '0');
  window.location.replace(url);
}

/** No shadow at all, valid alone and inside a comma list of shadows (atelier's `--tile-shadow` adds a rim to it). */
const NO_SHADOW = '0 0 0 0 transparent';

/**
 * The tokens a theme is drawn with on this device. In lite, tiles are solid (their text colours then
 * need no help against what shows through) and have neither shadow nor glow (`none`, as in every
 * style that has no glow); the shell and the pages of the person's own tiles get these, never
 * theme.json. A tile of another account gets `tokensForAnotherAccount` of them, which are its
 * style's own: its page keeps that style's shadow and glow.
 */
export function drawnTheme(theme: ThemeFile, systemPrefersDark: boolean): ThemeTokens {
  if (!lite) return resolveTheme(theme, systemPrefersDark);
  const tokens = resolveTheme({ ...theme, tileOpacity: 1 }, systemPrefersDark);
  // Without what a look fills the page with, nothing shows through its tiles either. Its rings are marks, and stay.
  const { page: _page, ...parts } = tokens.parts ?? {};
  return { ...tokens, ...(tokens.parts ? { parts } : {}), tileOpacity: 1, shadow: NO_SHADOW, glow: 'none' };
}

/** Whether motion made in code (smooth scrolling, the look's reveal) is left out: lite, or the system asks. */
export function still(): boolean {
  return lite || (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
}
