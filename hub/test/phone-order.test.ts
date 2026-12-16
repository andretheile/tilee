// The phone's own order of the board: `phone` on an entry of `pinned`, on a folder and on a tile of a
// folder, its place in the one column of a narrow screen. The check of board.json and what it ignores,
// the order it gives (phoneOrder), what writes keep it (the shared merge, the page's folder commands,
// moving up and down and putting back on a phone), and the layout through PUT /api/layout to the runner.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addToFolder, moveIntoFolder, newFolderWith, takeOutOfFolder, withFolderTiles, withoutTile } from '../../shell/src/folders.ts';
import { lastOnPhone, movedOnPhone } from '../../shell/src/layout.ts';
import * as rules from '@tilee/rules/board-rules';
import { normalizePinnedEntry, phoneOrder, type PinnedEntry, type Problem } from '../src/shared/types.ts';
import { validateBoard } from '../src/validate.ts';
import { boardFiles, removeTempDirs } from './helpers.ts';
import { createWorld, type World } from './world.ts';

afterAll(removeTempDirs);

const check = (raw: Record<string, unknown>, dirs = ['todo', 'notes', 'clock']) => {
  const problems: Problem[] = [];
  const board = validateBoard({ version: 1, title: 'T', ...raw }, { dirs: new Set(dirs) }, problems);
  return { board, messages: problems.map((p) => [p.level, p.message]) };
};

describe('the check of `phone`', () => {
  it('keeps a whole number from 0 to 200 on a tile, a folder and a tile in a folder, and ignores any other with a warning', () => {
    const { board, messages } = check({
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
      expect(check({ pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3, phone: bad }] }).board.pinned).toEqual([{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }]);
    }
  });

  it("the page's arrangement has none: there it is a field the hub does not know", () => {
    const { board, messages } = check({ pinned: [], page: { pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3, phone: 1 }] } });
    expect(messages).toEqual([['warning', 'page.pinned[0].phone is not a known field and is ignored']]);
    expect(board.page?.pinned).toEqual([{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }]);
  });

  it('written, an entry keeps it, a folder and its tiles too', () => {
    expect(normalizePinnedEntry({ widget: 'a', x: 0, y: 0, w: 4, h: 3, phone: 1 })).toEqual({ widget: 'a', x: 0, y: 0, w: 4, h: 3, phone: 1 });
    expect(normalizePinnedEntry({ folder: 'f', groupTitle: 'F', x: 0, y: 0, w: 4, h: 3, phone: 3, subTiles: [{ widget: 'a', x: 0, y: 0, w: 4, h: 3, phone: 0 }] })).toEqual({
      folder: 'f',
      groupTitle: 'F',
      x: 0,
      y: 0,
      w: 4,
      h: 3,
      phone: 3,
      subTiles: [{ widget: 'a', x: 0, y: 0, w: 4, h: 3, phone: 0 }],
    });
  });
});

const t = (widget: string, x: number, y: number, phone?: number) => ({ widget, x, y, w: 4, h: 2, ...(phone === undefined ? {} : { phone }) });
const names = (entries: readonly PinnedEntry[]) => entries.map((e) => ('folder' in e ? e.folder : e.widget));

describe('the order of the column', () => {
  it('without `phone` the grid’s, top to bottom, left to right', () => {
    expect(names(phoneOrder([t('c', 0, 2), t('b', 4, 0), t('a', 0, 0)]))).toEqual(['a', 'b', 'c']);
  });

  it('those with `phone` by it first, the same number in the grid’s order, then the rest in the grid’s order: a tile pinned since comes last', () => {
    expect(names(phoneOrder([t('a', 0, 0, 5), t('new', 0, 9), t('b', 4, 0, 1), t('c', 8, 0, 1), t('old', 0, 4)]))).toEqual(['b', 'c', 'a', 'old', 'new']);
  });

  it('moving up and down numbers every entry and changes nothing of the grid; at the end of the column it is nothing', () => {
    const board = [t('a', 0, 0), t('b', 4, 0), t('c', 0, 2)];
    const up = movedOnPhone(board, 1, -1)!;
    expect(up).toEqual([t('a', 0, 0, 1), t('b', 4, 0, 0), t('c', 0, 2, 2)]);
    expect(names(phoneOrder(up))).toEqual(['b', 'a', 'c']);
    expect(movedOnPhone(up, 1, -1)).toBeNull();
    expect(movedOnPhone(up, 2, 1)).toBeNull();
    expect(names(phoneOrder(movedOnPhone(up, 1, 1)!))).toEqual(['a', 'b', 'c']);
  });

  it('a tile put back on a phone comes last in the column, wherever the grid has room for it', () => {
    const put = lastOnPhone([t('a', 0, 2), t('b', 4, 0), t('back', 0, 0)], 2);
    expect(names(phoneOrder(put))).toEqual(['b', 'a', 'back']);
    expect(put[2]).toEqual(t('back', 0, 0, 2));
  });
});

