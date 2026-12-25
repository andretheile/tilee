// Folders on the page (shell/src/folders.ts): arranging a board with them, a tile put back where it
// was, and what the shared rules do with a board that has them.

import { describe, expect, it } from 'vitest';
import { addToFolder, dissolved, folderKeyFor, moveIntoFolder, newFolderWith, putBackAt, renamed, takeOutOfFolder, withCover, withFolderTiles, withNames, withoutTile } from '../src/folders.ts';
import * as rules from '../../rules/board-rules.ts';
import { allPinnedWidgets, folderTiles, normalizePinnedEntry, type PinnedEntry, type PinnedFolder } from '../src/shared/index.ts';

const tile = (widget: string, x: number, y: number, w = 4, h = 3) => ({ widget, x, y, w, h });
const folder = (key: string, x: number, y: number, subTiles: ReturnType<typeof tile>[], extra: Partial<PinnedFolder> = {}): PinnedFolder => ({ folder: key, ...extra, x, y, w: 4, h: 3, subTiles });

describe('arranging a board with folders (shell/src/folders.ts)', () => {
  it("a folder's grid replaced, a tile put into it at its first free spot, and a tile taken off on its own or out of its folder; a folder without a tile goes, and a cover tile that leaves takes the cover with it", () => {
    const layout: PinnedEntry[] = [folder('f', 0, 0, [tile('a', 0, 0), tile('b', 4, 0)], { groupTitle: 'F', cover: 'a' }), tile('other', 4, 0)];
    expect(withFolderTiles(layout, 'f', [tile('b', 0, 0)])).toEqual([{ folder: 'f', groupTitle: 'F', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('b', 0, 0)] }, tile('other', 4, 0)]);
    expect(withFolderTiles(layout, 'f', [])).toEqual([tile('other', 4, 0)]);
    expect((addToFolder(layout, 'f', 'c', { w: 4, h: 3 })[0] as PinnedFolder).subTiles).toEqual([tile('a', 0, 0), tile('b', 4, 0), tile('c', 8, 0)]);
    expect(withoutTile(layout, 'other')).toEqual([layout[0]]);
    expect(withoutTile(layout, 'a')).toEqual([{ folder: 'f', groupTitle: 'F', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('b', 4, 0)] }, tile('other', 4, 0)]);
    expect(withoutTile(withoutTile(layout, 'a'), 'b')).toEqual([tile('other', 4, 0)]);
  });

  it("a folder's key from its name: umlauts and ß written out, accents dropped, blanks a hyphen, at most 40 characters, free of the board's names but for the tile it is made with", () => {
    expect(folderKeyFor('Küche & Bäder', new Set())).toBe('kueche-baeder');
    expect(folderKeyFor('  Straße  Café ', new Set())).toBe('strasse-cafe');
    expect(folderKeyFor('!!!', new Set())).toBe('folder');
    expect(folderKeyFor('x'.repeat(60), new Set())).toBe('x'.repeat(40));
    expect(folderKeyFor('Family', new Set(['family', 'family-2']))).toBe('family-3');
    expect(folderKeyFor('Todo', new Set(['todo']), 'todo')).toBe('todo');
    expect(folderKeyFor('x'.repeat(60), new Set(['x'.repeat(40)]))).toBe(`${'x'.repeat(38)}-2`);
  });

  it('a tile made into a folder, put into one, taken out of one, the last one out; the cover chosen and given back to the page; the folder renamed and dissolved', () => {
    const board: PinnedEntry[] = [tile('a', 0, 0, 4, 2), tile('b', 4, 0), folder('f', 8, 0, [tile('c', 0, 0, 6, 3)], { groupTitle: 'F' })];
    const made = newFolderWith(board, 'a', 'family', 'Family')!;
    expect(made[0]).toEqual({ folder: 'family', groupTitle: 'Family', x: 0, y: 0, w: 3, h: 3, subTiles: [tile('a', 0, 0, 4, 2)] });
    expect(newFolderWith(board, 'c', 'x', 'X')).toBeNull();
    const moved = moveIntoFolder(board, 'b', 'f')!;
    expect(moved).toEqual([tile('a', 0, 0, 4, 2), { folder: 'f', groupTitle: 'F', x: 8, y: 0, w: 4, h: 3, subTiles: [tile('c', 0, 0, 6, 3), tile('b', 6, 0)] }]);
    expect(moveIntoFolder(moved, 'b', 'f')).toBeNull();
    expect(moveIntoFolder(board, 'b', 'nothing')).toBeNull();
    const out = takeOutOfFolder(moved, 'c')!;
    expect(out).toEqual([tile('a', 0, 0, 4, 2), { folder: 'f', groupTitle: 'F', x: 8, y: 0, w: 4, h: 3, subTiles: [tile('b', 6, 0)] }, tile('c', 0, 2, 6, 3)]);
    expect(takeOutOfFolder(out, 'b')).toEqual([tile('a', 0, 0, 4, 2), tile('c', 0, 2, 6, 3), tile('b', 6, 0)]);
    expect(takeOutOfFolder(board, 'a')).toBeNull();
    const covered = withCover(moved, 'f', 'b')!;
    expect((covered[1] as PinnedFolder).cover).toBe('b');
    expect(withCover(moved, 'f', 'a')).toBeNull();
    expect((withCover(covered, 'f', null)![1] as PinnedFolder).cover).toBeUndefined();
    const nameless = renamed(covered, 'f', '')!;
    expect((nameless[1] as PinnedFolder).groupTitle).toBeUndefined();
    expect(withCover(nameless, 'f', null)).toBeNull();
    expect(renamed(moved, 'f', '  ')).toBeNull();
    expect(renamed(moved, 'f', 'x'.repeat(61))).toBeNull();
    expect((renamed(moved, 'f', ' Garden ')![1] as PinnedFolder).groupTitle).toBe('Garden');
    expect(dissolved(covered, 'f')).toEqual([tile('a', 0, 0, 4, 2), tile('b', 4, 0), tile('c', 0, 3, 6, 3)]);
    // A folder named by its cover tile that leaves keeps that tile's title as its name.
    const left = takeOutOfFolder(nameless, 'b')!;
    expect((withNames(nameless, left, (w) => ({ b: 'Bills' })[w])[1] as PinnedFolder).groupTitle).toBe('Bills');
  });
});

