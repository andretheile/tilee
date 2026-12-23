// Sharing with edit rights, written from the attacker's side first: a viewer,
// an editor of another widget, an editor who reaches for code, layout or audience, every kind of
// token of every user, a member who was removed, a share reduced to view, a public link and a
// visitor who is not signed in. Then what an editor may do: write the data through the shared data
// path, within the limits of every data write, with the hub recording who changed it last, and a write
// based on an older version answered 409 `changed` with the current data.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Audience, BoardResponse, HubEvent, SharedResponse, SharesResponse, WorkspaceSharedResponse } from '../src/shared/types.ts';
import { boardFiles, idFor, readEvents, removeTempDirs } from './helpers.ts';
import { BASE, createWorld, REPORT, type World } from './world.ts';

let world: World;
let family = '';
let friends = '';

const server = () => world.hub.context.server!;

async function upload(handle: string, files: Record<string, string>): Promise<void> {
  for (const kind of ['published', 'draft']) {
    const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files } });
    expect(res.status, res.text).toBe(200);
  }
}

const share = (owner: string, widget: string, body: Record<string, unknown>) => world.api<Audience>('PUT', `/api/shares/${widget}`, { as: owner, body });
const write = (as: string, widget: string, data: unknown, query = '', owner = 'alice') =>
  world.api('PUT', `/api/shared/${owner}/${widget}/data${query}`, { as, body: data });
const ownData = async (owner = 'alice', widget = 'todo') => (await world.api('GET', `/api/data/${widget}`, { token: owner })).body;

function listen(handle: string): HubEvent[] {
  const events: HubEvent[] = [];
  world.hub.context.bus.subscribe(idFor(handle), (event) => events.push(event));
  return events;
}

beforeEach(async () => {
  world = await createWorld({ routineTickMs: 0, triggerTimeoutMs: 60_000 });
  for (const handle of ['alice', 'bob', 'carol', 'dave']) world.addUser(handle);
  await upload('alice', boardFiles());
  // Bob's board shows Alice's todo.
  await upload(
    'bob',
    boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'Bob', pinned: [{ widget: '@alice/todo', x: 0, y: 0, w: 4, h: 3 }] }) }),
  );
  family = (await world.api('POST', '/api/lists', { as: 'alice', body: { name: 'Family' } })).body.id;
  friends = (await world.api('POST', '/api/lists', { as: 'alice', body: { name: 'Friends' } })).body.id;
  expect((await world.api('PUT', `/api/lists/${family}/members/bob`, { as: 'alice' })).status).toBe(200);
  expect((await world.api('PUT', `/api/lists/${friends}/members/carol`, { as: 'alice' })).status).toBe(200);
});
afterEach(() => world.close());
afterAll(removeTempDirs);

/** Family may edit todo, Friends may only view it. */
async function familyEdits(): Promise<void> {
  const res = await share('alice', 'todo', { lists: [{ id: family, access: 'edit' }, { id: friends, access: 'view' }], instance: false });
  expect(res.status, res.text).toBe(200);
}

