// Folders: a named set of tiles that is one cover on the board. The check of board.json and its
// sentences, the arrangement through PUT /api/layout (to a runner that knows folders, refused to one
// that does not, and refused while the hub holds a board of the shape from before folders), the
// one-time rewrite of that shape (rules/board-rules.ts) and where the hub runs it, the public page's
// order, a folder's chat, and the shared rules on a board that lives on the hub.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addToFolder, dissolved, folderKeyFor, moveIntoFolder, newFolderWith, putBackAt, renamed, takeOutOfFolder, withCover, withFolderTiles, withNames, withoutTile } from '../../shell/src/folders.ts';
import { boardCameToHub, foldersOnHub, takeIntoHubBoard } from '../src/hub-board.ts';
import * as rules from '@tilee/rules/board-rules';
import {
  allPinnedWidgets,
  BOARD_MAX_WIDGETS,
  boardOrderForPage,
  folderName,
  folderTiles,
  hasPinnedWidget,
  normalizePinnedEntry,
  type BoardResponse,
  type PageResponse,
  type PinnedEntry,
  type PinnedFolder,
  type Problem,
  type TileChatsResponse,
} from '../src/shared/types.ts';
import { validateBoard } from '../src/validate.ts';
import { boardFiles, removeTempDirs, waitFor } from './helpers.ts';
import { createWorld, type World } from './world.ts';

afterAll(removeTempDirs);

/**
 * The account's board comes to the hub, as when the person removes their workspace token: the board
 * the workspace published is the hub's from then on.
 */
async function toHub(w: World, handle: string): Promise<void> {
  const server = w.hub.context.server!;
  server.accounts.revokeWorkspaceToken(handle);
  await boardCameToHub(w.hub.context, handle, server.accounts.moveWorkspace(handle, 'hub'));
}

const tile = (widget: string, x: number, y: number, w = 4, h = 3) => ({ widget, x, y, w, h });
const folder = (key: string, x: number, y: number, subTiles: ReturnType<typeof tile>[], extra: Partial<PinnedFolder> = {}): PinnedFolder => ({ folder: key, ...extra, x, y, w: 4, h: 3, subTiles });
const check = (pinned: unknown[], dirs: string[], page?: unknown[]) => {
  const problems: Problem[] = [];
  const board = validateBoard({ version: 1, title: 'T', pinned, ...(page ? { page: { pinned: page } } : {}) }, { dirs: new Set(dirs) }, problems);
  return { board, problems, messages: problems.map((p) => [p.level, p.message]) };
};

