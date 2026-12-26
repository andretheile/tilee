// Arranging the pinned grid by hand: 12 columns, rows of 88 px, tiles at least
// 2 by 1. A tile that is placed onto others pushes them down, as far as needed and no further.
// On a phone, the order of the one column instead (`phone`, phoneOrder): the grid's places stay.

import { GRID_COLUMNS, overlaps, phoneOrder, type PinnedEntry } from '../shared/index.ts';
import { t } from '../i18n/index.ts';
import type { StackedPlace } from './stack.ts';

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

/**
 * The layout with tile `index` at `rect`. Every tile it now covers moves down until it is free,
 * which may push further tiles down in turn; tiles it does not touch stay where they are.
 */
export function place(layout: readonly PinnedEntry[], index: number, rect: Rect): PinnedEntry[] {
  const target = layout[index];
  if (!target) return [...layout];
  const moved: PinnedEntry = { ...target, ...fit(rect) };
  const result: PinnedEntry[] = [...layout];
  result[index] = moved;
  const placed: PinnedEntry[] = [moved];
  const others = layout
    .map((entry, i) => ({ entry, i }))
    .filter(({ i }) => i !== index)
    .sort((a, b) => a.entry.y - b.entry.y || a.entry.x - b.entry.x);
  for (const { entry, i } of others) {
    let y = entry.y;
    for (;;) {
      const clashes = placed.filter((p) => overlaps({ ...entry, y }, p));
      if (clashes.length === 0) break;
      y = Math.max(...clashes.map((p) => p.y + p.h));
    }
    const out = y === entry.y ? entry : { ...entry, y };
    result[i] = out;
    placed.push(out);
  }
  return result;
}

/**
 * The entries beside and below `day`, the rectangle the day takes at the top left in a look that has
 * it there: what it covers moves down until it is free, as under a tile put there by hand (place).
 * Only for showing.
 */
export function besideDay(layout: readonly PinnedEntry[], day: Rect): PinnedEntry[] {
  return place([{ widget: '', ...day }, ...layout], 0, day).slice(1);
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

/**
 * The entries with the one at `index` one place up (-1) or down (1) in the column on a phone, every
 * entry numbered so; null when it is at that end already. Only `phone` changes.
 */
export function movedOnPhone<T extends { x: number; y: number; phone?: number }>(layout: readonly T[], index: number, by: -1 | 1): T[] | null {
  const column = phoneOrder(layout);
  const at = column.indexOf(layout[index]!);
  const to = at + by;
  if (at < 0 || to < 0 || to >= column.length) return null;
  [column[at], column[to]] = [column[to]!, column[at]!];
  return numbered(layout, column);
}
