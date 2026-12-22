// One small change to what is in a tile, described as data and not as code: a tile says how a line of
// Today is done, and the hub makes the change when the person presses "Done".
//
//   { "list": "milestones", "id": "a1", "set": { "done": true } }
//   { "list": "chores", "id": "c1", "add": { "done": { "period": "2026-12-21", "by": "alex", "at": "$today" } }, "once": "period" }
//
// - `list` is a list at the top of the tile's own contents and `id` one thing in it. Nothing in the form
//   names a tile, a person or a path, so it reaches nothing but the contents of the tile that says it.
// - `set` gives the thing plain values: a text, a number, true, false or null. A value that is a list or an
//   object now is never replaced. `add` adds one entry of plain values to a list inside the thing; `once`
//   names the value of the entry that no other entry has, so that nothing is entered twice.
// - A value may be a word that the hub fills in at the moment of the change (ITEM_WORDS), where whoever
//   takes the form allows it.
//
// A name is a plain word and never one that objects have by themselves (`__proto__`, `constructor`), and
// only own keys are read. Contents come from JSON.parse and are never changed in place.

import { codePoints, CONTROL_OR_BIDI } from './text.ts';

export type PlainValue = string | number | boolean | null;
export type PlainValues = Record<string, PlainValue>;

export interface ItemChange {
  /** The list at the top of the tile's contents. */
  list: string;
  /** The thing's `id` as text; one stored as a number is found by it as well. */
  id: string;
  set?: PlainValues;
  /** One list inside the thing, and the entry it gets. */
  add?: Record<string, PlainValues>;
  /** With `add`: which value of the entry no other entry of that list has. */
  once?: string;
}

/** The day of whoever makes the change (YYYY-MM-DD), their name, and the tile's own id of them. */
export const ITEM_WORDS = ['$today', '$name', '$person'] as const;
export type ItemWord = (typeof ITEM_WORDS)[number];
export type ItemWords = Partial<Record<ItemWord, string>>;

/** At most this many values in one change. */
export const ITEM_VALUES_MAX = 5;
/** A text value's length at most, in characters. */
export const ITEM_TEXT_MAX = 200;
const ID_MAX = 100;

/** A key: letters of any script, digits, `_` and `-`, at most 40 characters, a letter or `_` first. */
const KEY = /^[\p{L}_][\p{L}\p{N}_-]{0,39}$/u;
/** What reads like a word to fill in. */
const WORD = /^\$[a-z]+$/;

type Item = Record<string, unknown>;

const isObject = (value: unknown): value is Item => typeof value === 'object' && value !== null && !Array.isArray(value);
const isPlain = (value: unknown): value is PlainValue => value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
const isWord = (value: unknown): value is ItemWord => (ITEM_WORDS as readonly unknown[]).includes(value);
/** An own key's value: never what an object inherits. */
const get = (item: Item, key: string): unknown => (Object.hasOwn(item, key) ? item[key] : undefined);

function keyError(name: string, which: string): string | null {
  if (!KEY.test(name)) return `${which} must be a name of letters, digits, "_" and "-", at most 40 characters`;
  return name in Object.prototype || name === 'prototype' ? `${which} may not be "${name}"` : null;
}

function valuesOf(value: unknown, which: string, words: readonly ItemWord[]): PlainValues | { error: string } {
  if (!isObject(value)) return { error: `${which} must be an object of plain values, such as { "done": true }` };
  const entries = Object.entries(value);
  if (entries.length === 0 || entries.length > ITEM_VALUES_MAX) return { error: `${which} must have 1 to ${ITEM_VALUES_MAX} values` };
  const out: PlainValues = {};
  for (const [key, one] of entries) {
    const wrong = keyError(key, `a key in ${which}`);
    if (wrong) return { error: wrong };
    if (!isPlain(one)) return { error: `${which}.${key} must be a text, a number, true, false or null` };
    if (typeof one === 'string') {
      if (codePoints(one) > ITEM_TEXT_MAX) return { error: `${which}.${key} may have at most ${ITEM_TEXT_MAX} characters` };
      if (CONTROL_OR_BIDI.test(one)) return { error: `${which}.${key} may not hold control characters or direction marks` };
      if (WORD.test(one) && !(words as readonly string[]).includes(one)) {
        return { error: `${which}.${key}: "${one}" is no word the board fills in here${words.length > 0 ? ` (${words.join(', ')})` : ''}` };
      }
    }
    out[key] = one;
  }
  return out;
}