describe('who may edit (refusals first)', () => {
  it('a viewer is refused with 403 read_only and the data stays as it was', async () => {
    await familyEdits();
    await world.api('PUT', '/api/data/todo', { token: 'alice', body: { items: ['milk'] } });
    const res = await write('carol', 'todo', { items: [] });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: { code: 'read_only' } });
    expect((await ownData()).data).toEqual({ items: ['milk'] });
    // A view-only share, and everyone on the server with view.
    expect((await share('alice', 'notes', { lists: [{ id: family, access: 'view' }], instance: 'view' })).status).toBe(200);
    for (const who of ['bob', 'dave']) expect((await write(who, 'notes', { x: 1 })).status).toBe(403);
  });

  it('somebody the widget is not shared with gets the same answer as for a widget that does not exist', async () => {
    await familyEdits();
    const strangers = [await write('dave', 'todo', { x: 1 }), await write('dave', 'ghost', { x: 1 }), await write('bob', 'todo', { x: 1 }, '', 'nobody')];
    for (const res of strangers) {
      expect(res.status).toBe(404);
      expect(res.body).toMatchObject({ error: { code: 'not_found' } });
    }
    expect(strangers[0]!.text).toBe(strangers[1]!.text);
    // The owner writes their own widget through their own path, never through the shared one.
    expect((await write('alice', 'todo', { x: 1 })).status).toBe(404);
  });

  it('an editor of one widget cannot write another widget of the same owner', async () => {
    await familyEdits();
    // notes is not shared at all, then shared with Family for viewing only.
    expect((await write('bob', 'notes', { x: 1 })).status).toBe(404);
    expect((await share('alice', 'notes', { lists: [{ id: family, access: 'view' }], instance: false })).status).toBe(200);
    expect((await write('bob', 'notes', { x: 1 })).status).toBe(403);
    expect((await ownData('alice', 'notes')).data).toBeNull();
    // And todo still works for him.
    expect((await write('bob', 'todo', { items: ['bread'] })).status).toBe(200);
  });

  it('an editor has no path to the code, the layout or the audience', async () => {
    await familyEdits();
    const before = (await world.api<SharesResponse>('GET', '/api/shares', { as: 'alice' })).body;
    const boardBefore = (await world.api<BoardResponse>('GET', '/api/board?view=published', { as: 'alice' })).text;
    // Everything under /api/shared other than the data path is read-only.
    for (const [method, path] of [
      ['PUT', '/api/shared/alice/todo'],
      ['POST', '/api/shared/alice/todo/data'],
      ['PATCH', '/api/shared/alice/todo/data'],
      ['DELETE', '/api/shared/alice/todo/data'],
      ['PUT', '/api/shared/alice/todo/audience'],
      ['PUT', '/api/shared/alice/todo/index.html'],
      ['PUT', '/api/shared/alice/todo/manifest'],
      ['PUT', '/api/shared/alice/todo/layout'],
    ] as const) {
      const res = await world.api(method, path, { as: 'bob', body: { lists: [], instance: 'edit' } });
      expect(res.status, `${method} ${path}`).toBe(405);
    }
    // The owner's paths act for the session's user only: Bob changes his own (empty) audience, his own data, his own layout.
    expect((await world.api('PUT', '/api/shares/todo', { as: 'bob', body: { lists: [], instance: false } })).status).toBe(200);
    expect((await world.api('PUT', '/api/data/todo', { as: 'bob', body: { mine: true } })).status).toBe(200);
    // The runner's paths refuse a session.
    expect((await world.api('PUT', '/api/workspace/snapshot/published', { as: 'bob', body: { commit: 'abc1234', files: {} } })).status).toBe(403);
    expect((await world.api<SharesResponse>('GET', '/api/shares', { as: 'alice' })).body).toEqual(before);
    // Alice's board is the same to the byte, but for what the hub makes anew at every read: each
    // widget's address carries a token that ends 12 hours after the second it was made, which no
    // request of Bob's touches.
    const unsigned = (text: string) => text.replace(/([?&]t=)\d+\.[\w-]+/g, '$1(token)');
    expect(unsigned(boardBefore)).not.toBe(boardBefore);
    expect(unsigned((await world.api<BoardResponse>('GET', '/api/board?view=published', { as: 'alice' })).text)).toBe(unsigned(boardBefore));
    // Read with Alice's workspace token, which is her runner being heard from: her board shows when
    // that was last (`lastSeen`, written at most every 20 seconds), so only after the board.
    expect((await ownData()).data).toBeNull();
  });

  it('no workspace token writes someone else\'s widget, whoever it belongs to, and the owner\'s own run does not reach it as a shared one', async () => {
    await familyEdits();
    // The owner's run token, from a running assistant run in a chat. (What the run of a person it is
    // shared with may do is shared-assistant.test.ts.)
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
    const runner = await world.runner('alice');
    expect((await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'hello' } })).status).toBe(202);
    const trigger = await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run');
    const tokens: [string, string, number, string][] = [
      ['bob', `Bearer ${world.tokenFor('bob')}`, 403, 'token_not_allowed'],
      ['alice', `Bearer ${world.tokenFor('alice')}`, 403, 'token_not_allowed'],
      // Her run acts for her, and her own widget is not one shared with her: the one answer.
      ['alice run', `Bearer ${(trigger.data as { runToken: string }).runToken}`, 404, 'not_found'],
    ];
    for (const [who, authorization, status, code] of tokens) {
      const res = await world.api('PUT', '/api/shared/alice/todo/data', { headers: { authorization }, body: { items: ['planted'] } });
      expect(res.status, who).toBe(status);
      expect(res.body, who).toMatchObject({ error: { code } });
      // A cookie next to the token changes nothing: the token alone decides.
      const both = await world.api('PUT', '/api/shared/alice/todo/data', { as: 'bob', headers: { authorization }, body: { items: ['planted'] } });
      expect(both.status, who).toBe(status);
    }
    expect((await ownData()).data).toBeNull();
  });

  it('a member who is removed, or a share reduced to view, loses the right at once', async () => {
    await familyEdits();
    expect((await write('bob', 'todo', { n: 1 })).status).toBe(200);
    expect((await world.api('DELETE', `/api/lists/${family}/members/bob`, { as: 'alice' })).status).toBe(200);
    expect((await write('bob', 'todo', { n: 2 })).status).toBe(404);
    expect((await world.api('PUT', `/api/lists/${family}/members/bob`, { as: 'alice' })).status).toBe(200);
    expect((await write('bob', 'todo', { n: 3 })).status).toBe(200);
    expect((await share('alice', 'todo', { lists: [{ id: family, access: 'view' }], instance: false })).status).toBe(200);
    expect((await write('bob', 'todo', { n: 4 })).status).toBe(403);
    // Leaving the list, and deleting it, end it too.
    expect((await share('alice', 'todo', { lists: [{ id: family, access: 'edit' }], instance: false })).status).toBe(200);
    expect((await world.api('DELETE', `/api/lists/${family}/members/bob`, { as: 'bob' })).status).toBe(200);
    expect((await write('bob', 'todo', { n: 5 })).status).toBe(404);
    expect((await world.api('PUT', `/api/lists/${family}/members/bob`, { as: 'alice' })).status).toBe(200);
    expect((await world.api('DELETE', `/api/lists/${family}`, { as: 'alice' })).status).toBe(200);
    expect((await write('bob', 'todo', { n: 6 })).status).toBe(404);
    // Everyone on the server with edit, then with view.
    expect((await share('alice', 'todo', { lists: [], instance: 'edit' })).status).toBe(200);
    expect((await write('dave', 'todo', { n: 7 })).status).toBe(200);
    expect((await share('alice', 'todo', { lists: [], instance: 'view' })).status).toBe(200);
    expect((await write('dave', 'todo', { n: 8 })).status).toBe(403);
    // A widget that leaves the published board takes its edit rights with it.
    expect((await share('alice', 'todo', { lists: [], instance: 'edit' })).status).toBe(200);
    const { 'widgets/todo/index.html': _, ...withoutTodo } = boardFiles();
    await upload('alice', withoutTodo);
    expect((await write('dave', 'todo', { n: 9 })).status).toBe(404);
    expect((await ownData()).data).toEqual({ n: 7 });
  });

  it('the limits of a data write hold for editors: size, JSON, origin', async () => {
    await familyEdits();
    const big = await world.request('PUT', '/api/shared/alice/todo/data', { as: 'bob', body: JSON.stringify({ text: 'x'.repeat(1024 * 1024) }) });
    expect(big.status).toBe(413);
    const bad = await world.api('PUT', '/api/shared/alice/todo/data', { as: 'bob', body: '{"not json' });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ error: { code: 'invalid_json' } });
    expect((await ownData()).data).toBeNull();
    // A browser on another origin is refused, as for every write.
    const foreign = await world.api('PUT', '/api/shared/alice/todo/data', { as: 'bob', headers: { origin: 'http://evil.example' }, body: { x: 1 } });
    expect(foreign.status).toBe(403);
    const noOrigin = await world.api('PUT', '/api/shared/alice/todo/data', { as: 'bob', noOrigin: true, body: { x: 1 } });
    expect(noOrigin.status).toBe(403);
  });
});

