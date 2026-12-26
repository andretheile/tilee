// The page in English and German. How to add a sentence: README.md here.
//
// The English sentence is the key: `t('Settings')` shows "Settings" on an English page and the
// German catalog's "Einstellungen" (de.ts) on a German one. A sentence with values has places for
// them, `t('Delete {title}?', { title })`; one with a number has both forms, chosen by `n`:
// `t('{n} widget|{n} widgets', { n })`. `tx` is `t` for values that are elements. A key may end in
// `#context` (`'Open#menu'`) when one English word needs two German ones; the page shows the part
// before `#`. Types make every key one of the catalog's, and every place get its value.
//
// Which language a page is in: a signed-in person's page follows the account (entry/account.ts);
// a page without a session follows the switch of this browser, else the browser's languages. The
// whole page re-renders when it changes (App subscribes), so `t` may be called anywhere a render
// runs, also in helpers outside components.
//
// The German catalog is large and an English page never needs it, so it is a file of its own, as is the
// page's table of what the hub and the runner say (said-table.ts). Both are loaded when a page starts in
// German (`languageReady`, which main.tsx waits for before it draws anything) or when someone switches to
// German. That makes `setLanguage` asynchronous for the first switch to German only: once they are there,
// every switch is immediate. Where there is no browser (the hub's tests), `loadGerman()` makes them
// available the same way.

import { createElement, Fragment, useSyncExternalStore, type ReactNode } from 'react';
import type { Language } from '../shared/index.ts';
import { chunk } from '../chunks.ts';
import type { de } from './de.ts';
import { rememberLanguage, unsignedLanguage } from './which.ts';

export type { Language };
export { rememberLanguage };

/** Every sentence the page can show, in English: the German catalog's keys. */
export type Phrase = keyof typeof de;

/** The names of the places of a sentence: `{title}` and `{n}`. */
type Names<S> = S extends `${string}{${infer Name}}${infer Rest}` ? Name | Names<Rest> : never;
type Values<K, V> = [Names<K>] extends [never] ? [] : [values: Record<Names<K>, V>];

/** Each language named in its own language; never translated. */
export const LANGUAGE_NAMES: Record<Language, string> = { en: 'English', de: 'Deutsch' };

/** What this module needs of the browser; absent where it runs without one (the hub's tests). */
interface BrowserParts {
  document?: { documentElement: { lang: string } };
}
const browser = globalThis as unknown as BrowserParts;
const CONTEXT = /#[a-z][a-z -]*$/;
const PLACE = /\{([a-zA-Z][a-zA-Z0-9]*)\}/g;

// --- the page's language ----------------------------------------------------------------------

/** The language of the texts shown now. It changes together with the page's `lang` and the listeners, after the texts it needs are there. */
let current: Language = 'en';
/** The language asked for last: a switch whose catalog arrives after a later switch must not win. */
let wanted: Language = 'en';
/** The language the last switch could not put the page into because its texts did not load. */
let failed: Language | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

/** What only a page in German needs: its sentences, and its own ones for what the hub and the runner say. */
const german = chunk(async () => {
  const [{ de }, { SAID_SENTENCES }] = await Promise.all([import('./de.ts'), import('./said-table.ts')]);
  return { catalog: de as Record<string, string>, said: SAID_SENTENCES };
});

/**
 * Loads what a page in German needs, without switching to it. Resolves at once when it is there; a
 * failed load is asked for again by the next call. Tests without a browser call it before they switch to German.
 */
export async function loadGerman(): Promise<void> {
  await german();
}

/** The page's sentence for each code of the hub and the runner (said-table.ts), for said.ts; null before the page was ever in German. */
export const saidSentences = () => german.loaded?.said ?? null;

function applyDocument(): void {
  if (browser.document) browser.document.documentElement.lang = current;
}

/** The language the page is in now. */
export function language(): Language {
  return current;
}

/**
 * Puts the page into `next`: the texts, the page's `lang` and the listeners change together, and
 * the whole page renders again. English, and German once its catalog has loaded, switch at once; the
 * first switch to German waits for the catalog, and the page stays as it is meanwhile. Of several
 * switches in quick order the last one wins. It never rejects: when the catalog does not come, the
 * page stays in its language, `languageTrouble()` says which one it could not reach, and a later
 * switch asks again. The promise ends when the switch is done or given up.
 */
