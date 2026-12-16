// A tile's refresh window: hours of the day in which its refresh script runs every few minutes,
// for something that arrives once a day at a minute nobody knows (last night's sleep from a watch,
// a delivery note). The hub and the runner both import this one file (@tilee/rules), so that they
// read a window, bound it and place it in time alike; bin/board checks it with the same words.
//
//   "refresh": { "command": "./refresh.mjs", "every": "6h",
//                "window": { "from": "05:00", "until": "10:00", "every": "5m" } }
//
// - `from` and `until` are wall-clock times (HH:MM) in the account's time zone, as a routine's daily
//   times are, `until` later than `from` on the same day. On the day the clocks change, a time that
//   does not exist moves forward by the jump and one that comes twice counts at its first occurrence
//   (wall-clock.ts): a window across the change is an hour shorter or longer that day.
// - Inside the window the script runs at the window's `every`; outside it, at the refresh's own.
// - It runs also while the workspace sleeps: the hub wakes it for the window and keeps it awake
//   through it. `whileAsleep` speaks of the rest of the day only.
// - The script ends the window for the day (`bin/board window end`): what it waited for came. From
//   then on the refresh's own `every` holds, until the window of the next day.
//
// The bounds, because every workspace of a server may have such tiles and stays awake through
// their windows: the window's `every` from 5 to 15 minutes (beyond that a wake per run costs less
// than staying awake, which is what `whileAsleep` does), at most 6 hours a window, and at most 8
// hours of the day for the windows of one workspace together. A window beyond that is not used,
// in the order of the tiles' names.

import { localTime, TIME_PATTERN, zonedTime } from './wall-clock.ts';

export interface RefreshWindow {
  from: string;
  until: string;
  every: string;
}

export const WINDOW_EVERY_MIN_MINUTES = 5;
export const WINDOW_EVERY_MAX_MINUTES = 15;
export const WINDOW_LONGEST_HOURS = 6;
export const WINDOW_WORKSPACE_HOURS = 8;

const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;
const EVERY_PATTERN = /^([1-9][0-9]?)m$/;
const EXAMPLE = '{ "from": "05:00", "until": "10:00", "every": "5m" }';

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The minute of the day of an HH:MM, which must be one. */
function minuteOf(time: string): number {
  const match = TIME_PATTERN.exec(time)!;
  return Number(match[1]) * 60 + Number(match[2]);
}

const hours = (minutes: number): string => `${Math.floor(minutes / 60)}${minutes % 60 ? `:${String(minutes % 60).padStart(2, '0')}` : ''} hours`;

/**
 * `refresh.window` of a widget.json, checked; `everyMs` is the refresh's own `every`, or null when that
 * is not one. The problem says what to write instead.
 */
export function readWindow(raw: unknown, everyMs: number | null): { window: RefreshWindow } | { problem: string } {
  if (!isObject(raw)) return { problem: `"refresh.window" is ${EXAMPLE}: the hours of the day, in the account's time zone, in which the script runs every few minutes` };
  for (const key of Object.keys(raw)) {
    if (key !== 'from' && key !== 'until' && key !== 'every') return { problem: `"refresh.window" has only "from", "until" and "every", such as ${EXAMPLE}: remove "${key.slice(0, 40)}"` };
  }
  for (const key of ['from', 'until'] as const) {
    if (typeof raw[key] !== 'string' || !TIME_PATTERN.test(raw[key])) return { problem: `"refresh.window.${key}" is a time of day in 24 hours, such as "${key === 'from' ? '05:00' : '10:00'}"` };
  }
  const from = minuteOf(raw.from as string);
  const until = minuteOf(raw.until as string);
  if (until <= from) return { problem: '"refresh.window.until" is later than "from" on the same day, such as "from": "05:00", "until": "10:00": a window does not run past midnight' };
  if (until - from > WINDOW_LONGEST_HOURS * 60) {
    return { problem: `"refresh.window" is ${hours(until - from)} long; a window is at most ${WINDOW_LONGEST_HOURS} hours, since the workspace stays awake through it: choose the hours in which what the script waits for comes` };
  }
  const every = typeof raw.every === 'string' ? EVERY_PATTERN.exec(raw.every) : null;
  const minutes = every ? Number(every[1]) : NaN;
  if (!(minutes >= WINDOW_EVERY_MIN_MINUTES && minutes <= WINDOW_EVERY_MAX_MINUTES)) {
    return { problem: `"refresh.window.every" is a number of minutes from "${WINDOW_EVERY_MIN_MINUTES}m" to "${WINDOW_EVERY_MAX_MINUTES}m", such as "5m"; for a script that runs less often, leave the window out and use "every" (with "whileAsleep": true if it must run while the workspace sleeps)` };
  }
  if (everyMs !== null && everyMs <= minutes * MINUTE_MS) return { problem: '"refresh.window.every" is shorter than "refresh.every", which holds outside the window, such as "every": "6h" with a window "every": "5m"' };
  return { window: { from: raw.from as string, until: raw.until as string, every: raw.every as string } };
}