describe('the check of a folder', () => {
  const dirs = ['fitness', 'pace', 'shoes', 'sleep', 'budget', 'notes'];

  it('takes a folder with a name, a cover and its tiles on a grid of their own, and one named by its cover tile alone', () => {
    const { board, problems } = check(
      [
        folder('running', 0, 0, [tile('pace', 0, 0, 6, 3), tile('shoes', 6, 0, 6, 3)], { groupTitle: 'Running', cover: 'pace' }),
        folder('budget', 4, 0, [tile('budget', 0, 0)], { cover: 'budget' }),
        tile('notes', 8, 0),
      ],
      dirs,
    );
    expect(problems).toEqual([]);
    expect(board.pinned).toEqual([
      { folder: 'running', groupTitle: 'Running', cover: 'pace', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0, 6, 3), tile('shoes', 6, 0, 6, 3)] },
      { folder: 'budget', cover: 'budget', x: 4, y: 0, w: 4, h: 3, subTiles: [tile('budget', 0, 0)] },
      tile('notes', 8, 0),
    ]);
    expect(allPinnedWidgets(board.pinned)).toEqual(['pace', 'shoes', 'budget', 'notes']);
    expect(hasPinnedWidget(board.pinned, 'shoes')).toBe(true);
    // A folder's name: its own, else its cover tile's title, else its key.
    const titles: Record<string, string> = { budget: 'Budget of the month' };
    expect(board.pinned.filter((e): e is PinnedFolder => 'folder' in e).map((f) => folderName(f, (w) => titles[w]))).toEqual(['Running', 'Budget of the month']);
    expect(folderName(folder('plain', 0, 0, [tile('a', 0, 0)]), () => undefined)).toBe('plain');
  });

  it('says each rule of the shape in its own sentence', () => {
    const cases: [unknown, [string, string][]][] = [
      [{ folder: 'f', widget: 'pace', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0)] }, [['error', 'pinned[0] has both "folder" and "widget", and an entry is a tile or a folder; the folder is not shown']]],
      [{ folder: 'Bad Key', groupTitle: 'T', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0)] }, [['error', "pinned[0].folder must be a folder's key (lowercase letters, digits and hyphens, at most 40 characters); the folder is not shown"]]],
      [{ folder: 'f', groupTitle: 'T', x: 0, y: 0, w: 4, h: 3, subTiles: 'pace' }, [['error', "pinned[0].subTiles must be the list of the folder's tiles; the folder is not shown"]]],
      [{ folder: 'f', groupTitle: 'T', x: 0, y: 0, w: 4, h: 3, subTiles: [] }, [['error', 'pinned[0] ("f") has no tile that is shown, and a folder holds at least one; the folder is not shown']]],
      [
        { folder: 'f', groupTitle: 'T', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0), { folder: 'g', x: 4, y: 0, w: 4, h: 3, subTiles: [] }] },
        [['error', 'pinned[0].subTiles[1] is a folder, and a folder holds tiles, never a folder; it is not shown']],
      ],
      [{ folder: 'f', groupTitle: 'x'.repeat(61), cover: 'pace', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0)] }, [['warning', "pinned[0].groupTitle must be a text of 1 to 60 characters, the folder's name; it is ignored"]]],
      [{ folder: 'f', groupTitle: 'T', cover: 'sleep', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0)] }, [['warning', "pinned[0].cover must name one of the folder's tiles; it is ignored, and the page makes the folder's cover"]]],
      [{ folder: 'f', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0)] }, [['warning', 'pinned[0] ("f") has neither "groupTitle" nor "cover"; its key stands in for its name']]],
      [{ folder: 'f', groupTitle: 'T', subMode: 'tabs', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0)] }, [['warning', 'pinned[0].subMode is not a known field and is ignored']]],
      [{ folder: 'f', groupTitle: 'T', x: 10, y: 0, w: 4, h: 3, subTiles: [tile('pace', 0, 0)] }, [['error', 'pinned[0] x + w must be at most 12; the folder is not shown']]],
    ];
    for (const [entry, expected] of cases) expect(check([entry], dirs).messages, JSON.stringify(entry)).toEqual(expected);
  });

  it('a key names one folder, and a tile only when that tile is in it; a widget has one tile on the board, in a folder or not; tiles in a folder do not overlap', () => {
    const twice = check([folder('f', 0, 0, [tile('pace', 0, 0)], { cover: 'pace' }), folder('f', 4, 0, [tile('shoes', 0, 0)], { cover: 'shoes' })], dirs);
    expect(twice.messages).toEqual([['error', 'pinned[1] is the folder "f" again (also pinned[0]), and a key names one folder; the folder is not shown']]);
    const named = check([folder('notes', 0, 0, [tile('pace', 0, 0)], { cover: 'pace' }), tile('notes', 4, 0)], dirs);
    expect(named.messages).toEqual([['error', 'pinned[0].folder is "notes", the name of a tile outside it, and a folder\'s key names a tile only when that tile is in it; the folder is not shown']]);
    expect(named.board.pinned).toEqual([tile('notes', 4, 0)]);
    // Its own cover tile may share its name: the rewrite makes such folders.
    expect(check([folder('pace', 0, 0, [tile('pace', 0, 0)], { cover: 'pace' })], dirs).problems).toEqual([]);
    const again = check([folder('f', 0, 0, [tile('pace', 0, 0)], { cover: 'pace' }), tile('pace', 4, 0)], dirs);
    expect(again.board.pinned).toEqual([]);
    expect(again.messages.map(([, m]) => m)).toEqual([expect.stringMatching(/^pinned\[1\] is "pace" again \(also pinned\[0\]\.subTiles\[0\]\)/)]);
    const overlap = check([folder('f', 0, 0, [tile('pace', 0, 0, 6, 3), tile('shoes', 4, 0, 6, 3)], { cover: 'pace' })], dirs);
    expect(overlap.messages).toEqual([['error', expect.stringMatching(/^pinned\[0\]\.subTiles\[1\] \("shoes"\) overlaps pinned\[0\]\.subTiles\[0\] \("pace"\)/)]]);
  });

  it('the page has no folders: a folder there is not shown, and its tiles stand on their own', () => {
    const { board, messages } = check([tile('pace', 0, 0)], dirs, [folder('f', 0, 0, [tile('pace', 0, 0)], { cover: 'pace' }), tile('shoes', 4, 0)]);
    expect(board.page?.pinned).toEqual([tile('shoes', 4, 0)]);
    expect(messages).toEqual([['error', 'page.pinned[0] is a folder, and the page has none: it shows each tile on its own; it is not shown']]);
  });

  it('the shape from before folders shows its widget alone, with the problem that says why', () => {
    const { board, problems } = check([{ ...tile('fitness', 0, 0), groupTitle: 'Fitness', subMode: 'drill', subTiles: [tile('pace', 0, 0)] }], dirs);
    expect(board.pinned).toEqual([tile('fitness', 0, 0)]);
    expect(problems).toEqual([
      {
        level: 'error',
        file: 'board.json',
        message: expect.stringMatching(/^pinned\[0\] \("fitness"\) holds its other tiles in "subTiles", the shape from before folders: it shows alone until/),
        messageSaid: { code: 'problem.topic_shape', values: { where: 'pinned[0]', name: 'fitness' } },
      },
    ]);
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

describe('the count comes before the work', () => {
  const presence = { dirs: new Set(['a', 'b', 'c']) };

  it('a board of one folder with 1 MB of empty tiles is refused with one problem, before any entry is looked at', () => {
    const n = Math.floor((1024 * 1024 - 200) / 3);
    const raw = JSON.parse(`{"version":1,"title":"T","pinned":[{"folder":"f","groupTitle":"F","x":0,"y":0,"w":4,"h":3,"subTiles":[${Array(n).fill('{}').join(',')}]}]}`);
    const problems: Problem[] = [];
    const board = validateBoard(raw, presence, problems);
    expect(board.pinned).toEqual([]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ level: 'error', file: 'board.json' });
    expect(problems[0]?.message).toMatch(new RegExp(`^pinned has ${n} tiles including the tiles of folders`));
  });

  it('200 tiles with those of their folders are laid out, 201 are not; tiles that are not valid count too', () => {
    const names = Array.from({ length: 201 }, (_, i) => `w${i}`);
    const dirs = { dirs: new Set(names) };
    const subs = (from: number, to: number) => names.slice(from, to).map((name, i) => tile(name, (i % 3) * 4, Math.floor(i / 3) * 3));
    const ok: Problem[] = [];
    const laid = validateBoard({ version: 1, title: 'T', pinned: [tile('w0', 0, 0), { folder: 'f', groupTitle: 'F', x: 4, y: 0, w: 4, h: 3, subTiles: subs(1, 200) }] }, dirs, ok).pinned;
    expect((laid[1] as PinnedFolder).subTiles).toHaveLength(199);
    expect(ok).toEqual([]);
    const over: Problem[] = [];
    expect(validateBoard({ version: 1, title: 'T', pinned: [tile('w0', 0, 0), { folder: 'f', groupTitle: 'F', x: 4, y: 0, w: 4, h: 3, subTiles: [...subs(1, 200), {}] }] }, dirs, over).pinned).toEqual([]);
    expect(over.map((p) => p.message)).toEqual([expect.stringMatching(/^pinned has 201 tiles including the tiles of folders/)]);
    expect(BOARD_MAX_WIDGETS).toBe(200);
  });

  describe('through the routes', () => {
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

    it('PUT /api/layout with 64 KB of empty tiles in a folder is refused before any is looked at', async () => {
      const n = Math.floor((64 * 1024 - 120) / 3);
      const body = JSON.parse(`{"pinned":[{"folder":"f","x":0,"y":0,"w":4,"h":3,"subTiles":[${Array(n).fill('{}').join(',')}]}]}`);
      const res = await world.api('PUT', '/api/layout', { as: 'alice', body });
      expect(res.status).toBe(400);
      expect(res.body.error).toEqual({ code: 'invalid_layout', message: 'at most 200 tiles including the tiles of folders' });
    });

    it("a runner's snapshot whose board.json is 1 MB of empty tiles in a folder is taken with one problem", async () => {
      const n = Math.floor((1024 * 1024 - 200) / 3);
      const board = `{"version":1,"title":"T","pinned":[{"folder":"f","x":0,"y":0,"w":4,"h":3,"subTiles":[${Array(n).fill('{}').join(',')}]}]}`;
      const res = await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit: 'abc1234', files: boardFiles({ 'board.json': board }) } });
      expect(res.status, res.text).toBe(200);
      const answer = await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' });
      expect(answer.body.board.pinned).toEqual([]);
      expect(answer.body.problems.filter((p) => p.file === 'board.json').map((p) => p.message)).toEqual([expect.stringMatching(/including the tiles of folders/)]);
      expect(world.log.filter((line) => /workers\.timeout/.test(line))).toEqual([]);
    }, 30_000);
  });
});

