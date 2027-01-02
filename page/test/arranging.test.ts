// Where the tiles stand after one is dragged, sized or moved with an arrow key (settle and stepped, src/board/layout.ts):
// two of a size change places, the others make room and close up again, and coming back changes nothing.

import { describe, expect, it } from 'vitest';
import { settle, stepped } from '../src/board/layout.ts';
import { closeGaps } from '../src/board/stack.ts';
import { overlaps } from '../src/shared/index.ts';

type Tile = { widget: string; x: number; y: number; w: number; h: number };
const tile = (widget: string, x: number, y: number, w: number, h: number): Tile => ({ widget, x, y, w, h });
const at = (layout: readonly Tile[], widget: string) => layout.findIndex((one) => one.widget === widget);
/** Each tile's place, by its name. */
const places = (layout: readonly Tile[]) => Object.fromEntries(layout.map(({ widget, x, y, w, h }) => [widget, [x, y, w, h]]));
/** The tiles that stand elsewhere in `after`. */
const moved = (before: readonly Tile[], after: readonly Tile[]) => before.filter((one, i) => one.x !== after[i]!.x || one.y !== after[i]!.y).map(({ widget }) => widget);

const board = [
  tile('todo', 0, 0, 4, 3),
  tile('notes', 4, 0, 4, 3),
  tile('clock', 8, 0, 4, 2),
  tile('plan', 8, 2, 4, 4),
  tile('budget', 0, 3, 4, 3),
  tile('weather', 4, 3, 4, 1),
  tile('list', 4, 4, 4, 2),
  tile('wide', 0, 6, 12, 2),
];
const drag = (layout: Tile[], widget: string, x: number, y: number) => {
  const index = at(layout, widget);
  const next = settle(layout, index, { ...layout[index]!, x, y });
  expect(next.some((a, i) => next.some((b, j) => i < j && overlaps(a, b)))).toBe(false);
  expect(closeGaps(next)).toBe(next);
  return next;
};

describe('a tile that is dragged (settle)', () => {
  it('changes places with one of its size, wherever that is, and nothing else moves', () => {
    const next = drag(board, 'todo', 1, 3);
    expect(places(next)).toMatchObject({ todo: [0, 3, 4, 3], budget: [0, 0, 4, 3] });
    expect(moved(board, next)).toEqual(['todo', 'budget']);
    expect(moved(board, drag(board, 'budget', 4, 0))).toEqual(['notes', 'budget']);
  });

  it('goes above or below one of another size, and the others close up', () => {
    // Plan over the clock's middle and further up: above it.
    expect(places(drag(board, 'plan', 8, 0))).toMatchObject({ plan: [8, 0, 4, 4], clock: [8, 4, 4, 2], wide: [0, 6, 12, 2] });
    // The clock's lower edge past the plan's middle: below it.
    expect(places(drag(board, 'clock', 8, 3))).toMatchObject({ plan: [8, 0, 4, 4], clock: [8, 4, 4, 2] });
    expect(drag(board, 'clock', 8, 2)[at(board, 'clock')]).toEqual(board[at(board, 'clock')]);
  });

  it('into another column: those below its place there go down, and those it left come up', () => {
    const next = drag(board, 'weather', 0, 2);
    expect(places(next)).toMatchObject({ weather: [0, 3, 4, 1], budget: [0, 4, 4, 3], list: [4, 3, 4, 2], wide: [0, 7, 12, 2] });
  });

  it('changes its turn in a row of tiles as high, whatever their widths', () => {
    const row = [tile('a', 0, 0, 3, 2), tile('b', 3, 0, 5, 2), tile('c', 8, 0, 4, 2), tile('under', 0, 2, 3, 1)];
    // Less than half over the next one it stays where it was.
    expect(moved(row, drag(row, 'a', 2, 0))).toEqual([]);
    expect(places(drag(row, 'a', 3, 0))).toEqual({ b: [0, 0, 5, 2], a: [5, 0, 3, 2], c: [8, 0, 4, 2], under: [0, 2, 3, 1] });
    expect(places(drag(row, 'c', 0, 0))).toMatchObject({ c: [0, 0, 4, 2], a: [4, 0, 3, 2], b: [7, 0, 5, 2] });
  });

  it('back at its place leaves the board as it was, whatever it was over before', () => {
    const index = at(board, 'wide');
    for (const [i, one] of board.entries()) expect(settle(board, i, { ...one })).toBe(board);
    expect(settle(board, index, { ...board[index]!, y: 6.3 })).toBe(board);
  });

  it('no higher than it can: into free room below the others it stands right under them', () => {
    expect(places(drag(board, 'clock', 8, 40))).toMatchObject({ plan: [8, 0, 4, 4], wide: [0, 6, 12, 2], clock: [8, 8, 4, 2] });
  });
});