export function setLanguage(next: Language): Promise<void> {
  wanted = next;
  const hadTrouble = failed !== null;
  failed = null;
  if (next === 'en' || german.loaded) {
    if (!apply(next) && hadTrouble) notify();
    return Promise.resolve();
  }
  if (hadTrouble) notify();
  return loadGerman().then(
    () => {
      if (wanted === next) apply(next);
    },
    () => {
      if (wanted !== next) return;
      wanted = current;
      failed = next;
      notify();
    },
  );
}

/** Makes `next` the page's language; false when it was that already. */
function apply(next: Language): boolean {
  if (next === current) return false;
  current = next;
  applyDocument();
  notify();
  return true;
}

/** Resolves once the language the page starts in is there: main.tsx draws nothing before. */
export const languageReady: Promise<void> = browser.document ? setLanguage(unsignedLanguage()) : Promise.resolve();

/** The switch on a page without a session: kept in this browser, and shown as soon as its texts are there. */
export function chooseLanguage(next: Language): Promise<void> {
  rememberLanguage(next);
  return setLanguage(next);
}

/**
 * The language the page should be in: as `language()`, except while the German texts are on their way
 * or did not come and it is in English for now. What the hub keeps, or writes a mail in, takes this one.
 */
export function languageMeant(): Language {
  return failed ?? wanted;
}

/** The language the page could not be put into at the last switch, because its texts did not load; null otherwise. */
export function languageTrouble(): Language | null {
  return failed;
}

export function subscribeLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The page's language, for a component that must render again when it changes. */
export function useLanguage(): Language {
  return useSyncExternalStore(subscribeLanguage, language, () => 'en' as Language);
}

/**
 * The locale for Intl: the browser's own variant of the page's language when it has one (en-GB,
 * de-AT), so that an English page in a British browser writes dates the British way; else the language.
 */
export function locale(): string {
  const list = typeof navigator === 'undefined' ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  return list.find((tag) => tag?.toLowerCase().split('-')[0] === current) ?? current;
}

// --- sentences -------------------------------------------------------------------------------

/** The English text of a key: without its `#context`. */
function englishOf(key: string): string {
  return key.replace(CONTEXT, '');
}

function textOf(key: string): string {
  return current === 'de' ? (german.loaded?.catalog[key] ?? englishOf(key)) : englishOf(key);
}

/** Of `one|other`, the form for `n`. */
function form(text: string, n: unknown): string {
  if (!text.includes('|')) return text;
  const [one = '', other = one] = text.split('|');
  return typeof n === 'number' && new Intl.PluralRules(current).select(n) === 'one' ? one : other;
}

function valueText(value: unknown): string {
  return typeof value === 'number' ? formatNumber(value) : String(value);
}

/** A sentence of the page in its language, with its values in their places. */
export function t<K extends Phrase>(key: K, ...values: Values<K, string | number>): string {
  const given = (values[0] ?? {}) as Record<string, unknown>;
  return form(textOf(key), given.n).replace(PLACE, (whole, name: string) => (Object.hasOwn(given, name) ? valueText(given[name]) : whole));
}

/** `t` with elements in the places: "Remove {name} from the list?" with `name` in bold. */
export function tx<K extends Phrase>(key: K, values: Values<K, ReactNode>[0] & {}): ReactNode {
  const given = values as Record<string, unknown>;
  const text = form(textOf(key), given.n);
  const out: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(PLACE)) {
    const name = match[1]!;
    if (match.index > last) out.push(text.slice(last, match.index));
    const value = Object.hasOwn(given, name) ? given[name] : match[0];
    out.push(typeof value === 'number' ? formatNumber(value) : createElement(Fragment, { key: out.length }, value as ReactNode));
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return createElement(Fragment, null, ...out);
}

// --- numbers, sizes, dates -------------------------------------------------------------------

/** A number in the page's way of writing it: "1,234.5" or "1.234,5". */
export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(locale(), options).format(value);
}

/** A number with exactly `digits` decimals and no grouping, as toFixed writes it, in the page's way: "4.2" or "4,2". */
export function formatFixed(value: number, digits: number): string {
  return new Intl.NumberFormat(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false }).format(value);
}

/** A date or time in the page's language: Intl.DateTimeFormat with the page's locale. */
export function formatDate(at: number | string | Date, options: Intl.DateTimeFormatOptions): string {
  const time = typeof at === 'string' ? Date.parse(at) : at;
  return new Intl.DateTimeFormat(locale(), options).format(time);
}

/** "5 minutes ago", "vor 5 Minuten", "yesterday", "gestern": Intl.RelativeTimeFormat in the page's language. */
export function formatRelative(value: number, unit: Intl.RelativeTimeFormatUnit): string {
  return new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' }).format(value, unit);
}
