// A board from its workspace to its page: what a runner sends, what the page gets of it and hears, and what the tiles hold.

import { afterEach, expect, test } from 'vitest';
import { boardFiles } from '../support/board.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

afterEach(closeWorlds);

const COMMIT = 'a1b2c3d';

/** Sends a view of a board, as the runner does after every change. */
function send(world: World, handle: string, view: 'draft' | 'published', files: Record<string, string>, more: Record<string, unknown> = {}) {
  return world.api('PUT', `/api/workspace/snapshot/${view}`, { token: handle, body: { commit: COMMIT, files, ...more } });
}

async function withBoard(): Promise<World> {
  const world = await createWorld();
  await world.addUser('alice');
  for (const view of ['draft', 'published'] as const) expect((await send(world, 'alice', view, boardFiles())).body).toEqual({ ok: true });
  return world;
}

const board = async (world: World, query = '', as = 'alice') => (await world.api('GET', `/api/board${query}`, { as })).body;

test('the page gets the board that the workspace sent', async () => {
  const world = await createWorld();
  await world.addUser('alice');
  const none = await board(world);
  expect(none).toMatchObject({ appName: 'Tilee', mode: 'server', user: 'alice', widgetOrigin: world.widgetOrigin, view: 'draft', hasUnpublishedChanges: false, widgets: {}, pages: true, frameHosts: [] });
  expect(none.board).toMatchObject({ version: 1, title: 'My board', pinned: [] });
  expect(none.problems).toEqual([expect.objectContaining({ level: 'warning', messageSaid: { code: 'problem.no_snapshot' } })]);

  await send(world, 'alice', 'draft', boardFiles());
  const draft = await board(world);
  expect(draft.board).toMatchObject({ title: 'Snapshot board', pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }] });
  expect(draft).toMatchObject({ theme: { mode: 'dark' }, hasUnpublishedChanges: true, problems: [], workspace: { online: false } });
  expect(Object.keys(draft.widgets).sort()).toEqual(['notes', 'todo']);
  const { manifest, revision, url } = draft.widgets.todo;
  expect(manifest).toMatchObject({ title: 'Todo', refresh: { command: './refresh.mjs', every: '15m' } });
  expect(revision).toMatch(/^[0-9a-f]{12}$/);
  expect(url).toMatch(/^http:\/\/[^/]+\/w\/\d{15}\/todo\/\?v=draft&t=\d+\.[\w-]{43}$/);

  await send(world, 'alice', 'published', boardFiles());
  const published = await board(world, '?view=published');
  expect(published).toMatchObject({ view: 'published', hasUnpublishedChanges: false });
  expect(published.widgets.todo.revision).toBe(revision);
  expect((await world.api('GET', '/api/board?view=other', { as: 'alice' })).body.error.code).toBe('invalid_view');
  expect((await world.api('GET', '/api/board')).status).toBe(401);
  expect((await world.api('GET', '/api/board', { token: 'alice' })).body.error.code).toBe('token_not_allowed');
});

test('a page hears what is different on a board that is sent anew', async () => {
  const world = await withBoard();
  await world.addUser('bob');
  // Something waits to be published, and that does not change here.
  const notes = { 'widgets/notes/index.html': '<p>notes v2</p>' };
  await send(world, 'alice', 'draft', boardFiles(notes));
  const [page, other] = [await world.shell('alice'), await world.shell('bob')];
  const heard = (stream = page) => stream.events.filter(({ event }) => event === 'widget' || event === 'board');
  const before = (await board(world)).widgets.todo.revision;

  await send(world, 'alice', 'draft', boardFiles(notes));
  expect(heard()).toEqual([]);

  await send(world, 'alice', 'draft', boardFiles({ ...notes, 'widgets/todo/index.html': '<p>todo v2</p>' }));
  const { revision } = (await board(world)).widgets.todo;
  expect(revision).not.toBe(before);
  expect(heard()).toEqual([{ event: 'widget', data: expect.objectContaining({ name: 'todo', revision }) }]);
  expect((await board(world, '?view=published')).widgets.todo.revision).toBe(before);

  await send(world, 'alice', 'draft', boardFiles({ ...notes, 'theme.json': '{ "version": 1, "mode": "light" }' }));
  expect(heard().at(-1)?.event).toBe('board');
  expect(heard(other)).toEqual([]);
});

test('what cannot be shown is left out and said, and what is no board changes nothing', async () => {
  const world = await withBoard();
  const { 'widgets/notes/index.html': _, ...files } = boardFiles({ 'widgets/todo/widget.json': '{' });
  await send(world, 'alice', 'draft', files, { problems: [{ level: 'warning', file: 'widgets/big/index.html', message: 'left out' }] });
  const draft = await board(world);
  expect(draft.widgets).toEqual({});
  expect(draft.problems.map((problem: { file: string }) => problem.file)).toEqual(['widgets/notes/index.html', 'widgets/todo/widget.json', 'widgets/big/index.html']);
  const check = (await world.api('GET', '/api/check', { token: 'alice' })).body;
  expect(check).toMatchObject({ ok: false, problems: draft.problems, runtimeErrors: [], viewers: 0 });

  for (const [body, code] of [
    ['{', 'invalid_json'],
    [{ commit: 'main', files: {} }, 'invalid_body'],
    [{ commit: COMMIT, files: { 'widgets/todo/../secret': '' } }, 'invalid_path'],
  ] as const) {
    const refused = await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body });
    expect([refused.status, refused.body.error?.code]).toEqual([400, code]);
  }
  expect((await world.api('PUT', '/api/workspace/snapshot/other', { token: 'alice', body: {} })).body.error.code).toBe('unknown_snapshot');
  expect((await world.api('PUT', '/api/workspace/snapshot/draft', { as: 'alice', body: {} })).status).toBe(403);
  expect((await board(world)).problems).toEqual(draft.problems);
});