describe('what reaches the runner', () => {
  let world: World;
  const daily = [folder('daily', 0, 0, [tile('todo', 0, 0, 6, 3), tile('notes', 6, 0)], { groupTitle: 'Daily', cover: 'todo' })];
  const upload = async (files = boardFiles()) => {
    for (const kind of ['published', 'draft']) {
      const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files } });
      expect(res.status, res.text).toBe(200);
    }
  };
  beforeEach(async () => {
    world = await createWorld({ routineTickMs: 0 });
    world.addUser('alice');
    await upload();
  });
  afterEach(() => world.close());
  const runnerThatKnows = async (knows: string | null) => {
    const controller = new AbortController();
    const res = await world.hub.shellApp.request('http://localhost:4400/api/workspace/triggers', {
      headers: { authorization: `Bearer ${world.tokenFor('alice')}`, ...(knows === null ? {} : { 'x-board-knows': knows }) },
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    return controller;
  };

  it('a runner that says it knows folders gets the layout with its folders; one that does not is never sent one, and the page says why', async () => {
    const plain = await runnerThatKnows(null);
    const refused = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: daily } });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('runner_before_folders');
    // A layout without a folder goes to it as before.
    expect((await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [tile('todo', 0, 0)] } })).status).toBe(202);
    plain.abort();
    await waitFor(() => (world.hub.context.server!.triggers.isOnline('alice') ? undefined : true));
    // A newer runner says more than this hub knows, in any order: the word that counts is found behind all of them.
    const runner = await runnerThatKnows('one, two, three, four, five, six, seven, eight, BAD WORD, folders');
    expect(world.hub.context.server!.triggers.knows('alice', 'folders')).toBe(true);
    const res = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: daily } });
    expect(res.status, res.text).toBe(202);
    runner.abort();
  });

  it('the layout a runner gets keeps the shape: a folder with its own fields, a tile of five', async () => {
    const runner = await world.runner('alice');
    const ok = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: daily } });
    expect(ok.status, ok.text).toBe(202);
    const sent = await runner.waitFor((e) => e.event === 'trigger');
    expect((sent.data as { layout: unknown }).layout).toEqual({ pinned: daily });
  });

  it('a layout naming a field of no folder or a folder on the page is refused with the sentence of the check', async () => {
    await runnerThatKnows('folders');
    const stray = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [{ ...daily[0], subMode: 'tabs' }] } });
    expect(stray.status).toBe(400);
    expect(stray.body.error.message).toBe('pinned[0].subMode is not a known field');
    const onPage = await world.api('PUT', '/api/layout', { as: 'alice', body: { page: { pinned: daily } } });
    expect(onPage.status).toBe(400);
    expect(onPage.body.error.code).toBe('invalid_layout');
  });

  it("each layout the page's folder commands could get wrong is refused with the check's sentence: a folder in a folder, a tile twice, a cover outside its folder, a key that is a tile's name outside it", async () => {
    await runnerThatKnows('folders');
    const refused = async (pinned: unknown[]) => {
      const res = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned } });
      expect(res.status, JSON.stringify(pinned)).toBe(400);
      return res.body.error.message as string;
    };
    expect(await refused([folder('f', 0, 0, [tile('todo', 0, 0), { folder: 'g', x: 4, y: 0, w: 4, h: 3, subTiles: [tile('notes', 0, 0)] } as never], { groupTitle: 'F' })])).toBe(
      'pinned[0].subTiles[1] is a folder, and a folder holds tiles, never a folder',
    );
    expect(await refused([folder('f', 0, 0, [tile('todo', 0, 0)], { groupTitle: 'F' }), tile('todo', 4, 0)])).toMatch(/^pinned\[1\] is "todo" again \(also pinned\[0\]\.subTiles\[0\]\)/);
    expect(await refused([folder('f', 0, 0, [tile('todo', 0, 0)], { groupTitle: 'F', cover: 'notes' }), tile('notes', 4, 0)])).toBe(
      "pinned[0].cover must name one of the folder's tiles",
    );
    expect(await refused([folder('notes', 0, 0, [tile('todo', 0, 0)], { groupTitle: 'F' }), tile('notes', 4, 0)])).toBe(
      "pinned[0].folder is \"notes\", the name of a tile outside it, and a folder's key names a tile only when that tile is in it",
    );
  });

  it('while the board holds the shape from before folders, the page arranges nothing, and the problem is among the problems', async () => {
    await upload(boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'T', pinned: [{ ...tile('todo', 0, 0), groupTitle: 'Daily', subMode: 'tabs', subTiles: [tile('notes', 0, 0)] }] }) }));
    await runnerThatKnows('folders');
    const board = (await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' })).body;
    expect(board.board.pinned).toEqual([tile('todo', 0, 0)]);
    expect(board.problems).toContainEqual(expect.objectContaining({ level: 'error', file: 'board.json', messageSaid: { code: 'problem.topic_shape', values: { where: 'pinned[0]', name: 'todo' } } }));
    const res = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [tile('todo', 4, 0)] } });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('board_before_folders');
  });
});

