// What must fit, said by a person in one sentence ("Every match has four cars") and kept as data, not as
// code: which entries of which tile it is about, and one thing each of them must have. The check runs in
// the hub (hub/src/fits.ts) without an agent and without the network: a pure function of the rule, the
// tiles' contents, the time and the person's time zone.
//
//   { "say": "Every match has four cars",
//     "each": { "tile": "football", "list": "matches", "day": "date", "within": 14 },
//     "must": { "atLeast": 4, "in": "drivers" },
//     "gap": "{title}: too few cars", "gaps": "{n} matches: too few cars" }
//
// `each`, the entries it is about: a list at the top of a tile's contents. `day` names the field with the
// entry's day (or time); with it, only the entries from today to `within` days ahead count. `until` names
// the field with the last day that still belongs to it, or the time it ends, `before` the first day that
// no longer does (as calendars write it). `where` keeps the entries whose field has one value.
//
// `every` makes it about days as well: { "tile": "kita", "list": "days", "day": "date", "within": 14,
// "every": ["mon", "tue", "wed", "thu", "fri"], "except": { "list": "closed", "day": "from", "until": "to" } }.
// Each of these weekdays must have an entry, so that a day nobody has entered does not fit either, and only
// entries on them are asked. `except` names entries, as `each` does, whose days are left out of both.
//
// `must`, exactly one of five things:
//   { "filled": "driver" }                      the field is filled in; or up to three: ["bring", "collect"]
//   { "atLeast": 4, "in": "drivers" }           a list or a number is at least so much
//   { "nothingIn": { "tile", "list", … } }      another list has nothing for it (nobody is planned while away)
//   { "somethingIn": { "tile", "list", … } }    another list has something for it (each match has a hall)
//   { "date": "arrives", "notAfter": "job" }    one date of the entry is not after another
// The other list is named as in `each` (without `tile`: the same tile), and `same` says what ties the two:
// { "theirs": "mine" }, a field there and the field here that hold the same person or thing.
//
// `gap` is the line for one entry that does not fit, with its fields in braces, `gaps` the one for several,
// with {n}.
//
// There is nothing else on purpose: no "and", no "or", no sums. What cannot be said this way needs a tile.
//
// A check that is silently wrong is worse than none, so what cannot be judged is never counted as fitting:
// - a list that is not there, a field that no entry has, a date that cannot be read in any entry, or a list
//   that is too long: the rule cannot be checked (`can: false`, with what is missing);
// - an entry whose date is missing, or whose date or number cannot be read, is left out and counted
//   (`unread`), in the other list also one that does not say whom or what it is for;
// - with `every`, how many days it asked for, how many have no entry and how many `except` left out (`days`);
// - when nothing here is ever named there, though both name somebody, `alone` says so: the one probably
//   holds ids and the other names.

import { WIDGET_NAME_PATTERN, WIDGET_REF_PATTERN } from './board-rules.ts';
import { nameOf, shortName } from './data-changes.ts';
import { keyError, type PlainValue } from './item-change.ts';
import { codePoints } from './text.ts';
import { localDate, offsetAt, zonedTime } from './wall-clock.ts';

/** A rule's sentence at most, in characters, and each of its two lines. */
export const FIT_SAY_MAX = 120;
export const FIT_GAP_MAX = 60;
/** A list with more entries is not checked. */
export const FIT_LIST_MAX = 2000;
/** How far ahead a rule looks at most, and unless it says otherwise. */
export const FIT_WITHIN_MAX = 366;
export const FIT_WITHIN_DEFAULT = 30;
/** With `filled`, at most this many fields. */
export const FIT_FILLED_MAX = 3;
/** The weekdays `every` names, in the order it keeps them. */
export const FIT_WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type FitWeekday = (typeof FIT_WEEK)[number];
/** Of the entries that do not fit, this many are named; the count says how many there are. */
export const FIT_GAPS_NAMED = 50;

/** Entries of one list of a tile. */
export interface FitEntries {
  /** A tile of the person's, or one shared with them (`@owner/name`). */
  tile: string;
  list: string;
  day?: string;
  until?: string;
  before?: string;
  /** One field and the value it has; false is also a field that is missing, null one that is empty. */
  where?: Record<string, PlainValue>;
}

export interface FitEach extends FitEntries {
  /** With `day`: how many days ahead count, today being 0. */
  within?: number;
  /** With `day`: each of these weekdays must have an entry, and only entries on them are asked. */
  every?: FitWeekday[];
  /** With `every`: the days on which one of these entries is are left out. */
  except?: FitEntries;
}

export interface FitOther extends FitEntries {
  /** One field there, and the field here, that hold the same. */
  same?: Record<string, string>;
}

