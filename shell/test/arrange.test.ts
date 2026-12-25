// The order of the day as the page shows it: in the column of a phone (dayOrder) and on the wide grid
// (dayPlaces).

import { describe, expect, it } from 'vitest';
import { dayOrder, dayPlaces, stackedPlaces } from '../src/shared/index.ts';

describe('the column in the day\'s order (dayOrder)', () => {
  const pinned = [
    { widget: 'todo', x: 0, y: 0, w: 4, h: 3, phone: 1 },
    { widget: 'notes', x: 4, y: 0, w: 3, h: 2, phone: 0 },
    { folder: 'home', x: 7, y: 0, w: 3, h: 2, subTiles: [{ widget: 'lights', x: 0, y: 0, w: 3, h: 2 }, { widget: 'clock', x: 3, y: 0, w: 3, h: 2 }] },
    { widget: '@bob/shop', x: 0, y: 3, w: 3, h: 2 },
  ];
  const keys = (entries: readonly (typeof pinned)[number][]) => entries.map((e) => ('folder' in e ? `folder:${e.folder}` : e.widget));

  it('puts the named entries first in their order, then the rest in the person\'s own order; a folder is one entry, its tiles as they were', () => {
    const order = dayOrder(pinned, ['@bob/shop', 'folder:home']);
    expect(keys(order)).toEqual(['@bob/shop', 'folder:home', 'notes', 'todo']);
    expect(order[1]).toBe(pinned[2]);
    expect(dayOrder(pinned, [])).toEqual([pinned[1], pinned[0], pinned[2], pinned[3]]);
  });

  it('passes over a key of no entry (one taken off since) and one named twice; an entry pinned since follows at the end', () => {
    const since = [...pinned, { widget: 'clock', x: 0, y: 5, w: 3, h: 2 }];
    expect(keys(dayOrder(since, ['gone', 'todo', 'todo', 'notes']))).toEqual(['todo', 'notes', 'folder:home', '@bob/shop', 'clock']);
    // Nothing is changed: the same entries, as they were.
    expect(since[0]).toEqual({ widget: 'todo', x: 0, y: 0, w: 4, h: 3, phone: 1 });
  });
});