describe('the public page has no folders', () => {
  let world: World;
  const files = (pinned: unknown[]) =>
    boardFiles({
      'board.json': JSON.stringify({ version: 1, title: 'Alice board', pinned }),
      'widgets/pub/index.html': '<!doctype html><p>pub</p>',
      'widgets/pub/widget.json': JSON.stringify({ version: 1, title: 'Pub' }),
      'widgets/priv/index.html': '<!doctype html><p>priv</p>',
      'widgets/priv/widget.json': JSON.stringify({ version: 1, title: 'Priv' }),
      'widgets/third/index.html': '<!doctype html><p>third</p>',
      'widgets/third/widget.json': JSON.stringify({ version: 1, title: 'Third', size: { w: 6, h: 2 } }),
    });
  const upload = async (pinned: unknown[]) => {
    for (const kind of ['published', 'draft']) {
      const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: files(pinned) } });
      expect(res.status, res.text).toBe(200);
    }
  };
  beforeEach(async () => {
    world = await createWorld({ routineTickMs: 0 });
    world.addUser('alice');
    await upload([tile('pub', 0, 0), tile('third', 4, 0), tile('priv', 8, 0)]);
    for (const w of ['pub', 'third', 'priv']) expect((await world.api('PUT', `/api/shares/${w}`, { as: 'alice', body: { lists: [], instance: false, page: true } })).status).toBe(200);
    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
  });
  afterEach(() => world.close());

  it("a folder's tiles stand in a row where the folder stands, the cover tile first, each moved left as far as it must to fit; nothing of the folder leaves", async () => {
    await upload([folder('secret', 8, 0, [tile('third', 6, 0, 6, 2), tile('pub', 0, 0), tile('priv', 0, 3)], { groupTitle: 'Secret folder', cover: 'priv' })]);
    const res = await world.api<PageResponse>('GET', '/api/pages/alice');
    expect(res.body.layout).toEqual([tile('priv', 8, 0), tile('pub', 8, 3), tile('third', 6, 6, 6, 2)]);
    expect(res.text).not.toMatch(/Secret folder|subTiles|groupTitle|"folder"|"cover"/);
    // The same order without a cover tile: by row and column.
    expect(boardOrderForPage([folder('f', 2, 1, [tile('b', 4, 0), tile('a', 0, 0)])])).toEqual([tile('a', 2, 1), tile('b', 2, 1)]);
  });

  it("a suspended account's page with a folder is no page: nothing of it is laid out or served", async () => {
    await upload([tile('pub', 0, 0), folder('secret', 4, 0, [tile('third', 0, 0)], { groupTitle: 'Secret folder' }), tile('priv', 8, 0)]);
    expect((await world.api<PageResponse>('GET', '/api/pages/alice')).status).toBe(200);
    world.hub.context.server!.accounts.setSuspended('alice', true);
    const res = await world.api('GET', '/api/pages/alice');
    expect(res.status).toBe(404);
    expect(res.text).not.toMatch(/third|pub|priv|Secret folder|subTiles/);
  });
});

