// The first script of the page, a few lines long. The page's own script holds what every page needs; what
// an address needs besides is in files of their own: the board, the help, the German catalog (chunks.ts).
// If their requests waited for the main script to be read and run, a page would pay a round trip more
// than it did when they were part of it. This script is small and runs first, decides by the address and
// by the page's language (the same rule as the page's, i18n/which.ts), and starts the requests for what
// that page needs while the main script is still on its way. The page's CSP allows it: the files are the
// page's own (crates/web/src/build.rs). What it asks for is the same module the page imports later, so the
// browser asks once; and a failed request is the page's to handle (chunks.ts), not this script's.

import { askFirst, boardShownLast, modeShownLast } from './page/board-shown.ts';
import { unsignedLanguage } from './i18n/which.ts';
import { hasBoards } from './parts/has-boards.ts';

const path = window.location.pathname;
/** The board's own addresses. One that is missing here only loads a moment later: App.tsx decides. */
const BOARD = /^\/(?:$|(?:folder|forgot|gallery|invite|lists|login|oauth|reset|settings|shared|signup|welcome|widget)(?:\/|$))/;
const TALK = /^\/chat(?:\/|$)/;
const HELP = /^\/(?:help|hilfe)(?:\/|$)/;

const language = unsignedLanguage();
if (language === 'de') {
  void import('./i18n/de.ts').catch(() => {});
  void import('./i18n/said-table.ts').catch(() => {});
}
if (BOARD.test(path)) {
  // This script is nearly always here before anything is painted, so a dark board on a light system does not begin white. The
  // first paint does not wait for it (`blocking`), as a script that never comes would leave the page empty for good.
  const mode = modeShownLast();
  if (mode) {
    document.documentElement.dataset.mode = mode;
    document.documentElement.style.colorScheme = mode;
  }
  void import('./page/BoardApp.tsx').catch(() => {});
  // Its larger half, which the sign-in page does without: where a board showed last, one will again. So the hub is asked
  // for that board too, but not at an address that makes a wall of this browser, or no longer one (wall.ts).
  const last = boardShownLast();
  if (last && hasBoards) void import('./page/SignedIn.tsx').catch(() => {});
  if (last === 'account' && !new URLSearchParams(window.location.search).has('wall')) askFirst();
}
if (TALK.test(path)) void import('./page/TalkApp.tsx').catch(() => {});
if (HELP.test(path)) {
  void import('./help/index.ts').catch(() => {});
  // That language's text of it too. Each import stands alone: the bundler preloads what a statement may
  // import, and one statement naming both languages would have the browser fetch both texts.
  if (language === 'de') void import('./i18n/help/de.ts').catch(() => {});
  else void import('./i18n/help/en.ts').catch(() => {});
}