describe("the page's commands keep it", () => {
  const board: PinnedEntry[] = [t('a', 0, 0, 1), { folder: 'f', groupTitle: 'F', x: 4, y: 0, w: 4, h: 3, phone: 0, subTiles: [t('b', 0, 0, 1), t('c', 4, 0, 0)] }];

  it("a folder's tiles changed keep theirs; a tile taken off takes its own and the rest keep theirs", () => {
    expect(withFolderTiles(board, 'f', [t('b', 0, 2, 1), t('c', 4, 0, 0)])[1]).toMatchObject({ phone: 0, subTiles: [t('b', 0, 2, 1), t('c', 4, 0, 0)] });
    expect(withoutTile(board, 'b')).toEqual([t('a', 0, 0, 1), { folder: 'f', groupTitle: 'F', x: 4, y: 0, w: 4, h: 3, phone: 0, subTiles: [t('c', 4, 0, 0)] }]);
  });

  it('a tile into a folder or out of one leaves its place behind and comes last in its new column; a folder made from a tile takes its place', () => {
    const into = moveIntoFolder(board, 'a', 'f')!;
    expect(into).toHaveLength(1);
    expect((into[0] as { subTiles: object[] }).subTiles[2]).toEqual({ widget: 'a', x: 8, y: 0, w: 4, h: 2 });
    const out = takeOutOfFolder(board, 'b')!;
    expect(out.find((e) => 'widget' in e && e.widget === 'b')).not.toHaveProperty('phone');
    expect(names(phoneOrder(out))).toEqual(['f', 'a', 'b']);
    const made = newFolderWith(board, 'a', 'g', 'G')!;
    expect(made[0]).toMatchObject({ folder: 'g', phone: 1, subTiles: [{ widget: 'a', x: 0, y: 0, w: 4, h: 2 }] });
    expect(addToFolder(board, 'f', 'd', { w: 4, h: 2 })[1]).toMatchObject({ subTiles: [t('b', 0, 0, 1), t('c', 4, 0, 0), { widget: 'd', x: 8, y: 0, w: 4, h: 2 }] });
  });
});

describe('the shared merge keeps it', () => {
  it("the page's entries keep theirs, a folder's and its tiles' too; a tile the builder pinned meanwhile keeps the one it wrote when it is one, and none else", () => {
    const page = [t('a', 0, 0, 1), { folder: 'f', groupTitle: 'F', x: 4, y: 0, w: 4, h: 3, phone: 0, subTiles: [t('b', 0, 0, 0)] }];
    const file = [...page, { widget: 'new', x: 8, y: 0, w: 4, h: 2, phone: 7 }, { widget: 'odd', x: 0, y: 6, w: 4, h: 2, phone: 'x' }];
    const merged = rules.mergePinned(file, page, (w) => w === 'new' || w === 'odd', () => true);
    expect(merged.pinned).toEqual([...page, t('new', 8, 0, 7), t('odd', 0, 6)]);
  });
});

describe('what reaches the runner', () => {
  let world: World;
  beforeEach(async () => {
    world = await createWorld({ routineTickMs: 0 });
    world.addUser('alice');
    for (const kind of ['published', 'draft']) {
      const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles() } });
      expect(res.status, res.text).toBe(200);
    }
  });
  afterEach(() => world.close());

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