describe("a folder's chat", () => {
  let world: World;
  beforeEach(async () => {
    world = await createWorld({ routineTickMs: 0 });
    world.addUser('alice');
    const files = boardFiles({
      'board.json': JSON.stringify({ version: 1, title: 'T', pinned: [folder('home', 0, 0, [tile('todo', 0, 0), tile('notes', 4, 0)], { groupTitle: 'Home' }), tile('extra', 4, 0)] }),
      'widgets/extra/index.html': '<!doctype html><p>extra</p>',
      'widgets/extra/widget.json': JSON.stringify({ version: 1, title: 'Extra' }),
    });
    for (const kind of ['published', 'draft']) expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files } })).status).toBe(200);
  });
  afterEach(() => world.close());

  it("opens by the folder's key, named by the folder; a tile in the folder opens the folder's; a tile on its own has its own; a key of nothing is refused", async () => {
    const byKey = await world.api('POST', '/api/chat/tiles', { as: 'alice', body: { widget: 'home' } });
    expect(byKey.status, byKey.text).toBe(201);
    expect(byKey.body.tileChat).toMatchObject({ widget: 'home', title: 'Home', conversation: 'assistant:home' });
    // From a tile in it, with the tile's title: the folder's chat, by the folder's name.
    const fromTile = await world.api('POST', '/api/chat/tiles', { as: 'alice', body: { widget: 'notes', title: 'Notes' } });
    expect(fromTile.status, fromTile.text).toBe(200);
    expect(fromTile.body.tileChat).toMatchObject({ widget: 'home', title: 'Home' });
    const own = await world.api('POST', '/api/chat/tiles', { as: 'alice', body: { widget: 'extra' } });
    expect(own.body.tileChat).toMatchObject({ widget: 'extra', title: 'Extra' });
    const none = await world.api('POST', '/api/chat/tiles', { as: 'alice', body: { widget: 'nothing' } });
    expect(none.status).toBe(404);
    expect(none.body.error.message).toBe('there is no tile or folder "nothing" on your board');
    const list = (await world.api<TileChatsResponse>('GET', '/api/chat/tiles', { as: 'alice' })).body.tileChats;
    expect(list.map((c) => c.widget).sort()).toEqual(['extra', 'home']);
  });
});

