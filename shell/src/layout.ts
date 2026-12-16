// Arranging the pinned grid by hand: 12 columns, rows of 88 px, tiles at least
// 2 by 1. A tile that is placed onto others pushes them down, as far as needed and no further.
// On a phone, the order of the one column instead (`phone`, phoneOrder): the grid's places stay.

import { GRID_COLUMNS, phoneOrder, type PinnedEntry } from '@tilee/hub/shared';
import { t } from './i18n/index.ts';

const MIN_W = 2;
const MIN_H = 1;
const MAX_H = 48;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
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

/** The entries with the one at `index` (just put there) last in the column on a phone, the others in their order. */
export function lastOnPhone<T extends { x: number; y: number; phone?: number }>(layout: readonly T[], index: number): T[] {
  const entry = layout[index];
  if (!entry) return [...layout];
  return numbered(layout, [...phoneOrder(layout.filter((_, i) => i !== index)), entry]);
}
