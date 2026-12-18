// Folders in the runner and in bin/board: what writes board.json besides the page's edits knows
// folders, and bin/board check applies the hub's rules to folders. bin/board cannot import the hub's
// code (it is one file without dependencies, copied into every workspace), so the last part of this
// file holds the two together, as hub/test/sites.test.ts does for the rules of a site: for each board
// below, bin/board reports an error exactly when the hub finds one, and a warning exactly when the
// hub has one.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import type { Problem } from '../../hub/src/shared/types.ts';
import { validateBoard } from '../../hub/src/validate.ts';
import { mergePinned, parseEdit, type PinnedEntry } from '../src/board-edit.ts';
import { withTile } from '../src/restore.ts';
import { cleanupTmp, runBoard, tmpDir, write } from './helpers.ts';

afterAll(cleanupTmp);

const TEMPLATE_BOARD = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../workspace-template/bin/board');
const tile = (widget: string, x: number, y: number, w = 4, h = 3) => ({ widget, x, y, w, h });
const folder = <T,>(key: string, x: number, y: number, subTiles: T[], more: Record<string, unknown> = {}) => ({ folder: key, ...more, x, y, w: 4, h: 3, subTiles });
const WIDGETS = ['fitness', 'pace', 'shoes', 'notes'];

describe('what writes board.json besides the page knows folders', () => {
  it('withTile (a restore, a take, a first publish) does not pin a widget that is in a folder a second time', () => {
    const board = { version: 1, title: 'T', pinned: [folder('running', 0, 0, [tile('gone', 0, 0)], { groupTitle: 'Running' }), tile('other', 4, 0)] };
    expect(withTile(JSON.stringify(board), 'gone', { w: 4, h: 3 })).toBe('pinned');
    // A widget that is nowhere yet still gets its tile, beside the board's own entries only.
    const placed = withTile(JSON.stringify(board), 'new', { w: 4, h: 3 });
    expect(typeof placed === 'string' && JSON.parse(placed).pinned.at(-1)).toEqual(tile('new', 8, 0));
  });

  it('mergePinned keeps a folder the builder just wrote, with those of its tiles that the page does not name', () => {
    const fromFile = [
      tile('a', 0, 0),
      folder('fresh', 4, 0, [tile('inner', 0, 0), tile('a', 4, 0), tile('seen', 8, 0), tile('late', 0, 0), { widget: 'bad', x: 10, y: 0, w: 4, h: 1 }], { groupTitle: '  Running ', cover: 'inner' }),
    ];
    const page = [tile('a', 0, 0)];
    const unseen = (w: string) => ['inner', 'late', 'bad', 'a'].includes(w);
    const merged = mergePinned(fromFile, page, unseen, () => true);
    // "a" is the page's (named), "seen" the page has shown and the user left out, "bad" is outside the grid.
    expect(merged.pinned).toEqual([tile('a', 0, 0), folder('fresh', 4, 0, [tile('inner', 0, 0), tile('late', 0, 3)], { groupTitle: 'Running', cover: 'inner' })]);
    expect(merged.kept).toEqual(['inner', 'late']);
  });

  it('mergePinned adds a tile the builder just put into a folder the page has; a wrong name is left out', () => {
    const fromFile = [folder('run', 0, 0, [tile('old', 0, 0), tile('new', 0, 0)], { groupTitle: 'x'.repeat(61) })];
    const page: PinnedEntry[] = [folder('run', 0, 0, [tile('old', 0, 0)], { groupTitle: 'Running' })];
    const merged = mergePinned(fromFile, page, (w) => w === 'new', () => true);
    expect(merged.pinned).toEqual([folder('run', 0, 0, [tile('old', 0, 0), tile('new', 0, 3)], { groupTitle: 'Running' })]);
    expect(merged.kept).toEqual(['new']);
    const fresh = mergePinned([folder('m2', 0, 0, [tile('one', 0, 0)], { groupTitle: 'x'.repeat(61) })], [], () => true, () => true);
    expect(fresh.pinned).toEqual([folder('m2', 0, 0, [tile('one', 0, 0)])]);
  });

  it('a folder goes with its last tile, and its cover with the cover tile', () => {
    const page: PinnedEntry[] = [folder('run', 0, 0, [tile('gone', 0, 0)], { groupTitle: 'Running' }), folder('two', 4, 0, [tile('gone2', 0, 0), tile('stays', 4, 0)], { cover: 'gone2' })];
    const merged = mergePinned([], page, () => false, (w) => !w.startsWith('gone'));
    expect(merged.pinned).toEqual([folder('two', 4, 0, [tile('stays', 4, 0)])]);
    expect(merged.dropped).toEqual(['gone', 'gone2']);
  });

  it('the parser counts the tiles of folders with the tiles before it looks at any', () => {
    const subTiles = Array.from({ length: 200 }, () => ({}));
    expect(parseEdit({ layout: { pinned: [folder('a', 0, 0, subTiles)] } })).toEqual({ error: '"pinned" has more than 200 tiles including the tiles of folders' });
  });
});

