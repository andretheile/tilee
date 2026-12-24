// The tile that shows what the assistant knows ("kind": "memory"). Nothing of the notes is in it: the
// page asks the workspace for them and draws them, for the person alone. So every way a tile can leave
// a board is tried here, one by one, and each has to end with nothing: shared with a person, a list,
// everyone or several at once, a page, a public link, a push address, proposed contents, a published
// tile from outside, the gallery, an app. And a tile that was shared before it became this one stops
// being shared. Then how the tile gets onto the board, and what a broken one looks like.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hasOwnPage, memoryManifest, tileReach } from '@tilee/rules/tile-kinds';
import { boardCameToHub, bringBackBoards, seedHubBoard } from '../src/hub-board.ts';
import { judgeCopy } from '../src/library-check.ts';
import { MODERN_VERSION } from '../src/mcp-api.ts';
import { checkPublishedWidget } from '../src/publish-check.ts';
import type { BoardResponse, MemoryTileResponse } from '../src/shared/types.ts';
import { boardFiles, idFor, removeTempDirs, waitFor } from './helpers.ts';
import { accessFor, createMcpWorld } from './mcp-world.ts';
import { BASE, REPORT, type World } from './world.ts';

const WIDGETS = 'http://localhost:4401';
const TILE = memoryManifest();
const NOTE = 'Blue-heron-7731';

let world: World;
let family = '';
const server = () => world.hub.context.server!;
const code = (res: { status: number; body: any }) => [res.status, res.body?.error?.code];

const files = (tile: string | null = TILE, page: Record<string, string> = {}) =>
  boardFiles({
    'board.json': JSON.stringify({ version: 1, title: 'Alice', pinned: [{ widget: 'memory', x: 0, y: 0, w: 4, h: 4 }, { widget: 'todo', x: 4, y: 0, w: 4, h: 3 }] }),
    ...(tile === null ? {} : { 'widgets/memory/widget.json': tile }),
    ...page,
  });
/** The same name as an ordinary tile, as it may have been before. */
const ordinary = () => files(JSON.stringify({ version: 1, title: 'Old' }), { 'widgets/memory/index.html': `<p>${NOTE}</p>` });

async function upload(handle: string, given: Record<string, string>): Promise<void> {
  for (const kind of ['published', 'draft']) {
    const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files: given } });
    expect(res.status, res.text).toBe(200);
  }
}
const board = async (as = 'alice') => (await world.api<BoardResponse>('GET', '/api/board', { as })).body;
const share = (body: Record<string, unknown>, widget = 'memory') => world.api('PUT', `/api/shares/${widget}`, { as: 'alice', body: { lists: [], instance: false, ...body } });
const widget = (path: string) => world.hub.widgetApp.request(`${WIDGETS}${path}`);

beforeEach(async () => {
  world = await createMcpWorld({ routineTickMs: 0, triggerTimeoutMs: 60_000 });
  for (const handle of ['alice', 'bob']) world.addUser(handle);
  await upload('alice', files());
  await upload('bob', boardFiles());
  family = (await world.api('POST', '/api/lists', { as: 'alice', body: { name: 'Family' } })).body.id;
  expect((await world.api('PUT', `/api/lists/${family}/members/bob`, { as: 'alice' })).status).toBe(200);
  expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
});
afterEach(() => world.close());
afterAll(removeTempDirs);

