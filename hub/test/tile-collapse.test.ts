// A tile collapsed to its bar: `collapsed` on a tile of `pinned` and on a tile of a folder, the person's
// choice (true collapsed, false open, none by itself). The check of board.json and what it ignores,
// what writes keep it (the shared merge, the page's folder commands, the page's own edit), the layout
// through PUT /api/layout to the runner, and where the wide grid draws the tiles while some are
// collapsed (collapsedPlaces).

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dissolved, moveIntoFolder, newFolderWith, takeOutOfFolder, withCollapsed, withFolderTiles } from '../../shell/src/folders.ts';
import * as rules from '@tilee/rules/board-rules';
import { barRows, collapsedPlaces, normalizePinnedEntry, type PinnedEntry, type Problem } from '../src/shared/types.ts';
import { validateBoard } from '../src/validate.ts';
import { boardFiles, removeTempDirs } from './helpers.ts';
import { createWorld, type World } from './world.ts';

afterAll(removeTempDirs);

const check = (raw: Record<string, unknown>, dirs = ['todo', 'notes', 'clock']) => {
  const problems: Problem[] = [];
  const board = validateBoard({ version: 1, title: 'T', ...raw }, { dirs: new Set(dirs) }, problems);
  return { board, messages: problems.map((p) => [p.level, p.message]) };
};

