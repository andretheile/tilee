// A tile collapsed to its bar: `collapsed` on a tile of `pinned` and on a tile of a folder, the person's
// choice (true collapsed, false open, none by itself). The check of board.json and what it ignores,
// what writes keep it (the shared merge, the page's folder commands, the page's own edit), the layout
// through PUT /api/layout to the runner, and where the wide grid draws the tiles while some are
// collapsed (stackedPlaces).

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dissolved, moveIntoFolder, newFolderWith, takeOutOfFolder, withCollapsed, withFolderTiles } from '../../shell/src/folders.ts';
import * as rules from '@tilee/rules/board-rules';
import { normalizePinnedEntry, stackedPlaces, type GridLength, type PinnedEntry, type Problem } from '../src/shared/types.ts';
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

/** The grid's measures in pixels: a row, the gap between rows, a bar (a collapsed tile with its border). */
const ROW = 88;
const GAP = 16;
const BAR = 38;
const px = ({ rows, gaps, bars }: GridLength, bar = BAR) => rows * ROW + gaps * GAP + bars * bar;
type Box = { widget: string; x: number; y: number; w: number; h: number };
/** Where each entry is drawn, by its name, in pixels: [top, height]; with another bar's height where it is given. */
const drawnAt = (layout: readonly Box[], collapsed: readonly string[], bar = BAR): Record<string, [number, number]> =>
  Object.fromEntries(
    stackedPlaces(layout, (e) => collapsed.includes(e.widget)).map((place, i) => [layout[i]!.widget, [Math.max(...place.top.map((l) => px(l, bar))), px(place.height, bar)]]),
  );
const tile = (widget: string, x: number, y: number, w: number, h: number) => ({ widget, x, y, w, h });
/** The top of row `y` and the height of `h` rows, in pixels. */
const row = (y: number) => y * (ROW + GAP);
const rows = (h: number) => h * ROW + (h - 1) * GAP;