describe('the wide grid in the day\'s order (dayPlaces)', () => {
  const pinned = [
    { widget: 'todo', x: 0, y: 0, w: 4, h: 3, phone: 1 },
    { widget: 'notes', x: 4, y: 0, w: 3, h: 2, phone: 0 },
    { folder: 'home', x: 7, y: 0, w: 3, h: 2, subTiles: [{ widget: 'lights', x: 0, y: 0, w: 3, h: 2 }, { widget: 'clock', x: 3, y: 0, w: 3, h: 2 }] },
    { widget: '@bob/shop', x: 0, y: 3, w: 3, h: 2 },
    { widget: 'weather', x: 4, y: 2, w: 6, h: 1, collapsed: true },
  ];
  const place = (e: { x: number; y: number; w: number; h: number }) => [e.x, e.y, e.w, e.h];
  const overlaps = (layout: readonly { x: number; y: number; w: number; h: number }[]) =>
    layout.some((a, i) => layout.some((b, j) => i < j && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h));

  it('lays the entries out anew in the order, each at its own size in the highest place its width fits, the leftmost at a tie; a folder is one entry', () => {
    const before = structuredClone(pinned);
    const drawn = dayPlaces(pinned, ['@bob/shop', 'folder:home', 'notes', 'todo', 'weather'], () => false);
    // In the entries' own order, with the places drawn: the first of the day's order top left.
    expect(drawn.map(place)).toEqual([
      [0, 2, 4, 3], // todo: no 4 columns free in row 0, so the leftmost of row 2
      [6, 0, 3, 2], // notes
      [3, 0, 3, 2], // the folder, as one entry
      [0, 0, 3, 2], // @bob/shop, first
      [4, 2, 6, 1], // weather: in row 2 the leftmost place 6 wide beside todo
    ]);
    expect(overlaps(drawn)).toBe(false);
    // The folder's tiles are as they were; the entries themselves are unchanged, and one drawn where it is is the same object.
    expect((drawn[2] as (typeof pinned)[2]).subTiles).toBe(pinned[2]!.subTiles);
    expect(drawn[4]).toBe(pinned[4]);
    expect(pinned).toEqual(before);
  });

  it('puts the entries the order does not name after it, in the person\'s own order, and nothing overlaps', () => {
    const drawn = dayPlaces(pinned, ['weather', 'gone'], () => false);
    // weather first, then the rest by `phone` and the grid: notes, todo, the folder, @bob/shop.
    expect(drawn.map(place)).toEqual([
      [0, 1, 4, 3], // todo: below weather, the leftmost
      [6, 0, 3, 2], // notes: beside weather in row 0
      [9, 0, 3, 2], // the folder: the last 3 columns of row 0
      [4, 2, 3, 2], // @bob/shop
      [0, 0, 6, 1], // weather, first
    ]);
    expect(overlaps(drawn)).toBe(false);
  });

  const px = ({ rows, gaps, bars }: { rows: number; gaps: number; bars: number }) => rows * 88 + gaps * 16 + bars * 38;
  /** Where each entry is drawn in pixels (a row 88, a gap 16, a bar 38), and that none overlaps another in its columns. */
  const drawnAt = <T extends { x: number; y: number; w: number; h: number }>(day: readonly T[], collapsed: (e: T) => boolean, gaps: 'kept' | 'closed' = 'closed') => {
    const shown = stackedPlaces(day, collapsed, gaps).map((p) => ({ top: Math.max(...p.top.map(px)), height: px(p.height) }));
    for (const [i, a] of shown.entries()) {
      expect(a.top).toBeLessThanOrEqual(day[i]!.y * 104);
      for (const [j, b] of shown.entries()) {
        const p = day[i]!;
        const q = day[j]!;
        if (i === j || p.x >= q.x + q.w || q.x >= p.x + p.w) continue;
        expect(a.top + a.height <= b.top || b.top + b.height <= a.top).toBe(true);
      }
    }
    return shown;
  };

  it('packs a collapsed tile one row high and gives it back with h 1; stackedPlaces draws it as its bar, nothing overlaps', () => {
    const order = ['notes', 'weather', 'todo', '@bob/shop'];
    const isNotes = (e: { widget?: string }) => 'widget' in e && e.widget === 'notes';
    const day = dayPlaces(pinned, order, isNotes);
    // notes first, top left, one row; weather beside it, todo under notes, @bob/shop at the right; the
    // folder, which the order does not name, under weather.
    expect(day.map(place)).toEqual([
      [0, 1, 4, 3],
      [0, 0, 3, 1],
      [4, 1, 3, 2],
      [9, 0, 3, 2],
      [3, 0, 6, 1],
    ]);
    // Only for drawing: the entry itself keeps its height.
    expect(pinned[1]!.h).toBe(2);
    const shown = drawnAt(day, isNotes);
    const at = (key: string) => shown[day.findIndex((e) => ('folder' in e ? `folder:${e.folder}` : e.widget) === key)]!;
    expect(at('notes')).toEqual({ top: 0, height: 38 });
    expect(at('weather')).toEqual({ top: 0, height: 88 });
    // todo stands under notes and weather both: below the lower of the two.
    expect(at('todo')).toEqual({ top: 104, height: 3 * 88 + 2 * 16 });
    expect(at('folder:home')).toEqual({ top: 104, height: 2 * 88 + 16 });
    expect(at('@bob/shop')).toEqual({ top: 0, height: 2 * 88 + 16 });
  });

  it('leaves no room of a collapsed tile\'s page: what comes after two bars stands right under them', () => {
    const board = [
      { widget: 'a', x: 0, y: 0, w: 4, h: 3 },
      { widget: 'b', x: 4, y: 0, w: 4, h: 3, collapsed: true },
      { widget: 'c', x: 8, y: 0, w: 4, h: 3, collapsed: true },
      { widget: 'd', x: 0, y: 3, w: 4, h: 2 },
      { widget: 'e', x: 4, y: 3, w: 8, h: 2 },
    ];
    const bar = (e: (typeof board)[number]) => e.collapsed === true;
    const day = dayPlaces(board, ['a', 'b', 'c', 'd', 'e'], bar);
    expect(day.map(place)).toEqual([
      [0, 0, 4, 3],
      [4, 0, 4, 1],
      [8, 0, 4, 1],
      [4, 1, 4, 2], // d: in the row under the bar b, not below b's three rows
      [0, 3, 8, 2],
    ]);
    const shown = drawnAt(day, bar);
    expect(shown.map((s) => s.top)).toEqual([0, 0, 0, 38 + 16, 3 * 88 + 2 * 16 + 16]);
    // At full sizes, d would have stood below b's three rows.
    expect(dayPlaces(board, ['a', 'b', 'c', 'd', 'e'], () => false)[3]!.y).toBe(3);
  });

  it('closes a row the packing left free beside a bar (gaps closed), which the person\'s own grid keeps (gaps kept)', () => {
    // b is a bar in row 2 under the left half of a; row 2 under a's right half is free; c stands in row 3 under both.
    const layout = [
      { widget: 'a', x: 0, y: 0, w: 4, h: 2 },
      { widget: 'b', x: 0, y: 2, w: 2, h: 1 },
      { widget: 'c', x: 0, y: 3, w: 4, h: 2 },
    ];
    const bar = (e: (typeof layout)[number]) => e.widget === 'b';
    expect(drawnAt(layout, bar, 'closed').map((s) => s.top)).toEqual([0, 2 * 88 + 2 * 16, 2 * 88 + 2 * 16 + 38 + 16]);
    expect(drawnAt(layout, bar, 'kept').map((s) => s.top)).toEqual([0, 2 * 88 + 2 * 16, 3 * 88 + 3 * 16]);
  });
});