/** A workspace with bin/board, these widgets and this board.json. */
function workspace(board: unknown, widgets = WIDGETS): string {
  const dir = tmpDir('board-tiles-');
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.copyFileSync(TEMPLATE_BOARD, path.join(dir, 'bin/board'));
  fs.chmodSync(path.join(dir, 'bin/board'), 0o755);
  write(dir, 'board.json', JSON.stringify(board));
  write(dir, 'theme.json', JSON.stringify({ version: 1 }));
  for (const w of widgets) {
    write(dir, `widgets/${w}/widget.json`, JSON.stringify({ version: 1, title: w }));
    write(dir, `widgets/${w}/index.html`, '<!doctype html><html><body><p id="x"></p><script>board.onData(function (d) { document.getElementById("x").textContent = d ? "y" : "n"; });</script></body></html>');
  }
  return dir;
}

/** What bin/board check says of board.json with the hub out of reach: its lines by level. */
async function localCheck(board: unknown, widgets = WIDGETS): Promise<{ errors: string[]; warnings: string[]; out: string }> {
  const result = await runBoard(workspace(board, widgets), ['check'], { BOARD_HUB_URL: 'http://127.0.0.1:9', BOARD_TOKEN: 'test-token' });
  const lines = result.stdout.split('\n');
  const of = (level: string) => lines.filter((l) => l.startsWith(level) && /\sboard\.json\s/.test(l)).map((l) => l.replace(/^\S+\s+board\.json\s+/, ''));
  return { errors: of('error'), warnings: of('warning'), out: result.stdout };
}