const failed = (value: object): value is { error: string } => 'error' in value && typeof value.error === 'string' && Object.keys(value).length === 1;

/**
 * A change as somebody describes it, checked and in one form; or why it is refused, for the tile's
 * author, in English. `words` are those the hub fills in for this use; any other is refused.
 */
export function itemChangeOf(value: unknown, words: readonly ItemWord[] = []): { change: ItemChange } | { error: string } {
  if (!isObject(value)) return { error: 'must be { "list", "id" } with "set" or "add"' };
  const unknown = Object.keys(value).find((key) => !['list', 'id', 'set', 'add', 'once'].includes(key));
  if (unknown !== undefined) return { error: `may have "list", "id", "set", "add" and "once", not ${JSON.stringify(unknown.slice(0, 40))}` };
  const [list, id, set, add, once] = ['list', 'id', 'set', 'add', 'once'].map((key) => get(value, key));
  if (typeof list !== 'string') return { error: '"list" is required: the name of a list at the top of the tile\'s data' };
  const wrongList = keyError(list, '"list"');
  if (wrongList) return { error: wrongList };
  if (typeof id !== 'string' && typeof id !== 'number') return { error: '"id" is required: the id of one item of the list' };
  const itemId = String(id);
  if (itemId === '' || codePoints(itemId) > ID_MAX || CONTROL_OR_BIDI.test(itemId) || (typeof id === 'number' && !Number.isFinite(id))) {
    return { error: `"id" must be a number or a text of 1 to ${ID_MAX} characters` };
  }
  if ((set === undefined) === (add === undefined)) return { error: 'needs either "set" or "add"' };
  if (set !== undefined) {
    if (once !== undefined) return { error: '"once" belongs to "add"' };
    const values = valuesOf(set, 'set', words);
    if (failed(values)) return values;
    // Which item it is never changes.
    if (Object.hasOwn(values, 'id')) return { error: 'set may not change the "id" of an item' };
    return { change: { list, id: itemId, set: values } };
  }
  const inner = isObject(add) ? Object.entries(add) : [];
  if (inner.length !== 1) return { error: 'add must name one list inside the item, with the entry it gets: { "done": { … } }' };
  const [key, raw] = inner[0]!;
  const wrongKey = keyError(key, 'the list in add');
  if (wrongKey) return { error: wrongKey };
  if (key === 'id') return { error: 'the list in add may not be "id"' };
  const entry = valuesOf(raw, `add.${key}`, words);
  if (failed(entry)) return entry;
  if (once !== undefined && (typeof once !== 'string' || !Object.hasOwn(entry, once) || isWord(entry[once]))) {
    return { error: `"once" must name a value of add.${key} that is not filled in later` };
  }
  return { change: { list, id: itemId, add: { [key]: entry }, ...(once === undefined ? {} : { once: once as string }) } };
}

/** The values that say whether the change is made already: those that no word stands for. */
function fixedOf(values: PlainValues, once?: string): [string, PlainValue][] {
  return Object.entries(values).filter(([key, value]) => (once === undefined ? !isWord(value) : key === once));
}

/** Whether contents can tell that the change is made: at least one of its values is not filled in later. */
export function canBeSeen(change: ItemChange): boolean {
  return fixedOf(change.set ?? Object.values(change.add ?? {})[0] ?? {}, change.once).length > 0;
}

/** The thing the change is about, and where it is; null when it is not there, or not exactly once. */
function find(data: unknown, change: Pick<ItemChange, 'list' | 'id'>): { items: unknown[]; at: number; item: Item } | null {
  const items = isObject(data) ? get(data, change.list) : undefined;
  if (!Array.isArray(items)) return null;
  let at = -1;
  for (const [i, item] of items.entries()) {
    const id = isObject(item) ? get(item, 'id') : undefined;
    if ((typeof id !== 'string' && typeof id !== 'number') || String(id) !== change.id) continue;
    if (at !== -1) return null;
    at = i;
  }
  return at === -1 ? null : { items, at, item: items[at] as Item };
}

const holds = (item: unknown, values: readonly [string, PlainValue][]): boolean => isObject(item) && values.every(([key, value]) => get(item, key) === value);

/**
 * Where the change stands in `data`: `made`, `open` (it can be made), or `gone`, when the thing is not
 * there or what it holds is not of the form the change was written for.
 */