describe('a tile taken off, put back where it was (shell/src/folders.ts)', () => {
  const board: PinnedEntry[] = [tile('a', 0, 0), folder('f', 4, 0, [tile('b', 0, 0), tile('c', 4, 0)], { groupTitle: 'F', cover: 'b' }), tile('d', 0, 3)];

  it('on the board and in a folder: the same place, turn and cover', () => {
    expect(putBackAt(withoutTile(board, 'a'), board, 'a')).toEqual(board);
    expect(putBackAt(withoutTile(board, 'c'), board, 'c')).toEqual(board);
    expect(putBackAt(withoutTile(board, 'b'), board, 'b')).toEqual(board);
    // On the board again by another way, or never there: nothing to put back.
    expect(putBackAt(board, board, 'a')).toBeNull();
    expect(putBackAt(board, board, 'z')).toBeNull();
  });

  it('what stands there meanwhile moves down', () => {
    const now = withoutTile(board, 'a').map((entry) => ('widget' in entry && entry.widget === 'd' ? { ...entry, x: 0, y: 0 } : entry));
    const back = putBackAt(now, board, 'a')!;
    expect(back.find((entry) => 'widget' in entry && entry.widget === 'a')).toEqual(tile('a', 0, 0));
    expect(back.find((entry) => 'widget' in entry && entry.widget === 'd')).toMatchObject({ x: 0, y: board[0]!.h });
  });

  it('a folder that went with its last tile comes back with it; one that was dissolved does not, and the tile takes a free place', () => {
    const one = withoutTile(board, 'b');
    expect(putBackAt(withoutTile(one, 'c'), one, 'c')).toEqual(one);
    const apart = dissolved(withoutTile(board, 'c'), 'f')!;
    const back = putBackAt(apart, board, 'c')!;
    expect(back.some((entry) => 'folder' in entry)).toBe(false);
    expect(allPinnedWidgets(back).sort()).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('what the shared rules do with folders (rules/board-rules.ts)', () => {
  const MB = 1024 * 1024;
  const emptySubs = (bytes: number) => Array(Math.floor(bytes / 3)).fill('{}').join(',');
  const huge = `{"version":1,"title":"T","pinned":[{"folder":"f","x":0,"y":0,"w":4,"h":3,"subTiles":[${emptySubs(MB - 200)}]}]}`;

  it('the shared rules count the tiles with those of folders before they look at any: a board over the limit is no board to add to or change, and gives the merge nothing', () => {
    const started = performance.now();
    expect(rules.withTile(huge, 'new', { w: 4, h: 3 })).toBe(null);
    expect(rules.withoutTile(huge, 'main')).toBe(null);
    expect(rules.mergePinned(JSON.parse(huge).pinned, [tile('a', 0, 0)], () => true, () => true).pinned).toEqual([tile('a', 0, 0)]);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(rules.countFileTiles(JSON.parse(huge).pinned)).toBeGreaterThan(rules.BOARD_MAX_WIDGETS);
  });

  it('the shared rules know folders: no second tile of a tile in a folder; a tile taken out of its folder; the last one out takes the folder', () => {
    const board = rules.formatJson({
      version: 1,
      title: 'T',
      pinned: [folder('f', 0, 0, [tile('b', 4, 0), tile('a', 0, 0)], { groupTitle: 'F', cover: 'a' }), tile('other', 4, 0)],
      page: { pinned: [tile('a', 0, 0), tile('other', 4, 0)] },
    });
    expect(rules.withTile(board, 'a', { w: 4, h: 3 })).toBe('pinned');
    const withoutA = JSON.parse(rules.withoutTile(board, 'a')!);
    expect(withoutA.pinned).toEqual([{ folder: 'f', groupTitle: 'F', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('b', 4, 0)] }, tile('other', 4, 0)]);
    expect(withoutA.page.pinned).toEqual([tile('other', 4, 0)]);
    expect(JSON.parse(rules.withoutTile(rules.formatJson(withoutA), 'b')!).pinned).toEqual([tile('other', 4, 0)]);
  });

  it('written, a tile is five fields and a folder its own: a cover that is not among its tiles goes', () => {
    expect(normalizePinnedEntry({ ...tile('a', 0, 0), zz: 1 } as PinnedEntry)).toEqual(tile('a', 0, 0));
    expect(normalizePinnedEntry({ folder: 'f', groupTitle: ' T ', cover: 'gone', x: 0, y: 0, w: 4, h: 3, subTiles: [{ ...tile('b', 0, 0), zz: 1 } as ReturnType<typeof tile>] })).toEqual({
      folder: 'f',
      groupTitle: 'T',
      x: 0,
      y: 0,
      w: 4,
      h: 3,
      subTiles: [tile('b', 0, 0)],
    });
    // The order a person reads a folder in: its cover tile first, then by row and column.
    expect(folderTiles(folder('f', 0, 0, [tile('c', 4, 3), tile('a', 0, 0), tile('cover', 4, 0), tile('b', 0, 3)], { cover: 'cover' })).map((t) => t.widget)).toEqual(['cover', 'a', 'b', 'c']);
  });
});
