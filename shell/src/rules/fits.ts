// What must fit, said by a person in one sentence ("Every match has four cars") and kept as data, not as
// code: which entries of which tile it is about, and one thing each of them must have. The check runs in
// the hub (crates/day/src/fits) without an agent and without the network: a pure function of the rule, the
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

import type { PlainValue } from './item-change.ts';

/** A list with more entries is not checked. */
export const FIT_LIST_MAX = 2000;
/** The weekdays `every` names, in the order it keeps them. */
export const FIT_WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type FitWeekday = (typeof FIT_WEEK)[number];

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

interface FitOther extends FitEntries {
  /** One field there, and the field here, that hold the same. */
  same?: Record<string, string>;
}

type FitMust = { filled: string[] } | { atLeast: number; in: string } | { nothingIn: FitOther } | { somethingIn: FitOther } | { date: string; notAfter: string };

export interface FitRule {
  say: string;
  each: FitEach;
  must: FitMust;
  gap: string;
  gaps?: string;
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
