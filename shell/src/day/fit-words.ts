// What the page says of a rule: what it reads, what it asks for and what the last check found.
//
// What a rule reads is said here from the rule itself (rules/fits.ts), never in the assistant's words, so
// that a rule understood wrongly can be seen. The names of lists and fields are the tile's own, and stand
// in quotation marks. A result says what was left out and what could not be checked: "all fit" is said only
// when something was looked at.

import { formatDate, formatNumber, t } from '../i18n/index.ts';
import type { FitEach, FitEntries, FitResult, FitRule, FitTile, FitWhyNot, Weekday } from '../server/index.ts';
import { FIT_LIST_MAX, FIT_WEEK } from '../shared/index.ts';

/** The days a result names. */
const DAYS_NAMED = 5;

const quoted = (name: string): string => t('“{name}”', { name });

/** "“bring”, “collect” and “lunch”". */
function quotedList(names: readonly string[]): string {
  const all = names.map(quoted);
  return all.length <= 1 ? all.join('') : t('{list} and {last}', { list: all.slice(0, -1).join(', '), last: all.at(-1)! });
}

/** A tile as a rule's sentences name it: its title in quotation marks, and whose it is when somebody shares it. */
function tileName(tiles: readonly FitTile[], tile: string): string {
  const found = tiles.find((one) => one.tile === tile);
  if (!found) return quoted(tile);
  return found.owner === undefined ? quoted(found.title) : t('“{tile}” of {owner}', { tile: found.title, owner: found.owner });
}

/** The value a field must have: a yes, a no, nothing, a number or a text. */
function valueText(value: unknown): string {
  if (value === true) return t('yes#value');
  if (value === false) return t('no#value');
  if (value === null) return t('empty#value');
  return typeof value === 'number' ? formatNumber(value) : quoted(String(value));
}

function whereText({ where }: FitEntries): string[] {
  return Object.entries(where ?? {}).map(([field, value]) => t('only where “{field}” is {value}', { field, value: valueText(value) }));
}

/** The weekdays a rule asks for: "each day", "each day from Monday to Friday", "each Saturday and Sunday". */
function everyText(every: readonly Weekday[]): string {
  if (every.length === FIT_WEEK.length) return t('each day');
  // 1 January 2024 was a Monday.
  const names = every.map((day) => formatDate(Date.UTC(2024, 0, 1 + FIT_WEEK.indexOf(day), 12), { weekday: 'long', timeZone: 'UTC' }));
  const last = names.at(-1)!;
  const inARow = FIT_WEEK.indexOf(every.at(-1)!) - FIT_WEEK.indexOf(every[0]!) === every.length - 1;
  if (inARow && every.length > 2) return t('each day from {first} to {last}', { first: names[0]!, last });
  return t('each {days}', { days: names.length === 1 ? last : t('{list} and {last}', { list: names.slice(0, -1).join(', '), last }) });
}

/** Which entries a rule looks at: "“matches” in “Football”, from today to 14 days ahead, by “date”". */
export function looksAtText(each: FitEach, tiles: readonly FitTile[]): string {
  const parts = [t('“{list}” in {tile}', { list: each.list, tile: tileName(tiles, each.tile) })];
  if (each.every) parts.push(everyText(each.every));
  if (each.day !== undefined) {
    const n = each.within ?? 0;
    parts.push(n === 0 ? t('today only') : t('from today to {n} day ahead|from today to {n} days ahead', { n }));
    parts.push(daysText(each));
  }
  return [...parts, ...whereText(each)].join(', ');
}

/** The fields an entry's days are read from. */
function daysText({ day, until, before }: FitEntries): string {
  if (until !== undefined) return t('from “{day}” to “{until}”', { day: day!, until });
  if (before !== undefined) return t('from “{day}” until before “{before}”', { day: day!, before });
  return t('by “{day}”', { day: day! });
}

/** The days a rule leaves out: "days with an entry in “closed” in “Kita”, by “date”". */
export function leavesOutText(except: FitEntries, tiles: readonly FitTile[]): string {
  return [t('days with an entry in “{list}” in {tile}', { list: except.list, tile: tileName(tiles, except.tile) }), daysText(except), ...whereText(except)].join(', ');
}

/** What a rule asks for: "at least 4 in “drivers”", with `every` also that there is an entry. */
export function asksForText(rule: FitRule, tiles: readonly FitTile[]): string {
  const what = mustText(rule, tiles);
  return rule.each.every ? t('an entry on each of these days, and {what}', { what }) : what;
}