describe('the rewrite of the shape from before folders', () => {
  const board = (pinned: unknown[], extra: Record<string, unknown> = {}) => rules.formatJson({ version: 1, title: 'T', pinned, ...extra });
  const pinnedOf = (text: string | null) => (JSON.parse(text!) as { pinned: unknown[] }).pinned;

  it('a main tile and its sub-tiles become a folder whose cover is that tile, at 0,0, at least 6 wide, the others moved below it; its place, its name and other fields stay, its way of showing goes', () => {
    const out = rules.foldersFromTopics(
      board([
        { widget: 'fitness', x: 4, y: 2, w: 4, h: 3, groupTitle: 'Fitness', subMode: 'tabs', subTiles: [tile('pace', 0, 0, 6, 3), tile('shoes', 6, 0, 6, 2)], note: 'kept' },
        tile('other', 0, 0),
      ]),
    );
    expect(pinnedOf(out)).toEqual([
      { folder: 'fitness', groupTitle: 'Fitness', cover: 'fitness', x: 4, y: 2, w: 4, h: 3, subTiles: [tile('fitness', 0, 0, 6, 3), tile('pace', 0, 3, 6, 3), tile('shoes', 6, 3, 6, 2)], note: 'kept' },
      tile('other', 0, 0),
    ]);
    // In the order of fields the runner writes, and the check takes it.
    expect(Object.keys(pinnedOf(out)[0] as object)).toEqual(['folder', 'groupTitle', 'cover', 'x', 'y', 'w', 'h', 'subTiles', 'note']);
    const problems: Problem[] = [];
    validateBoard(JSON.parse(out!), { dirs: new Set(['fitness', 'pace', 'shoes', 'other']) }, problems);
    expect(problems.map((p) => p.message)).toEqual(['pinned[0].note is not a known field and is ignored']);
  });

  it('a wide main tile keeps its width, up to 12; one without a name is named by its cover; an empty list is a plain tile', () => {
    const out = pinnedOf(
      rules.foldersFromTopics(
        board([
          { widget: 'wide', x: 0, y: 0, w: 12, h: 2, subTiles: [tile('a', 0, 0)] },
          { widget: 'empty', x: 0, y: 2, w: 4, h: 3, groupTitle: 'Gone', subMode: 'drill', subTiles: [] },
        ]),
      ),
    );
    expect(out).toEqual([{ folder: 'wide', cover: 'wide', x: 0, y: 0, w: 12, h: 2, subTiles: [tile('wide', 0, 0, 12, 2), tile('a', 0, 2)] }, tile('empty', 0, 2)]);
  });

  it("another account's tile as the main tile gives the folder its name as the key, or the next free one; as a sub-tile it moves like any other", () => {
    const out = pinnedOf(
      rules.foldersFromTopics(
        board([
          { widget: '@bob/notes', x: 0, y: 0, w: 4, h: 3, groupTitle: 'Bob', subTiles: [tile('notes', 0, 0), tile('@carol/todo', 4, 0)] },
          { widget: '@carol/plan', x: 4, y: 0, w: 4, h: 3, subTiles: [tile('mine', 0, 0)] },
        ]),
      ),
    );
    expect(out).toEqual([
      { folder: 'notes-2', groupTitle: 'Bob', cover: '@bob/notes', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('@bob/notes', 0, 0, 6, 3), tile('notes', 0, 3), tile('@carol/todo', 4, 3)] },
      { folder: 'plan', cover: '@carol/plan', x: 4, y: 0, w: 4, h: 3, subTiles: [tile('@carol/plan', 0, 0, 6, 3), tile('mine', 0, 3)] },
    ]);
  });

  it('a board without the shape, a folder already, a broken file and its own output are left as they are', () => {
    expect(rules.foldersFromTopics(board([tile('a', 0, 0)]))).toBeNull();
    expect(rules.foldersFromTopics(board([folder('f', 0, 0, [tile('a', 0, 0)], { cover: 'a' })]))).toBeNull();
    expect(rules.foldersFromTopics('{"version":1,"pinned":[{"widget":"a","subTiles":[]}')).toBeNull();
    expect(rules.foldersFromTopics('[]')).toBeNull();
    const once = rules.foldersFromTopics(board([{ ...tile('a', 0, 0), subTiles: [tile('b', 0, 0)] }], { page: { pinned: [tile('b', 0, 0)] } }));
    expect(once).not.toBeNull();
    expect(rules.foldersFromTopics(once!)).toBeNull();
    // The page's own arrangement is the page's: left as it is.
    expect((JSON.parse(once!) as { page: unknown }).page).toEqual({ pinned: [tile('b', 0, 0)] });
  });
});

