// The board as a list (looks.ts, `list`): which of its tiles stand open beside the lines, and what the
// page says on a line whose tile has no form of one line. A tile is open or a line by CSS alone, so
// that no frame reloads when that changes (board/Grid.tsx).

import type { NowLine, NowOnBoard } from '../server/index.ts';
import { dueRank, entryKey, isFolder, type PinnedEntry } from '../shared/index.ts';
import { lineShows, sameLine, type LineName } from '../rules/now-lines.ts';

/** At most this many tiles stand open. */
const OPEN_MOST = 4;
/** Where the day is about fewer, the first of the list are open besides, so that there is something to look at beside it. */
const OPEN_LEAST = 2;

/** A line of the list, and one row beside it, in pixels at the normal text size. */
const LIST_ROW = 54;
/** An open tile has more height than on the grid: its text is larger. */
const TALLER = 1.2;

/** How many rows of the list an open tile takes that is `height` pixels high on the grid. */
export const openRows = (height: number): number => Math.ceil((height * TALLER) / LIST_ROW);

const widgetsOf = (entry: PinnedEntry): string[] => (isFolder(entry) ? entry.subTiles.map((tile) => tile.widget) : [entry.widget]);

/** A line the person hid or finished in Today a moment ago, which the board still holds. */
export interface LineAway {
  line: LineName;
}

/** What Today says now, by the tile that says it: how pressing it is (dueRank), and the most pressing words. */
export function saidNow(lines: readonly NowLine[], away: readonly LineAway[], placed: readonly NowOnBoard[], now: number, today: string): Map<string, { rank: number; text: string }> {
  const said = new Map<string, { rank: number; text: string }>();
  const say = (widget: string, rank: number, text: string) => {
    const known = said.get(widget);
    if (!known || rank < known.rank) said.set(widget, { rank, text });
  };
  for (const line of lines) if (lineShows(line, now) && !away.some((one) => sameLine(one.line, line))) say(line.widget, dueRank(line.due, today), line.text);
  for (const entry of placed) if (Date.parse(entry.until) > now) say(entry.widget, 2, entry.reason ?? '');
  return said;
}

/**
 * The entries that stand open, by their keys and in their order: first those that say something overdue,
 * then something due today, four at most; where those are fewer than two, the ones that say anything
 * else in Today, then the first of the list. `order` is the list's; `shut` says which are not opened for
 * that: collapsed by the person, or with nothing to show. A folder is open for any of its tiles.
 */
export function openEntries(order: readonly PinnedEntry[], said: ReadonlyMap<string, { rank: number }>, shut: (entry: PinnedEntry) => boolean): string[] {
  const ranked = order.map((entry, at) => ({ key: entryKey(entry), at, shut: shut(entry), rank: Math.min(3, ...widgetsOf(entry).map((widget) => said.get(widget)?.rank ?? 3)) })).sort((a, b) => a.rank - b.rank || a.at - b.at);
  const open = ranked.filter((entry) => entry.rank < 2).slice(0, OPEN_MOST);
  const more = ranked.filter((entry) => entry.rank >= 2 && !entry.shut).slice(0, Math.max(0, OPEN_LEAST - open.length));
  return [...open, ...more].map((entry) => entry.key);
}

/** The first `most` tiles of `among` that say something due on the day `today` (YYYY-MM-DD) and that nobody just put away, the soonest to end first. */
export function tilesDueToday(lines: readonly NowLine[], away: readonly LineAway[], among: ReadonlySet<string>, now: number, today: string, most: number): ReadonlySet<string> {
  const due = lines
    .filter((line) => among.has(line.widget) && dueRank(line.due, today) === 1 && lineShows(line, now) && !away.some((one) => sameLine(one.line, line)))
    .sort((a, b) => Date.parse(a.until) - Date.parse(b.until));
  return new Set([...new Set(due.map((line) => line.widget))].slice(0, most));
}