/** The window's own interval, in milliseconds. */
export function windowEveryMs(window: RefreshWindow): number {
  return Number(EVERY_PATTERN.exec(window.every)![1]) * MINUTE_MS;
}

/**
 * The windows of one workspace that are not used, by the name of their widget, each with why: the
 * windows together cover at most 8 hours of the day, counted in the order of the names (as code
 * units sort them), so that the hub and the runner leave out the same.
 */
export function windowsOverLimit(windows: ReadonlyArray<{ name: string; window: RefreshWindow }>): Map<string, string> {
  const covered = new Uint8Array(DAY_MINUTES);
  let total = 0;
  const refused = new Map<string, string>();
  const used: string[] = [];
  for (const { name, window } of [...windows].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const from = minuteOf(window.from);
    const until = minuteOf(window.until);
    let added = 0;
    for (let m = from; m < until; m++) if (!covered[m]) added++;
    if (total + added > WINDOW_WORKSPACE_HOURS * 60) {
      refused.set(name, `its "refresh.window" is not used: the refresh windows of a workspace cover at most ${WINDOW_WORKSPACE_HOURS} hours of the day together, and those of ${used.map((n) => `"${n}"`).join(', ')} cover ${hours(total)}; shorten a window, let windows overlap, or leave one out`);
      continue;
    }
    for (let m = from; m < until; m++) covered[m] = 1;
    total += added;
    used.push(name);
  }
  return refused;
}

/** The window on the local day (in `timeZone`) of the instant `at`: when it opens and when it closes. */
export function windowOn(at: number, window: RefreshWindow, timeZone: string): { start: number; end: number } {
  const day = localTime(at, timeZone);
  const on = (time: string) => {
    const minute = minuteOf(time);
    return zonedTime(day.year, day.month, day.day, Math.floor(minute / 60), minute % 60, timeZone);
  };
  return { start: on(window.from), end: on(window.until) };
}

/** Whether the window is open at `at`: within today's hours, and not ended since it opened (`endedAt`, the script's `bin/board window end`). */
export function windowOpen(at: number, window: RefreshWindow, timeZone: string, endedAt: number | null): boolean {
  const { start, end } = windowOn(at, window, timeZone);
  return start <= at && at < end && !(endedAt !== null && endedAt >= start);
}

/** The first opening of the window after `after`. */
export function nextWindowStart(after: number, window: RefreshWindow, timeZone: string): number {
  const today = localTime(after, timeZone);
  const minute = minuteOf(window.from);
  for (let i = 0; i <= 2; i++) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + i));
    const at = zonedTime(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), Math.floor(minute / 60), minute % 60, timeZone);
    if (at > after) return at;
  }
  // Unreachable: tomorrow's opening is always after now.
  throw new Error('no window ahead');
}

/**
 * When a script that last started at `last` runs next: inside an open window at the window's
 * interval while that falls before its end, otherwise at its own `everyMs`, but never later than
 * the next opening of its window.
 */
export function nextRefresh(last: number, everyMs: number, window: RefreshWindow | undefined, timeZone: string, endedAt: number | null): number {
  if (!window) return last + everyMs;
  if (windowOpen(last, window, timeZone, endedAt)) {
    const next = last + windowEveryMs(window);
    if (next < windowOn(last, window, timeZone).end) return next;
  }
  return Math.min(last + everyMs, nextWindowStart(last, window, timeZone));
}
