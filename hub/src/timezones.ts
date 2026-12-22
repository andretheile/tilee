// Time zones of accounts, and the days and times of daily and monthly routines. Times are in the user's time
// zone; the wall clock itself, with its changes of daylight-saving time, is rules/wall-clock.ts.
//
// A daily routine runs when the wall clock in the user's zone shows its time. A missing time is
// moved forward by the length of the jump (02:30 becomes 03:30), as cron does; a time that comes
// twice counts once, at its first occurrence.

import { localTime, TIME_PATTERN, zonedTime } from '@tilee/rules/wall-clock';
import { ROUTINE_DAY_MAX, WEEKDAYS, type Weekday } from './shared/types.ts';

const NAME_PATTERN = /^[A-Za-z0-9_+\-/]{1,64}$/;

/** The canonical name of an IANA time zone (`europe/berlin` gives `Europe/Berlin`), or null when Intl does not know it. */
export function canonicalTimeZone(name: unknown): string | null {
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/**
 * The first instant after `after` at which the wall clock in `timeZone` shows `time` (HH:MM) on
 * one of `days` (every day when absent). Once per local day, also on a day when that time comes
 * twice.
 */
export function nextDaily(after: number, time: string, days: readonly Weekday[] | undefined, timeZone: string): number {
  const match = TIME_PATTERN.exec(time);
  if (!match) throw new Error(`not a time: ${time}`);
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const today = localTime(after, timeZone);
  for (let i = 0; i <= 8; i++) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + i));
    const weekday = WEEKDAYS[date.getUTCDay()] as Weekday;
    if (days && days.length > 0 && !days.includes(weekday)) continue;
    const at = zonedTime(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), hour, minute, timeZone);
    if (at > after) return at;
  }
  // Unreachable with at least one day: a week always has it.
  throw new Error('no day to run on');
}

/** The first instant after `after` at which the wall clock in `timeZone` shows `time` (HH:MM) on that `day` of a month, one that every month has. */
export function nextMonthly(after: number, day: number, time: string, timeZone: string): number {
  const match = TIME_PATTERN.exec(time);
  if (!match || !Number.isInteger(day) || day < 1 || day > ROUTINE_DAY_MAX) throw new Error(`not a day of every month and a time: ${day}, ${time}`);
  const today = localTime(after, timeZone);
  for (let i = 0; i <= 1; i++) {
    const at = zonedTime(today.year + Math.floor((today.month - 1 + i) / 12), ((today.month - 1 + i) % 12) + 1, day, Number(match[1]), Number(match[2]), timeZone);
    if (at > after) return at;
  }
  // Unreachable: the same day next month is still to come.
  throw new Error('no month to run in');
}
