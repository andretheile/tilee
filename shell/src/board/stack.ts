// Where the entries of the wide grid stand when they are worked out anew: moved up until they meet what is above them, in
// the day's order, or while some of them are collapsed to their bars.

import { entryKey, GRID_COLUMNS, isFolder, phoneOrder, type PinnedEntry, type PinnedTile } from '../shared/index.ts';

/**
 * Tiles put into the grid from the top, one after another, each as far up as it goes: the height of
 * each of the 12 columns is all it needs, because each tile is put below what was placed in its
 * columns before it, so that no two ever overlap, whatever the input. Valid input never overlaps, so
 * where a tile is put is where moving it up one row at a time would stop. The tile's columns are
 * kept inside the grid and it is at least 1 by 1.
 */
function stackFromTop() {
  const heights = new Array<number>(GRID_COLUMNS).fill(0);
  const top = (x: number, w: number): number => {
    let y = 0;
    for (let column = x; column < x + w; column++) y = Math.max(y, heights[column] ?? 0);
    return y;
  };
  const put = (x: number, w: number, h: number, y: number): void => {
    for (let column = x; column < x + w; column++) heights[column] = y + h;
  };
  /** The highest place a tile `w` columns wide fits on top of what is there, the leftmost at a tie. */
  const highest = (w: number): { x: number; y: number } => {
    let best = { x: 0, y: Number.POSITIVE_INFINITY };
    for (let x = 0; x + w <= GRID_COLUMNS; x++) {
      const y = top(x, w);
      if (y < best.y) best = { x, y };
    }
    return best;
  };
  /** Where the tile goes, with its columns and height as the grid takes them, and it is put there. */
  const moveUp = (entry: { x: number; w: number; h: number }): { x: number; y: number; w: number; h: number } => {
    const x = Math.min(Math.max(entry.x, 0), GRID_COLUMNS - 1);
    const w = Math.min(Math.max(entry.w, 1), GRID_COLUMNS - x);
    const h = Math.max(entry.h, 1);
    const y = top(x, w);
    put(x, w, h, y);
    return { x, y, w, h };
  };
  return { highest, put, moveUp };
}

/** The entries from the top, row by row, as a person reads the grid: their indexes. */
export const fromTop = (layout: readonly { x: number; y: number }[]): number[] => layout.map((_, index) => index).sort((a, b) => layout[a]!.y - layout[b]!.y || layout[a]!.x - layout[b]!.x);

/**
 * The layout stacked from the top in `order` (the entries' indexes): each goes up until it meets the
 * grid's top or one that came before it. Only `y` changes: each entry keeps its columns, its size and
 * every other field (a folder's tiles and name), and the list keeps its order. An entry that does not
 * move is the same object, and so is a layout in which none does.
 */
export function stackInOrder<T extends { x: number; y: number; w: number; h: number }>(layout: readonly T[], order: readonly number[]): T[] {
  const stack = stackFromTop();
  const moved = new Map<number, T>();
  for (const index of order) {
    const entry = layout[index]!;
    const { y } = stack.moveUp(entry);
    if (y !== entry.y) moved.set(index, { ...entry, y });
  }
  return moved.size === 0 ? (layout as T[]) : layout.map((entry, index) => moved.get(index) ?? entry);
}

/** The layout with every entry moved up as far as it goes without overlapping another, from the top: a board has no gaps. */
export const closeGaps = <T extends { x: number; y: number; w: number; h: number }>(layout: readonly T[]): T[] => stackInOrder(layout, fromTop(layout));

/** The entries beside and below `day`, the rectangle the day takes at the top left in a look that has it there. Only for showing. */
export const besideDay = <T extends { x: number; y: number; w: number; h: number }>(layout: readonly T[], day: { x: number; y: number; w: number; h: number }): T[] =>
  closeGaps([day, ...layout]).slice(1) as T[];