export function itemState(data: unknown, change: ItemChange): 'open' | 'made' | 'gone' {
  const found = find(data, change);
  if (!found) return 'gone';
  if (change.set) {
    const values = Object.keys(change.set).map((key) => get(found.item, key));
    if (!values.every((value) => value === undefined || isPlain(value))) return 'gone';
    const fixed = fixedOf(change.set);
    return fixed.length > 0 && holds(found.item, fixed) ? 'made' : 'open';
  }
  const [key, entry] = Object.entries(change.add ?? {})[0]!;
  const inner = get(found.item, key) ?? [];
  if (!Array.isArray(inner)) return 'gone';
  const fixed = fixedOf(entry, change.once);
  return fixed.length > 0 && inner.some((one) => holds(one, fixed)) ? 'made' : 'open';
}

/**
 * What stands now where a change with `set` writes: its keys with their values, without those that have
 * none. Null when the change cannot be made, and `{}` for one with `add`, which writes over nothing.
 */
export function itemPlace(data: unknown, change: ItemChange): PlainValues | null {
  if (itemState(data, change) === 'gone') return null;
  const { item } = find(data, change)!;
  const out: PlainValues = {};
  for (const key of Object.keys(change.set ?? {})) if (Object.hasOwn(item, key)) out[key] = item[key] as PlainValue;
  return out;
}

/** Whether two places (itemPlace) hold the same. */
export function samePlace(a: PlainValues, b: PlainValues): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && a[key] === b[key]);
}

/** A change that was made, so that exactly it can be taken back. */
export interface MadeChange {
  list: string;
  id: string;
  /** Each value that became another one: what it is now, and what it was (left out when there was none). */
  set?: Record<string, { is: PlainValue; was?: PlainValue }>;
  /** The entry a list inside the thing got; `fresh`: that list was not there before. */
  add?: { key: string; entry: PlainValues; fresh: boolean };
}

function filled(values: PlainValues, words: ItemWords): PlainValues {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => {
      if (!isWord(value)) return [key, value];
      const word = words[value];
      if (word === undefined) throw new Error(`nothing to fill in for ${value}`);
      return [key, word];
    }),
  );
}

/** `data` with another item in the place of the one found. */
function replaced(data: unknown, list: string, found: { items: unknown[]; at: number }, item: Item): unknown {
  return { ...(data as Item), [list]: found.items.map((one, i) => (i === found.at ? item : one)) };
}

/** Makes the change: the new contents, and what taking it back needs; or why there is nothing to make. */
export function makeItemChange(data: unknown, change: ItemChange, words: ItemWords = {}): { data: unknown; made: MadeChange } | 'gone' | 'made' {
  const state = itemState(data, change);
  if (state !== 'open') return state;
  const found = find(data, change)!;
  const { list, id } = change;
  if (change.set) {
    const values = filled(change.set, words);
    const set: NonNullable<MadeChange['set']> = {};
    for (const [key, is] of Object.entries(values)) {
      const had = Object.hasOwn(found.item, key);
      const was = found.item[key] as PlainValue;
      if (!had || was !== is) set[key] = had ? { is, was } : { is };
    }
    if (Object.keys(set).length === 0) return 'made';
    return { data: replaced(data, list, found, { ...found.item, ...values }), made: { list, id, set } };
  }
  const [key, raw] = Object.entries(change.add!)[0]!;
  const entry = filled(raw, words);
  const inner = get(found.item, key);
  const item = { ...found.item, [key]: [...(Array.isArray(inner) ? inner : []), entry] };
  return { data: replaced(data, list, found, item), made: { list, id, add: { key, entry, fresh: !Array.isArray(inner) } } };
}

/**
 * Takes a change back: only the values it changed, or the entry it added, whatever else changed since.
 * `gone` when the thing, or what the change left there, is no longer as the change left it.
 */
export function takeBackItemChange(data: unknown, made: MadeChange): { data: unknown } | 'gone' {
  const found = find(data, made);
  if (!found) return 'gone';
  const item = { ...found.item };
  for (const [key, { is, ...before }] of Object.entries(made.set ?? {})) {
    if (get(item, key) !== is) return 'gone';
    if ('was' in before) item[key] = before.was;
    else delete item[key];
  }
  if (made.add) {
    const { key, entry, fresh } = made.add;
    const inner = get(item, key);
    if (!Array.isArray(inner)) return 'gone';
    const at = inner.findLastIndex((one) => isObject(one) && Object.keys(one).length === Object.keys(entry).length && holds(one, Object.entries(entry)));
    if (at === -1) return 'gone';
    if (fresh && inner.length === 1) delete item[key];
    else item[key] = inner.filter((_, i) => i !== at);
  }
  return { data: replaced(data, made.list, found, item) };
}
