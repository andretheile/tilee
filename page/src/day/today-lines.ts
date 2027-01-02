// What Today says at a moment, and in which order: made from the board, what the person did there a moment ago, and the
// time.

import { t } from '../i18n/index.ts';
import { lineShows } from '../rules/now-lines.ts';
import type { BoardResponse, NowActor, NowLine } from '../server/index.ts';
import { dueRank } from '../shared/index.ts';
import { isHidden, withFinished, type TodayDone, type TodayHidden } from './today.ts';

/** One line of Today: where it comes from and what it says, as shown. */
export interface TodayLine {
  key: string;
  widget: string;
  text: string;
  /** Who placed it, when it was placed by someone other than the person. */
  by: string | null;
  /** A line the tile said itself; a placed entry has none. */
  said: NowLine | null;
  /** The person finished it a moment ago: it stays, struck through, while it can be undone. */
  finished: TodayDone['state'] | null;
  /** It can be taken back now. */
  undo: boolean;
  /** Until when "Tomorrow" puts it off; null where nothing of it is left to show then. */
  tomorrow: string | null;
  /** Overdue 0, due today 1, else 2 (dueRank). */
  rank: 0 | 1 | 2;
}

export interface LinesNow {
  /** The assistant's note, while it stands. */
  note: BoardResponse['nowNote'];
  every: readonly TodayLine[];
  /** Of what the tiles say, one line for each tile. */
  first: readonly TodayLine[];
  /** The last midnight that passed since the hub said until when "Tomorrow" puts a line off; empty for none. */
  passed: string;
}

/** The lines one after the other, those of one tile together at the place of its first; an entry that was placed stands for itself. */
export function byTile(lines: readonly TodayLine[]): { key: string; lines: TodayLine[] }[] {
  const tiles = new Map<string, TodayLine[]>();
  for (const line of lines) {
    const key = line.said ? `said:${line.widget}` : line.key;
    const of = tiles.get(key);
    if (of) of.push(line);
    else tiles.set(key, [line]);
  }
  return [...tiles].map(([key, of]) => ({ key, lines: of }));
}

/** Who put an entry into Today, when it was not the person. */
function byLabel(by: Exclude<NowActor, 'user'>): string {
  switch (by) {
    case 'assistant':
      return t('by the assistant');
    case 'builder':
      return t('by the builder');
    case 'routine':
      return t('by a routine');
    case 'script':
      return t('by a script');
  }
}

/** What the tiles on this board say, each with what the person did with it; nothing that is out by itself. */
const saidOn = (board: BoardResponse, done: readonly TodayDone[], hidden: TodayHidden | null) =>
  withFinished(board.nowLines, done)
    .map((line) => ({ line, finished: done.find((one) => one.line === line) ?? null }))
    .filter(({ line, finished }) => Object.hasOwn(board.widgets, line.widget) && !isHidden(hidden, line) && (finished !== null || (!line.dismissed && line.tick !== 'made')));

/** The moments at which Today says something else by itself. */
export function timesOf(board: BoardResponse, done: readonly TodayDone[], hidden: TodayHidden | null): number[] {
  const lines = saidOn(board, done, hidden).flatMap(({ line }) => [line.until, line.from, line.later, line.tomorrow]);
  return [board.nowNote?.until, ...board.board.now.map((entry) => entry.until), ...lines].map((at) => (at ? Date.parse(at) : NaN)).filter(Number.isFinite);
}

/** What Today says at `now`, on the day `today` (YYYY-MM-DD) of the person looking. The line hidden last is out already, though the hub does not know it while "Undo" stands. */
export function linesOf(board: BoardResponse, done: readonly TodayDone[], hidden: TodayHidden | null, now: number, today: string): LinesNow {
  const all = saidOn(board, done, hidden);
  const placed: TodayLine[] = board.board.now
    .filter((e) => (!e.until || !(Date.parse(e.until) <= now)) && !(hidden?.kind === 'placed' && hidden.widget === e.widget))
    .map((e, i) => ({ key: `placed:${e.widget}:${i}`, widget: e.widget, text: e.reason ?? '', by: e.by && e.by !== 'user' ? byLabel(e.by) : null, said: null, finished: null, undo: false, tomorrow: null, rank: 2 }));
  const said = all
    .filter(({ line, finished }) => finished !== null || lineShows(line, now))
    .map((one) => ({ ...one, rank: dueRank(one.line.due, today) }))
    // The longest overdue first; else the soonest to end.
    .sort((a, b) => a.rank - b.rank || (a.rank === 0 ? a.line.due!.localeCompare(b.line.due!) : 0) || Date.parse(a.line.until) - Date.parse(b.line.until))
    .map(
      ({ line, finished, rank }): TodayLine => ({
        key: `said:${line.widget}:${line.text}`,
        widget: line.widget,
        text: line.text,
        by: null,
        said: line,
        finished: finished?.state ?? null,
        undo: finished?.state === 'done' && finished.undo !== null,
        tomorrow: line.tomorrow && Date.parse(line.tomorrow) > now ? line.tomorrow : null,
        rank,
      }),
    );
  // Overdue, then due today, then the placed entries and the tiles' other lines.
  const inOrder = (lines: readonly TodayLine[]) => [...lines.filter((line) => line.rank < 2), ...placed, ...lines.filter((line) => line.rank === 2)];
  const note = board.nowNote;
  return {
    note: note && Date.parse(note.until) > now && !(hidden?.kind === 'note' && hidden.at === note.at) ? note : null,
    every: inOrder(said),
    first: inOrder(said.filter((line, i) => said.findIndex((other) => other.widget === line.widget) === i)),
    passed: all.reduce((last, { line }) => (line.tomorrow && line.tomorrow > last && Date.parse(line.tomorrow) <= now ? line.tomorrow : last), ''),
  };
}
