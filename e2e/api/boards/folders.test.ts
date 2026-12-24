// Folders: a named set of tiles that is one cover on the board. The check of board.json and its
// sentences, the arrangement through PUT /api/layout, the public page's order, a folder's chat, and
// folders on a board that lives on the server. What the page does with them is in shell/test/folders.test.ts.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardFiles, checkedBoard, publish } from '../support/board.ts';
import { olderEntry, ownWorkspace, take, unpair } from '../support/hub-board.ts';
import type { BoardResponse, PageResponse, PinnedFolder, TileChatsResponse } from '../support/types.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World;
beforeEach(async () => {
  world = await createWorld();
  await world.addUser('alice');
});
afterEach(() => world.close());

const tile = (widget: string, x: number, y: number, w = 4, h = 3) => ({ widget, x, y, w, h });
const folder = (key: string, x: number, y: number, subTiles: ReturnType<typeof tile>[], extra: Partial<PinnedFolder> = {}): PinnedFolder => ({ folder: key, ...extra, x, y, w: 4, h: 3, subTiles });
const check = (pinned: unknown[], tiles: string[], page?: unknown[]) => checkedBoard(world, 'alice', { pinned, ...(page ? { page: { pinned: page } } : {}) }, tiles);

describe('the check of a folder', () => {
  const dirs = ['fitness', 'pace', 'shoes', 'sleep', 'budget', 'notes'];

  it('takes a folder with a name, a cover and its tiles on a grid of their own, and one named by its cover tile alone', async () => {
    const { board, problems } = await check(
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
  });

  it('says each rule of the shape in its own sentence', async () => {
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
    for (const [entry, expected] of cases) expect((await check([entry], dirs)).messages, JSON.stringify(entry)).toEqual(expected);
  });

  it('a key names one folder, and a tile only when that tile is in it; a widget has one tile on the board, in a folder or not; tiles in a folder do not overlap', async () => {
    const twice = await check([folder('f', 0, 0, [tile('pace', 0, 0)], { cover: 'pace' }), folder('f', 4, 0, [tile('shoes', 0, 0)], { cover: 'shoes' })], dirs);
    expect(twice.messages).toEqual([['error', 'pinned[1] is the folder "f" again (also pinned[0]), and a key names one folder; the folder is not shown']]);
    const named = await check([folder('notes', 0, 0, [tile('pace', 0, 0)], { cover: 'pace' }), tile('notes', 4, 0)], dirs);
    expect(named.messages).toEqual([['error', 'pinned[0].folder is "notes", the name of a tile outside it, and a folder\'s key names a tile only when that tile is in it; the folder is not shown']]);
    expect(named.board.pinned).toEqual([tile('notes', 4, 0)]);
    // Its own cover tile may share its name: the rewrite makes such folders.
    expect((await check([folder('pace', 0, 0, [tile('pace', 0, 0)], { cover: 'pace' })], dirs)).problems).toEqual([]);
    const again = await check([folder('f', 0, 0, [tile('pace', 0, 0)], { cover: 'pace' }), tile('pace', 4, 0)], dirs);
    expect(again.board.pinned).toEqual([]);
    expect(again.messages.map(([, m]) => m)).toEqual([expect.stringMatching(/^pinned\[1\] is "pace" again \(also pinned\[0\]\.subTiles\[0\]\)/)]);
    const overlap = await check([folder('f', 0, 0, [tile('pace', 0, 0, 6, 3), tile('shoes', 4, 0, 6, 3)], { cover: 'pace' })], dirs);
    expect(overlap.messages).toEqual([['error', expect.stringMatching(/^pinned\[0\]\.subTiles\[1\] \("shoes"\) overlaps pinned\[0\]\.subTiles\[0\] \("pace"\)/)]]);
  });

  it('the page has no folders: a folder there is not shown, and its tiles stand on their own', async () => {
    const { board, messages } = await check([tile('pace', 0, 0)], dirs, [folder('f', 0, 0, [tile('pace', 0, 0)], { cover: 'pace' }), tile('shoes', 4, 0)]);
    expect(board.page?.pinned).toEqual([tile('shoes', 4, 0)]);
    expect(messages).toEqual([['error', 'page.pinned[0] is a folder, and the page has none: it shows each tile on its own; it is not shown']]);
  });
});

describe('the count comes before the work', () => {
  it('200 tiles with those of their folders are laid out, 201 are not; tiles that are not valid count too', async () => {
    const names = Array.from({ length: 200 }, (_, i) => `w${i}`);
    const subs = (from: number, to: number) => names.slice(from, to).map((name, i) => tile(name, (i % 3) * 4, Math.floor(i / 3) * 3));
    const laid = await check([tile('w0', 0, 0), { folder: 'f', groupTitle: 'F', x: 4, y: 0, w: 4, h: 3, subTiles: subs(1, 200) }], names);
    expect((laid.board.pinned[1] as PinnedFolder).subTiles).toHaveLength(199);
    expect(laid.messages).toEqual([]);
    const over = await check([tile('w0', 0, 0), { folder: 'f', groupTitle: 'F', x: 4, y: 0, w: 4, h: 3, subTiles: [...subs(1, 200), {}] }], names);
    expect(over.board.pinned).toEqual([]);
    expect(over.messages).toEqual([['error', expect.stringMatching(/^pinned has 201 tiles including the tiles of folders/)]]);
  });

  describe('through the routes', () => {
    beforeEach(() => publish(world, 'alice'));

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
  const daily = [folder('daily', 0, 0, [tile('todo', 0, 0, 6, 3), tile('notes', 6, 0)], { groupTitle: 'Daily', cover: 'todo' })];
  const upload = (files = boardFiles()) => publish(world, 'alice', files);
  beforeEach(async () => {
    await upload();
  });
  it('the layout a runner gets keeps the shape: a folder with its own fields, a tile of five', async () => {
    const runner = await world.runner('alice');
    const ok = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: daily } });
    expect(ok.status, ok.text).toBe(202);
    const sent = await runner.waitFor((e) => e.event === 'trigger');
    expect((sent.data as { layout: unknown }).layout).toEqual({ pinned: daily });
  });

  it('a layout naming a field of no folder or a folder on the page is refused with the sentence of the check', async () => {
    await world.runner('alice');
    const stray = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [{ ...daily[0], subMode: 'tabs' }] } });
    expect(stray.status).toBe(400);
    expect(stray.body.error.message).toBe('pinned[0].subMode is not a known field');
    const onPage = await world.api('PUT', '/api/layout', { as: 'alice', body: { page: { pinned: daily } } });
    expect(onPage.status).toBe(400);
    expect(onPage.body.error.code).toBe('invalid_layout');
  });

  it("each layout the page's folder commands could get wrong is refused with the check's sentence: a folder in a folder, a tile twice, a cover outside its folder, a key that is a tile's name outside it", async () => {
    await world.runner('alice');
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
});