describe('the wide grid while tiles are collapsed (stackedPlaces)', () => {
  it('a bar is followed one gap below by the tile that stood under it, also beside an open tile', () => {
    const layout = [tile('a', 0, 0, 4, 3), tile('open', 4, 0, 4, 3), tile('below', 0, 3, 4, 2), tile('under', 4, 3, 4, 2)];
    expect(drawnAt(layout, ['a'])).toEqual({ a: [0, BAR], open: [0, rows(3)], below: [BAR + GAP, rows(2)], under: [row(3), rows(2)] });
  });

  it('a tile under one collapsed and one open tile stays below the open one, and comes up below a shorter one', () => {
    const layout = [tile('a', 0, 0, 4, 3), tile('b', 4, 0, 4, 2), tile('wide', 0, 3, 8, 2)];
    // b is open and ends at row 2: wide asks for one row and a gap more below it than below a's bar.
    expect(drawnAt(layout, ['a'])).toEqual({ a: [0, BAR], b: [0, rows(2)], wide: [rows(2) + GAP + row(1), rows(2)] });
    expect(drawnAt(layout, ['a', 'b'])).toEqual({ a: [0, BAR], b: [0, BAR], wide: [BAR + GAP + row(1), rows(2)] });
  });

  it('a chain of collapsed tiles: each bar one gap below the one above it, and what follows one gap below the last', () => {
    const layout = [tile('top', 0, 0, 4, 2), tile('mid', 0, 2, 4, 3), tile('low', 0, 5, 4, 2), tile('side', 4, 0, 4, 6)];
    expect(drawnAt(layout, ['top', 'mid'])).toEqual({ top: [0, BAR], mid: [BAR + GAP, BAR], low: [2 * (BAR + GAP), rows(2)], side: [0, rows(6)] });
    expect(drawnAt(layout, ['top', 'mid', 'low'])).toEqual({ top: [0, BAR], mid: [BAR + GAP, BAR], low: [2 * (BAR + GAP), BAR], side: [0, rows(6)] });
  });

  it('a gap a person left stays: above the first tile, and a full row for each row between a tile and the one below it', () => {
    const layout = [tile('a', 0, 2, 4, 3), tile('below', 0, 7, 4, 2), tile('side', 4, 0, 4, 2)];
    expect(drawnAt(layout, ['a'])).toEqual({ a: [row(2), BAR], below: [row(2) + BAR + GAP + row(2), rows(2)], side: [0, rows(2)] });
    expect(drawnAt(layout, ['side'])).toEqual({ a: [row(2), rows(3)], below: [row(7), rows(2)], side: [0, BAR] });
  });

  it('which of the columns asks the lowest depends on the measures: both stay, and the page draws the larger', () => {
    // Three bars of one row in the first column; a bar of two rows and the row the person left under it in the other.
    const layout = [tile('a', 0, 0, 2, 1), tile('b', 0, 1, 2, 1), tile('c', 0, 2, 2, 1), tile('d', 2, 0, 2, 2), tile('below', 0, 3, 4, 1)];
    const bars = ['a', 'b', 'c', 'd'];
    expect(stackedPlaces(layout, (e) => bars.includes(e.widget))[4]!.top).toEqual([
      { rows: 0, gaps: 3, bars: 3 },
      { rows: 1, gaps: 2, bars: 1 },
    ]);
    // Bars of 38 pixels: the three bars end lower; bars of 32 (compact): the bar and the row left under it.
    expect(drawnAt(layout, bars)['below']).toEqual([3 * BAR + 3 * GAP, ROW]);
    expect(drawnAt(layout, bars, 32)['below']).toEqual([ROW + 32 + 2 * GAP, ROW]);
  });

  it('nothing overlaps, nothing is drawn lower than its rows, and with nothing collapsed every entry stands where its rows are', () => {
    const layout = [tile('a', 0, 0, 6, 4), tile('b', 6, 0, 3, 2), tile('c', 9, 0, 3, 5), tile('d', 6, 2, 3, 2), tile('e', 0, 4, 9, 2), tile('f', 3, 6, 9, 1), tile('g', 0, 7, 4, 3)];
    for (const bar of [32, BAR, 46]) {
      for (const collapsed of [['a'], ['b', 'd'], ['c', 'e'], ['a', 'b', 'c', 'd', 'e', 'f', 'g']]) {
        const drawn = drawnAt(layout, collapsed, bar);
        for (const p of layout) {
          const [top, height] = drawn[p.widget] as [number, number];
          expect(top).toBeLessThanOrEqual(row(p.y));
          expect(height).toBe(collapsed.includes(p.widget) ? bar : rows(p.h));
          for (const q of layout) {
            if (q === p || q.x >= p.x + p.w || p.x >= q.x + q.w || q.y < p.y) continue;
            // q is below p in a column they share: at least a gap below p's end.
            expect(drawn[q.widget]![0], `${q.widget} below ${p.widget} with ${collapsed}`).toBeGreaterThanOrEqual(top + height + GAP);
          }
        }
      }
    }
    expect(drawnAt(layout, [])).toEqual(Object.fromEntries(layout.map((p) => [p.widget, [row(p.y), rows(p.h)]])));
  });

  it("a folder's page: its tiles follow the same rule", () => {
    const folder = { folder: 'home', x: 0, y: 0, w: 6, h: 3, subTiles: [tile('lights', 0, 0, 3, 2), tile('clock', 3, 0, 3, 3), tile('plan', 0, 3, 6, 2)] };
    expect(drawnAt(folder.subTiles, ['lights'])).toEqual({ lights: [0, BAR], clock: [0, rows(3)], plan: [rows(3) + GAP, rows(2)] });
    // The row the person left under lights stays.
    expect(drawnAt(folder.subTiles, ['lights', 'clock'])).toEqual({ lights: [0, BAR], clock: [0, BAR], plan: [BAR + GAP + row(1), rows(2)] });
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
