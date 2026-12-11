// Main tiles and sub-tiles in the runner and in bin/board: what writes board.json besides the
// page's edits knows sub-tiles, and bin/board check applies the hub's rules to sub-tiles. bin/board
// cannot import the hub's code (it is one file without dependencies, copied into every workspace),
// so the last part of this file holds the two together,
// as hub/test/sites.test.ts does for the rules of a site: for each board below, bin/board reports
// an error exactly when the hub finds one, and a warning exactly when the hub has one.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import type { Problem } from '../../hub/src/shared/types.ts';
import { validateBoard } from '../../hub/src/validate.ts';
import { mergePinned, parseEdit, type Tile } from '../src/board-edit.ts';
import { withTile } from '../src/restore.ts';
import { cleanupTmp, runBoard, tmpDir, write } from './helpers.ts';

afterAll(cleanupTmp);

const TEMPLATE_BOARD = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../workspace-template/bin/board');
const tile = (widget: string, x: number, y: number, w = 4, h = 3) => ({ widget, x, y, w, h });
const WIDGETS = ['fitness', 'pace', 'shoes', 'notes'];

describe('what writes board.json besides the page knows sub-tiles', () => {
  it('withTile (a restore, a take, a first publish) does not pin a widget that is a sub-tile a second time', () => {
    const board = { version: 1, title: 'T', pinned: [{ ...tile('main', 0, 0), subMode: 'drill', subTiles: [tile('gone', 0, 0)] }, tile('other', 4, 0)] };
    expect(withTile(JSON.stringify(board), 'gone', { w: 4, h: 3 })).toBe('pinned');
    // A widget that is nowhere yet still gets its tile, beside the top level's tiles only.
    const placed = withTile(JSON.stringify(board), 'new', { w: 4, h: 3 });
    expect(typeof placed === 'string' && JSON.parse(placed).pinned.at(-1)).toEqual(tile('new', 8, 0));
  });

  it('mergePinned keeps a bundle the builder just wrote, with its sub-tiles that the page does not name', () => {
    const fromFile = [
      tile('a', 0, 0),
      { ...tile('fresh', 4, 0), groupTitle: '  Running ', subMode: 'tabs', subTiles: [tile('inner', 0, 0), tile('a', 4, 0), tile('seen', 8, 0), tile('late', 0, 0), { widget: 'bad', x: 10, y: 0, w: 4, h: 1 }] },
    ];
    const page = [tile('a', 0, 0)];
    const unseen = (w: string) => ['fresh', 'inner', 'late', 'bad', 'a'].includes(w);
    const merged = mergePinned(fromFile, page, unseen, () => true);
    // "a" is the page's (named), "seen" the page has shown and the user left out, "bad" is outside the grid.
    expect(merged.pinned).toEqual([tile('a', 0, 0), { ...tile('fresh', 4, 0), groupTitle: 'Running', subMode: 'tabs', subTiles: [tile('inner', 0, 0), tile('late', 0, 3)] }]);
    expect(merged.kept).toEqual(['fresh', 'inner', 'late']);
  });

  it("mergePinned adds a sub-tile the builder just put into a main tile the page has; a wrong title or mode is left out", () => {
    const fromFile = [{ ...tile('main', 0, 0), groupTitle: 'x'.repeat(61), subMode: 'Tabs', subTiles: [tile('old', 0, 0), tile('new', 0, 0)] }];
    const page: Tile[] = [{ ...tile('main', 0, 0), subMode: 'drill', subTiles: [tile('old', 0, 0)] }];
    const merged = mergePinned(fromFile, page, (w) => w === 'new', () => true);
    expect(merged.pinned).toEqual([{ ...tile('main', 0, 0), subMode: 'drill', subTiles: [tile('old', 0, 0), tile('new', 0, 3)] }]);
    expect(merged.kept).toEqual(['new']);
    const fresh = mergePinned([{ ...tile('m2', 0, 0), groupTitle: 'x'.repeat(61), subMode: 'Tabs' }], [], () => true, () => true);
    expect(fresh.pinned).toEqual([tile('m2', 0, 0)]);
  });

  it('a title and a way of showing go with the last sub-tile, in the merge and in the parser', () => {
    const page: Tile[] = [{ ...tile('main', 0, 0), groupTitle: 'Topic', subMode: 'tabs', subTiles: [tile('gone', 0, 0)] }];
    const merged = mergePinned([], page, () => false, (w) => w !== 'gone');
    expect(merged.pinned).toEqual([tile('main', 0, 0)]);
    expect(merged.dropped).toEqual(['gone']);
    expect(parseEdit({ layout: { pinned: [{ ...tile('a', 0, 0), groupTitle: 'T', subMode: 'tabs' }, { ...tile('b', 4, 0), subMode: 'drill', subTiles: [] }] } })).toEqual({ kind: 'layout', pinned: [tile('a', 0, 0), tile('b', 4, 0)] });
  });

  it('the parser counts sub-tiles with the tiles before it looks at any', () => {
    const subTiles = Array.from({ length: 400 }, () => ({}));
    expect(parseEdit({ layout: { pinned: [{ ...tile('a', 0, 0), subTiles }] } })).toEqual({ error: '"pinned" has more than 400 tiles including sub-tiles' });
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

describe('bin/board check and the hub agree on tiles and sub-tiles', () => {
  const many = Array.from({ length: 201 }, (_, i) => tile(`w${i}`, (i % 3) * 4, Math.floor(i / 3) * 3));
  /** A board, what bin/board must name in its report (each a part of a line), and what it must not. */
  const cases: [string, unknown, string[], string[]?][] = [
    ['a valid bundle, drill and tabs, a shared widget as a sub-tile', [{ ...tile('fitness', 0, 0), groupTitle: 'Running', subMode: 'tabs', subTiles: [tile('pace', 0, 0, 6), tile('@bob/shoes', 6, 0, 6)] }, { ...tile('notes', 4, 0), subMode: 'drill', subTiles: [tile('shoes', 0, 0)] }], []],
    ['an empty list of sub-tiles', [{ ...tile('fitness', 0, 0), subTiles: [] }, tile('notes', 4, 0), tile('pace', 8, 0), tile('shoes', 0, 3)], []],
    ['a title or a way of showing on a tile without sub-tiles', [{ ...tile('fitness', 0, 0), subTiles: [], groupTitle: 'T' }, { ...tile('notes', 4, 0), subMode: 'tabs' }, tile('pace', 8, 0), tile('shoes', 0, 3)], ['pinned[0].groupTitle is read only on a main tile', 'pinned[1].subMode is read only on a main tile']],
    // The hub names a widget only for a tile it shows, so the tile it leaves out is the one to blame.
    ['the first tile is no tile (x is text), a later one of the same widget', [{ widget: 'fitness', x: 'left', y: 0, w: 4, h: 3 }, tile('fitness', 4, 0), tile('pace', 8, 0), tile('shoes', 0, 3), tile('notes', 4, 3)], ['x must be an integer'], ['pinned twice']],
    ['the first tile overlaps an earlier one, a later one of the same widget', [tile('pace', 0, 0), tile('fitness', 0, 0), tile('fitness', 4, 0), tile('shoes', 8, 0), tile('notes', 0, 3)], ['"pace" (pinned[0]) and "fitness" (pinned[1]) overlap'], ['pinned twice']],
    ['a sub-tile that overlaps another, a later tile of the same widget', [{ ...tile('notes', 0, 0), subTiles: [tile('pace', 0, 0), tile('fitness', 0, 0)] }, tile('fitness', 4, 0), tile('shoes', 8, 0)], ['overlap'], ['pinned twice']],
    ['a title of 61 characters', [{ ...tile('fitness', 0, 0), groupTitle: 'x'.repeat(61), subTiles: [tile('pace', 0, 0)] }, tile('shoes', 4, 0), tile('notes', 8, 0)], ['groupTitle']],
    ['an empty title', [{ ...tile('fitness', 0, 0), groupTitle: ' ', subTiles: [tile('pace', 0, 0)] }, tile('shoes', 4, 0), tile('notes', 8, 0)], ['groupTitle']],
    ['subMode "Tabs"', [{ ...tile('fitness', 0, 0), subMode: 'Tabs', subTiles: [tile('pace', 0, 0)] }, tile('shoes', 4, 0), tile('notes', 8, 0)], ['subMode']],
    ['subTiles that is not a list', [{ ...tile('fitness', 0, 0), subTiles: 'pace' }, tile('pace', 4, 0), tile('shoes', 8, 0), tile('notes', 0, 3)], ['subTiles must be an array']],
    ['an unknown widget as a sub-tile', [{ ...tile('fitness', 0, 0), subTiles: [tile('ghost', 0, 0), tile('pace', 4, 0)] }, tile('shoes', 4, 0), tile('notes', 8, 0)], ['ghost']],
    ['a sub-tile outside the grid', [{ ...tile('fitness', 0, 0), subTiles: [{ widget: 'pace', x: 10, y: 0, w: 4, h: 3 }] }, tile('shoes', 4, 0), tile('notes', 8, 0)], ['x + w']],
    ['a sub-tile too high', [{ ...tile('fitness', 0, 0), subTiles: [tile('pace', 0, 0, 4, 49)] }, tile('shoes', 4, 0), tile('notes', 8, 0)], ['h at most 48']],
    ['a sub-tile that is no tile', [{ ...tile('fitness', 0, 0), subTiles: [{}] }, tile('pace', 4, 0), tile('shoes', 8, 0), tile('notes', 0, 3)], ['needs "widget"']],
    ['overlapping sub-tiles', [{ ...tile('fitness', 0, 0), subTiles: [tile('pace', 0, 0, 6), tile('shoes', 4, 0, 6)] }, tile('notes', 4, 0)], ['overlap']],
    ['a widget as a main tile and as a sub-tile', [{ ...tile('fitness', 0, 0), subTiles: [tile('pace', 0, 0)] }, tile('pace', 4, 0), tile('shoes', 8, 0), tile('notes', 0, 3)], ['pinned twice']],
    ['a widget in two bundles', [{ ...tile('fitness', 0, 0), subTiles: [tile('pace', 0, 0)] }, { ...tile('notes', 4, 0), subTiles: [tile('pace', 0, 0)] }, tile('shoes', 8, 0)], ['pinned twice']],
    ['a loop: a holds b, b holds a', [{ ...tile('fitness', 0, 0), subTiles: [tile('pace', 0, 0)] }, { ...tile('pace', 4, 0), subTiles: [tile('fitness', 0, 0)] }, tile('shoes', 8, 0), tile('notes', 0, 3)], ['pinned twice']],
    ['a widget twice on the top level', [tile('fitness', 0, 0), tile('fitness', 4, 0), tile('pace', 8, 0), tile('shoes', 0, 3), tile('notes', 4, 3)], ['pinned twice']],
    ['sub-tiles of a sub-tile', [{ ...tile('fitness', 0, 0), subTiles: [{ ...tile('pace', 0, 0), subTiles: [tile('shoes', 0, 0)] }] }, tile('shoes', 4, 0), tile('notes', 8, 0)], ['one level deep']],
    ['an unknown field of a sub-tile', [{ ...tile('fitness', 0, 0), subTiles: [{ ...tile('pace', 0, 0), colour: 'red' }] }, tile('shoes', 4, 0), tile('notes', 8, 0)], ['colour']],
    // References to another person's widget have no folder here; a malformed one is no tile.
    ['references as a tile and as a sub-tile, without a folder', [tile('@bob/notes', 0, 0), { ...tile('fitness', 4, 0), subTiles: [tile('@bob/pace', 0, 0)] }, tile('pace', 8, 0), tile('shoes', 0, 3), tile('notes', 4, 3)], []],
    ['malformed references, and a name that is no widget name', [tile('@Bob/notes', 0, 0), { ...tile('fitness', 4, 0), subTiles: [tile('@bob', 0, 0)] }, tile('bob/notes', 8, 0), tile('pace', 0, 3), tile('shoes', 4, 3), tile('notes', 8, 3)], ['"@Bob/notes" is not a valid reference', '"@bob" is not a valid reference', 'unknown widget "bob/notes"'], ['pinned twice']],
    ['a reference twice, as a tile and as a sub-tile', [tile('@bob/notes', 0, 0), { ...tile('fitness', 4, 0), subTiles: [tile('@bob/notes', 0, 0)] }, tile('pace', 8, 0), tile('shoes', 0, 3), tile('notes', 4, 3)], ['pinned twice']],
    ['205 tiles with the sub-tiles', [{ ...tile('fitness', 0, 0), subTiles: many }, tile('pace', 4, 0), tile('shoes', 8, 0), tile('notes', 0, 3)], ['205 tiles including sub-tiles']],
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

  it("the page's own arrangement has no sub-tiles: both warn and ignore the fields", async () => {
    const board = { version: 1, title: 'T', pinned: WIDGETS.map((w, i) => tile(w, (i % 3) * 4, Math.floor(i / 3) * 3)), page: { pinned: [{ ...tile('fitness', 0, 0), subMode: 'tabs', subTiles: [tile('pace', 0, 0)] }] } };
    const problems: Problem[] = [];
    validateBoard(board, { dirs: new Set(WIDGETS) }, problems);
    expect(problems.map((p) => p.level)).toEqual(['warning', 'warning']);
    const local = await localCheck(board);
    expect(local.errors).toEqual([]);
    expect(local.warnings).toEqual([
      'page.pinned[0].subMode is not a field of a tile and is ignored (the page has no sub-tiles)',
      'page.pinned[0].subTiles is not a field of a tile and is ignored (the page has no sub-tiles)',
    ]);
  });

  it('bin/board widgets names the main tile of each sub-tile, and shared widgets that are sub-tiles', async () => {
    const dir = workspace({ version: 1, title: 'T', pinned: [{ ...tile('fitness', 0, 0), subTiles: [tile('pace', 0, 0), tile('@bob/shoes', 4, 0)] }, tile('notes', 4, 0)] }, ['fitness', 'pace', 'notes']);
    const result = await runBoard(dir, ['widgets'], { BOARD_HUB_URL: 'http://127.0.0.1:9', BOARD_TOKEN: 'test-token' });
    expect(result.stdout).toMatch(/^ {2}pace\s+"pace"\s+pinned as a sub-tile of "fitness"$/m);
    expect(result.stdout).toMatch(/^ {2}fitness\s+"fitness"\s+pinned$/m);
    expect(result.stdout).toContain('@bob/shoes (a sub-tile of "fitness")');
  });
});
