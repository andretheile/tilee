// What the tiles say in Today, as far as it changes how they stand on the board: which are due, and which stand open in a
// board that is a list.

import { useEffect, useMemo, useState } from 'react';
import { dayOf } from '../parts/calendar.ts';
import { useNowUntil, useToday } from '../parts/hooks.ts';
import { openEntries, saidNow, tilesDueToday, type LineAway } from './list.ts';
import type { BoardResponse } from '../server/index.ts';
import { entryKey, isFolder, parseWidgetRef, type PinnedEntry } from '../shared/index.ts';
import { lastEmpty } from '../tile/index.ts';

type Lines = BoardResponse['nowLines'];
const NO_LINES: Lines = [];

/** The time and the day, anew whenever one of these lines begins to count or ends. */
function useTimeOf(lines: Lines): { now: number; today: string } {
  const changes = lines.flatMap(({ until, from, later }) => [until, from, later]).map((at) => (at ? Date.parse(at) : NaN));
  const now = useNowUntil(changes.filter(Number.isFinite));
  return { now, today: dayOf(useToday()) };
}

/** How many tiles a look may colour for what is due today (looks.ts, `mosaic`). */
const DUE_TILES_MOST = 2;

/** The person's own tiles on the board that say something due today; none while `on` is false. */
export function useDueTiles(board: BoardResponse, away: readonly LineAway[], on: boolean): ReadonlySet<string> {
  const lines = on ? board.nowLines : NO_LINES;
  const { now, today } = useTimeOf(lines);
  const own = new Set(board.board.pinned.flatMap((entry) => (isFolder(entry) || parseWidgetRef(entry.widget) ? [] : [entry.widget])));
  return tilesDueToday(lines, away, own, now, today, DUE_TILES_MOST);
}

/** A board that is a list (looks.ts, `list`): its open entries by their keys, the tiles that are open so, and what each tile says now. */
export interface ListShown {
  open: readonly string[];
  tiles: ReadonlySet<string>;
  words: ReadonlyMap<string, { text: string }>;
}

interface ListOptions {
  on: boolean;
  /** The entries as they follow each other. */
  order: readonly PinnedEntry[];
  /** The folder whose page is open, or empty. */
  place: string;
  board: BoardResponse;
  linesAway: readonly LineAway[];
}

/**
 * Which entries of a list stand open, by what Today says: chosen when the list is first shown, at
 * midnight, and when the page goes out of sight or comes back; never while someone looks at it. Null
 * while `on` is false.
 */
export function useOpenInList({ on, order, place, board, linesAway }: ListOptions): ListShown | null {
  const lines = on ? board.nowLines : NO_LINES;
  const { now, today } = useTimeOf(lines);
  const [seen, setSeen] = useState(0);
  useEffect(() => {
    if (!on) return;
    const again = () => setSeen((n) => n + 1);
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [on]);
  const words = useMemo(() => saidNow(lines, linesAway, on ? board.board.now : [], now, today), [on, lines, board, linesAway, now, today]);
  const at = on ? `${place}:${today}:${seen}` : null;
  const choose = () => ({ at, open: at === null ? [] : openEntries(order, words, (entry) => !isFolder(entry) && (entry.collapsed ?? lastEmpty(board.user ?? '', entry.widget))) });
  const [chosen, setChosen] = useState(choose);
  if (chosen.at !== at) setChosen(choose());
  if (at === null) return null;
  const { open } = chosen;
  const shown = order.filter((entry) => open.includes(entryKey(entry)));
  return { open, words, tiles: new Set(shown.flatMap((entry) => (isFolder(entry) ? entry.subTiles.map(({ widget }) => widget) : [entry.widget]))) };
}