export type FitMust = { filled: string[] } | { atLeast: number; in: string } | { nothingIn: FitOther } | { somethingIn: FitOther } | { date: string; notAfter: string };

export interface FitRule {
  say: string;
  each: FitEach;
  must: FitMust;
  gap: string;
  gaps?: string;
}

/** What a text of a rule may not hold: control characters, and what shows nothing or turns the direction of the text. */
const FORBIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
/** A field in braces in `gap`. */
const PLACE = /\{([^{}]*)\}/g;

type Item = Record<string, unknown>;
type Checked<T> = { value: T } | { error: string };

const isObject = (value: unknown): value is Item => typeof value === 'object' && value !== null && !Array.isArray(value);
/** An own key's value: never what an object inherits. */
const get = (item: Item, key: string): unknown => (Object.hasOwn(item, key) ? item[key] : undefined);
const isName = (value: unknown): value is string => typeof value === 'string' && keyError(value, '') === null;

function textOf(value: unknown, which: string, max: number): Checked<string> {
  if (typeof value !== 'string' || value.trim() === '') return { error: `${which} is required: a short text` };
  const text = value.trim();
  if (codePoints(text) > max) return { error: `${which} may have at most ${max} characters` };
  if (FORBIDDEN.test(text)) return { error: `${which} is one line of plain text, without control characters, direction marks or characters that show nothing` };
  return { value: text };
}

function unknownKey(value: Item, known: readonly string[], which: string): string | null {
  const key = Object.keys(value).find((one) => !known.includes(one));
  return key === undefined ? null : `${which} may have ${known.map((one) => `"${one}"`).join(', ')}, not ${JSON.stringify(key.slice(0, 40))}`;
}

/** A field's name; the error names where it stands in the rule. */
const fieldOf = (value: unknown, which: string): Checked<string> => {
  if (typeof value !== 'string') return { error: `${which} must be the name of a field` };
  const wrong = keyError(value, which);
  return wrong ? { error: wrong } : { value };
};

/** One pair: a name and what `read` makes of its value. */
function pairOf<T>(value: unknown, which: string, read: (value: unknown) => T | null, wants: string): Checked<Record<string, T>> {
  const pairs = isObject(value) ? Object.entries(value) : [];
  if (pairs.length !== 1) return { error: `${which} has exactly one field: ${wants}` };
  const [key, raw] = pairs[0]!;
  const name = fieldOf(key, `the field in ${which}`);
  if ('error' in name) return name;
  const read1 = read(raw);
  return read1 === null ? { error: `${which}: ${wants}` } : { value: { [key]: read1 } };
}

function plainOf(value: unknown): { plain: PlainValue } | null {
  if (typeof value === 'string') return codePoints(value) > 100 || FORBIDDEN.test(value) ? null : { plain: value.trim() || null };
  return value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) ? { plain: value } : null;
}

const ENTRY_KEYS = ['tile', 'list', 'day', 'until', 'before', 'where'] as const;

function entriesOf(value: Item, which: string, ownTile: string | null): Checked<FitEntries> {
  const tile = value.tile === undefined && ownTile !== null ? ownTile : value.tile;
  if (typeof tile !== 'string' || !(WIDGET_NAME_PATTERN.test(tile) || WIDGET_REF_PATTERN.test(tile))) {
    return { error: `${which}.tile must be the name of a tile, or a shared one such as "@alex/shifts"` };
  }
  const list = fieldOf(value.list, `${which}.list`);
  if ('error' in list) return { error: `${list.error}; it names a list at the top of the tile's data` };
  const out: FitEntries = { tile, list: list.value };
  for (const key of ['day', 'until', 'before'] as const) {
    if (value[key] === undefined) continue;
    const field = fieldOf(value[key], `${which}.${key}`);
    if ('error' in field) return field;
    out[key] = field.value;
  }
  if (out.until !== undefined && out.before !== undefined) return { error: `${which} has either "until" (the last day belongs to it) or "before" (that day no longer does)` };
  if (out.day === undefined && (out.until ?? out.before) !== undefined) return { error: `${which}.day is missing: the field where it begins` };
  if (value.where !== undefined) {
    const where = pairOf(value.where, `${which}.where`, plainOf, 'a field and its value, a text, a number, true, false or null');
    if ('error' in where) return where;
    const [key, held] = Object.entries(where.value)[0]!;
    out.where = { [key]: held.plain };
  }
  return { value: out };
}

/** The weekdays `every` asks for: "day" for all seven, or a list of them. */
function everyOf(value: unknown): FitWeekday[] | null {
  if (value === 'day') return [...FIT_WEEK];
  if (!Array.isArray(value) || value.length === 0 || value.length > 7 || value.some((one) => !(FIT_WEEK as readonly unknown[]).includes(one))) return null;
  return FIT_WEEK.filter((one) => value.includes(one));
}