describe('the kind', () => {
  it('is a tile of the board without a document, and the only kind that nobody else ever gets', async () => {
    const { widgets, problems } = await board();
    expect(widgets.memory).toMatchObject({ manifest: { kind: 'memory', title: 'Memory' }, url: '' });
    expect(problems).toEqual([]);
    expect(['widget', 'embed', 'site', 'memory', 'a-kind-of-tomorrow', null].filter((kind) => tileReach({ kind }) === 'owner')).toEqual(['memory']);
    expect(hasOwnPage({ kind: 'memory' })).toBe(false);
  });

  it('is one a board: a second one is a mistake in the list and is not shown', async () => {
    await upload('alice', files(TILE, { 'widgets/again/widget.json': TILE }));
    const { widgets, problems } = await board();
    expect(Object.keys(widgets).filter((name) => widgets[name]!.manifest.kind === 'memory')).toEqual(['again']);
    expect(problems).toMatchObject([{ level: 'error', file: 'widgets/memory/widget.json', messageSaid: { code: 'problem.memory_twice', values: { name: 'again' } } }]);
  });

  it('serves no document: one beside it is named and never shown, and so is a script', async () => {
    await upload('alice', files(JSON.stringify({ ...JSON.parse(TILE), refresh: { command: './refresh.mjs', every: '1h' } }), { 'widgets/memory/index.html': `<p>${NOTE}</p>` }));
    const { widgets, problems } = await board();
    expect(widgets.memory!.url).toBe('');
    expect(problems.map((p) => [p.level, p.messageSaid?.code]).sort()).toEqual([['warning', 'problem.memory_html'], ['warning', 'problem.memory_no_data']]);
    // Whatever address somebody makes up for it, the origin of the tiles has nothing there.
    for (const path of [`/w/${idFor('alice')}/memory/`, `/w/${idFor('alice')}/memory/?view=draft`]) {
      const res = await widget(path);
      expect(res.status, path).not.toBe(200);
      expect(await res.text(), path).not.toContain(NOTE);
    }
  });

  it('is a warning of the board, not the end of it, where a field is wrong; the other tiles stay', async () => {
    await upload('alice', files(JSON.stringify({ version: 1, title: 'Memory', kind: 'memory-of-tomorrow' })));
    const { widgets, problems } = await board();
    expect(Object.keys(widgets).sort()).toEqual(['notes', 'todo']);
    expect(problems.some((p) => p.file === 'widgets/memory/widget.json')).toBe(true);
  });
});

