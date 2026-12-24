// A tile collapsed to its bar: `collapsed` on a tile of `pinned` and on a tile of a folder, the person's
// choice (true collapsed, false open, none by itself). The check of board.json and what it ignores, and
// the layout through PUT /api/layout to the runner. Where the page draws the tiles while some are
// collapsed, and what its own edits keep, are in shell/test/tile-collapse.test.ts.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkedBoard, publish } from '../support/board.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World;
beforeEach(async () => {
  world = await createWorld();
  await world.addUser('alice');
});
afterEach(() => world.close());

const check = (board: Record<string, unknown>) => checkedBoard(world, 'alice', board, ['todo', 'notes', 'clock']);

describe('the check of `collapsed`', () => {
  it('keeps true and false on a tile and on a tile in a folder, and ignores any other value with a warning', async () => {
    const { board, messages } = await check({
      pinned: [
        { widget: 'todo', x: 0, y: 0, w: 4, h: 3, collapsed: true },
        { folder: 'day', groupTitle: 'Day', x: 4, y: 0, w: 4, h: 3, subTiles: [{ widget: 'notes', x: 0, y: 0, w: 4, h: 3, phone: 0, collapsed: false }] },
        { widget: 'clock', x: 8, y: 0, w: 4, h: 3, collapsed: 'yes' },
      ],
    });
    expect(messages).toEqual([['warning', 'pinned[2].collapsed must be true or false, whether the user collapsed the tile or opened it; it is ignored']]);
    expect(board.pinned).toEqual([
      { widget: 'todo', x: 0, y: 0, w: 4, h: 3, collapsed: true },
      { folder: 'day', groupTitle: 'Day', x: 4, y: 0, w: 4, h: 3, subTiles: [{ widget: 'notes', x: 0, y: 0, w: 4, h: 3, phone: 0, collapsed: false }] },
      { widget: 'clock', x: 8, y: 0, w: 4, h: 3 },
    ]);
    for (const bad of [1, 0, 'true', null]) {
      expect((await check({ pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3, collapsed: bad }] })).board.pinned).toEqual([{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }]);
    }
  });

  it("a folder and the page's arrangement have none: there it is a field the hub does not know", async () => {
    const { board, messages } = await check({
      pinned: [{ folder: 'day', groupTitle: 'Day', x: 0, y: 0, w: 4, h: 3, collapsed: true, subTiles: [{ widget: 'notes', x: 0, y: 0, w: 4, h: 3 }] }],
      page: { pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3, collapsed: true }] },
    });
    expect(messages).toEqual([
      ['warning', 'pinned[0].collapsed is not a known field and is ignored'],
      ['warning', 'page.pinned[0].collapsed is not a known field and is ignored'],
    ]);
    expect(board.pinned[0]).not.toHaveProperty('collapsed');
    expect(board.page?.pinned).toEqual([{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }]);
  });
});

/** The top of row `y` and the height of `h` rows, in pixels. */

describe('what reaches the runner', () => {
  beforeEach(() => publish(world, 'alice'));

  it('a layout with collapsed tiles goes to the runner with them; one that is not true or false is refused', async () => {
    const runner = await world.runner('alice');
    const pinned = [
      { widget: 'todo', x: 0, y: 0, w: 4, h: 3, collapsed: true },
      { folder: 'day', groupTitle: 'Day', x: 4, y: 0, w: 4, h: 3, subTiles: [{ widget: 'notes', x: 0, y: 0, w: 4, h: 3, collapsed: false }] },
    ];
    const ok = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned } });
    expect(ok.status, ok.text).toBe(202);
    const sent = await runner.waitFor((e) => e.event === 'trigger');
    expect((sent.data as { layout: unknown }).layout).toEqual({ pinned });
    const bad = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3, collapsed: 'yes' }] } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toBe('pinned[0].collapsed must be true or false, whether the user collapsed the tile or opened it');
  });
});
