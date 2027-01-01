// A board without gaps: every tile moves up as far as it goes, in its own columns and at its own size, on the board, in its
// folders and on the page of theirs that others see.

import { describe, expect, it } from 'vitest';
import { closeGaps, compactLayout, withoutGaps } from '../src/board/stack.ts';
import type { PinnedEntry, PinnedTile } from '../src/shared/index.ts';

const tile = (widget: string, x: number, y: number, w: number, h: number): PinnedTile => ({ widget, x, y, w, h });

describe('the grid (closeGaps)', () => {
  it('what stood below a tile that was taken off comes up', () => {
    expect(closeGaps([tile('b', 0, 3, 6, 2), tile('c', 0, 5, 12, 2)])).toEqual([tile('b', 0, 0, 6, 2), tile('c', 0, 2, 12, 2)]);
  });

  it('tiles beside each other move each on its own', () => {
    expect(closeGaps([tile('left', 0, 4, 6, 2), tile('right', 6, 1, 6, 3), tile('below', 6, 6, 6, 1)])).toEqual([tile('left', 0, 0, 6, 2), tile('right', 6, 0, 6, 3), tile('below', 6, 3, 6, 1)]);
  });

  it('a wide one stops below whatever reaches lowest under any of its columns', () => {
    const [short, tall] = [tile('short', 0, 0, 4, 1), tile('tall', 8, 0, 4, 5)];
    expect(closeGaps([short, tall, tile('wide', 0, 7, 12, 2)])).toEqual([short, tall, tile('wide', 0, 5, 12, 2)]);
  });

  it('an entry keeps all else that it has, and its place in the list', () => {
    const folder: PinnedEntry = { folder: 'running', groupTitle: 'Running', cover: 'pace', x: 3, y: 4, w: 5, h: 2, subTiles: [tile('pace', 0, 0, 4, 2)] };
    expect(closeGaps<PinnedEntry>([tile('after', 3, 9, 2, 1), folder])).toEqual([tile('after', 3, 2, 2, 1), { ...folder, y: 0 }]);
  });

  it('a board without gaps is the same one', () => {
    const layout = [tile('a', 0, 0, 6, 2), tile('b', 6, 0, 6, 3), tile('c', 0, 2, 6, 1), tile('d', 6, 3, 6, 1)];
    expect(closeGaps(layout)).toBe(layout);
  });
});

it('a board closes its gaps and those in its folders; what has none stays the same object (withoutGaps)', () => {
  const folder = (key: string, subTiles: PinnedTile[]): PinnedEntry => ({ folder: key, groupTitle: key, x: 0, y: 0, w: 4, h: 3, subTiles });
  const full = folder('full', [tile('a', 0, 0, 4, 2)]);
  expect(withoutGaps([full])).toEqual([full]);
  const layout = [full, { ...folder('home', [tile('b', 0, 1, 4, 2), tile('c', 4, 0, 4, 2)]), y: 5 }];
  const closed = withoutGaps(layout);
  expect(closed[0]).toBe(full);
  expect(closed[1]).toEqual({ ...folder('home', [tile('b', 0, 0, 4, 2), tile('c', 4, 0, 4, 2)]), y: 3 });
  expect(withoutGaps(closed)).toBe(closed);
});

it('the page shows the tiles that it may, moved up in the same way, and of each only what places it (compactLayout)', () => {
  const order = [{ ...tile('a', 0, 2, 6, 2), zz: 1 }, tile('hidden', 0, 4, 12, 3), tile('b', 6, 5, 6, 1), tile('c', 0, 9, 12, 1)];
  expect(compactLayout(order, new Set(['a', 'b', 'c']))).toEqual([tile('a', 0, 0, 6, 2), tile('b', 6, 0, 6, 1), tile('c', 0, 2, 12, 1)]);
});
