// Folders in the runner: a page's layout with folders, the widgets a board names, and the one-time
// rewrite of a board of the shape from before folders (folders.ts) where the runner makes it.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FOLDERS_MESSAGE } from '@tilee/rules/board-rules';
import { formatJson, mergePinned, parseEdit, pinnedNames, type PinnedEntry } from '../src/board-edit.ts';
import { foldersInBoard } from '../src/folders.ts';
import { Git } from '../src/git.ts';
import { INITIAL_MESSAGE, prepareWorkspace } from '../src/init.ts';
import { restore } from '../src/restore.ts';
import { TEMPLATE_DIR, cleanupTmp, commitAll, git, gitEnv, initRepo, memoryLogger, tmpDir, write } from './helpers.ts';

afterEach(cleanupTmp);

const tile = (widget: string, x: number, y: number, w = 4, h = 3) => ({ widget, x, y, w, h });
const layout = (pinned: unknown[]) => parseEdit({ layout: { pinned } });

describe('a layout with folders', () => {
  it('reads a folder with its key, name, cover, place and tiles, a shared widget among them', () => {
    const folder = { folder: 'running', groupTitle: ' Running ', cover: 'pace', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0, 6), tile('@bob/shoes', 6, 0, 6)] };
    expect(layout([folder, tile('notes', 4, 0)])).toEqual({ kind: 'layout', pinned: [{ ...folder, groupTitle: 'Running' }, tile('notes', 4, 0)] });
    // A folder's key may be the name of one of its own tiles.
    expect(layout([{ folder: 'pace', cover: 'pace', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0)] }])).toMatchObject({ kind: 'layout' });
  });

  it('refuses what the hub does not lay out, each with a sentence that begins so', () => {
    const ok = (more: Record<string, unknown> = {}) => ({ folder: 'f', groupTitle: 'F', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0)], ...more });
    const cases: [unknown[], string][] = [
      [[{ ...tile('fitness', 0, 0), subTiles: [tile('pace', 0, 0)] }], 'pinned[0] (fitness): a tile has no "subTiles" or "folder"'],
      [[ok({ subTiles: [{ ...tile('pace', 0, 0), folder: 'g' }] })], 'pinned[0].subTiles[0] (pace): a tile has no "subTiles" or "folder"'],
      [[ok({ subTiles: [{ folder: 'g', x: 0, y: 0, w: 4, h: 3, subTiles: [] }] })], 'pinned[0].subTiles[0] needs a widget name or @owner/name'],
      [[ok(), tile('pace', 4, 0)], 'pinned[1]: "pace" is pinned twice'],
      [[ok(), ok({ folder: 'g', x: 4 })], 'pinned[1].subTiles[0]: "pace" is pinned twice'],
      [[ok({ subTiles: [tile('pace', 0, 0, 6), tile('shoes', 5, 0, 6)] })], 'pinned[0].subTiles[1]: "shoes" overlaps "pace"'],
      [[ok({ folder: 'Run Club' })], 'pinned[0]: "folder" must be a folder\'s key, the pattern of a widget\'s name'],
      [[ok({ widget: 'fitness' })], 'pinned[0] (f): an entry is a tile or a folder, never both'],
      [[ok(), ok({ x: 4, subTiles: [tile('shoes', 0, 0)] })], 'pinned[1]: the folder "f" is there twice'],
      [[tile('notes', 0, 0), ok()], 'pinned[1]: the folder "f" overlaps "notes"'],
      [[ok({ subTiles: [] })], 'pinned[0] (f): a folder holds its tiles in "subTiles", at least one'],
      [[ok({ groupTitle: 'x'.repeat(61) })], 'pinned[0] (f): groupTitle must be 1 to 60 characters'],
      [[ok({ cover: 'shoes' })], 'pinned[0] (f): cover must name one of the folder\'s tiles'],
      [[ok({ folder: 'notes' }), tile('notes', 4, 0)], 'the folder "notes" has the name of a tile outside it'],
    ];
    for (const [pinned, error] of cases) {
      const said = (layout(pinned) as { error?: string }).error ?? '';
      expect(said.slice(0, error.length), said).toBe(error);
    }
  });

  it("the page's own arrangement holds tiles only", () => {
    expect(parseEdit({ page: { pinned: [{ folder: 'f', groupTitle: 'F', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0)] }] } })).toEqual({ error: 'page.pinned[0] needs a widget name or @owner/name' });
    expect(parseEdit({ page: { pinned: [{ ...tile('fitness', 0, 0), subTiles: [] }] } })).toMatchObject({ error: expect.stringContaining('a tile has no "subTiles" or "folder"') });
  });

  it("mergePinned drops a folder's tile whose widget is gone, and pinnedNames names the tiles of folders, not their keys", () => {
    const page: PinnedEntry[] = [{ folder: 'running', groupTitle: 'Running', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0, 6), tile('deleted', 6, 0, 6), tile('@bob/shared', 0, 3, 6)] }, tile('notes', 4, 0)];
    const merged = mergePinned([], page, () => false, (w) => w !== 'deleted');
    expect(merged.dropped).toEqual(['deleted']);
    expect(merged.pinned).toEqual([{ folder: 'running', groupTitle: 'Running', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0, 6), tile('@bob/shared', 0, 3, 6)] }, tile('notes', 4, 0)]);
    const json = formatJson({ version: 1, title: 'My board', pinned: merged.pinned });
    expect([...pinnedNames(json)].sort()).toEqual(['@bob/shared', 'notes', 'pace']);
  });
});

