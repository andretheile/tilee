// The lines the tiles say in Today, with those the person finished there a moment ago.

import { dueRank, type NowLine } from './shared/index.ts';

/** A line of Today the person just finished there, as it stood: it stays, struck through, for as long as it can be undone. */
export interface TodayDone {
  line: NowLine;
  /** Where it stood among the lines: the tile says it no more, and it keeps its place. */
  at: number;
  /** `sending` until the hub has it, then `done`; `back` once it is undone, until the board says the line again. */
  state: 'sending' | 'done' | 'undoing' | 'back';
  /** What undoes it; null when somebody else had just done it. */
  undo: string | null;
}

interface Said {
  widget: string;
  text: string;
}

/** Whether both are the line of one tile with one text: how the page names a line to the hub. */
export const sameSaid = (a: Said, b: Said): boolean => a.widget === b.widget && a.text === b.text;

/** The board's lines, with each finished one as it stood and where it stood, whatever its tile says since. */
export function withFinished(lines: readonly NowLine[], finished: readonly TodayDone[]): NowLine[] {
  const all = lines.map((line) => finished.find((one) => sameSaid(one.line, line))?.line ?? line);
  for (const { line, at } of [...finished].sort((a, b) => a.at - b.at)) if (!all.includes(line)) all.splice(at, 0, line);
  // A tile that says one thing twice says it once.
  return all.filter((line, i) => all.findIndex((other) => sameSaid(other, line)) === i);
}

/** Whether a line shows at `now`: its time has come and is not over, and nobody put it off or away. */
export const lineShows = (line: NowLine, now: number): boolean =>
  !line.dismissed && line.tick !== 'made' && (!line.from || Date.parse(line.from) <= now) && Date.parse(line.until) > now && !(line.later && Date.parse(line.later) > now);

/** The first `most` tiles of `among` that say something due on the day `today` (YYYY-MM-DD) and not finished yet, the soonest to end first. */
export function tilesDueToday(lines: readonly NowLine[], finished: readonly TodayDone[], among: ReadonlySet<string>, now: number, today: string, most: number): ReadonlySet<string> {
  const due = lines
    .filter((line) => among.has(line.widget) && dueRank(line.due, today) === 1 && lineShows(line, now) && !finished.some((one) => sameSaid(one.line, line)))
    .sort((a, b) => Date.parse(a.until) - Date.parse(b.until));
  return new Set([...new Set(due.map((line) => line.widget))].slice(0, most));
}