describe('the check of `collapsed`', () => {
  it('keeps true and false on a tile and on a tile in a folder, and ignores any other value with a warning', () => {
    const { board, messages } = check({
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
      expect(check({ pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3, collapsed: bad }] }).board.pinned).toEqual([{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }]);
    }
  });

  it("a folder and the page's arrangement have none: there it is a field the hub does not know", () => {
    const { board, messages } = check({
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

  it('written, a tile keeps it, in a folder too', () => {
    expect(normalizePinnedEntry({ widget: 'a', x: 0, y: 0, w: 4, h: 3, collapsed: false })).toEqual({ widget: 'a', x: 0, y: 0, w: 4, h: 3, collapsed: false });
    expect(normalizePinnedEntry({ folder: 'f', groupTitle: 'F', x: 0, y: 0, w: 4, h: 3, subTiles: [{ widget: 'a', x: 0, y: 0, w: 4, h: 3, collapsed: true }] })).toEqual({
      folder: 'f',
      groupTitle: 'F',
      x: 0,
      y: 0,
      w: 4,
      h: 3,
      subTiles: [{ widget: 'a', x: 0, y: 0, w: 4, h: 3, collapsed: true }],
    });
  });
});

const t = (widget: string, x: number, y: number, collapsed?: boolean) => ({ widget, x, y, w: 4, h: 2, ...(collapsed === undefined ? {} : { collapsed }) });

describe("the page's writes keep it", () => {
  const board: PinnedEntry[] = [t('a', 0, 0, true), { folder: 'f', groupTitle: 'F', x: 4, y: 0, w: 4, h: 3, subTiles: [t('b', 0, 0, false), t('c', 4, 0)] }];

  it("the person's choice is set on the tile, on the board or in a folder, and nothing else changes", () => {
    expect(withCollapsed(board, 'c', true)).toEqual([board[0], { ...board[1], subTiles: [t('b', 0, 0, false), t('c', 4, 0, true)] }]);
    expect(withCollapsed(board, 'a', false)).toEqual([t('a', 0, 0, false), board[1]]);
    expect(withCollapsed(board, 'a', false)[1]).toBe(board[1]);
  });

  it('a choice that is what the tile is by itself takes the field away, on the board and in a folder', () => {
    expect(withCollapsed(board, 'a', null)).toEqual([t('a', 0, 0), board[1]]);
    expect(withCollapsed(board, 'b', null)).toEqual([board[0], { ...board[1], subTiles: [t('b', 0, 0), t('c', 4, 0)] }]);
    expect(withCollapsed(board, 'c', null)).toEqual(board);
  });

  it("a tile into a folder, out of one, made into one or out of a dissolved one takes its own; a folder's tiles changed keep theirs", () => {
    const into = moveIntoFolder(board, 'a', 'f')!;
    expect((into[0] as { subTiles: object[] }).subTiles[2]).toEqual({ widget: 'a', x: 8, y: 0, w: 4, h: 2, collapsed: true });
    expect(takeOutOfFolder(board, 'b')!.find((e) => 'widget' in e && e.widget === 'b')).toMatchObject({ collapsed: false });
    expect(newFolderWith(board, 'a', 'g', 'G')![0]).toMatchObject({ folder: 'g', subTiles: [{ widget: 'a', collapsed: true }] });
    expect(newFolderWith(board, 'a', 'g', 'G')![0]).not.toHaveProperty('collapsed');
    expect(dissolved(board, 'f')!.filter((e) => 'widget' in e && e.widget !== 'a')).toMatchObject([{ widget: 'b', collapsed: false }, { widget: 'c' }]);
    expect(dissolved(board, 'f')!.find((e) => 'widget' in e && e.widget === 'c')).not.toHaveProperty('collapsed');
    expect(withFolderTiles(board, 'f', [t('b', 0, 2, false), t('c', 4, 0, true)])[1]).toMatchObject({ subTiles: [t('b', 0, 2, false), t('c', 4, 0, true)] });
  });
});

describe('the shared merge keeps it', () => {
  it("the page's tiles keep theirs, a folder's tiles too; a tile the builder pinned meanwhile keeps the one it wrote when it is true or false, and none else", () => {
    const page = [t('a', 0, 0, true), { folder: 'f', groupTitle: 'F', x: 4, y: 0, w: 4, h: 3, subTiles: [t('b', 0, 0, false)] }];
    const file = [...page, t('new', 8, 0, false), { widget: 'odd', x: 0, y: 6, w: 4, h: 2, collapsed: 'x' }];
    const merged = rules.mergePinned(file, page, (w) => w === 'new' || w === 'odd', () => true);
    expect(merged.pinned).toEqual([...page, t('new', 8, 0, false), t('odd', 0, 6)]);
  });
});

/** Where each entry is drawn, by its name: [y, h]. */
const drawnAt = (layout: readonly { widget: string; x: number; y: number; w: number; h: number }[], collapsed: readonly string[]) =>
  Object.fromEntries(collapsedPlaces(layout, (e) => collapsed.includes(e.widget)).map((e) => [e.widget, [e.y, e.h]]));
const tile = (widget: string, x: number, y: number, w: number, h: number) => ({ widget, x, y, w, h });

describe('the wide grid while tiles are collapsed', () => {
  it('a collapsed tile is one row high and what stands below it in its columns moves up by what that freed', () => {
    const layout = [tile('a', 0, 0, 4, 3), tile('b', 4, 0, 4, 3), tile('below', 0, 3, 4, 2), tile('under', 0, 5, 8, 2)];
    expect(drawnAt(layout, ['a'])).toEqual({ a: [0, 1], b: [0, 3], below: [1, 2], under: [5, 2] });
    expect(drawnAt(layout, ['a', 'b'])).toEqual({ a: [0, 1], b: [0, 1], below: [1, 2], under: [3, 2] });
  });

  it('a tile below two goes up only as far as the lower of them lets it: a tile beside a collapsed one keeps it down', () => {
    const layout = [tile('a', 0, 0, 4, 3), tile('b', 4, 0, 4, 3), tile('wide', 0, 3, 8, 2)];
    expect(drawnAt(layout, ['a'])).toEqual({ a: [0, 1], b: [0, 3], wide: [3, 2] });
    expect(drawnAt(layout, ['a', 'b'])).toEqual({ a: [0, 1], b: [0, 1], wide: [1, 2] });
  });

  it('a collapsed tile below another frees its rows too: what stands below it goes up through the stack, not held by a tile higher up', () => {
    const layout = [tile('top', 0, 0, 4, 2), tile('mid', 0, 2, 4, 3), tile('low', 0, 5, 4, 2), tile('side', 4, 0, 4, 2), tile('span', 4, 2, 6, 2), tile('under', 4, 4, 4, 3)];
    expect(drawnAt(layout, ['mid'])).toEqual({ top: [0, 2], mid: [2, 1], low: [3, 2], side: [0, 2], span: [2, 2], under: [4, 3] });
    expect(drawnAt(layout, ['span'])).toEqual({ top: [0, 2], mid: [2, 3], low: [5, 2], side: [0, 2], span: [2, 1], under: [3, 3] });
    expect(drawnAt(layout, ['top', 'mid'])).toEqual({ top: [0, 1], mid: [1, 1], low: [2, 2], side: [0, 2], span: [2, 2], under: [4, 3] });
  });

  it('a gap a person left stays: above the first tile, and between a tile and the one below it', () => {
    const layout = [tile('a', 0, 2, 4, 3), tile('below', 0, 7, 4, 2), tile('side', 4, 0, 4, 2)];
    expect(drawnAt(layout, ['a'])).toEqual({ a: [2, 1], below: [5, 2], side: [0, 2] });
    expect(drawnAt(layout, ['side'])).toEqual({ a: [2, 3], below: [7, 2], side: [0, 1] });
  });

  it('nothing overlaps, nothing goes lower than it was, and with nothing collapsed every entry is the same object', () => {
    const layout = [tile('a', 0, 0, 6, 4), tile('b', 6, 0, 3, 2), tile('c', 9, 0, 3, 5), tile('d', 6, 2, 3, 2), tile('e', 0, 4, 9, 2), tile('f', 3, 6, 9, 1), tile('g', 0, 7, 4, 3)];
    const overlaps = (p: { x: number; y: number; w: number; h: number }, q: typeof p) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
    for (const collapsed of [['a'], ['b', 'd'], ['c', 'e'], ['a', 'b', 'c', 'd', 'e', 'f', 'g']]) {
      const drawn = collapsedPlaces(layout, (e) => collapsed.includes(e.widget));
      drawn.forEach((e, i) => {
        expect(e.y).toBeLessThanOrEqual(layout[i]!.y);
        expect([e.x, e.w]).toEqual([layout[i]!.x, layout[i]!.w]);
        expect(e.h).toBe(collapsed.includes(e.widget) ? 1 : layout[i]!.h);
        for (const other of drawn) if (other !== e) expect(overlaps(e, other), `${e.widget} and ${other.widget} with ${collapsed}`).toBe(false);
      });
    }
    const none = collapsedPlaces(layout, () => false);
    none.forEach((e, i) => expect(e).toBe(layout[i]));
  });
});

/** The rows drawn as high as a bar, with `collapsed` collapsed (after collapsedPlaces, as the grid draws them). */
const barsOf = (layout: readonly { widget: string; x: number; y: number; w: number; h: number }[], collapsed: readonly string[]) => {
  const isCollapsed = (e: { widget: string }) => collapsed.includes(e.widget);
  return barRows(collapsedPlaces(layout, isCollapsed), isCollapsed);
};

describe("the wide grid's rows while tiles are collapsed", () => {
  it('a row where only collapsed tiles stand is a bar high; the rows below them keep theirs', () => {
    const layout = [tile('a', 0, 0, 4, 2), tile('b', 4, 0, 4, 3), tile('c', 8, 0, 4, 1), tile('below', 0, 3, 12, 2)];
    expect(barsOf(layout, ['a', 'b', 'c'])).toEqual([0]);
  });

  it('a collapsed tile beside an open one that covers its row keeps the full row', () => {
    const layout = [tile('a', 0, 0, 4, 2), tile('open', 4, 0, 4, 2), tile('below', 0, 2, 4, 2)];
    expect(barsOf(layout, ['a'])).toEqual([]);
    expect(barsOf(layout, ['a', 'open'])).toEqual([0]);
  });

  it('a gap a person left stays a full row, also beside a collapsed tile', () => {
    // a collapsed at row 2; the rows 0 and 1 above it are empty in its columns, and only 'side' covers them.
    const layout = [tile('side', 4, 0, 4, 2), tile('a', 0, 2, 4, 3), tile('below', 0, 7, 4, 2)];
    expect(barsOf(layout, ['a'])).toEqual([2]);
    // Nothing at all in row 0: it is not a bar.
    expect(barRows([tile('a', 0, 1, 4, 1)], () => true)).toEqual([1]);
  });

  it('a tall open tile keeps every row it covers; the collapsed tiles below it make their own rows bars', () => {
    const layout = [tile('tall', 0, 0, 4, 4), tile('a', 4, 0, 4, 2), tile('b', 4, 2, 4, 2), tile('c', 0, 4, 6, 2), tile('d', 6, 4, 6, 1)];
    expect(barsOf(layout, ['a', 'b'])).toEqual([]);
    expect(barsOf(layout, ['c', 'd'])).toEqual([4]);
    expect(barsOf(layout, ['a', 'b', 'c', 'd'])).toEqual([4]);
  });

  it('with nothing collapsed no row is a bar', () => {
    const layout = [tile('a', 0, 0, 4, 2), tile('b', 4, 0, 4, 1), tile('c', 0, 3, 12, 1)];
    expect(barsOf(layout, [])).toEqual([]);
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