/** The same as closeGaps for a board and the tiles of each of its folders. */
export function withoutGaps<T extends PinnedEntry>(layout: readonly T[]): T[] {
  let same = true;
  const inside = layout.map((entry) => {
    if (!isFolder(entry)) return entry;
    const subTiles = closeGaps(entry.subTiles);
    if (subTiles === entry.subTiles) return entry;
    same = false;
    return { ...entry, subTiles };
  });
  return closeGaps(same ? layout : inside);
}

/**
 * The owner's order with only the tiles in `keep`, moved up: each tile, from the top, goes as far
 * up as it can without overlapping the ones above it (stackFromTop). Visible widgets that the order
 * leaves out follow below it, at their own size, each in the lowest place on top of what is there,
 * leftmost first. With `sorted` the order is taken as it is given (boardOrderForPage's); without, it
 * is sorted by row, then column, first. Five fields each.
 */
export function compactLayout(
  order: readonly PinnedTile[],
  keep: ReadonlySet<string>,
  extra: readonly { widget: string; w: number; h: number }[] = [],
  sorted = false,
): PinnedTile[] {
  const { highest, put, moveUp } = stackFromTop();
  const place = (widget: string, x: number, w: number, h: number, y: number): PinnedTile => {
    put(x, w, h, y);
    return { widget, x, y, w, h };
  };
  const placed: PinnedTile[] = [];
  const kept = order.filter((e) => keep.has(e.widget));
  if (!sorted) kept.sort((a, b) => a.y - b.y || a.x - b.x);
  for (const entry of kept) placed.push({ widget: entry.widget, ...moveUp(entry) });
  for (const item of extra) {
    const w = Math.min(Math.max(item.w, 1), GRID_COLUMNS);
    const { x, y } = highest(w);
    placed.push(place(item.widget, x, w, Math.max(item.h, 1), y));
  }
  return placed;
}

/**
 * The board's entries in the day's order (`BoardResponse.arranged`): those its keys name, in its
 * order, then the entries it does not name (pinned since it was sent) in the person's own order
 * (phoneOrder). A key of no entry is passed over. Folders are one entry each; their tiles stay as
 * they are. Only for showing: the entries themselves are not changed.
 */
export function dayOrder<T extends PinnedEntry>(entries: readonly T[], order: readonly string[]): T[] {
  const own = phoneOrder(entries);
  const byKey = new Map<string, T>();
  for (const entry of own) if (!byKey.has(entryKey(entry))) byKey.set(entryKey(entry), entry);
  const first: T[] = [];
  for (const key of order) {
    const entry = byKey.get(key);
    if (entry && !first.includes(entry)) first.push(entry);
  }
  return [...first, ...own.filter((entry) => !first.includes(entry))];
}

/**
 * Where the entries of a wide grid are drawn while the board stands in the day's order: laid out anew
 * from the top left in that order (dayOrder), each at its own size in the highest place its width fits,
 * the leftmost at a tie (compactLayout's rule for what it puts below). Folders are one entry each. Only
 * for drawing: the result is in the entries' own order with the places drawn, the entries are not
 * changed, and an entry drawn where it is at its size is the same object. A collapsed tile (`collapsed`
 * says which) is packed one row high and comes back with `h` 1, so that no room stays free for its
 * page; stackedPlaces then draws it at its bar's height and pulls up what stands below it. `taken` is
 * a rectangle at the top that something else has (a look's `dayColumns`).
 */
