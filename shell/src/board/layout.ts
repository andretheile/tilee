// Arranging the pinned grid by hand: 12 columns, rows of 88 px, tiles at least 2 by 1. The grid has no gaps: whatever one
// tile does, the others make room for it and close up behind it. Every change is worked out from the layout before it, so a
// drag that comes back to where it began changes nothing. On a phone, the order of the one column instead (`phone`,
// phoneOrder): the grid's places stay.

import { GRID_COLUMNS, overlaps, phoneOrder, type PinnedEntry } from '../shared/index.ts';
import { t } from '../i18n/index.ts';
import { fromTop, stackInOrder, type StackedPlace } from './stack.ts';

const MIN_W = 2;
const MIN_H = 1;
const MAX_H = 48;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** A rectangle that fits the grid: inside its 12 columns, at least 2 by 1. */
export function fit(rect: Rect): Rect {
  const w = clamp(Math.round(rect.w), MIN_W, GRID_COLUMNS);
  const h = clamp(Math.round(rect.h), MIN_H, MAX_H);
  return { x: clamp(Math.round(rect.x), 0, GRID_COLUMNS - w), y: Math.max(0, Math.round(rect.y)), w, h };
}

const middleOf = ({ y, h }: Rect): number => y + h / 2;
const shareColumns = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w;

/**
 * The layout with entry `index` at `rect` and stacked anew: of the entries in its columns, those that `isAbove` says stay
 * above it, and the others come below it with whatever stands on them.
 */
function stackedWith<T extends Rect>(layout: readonly T[], index: number, rect: Rect, isAbove: (entry: T, at: number) => boolean): T[] {
  const { x, y, w, h } = fit(rect);
  const next = layout.map((entry, at) => (at === index ? { ...entry, x, y, w, h } : entry));
  const above: number[] = [];
  const below: number[] = [];
  for (const at of fromTop(layout)) {
    if (at === index) continue;
    const entry = layout[at]!;
    const under = (shareColumns(entry, rect) && !isAbove(entry, at)) || below.some((other) => shareColumns(layout[other]!, entry));
    (under ? below : above).push(at);
  }
  return stackInOrder(next, [...above, index, ...below]);
}

/** The layout with entry `index` at exactly this place and size: what it covers, and what stands beside it, makes room below it. */
export const place = <T extends Rect>(layout: readonly T[], index: number, rect: Rect): T[] => stackedWith(layout, index, rect, (entry) => entry.y + entry.h <= rect.y);

/** Entry `index` and another of its size have changed places, when the middle of `to` is over that one. Nothing else moves. */
function swapped<T extends Rect>(layout: readonly T[], index: number, to: Rect): T[] | null {
  const entry = layout[index]!;
  const middle = { x: to.x + to.w / 2, y: middleOf(to) };
  const other = layout.findIndex((one, at) => at !== index && one.w === entry.w && one.h === entry.h && middle.x >= one.x && middle.x < one.x + one.w && middle.y >= one.y && middle.y < one.y + one.h);
  const there = layout[other];
  if (!there) return null;
  return layout.map((one, at) => (at === index ? { ...one, x: there.x, y: there.y } : at === other ? { ...one, x: entry.x, y: entry.y } : one));
}

/**
 * Entry `index` at another turn of its row: among entries that stand side by side without a gap, from the same row and as
 * high, they close up along the row, whatever their widths, and nothing else moves. It passes one when its edge is over that
 * one's middle. Null when `to` is not over its row.
 */
function inRow<T extends Rect>(layout: readonly T[], index: number, to: Rect): T[] | null {
  const entry = layout[index]!;
  if (middleOf(to) < entry.y || middleOf(to) >= entry.y + entry.h) return null;
  const mates = layout.map((one, at) => ({ one, at })).filter(({ one }) => one.y === entry.y && one.h === entry.h);
  const row = mates.filter(({ at }) => at === index);
  for (let grown = true; grown; ) {
    const next = mates.find(({ one }) => one.x + one.w === row[0]!.one.x || one.x === row.at(-1)!.one.x + row.at(-1)!.one.w);
    grown = next !== undefined;
    if (next) row[next.one.x < row[0]!.one.x ? 'unshift' : 'push'](next);
  }
  if (!row.some(({ one, at }) => at !== index && shareColumns(one, to))) return null;
  const isLeft = ({ x, w }: Rect) => (x > entry.x ? to.x + to.w > x + w / 2 : to.x >= x + w / 2);
  const others = row.filter(({ at }) => at !== index);
  const turns = [...others.filter(({ one }) => isLeft(one)), ...row.filter(({ at }) => at === index), ...others.filter(({ one }) => !isLeft(one))];
  const next = [...layout];
  let { x } = row[0]!.one;
  for (const { one, at } of turns) {
    if (one.x !== x) next[at] = { ...one, x };
    x += one.w;
  }
  return next;
}

/** The entries that stand on entry `index`, or on one that does: they come up when it goes. */
function carriedBy(layout: readonly Rect[], index: number): ReadonlySet<number> {
  const carried = new Set<number>();
  const under = [layout[index]!];
  for (const at of fromTop(layout)) {
    const entry = layout[at]!;
    if (at === index || !under.some((other) => entry.y >= other.y + other.h && shareColumns(other, entry))) continue;
    carried.add(at);
    under.push(entry);
  }
  return carried;
}

/**
 * The layout after entry `index` was dragged to `rect`, or given its size; the same one where that is its place. Two of the
 * same size change places, entries of one row change their turn in it, and else the others make room: it goes above those
 * whose middle it is over, and the rest closes up. One that is given another size stays at its place, and what is in its way
 * goes below it.
 */