function mustText({ must }: FitRule, tiles: readonly FitTile[]): string {
  if ('filled' in must) return t('something in {fields}', { fields: quotedList(must.filled) });
  if ('atLeast' in must) return t('at least {n} in “{field}”', { n: must.atLeast, field: must.in });
  if ('date' in must) return t('“{date}” not after “{other}”', { date: must.date, other: must.notAfter });
  const other = 'nothingIn' in must ? must.nothingIn : must.somethingIn;
  const at = { list: other.list, tile: tileName(tiles, other.tile) };
  const parts = ['nothingIn' in must ? t('nothing in “{list}” in {tile}', at) : t('something in “{list}” in {tile}', at)];
  for (const [theirs, mine] of Object.entries(other.same ?? {})) parts.push(t('where “{theirs}” there is the same as “{mine}” here', { theirs, mine }));
  if (other.day !== undefined) parts.push(t('at the same time, {days}', { days: daysText(other) }));
  return [...parts, ...whereText(other)].join(', ');
}

/** Why a rule cannot be checked; `tile` is the tile's title, and `name` the list or field, where it is known. */
export function uncheckedText({ why, tile, name }: { why: FitWhyNot; tile: string; name?: string }): string {
  switch (why) {
    case 'tile':
      return t('The tile “{tile}” is not on your board any more, or no longer shared with you.', { tile });
    case 'version':
      return t('The tile “{tile}” keeps its data in another form now than when you said yes to the rule.', { tile });
    case 'list':
      return name ? t('The tile “{tile}” has no list “{name}” any more.', { tile, name }) : t('A list the rule reads is not in the tile “{tile}” any more.', { tile });
    case 'field':
      return name ? t('No entry in the tile “{tile}” has “{name}” any more.', { tile, name }) : t('A field the rule reads is in no entry of the tile “{tile}” any more.', { tile });
    case 'date':
      return name ? t('“{name}” in the tile “{tile}” holds no date that can be read.', { tile, name }) : t('The tile “{tile}” holds no date that can be read any more.', { tile });
    case 'long':
      return t('A list in the tile “{tile}” is too long to be checked: more than {n} entries.', { tile, n: FIT_LIST_MAX });
  }
}

/** What the last check found: one sentence, or with `every` one for the days without an entry, the entries and the days left out. */
export function resultTexts(result: FitResult, rule: FitRule, tiles: readonly FitTile[]): string[] {
  if (!result.can) return [uncheckedText({ why: result.why, tile: tiles.find((one) => one.tile === result.tile)?.title ?? result.tile, name: result.name })];
  const { looked, count, gaps, days: asked } = result;
  if (asked) {
    const { missing, left } = asked;
    const parts: string[] = [];
    if (missing > 0) parts.push(namedText(t('{n} day has no entry|{n} days have no entry', { n: missing }), gaps.filter((gap) => gap.missing)));
    if (count > missing) parts.push(namedText(t('{n} of {all} entries does not fit|{n} of {all} entries do not fit', { n: count - missing, all: looked - missing }), gaps.filter((gap) => !gap.missing)));
    if (asked.asked === 0) parts.push(t('None of these days is in this time.'));
    else if (count === 0) parts.push(t('{n} day with an entry, and it fits.|{n} days, each with an entry, and all fit.', { n: asked.asked }));
    if (left > 0) parts.push(t('{n} day is left out.|{n} days are left out.', { n: left }));
    return parts;
  }
  if (looked === 0) return [rule.each.day === undefined ? t('There is no entry to look at yet.') : t('There is no entry to look at in this time.')];
  if (count === 0) return [t('{n} entry, and it fits.|{n} entries, and all fit.', { n: looked })];
  return [namedText(t('{n} of {all} does not fit|{n} of {all} do not fit', { n: count, all: looked }), gaps)];
}

/** How many do not fit, and the first of them by their day, or by their name where they have none. */
function namedText(text: string, gaps: (FitResult & { can: true })['gaps']): string {
  const days = [...new Set(gaps.flatMap((gap) => (gap.day === null ? [] : [gap.day])))].map((day) => formatDate(Date.parse(`${day}T12:00:00Z`), { day: 'numeric', month: 'long', timeZone: 'UTC' }));
  const which = days.length > 0 ? days : gaps.map((gap) => gap.name).filter(Boolean);
  if (which.length === 0) return `${text}.`;
  return t('{text}: {which}', { text, which: `${which.slice(0, DAYS_NAMED).join(', ')}${which.length > DAYS_NAMED ? ' …' : ''}` });
}

/** What a result leaves open, though it was checked: entries left out, and two lists that never name the same. */
export function doubts(result: FitResult, rule: FitRule): string[] {
  if (!result.can) return [];
  const out: string[] = [];
  if (result.unread > 0) out.push(t('{n} entry could not be read and is left out.|{n} entries could not be read and are left out.', { n: result.unread }));
  const other = 'nothingIn' in rule.must ? rule.must.nothingIn : 'somethingIn' in rule.must ? rule.must.somethingIn : null;
  const same = Object.entries(other?.same ?? {})[0];
  if (result.alone && same) out.push(t('“{theirs}” and “{mine}” never hold the same. If one holds names and the other something else, this rule notices nothing.', { theirs: same[0], mine: same[1] }));
  return out;
}
