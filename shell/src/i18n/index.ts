// The page in English and German. How to add a sentence: README.md here.
//
// The English sentence is the key: `t('Settings')` shows "Settings" on an English page and the
// German catalog's "Einstellungen" (de.ts) on a German one. A sentence with values has places for
// them, `t('Delete {title}?', { title })`; one with a number has both forms, chosen by `n`:
// `t('{n} widget|{n} widgets', { n })`. `tx` is `t` for values that are elements. A key may end in
// `#context` (`'Open#menu'`) when one English word needs two German ones; the page shows the part
// before `#`. Types make every key one of the catalog's, and every place get its value.
//
// Which language a page is in: a signed-in person's page follows the account (client.ts);
// a page without a session follows the switch of this browser, else the browser's languages. The
// whole page re-renders when it changes (App subscribes), so `t` may be called anywhere a render
// runs, also in helpers outside components.

import { createElement, Fragment, useSyncExternalStore, type ReactNode } from 'react';
import { isLanguage, type Language } from '@tilee/hub/shared';
import { de } from './de.ts';

export type { Language };

/** Every sentence the page can show, in English: the German catalog's keys. */
export type Phrase = keyof typeof de;

/** The names of the places of a sentence: `{title}` and `{n}`. */
type Names<S> = S extends `${string}{${infer Name}}${infer Rest}` ? Name | Names<Rest> : never;
type Values<K, V> = [Names<K>] extends [never] ? [] : [values: Record<Names<K>, V>];

/** Each language named in its own language; never translated. */
export const LANGUAGE_NAMES: Record<Language, string> = { en: 'English', de: 'Deutsch' };

const STORAGE_KEY = 'board-language';

/** What this module needs of the browser; absent where it runs without one (the hub's tests). */
interface BrowserParts {
  localStorage?: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  document?: { documentElement: { lang: string } };
}
const browser = globalThis as unknown as BrowserParts;
const CONTEXT = /#[a-z][a-z -]*$/;
const PLACE = /\{([a-zA-Z][a-zA-Z0-9]*)\}/g;

// --- which language --------------------------------------------------------------------------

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
function unsignedLanguage(): Language {
  return rememberedLanguage() ?? browserLanguage();
}

let current: Language = browser.document ? unsignedLanguage() : 'en';
const listeners = new Set<() => void>();

function applyDocument(): void {
  if (browser.document) browser.document.documentElement.lang = current;
}
applyDocument();

/** The language the page is in now. */
export function language(): Language {
  return current;
}

/** Puts the page into `next` at once; the whole page renders again. */
export function setLanguage(next: Language): void {
  if (next === current) return;
  current = next;
  applyDocument();
  for (const listener of [...listeners]) listener();
}

/** The switch on a page without a session: kept in this browser, and shown at once. */
export function chooseLanguage(next: Language): void {
  rememberLanguage(next);
  setLanguage(next);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The page's language, for a component that must render again when it changes. */
export function useLanguage(): Language {
  return useSyncExternalStore(subscribe, language, () => 'en' as Language);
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

const catalog: Record<string, string> = de;

/** The English text of a key: without its `#context`. */
function englishOf(key: string): string {
  return key.replace(CONTEXT, '');
}

function textOf(key: string): string {
  return current === 'de' ? (catalog[key] ?? englishOf(key)) : englishOf(key);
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
