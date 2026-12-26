// Where everything on the grid shows: Today, where a look has it in the grid, the entries around it, and what stays free. A
// board that is a list has its entries in a column of lines and one of open tiles.

import { useCallback, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { besideDay, openPlaces, wholeRows, type Rect } from './layout.ts';
import { openRows } from './list.ts';
import { entryKey, GRID_COLUMNS, GRID_GAP, GRID_ROW_HEIGHT, type PinnedEntry } from '../shared/index.ts';
import { dayPlaces, stackedPlaces, type GridLength } from './stack.ts';

/** From this width on, a look's day is as wide as its `dayColumns`, and a list has its open tiles beside it; below, the day is as wide as the grid and the open tiles stand before the lines. */
const DAY_BESIDE = '(min-width: 1000px)';

function subscribeBeside(onChange: () => void): () => void {
  const media = window.matchMedia(DAY_BESIDE);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

/** The fewest rows the day has as a tile, also with nothing to say. */
const DAY_ROWS_LEAST = 2;

/** Today as a tile of the grid (looks.ts, `dayColumns`): where it stands, and whom it tells how many rows it needs. */
export interface DayInGrid {
  columns: number;
  style: CSSProperties;
  onRows: (rows: number) => void;
}

interface ListPlace {
  open: boolean;
  /** Its turn: the open entries first, then the lines. */
  at: number;
  style: CSSProperties;
}

/** Where the entries of a list stand (looks.ts, `list`): one row a line, under `above` rows of the day, and the open ones in the column beside. */
function listPlaces(column: readonly PinnedEntry[], open: readonly string[], beside: boolean, above: number): Map<PinnedEntry, ListPlace> {
  const places = new Map<PinnedEntry, ListPlace>();
  const put = (entry: PinnedEntry, isOpen: boolean, row: number, rows: number) =>
    places.set(entry, { open: isOpen, at: places.size, style: beside ? { gridColumn: isOpen ? 2 : 1, gridRow: `${row} / span ${rows}` } : {} });
  const shown = open.map((key) => column.find((entry) => entryKey(entry) === key)).filter((entry) => entry !== undefined);
  let row = 1;
  for (const entry of new Set(shown)) {
    const rows = openRows(entry.h * GRID_ROW_HEIGHT + (entry.h - 1) * GRID_GAP);
    put(entry, true, row, rows);
    row += rows;
  }
  let line = above + 1;
  for (const entry of column) if (!places.has(entry)) put(entry, false, line++, 1);
  return places;
}

/** A length on the wide grid (stackedPlaces) in the grid's own measures, as CSS. */
function gridLength({ rows, gaps, bars }: GridLength): string {
  return `calc(${rows} * var(--row) + ${gaps} * var(--grid-gap) + ${bars} * var(--bar-row))`;
}

interface Options {
  entries: readonly PinnedEntry[];
  /** They stand in one column. */
  narrow: boolean;
  /** In one column, the entries as they follow each other there. */
  column: readonly PinnedEntry[];
  /** The columns of Today, as the grid's first tile; null where it is none. */
  dayColumns: number | null;
  /** Today's order of the board, in which the entries are laid out anew; null for the person's own places. */
  dayKeys: readonly string[] | null;
  /** The entries of a list that stand open; null for a grid. */
  open: readonly string[] | null;
  /** A wall of tiles (looks.ts, `mosaic`). */
  mosaic: boolean;
  arranging: boolean;
  isCollapsed: (entry: PinnedEntry) => boolean;
}

export interface GridPlaces {
  day: DayInGrid | null;
  /** The entries in their order, each at its place. */
  placed: readonly Rect[];
  /** Each entry's top and height, while they follow from the collapsed tiles above it; null while the grid's own rows give them. */
  stacked: readonly CSSProperties[] | null;
  /** The places of a list; null for a grid. */
  inList: ReadonlyMap<PinnedEntry, ListPlace> | null;
  /** The places that stay free, where the look draws something there. */
  free: readonly Rect[];
}

export function useGridPlaces({ entries, narrow, column, dayColumns, dayKeys, open, mosaic, arranging, isCollapsed }: Options): GridPlaces {
  const beside = useSyncExternalStore(subscribeBeside, () => window.matchMedia(DAY_BESIDE).matches);
  const [dayRows, setDayRows] = useState(DAY_ROWS_LEAST);
  const onRows = useCallback((rows: number) => setDayRows(Math.max(DAY_ROWS_LEAST, rows)), []);

  // The day's rectangle at the top left, where the look has it in the grid.
  const rect: Rect | null = dayColumns !== null && !narrow ? { x: 0, y: 0, w: beside ? dayColumns : GRID_COLUMNS, h: dayRows } : null;
  const day = (): DayInGrid | null => {
    if (dayColumns === null) return null;
    if (rect) return { columns: rect.w, style: { gridColumn: `1 / span ${rect.w}`, gridRow: `1 / span ${rect.h}` }, onRows };
    return { columns: open ? dayColumns : GRID_COLUMNS, style: open && beside ? { gridColumn: 1, gridRow: `1 / span ${dayRows}` } : {}, onRows };
  };

  // On the wide grid in today's order the entries are laid out anew in it, a collapsed tile one row high.
  const anew = dayKeys !== null && !arranging && !narrow;
  const besides = anew ? dayPlaces(entries, dayKeys, isCollapsed, rect) : rect ? besideDay(entries, rect) : entries;
  // While a tile is collapsed, every entry's top on the wide grid is where the entries above it end
  // (stackedPlaces), in the grid's measures: a bar is followed one gap below by what stood under it; in
  // today's order no free row is kept, as nobody left one. Only the cells' styles change, so no frame
  // reloads. On a phone the column closes up by itself.
  const tops =
    !narrow && besides.some(isCollapsed)
      ? stackedPlaces<Rect & Partial<PinnedEntry>>(rect ? [rect, ...besides] : besides, (entry) => entry !== rect && isCollapsed(entry as PinnedEntry), anew ? 'closed' : 'kept').slice(rect ? 1 : 0)
      : null;
  // A wall (looks.ts, `mosaic`) has no half rows: there a collapsed tile takes a whole one.
  const placed = mosaic && tops ? besides.map((entry, order) => ({ ...entry, y: wholeRows(tops[order]!), h: isCollapsed(entry) ? 1 : entry.h })) : besides;
  return {
    day: day(),
    placed,
    stacked: mosaic || !tops ? null : tops.map(({ top, height }) => ({ '--top': `max(${top.map(gridLength).join(', ')})`, '--height': gridLength(height) }) as CSSProperties),
    // The open entries come first, then the lines; both columns count their rows of one line.
    inList: open && listPlaces(column, open, beside, beside && dayColumns !== null ? dayRows : 0),
    // Its free places hold a piece of the pattern; one a tile would not fit into stays plain.
    free: mosaic && !arranging && !narrow ? openPlaces(rect ? [rect, ...placed] : placed) : [],
  };
}
