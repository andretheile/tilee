// Wall-clock times in IANA time zones, with Intl only: what the hub's routines and the refresh
// windows of the hub and the runner reckon with alike (@tilee/rules).
//
// Around a change of daylight-saving time a wall time can be missing (the clocks jump from 02:00 to
// 03:00, so 02:30 does not exist) or happen twice (03:00 back to 02:00, so 02:30 comes twice). A
// missing time is moved forward by the length of the jump (02:30 becomes 03:30), as cron does; a
// time that comes twice counts at its first occurrence.

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** A time of day, HH:MM. */
export const TIME_PATTERN = /^([01][0-9]|2[0-3]):([0-5][0-9])$/;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timeZone, format);
  }
  return format;
}

export interface LocalTime {
  year: number;
  /** 1 to 12. */
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** What the wall clock in `timeZone` shows at the instant `ms`. */
export function localTime(ms: number, timeZone: string): LocalTime {
  const out: LocalTime = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 };
  for (const part of formatter(timeZone).formatToParts(ms)) {
    if (part.type in out) out[part.type as keyof LocalTime] = Number(part.value);
  }
  return out;
}

/** The zone's offset from UTC at the instant `ms`, in milliseconds (east positive). */
export function offsetAt(ms: number, timeZone: string): number {
  const base = Math.floor(ms / 1000) * 1000;
  const t = localTime(base, timeZone);
  return Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second) - base;
}

/**
 * The instant at which the wall clock in `timeZone` shows the given date and time. A time that
 * happens twice gives its first occurrence; a time that does not exist gives the instant the same
 * distance after the jump (02:30 on the day the clocks go from 02:00 to 03:00 gives 03:30).
 */
export function zonedTime(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  // The real instant is within a day of `wall`; the offsets around it are the candidates. No zone
  // changes its offset twice within four days.
  const offsets = [...new Set([offsetAt(wall - 2 * DAY_MS, timeZone), offsetAt(wall, timeZone), offsetAt(wall + 2 * DAY_MS, timeZone)])];
  const shows = (instant: number): boolean => {
    const t = localTime(instant, timeZone);
    return t.year === year && t.month === month && t.day === day && t.hour === hour && t.minute === minute;
  };
  const matches = offsets.map((offset) => wall - offset).filter(shows);
  if (matches.length > 0) return Math.min(...matches);
  // In a gap. Clocks jump forward when the offset grows, so the smaller offset is the one before
  // the jump, and the wall time read with it lands after the jump by as much as it was into it.
  return wall - Math.min(...offsets);
}

/** The date in `timeZone` at the instant `ms`, as YYYY-MM-DD. */
export function localDate(ms: number, timeZone: string): string {
  const t = localTime(ms, timeZone);
  return `${String(t.year).padStart(4, '0')}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}`;
}
