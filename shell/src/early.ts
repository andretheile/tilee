// The first script of the page, a few lines long. The page's own script is large, and the German
// catalog is a file of its own that only a page in German needs; if its request waited for the main
// script to be read and run, a German page would pay a round trip more than it did when the catalog
// was part of it. This script is small and runs first, decides the page's language by the same rule
// as the page (i18n/which.ts), and starts the request for what that page needs while the main script
// is still on its way. The page's CSP allows it: the files are the page's own (hub/src/static.ts).
// What it asks for is the same module the page imports later, so the browser asks once; and a failed
// request is the page's to handle (chunks.ts), not this script's.

import { unsignedLanguage } from './i18n/which.ts';

const language = unsignedLanguage();
// A visit that starts on the help needs that language's text of it too. Each import stands alone:
// the bundler preloads what a statement may import, and one statement naming both languages would
// have the browser fetch both texts.
const onHelp = /^\/(?:help|hilfe)(?:\/|$)/.test(window.location.pathname);
if (language === 'de') {
  void import('./i18n/de.ts').catch(() => {});
  if (onHelp) void import('./i18n/help/de.ts').catch(() => {});
} else if (onHelp) {
  void import('./i18n/help/en.ts').catch(() => {});
}