export function dayPlaces<T extends PinnedEntry>(entries: readonly T[], order: readonly string[], collapsed: (entry: T) => boolean, taken: { x: number; y: number; w: number; h: number } | null = null): T[] {
  const { highest, put } = stackFromTop();
  if (taken) put(taken.x, taken.w, taken.h, taken.y);
  const drawn = new Map<T, { x: number; y: number; h: number }>();
  for (const entry of dayOrder(entries, order)) {
    const w = Math.min(Math.max(entry.w, 1), GRID_COLUMNS);
    const h = collapsed(entry) ? 1 : Math.max(entry.h, 1);
    const at = highest(w);
    put(at.x, w, h, at.y);
    drawn.set(entry, { ...at, h });
  }
  return entries.map((entry) => {
    const at = drawn.get(entry)!;
    if (at.x === entry.x && at.y === entry.y && at.h === Math.max(entry.h, 1)) return entry;
    return { ...entry, x: at.x, y: at.y, ...(at.h !== Math.max(entry.h, 1) ? { h: at.h } : {}) };
  });
}

/**
 * A length on the wide grid in its own measures, which the page turns into pixels: so many rows
 * (`--row`), gaps between rows (`--board-gap`) and bars (`--bar-row`, a collapsed tile's height).
 */
export interface GridLength {
  rows: number;
  gaps: number;
  bars: number;
}

/** Where an entry of the wide grid is drawn while tiles are collapsed: its top is the largest of the lengths in `top`. */
export interface StackedPlace {
  top: GridLength[];
  height: GridLength;
}

/**
 * Where the entries of a wide grid are drawn while some tiles are collapsed (`collapsed` says which):
 * every entry's top is where the entries above it end. A collapsed tile is as high as its bar, every
 * other entry as high as its rows. In each of its columns an entry asks for the place one gap below
 * the end of the one right above it there (the lowest of those above that cover the column), or for the
 * grid's top; it stands at the lowest of these. So a bar is followed one gap below by what stood under
 * it, also beside an open tile; nothing overlaps, and nothing is drawn lower than its own row. Columns
 * and widths are the entries' own. The lowest of what the columns ask depends on what a row, a gap and
 * a bar measure, so `top` holds every length that can be the lowest (none that is never larger than
 * another in every measure); the page draws the largest. In the layout's order. Only for drawing: the
 * entries are not changed.
 */
export function stackedPlaces<T extends { x: number; y: number; w: number; h: number }>(layout: readonly T[], collapsed: (entry: T) => boolean): StackedPlace[] {
  const result = new Array<StackedPlace>(layout.length);
  /** The entries drawn so far, with where they end. */
  const done: { entry: T; bottom: GridLength[] }[] = [];
  for (const index of fromTop(layout)) {
    const entry = layout[index]!;
    const asked: GridLength[] = [{ rows: 0, gaps: 0, bars: 0 }];
    for (let column = entry.x; column < entry.x + entry.w; column++) {
      let right: (typeof done)[number] | null = null;
      for (const other of done) {
        const was = other.entry;
        if (column < was.x || column >= was.x + was.w || was.y + was.h > entry.y) continue;
        if (!right || was.y + was.h > right.entry.y + right.entry.h) right = other;
      }
      for (const end of right?.bottom ?? []) asked.push({ rows: end.rows, gaps: end.gaps + 1, bars: end.bars });
    }
    const top = largest(asked);
    const h = Math.max(entry.h, 1);
    const height = collapsed(entry) ? { rows: 0, gaps: 0, bars: 1 } : { rows: h, gaps: h - 1, bars: 0 };
    result[index] = { top, height };
    done.push({ entry, bottom: top.map((at) => ({ rows: at.rows + height.rows, gaps: at.gaps + height.gaps, bars: at.bars + height.bars })) });
  }
  return result;
}

/** The lengths of `lengths` that can be the largest: once each, without one that another equals or exceeds in every measure. */
function largest(lengths: readonly GridLength[]): GridLength[] {
  const covers = (a: GridLength, b: GridLength) => a.rows >= b.rows && a.gaps >= b.gaps && a.bars >= b.bars;
  const kept: GridLength[] = [];
  for (const length of lengths) {
    if (kept.some((other) => covers(other, length))) continue;
    for (let i = kept.length - 1; i >= 0; i--) if (covers(length, kept[i]!)) kept.splice(i, 1);
    kept.push(length);
  }
  return kept;
}