/** The shape from before folders: a main tile with its sub-tiles. */
const OLD_BOARD = { version: 1, title: 'Home', pinned: [{ widget: 'fitness', x: 0, y: 0, w: 4, h: 3, groupTitle: 'Running', subMode: 'tabs', subTiles: [tile('pace', 0, 0)] }, tile('notes', 4, 0)] };
const FOLDER = { folder: 'fitness', groupTitle: 'Running', cover: 'fitness', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('fitness', 0, 0, 6), tile('pace', 0, 3)] };

/** A repository whose last commit holds this board.json. */
function repo(start: unknown) {
  const dir = tmpDir('folders-');
  const env = gitEnv(tmpDir('home-'));
  initRepo(dir, env);
  write(dir, 'board.json', `${JSON.stringify(start)}\n`);
  write(dir, 'widgets/notes/widget.json', '{"version":1,"title":"Notes"}');
  const base = commitAll(dir, env, 'The board');
  const subjects = () => git(dir, env, 'log', '--format=%s', `${base}..HEAD`).split('\n').filter(Boolean);
  const board = () => JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8'));
  return { dir, env, g: new Git(dir, env), base, subjects, board };
}

describe('the rewrite in the runner', () => {
  it('writes the folders and commits board.json alone, with a sentence of its own; a second run changes nothing', async () => {
    const r = repo(OLD_BOARD);
    write(r.dir, 'widgets/notes/index.html', '<p>not committed</p>');
    const commit = await foldersInBoard(r.g, memoryLogger());
    expect(commit).toBe(git(r.dir, r.env, 'rev-parse', 'HEAD'));
    expect(r.subjects()).toEqual([FOLDERS_MESSAGE]);
    expect(git(r.dir, r.env, 'show', '--name-only', '--format=', 'HEAD')).toBe('board.json');
    expect(r.board().pinned).toEqual([FOLDER, tile('notes', 4, 0)]);
    expect(await foldersInBoard(r.g, memoryLogger())).toBeNull();
    expect(r.subjects()).toEqual([FOLDERS_MESSAGE]);
    // The work that was not committed stays so.
    expect(git(r.dir, r.env, 'status', '--porcelain')).toBe('?? widgets/notes/index.html');
  });

  it('with changes of its own in board.json, writes the file and commits nothing: the next commit takes it', async () => {
    const r = repo(OLD_BOARD);
    write(r.dir, 'board.json', `${JSON.stringify({ ...OLD_BOARD, title: 'Changed' })}\n`);
    expect(await foldersInBoard(r.g, memoryLogger())).toBeNull();
    expect(r.subjects()).toEqual([]);
    expect(r.board()).toMatchObject({ title: 'Changed', pinned: [FOLDER, tile('notes', 4, 0)] });
  });

  it('leaves a board with folders, a board it cannot read and a workspace without board.json alone', async () => {
    for (const text of [JSON.stringify({ version: 1, pinned: [FOLDER] }), '{ not json']) {
      const r = repo({});
      write(r.dir, 'board.json', text);
      commitAll(r.dir, r.env, 'Another board');
      expect(await foldersInBoard(r.g, memoryLogger())).toBeNull();
      expect(fs.readFileSync(path.join(r.dir, 'board.json'), 'utf8')).toBe(text);
    }
    const r = repo({});
    git(r.dir, r.env, 'rm', '--quiet', 'board.json');
    commitAll(r.dir, r.env, 'No board');
    expect(await foldersInBoard(r.g, memoryLogger())).toBeNull();
  });

  it('a restore that brings the old shape back is followed by the rewrite, as the runner does it', async () => {
    const r = repo(OLD_BOARD);
    await foldersInBoard(r.g, memoryLogger());
    const result = await restore(r.g, r.base);
    expect(result.ok).toBe(true);
    expect(r.board().pinned[0]).toHaveProperty('subMode', 'tabs');
    await foldersInBoard(r.g, memoryLogger());
    expect(r.board().pinned).toEqual([FOLDER, tile('notes', 4, 0)]);
    expect(r.subjects().at(0)).toBe(FOLDERS_MESSAGE);
    expect(r.subjects().at(1)).toMatch(/^Restore the board from /);
  });

  it("at the start, the hub's board of the old shape gets folders after it is taken over, in a new workspace and in one that exists", async () => {
    const files = {
      'board.json': `${JSON.stringify(OLD_BOARD)}\n`,
      'theme.json': '{"version":1}\n',
      ...Object.fromEntries(['fitness', 'pace', 'notes'].flatMap((w) => [[`widgets/${w}/widget.json`, JSON.stringify({ version: 1, title: w })], [`widgets/${w}/index.html`, `<p>${w}</p>`]])),
    };
    const id = 'c'.repeat(40);
    const fresh = tmpDir('folders-');
    const env = gitEnv(tmpDir('home-'));
    const result = await prepareWorkspace({ dir: fresh, templateDir: TEMPLATE_DIR, hubUrl: 'http://hub:4400', git: new Git(fresh, env), log: memoryLogger(), fetchHandover: async () => ({ id, files }) });
    // The hand-over's commit is the one the published view is made of until the hub ends the mark.
    expect(result.taken?.commit).toBe(git(fresh, env, 'rev-parse', 'HEAD~1'));
    expect(git(fresh, env, 'log', '--format=%s').split('\n')).toEqual([FOLDERS_MESSAGE, INITIAL_MESSAGE]);
    expect(JSON.parse(fs.readFileSync(path.join(fresh, 'board.json'), 'utf8')).pinned).toEqual([FOLDER, tile('notes', 4, 0)]);

    const r = repo({ version: 1, title: 'Before', pinned: [tile('notes', 0, 0)] });
    await prepareWorkspace({ dir: r.dir, templateDir: TEMPLATE_DIR, hubUrl: 'http://hub:4400', git: r.g, log: memoryLogger(), fetchHandover: async () => ({ id, files }) });
    expect(r.subjects().at(0)).toBe(FOLDERS_MESSAGE);
    expect(r.board().pinned).toEqual([FOLDER, tile('notes', 4, 0)]);
  });
});
