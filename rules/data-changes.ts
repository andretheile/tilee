// What changed between two contents of a tile, as facts and not as sentences: for each list of
// things, how many were added, removed, ticked, unticked or changed, and the names of the first few.
// The page makes the sentence, in the language of whoever reads it. Nothing here is guessed: what
// does not fit these facts is `other`, "something else changed".
//
// A list is an array whose items are objects that each have an `id` of their own, a text or a number;
// items are matched by it. Lists are found at the top of the contents and in plain objects below it, not
// inside items: a change deeper in an item is a change of that item.
//
// The names are text somebody typed (or a stranger's, from a script): one line, cut to
// CHANGE_NAME_MAX characters, without control or direction characters. Whoever shows them treats them
// as text.
//
// What somebody says yes to before it happens (hub/src/proposed-data.ts) is told in `full`: a thing
// that was ticked and changed in any other way counts as changed too, and contents a tile did not have
// yet are told as added to an empty tile.

import { CONTROL_OR_BIDI } from './text.ts';

/** Things of one list that had the same done to them: how many, and the names of the first that have one. */
export interface ChangedThings {
  count: number;
  names: string[];
}

export interface ListChanges {
  /** The list's key in the contents; '' when the contents are the list. */
  list: string;
  added?: ChangedThings;
  removed?: ChangedThings;
  ticked?: ChangedThings;
  unticked?: ChangedThings;
  changed?: ChangedThings;
}

export interface DataChanges {
  lists: ListChanges[];
  /** Something changed that `lists` does not say. */
  other: boolean;
}

/** At most this many names of one kind of change; the count says how many there are. */
export const CHANGE_NAMES_MAX = 5;
/** A name's length at most, in code points, the "…" of a cut one included. */
export const CHANGE_NAME_MAX = 40;
/** At most this many lists are told of; a change in a further one is `other`. */
export const CHANGE_LISTS_MAX = 5;

/** Objects inside objects are looked into for lists this deep. */
const DEPTH_MAX = 3;
const NAME_KEYS = ['text', 'title', 'name', 'label'] as const;
/** The keys that say an item is ticked, when they hold true or false. */
const TICK_KEYS = ['done', 'checked', 'ticked', 'packed', 'bought', 'completed'] as const;

type Item = Record<string, unknown>;

const NOT_IN_A_NAME = new RegExp(`(?:${CONTROL_OR_BIDI.source}|[\\s\\p{Cs}])+`, 'gu');

function isObject(value: unknown): value is Item {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** An own key's value: never what an object inherits. */
function get(item: Item, key: string): unknown {
  return Object.hasOwn(item, key) ? item[key] : undefined;
}

/** Whether two values of JSON are the same; the order of an object's keys does not count. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((value, i) => sameJson(value, b[i]));
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]));
}

/** A text as a name in a summary; '' when nothing of it can be shown. */
export function shortName(text: string): string {
  // Of a very long text only its beginning is looked at.
  const line = [...text.slice(0, 1000).replace(NOT_IN_A_NAME, ' ').trim()];
  return line.length <= CHANGE_NAME_MAX ? line.join('') : `${line.slice(0, CHANGE_NAME_MAX - 1).join('').trimEnd()}…`;
}

export function nameOf(item: Item): string {
  for (const key of NAME_KEYS) {
    const value = get(item, key);
    const name = typeof value === 'string' ? shortName(value) : '';
    if (name) return name;
  }
  return '';
}

/** The items of a list by their ids, in its order; null when the value is no list of things with ids. */
function itemsOf(value: unknown): Map<string, Item> | null {
  if (value === undefined || value === null) return new Map();
  if (!Array.isArray(value)) return null;
  const items = new Map<string, Item>();
  for (const item of value) {
    if (!isObject(item)) return null;
    const id = get(item, 'id');
    if (typeof id !== 'string' && typeof id !== 'number') return null;
    const key = `${typeof id} ${id}`;
    if (items.has(key)) return null;
    items.set(key, item);
  }
  return items;
}

/** The key by which an item was ticked (`is` true) or unticked (false) by the change; null when neither. */
function tickOf(before: Item, after: Item): { key: string; is: boolean } | null {
  for (const key of TICK_KEYS) {
    const [was, is] = [get(before, key), get(after, key)];
    if ([was, is].some((value) => typeof value !== 'boolean' && value !== undefined && value !== null)) continue;
    if ((was === true) !== (is === true)) return { key, is: is === true };
  }
  return null;
}

/** Whether two items differ in anything but `key`. */
function differBeside(key: string, before: Item, after: Item): boolean {
  const { [key]: _was, ...was } = before;
  const { [key]: _is, ...is } = after;
  return !sameJson(was, is);
}

function listChanges(list: string, before: Map<string, Item>, after: Map<string, Item>, full: boolean): { changes: ListChanges | null; moved: boolean } {
  const changes: ListChanges = { list: shortName(list) };
  const note = (kind: 'added' | 'removed' | 'ticked' | 'unticked' | 'changed', item: Item): void => {
    const things = (changes[kind] ??= { count: 0, names: [] });
    things.count += 1;
    if (things.names.length >= CHANGE_NAMES_MAX) return;
    const name = nameOf(item);
    if (name) things.names.push(name);
  };
  for (const [id, item] of after) {
    const was = before.get(id);
    if (!was) note('added', item);
    else if (!sameJson(was, item)) {
      const tick = tickOf(was, item);
      if (tick) note(tick.is ? 'ticked' : 'unticked', item);
      // A thing that was ticked and got another name is both.
      if (!tick || nameOf(was) !== nameOf(item) || (full && differBeside(tick.key, was, item))) note('changed', item);
    }
  }
  for (const [id, item] of before) if (!after.has(id)) note('removed', item);
  const stayed = [...before.keys()].filter((id) => after.has(id));
  const order = [...after.keys()].filter((id) => before.has(id));
  return { changes: Object.keys(changes).length > 1 ? changes : null, moved: stayed.some((id, i) => id !== order[i]) };
}

/** What changed from `before` to `after`, both as JSON.parse gives them; null when they are the same. `full`: as above. */
export function dataChanges(before: unknown, after: unknown, { full = false }: { full?: boolean } = {}): DataChanges | null {
  if (sameJson(before, after)) return null;
  const out: DataChanges = { lists: [], other: false };
  const look = (key: string, was: unknown, is: unknown, depth: number): void => {
    if (sameJson(was, is)) return;
    const [wasItems, isItems] = Array.isArray(was) || Array.isArray(is) ? [itemsOf(was), itemsOf(is)] : [null, null];
    if (wasItems && isItems) {
      const { changes, moved } = listChanges(key, wasItems, isItems, full);
      if (changes && out.lists.length < CHANGE_LISTS_MAX) out.lists.push(changes);
      else if (changes) out.other = true;
      if (moved || !changes) out.other = true;
      return;
    }
    if (isObject(was) && isObject(is) && depth < DEPTH_MAX) {
      for (const inner of new Set([...Object.keys(was), ...Object.keys(is)])) look(inner, get(was, inner), get(is, inner), depth + 1);
      return;
    }
    out.other = true;
  };
  look('', full && before === null && isObject(after) ? {} : before, after, 0);
  // They are not the same, so nothing found means something these facts have no word for.
  if (out.lists.length === 0) out.other = true;
  return out;
}