describe('a tile that is given another size (settle)', () => {
  it('stays at its place; what is in its way goes below it, and comes back with its old size', () => {
    const index = at(board, 'budget');
    const wider = settle(board, index, { ...board[index]!, w: 6 });
    expect(places(wider)).toMatchObject({ budget: [0, 3, 6, 3], weather: [4, 6, 4, 1], list: [4, 7, 4, 2], wide: [0, 9, 12, 2], notes: [4, 0, 4, 3] });
    expect(settle(wider, index, { ...wider[index]!, w: 4 })).toEqual(board);
  });

  it('what stood below a lower one comes up', () => {
    const index = at(board, 'todo');
    expect(places(settle(board, index, { ...board[index]!, h: 1 }))).toMatchObject({ todo: [0, 0, 4, 1], budget: [0, 1, 4, 3], wide: [0, 6, 12, 2] });
  });
});

describe('an arrow key (stepped)', () => {
  const step = (layout: Tile[], widget: string, dx: number, dy: number) => stepped(layout, at(layout, widget), dx, dy);

  it('goes past the next one above or below, and back again', () => {
    const down = step(board, 'todo', 0, 1);
    expect(moved(board, down)).toEqual(['todo', 'budget']);
    expect(step(down, 'todo', 0, -1)).toEqual(board);
    const plan = step(board, 'clock', 0, 1);
    expect(places(plan)).toMatchObject({ plan: [8, 0, 4, 4], clock: [8, 4, 4, 2] });
    expect(step(plan, 'clock', 0, -1)).toEqual(board);
  });

  it('goes below one that is narrower and then comes up, though its own place is the same', () => {
    const wide = [tile('a', 0, 0, 4, 2), tile('wide', 0, 2, 8, 2), tile('b', 4, 4, 4, 2)];
    expect(places(step(wide, 'wide', 0, 1))).toEqual({ a: [0, 0, 4, 2], b: [4, 0, 4, 2], wide: [0, 2, 8, 2] });
  });

  it('with nothing below it, goes down under the nearest column that ends lower', () => {
    const row = [tile('a', 0, 0, 4, 2), tile('b', 4, 0, 4, 2)];
    const down = step(row, 'b', 0, 1);
    expect(places(down)).toEqual({ a: [0, 0, 4, 2], b: [0, 2, 4, 2] });
    expect(step(down, 'b', 0, 1)).toBe(down);
  });

  it('goes one column into free room, and past the next one in its row', () => {
    const row = [tile('a', 0, 0, 4, 2), tile('b', 4, 0, 6, 2)];
    expect(places(step(row, 'b', 1, 0))).toEqual({ a: [0, 0, 4, 2], b: [5, 0, 6, 2] });
    expect(places(step(row, 'a', 1, 0))).toEqual({ b: [0, 0, 6, 2], a: [6, 0, 4, 2] });
    expect(moved(board, step(board, 'todo', 1, 0))).toEqual(['todo', 'notes']);
  });

  it('does nothing at the end of its column or row', () => {
    expect(step(board, 'todo', 0, -1)).toBe(board);
    expect(step(board, 'todo', -1, 0)).toBe(board);
    expect(step(board, 'wide', 0, 1)).toBe(board);
    expect(step(board, 'clock', 1, 0)).toBe(board);
  });
});