describe('the public page has no folders', () => {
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
  const upload = (pinned: unknown[]) => publish(world, 'alice', files(pinned));
  beforeEach(async () => {
    await upload([tile('pub', 0, 0), tile('third', 4, 0), tile('priv', 8, 0)]);
    for (const w of ['pub', 'third', 'priv']) expect((await world.api('PUT', `/api/shares/${w}`, { as: 'alice', body: { lists: [], instance: false, page: true } })).status).toBe(200);
    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
  });

  it("a folder's tiles stand in a row where the folder stands, the cover tile first, each moved left as far as it must to fit; nothing of the folder leaves", async () => {
    await upload([folder('secret', 8, 0, [tile('third', 6, 0, 6, 2), tile('pub', 0, 0), tile('priv', 0, 3)], { groupTitle: 'Secret folder', cover: 'priv' })]);
    const res = await world.api<PageResponse>('GET', '/api/pages/alice');
    expect(res.body.layout).toEqual([tile('priv', 8, 0), tile('pub', 8, 3), tile('third', 6, 6, 6, 2)]);
    expect(res.text).not.toMatch(/Secret folder|subTiles|groupTitle|"folder"|"cover"/);
    // The same order without a cover tile: by row and column.
    await upload([folder('secret', 2, 1, [tile('priv', 4, 0), tile('pub', 0, 0)], { groupTitle: 'Secret folder' })]);
    expect((await world.api<PageResponse>('GET', '/api/pages/alice')).body.layout.map((t) => t.widget)).toEqual(['pub', 'priv', 'third']);
  });

  it("a suspended account's page with a folder is no page: nothing of it is laid out or served", async () => {
    await upload([tile('pub', 0, 0), folder('secret', 4, 0, [tile('third', 0, 0)], { groupTitle: 'Secret folder' }), tile('priv', 8, 0)]);
    expect((await world.api<PageResponse>('GET', '/api/pages/alice')).status).toBe(200);
    await world.admin('suspend', 'alice');
    const res = await world.api('GET', '/api/pages/alice');
    expect(res.status).toBe(404);
    expect(res.text).not.toMatch(/third|pub|priv|Secret folder|subTiles/);
  });
});

