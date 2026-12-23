// The times of a question (asks.ts), each on somebody's own clock: when whoever has not answered is
// reminded, and what an assistant means by "until Friday".

import { localTime, zonedTime } from '@tilee/rules/wall-clock';

const HOUR_MS = 60 * 60_000;
/** Nobody is reminded before the first hour of the day, nor from the last one on, by their own clock. */
const DAY_FROM = 8;
const DAY_TO = 21;
/** The reminder of a question without a time comes the next day at this hour; of one with a time not sooner than so long after it. */
const NEXT_DAY_AT = 18;
const SOONEST_MS = 3 * HOUR_MS;

/** An hour of the day that is `days` after the one `ms` lies in, on the clock of `zone`. */
function hourOf(ms: number, days: number, hour: number, zone: string): number {
  const { year, month, day } = localTime(ms, zone);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return zonedTime(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), hour, 0, zone);
}

/** The moment itself where somebody may be reminded then, else when their next day begins. */
export function inDaytime(ms: number, zone: string): number {
  const { hour } = localTime(ms, zone);
  if (hour >= DAY_FROM && hour < DAY_TO) return ms;
  return hourOf(ms, hour < DAY_FROM ? 0 : 1, DAY_FROM, zone);
}

/**
 * When somebody in `zone` who was asked at `asked` is reminded, once: halfway to the end of a question that
 * has one, else the next day in the early evening. Null when the question is over before that.
 */
export function remindAt(asked: number, until: number | null, zone: string): number | null {
  const at = inDaytime(until === null ? hourOf(asked, 1, NEXT_DAY_AT, zone) : Math.max(asked + (until - asked) / 2, asked + SOONEST_MS), zone);
  return until !== null && at >= until ? null : at;
}

const WALL = /^(\d{4})-(\d\d)-(\d\d)(?:[T ]([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?)?$/;

/**
 * The instant a run's `until` means: a day (its end) or a day and a time on the clock of `zone`, or a time
 * that names its own zone. Null when it is none of these, or a day no calendar has.
 */
export function untilOf(text: string, zone: string): number | null {
  const wall = WALL.exec(text.trim());
  if (!wall) {
    if (!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:?\d\d)$/.test(text.trim())) return null;
    const time = Date.parse(text.trim());
    return Number.isFinite(time) ? time : null;
  }
  const [year, month, day] = [Number(wall[1]), Number(wall[2]), Number(wall[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return zonedTime(year, month, day, Number(wall[4] ?? 23), Number(wall[5] ?? 59), zone);
}