test('a tile holds what was written last, and every page of the account hears it', async () => {
  const world = await withBoard();
  const page = await world.shell('alice');
  expect((await world.api('GET', '/api/data/todo', { as: 'alice' })).body).toEqual({ data: null, updatedAt: null, by: null });
  const first = await world.api('PUT', '/api/data/todo?base=', { as: 'alice', body: { items: ['milk'] } });
  const { updatedAt } = first.body;
  const by = { id: 'alice', name: 'Alice Example' };
  expect(first.body).toEqual({ updatedAt, by });
  expect(page.events.filter(({ event }) => event === 'data')).toEqual([{ event: 'data', data: { name: 'todo', data: { items: ['milk'] }, updatedAt, by } }]);
  expect((await world.api('GET', '/api/data/todo', { token: 'alice' })).body).toEqual({ data: { items: ['milk'] }, updatedAt, by });

  // A change that was made from an older state does not undo the one in between.
  await world.pass(1000);
  expect((await world.api('PUT', `/api/data/todo?base=${updatedAt}`, { token: 'alice', body: { items: [] } })).body.by).toBeNull();
  const late = await world.api('PUT', `/api/data/todo?base=${updatedAt}`, { as: 'alice', body: { items: ['bread'] } });
  expect([late.status, late.body.error.code]).toEqual([409, 'changed']);
  expect((await world.api('GET', '/api/data/todo', { as: 'alice' })).body.data).toEqual({ items: [] });

  expect((await world.api('PUT', '/api/data/gone', { as: 'alice', body: 1 })).body.error.code).toBe('unknown_widget');
  expect((await world.api('GET', '/api/data/No%20Tile', { as: 'alice' })).body.error.code).toBe('invalid_widget_name');
});

test('whoever builds a tile hears what goes wrong in it', async () => {
  const world = await withBoard();
  await world.shell('alice');
  const failed = { widget: 'todo', message: 'x is not a function', stack: 'at render' };
  expect((await world.api('POST', '/api/widget-errors', { as: 'alice', body: failed })).status).toBe(200);
  const check = async () => (await world.api('GET', '/api/check', { token: 'alice' })).body;
  expect(await check()).toMatchObject({ ok: false, problems: [], viewers: 1, runtimeErrors: [{ widget: 'todo', message: failed.message, stack: failed.stack }] });
  // The next page of the tile starts without them.
  await send(world, 'alice', 'draft', boardFiles({ 'widgets/todo/index.html': '<p>todo v2</p>' }));
  expect(await check()).toMatchObject({ ok: true, runtimeErrors: [] });
});

test('the history is what the workspace says of its commits', async () => {
  const world = await withBoard();
  const commits = [{ sha: COMMIT, message: 'Add a list', at: '2026-12-24T09:00:00+01:00', author: 'Builder', widgets: ['todo'] }];
  const history = async () => (await world.api('GET', '/api/history', { as: 'alice' })).body;
  expect(await history()).toMatchObject({ head: null, commits: [], workspace: { online: false } });
  const page = await world.shell('alice');
  expect((await world.api('PUT', '/api/workspace/history', { token: 'alice', body: { head: COMMIT, commits } })).body).toEqual({ ok: true });
  expect(page.events.map(({ event }) => event)).toContain('history');
  expect(await history()).toMatchObject({ head: COMMIT, commits });
});

test('the scripts that its pages load are known once a board is stored, before anybody looks at it', async () => {
  const world = await createWorld();
  await world.addUser('alice');
  const loads = (version: string) => boardFiles({ 'widgets/notes/index.html': `<script src="https://cdn.jsdelivr.net/npm/chart.js@${version}/dist/chart.umd.min.js"></script>` });
  const named = () => world.db.prepare("SELECT view, path FROM tile_library_names WHERE path LIKE '/npm/chart.js@%' ORDER BY view, path").all().map((row) => ({ ...row }));
  const script = (view: string, version: string) => ({ view, path: `/npm/chart.js@${version}/dist/chart.umd.min.js` });

  await send(world, 'alice', 'draft', loads('4.4.1'));
  await expect.poll(named).toEqual([script('draft', '4.4.1')]);
  await send(world, 'alice', 'published', loads('4.4.1'));
  await expect.poll(named).toEqual([script('draft', '4.4.1'), script('published', '4.4.1')]);
  await send(world, 'alice', 'draft', loads('4.4.2'));
  await expect.poll(named).toEqual([script('draft', '4.4.2'), script('published', '4.4.1')]);
});
