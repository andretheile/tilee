// Which language a page without an account to ask starts in: the switch's choice in this browser,
// else the browser's languages. Apart from the rest of the translation (index.ts) so that the small
// script that starts the German catalog's request (early.ts) can ask it without React: it must
// decide the same way as the page does, or it fetches a catalog the page does not use.

import type { Language } from '../shared/index.ts';

const STORAGE_KEY = 'board-language';

/**
 * The languages, as @tilee/hub/shared knows them. Not imported from there: its module is large, and
 * the script that uses this one must stay small. A language added there fails to typecheck here.
 */
const KNOWN: Record<Language, true> = { en: true, de: true };
const isLanguage = (value: unknown): value is Language => typeof value === 'string' && Object.hasOwn(KNOWN, value);

/** What this module needs of the browser; absent where it runs without one (the hub's tests). */
interface BrowserParts {
  localStorage?: { getItem(key: string): string | null; setItem(key: string, value: string): void };
}
const browser = globalThis as unknown as BrowserParts;

/** The browser's own: the first of its languages that is German or English, else English. */
function browserLanguage(): Language {
  const list = typeof navigator === 'undefined' ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const tag of list) {
    const base = tag?.toLowerCase().split('-')[0];
    if (isLanguage(base)) return base;
  }
  return 'en';
}

/** What the person chose with the switch in this browser, if anything. */
function rememberedLanguage(): Language | null {
  try {
    const value = browser.localStorage?.getItem(STORAGE_KEY) ?? null;
    return isLanguage(value) ? value : null;
  } catch {
    return null;
  }
}

/** Keeps a choice of the switch in this browser (pages without a session, and local mode). */
export function rememberLanguage(language: Language): void {
  try {
    browser.localStorage?.setItem(STORAGE_KEY, language);
  } catch {
    // Storage may be blocked; the choice then lasts as long as the page.
  }
}

/** The language of a page that has no account to ask: the switch's choice, else the browser's. */
export function unsignedLanguage(): Language {
  return rememberedLanguage() ?? browserLanguage();
}
