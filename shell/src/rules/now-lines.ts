// The lines that tiles say in Today (`nowLines` of the board): what a tile may say there, which line is which, and
// whether one shows.

import { canBeSeen, itemChangeOf, type ItemChange } from './item-change.ts';

/**
 * A tile's own lines in Now (`board.setNow` in the tile base): what is current, in a short line
 * with a time window. At most NOW_LINES_MAX per tile, each of at most NOW_LINE_TEXT_MAX characters
 * of plain text, and neither end more than NOW_LINE_AHEAD_DAYS days ahead. A tile's next call
 * replaces its lines.
 */
const NOW_LINES_MAX = 3;
const NOW_LINE_TEXT_MAX = 80;
const NOW_LINE_AHEAD_DAYS = 30;
const NOW_LINE_AHEAD_MS = NOW_LINE_AHEAD_DAYS * 86_400_000;

/**
 * One line as a tile says it: `from` left out is "from now on". `due` is the day the line's matter is
 * due, for a line that has one: a day and no time, as the person's calendar has it, so that the page
 * tells by the person's own clock whether it is today or past (dueRank). It orders Today and shows nowhere.
 * `done` is the one small change to the tile's own data that finishes the line's matter
 * (rules/item-change.ts): with it, the line gets a tick in Today, and goes once the data says it is made.
 */
export interface NowLineInput {
  text: string;
  from?: string;
  until: string;
  due?: string;
  done?: ItemChange;
}

/** What the hub fills in for a line's `done`: the day of whoever presses. */
const NOW_LINE_WORDS = ['$today'] as const;

/** A line's `done` checked and in one form; or why it is refused. */
function lineDoneOf(value: unknown): { change: ItemChange } | { error: string } {
  const checked = itemChangeOf(value, NOW_LINE_WORDS);
  if ('error' in checked || canBeSeen(checked.change)) return checked;
  return { error: 'needs a value besides "$today", so that the board can tell when it is done' };
}

/**
 * Characters a line may not hold: control characters, and those that turn the direction of the
 * text or break it into lines, with which a line could seem to stand under another name.
 */
const NOW_LINE_FORBIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;

/** A day as `due` says it, one the calendar has. */
function isDueDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === value;
}

/** Where a line stands in Today by its `due`, on the day `today` (YYYY-MM-DD): overdue 0, due today 1, anything else 2. */
export function dueRank(due: string | undefined, today: string): 0 | 1 | 2 {
  return due === undefined || due > today ? 2 : due === today ? 1 : 0;
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;
/** A moment as a text with its time zone, on a day the calendar has: Date.parse takes 30 February for 2 March. */
function momentOf(value: unknown): number | null {
  if (typeof value !== 'string' || !ISO_TIME.test(value) || !isDueDay(value.slice(0, 10))) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
}

/**
 * A tile's lines checked and in one form (trimmed text, times as `toISOString`), with the lines
 * whose time is over left out; or why they are refused, for the tile's author, in English. `now`
 * is the clock the 30 days count from; `graceMs` allows for a browser's clock that runs ahead.
 * The page checks with this, and the hub as crates/day/src/said.rs does; docs/test-vectors/today.json has the
 * cases for both.
 */
export function nowLinesOf(value: unknown, now: number, graceMs = 0): { lines: NowLineInput[] } | { error: string } {
  if (!Array.isArray(value)) return { error: 'lines are a list of { text, from, until }; an empty list clears them' };
  if (value.length > NOW_LINES_MAX) return { error: `a tile says at most ${NOW_LINES_MAX} lines` };
  const latest = now + NOW_LINE_AHEAD_MS + graceMs;
  const lines: NowLineInput[] = [];
  for (const [index, line] of value.entries()) {
    const which = `line ${index + 1}`;
    if (typeof line !== 'object' || line === null || Array.isArray(line)) return { error: `${which} is not { text, from, until }` };
    const { text, from, until, due, done } = line as Record<string, unknown>;
    if (typeof text !== 'string' || text.trim() === '') return { error: `${which}: text is required` };
    const trimmed = text.trim();
    if (Array.from(trimmed).length > NOW_LINE_TEXT_MAX) return { error: `${which}: text may have at most ${NOW_LINE_TEXT_MAX} characters` };
    if (NOW_LINE_FORBIDDEN.test(trimmed)) return { error: `${which}: text is one line of plain text, without control characters or direction marks` };
    const end = momentOf(until);
    if (end === null) return { error: `${which}: until is required, a date and time such as 2026-12-24T00:00:00Z` };
    const start = from === undefined ? null : momentOf(from);
    if (from !== undefined && start === null) return { error: `${which}: from must be a date and time such as 2026-12-23T00:00:00Z, or left out for "from now on"` };
    if (start !== null && start >= end) return { error: `${which}: from must be before until` };
    if (end > latest) return { error: `${which}: until may be at most ${NOW_LINE_AHEAD_DAYS} days ahead; the tile says the line again when it is shown later` };
    if (due !== undefined && !isDueDay(due)) return { error: `${which}: due must be a day such as 2026-12-24, or left out` };
    const finish = done === undefined ? null : lineDoneOf(done);
    if (finish && 'error' in finish) return { error: `${which}: done ${finish.error}` };
    if (end <= now) continue;
    lines.push({
      text: trimmed,
      ...(start === null ? {} : { from: new Date(start).toISOString() }),
      until: new Date(end).toISOString(),
      ...(due === undefined ? {} : { due }),
      ...(finish === null ? {} : { done: finish.change }),
    });
  }
  return { lines };
}

/** How the page names a line to the hub: whose it is and what it says. */
export interface LineName {
  widget: string;
  text: string;
}

/** Whether both are the line of one tile with one text. */
export const sameLine = (a: LineName, b: LineName): boolean => a.widget === b.widget && a.text === b.text;

/** What says when a line shows: its own time, that its matter is finished, and what the person did with it. */
interface LineTimes {
  from?: string;
  until: string;
  tick?: 'open' | 'made';
  dismissed?: true;
  later?: string;
}

/** Whether a line shows at `now`: its time has come and is not over, and nobody put it off or away. */
export const lineShows = (line: LineTimes, now: number): boolean =>
  !line.dismissed && line.tick !== 'made' && (!line.from || Date.parse(line.from) <= now) && Date.parse(line.until) > now && !(line.later && Date.parse(line.later) > now);