function mustOf(value: unknown, each: FitEach): Checked<FitMust> {
  const kinds = '"filled", "atLeast" with "in", "nothingIn", "somethingIn", or "date" with "notAfter"';
  if (!isObject(value)) return { error: `must is one of ${kinds}` };
  const found = (['filled', 'atLeast', 'nothingIn', 'somethingIn', 'date'] as const).filter((key) => value[key] !== undefined);
  if (found.length !== 1) return { error: `must is exactly one of ${kinds}` };
  const kind = found[0]!;
  if (kind === 'filled') {
    const wrong = unknownKey(value, ['filled'], 'must');
    if (wrong) return { error: wrong };
    const fields = Array.isArray(value.filled) ? value.filled : [value.filled];
    if (fields.length === 0 || fields.length > FIT_FILLED_MAX) return { error: `must.filled names 1 to ${FIT_FILLED_MAX} fields` };
    const names: string[] = [];
    for (const one of fields) {
      const field = fieldOf(one, 'must.filled');
      if ('error' in field) return field;
      if (!names.includes(field.value)) names.push(field.value);
    }
    return { value: { filled: names } };
  }
  if (kind === 'atLeast') {
    const wrong = unknownKey(value, ['atLeast', 'in'], 'must');
    if (wrong) return { error: wrong };
    const { atLeast } = value;
    if (typeof atLeast !== 'number' || !Number.isFinite(atLeast) || atLeast <= 0 || atLeast > 1e9) return { error: 'must.atLeast is a number above 0' };
    const field = fieldOf(value.in, 'must.in');
    return 'error' in field ? field : { value: { atLeast, in: field.value } };
  }
  if (kind === 'date') {
    const wrong = unknownKey(value, ['date', 'notAfter'], 'must');
    if (wrong) return { error: wrong };
    const date = fieldOf(value.date, 'must.date');
    if ('error' in date) return date;
    const notAfter = fieldOf(value.notAfter, 'must.notAfter');
    if ('error' in notAfter) return notAfter;
    if (date.value === notAfter.value) return { error: 'must.date and must.notAfter are two fields' };
    return { value: { date: date.value, notAfter: notAfter.value } };
  }
  const which = `must.${kind}`;
  const raw = value[kind];
  const wrong = unknownKey(value, [kind], 'must') ?? (isObject(raw) ? unknownKey(raw, [...ENTRY_KEYS, 'same'], which) : `${which} names the other list: { "list", "same", "day" }`);
  if (wrong) return { error: wrong };
  const entries = entriesOf(raw as Item, which, each.tile);
  if ('error' in entries) return entries;
  const other: FitOther = entries.value;
  if ((raw as Item).same !== undefined) {
    const same = pairOf((raw as Item).same, `${which}.same`, (mine) => (isName(mine) ? mine : null), 'a field there and the field of the entry that holds the same person or thing, such as { "who": "driver" }');
    if ('error' in same) return same;
    other.same = same.value;
  }
  if (other.day !== undefined && each.day === undefined) return { error: `${which}.day needs each.day: the two are held against each other` };
  if (other.day === undefined && other.same === undefined) return { error: `${which} needs "same", "day" or both: what ties an entry there to one here` };
  return { value: kind === 'nothingIn' ? { nothingIn: other } : { somethingIn: other } };
}

