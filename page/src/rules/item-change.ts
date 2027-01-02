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
const ITEM_WORDS = ['$today', '$name', '$person'] as const;
type ItemWord = (typeof ITEM_WORDS)[number];

/** At most this many values in one change. */
const ITEM_VALUES_MAX = 5;
/** A text value's length at most, in characters. */
const ITEM_TEXT_MAX = 200;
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

function valuesOf(value: unknown, which: string, words: readonly ItemWord[]): { values: PlainValues } | { error: string } {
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
  return { values: out };
}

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
    const checked = valuesOf(set, 'set', words);
    if ('error' in checked) return checked;
    const { values } = checked;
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
  const checked = valuesOf(raw, `add.${key}`, words);
  if ('error' in checked) return checked;
  const entry = checked.values;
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