describe('it never leaves the board', () => {
  it('is refused for a person, a list, everyone, several at once, a page and a public link', async () => {
    const refused = [409, 'owner_only'];
    expect(code(await world.api('PUT', '/api/shares/memory/people/bob', { as: 'alice', body: { access: 'view' } }))).toEqual(refused);
    expect(code(await share({ lists: [{ id: family, access: 'view' }] }))).toEqual(refused);
    expect(code(await share({ instance: 'view' }))).toEqual(refused);
    expect(code(await share({ page: true }))).toEqual(refused);
    expect(code(await world.api('POST', '/api/shares', { as: 'alice', body: { widgets: ['todo', 'memory'], lists: [], persons: [{ handle: 'bob', access: 'view' }], instance: false } }))).toEqual(refused);
    expect(code(await world.api('POST', '/api/shares/memory/public-link', { as: 'alice' }))).toEqual(refused);
    // Nothing of it was kept, for the other tile of the same request neither.
    expect((await world.api('GET', '/api/shared', { as: 'bob' })).text).not.toContain('memory');
    expect((await world.api('GET', '/api/shared', { as: 'bob' })).text).not.toContain('todo');
    expect((await world.api('GET', '/api/pages/alice', { as: 'bob' })).text).not.toContain('memory');
    // Taking away what is not there stays allowed.
    expect((await share({ page: false })).status).toBe(200);
  });

  it('has no push address, no contents to write, and none to read', async () => {
    expect((await world.api('POST', '/api/widgets/memory/push-address', { as: 'alice' })).status).toBe(409);
    expect(code(await world.api('PUT', '/api/data/memory', { as: 'alice', body: { text: NOTE } }))).toEqual([409, 'no_contents']);
    expect(code(await world.api('PUT', '/api/data/memory', { token: 'alice', body: { text: NOTE } }))).toEqual([409, 'no_contents']);
    expect((await world.api('GET', '/api/data/memory', { as: 'alice' })).body.data).toBeNull();
  });

  it('a tile that was shared every way and becomes this one is shared with nobody from that moment', async () => {
    await upload('alice', ordinary());
    expect((await share({ lists: [{ id: family, access: 'edit' }], instance: 'view', page: true })).status).toBe(200);
    expect((await world.api('PUT', '/api/shares/memory/people/bob', { as: 'alice', body: { access: 'view' } })).status).toBe(200);
    const link = (await world.api('POST', '/api/shares/memory/public-link', { as: 'alice' })).body.url as string;
    const address = (await world.api('POST', '/api/widgets/memory/push-address', { as: 'alice' })).body.url as string;
    expect((await world.api('PUT', '/api/data/memory', { as: 'alice', body: { text: NOTE } })).status).toBe(200);
    await upload('bob', boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'Bob', pinned: [{ widget: '@alice/memory', x: 0, y: 0, w: 4, h: 3 }] }) }));

    // Bob and the public have it now, by every way.
    const token = new URL(link).pathname.split('/').filter(Boolean).at(-1)!;
    const bobs = (await board('bob')).widgets['@alice/memory']!;
    const sealed = new URL(bobs.url).pathname;
    const page = (await world.api('GET', '/api/pages/alice')).body.widgets.memory.url as string;
    const open = (await world.api('GET', `/api/public/${token}`)).body.url as string;
    for (const path of [sealed, new URL(page).pathname, new URL(open).pathname]) expect((await widget(path)).status, path).toBe(200);
    expect((await world.api('GET', '/api/shared/alice/memory/data', { as: 'bob' })).body.data).toEqual({ text: NOTE });

    await upload('alice', files());

    expect((await board('bob')).widgets['@alice/memory']).toBeUndefined();
    for (const path of ['/api/shared', '/api/board', '/api/shared/alice/memory/data', '/api/pages/alice', '/api/pages/alice/data/memory', `/api/public/${token}`]) {
      const res = await world.api('GET', path, { as: 'bob' });
      expect(res.text, path).not.toContain(NOTE);
      expect(res.text, path).not.toContain('"Memory"');
    }
    expect((await world.api('GET', '/api/shared/alice/memory/data', { as: 'bob' })).status).toBe(404);
    expect((await world.api('PUT', '/api/shared/alice/memory/data', { as: 'bob', body: { text: 'x' } })).status).toBe(404);
    expect((await world.api('GET', '/api/pages/alice/data/memory')).status).toBe(404);
    expect((await world.api('GET', `/api/public/${token}`)).status).toBe(404);
    // The addresses that were made before are worth nothing.
    for (const path of [sealed, new URL(page).pathname, new URL(open).pathname]) {
      const res = await widget(path);
      expect(res.status, path).not.toBe(200);
      expect(await res.text(), path).not.toContain(NOTE);
    }
    expect((await world.hub.shellApp.request(address, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":"x"}' })).status).toBe(404);
    // And nothing is left for the day the name belongs to an ordinary tile again.
    await upload('alice', ordinary());
    expect((await board('bob')).widgets['@alice/memory']).toBeUndefined();
    expect((await world.api('GET', `/api/public/${token}`)).status).toBe(404);
  });

  it('with only the draft changed, the owner sees the new tile and what was kept is not given for it', async () => {
    await upload('alice', ordinary());
    expect((await world.api('PUT', '/api/data/memory', { as: 'alice', body: { text: NOTE } })).status).toBe(200);
    expect((await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'alice', body: { commit: 'def5678', files: files() } })).status).toBe(200);
    expect((await world.api('GET', '/api/data/memory', { as: 'alice' })).body.data).toBeNull();
    // What waits to be published cannot be shared by its new name either: what the others get is the published tile.
    expect((await board()).widgets.memory!.url).toBe('');
  });

  it('is refused by the gallery and as a tile published from outside', () => {
    const copy = [{ path: 'widget.json', content: TILE }];
    expect(judgeCopy(copy, [], null, 'memory').problems.map((p) => p.messageSaid?.code)).toContain('library.problem.memory');
    const outside = checkPublishedWidget(new TextEncoder().encode(JSON.stringify({ files: { 'widget.json': TILE, 'index.html': '<p>x</p>' }, version: 'v1' })), 'src');
    expect(outside).toMatchObject({ problems: expect.arrayContaining([expect.objectContaining({ reason: 'memory' })]) });
  });

  it('an app with every right learns nothing of it: not in the list, not to read, not to write', async () => {
    const app = accessFor(world, 'alice', ['board:read', 'board:write', 'board:assistant']).accessToken;
    const tool = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await world.hub.shellApp.request(`${BASE}/api/mcp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${app}`, 'content-type': 'application/json', 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': 'tools/call', 'mcp-name': name },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN_VERSION, 'io.modelcontextprotocol/clientCapabilities': {} } } }),
      });
      return ((await res.json()) as { result: { isError?: true; structuredContent: any } }).result;
    };
    const listed = await tool('list_tiles');
    expect(JSON.stringify(listed)).toContain('todo');
    expect(JSON.stringify(listed).toLowerCase()).not.toContain('memory');
    // The same answer as for a tile that is not there at all.
    const known = await tool('read_tile_data', { tile: 'memory' });
    const never = await tool('read_tile_data', { tile: 'nothing' });
    expect(known.isError).toBe(true);
    expect(JSON.stringify(known).replaceAll('memory', 'nothing')).toBe(JSON.stringify(never));
    const written = await tool('write_tile_data', { tile: 'memory', data: { text: NOTE }, base: null });
    expect(written.isError).toBe(true);
    expect(await world.hub.context.store.get(idFor('alice'), 'memory')).toBeNull();
  });
});