describe("a folder's chat", () => {
  beforeEach(async () => {
    await publish(world, 'alice', boardFiles({
      'board.json': JSON.stringify({ version: 1, title: 'T', pinned: [folder('home', 0, 0, [tile('todo', 0, 0), tile('notes', 4, 0)], { groupTitle: 'Home' }), tile('extra', 4, 0)] }),
      'widgets/extra/index.html': '<!doctype html><p>extra</p>',
      'widgets/extra/widget.json': JSON.stringify({ version: 1, title: 'Extra' }),
    }));
  });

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

describe('folders on a board that lives on the hub', () => {

  const folderBoard = () =>
    boardFiles({
      'board.json': JSON.stringify({ version: 1, title: 'T', pinned: [folder('daily', 0, 0, [tile('todo', 0, 0), tile('notes', 4, 0)], { groupTitle: 'Daily', cover: 'todo' })] }),
      'widgets/extra/index.html': '<!doctype html><p>extra</p>',
      'widgets/extra/widget.json': JSON.stringify({ version: 1, title: 'Extra' }),
      'widgets/shared-notes/index.html': '<!doctype html><p>bob</p>',
    });
  const onHub = async () => {
    await world.close();
    world = await createWorld({ env: { WORKSPACE_MODE: 'hybrid' } });
    await world.addUser('bob');
    await ownWorkspace(world, 'alice', folderBoard());
    await unpair(world, 'alice');
  };
  const pinnedNow = async () => (await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' })).body.board.pinned;

  it('a layout with a folder and a tile someone shares in it is kept on the hub and the shared tile is resolved', async () => {
    await onHub();
    const bobFiles = boardFiles({
      'widgets/shared-notes/index.html': '<!doctype html><p>bob shared</p>',
      'widgets/shared-notes/widget.json': JSON.stringify({ version: 1, title: 'Bob Shared' }),
    });
    await publish(world, 'bob', bobFiles);
    expect((await world.api('PUT', '/api/shares/shared-notes', { as: 'bob', body: { lists: [], instance: 'view' } })).status).toBe(200);
    const pinned = [folder('daily', 0, 0, [tile('todo', 0, 0), tile('notes', 4, 0), tile('@bob/shared-notes', 8, 0)], { groupTitle: 'Daily', cover: 'todo' })];
    const put = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned } });
    expect(put.status, put.text).toBe(202);
    expect(put.body).toMatchObject({ applied: 'hub' });
    const board = (await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' })).body;
    expect(board.board.pinned).toEqual(pinned);
    expect(board.widgets['@bob/shared-notes']?.shared?.owner.handle).toBe('bob');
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
    expect(await take(world, 'alice', olderEntry(world, 'bob', 'fresh', { title: 'Fresh' }).id)).toBe('fresh');
    expect(await pinnedNow()).toEqual([folder('daily', 0, 0, [tile('todo', 0, 0), tile('notes', 4, 0)], { groupTitle: 'Daily', cover: 'todo' }), tile('fresh', 4, 0)]);
    // The page had not seen "fresh" yet: its arrangement moves the folder, puts "extra" into it and leaves "fresh" out.
    const moved = folder('daily', 4, 0, [tile('todo', 0, 0), tile('notes', 4, 0), tile('extra', 8, 0)], { groupTitle: 'Daily', cover: 'todo' });
    const stale = await world.api('PUT', '/api/layout', { as: 'alice', body: { pinned: [moved] } });
    expect(stale.status, stale.text).toBe(202);
    expect(stale.body.outcome.messageSaid).toMatchObject({ code: 'hubboard.kept' });
    expect(await pinnedNow()).toEqual([moved, tile('fresh', 4, 3)]);
  });
});
