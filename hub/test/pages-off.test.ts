// The instance switch for pages (PAGES, off by default). With it off no page exists: every page
// path answers as for an unknown handle, "on my page" cannot be set, and flags stored while it was
// on count for nothing anywhere (the check, events, the workspace's view, the run-token rule) until
// it is on again. Everything else works as it does with pages on. Switching it off is a restart of
// the hub with PAGES=off; a hub with pages in use loses them all at that moment.

import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import type { Hub } from '../src/hub.ts';
import { createHub } from './test-hub.ts';
import { boardFiles, createInvite, idFor, readEvents, removeTempDirs, serverConfig, tempDir, type EventStream } from './helpers.ts';
import { BASE } from './world.ts';

const WIDGETS = 'http://localhost:4401';
const hubs: Hub[] = [];
const streams: EventStream[] = [];
afterEach(async () => {
  for (const stream of streams.splice(0)) stream.close();
  for (const hub of hubs.splice(0)) await hub.close();
});
afterAll(removeTempDirs);

function start(dataDir: string, pages: boolean): Hub {
  const hub = createHub({ ...serverConfig(dataDir), pages, explore: true }, { routineTickMs: 0 });
  hubs.push(hub);
  return hub;
}

async function stopAll(): Promise<void> {
  for (const stream of streams.splice(0)) stream.close();
  for (const hub of hubs.splice(0)) await hub.close();
}

type Call = { cookie?: string; token?: string; body?: unknown };
async function call(hub: Hub, method: string, path: string, init: Call = {}) {
  const headers: Record<string, string> = {};
  if (init.cookie) headers.cookie = init.cookie;
  if (init.token) headers.authorization = `Bearer ${init.token}`;
  if (method !== 'GET') headers.origin = BASE;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  const res = await hub.shellApp.request(`${BASE}${path}`, { method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  const text = await res.text();
  const shape = { status: res.status, headers: [...res.headers.entries()].filter(([n]) => n !== 'date').sort(), text };
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    // text
  }
  return { ...shape, body };
}

async function stream(hub: Hub, path: string, cookie?: string): Promise<EventStream> {
  const controller = new AbortController();
  const res = await hub.shellApp.request(`${BASE}${path}`, { headers: cookie ? { cookie } : {}, signal: controller.signal });
  const events = await readEvents(res, controller);
  streams.push(events);
  return events;
}

/** Alice (todo on her page, notes for everyone) and Carol, who has Alice's todo on her board. */
async function setUp(hub: Hub) {
  const accounts = hub.context.server!.accounts;
  const users: Record<string, { cookie: string; token: string }> = {};
  for (const id of ['alice', 'carol']) {
    expect(accounts.acceptInvite(createInvite(accounts, null), { handle: id, name: `${id} Example`, password: 'not used' }).ok).toBe(true);
    users[id] = { cookie: `board_session=${accounts.createSession(idFor(id))}`, token: accounts.createWorkspaceToken(idFor(id)) };
  }
  const alice = users.alice!;
  const carol = users.carol!;
  for (const kind of ['published', 'draft']) {
    expect((await call(hub, 'PUT', `/api/workspace/snapshot/${kind}`, { token: alice.token, body: { commit: 'abc1234', files: boardFiles() } })).status).toBe(200);
    const carolFiles = boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'Carol', pinned: [{ widget: '@alice/todo', x: 0, y: 0, w: 4, h: 3 }] }) });
    expect((await call(hub, 'PUT', `/api/workspace/snapshot/${kind}`, { token: carol.token, body: { commit: 'abc1234', files: carolFiles } })).status).toBe(200);
  }
  await call(hub, 'PUT', '/api/data/todo', { token: alice.token, body: { items: ['milk'] } });
  return { alice, carol };
}

describe('the PAGES setting', () => {
  it('is off unless the instance switches it on', () => {
    expect(loadConfig({}, []).pages).toBe(false);
    expect(loadConfig({ PAGES: 'on' }, []).pages).toBe(true);
    expect(loadConfig({ PAGES: 'off' }, []).pages).toBe(false);
    expect(() => loadConfig({ PAGES: 'maybe' }, [])).toThrow(/PAGES/);
  });
});