describe('putting it on the board', () => {
  const add = (init: Record<string, unknown> = { as: 'alice' }) => world.api<MemoryTileResponse>('POST', '/api/notes/tile', { ...init, body: {} });
  beforeEach(async () => {
    await upload('alice', files(null));
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
  });

  it('asks the workspace, once, and says in the event which tile it became', async () => {
    const page = await world.shell('alice');
    expect(code(await add())).toEqual([409, 'workspace_offline']);
    const runner = await world.runner('alice', 'folders, notes, memory');
    await world.hub.context.store.write(idFor('alice'), 'memory', JSON.stringify({ text: 'kept from an old tile' }));
    const sent = await add();
    expect(sent.status, sent.text).toBe(202);
    const trigger = (await runner.waitFor((e) => e.event === 'trigger')).data as Record<string, unknown>;
    // The name of a tile that was there once is not used again: what it holds belongs to that one.
    expect(trigger).toMatchObject({ id: sent.body.trigger, type: 'memory-tile', avoid: ['memory'] });
    // It carries nothing of the notes, and no other field.
    expect(Object.keys(trigger).sort()).toEqual(['avoid', 'id', 'type']);
    expect((await world.request('POST', `/api/workspace/triggers/${sent.body.trigger}/result`, { token: 'alice', body: { ok: true, message: '', widget: 'memory-2' } })).status).toBe(200);
    const told = await page.waitFor((e) => e.event === 'trigger');
    expect(told.data).toMatchObject({ id: sent.body.trigger, ok: true, widget: 'memory-2' });
  });

  it('is refused where there is one, on or off the grid, and where the workspace is older', async () => {
    const old = await world.runner('alice', 'folders, notes');
    expect(code(await add())).toEqual([409, 'runner_before_memory']);
    old.close();
    await waitFor(() => !server().triggers.isOnline(idFor('alice')));
    const runner = await world.runner('alice', 'folders, notes, memory');
    await upload('alice', boardFiles({ 'widgets/what-i-know/widget.json': TILE }));
    expect(code(await add())).toEqual([409, 'memory_there']);
    expect(runner.events.filter((e) => e.event === 'trigger')).toEqual([]);
  });

  it('only the person asks for it: no workspace token, no app, no board without a workspace', async () => {
    const runner = await world.runner('alice', 'folders, notes, memory');
    expect((await add({})).status).toBe(401);
    expect((await add({ token: 'alice' })).status).toBe(403);
    const app = accessFor(world, 'alice', ['board:read', 'board:write', 'board:assistant']).accessToken;
    expect([401, 403]).toContain((await add({ headers: { authorization: `Bearer ${app}` } })).status);
    world.addUser('carol');
    server().accounts.moveWorkspace(idFor('carol'), 'hub');
    await seedHubBoard(world.hub.context, idFor('carol'), 'en');
    expect(code(await add({ as: 'carol' }))).toEqual([404, 'no_notes']);
    expect(runner.events.filter((e) => e.event === 'trigger')).toEqual([]);
  });
});