/** A rule as somebody describes it, checked and in one form; or why it is refused, for the agent that wrote it, in English. */
export function fitRuleOf(value: unknown): { rule: FitRule } | { error: string } {
  if (!isObject(value)) return { error: 'a rule is { "say", "each", "must", "gap", "gaps" }' };
  const wrong = unknownKey(value, ['say', 'each', 'must', 'gap', 'gaps'], 'a rule');
  if (wrong) return { error: wrong };
  const say = textOf(value.say, 'say', FIT_SAY_MAX);
  if ('error' in say) return say;
  if (!isObject(value.each)) return { error: 'each is { "tile", "list", "day", "within", "where", "every", "except" }: the entries the rule is about' };
  const wrongEach = unknownKey(value.each, [...ENTRY_KEYS, 'within', 'every', 'except'], 'each');
  if (wrongEach) return { error: wrongEach };
  const entries = entriesOf(value.each, 'each', null);
  if ('error' in entries) return entries;
  const each: FitEach = entries.value;
  const { within, every, except } = value.each;
  if (within !== undefined) {
    if (each.day === undefined) return { error: 'each.within needs each.day' };
    if (typeof within !== 'number' || !Number.isInteger(within) || within < 0 || within > FIT_WITHIN_MAX) return { error: `each.within is a whole number of days, 0 to ${FIT_WITHIN_MAX}` };
  }
  if (each.day !== undefined) each.within = within === undefined ? FIT_WITHIN_DEFAULT : (within as number);
  if (every !== undefined) {
    const days = everyOf(every);
    if (!days) return { error: `each.every is "day" or a list of weekdays: ${FIT_WEEK.map((one) => `"${one}"`).join(', ')}` };
    if (each.day === undefined) return { error: 'each.every needs each.day: the field with the day' };
    if (within === undefined) return { error: 'each.every needs each.within: how many days ahead must have an entry already' };
    each.every = days;
  }
  if (except !== undefined) {
    if (each.every === undefined) return { error: 'each.except needs each.every: it leaves out days' };
    const wrongExcept = isObject(except) ? unknownKey(except, ENTRY_KEYS, 'each.except') : 'each.except names entries whose days are left out: { "list", "day" }';
    if (wrongExcept) return { error: wrongExcept };
    const left = entriesOf(except as Item, 'each.except', each.tile);
    if ('error' in left) return left;
    if (left.value.day === undefined) return { error: 'each.except.day is missing: the field with the day that is left out' };
    each.except = left.value;
  }
  const must = mustOf(value.must, each);
  if ('error' in must) return must;
  const gap = textOf(value.gap, 'gap', FIT_GAP_MAX);
  if ('error' in gap) return gap;
  for (const [, name] of gap.value.matchAll(PLACE)) if (!isName(name)) return { error: `gap: {${name!.slice(0, 40)}} must name a field of the entry` };
  if (each.every && gap.value.match(PLACE)) return { error: 'gap has no fields in braces with each.every: a day without an entry has none. The days are added to it' };
  const rule: FitRule = { say: say.value, each, must: must.value, gap: gap.value };
  if (value.gaps !== undefined) {
    const gaps = textOf(value.gaps, 'gaps', FIT_GAP_MAX);
    if ('error' in gaps) return gaps;
    if ([...gaps.value.matchAll(PLACE)].some(([, name]) => name !== 'n') || !gaps.value.includes('{n}')) return { error: 'gaps is the line for several entries, with {n} for how many and no other place' };
    rule.gaps = gaps.value;
  }
  return { rule };
}

/** The other list a rule reads, if it reads one. */
export function fitOther(rule: FitRule): FitOther | null {
  return 'nothingIn' in rule.must ? rule.must.nothingIn : 'somethingIn' in rule.must ? rule.must.somethingIn : null;
}

/** The tiles a rule reads, the one it is about first. */
export function fitTiles(rule: FitRule): string[] {
  return [...new Set([rule.each.tile, fitOther(rule)?.tile ?? rule.each.tile, rule.each.except?.tile ?? rule.each.tile])];
}

/** An entry that does not fit, or with `every` a day that has none. */
export interface FitGap {
  /** The same for the same entry as long as its day stays. With `every` it begins with the day, and is the same whether the day has no entry or one that does not fit. */
  key: string;
  /** What the entry is called; '' when it has no name. */
  name: string;
  /** Its day (YYYY-MM-DD), today for one that began earlier and goes on; null for a rule without days. */
  day: string | null;
  /** The rule's `gap` for it. */
  text: string;
  /** There is no entry on this day. */
  missing?: true;
}

/** What `every` came to: the days it asked for, how many of them have no entry, and how many `except` left out besides. */
export interface FitDays {
  asked: number;
  missing: number;
  left: number;
}

/**
 * Why a rule cannot be checked: `list`, the contents have no such list; `field`, no entry has the field;
 * `date`, entries have something there and none of it is a date that can be read; `long`, the list has more than FIT_LIST_MAX entries.
 */
export type FitCannot = 'list' | 'field' | 'date' | 'long';

export type FitOutcome =
  | {
      can: true;
      /** The entries it looked at: those the rule is about, in its days; with `every`, a day without one counts too. */
      looked: number;
      /** How many of them do not fit, and the first FIT_GAPS_NAMED, by their day. */
      count: number;
      gaps: FitGap[];
      /** The keys of all that do not fit. */
      keys: string[];
      /** Entries left out because something in them is missing or cannot be read. */
      unread: number;
      /** With `every`. */
      days?: FitDays;
      /** With `same`: both lists name somebody, and never the same one. */
      alone?: true;
    }
  | { can: false; why: FitCannot; tile: string; name: string };