export function settle<T extends Rect>(layout: T[], index: number, rect: Rect): T[] {
  const entry = layout[index];
  const to = fit(rect);
  if (!entry || (to.x === entry.x && to.y === entry.y && to.w === entry.w && to.h === entry.h)) return layout;
  if (to.w !== entry.w || to.h !== entry.h) return place(layout, index, to);
  const carried = carriedBy(layout, index);
  // What stood under it comes up as it goes, so there its lower edge counts.
  return swapped(layout, index, to) ?? inRow(layout, index, to) ?? stackedWith(layout, index, to, (other, at) => (carried.has(at) ? to.y + to.h : to.y) > middleOf(other));
}

const isSame = (a: readonly Rect[], b: readonly Rect[]): boolean => a.every(({ x, y }, at) => x === b[at]!.x && y === b[at]!.y);

/**
 * The layout after an arrow key moved entry `index` by one turn: one column to the side, or further where only that changes
 * anything, as past the next one in its row; above or below the next one in its columns. Down with nothing below leads under
 * the nearest column that ends lower. The same layout when there is no further.
 */
export function stepped<T extends Rect>(layout: T[], index: number, dx: number, dy: number): T[] {
  const entry = layout[index];
  if (!entry) return layout;
  const end = Math.max(...layout.map(({ y, h }) => y + h));
  for (let n = 1; n <= (dx !== 0 ? GRID_COLUMNS : end); n++) {
    const next = settle(layout, index, { ...entry, x: entry.x + n * dx, y: entry.y + n * dy });
    if (!isSame(next, layout)) return next;
  }
  if (dy <= 0) return layout;
  const columns = layout.map(({ x }) => x).sort((a, b) => Math.abs(a - entry.x) - Math.abs(b - entry.x));
  return columns.map((x) => settle(layout, index, { ...entry, x, y: end })).find((next) => next[index]!.y > entry.y) ?? layout;
}

/** The rows an entry's place asks for when a collapsed tile takes one whole row: a grid without half rows. */
export function wholeRows({ top }: StackedPlace): number {
  return Math.max(...top.map(({ rows, bars }) => rows + bars));
}

/**
 * The free places between the entries of a grid and beside its last ones, as rectangles: from the top,
 * row by row, each as wide as the row leaves and as high as it is free over its whole width and closed
 * at both sides. They cover every free cell above the grid's end once.
 */
export function openPlaces(entries: readonly Rect[]): Rect[] {
  const rows = Math.max(0, ...entries.map((e) => e.y + e.h));
  const taken = Array.from({ length: rows }, () => new Array<boolean>(GRID_COLUMNS).fill(false));
  const take = (r: Rect) => {
    for (let y = r.y; y < r.y + r.h; y++) taken[y]!.fill(true, r.x, Math.min(r.x + r.w, GRID_COLUMNS));
  };
  entries.forEach(take);
  const open: Rect[] = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < GRID_COLUMNS; x++) {
      if (taken[y]![x]) continue;
      let w = 1;
      while (x + w < GRID_COLUMNS && !taken[y]![x + w]) w++;
      const free = (row: readonly boolean[]) => !row.slice(x, x + w).includes(true) && (x === 0 || row[x - 1]!) && (x + w === GRID_COLUMNS || row[x + w]!);
      let h = 1;
      while (y + h < rows && free(taken[y + h]!)) h++;
      open.push({ x, y, w, h });
      take({ x, y, w, h });
    }
  }
  return open;
}

/** The first free place, row by row from the top, for a tile of this size. */
export function firstFree(layout: readonly PinnedEntry[], size: { w: number; h: number }): Rect {
  const w = clamp(size.w, MIN_W, GRID_COLUMNS);
  const h = clamp(size.h, MIN_H, MAX_H);
  for (let y = 0; ; y++) {
    for (let x = 0; x + w <= GRID_COLUMNS; x++) {
      const rect = { x, y, w, h };
      if (!layout.some((entry) => overlaps(rect, entry))) return rect;
    }
  }
}

/** "column 5, row 1, 4 by 3", for people who arrange with the keyboard. */
export function describePlace(rect: Rect): string {
  return t('column {x}, row {y}, {w} wide and {h} high', { x: rect.x + 1, y: rect.y + 1, w: rect.w, h: rect.h });
}

/** The entries, in their own order, each with `phone` its place in `column` (the same entries, in the column's order). */
function numbered<T extends { phone?: number }>(layout: readonly T[], column: readonly T[]): T[] {
  return layout.map((entry) => ({ ...entry, phone: column.indexOf(entry) }));
}

/** The entries with the one at `index` at place `to` of the column on a phone, every entry numbered so; null when it is there already or there is no such place. Only `phone` changes. */
export function placedOnPhone<T extends { x: number; y: number; phone?: number }>(layout: readonly T[], index: number, to: number): T[] | null {
  const column = phoneOrder(layout);
  const entry = layout[index];
  if (!entry || to < 0 || to >= column.length || column[to] === entry) return null;
  column.splice(column.indexOf(entry), 1);
  column.splice(to, 0, entry);
  return numbered(layout, column);
}

/** The same one place up (-1) or down (1); null when it is at that end already. */
export function movedOnPhone<T extends { x: number; y: number; phone?: number }>(layout: readonly T[], index: number, by: -1 | 1): T[] | null {
  const entry = layout[index];
  return entry ? placedOnPhone(layout, index, phoneOrder(layout).indexOf(entry) + by) : null;
}
