// The phone's own order of the board (`phone` on an entry of `pinned`): the order it gives (phoneOrder),
// and what keeps it: the folder commands, moving up and down, putting back, and the shared merge.

import { describe, expect, it } from 'vitest';
import { addToFolder, moveIntoFolder, newFolderWith, takeOutOfFolder, withFolderTiles, withoutTile } from '../src/folders.ts';
import { movedOnPhone } from '../src/layout.ts';
import * as rules from '../../rules/board-rules.ts';
import { normalizePinnedEntry, phoneOrder, type PinnedEntry } from '../src/shared/index.ts';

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