describe('a hub without pages', () => {
  it('has no page anywhere and does not let "on my page" be set; the rest of 5e works', async () => {
    const hub = start(await tempDir('hub-pages-off-'), false);
    const { alice, carol } = await setUp(hub);
    // Nothing to switch on, nothing to set.
    expect((await call(hub, 'GET', '/api/me/page', { cookie: alice.cookie })).body.error.code).toBe('pages_off');
    expect((await call(hub, 'PUT', '/api/me/page', { cookie: alice.cookie, body: { enabled: true } })).body.error.code).toBe('pages_off');
    const refused = await call(hub, 'PUT', '/api/shares/todo', { cookie: alice.cookie, body: { lists: [], instance: false, page: true } });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('pages_off');
    expect((await call(hub, 'PUT', '/api/layout', { cookie: alice.cookie, body: { page: { pinned: [] } } })).body.error.code).toBe('pages_off');
    // Other sharing goes on; a page part sent as false is simply nothing.
    expect((await call(hub, 'PUT', '/api/shares/notes', { cookie: alice.cookie, body: { lists: [], instance: 'view', page: false } })).body).toMatchObject({ instance: 'view', page: false });
    // Every page path answers as for an unknown handle, the page's own address on the shell too.
    const unknown = await call(hub, 'GET', '/api/pages/nobody');
    for (const path of ['/api/pages/alice', '/api/pages/alice?as=public']) {
      const { status, headers, text } = await call(hub, 'GET', path, { cookie: alice.cookie });
      expect({ status, headers, text }).toEqual({ status: unknown.status, headers: unknown.headers, text: unknown.text });
    }
    expect((await call(hub, 'GET', '/api/explore')).status).toBe(404);
    const board = (await call(hub, 'GET', '/api/board', { cookie: alice.cookie })).body;
    expect(board.pages).toBe(false);
    // Page accounts, embeds and "Put on my board" from what is shared do not need pages.
    expect((await call(hub, 'POST', '/api/page-accounts', { cookie: alice.cookie, body: { handle: 'club', name: 'Club' } })).status).toBe(201);
    expect((await call(hub, 'PUT', '/api/me/embed-hosts', { cookie: alice.cookie, body: { hosts: ['example.org'] } })).status).toBe(200);
    expect((await call(hub, 'GET', '/api/shared', { cookie: carol.cookie })).body.widgets.map((w: { ref: string }) => w.ref)).toEqual(['@alice/notes']);
  });
});

describe('switching pages off on a hub with pages in use', () => {
  it('ends everything at once, keeps the flags, and brings them back when it is on again', async () => {
    const dataDir = await tempDir('hub-pages-switch-');
    let hub = start(dataDir, true);
    const { alice, carol } = await setUp(hub);
    expect((await call(hub, 'PUT', '/api/me/page', { cookie: alice.cookie, body: { enabled: true } })).status).toBe(200);
    expect((await call(hub, 'PUT', '/api/shares/todo', { cookie: alice.cookie, body: { lists: [], instance: false, page: true } })).status).toBe(200);
    const page = (await call(hub, 'GET', '/api/pages/alice')).body;
    expect(Object.keys(page.widgets)).toEqual(['todo']);
    const doc = page.widgets.todo.url as string;
    expect(doc.startsWith(`${WIDGETS}/v/`)).toBe(true);
    expect((await call(hub, 'GET', '/api/board', { cookie: carol.cookie })).body.widgets['@alice/todo']?.shared.via).toEqual(['page']);
    expect((await call(hub, 'GET', '/api/workspace/shares', { token: alice.token })).body.widgets.todo).toMatchObject({ page: true });
    const open = await stream(hub, '/api/pages/alice/events');

    // The hub is started again with PAGES=off.
    await stopAll();
    await open.ended;
    hub = start(dataDir, false);
    const unknown = await call(hub, 'GET', '/api/pages/nobody');
    for (const path of ['/api/pages/alice', '/api/pages/alice/data/todo', '/api/pages/alice/events']) {
      const answer = await call(hub, 'GET', path);
      const other = await call(hub, 'GET', path.replace('alice', 'nobody'));
      expect({ status: answer.status, headers: answer.headers, text: answer.text }).toEqual({ status: other.status, headers: other.headers, text: other.text });
    }
    expect((await call(hub, 'GET', '/api/pages/alice')).text).toBe(unknown.text);
    // An address of a document made while it was on opens nothing.
    expect((await hub.widgetApp.request(doc)).status).toBe(404);
    // Carol's tile says it is not shared, and its data is gone for her.
    const carolBoard = (await call(hub, 'GET', '/api/board', { cookie: carol.cookie })).body;
    expect(carolBoard.widgets['@alice/todo']).toBeUndefined();
    expect((await call(hub, 'GET', '/api/shared/alice/todo/data', { cookie: carol.cookie })).status).toBe(404);
    // The owner and the workspace see no page part: it counts for nothing.
    expect((await call(hub, 'GET', '/api/shares', { cookie: alice.cookie })).body.widgets.todo).toBeUndefined();
    expect((await call(hub, 'GET', '/api/workspace/shares', { token: alice.token })).body.widgets.todo).toBeUndefined();
    // Events of its data reach nobody through a page: there is no page stream to open.
    expect((await call(hub, 'GET', '/api/pages/alice/events')).status).toBe(404);
    // The flag itself stays stored.
    expect(hub.context.server!.db.prepare(`SELECT widget FROM page_shares WHERE owner_id = '${idFor('alice')}'`).all()).toEqual([{ widget: 'todo' }]);

    // A stored flag of a widget that leaves the published board goes, even while it counts for nothing.
    const files = boardFiles();
    delete files['widgets/notes/index.html'];
    await call(hub, 'PUT', '/api/shares/notes', { cookie: alice.cookie, body: { lists: [], instance: false } });
    hub.context.server!.db.prepare(`INSERT INTO page_shares (owner_id, widget) VALUES ('${idFor('alice')}', 'notes')`).run();
    expect((await call(hub, 'PUT', '/api/workspace/snapshot/published', { token: alice.token, body: { commit: 'abc1235', files } })).status).toBe(200);
    expect(hub.context.server!.db.prepare(`SELECT widget FROM page_shares WHERE owner_id = '${idFor('alice')}' ORDER BY widget`).all()).toEqual([{ widget: 'todo' }]);

    // On again: the page is back as it was.
    await stopAll();
    hub = start(dataDir, true);
    expect(Object.keys((await call(hub, 'GET', '/api/pages/alice')).body.widgets)).toEqual(['todo']);
  });
});