describe('the hub writes folders into the boards it holds', () => {
  let world: World;
  afterEach(() => world?.close());
  const old = [{ ...tile('todo', 0, 0), groupTitle: 'Daily', subMode: 'drill', subTiles: [tile('notes', 0, 0)] }];
  const asFolder = { folder: 'todo', groupTitle: 'Daily', cover: 'todo', x: 0, y: 0, w: 4, h: 3, subTiles: [tile('todo', 0, 0, 6, 3), tile('notes', 0, 3)] };
  const pinnedNow = async (as = 'alice') => (await world.api<BoardResponse>('GET', '/api/board', { as })).body.board.pinned;
  const setUp = async () => {
    world = await createWorld({ routineTickMs: 0 });
    for (const handle of ['alice', 'bob']) {
      world.addUser(handle);
      const files = boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'T', pinned: old }) });
      for (const kind of ['published', 'draft']) expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'aaa1234', files } })).status).toBe(200);
    }
    // Alice's board lives on the hub, Bob's in his workspace; both were there before the step.
    await toHub(world, 'alice');
    world.hub.context.server!.db.prepare("INSERT INTO board_folders_due (user_id) SELECT id FROM users WHERE workspace_mode = 'hub'").run();
  };
  const due = () => world.hub.context.server!.accounts.foldersDue();

  it('a board on the hub of the old shape has folders after the step, in both views and its history; run again, the step does nothing; an account with a workspace is left alone', async () => {
    await setUp();
    expect(due()).toEqual(['alice']);
    expect(await pinnedNow()).toEqual([tile('todo', 0, 0)]);
    foldersOnHub(world.hub.context);
    await waitFor(() => (due().length === 0 ? true : undefined));
    expect(await pinnedNow()).toEqual([asFolder]);
    expect((await world.api<BoardResponse>('GET', '/api/board?view=published', { as: 'alice' })).body.board.pinned).toEqual([asFolder]);
    const history = (await world.api('GET', '/api/history', { as: 'alice' })).body as { commits: { message: string }[] };
    expect(history.commits[0]?.message).toBe(rules.FOLDERS_MESSAGE);
    // Run again (a second start): nothing is due, nothing is written.
    foldersOnHub(world.hub.context);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(((await world.api('GET', '/api/history', { as: 'alice' })).body as { commits: unknown[] }).commits).toHaveLength(history.commits.length);
    // Bob's board is his workspace's: the hub does not write it, and it shows the problem until his runner starts.
    expect(await pinnedNow('bob')).toEqual([tile('todo', 0, 0)]);
  });

  it('a step interrupted before it was done goes on at the next start; one that finds no change takes the account off the list', async () => {
    await setUp();
    // Done already by an earlier start that stopped before it said so.
    foldersOnHub(world.hub.context);
    await waitFor(() => (due().length === 0 ? true : undefined));
    world.hub.context.server!.db.prepare("INSERT INTO board_folders_due (user_id) VALUES ('alice')").run();
    const before = ((await world.api('GET', '/api/history', { as: 'alice' })).body as { commits: unknown[] }).commits.length;
    foldersOnHub(world.hub.context);
    await waitFor(() => (due().length === 0 ? true : undefined));
    expect(((await world.api('GET', '/api/history', { as: 'alice' })).body as { commits: unknown[] }).commits).toHaveLength(before);
    expect(await pinnedNow()).toEqual([asFolder]);
  });

  it('a state of the history from before folders comes back with folders', async () => {
    await setUp();
    foldersOnHub(world.hub.context);
    await waitFor(() => (due().length === 0 ? true : undefined));
    const history = (await world.api('GET', '/api/history', { as: 'alice' })).body as { commits: { sha: string; message: string }[] };
    const first = history.commits.at(-1)!;
    const back = await world.api('POST', '/api/history/restore', { as: 'alice', body: { sha: first.sha } });
    expect(back.status, back.text).toBe(202);
    expect(await pinnedNow()).toEqual([asFolder]);
  });
});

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