describe('what an editor may do', () => {
  it('stores an access per list and for everyone; an access left out is view', async () => {
    const first = await share('alice', 'todo', { lists: [{ id: family }], instance: 'view' });
    expect(first.status, first.text).toBe(200);
    expect(first.body).toMatchObject({ lists: [{ id: family, name: 'Family', access: 'view' }], instance: 'view' });
    const res = await share('alice', 'todo', { lists: [{ id: family, access: 'edit' }, { id: friends }], instance: 'edit' });
    expect(res.status, res.text).toBe(200);
    const shares = (await world.api<SharesResponse>('GET', '/api/shares', { as: 'alice' })).body;
    expect(shares.widgets.todo).toEqual({
      lists: [
        { id: family, name: 'Family', access: 'edit' },
        { id: friends, name: 'Friends', access: 'view' },
      ],
      instance: 'edit',
      public: null,
      page: false,
    });
    expect((await share('alice', 'todo', { lists: [], instance: false })).body).toMatchObject({ lists: [], instance: false });
    for (const body of [
      { lists: [{ id: family, access: 'admin' }], instance: false },
      { lists: [{ access: 'edit' }], instance: false },
      { lists: [{ id: family }], instance: 'admin' },
      { lists: [{ id: family }], instance: 'yes' },
    ]) {
      expect((await share('alice', 'todo', body)).status, JSON.stringify(body)).toBe(400);
    }
    // Every change of access is in the owner's log.
    for (const level of ['view', 'edit', 'view']) {
      expect((await share('alice', 'todo', { lists: [{ id: family, access: level }], instance: false })).status).toBe(200);
    }
    const log = (await world.api<{ change: string }[]>('GET', '/api/shares/log', { as: 'alice' })).body.map((e) => e.change);
    expect(log.slice(0, 3)).toEqual(['The list Family can now only view', 'The list Family can now tick and add', 'Shared with the list Family']);
    expect(log).toContain('Everyone on this server can now tick and add');
  });

  it('an editor writes through the shared data path, and access shows wherever the widget does', async () => {
    await familyEdits();
    const res = await write('bob', 'todo', { items: ['bread'] });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toEqual({ updatedAt: expect.any(String), by: { id: 'bob', name: 'Bob Example' } });
    expect(await ownData()).toEqual({ data: { items: ['bread'] }, updatedAt: res.body.updatedAt, by: { id: 'bob', name: 'Bob Example' } });
    const forBob = (await world.api<SharedResponse>('GET', '/api/shared', { as: 'bob' })).body.widgets;
    const forCarol = (await world.api<SharedResponse>('GET', '/api/shared', { as: 'carol' })).body.widgets;
    expect(forBob.map((w) => [w.ref, w.access])).toEqual([['@alice/todo', 'edit']]);
    expect(forCarol.map((w) => [w.ref, w.access])).toEqual([['@alice/todo', 'view']]);
    const board = (await world.api<BoardResponse>('GET', '/api/board', { as: 'bob' })).body;
    expect(board.widgets['@alice/todo']?.shared).toEqual({ owner: { handle: 'alice', name: 'Alice Example' }, via: ['list'], access: 'edit' });
    // The workspace sees it too: its agent knows what others may change.
    const workspace = (await world.api<WorkspaceSharedResponse>('GET', '/api/workspace/shared-with-me', { token: 'bob' })).body.widgets;
    expect(workspace.map((w) => w.access)).toEqual(['edit']);
    const ws = (await world.api('GET', '/api/workspace/shares', { token: 'alice' })).body;
    expect(ws.widgets.todo).toMatchObject({ lists: ['Family', 'Friends'], instance: false, edit: ['Family'] });
    // Edit counts for the strongest way in: a member of a view list and an edit list may edit.
    expect((await world.api('PUT', `/api/lists/${friends}/members/bob`, { as: 'alice' })).status).toBe(200);
    expect((await write('bob', 'todo', { items: ['bread', 'milk'] })).status).toBe(200);
  });

  it('records who changed the data last and delivers it, null for scripts and agents', async () => {
    await familyEdits();
    const alice = listen('alice');
    const bob = listen('bob');
    const carol = listen('carol');
    const res = await write('bob', 'todo', { items: ['bread'] });
    const by = { id: 'bob', name: 'Bob Example' };
    expect(alice).toContainEqual({ event: 'data', data: { name: 'todo', data: { items: ['bread'] }, updatedAt: res.body.updatedAt, by } });
    expect(bob).toContainEqual({ event: 'shared-data', data: { ref: '@alice/todo', data: { items: ['bread'] }, updatedAt: res.body.updatedAt, by } });
    expect(carol).toContainEqual({ event: 'shared-data', data: { ref: '@alice/todo', data: { items: ['bread'] }, updatedAt: res.body.updatedAt, by } });
    expect((await world.api('GET', '/api/shared/alice/todo/data', { as: 'carol' })).body.by).toEqual(by);

    // A script or an agent: the workspace token.
    await world.api('PUT', '/api/data/todo', { token: 'alice', body: { items: ['from a script'] } });
    expect((await ownData()).by).toBeNull();
    expect(bob.at(-1)).toMatchObject({ event: 'shared-data', data: { by: null } });
    // The owner in the browser.
    const own = await world.api('PUT', '/api/data/todo', { as: 'alice', body: { items: ['from alice'] } });
    expect(own.body).toEqual({ updatedAt: expect.any(String), by: { id: 'alice', name: 'Alice Example' } });
    expect((await world.api('GET', '/api/shared/alice/todo/data', { as: 'bob' })).body.by).toEqual({ id: 'alice', name: 'Alice Example' });
    // A new display name shows at once: the hub keeps the id and looks the name up.
    await write('bob', 'todo', { items: ['again'] });
    server().db.prepare(`UPDATE users SET name = 'Robert' WHERE id = '${idFor('bob')}'`).run();
    expect((await ownData()).by).toEqual({ id: 'bob', name: 'Robert' });
  });

  it('never names anyone on a public link or to a visitor who is not signed in', async () => {
    await familyEdits();
    expect((await share('alice', 'todo', { lists: [{ id: family, access: 'edit' }], instance: false, page: true })).status).toBe(200);
    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
    const link = (await world.api('POST', '/api/shares/todo/public-link', { as: 'alice' })).body.url as string;
    const token = link.split('/').at(-1)!;
    const controller = new AbortController();
    const stream = await readEvents(await world.hub.shellApp.request(`${BASE}/api/public/${token}/events`, { signal: controller.signal }), controller);
    const pageController = new AbortController();
    const pageStream = await readEvents(await world.hub.shellApp.request(`${BASE}/api/pages/alice/events`, { signal: pageController.signal }), pageController);
    await write('bob', 'todo', { items: ['bread'] });

    const pub = (await world.api('GET', `/api/public/${token}`)).body;
    expect(pub).toMatchObject({ data: { items: ['bread'] }, by: null });
    expect(JSON.stringify(pub)).not.toContain('bob');
    const event = await stream.waitFor((e) => e.event === 'data');
    expect(event.data).toEqual({ data: { items: ['bread'] }, updatedAt: expect.any(String), by: null });
    // The page: nobody signed in sees no name; Bob, who is on Family, does; Dave, who sees it only on the page, does not.
    const anonymous = (await world.api('GET', '/api/pages/alice/data/todo')).body;
    expect(anonymous).toMatchObject({ data: { items: ['bread'] }, by: null });
    const pageEvent = await pageStream.waitFor((e) => e.event === 'data');
    expect(pageEvent.data).toMatchObject({ name: 'todo', by: null });
    expect((await world.api('GET', '/api/pages/alice/data/todo', { as: 'bob' })).body.by).toEqual({ id: 'bob', name: 'Bob Example' });
    expect((await world.api('GET', '/api/pages/alice/data/todo', { as: 'dave' })).body.by).toBeNull();
    // A page is read-only for everyone, editors included.
    expect((await world.api('PUT', '/api/pages/alice/data/todo', { as: 'bob', body: { x: 1 } })).status).toBe(405);
    stream.close();
    pageStream.close();
  });

  it('a write based on an older version is answered 409 changed with the current data', async () => {
    await familyEdits();
    const first = await write('bob', 'todo', { items: ['bread'] }, '?base=');
    expect(first.status, first.text).toBe(200);
    // Based on nothing while something is stored: changed.
    const stale = await write('bob', 'todo', { items: ['milk'] }, '?base=');
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({
      error: { code: 'changed', message: expect.any(String) },
      data: { items: ['bread'] },
      updatedAt: first.body.updatedAt,
      by: { id: 'bob', name: 'Bob Example' },
    });
    const next = await write('bob', 'todo', { items: ['bread', 'milk'] }, `?base=${encodeURIComponent(first.body.updatedAt)}`);
    expect(next.status).toBe(200);
    // The owner's own write with the older base: changed too, for the owner's path as well.
    const owner = await world.api('PUT', `/api/data/todo?base=${encodeURIComponent(first.body.updatedAt)}`, { as: 'alice', body: { items: [] } });
    expect(owner.status).toBe(409);
    expect(owner.body).toMatchObject({ error: { code: 'changed' }, data: { items: ['bread', 'milk'] }, updatedAt: next.body.updatedAt });
    // Without a base, a write replaces whatever is there (board.setData).
    expect((await world.api('PUT', '/api/data/todo', { as: 'alice', body: { items: [] } })).status).toBe(200);
    // A base that is not a time is refused, not taken for "changed".
    for (const base of ['yesterday', 'x'.repeat(100)]) expect((await write('bob', 'todo', { x: 1 }, `?base=${base}`)).status).toBe(400);
    // A viewer is refused before the base is looked at, and learns nothing from it.
    const viewer = await write('carol', 'todo', { x: 1 }, '?base=');
    expect(viewer.status).toBe(403);
    expect(viewer.text).not.toContain('items');
  });

  it('two editors writing on the same version at once never undo each other', async () => {
    await familyEdits();
    expect((await world.api('PUT', `/api/lists/${family}/members/dave`, { as: 'alice' })).status).toBe(200);
    // Both read the same version and write on top of it: one wins, the other is told and tries again.
    const base = (await world.api('GET', '/api/shared/alice/todo/data', { as: 'bob' })).body.updatedAt;
    const query = base === null ? '?base=' : `?base=${encodeURIComponent(base)}`;
    const [a, b] = await Promise.all([write('bob', 'todo', { items: ['from bob'] }, query), write('dave', 'todo', { items: ['from dave'] }, query)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.body.data.items).toHaveLength(1);
    const retry = await write(a.status === 409 ? 'bob' : 'dave', 'todo', { items: [...loser.body.data.items, 'second'] }, `?base=${encodeURIComponent(loser.body.updatedAt)}`);
    expect(retry.status).toBe(200);
    expect((await ownData()).data.items).toHaveLength(2);
    expect(server().sharing.audience(idFor('alice'), 'todo').lists.map((l) => l.access)).toEqual(['edit', 'view']);
  });
});

describe('stored data without who wrote it', () => {
  it('a data file without that column, or without the sizes, is not opened, and nothing in it is changed', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const { DataStore } = await import('../src/store.ts');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const forms: [string, string][] = [
      ['widget TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at TEXT NOT NULL', 'widget_data without by_id, size, gone_since'],
      ['widget TEXT PRIMARY KEY, json TEXT NOT NULL, updated_at TEXT NOT NULL, by_id TEXT', 'widget_data without size, gone_since'],
    ];
    for (const [columns, found] of forms) {
      const dir = path.join(world.dataDir, `other-store-${forms.findIndex(([c]) => c === columns)}`);
      const file = path.join(dir, 'users', idFor('erin'), 'data.sqlite');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const other = new DatabaseSync(file);
      other.exec(`CREATE TABLE widget_data (${columns}) STRICT`);
      other.prepare('INSERT INTO widget_data (widget, json, updated_at) VALUES (?, ?, ?)').run('todo', '{"items":[1]}', '2026-11-01T00:00:00.000Z');
      other.close();
      const bytes = fs.readFileSync(file);
      const store = new DataStore(dir);
      const refused = `users/${idFor('erin')}/data.sqlite has another form than this hub writes (${found}); it was not opened, and nothing in it was changed`;
      await expect(store.get(idFor('erin'), 'todo'), found).rejects.toThrow(refused);
      await expect(store.write(idFor('erin'), 'todo', '{}', { base: '2026-11-01T00:00:00.000Z', by: idFor('bob') }), found).rejects.toThrow(refused);
      await store.close();
      expect(fs.readFileSync(file).equals(bytes), found).toBe(true);
    }
  });
});