const DAY_MS = 86_400_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^(\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/;
/** Numbers in this range are times in milliseconds: the years 2000 to 2100. */
const [MS_FROM, MS_TO] = [Date.UTC(2000, 0), Date.UTC(2100, 0)];

const isDay = (text: string): boolean => {
  const at = DAY.test(text) ? Date.parse(`${text}T00:00:00Z`) : NaN;
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === text;
};
const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** The person's calendar: which day an instant is on, and when a wall time was. Asks Intl once per day it meets. */
class Calendar {
  readonly #zone: string;
  readonly #offsets = new Map<number, number | null>();

  constructor(timeZone: string) {
    this.#zone = timeZone;
  }

  /** The zone's offset at `ms`. */
  #offset(ms: number): number {
    const day = Math.floor(ms / DAY_MS);
    let kept = this.#offsets.get(day);
    if (kept === undefined) {
      const [from, to] = [offsetAt(day * DAY_MS, this.#zone), offsetAt((day + 1) * DAY_MS, this.#zone)];
      // A day on which the clocks change is asked for each time.
      kept = from === to ? from : null;
      this.#offsets.set(day, kept);
    }
    return kept ?? offsetAt(ms, this.#zone);
  }

  dayOf(ms: number): string {
    return new Date(ms + this.#offset(ms)).toISOString().slice(0, 10);
  }

  at(day: string, hour: number, minute: number): number {
    const wall = Date.parse(`${day}T00:00:00Z`) + (hour * 60 + minute) * 60_000;
    const [before, after] = [this.#offset(wall - DAY_MS), this.#offset(wall + DAY_MS)];
    if (before === after) return wall - before;
    const [year, month, date] = day.split('-').map(Number) as [number, number, number];
    return zonedTime(year, month, date, hour, minute, this.#zone);
  }
}

/** A moment as a field holds it: its day in the person's calendar, and its instant when it has a time. */
interface Moment {
  day: string;
  at: number | null;
}

const isEmpty = (value: unknown): boolean => value === undefined || value === null || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0);

function momentOf(value: unknown, calendar: Calendar): Moment | null {
  if (typeof value === 'number') return value >= MS_FROM && value < MS_TO ? { day: calendar.dayOf(value), at: value } : null;
  if (typeof value !== 'string' || value.length > 40) return null;
  const text = value.trim();
  if (isDay(text)) return { day: text, at: null };
  const parts = TIME.exec(text);
  if (!parts || !isDay(parts[1]!)) return null;
  if (!parts[4]) return { day: parts[1]!, at: calendar.at(parts[1]!, Number(parts[2]), Number(parts[3])) };
  const at = Date.parse(text.replace(' ', 'T'));
  return Number.isFinite(at) ? { day: calendar.dayOf(at), at } : null;
}

/** When an entry is: its first and last day, and from when to when if it says both as times. */
interface Span {
  from: string;
  to: string;
  start: number | null;
  end: number | null;
}

/** null: its day is missing or cannot be read, or it ends before it begins. */
function spanOf(item: Item, entries: FitEntries, calendar: Calendar): Span | null {
  const first = momentOf(get(item, entries.day!), calendar);
  if (!first) return null;
  const alone: Span = { from: first.day, to: first.day, start: null, end: null };
  const field = entries.until ?? entries.before;
  const raw = field === undefined ? undefined : get(item, field);
  if (isEmpty(raw)) return alone;
  const last = momentOf(raw, calendar);
  if (!last || last.day < first.day) return null;
  if (last.at === null) return { ...alone, to: entries.until !== undefined || last.day === first.day ? last.day : addDays(last.day, -1) };
  if (first.at !== null && last.at < first.at) return null;
  // What ends at midnight does not reach into the day that begins then.
  const to = last.day > first.day && calendar.at(last.day, 0, 0) === last.at ? addDays(last.day, -1) : last.day;
  return first.at === null || last.at === first.at ? { ...alone, to } : { from: first.day, to, start: first.at, end: last.at };
}

/** A value as two lists are compared by it: a text, a number, or an object's `id`; null when it is none. */
function linkOf(value: unknown): string | null {
  const plain = isObject(value) ? get(value, 'id') : value;
  if (typeof plain !== 'string' && typeof plain !== 'number') return null;
  return String(plain).normalize('NFC').trim().toLowerCase() || null;
}

/** The people or things a field holds, one or a list of them; null when something in it cannot be read. */
function linksOf(value: unknown): string[] | null {
  if (isEmpty(value)) return [];
  const all = (Array.isArray(value) ? value.filter((one) => !isEmpty(one)) : [value]).map(linkOf);
  return all.includes(null) ? null : [...new Set(all as string[])];
}

function matches(item: Item, where: FitEntries['where']): boolean {
  if (!where) return true;
  const [key, wanted] = Object.entries(where)[0]!;
  const value = get(item, key);
  if (wanted === null) return isEmpty(value);
  if (wanted === false) return value === false || isEmpty(value);
  if (wanted === true) return value === true;
  return linkOf(value) === linkOf(wanted) && !isObject(value);
}

const isFilled = (value: unknown): boolean => !isEmpty(value) && value !== false && !(isObject(value) && Object.keys(value).length === 0);

/** How much a field holds: a number, or how many a list has; null when it is neither. */
function amountOf(value: unknown): number | null {
  if (isEmpty(value)) return 0;
  if (Array.isArray(value)) return value.filter(isFilled).length;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  return typeof value === 'string' && /^\s*-?\d+(?:[.,]\d+)?\s*$/.test(value) ? Number(value.replace(',', '.')) : null;
}

/** Spans that all belong to one person or thing, asked whether one of them meets another span. */
class Spans {
  readonly #days: Track<string>;
  readonly #untimed: Track<string>;
  readonly #timed: Track<number>;
  readonly count: number;

  constructor(all: readonly { span: Span | null; at: number }[]) {
    this.count = all.length;
    const withDay = all.filter((one): one is { span: Span; at: number } => one.span !== null);
    this.#days = new Track(withDay.map(({ span, at }) => ({ from: span.from, to: span.to, at })), true);
    this.#untimed = new Track(withDay.filter(({ span }) => span.start === null).map(({ span, at }) => ({ from: span.from, to: span.to, at })), true);
    this.#timed = new Track(withDay.filter(({ span }) => span.start !== null).map(({ span, at }) => ({ from: span.start!, to: span.end!, at })), false);
  }

  /** Whether one other than the entry at `self` is at the same time: two that have times by them, else by their days. */
  meets(span: Span, self: number): boolean {
    if (span.start === null) return this.#days.meets(span.from, span.to, self);
    return this.#timed.meets(span.start, span.end!, self) || this.#untimed.meets(span.from, span.to, self);
  }
}

/** Stretches in the order of their beginning, with the furthest end so far (and the next furthest, of another entry). */
class Track<T extends string | number> {
  readonly #all: { from: T; to: T; at: number }[];
  readonly #furthest: { to: T; at: number; next: T | null }[] = [];
  /** Whether the end belongs to a stretch: a day does, a time does not. */
  readonly #closed: boolean;

  constructor(all: { from: T; to: T; at: number }[], closed: boolean) {
    this.#closed = closed;
    this.#all = all.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
    for (const { to, at } of this.#all) {
      const last = this.#furthest.at(-1);
      if (!last) this.#furthest.push({ to, at, next: null });
      else if (to > last.to) this.#furthest.push({ to, at, next: last.to });
      else this.#furthest.push({ ...last, next: last.next === null || to > last.next ? to : last.next });
    }
  }

  meets(from: T, to: T, self: number): boolean {
    // How many begin before the end of this one.
    let [low, high] = [0, this.#all.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      const begins = this.#all[middle]!.from;
      if (begins < to || (this.#closed && begins === to)) low = middle + 1;
      else high = middle;
    }
    const furthest = low === 0 ? null : this.#furthest[low - 1]!;
    const end = furthest === null ? null : furthest.at === self ? furthest.next : furthest.to;
    return end !== null && (end > from || (this.#closed && end === from));
  }
}

/** The days `every` asks for, from today on, and which of them have an entry. */
class AskedDays {
  readonly #days: string[];
  readonly #at: Map<string, number>;
  readonly #asked: boolean[];
  readonly #has: boolean[];

  constructor(today: string, within: number, every: readonly FitWeekday[]) {
    this.#days = Array.from({ length: within + 1 }, (_, i) => addDays(today, i));
    this.#at = new Map(this.#days.map((day, i) => [day, i]));
    // FIT_WEEK begins with Monday, getUTCDay with Sunday.
    const first = new Date(`${today}T00:00:00Z`).getUTCDay() + 6;
    this.#asked = this.#days.map((_, i) => every.includes(FIT_WEEK[(first + i) % 7]!));
    this.#has = this.#days.map(() => false);
  }

  /** The places of the days asked for in a span. */
  *#in({ from, to }: Span): Generator<number> {
    if (to < this.#days[0]! || from > this.#days.at(-1)!) return;
    const last = this.#at.get(to) ?? this.#days.length - 1;
    for (let i = this.#at.get(from) ?? 0; i <= last; i += 1) if (this.#asked[i]) yield i;
  }

  /** Asks no more for the days of `span`; returns how many it asked for. */
  leaveOut(span: Span): number {
    let n = 0;
    for (const i of this.#in(span)) {
      this.#asked[i] = false;
      n += 1;
    }
    return n;
  }

  /** The days of `span` have an entry; returns the first of them, null when it is on none that is asked for. */
  has(span: Span): string | null {
    let first: string | null = null;
    for (const i of this.#in(span)) {
      this.#has[i] = true;
      first ??= this.#days[i]!;
    }
    return first;
  }

  get asked(): number {
    return this.#asked.filter(Boolean).length;
  }

  missing(): string[] {
    return this.#days.filter((_, i) => this.#asked[i] && !this.#has[i]);
  }
}

/** The rule's `gap` with the entry's fields in it; a place that is empty goes with the punctuation around it. */
function gapText(gap: string, item: Item): string {
  const filled = gap.replace(PLACE, (_, name: string) => {
    const value = get(item, name);
    return typeof value === 'string' || typeof value === 'number' ? shortName(String(value)) : '';
  });
  return filled.replace(/\s+/g, ' ').replace(/^[\s:,;·–-]+|[\s:,;·–-]+$/gu, '');
}

/**
 * One list of the contents with what the rule asks of it, or why it cannot be checked. With `mayLack`, no
 * entry needs the field of `where`: then none of them counts, which is right for a list of exceptions.
 */
function listOf(contents: unknown, entries: FitEntries, fields: readonly (string | undefined)[], calendar: Calendar, mayLack = false): { items: unknown[] } | (FitOutcome & { can: false }) {
  const cannot = (why: FitCannot, name: string) => ({ can: false as const, why, tile: entries.tile, name });
  const items = isObject(contents) ? get(contents, entries.list) : undefined;
  if (!Array.isArray(items)) return cannot('list', entries.list);
  if (items.length > FIT_LIST_MAX) return cannot('long', entries.list);
  if (items.length === 0) return { items };
  if (!items.some(isObject)) return cannot('list', entries.list);
  const [asked, wanted] = entries.where ? Object.entries(entries.where)[0]! : [undefined, undefined];
  // A thing not ticked yet often has no such field at all, which `where` counts as false.
  const held = [entries.day, entries.until, entries.before, mayLack || wanted === false || wanted === null ? undefined : asked, ...fields];
  for (const field of held) if (field !== undefined && !items.some((item) => isObject(item) && Object.hasOwn(item, field))) return cannot('field', field);
  for (const field of [entries.day, entries.until, entries.before]) if (field !== undefined && noneRead(items, field, calendar)) return cannot('date', field);
  return { items };
}

/** Whether entries have something in the field, and none of it can be read as a date. */
function noneRead(items: readonly unknown[], field: string, calendar: Calendar): boolean {
  const values = items.map((item) => (isObject(item) ? get(item, field) : undefined)).filter((value) => !isEmpty(value));
  return values.length > 0 && !values.some((value) => momentOf(value, calendar) !== null);
}

/**
 * Holds the rule against the tiles' contents (`contents` gives a tile's, as JSON.parse does) at the time
 * `now` in the person's time zone. The same contents, day and zone always give the same outcome.
 */
export function checkFit(rule: FitRule, contents: (tile: string) => unknown, now: number, timeZone: string): FitOutcome {
  const { each, must } = rule;
  const calendar = new Calendar(timeZone);
  const other = fitOther(rule);
  const [theirs, mine] = other?.same ? Object.entries(other.same)[0]! : [undefined, undefined];
  const needs = 'filled' in must ? must.filled : 'atLeast' in must ? [must.in] : 'date' in must ? [must.date, must.notAfter] : [mine];
  const list = listOf(contents(each.tile), each, needs, calendar);
  if ('can' in list) return list;
  const there = other ? listOf(contents(other.tile), other, [theirs], calendar) : null;
  if (there && 'can' in there) return there;
  const { except } = each;
  // A list where nothing is marked as closed at the moment leaves out no day: that asks for more, never for less.
  const out = except ? listOf(contents(except.tile), except, [], calendar, true) : null;
  if (out && 'can' in out) return out;
  if ('date' in must) for (const field of [must.date, must.notAfter]) if (noneRead(list.items, field, calendar)) return { can: false, why: 'date', tile: each.tile, name: field };

  // Left out here, by their places, and there; an entry of one list that is read as both counts once.
  const unread = new Set<number>();
  let unreadThere = 0;
  // The other list by whom or what its entries are for; '' holds them all where nothing ties the two but the time.
  const spans = new Map<string, { span: Span | null; at: number }[]>();
  const named = new Set<string>();
  if (other && there) {
    const itself = other.tile === each.tile && other.list === each.list;
    for (const [i, item] of (there as { items: unknown[] }).items.entries()) {
      if (isObject(item) && !matches(item, other.where)) continue;
      const span = isObject(item) && other.day !== undefined ? spanOf(item, other, calendar) : null;
      const links = !isObject(item) ? null : theirs === undefined ? [''] : Object.hasOwn(item, theirs) ? linksOf(get(item, theirs)) : null;
      if (links === null || (other.day !== undefined && span === null)) {
        if (itself) unread.add(i);
        else unreadThere += 1;
        if (links === null) continue;
      }
      for (const link of links) {
        named.add(link);
        if (other.day !== undefined && span === null) continue;
        const all = spans.get(link);
        if (all) all.push({ span, at: itself ? i : -1 });
        else spans.set(link, [{ span, at: itself ? i : -1 }]);
      }
    }
  }
  const tracks = new Map([...spans].map(([link, all]) => [link, new Spans(all)]));
  const has = (link: string, span: Span | null, self: number): boolean => {
    const track = tracks.get(link);
    if (!track) return false;
    if (other!.day !== undefined) return track.meets(span!, self);
    return track.count > (spans.get(link)!.some((one) => one.at === self) ? 1 : 0);
  };

  const today = localDate(now, timeZone);
  const last = addDays(today, each.within ?? 0);
  const asked = each.every ? new AskedDays(today, each.within ?? 0, each.every) : null;
  let left = 0;
  if (asked && except && out) {
    const itself = except.tile === each.tile && except.list === each.list;
    for (const [i, item] of (out as { items: unknown[] }).items.entries()) {
      if (isObject(item) && !matches(item, except.where)) continue;
      const span = isObject(item) ? spanOf(item, except, calendar) : null;
      if (span) left += asked.leaveOut(span);
      else if (itself) unread.add(i);
      else unreadThere += 1;
    }
  }
  let looked = 0;
  let namesOne = false;
  let meetsOne = false;
  const gaps: FitGap[] = [];
  const keys = new Map<string, number>();
  const add = (base: string, gap: Omit<FitGap, 'key'>): void => {
    const nth = (keys.get(base) ?? 0) + 1;
    keys.set(base, nth);
    gaps.push({ key: nth === 1 ? base : `${base} ${nth}`, ...gap });
  };
  for (const [i, item] of list.items.entries()) {
    if (!isObject(item)) {
      unread.add(i);
      continue;
    }
    if (mine !== undefined) {
      const links = linksOf(get(item, mine)) ?? [];
      if (links.length > 0) namesOne = true;
      if (links.some((link) => named.has(link))) meetsOne = true;
    }
    if (!matches(item, each.where)) continue;
    const span = each.day === undefined ? null : spanOf(item, each, calendar);
    let day: string | null = null;
    if (each.day !== undefined) {
      if (!span) {
        unread.add(i);
        continue;
      }
      if (span.to < today || span.from > last) continue;
      day = asked ? asked.has(span) : span.from < today ? today : span.from;
      if (day === null) continue;
    }
    let fits: boolean | null;
    if ('filled' in must) fits = must.filled.every((field) => isFilled(get(item, field)));
    else if ('atLeast' in must) {
      const amount = amountOf(get(item, must.in));
      fits = amount === null ? null : amount >= must.atLeast;
    } else if ('date' in must) {
      const [first, then] = [momentOf(get(item, must.date), calendar), momentOf(get(item, must.notAfter), calendar)];
      fits = !first || !then ? null : first.at !== null && then.at !== null ? first.at <= then.at : first.day <= then.day;
    } else {
      const links = mine === undefined ? [''] : linksOf(get(item, mine));
      if (links === null) fits = null;
      // Nothing for any of them; something for each of them, and nobody named has nothing.
      else if ('nothingIn' in must) fits = !links.some((link) => has(link, span, i));
      else fits = links.length > 0 && links.every((link) => has(link, span, i));
    }
    if (fits === null) {
      unread.add(i);
      continue;
    }
    looked += 1;
    if (fits) continue;
    const id = get(item, 'id');
    const name = nameOf(item);
    add(asked ? span!.from : `${typeof id === 'string' || typeof id === 'number' ? `#${id}` : name} ${span?.from ?? ''}`, { name, day, text: gapText(rule.gap, item) });
  }
  const missing = asked?.missing() ?? [];
  for (const day of missing) add(day, { name: '', day, text: rule.gap, missing: true });
  looked += missing.length;
  gaps.sort((a, b) => ((a.day ?? '') < (b.day ?? '') ? -1 : (a.day ?? '') > (b.day ?? '') ? 1 : 0));
  const alone = other?.same !== undefined && namesOne && named.size > 0 && !meetsOne;
  return {
    can: true,
    looked,
    count: gaps.length,
    gaps: gaps.slice(0, FIT_GAPS_NAMED),
    keys: gaps.map((gap) => gap.key),
    unread: unread.size + unreadThere,
    ...(asked ? { days: { asked: asked.asked, missing: missing.length, left } } : {}),
    ...(alone ? { alone: true as const } : {}),
  };
}