describe('bin/board check and the hub agree on tiles and folders', () => {
  const many = Array.from({ length: 201 }, (_, i) => tile(`w${i}`, (i % 3) * 4, Math.floor(i / 3) * 3));
  /** A board, what bin/board must name in its report (each a part of a line), and what it must not. */
  const cases: [string, unknown, string[], string[]?][] = [
    ['two valid folders, one named and one with a cover, a shared widget in a folder', [folder('running', 0, 0, [tile('pace', 0, 0, 6), tile('@bob/shoes', 6, 0, 6)], { groupTitle: 'Running' }), folder('notes', 4, 0, [tile('notes', 0, 0), tile('fitness', 4, 0)], { cover: 'notes' }), tile('shoes', 8, 0)], []],
    ['a folder with both a name and a cover', [folder('running', 0, 0, [tile('pace', 0, 0), tile('fitness', 4, 0)], { groupTitle: 'Running', cover: 'pace' }), tile('shoes', 4, 0), tile('notes', 8, 0)], []],
    ['a folder with neither a name nor a cover', [folder('running', 0, 0, [tile('pace', 0, 0)]), tile('fitness', 4, 0), tile('shoes', 8, 0), tile('notes', 0, 3)], ['neither "groupTitle" nor "cover"']],
    ['an empty list of tiles', [folder('running', 0, 0, [], { groupTitle: 'Running' }), tile('fitness', 4, 0), tile('notes', 8, 0), tile('pace', 0, 3), tile('shoes', 4, 3)], ['has no tile that is shown']],
    ['the shape from before folders: a tile with "subTiles", its title and its way of showing', [{ ...tile('fitness', 0, 0), groupTitle: 'Running', subMode: 'tabs', subTiles: [tile('@bob/pace', 0, 0)] }, tile('pace', 4, 0), tile('shoes', 8, 0), tile('notes', 0, 3)], ['has "widget" and "subTiles"'], ['subMode', 'is not a field']],
    // The hub names a widget only for a tile it shows, so the tile it leaves out is the one to blame.
    ['the first tile is no tile (x is text), a later one of the same widget', [{ widget: 'fitness', x: 'left', y: 0, w: 4, h: 3 }, tile('fitness', 4, 0), tile('pace', 8, 0), tile('shoes', 0, 3), tile('notes', 4, 3)], ['x must be an integer'], ['pinned twice']],
    ['the first tile overlaps an earlier one, a later one of the same widget', [tile('pace', 0, 0), tile('fitness', 0, 0), tile('fitness', 4, 0), tile('shoes', 8, 0), tile('notes', 0, 3)], ['"pace" (pinned[0]) and "fitness" (pinned[1]) overlap'], ['pinned twice']],
    ['a tile of a folder that overlaps another, a later tile of the same widget', [folder('f', 0, 0, [tile('pace', 0, 0), tile('fitness', 0, 0)], { groupTitle: 'F' }), tile('fitness', 4, 0), tile('shoes', 8, 0), tile('notes', 0, 3)], ['overlap'], ['pinned twice']],
    ['a folder that overlaps a tile', [tile('notes', 0, 0), folder('f', 0, 0, [tile('pace', 0, 0)], { groupTitle: 'F' }), tile('fitness', 4, 0), tile('shoes', 8, 0)], ['overlap']],
    ['a name of 61 characters', [folder('f', 0, 0, [tile('pace', 0, 0)], { groupTitle: 'x'.repeat(61) }), tile('fitness', 4, 0), tile('shoes', 8, 0), tile('notes', 0, 3)], ['groupTitle']],
    ['an empty name', [folder('f', 0, 0, [tile('pace', 0, 0)], { groupTitle: ' ' }), tile('fitness', 4, 0), tile('shoes', 8, 0), tile('notes', 0, 3)], ['groupTitle']],
    ['a cover that is not one of its tiles', [folder('f', 0, 0, [tile('pace', 0, 0)], { cover: 'notes' }), tile('fitness', 4, 0), tile('shoes', 8, 0), tile('notes', 0, 3)], ['cover']],
    ['subMode on a folder', [folder('f', 0, 0, [tile('pace', 0, 0)], { groupTitle: 'F', subMode: 'tabs' }), tile('fitness', 4, 0), tile('shoes', 8, 0), tile('notes', 0, 3)], ['subMode']],
    ['subTiles that is not a list', [folder('f', 0, 0, 'pace' as unknown as unknown[], { groupTitle: 'F' }), tile('pace', 4, 0), tile('fitness', 8, 0), tile('shoes', 0, 3), tile('notes', 4, 3)], ['subTiles must be']],
    ['a key that is no name', [folder('Run Club', 0, 0, [tile('pace', 0, 0)], { groupTitle: 'F' }), tile('fitness', 4, 0), tile('shoes', 8, 0), tile('notes', 0, 3)], ['must be a folder\'s key']],
    ['a key twice', [folder('f', 0, 0, [tile('pace', 0, 0)], { groupTitle: 'F' }), folder('f', 4, 0, [tile('fitness', 0, 0)], { groupTitle: 'G' }), tile('shoes', 8, 0), tile('notes', 0, 3)], ['again']],
    ['both "folder" and "widget"', [{ ...folder('f', 0, 0, [tile('pace', 0, 0)], { groupTitle: 'F' }), widget: 'fitness' }, tile('fitness', 4, 0), tile('shoes', 8, 0), tile('notes', 0, 3)], ['has both']],
    ['a key that is the name of a tile outside the folder', [folder('notes', 0, 0, [tile('pace', 0, 0)], { groupTitle: 'F' }), tile('notes', 4, 0), tile('fitness', 8, 0), tile('shoes', 0, 3)], ['the name of a tile outside it']],
    ['a key that is the name of a tile in the folder', [folder('notes', 0, 0, [tile('notes', 0, 0), tile('pace', 4, 0)], { cover: 'notes' }), tile('fitness', 4, 0), tile('shoes', 8, 0)], []],
    ['a folder in a folder', [folder('f', 0, 0, [tile('pace', 0, 0), folder('g', 4, 0, [tile('shoes', 0, 0)])], { groupTitle: 'F' }), tile('fitness', 4, 0), tile('shoes', 8, 0), tile('notes', 0, 3)], ['holds tiles, never a folder']],
    ['an unknown widget in a folder', [folder('f', 0, 0, [tile('ghost', 0, 0), tile('pace', 4, 0)], { groupTitle: 'F' }), tile('fitness', 4, 0), tile('shoes', 8, 0), tile('notes', 0, 3)], ['ghost']],
    ['a tile of a folder outside the grid', [folder('f', 0, 0, [tile('fitness', 0, 0), { widget: 'pace', x: 10, y: 0, w: 4, h: 3 }], { groupTitle: 'F' }), tile('shoes', 4, 0), tile('notes', 8, 0)], ['x + w']],
    ['a tile of a folder too high', [folder('f', 0, 0, [tile('fitness', 0, 0), tile('pace', 4, 0, 4, 49)], { groupTitle: 'F' }), tile('shoes', 4, 0), tile('notes', 8, 0)], ['h at most 48']],
    ['a tile of a folder that is no tile', [folder('f', 0, 0, [tile('fitness', 0, 0), {}], { groupTitle: 'F' }), tile('pace', 4, 0), tile('shoes', 8, 0), tile('notes', 0, 3)], ['needs "widget"']],
    ['a widget on the board and in a folder', [folder('f', 0, 0, [tile('pace', 0, 0)], { groupTitle: 'F' }), tile('pace', 4, 0), tile('fitness', 8, 0), tile('shoes', 0, 3), tile('notes', 4, 3)], ['pinned twice']],
    ['a widget in two folders', [folder('f', 0, 0, [tile('pace', 0, 0)], { groupTitle: 'F' }), folder('g', 4, 0, [tile('pace', 0, 0)], { groupTitle: 'G' }), tile('fitness', 8, 0), tile('shoes', 0, 3), tile('notes', 4, 3)], ['pinned twice']],
    ['a widget twice on the board', [tile('fitness', 0, 0), tile('fitness', 4, 0), tile('pace', 8, 0), tile('shoes', 0, 3), tile('notes', 4, 3)], ['pinned twice']],
    ['an unknown field of a tile in a folder', [folder('f', 0, 0, [{ ...tile('pace', 0, 0), colour: 'red' }], { groupTitle: 'F' }), tile('fitness', 4, 0), tile('shoes', 8, 0), tile('notes', 0, 3)], ['colour']],
    // References to another person's widget have no widget folder here; a malformed one is no tile.
    ['references on the board and in a folder', [tile('@bob/notes', 0, 0), folder('f', 4, 0, [tile('@bob/pace', 0, 0)], { groupTitle: 'F' }), tile('fitness', 8, 0), tile('pace', 0, 3), tile('shoes', 4, 3), tile('notes', 8, 3)], []],
    ['malformed references, and a name that is no widget name', [tile('@Bob/notes', 0, 0), folder('f', 4, 0, [tile('@bob', 0, 0), tile('fitness', 4, 0)], { groupTitle: 'F' }), tile('bob/notes', 8, 0), tile('pace', 0, 3), tile('shoes', 4, 3), tile('notes', 8, 3)], ['"@Bob/notes" is not a valid reference', '"@bob" is not a valid reference', 'unknown widget "bob/notes"'], ['pinned twice']],
    ['a reference twice, on the board and in a folder', [tile('@bob/notes', 0, 0), folder('f', 4, 0, [tile('@bob/notes', 0, 0)], { groupTitle: 'F' }), tile('fitness', 8, 0), tile('pace', 0, 3), tile('shoes', 4, 3), tile('notes', 8, 3)], ['pinned twice']],
    // The phone's own order: a whole number from 0 to 200 on a tile, a folder and a tile in a folder.
    ['places on a phone on a tile, a folder and a tile in a folder', [{ ...tile('notes', 0, 0), phone: 2 }, folder('f', 4, 0, [{ ...tile('pace', 0, 0), phone: 0 }, { ...tile('fitness', 4, 0), phone: 200 }], { groupTitle: 'F', phone: 0 }), { ...tile('shoes', 8, 0), phone: 1 }], []],
    ['places on a phone that are not whole numbers from 0 to 200', [{ ...tile('notes', 0, 0), phone: 1.5 }, folder('f', 4, 0, [{ ...tile('pace', 0, 0), phone: 201 }], { groupTitle: 'F', phone: 'first' }), { ...tile('shoes', 8, 0), phone: -1 }, tile('fitness', 0, 3)], ['pinned[0].phone must be a whole number from 0 to 200', 'pinned[1].phone must', 'pinned[1].subTiles[0].phone must', 'pinned[2].phone must']],
    // A tile's collapse: true or false on a tile and on a tile in a folder; a folder has none.
    ['collapses on a tile and a tile in a folder', [{ ...tile('notes', 0, 0), collapsed: true }, folder('f', 4, 0, [{ ...tile('pace', 0, 0), collapsed: false }], { groupTitle: 'F' }), tile('shoes', 8, 0), tile('fitness', 0, 3)], []],
    ['collapses that are not true or false, and one on a folder', [{ ...tile('notes', 0, 0), collapsed: 'yes' }, folder('f', 4, 0, [{ ...tile('pace', 0, 0), collapsed: 1 }], { groupTitle: 'F', collapsed: true }), tile('shoes', 8, 0), tile('fitness', 0, 3)], ['pinned[0].collapsed must be true or false', 'pinned[1].subTiles[0].collapsed must', 'pinned[1].collapsed is not']],
    ['206 tiles with the tiles of a folder', [folder('f', 0, 0, many, { groupTitle: 'F' }), tile('fitness', 4, 0, 4, 1), tile('pace', 4, 1, 4, 2), tile('shoes', 8, 0), tile('notes', 0, 3)], ['206 tiles including the tiles of folders']],
  ];

  it.each(cases)('%s', async (_name, pinned, named, never = []) => {
    const board = { version: 1, title: 'T', pinned };
    const problems: Problem[] = [];
    validateBoard(board, { dirs: new Set(WIDGETS) }, problems);
    const hub = { errors: problems.filter((p) => p.level === 'error'), warnings: problems.filter((p) => p.level === 'warning') };
    const local = await localCheck(board);
    const notShown = local.warnings.filter((w) => /is not pinned in board\.json/.test(w));
    expect(notShown, local.out).toEqual([]);
    expect(local.errors.length > 0, `errors\nhub: ${hub.errors.map((p) => p.message).join(' | ')}\nbin/board:\n${local.out}`).toBe(hub.errors.length > 0);
    expect(local.warnings.length > 0, `warnings\nhub: ${hub.warnings.map((p) => p.message).join(' | ')}\nbin/board:\n${local.out}`).toBe(hub.warnings.length > 0);
    for (const part of named) expect(local.out).toContain(part);
    for (const part of never) expect(local.out).not.toContain(part);
    if (named.length === 0) expect(local.out).toContain('Local files: no problems.');
  });

  it("the page's own arrangement has no folders: both warn of a tile's extra fields and leave a folder out", async () => {
    const board = { version: 1, title: 'T', pinned: WIDGETS.map((w, i) => tile(w, (i % 3) * 4, Math.floor(i / 3) * 3)), page: { pinned: [{ ...tile('fitness', 0, 0), subTiles: [tile('pace', 0, 0)] }, folder('f', 4, 0, [tile('notes', 0, 0)], { groupTitle: 'F' })] } };
    const problems: Problem[] = [];
    validateBoard(board, { dirs: new Set(WIDGETS) }, problems);
    const local = await localCheck(board);
    expect(local.errors.length > 0, local.out).toBe(problems.some((p) => p.level === 'error'));
    expect(local.warnings.length > 0, local.out).toBe(problems.some((p) => p.level === 'warning'));
    expect(local.out).toContain('page.pinned[0].subTiles is not a field of a tile and is ignored');
    expect(local.out).toContain('page.pinned[1] is a folder, and the page has none');
  });

  it("the page's own arrangement has no place on a phone: both warn of it as of any other field", async () => {
    const board = { version: 1, title: 'T', pinned: WIDGETS.map((w, i) => tile(w, (i % 3) * 4, Math.floor(i / 3) * 3)), page: { pinned: [{ ...tile('fitness', 0, 0), phone: 0 }] } };
    const problems: Problem[] = [];
    validateBoard(board, { dirs: new Set(WIDGETS) }, problems);
    expect(problems.map((p) => [p.level, p.message])).toEqual([['warning', 'page.pinned[0].phone is not a known field and is ignored']]);
    const local = await localCheck(board);
    expect(local.out).toContain('page.pinned[0].phone is not a field of a tile and is ignored');
  });

  it('bin/board widgets names the folder of each tile in one, and shared widgets in folders', async () => {
    const dir = workspace({ version: 1, title: 'T', pinned: [folder('running', 0, 0, [tile('pace', 0, 0), tile('@bob/shoes', 4, 0)], { groupTitle: 'Running' }), tile('notes', 4, 0), tile('fitness', 8, 0)] }, ['fitness', 'pace', 'notes']);
    const result = await runBoard(dir, ['widgets'], { BOARD_HUB_URL: 'http://127.0.0.1:9', BOARD_TOKEN: 'test-token' });
    expect(result.stdout).toMatch(/^ {2}pace\s+"pace"\s+pinned in the folder "running"$/m);
    expect(result.stdout).toMatch(/^ {2}fitness\s+"fitness"\s+pinned$/m);
    expect(result.stdout).toContain('@bob/shoes (in the folder "running")');
  });
});
