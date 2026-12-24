// The phone's own order of the board: `phone` on an entry of `pinned`, on a folder and on a tile of a
// folder, its place in the one column of a narrow screen. The check of board.json and what it ignores,
// and the layout through PUT /api/layout to the runner. The order the page makes of it, and what its own
// edits keep, are in shell/test/phone-order.test.ts.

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

describe('the check of `phone`', () => {
  it('keeps a whole number from 0 to 200 on a tile, a folder and a tile in a folder, and ignores any other with a warning', async () => {
    const { board, messages } = await check({
      pinned: [
        { widget: 'todo', x: 0, y: 0, w: 4, h: 3, phone: 2 },
        { folder: 'day', groupTitle: 'Day', x: 4, y: 0, w: 4, h: 3, phone: 0, subTiles: [{ widget: 'notes', x: 0, y: 0, w: 4, h: 3, phone: 200 }] },
        { widget: 'clock', x: 8, y: 0, w: 4, h: 3, phone: -1 },
      ],
    });
    expect(messages).toEqual([['warning', "pinned[2].phone must be a whole number from 0 to 200, the entry's place in the column on a phone; it is ignored"]]);
    expect(board.pinned).toEqual([
      { widget: 'todo', x: 0, y: 0, w: 4, h: 3, phone: 2 },
      { folder: 'day', groupTitle: 'Day', x: 4, y: 0, w: 4, h: 3, phone: 0, subTiles: [{ widget: 'notes', x: 0, y: 0, w: 4, h: 3, phone: 200 }] },
      { widget: 'clock', x: 8, y: 0, w: 4, h: 3 },
    ]);
    for (const bad of [1.5, '1', 201, null]) {
      expect((await check({ pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3, phone: bad }] })).board.pinned).toEqual([{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }]);
    }
  });

  it("the page's arrangement has none: there it is a field the hub does not know", async () => {
    const { board, messages } = await check({ pinned: [], page: { pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3, phone: 1 }] } });
    expect(messages).toEqual([['warning', 'page.pinned[0].phone is not a known field and is ignored']]);
    expect(board.page?.pinned).toEqual([{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }]);
  });
});

describe('what reaches the runner', () => {
  beforeEach(() => publish(world, 'alice'));

  it('a layout with the phone’s order goes to the runner with it; one that is not a whole number from 0 to 200 is refused', async () => {
    const runner = await world.runner('alice');
    const pinned = [
      { widget: 'todo', x: 0, y: 0, w: 4, h: 3, phone: 1 },
      { folder: 'day', groupTitle: 'Day', x: 4, y: 0, w: 4, h: 3, phone: 0, subTiles: [{ widget: 'notes', x: 0, y: 0, w: 4, h: 3, phone: 0 }] },
    ];
    const ok = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned } });
    expect(ok.status, ok.text).toBe(202);
    const sent = await runner.waitFor((e) => e.event === 'trigger');
    expect((sent.data as { layout: unknown }).layout).toEqual({ pinned });
    const bad = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3, phone: 1.5 }] } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toBe("pinned[0].phone must be a whole number from 0 to 200, the entry's place in the column on a phone");
  });
});