describe('folders on a board that lives on the hub', () => {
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

  let world: World;
  afterEach(() => world?.close());
  const folderBoard = () =>
    boardFiles({
      'board.json': JSON.stringify({ version: 1, title: 'T', pinned: [folder('daily', 0, 0, [tile('todo', 0, 0), tile('notes', 4, 0)], { groupTitle: 'Daily', cover: 'todo' })] }),
      'widgets/extra/index.html': '<!doctype html><p>extra</p>',
      'widgets/extra/widget.json': JSON.stringify({ version: 1, title: 'Extra' }),
      'widgets/shared-notes/index.html': '<!doctype html><p>bob</p>',
    });
  const onHub = async () => {
    world = await createWorld({ config: { registration: 'open', workspaceMode: 'hybrid' }, routineTickMs: 0 });
    world.addUser('alice');
    world.addUser('bob');
    for (const kind of ['published', 'draft']) expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'aaa1234', files: folderBoard() } })).status).toBe(200);
    await toHub(world, 'alice');
  };
  const pinnedNow = async () => (await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' })).body.board.pinned;

  it('a layout with a folder and a tile someone shares in it is kept on the hub and the shared tile is resolved', async () => {
    await onHub();
    const bobFiles = boardFiles({
      'widgets/shared-notes/index.html': '<!doctype html><p>bob shared</p>',
      'widgets/shared-notes/widget.json': JSON.stringify({ version: 1, title: 'Bob Shared' }),
    });
    expect((await world.api('PUT', '/api/workspace/snapshot/published', { token: 'bob', body: { commit: 'bbb1234', files: bobFiles } })).status).toBe(200);
    expect((await world.api('PUT', '/api/shares/shared-notes', { as: 'bob', body: { lists: [], instance: 'view' } })).status).toBe(200);
    const pinned = [folder('daily', 0, 0, [tile('todo', 0, 0), tile('notes', 4, 0), tile('@bob/shared-notes', 8, 0)], { groupTitle: 'Daily', cover: 'todo' })];
    const put = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned } });
    expect(put.status, put.text).toBe(202);
    expect(put.body).toMatchObject({ applied: 'hub' });
    const board = (await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' })).body;
    expect(board.board.pinned).toEqual(pinned);
    expect(board.widgets['@bob/shared-notes']?.shared?.owner.id).toBe('bob');
  });

  it('removing a tile of a folder on the hub takes it out of the folder; the last one takes the folder; "Bring back" puts it back as a tile', async () => {
    await onHub();
    expect((await world.api('DELETE', '/api/widgets/notes', { as: 'alice' })).status).toBe(202);
    expect(await pinnedNow()).toEqual([folder('daily', 0, 0, [tile('todo', 0, 0)], { groupTitle: 'Daily', cover: 'todo' })]);
    expect((await world.api('DELETE', '/api/widgets/todo', { as: 'alice' })).status).toBe(202);
    expect(await pinnedNow()).toEqual([]);
    const history = await world.api('GET', '/api/history', { as: 'alice' });
    const back = await world.api('POST', '/api/widgets/notes/history/restore', { as: 'alice', body: { sha: history.body.removedWidgets.notes.removed } });
    expect(back.status, back.text).toBe(202);
    expect(await pinnedNow()).toEqual([tile('notes', 0, 0)]);
  });

  it('a stale arrangement with a folder keeps a tile that a take placed a moment ago, and the folder', async () => {
    await onHub();
    const taken = await takeIntoHubBoard(world.hub.context, 'alice', {
      entry: 'gallery:fresh',
      name: 'fresh',
      title: 'Fresh',
      files: [
        { path: 'index.html', content: '<!doctype html><p>fresh</p>' },
        { path: 'widget.json', content: JSON.stringify({ version: 1, title: 'Fresh' }) },
      ],
      place: true,
    });
    expect(taken).toMatchObject({ kind: 'done' });
    expect(await pinnedNow()).toEqual([folder('daily', 0, 0, [tile('todo', 0, 0), tile('notes', 4, 0)], { groupTitle: 'Daily', cover: 'todo' }), tile('fresh', 4, 0)]);
    // The page had not seen "fresh" yet: its arrangement moves the folder, puts "extra" into it and leaves "fresh" out.
    const moved = folder('daily', 4, 0, [tile('todo', 0, 0), tile('notes', 4, 0), tile('extra', 8, 0)], { groupTitle: 'Daily', cover: 'todo' });
    const stale = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [moved] } });
    expect(stale.status, stale.text).toBe(202);
    expect(stale.body.outcome.messageSaid).toMatchObject({ code: 'hubboard.kept' });
    expect(await pinnedNow()).toEqual([moved, tile('fresh', 4, 3)]);
  });
});
