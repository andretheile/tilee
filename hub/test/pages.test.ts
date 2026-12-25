// Pages: "on my page" as part of an audience, the page of a handle with its
// data, documents and events, and "view as". Written from the attacker's side as much as the
// user's: a stranger sees exactly the widgets on the page and nothing else, on no path, old or new;
// a list member sees more and loses it at once; switching the page off ends everything at once; an
// unknown handle and a handle without a page answer alike; "view as" is never more or less than
// the real visitor's view.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { visitorCode } from '../src/context.ts';
import type { PageResponse, SharesResponse, WorkspaceSharesResponse } from '../src/shared/types.ts';
import { boardFiles, idFor, readEvents, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { BASE, createWorld, type World } from './world.ts';

const WIDGETS = 'http://localhost:4401';

let world: World;
const streams: EventStream[] = [];

/** Alice's board: todo goes on her page, notes to her list Family, clock to everyone, secret stays hers, link has a public link. */
function aliceFiles(extra: Record<string, string> = {}): Record<string, string> {
  return boardFiles({
    'board.json': JSON.stringify({
      version: 1,
      title: 'Alice board',
      pinned: [
        { widget: 'secret', x: 0, y: 0, w: 4, h: 3 },
        { widget: 'notes', x: 4, y: 0, w: 4, h: 3 },
        { widget: 'todo', x: 0, y: 3, w: 4, h: 3 },
        { widget: 'clock', x: 4, y: 3, w: 4, h: 3 },
        { widget: 'link', x: 8, y: 3, w: 4, h: 3 },
        { widget: '@bob/shared', x: 0, y: 6, w: 4, h: 2 },
      ],
    }),
    'widgets/todo/widget.json': JSON.stringify({ version: 1, title: 'Todo' }),
    'widgets/secret/index.html': '<!doctype html><p>secret</p>',
    'widgets/secret/widget.json': JSON.stringify({ version: 1, title: 'Secret' }),
    'widgets/clock/index.html': '<!doctype html><p>clock</p>',
    'widgets/clock/widget.json': JSON.stringify({ version: 1, title: 'Clock' }),
    'widgets/link/index.html': '<!doctype html><p>link</p>',
    'widgets/link/widget.json': JSON.stringify({ version: 1, title: 'Link' }),
    ...extra,
  });
}

async function upload(handle: string, files: Record<string, string>): Promise<void> {
  for (const kind of ['published', 'draft']) {
    const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files } });
    expect(res.status, res.text).toBe(200);
  }
}

let family = '';

beforeEach(async () => {
  world = await createWorld({ routineTickMs: 0 });
  for (const handle of ['alice', 'bob', 'carol']) world.addUser(handle);
  await upload('alice', aliceFiles());
  await upload('bob', boardFiles({ 'widgets/shared/index.html': '<p>bob</p>', 'widgets/shared/widget.json': JSON.stringify({ version: 1, title: 'Bob shares' }) }));
  family = (await world.api('POST', '/api/lists', { as: 'alice', body: { name: 'Family' } })).body.id;
  expect((await world.api('PUT', `/api/lists/${family}/members/bob`, { as: 'alice' })).status).toBe(200);
  expect((await share('alice', 'todo', { page: true })).status).toBe(200);
  expect((await share('alice', 'notes', { lists: [family] })).status).toBe(200);
  expect((await share('alice', 'clock', { instance: 'view' })).status).toBe(200);
  expect((await world.api('POST', '/api/shares/link/public-link', { as: 'alice' })).status).toBe(201);
  // Bob shares a widget with everyone; Alice has it on her board, which must never put it on her page.
  expect((await share('bob', 'shared', { instance: 'view' })).status).toBe(200);
  for (const [widget, text] of [['todo', 'on the page'], ['notes', 'for the family'], ['clock', 'for everyone'], ['secret', 'only alice'], ['link', 'by link']]) {
    await world.api('PUT', `/api/data/${widget}`, { token: 'alice', body: { text } });
  }
  expect((await setPage('alice', { enabled: true, about: 'Things I share' })).status).toBe(200);
});
afterEach(async () => {
  for (const stream of streams.splice(0)) stream.close();
  await world.close();
});
afterAll(removeTempDirs);

const share = (owner: string, widget: string, audience: { lists?: string[]; instance?: false | 'view' | 'edit'; page?: boolean }) =>
  world.api('PUT', `/api/shares/${widget}`, { as: owner, body: { lists: (audience.lists ?? []).map((id) => ({ id, access: 'view' })), instance: audience.instance ?? false, ...(audience.page === undefined ? {} : { page: audience.page }) } });
const setPage = (owner: string, settings: Record<string, unknown>) => world.api('PUT', '/api/me/page', { as: owner, body: settings });
const page = (handle: string, as?: string, query = '') => world.api<PageResponse>('GET', `/api/pages/${handle}${query}`, as ? { as } : {});
const pageData = (handle: string, widget: string, as?: string, query = '') => world.api('GET', `/api/pages/${handle}/data/${widget}${query}`, as ? { as } : {});
const names = (body: PageResponse) => Object.keys(body.widgets).sort();

async function pageEvents(handle: string, as?: string, query = ''): Promise<EventStream> {
  const controller = new AbortController();
  const headers: Record<string, string> = {};
  if (as) {
    // The session cookie of `as`, as world.request would send it.
    const probe = await world.request('GET', '/api/me', { as });
    expect(probe.status).toBe(200);
  }
  const res = await world.hub.shellApp.request(`${BASE}/api/pages/${handle}/events${query}`, {
    headers: as ? { cookie: cookieOf(as) } : headers,
    signal: controller.signal,
  });
  const stream = await readEvents(res, controller);
  streams.push(stream);
  return stream;
}

/** The session cookie the world uses for `handle` (one per user, made in addUser). */
function cookieOf(handle: string): string {
  const server = world.hub.context.server!;
  // A second session of the same user is as good as the first for reading.
  return `board_session=${server.accounts.createSession(idFor(handle))}`;
}

/** Everything about an answer except the date: status, headers and body. */
async function shape(res: Response): Promise<{ status: number; headers: [string, string][]; body: string }> {
  const headers = [...res.headers.entries()].filter(([name]) => name !== 'date').sort();
  return { status: res.status, headers, body: await res.text() };
}

describe('"on my page" in an audience', () => {
  it('is part of the audience, logged, and read by the workspace token', async () => {
    const shares = (await world.api<SharesResponse>('GET', '/api/shares', { as: 'alice' })).body;
    expect(shares.widgets.todo).toEqual({ lists: [], instance: false, public: null, page: true });
    expect(shares.widgets.notes?.page).toBe(false);
    const log = (await world.api<{ widget: string; change: string }[]>('GET', '/api/shares/log', { as: 'alice' })).body;
    expect(log.find((e) => e.widget === 'todo')?.change).toBe('Put on your page');
    const ws = (await world.api<WorkspaceSharesResponse>('GET', '/api/workspace/shares', { token: 'alice' })).body;
    expect(ws.widgets.todo).toEqual({ lists: [], instance: false, public: false, page: true, edit: [] });
    // Left out, the page part stays; false takes it off.
    expect((await share('alice', 'todo', { lists: [family] })).body).toMatchObject({ page: true, lists: [{ id: family }] });
    expect((await share('alice', 'todo', { page: false })).body).toMatchObject({ page: false, lists: [] });
    const after = (await world.api<{ widget: string; change: string }[]>('GET', '/api/shares/log', { as: 'alice' })).body;
    expect(after[0]).toMatchObject({ widget: 'todo', change: 'Taken off your page' });
  });

  it('can only be set by a session, for a published widget', async () => {
    const body = { lists: [], instance: false, page: true };
    expect((await world.api('PUT', '/api/shares/secret', { token: 'alice', body })).status).toBe(403);
    await upload('alice', aliceFiles({ 'widgets/fresh/index.html': '<p>new</p>', 'widgets/fresh/widget.json': JSON.stringify({ version: 1, title: 'Fresh' }) }));
    await world.api('PUT', '/api/workspace/snapshot/published', { token: 'alice', body: { commit: 'abc1234', files: aliceFiles() } });
    expect((await world.api('PUT', '/api/shares/fresh', { as: 'alice', body })).body.error.code).toBe('not_published');
    // Another user's session acts for that user: Bob has no published "secret" of his own.
    expect((await world.api('PUT', '/api/shares/secret', { as: 'bob', body })).status).toBe(409);
  });

  it('ends with the widget when it leaves the published board', async () => {
    const files = aliceFiles();
    delete files['widgets/todo/index.html'];
    await world.api('PUT', '/api/workspace/snapshot/published', { token: 'alice', body: { commit: 'abc1235', files } });
    const shares = (await world.api<SharesResponse>('GET', '/api/shares', { as: 'alice' })).body;
    expect(shares.widgets.todo).toBeUndefined();
    await upload('alice', aliceFiles());
    expect(names((await page('alice')).body)).toEqual([]);
  });
});

describe('a page for a stranger', () => {
  it('shows exactly the widgets on the page, with the header and the theme', async () => {
    const res = await page('alice');
    expect(res.status).toBe(200);
    expect(names(res.body)).toEqual(['todo']);
    expect(res.body.owner).toEqual({ handle: 'alice', name: 'Alice Example', about: 'Things I share', kind: 'person' });
    expect(res.body.viewer).toEqual({ kind: 'anonymous' });
    expect(res.body.theme.mode).toBe('dark');
    // The owner's order, the hidden tiles out and the rest moved up.
    expect(res.body.layout).toEqual([{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }]);
    // Nothing else of the board: not its title, not the Now zone, not a refresh command, not a handle of a viewer.
    expect(res.text).not.toMatch(/secret|notes|clock|Alice board|refresh|bob/);
    expect(res.body.widgets.todo?.url).toMatch(new RegExp(`^${WIDGETS}/v/[A-Za-z0-9_-]+/$`));
  });

  it('gives no data, document or event of anything else, on the page paths or the older ones', async () => {
    expect((await pageData('alice', 'todo')).body).toEqual({ data: { text: 'on the page' }, updatedAt: expect.any(String), by: null });
    const refusal = await shape(await world.request('GET', '/api/pages/alice/data/ghost'));
    for (const widget of ['notes', 'clock', 'secret', 'link']) {
      expect(await shape(await world.request('GET', `/api/pages/alice/data/${widget}`))).toEqual(refusal);
    }
    // The older paths need a session, or a link.
    for (const path of ['/api/shared/alice/notes/data', '/api/shared/alice/todo/data', '/api/data/todo', '/api/board', '/api/shared', '/api/shares']) {
      expect((await world.request('GET', path)).status).toBe(401);
    }
    // A document address for something else cannot be made without the hub's secret, and one the
    // hub made is checked again: even sealed for a stranger, a list widget is not served.
    const sealer = world.hub.context.server!.sealer;
    const forged = sealer.seal('page', { o: idFor('alice'), w: 'notes', v: visitorCode({ kind: 'anonymous' }) });
    expect((await world.hub.widgetApp.request(`${WIDGETS}/v/${forged}/`)).status).toBe(404);
    const todo = (await page('alice')).body.widgets.todo!.url;
    expect((await world.hub.widgetApp.request(todo)).status).toBe(200);
    expect((await world.hub.widgetApp.request(todo.replace(/\/v\/(.{8})/, '/v/AAAAAAAA'))).status).toBe(403);
    // A shared or public sealed value does not open a page document, nor the other way round.
    const sharedSeal = sealer.seal('shared', { o: idFor('alice'), w: 'todo', u: idFor('bob') });
    expect((await world.hub.widgetApp.request(`${WIDGETS}/v/${sharedSeal}/`)).status).toBe(403);

    // Events: the stranger hears the page widget's data, and nothing about the others.
    const events = await pageEvents('alice');
    for (const widget of ['notes', 'clock', 'secret', 'link']) await world.api('PUT', `/api/data/${widget}`, { token: 'alice', body: { text: 'changed' } });
    await share('alice', 'notes', { lists: [family], instance: false });
    await world.api('PUT', '/api/data/todo', { token: 'alice', body: { text: 'last' } });
    await events.waitFor((e) => e.event === 'data');
    await new Promise((r) => setTimeout(r, 100));
    expect(events.events).toEqual([{ event: 'data', data: { name: 'todo', data: { text: 'last' }, updatedAt: expect.any(String), by: null } }]);
  });

  it('never shows a widget someone else shares with the owner', async () => {
    const files = aliceFiles();
    const board = JSON.parse(files['board.json']!) as Record<string, unknown>;
    board.page = { pinned: [{ widget: '@bob/shared', x: 0, y: 0, w: 4, h: 2 }, { widget: 'todo', x: 4, y: 0, w: 4, h: 3 }] };
    await upload('alice', { ...files, 'board.json': JSON.stringify(board) });
    const board2 = await world.api('GET', '/api/board', { as: 'alice' });
    expect(board2.body.problems.map((p: { message: string }) => p.message).join('\n')).toMatch(/page\.pinned\[0\]\.widget: "@bob\/shared" is someone else's widget/);
    const res = await page('alice', 'carol');
    expect(names(res.body)).toEqual(['clock', 'todo']);
    expect(res.text).not.toContain('@bob');
  });

  it('answers an unknown handle and a handle without a page alike', async () => {
    expect((await setPage('carol', { enabled: false, about: 'not public' })).status).toBe(200);
    const unknown = await shape(await world.request('GET', '/api/pages/nobody'));
    expect(unknown.status).toBe(404);
    for (const path of ['/api/pages/bob', '/api/pages/carol', '/api/pages/Bad!', '/api/pages/alice?as=public']) {
      const res = await shape(await world.request('GET', path));
      if (path.endsWith('as=public')) expect(res.status).toBe(200);
      else expect(res).toEqual(unknown);
    }
    for (const sub of ['data/todo', 'events']) {
      expect(await shape(await world.request('GET', `/api/pages/bob/${sub}`))).toEqual(await shape(await world.request('GET', `/api/pages/nobody/${sub}`)));
    }
    // Signed in, too, and to the owner of the page that is off (the page, not the hub, tells the owner).
    expect(await shape(await world.request('GET', '/api/pages/bob', { as: 'carol' }))).toEqual(unknown);
    expect(await shape(await world.request('GET', '/api/pages/carol', { as: 'carol' }))).toEqual(unknown);
    expect(await shape(await world.request('GET', '/api/pages/carol/events', { as: 'carol' }))).toEqual(await shape(await world.request('GET', '/api/pages/nobody/events')));
    // The page's own address on the shell origin: the same page, the same headers.
    const shellOf = async (path: string) => {
      const res = await world.request('GET', path);
      return { status: res.status, csp: res.headers.get('content-security-policy'), robots: res.headers.get('x-robots-tag') };
    };
    expect(await shellOf('/bob')).toEqual(await shellOf('/nobody'));
  });

  it('is limited like a public link', async () => {
    const server = world.hub.context.server!;
    void server;
    let limited = 0;
    for (let i = 0; i < 125; i++) {
      const res = await world.hub.shellApp.request(`${BASE}/api/pages/alice`, {}, { incoming: { socket: { remoteAddress: '203.0.113.9' } } });
      if (res.status === 429) limited += 1;
    }
    expect(limited).toBe(5);
    // Streams: at most 3 per page and client address.
    const open: EventStream[] = [];
    for (let i = 0; i < 3; i++) {
      const controller = new AbortController();
      const res = await world.hub.shellApp.request(`${BASE}/api/pages/alice/events`, { signal: controller.signal }, { incoming: { socket: { remoteAddress: '203.0.113.10' } } });
      open.push(await readEvents(res, controller));
    }
    streams.push(...open);
    const fourth = await world.hub.shellApp.request(`${BASE}/api/pages/alice/events`, {}, { incoming: { socket: { remoteAddress: '203.0.113.10' } } });
    expect(fourth.status).toBe(429);
  });

  it('is read-only', async () => {
    for (const method of ['PUT', 'POST', 'DELETE']) {
      expect((await world.request(method, '/api/pages/alice/data/todo', { as: 'alice', body: { text: 'x' } })).status).toBe(405);
    }
  });
});

describe('a page for people who are signed in', () => {
  it('shows a list member more, and another user only what is shared with everyone', async () => {
    expect(names((await page('alice', 'bob')).body)).toEqual(['clock', 'notes', 'todo']);
    expect((await page('alice', 'bob')).body.viewer).toEqual({ kind: 'user', handle: 'bob' });
    expect(names((await page('alice', 'carol')).body)).toEqual(['clock', 'todo']);
    expect((await pageData('alice', 'notes', 'bob')).body.data).toEqual({ text: 'for the family' });
    expect((await pageData('alice', 'notes', 'carol')).status).toBe(404);
    // Never the owner's own unshared widget, nor the one behind a public link.
    expect((await pageData('alice', 'secret', 'bob')).status).toBe(404);
    expect((await pageData('alice', 'link', 'bob')).status).toBe(404);
  });

  it('takes it away at once when the member is removed from the list', async () => {
    const events = await pageEvents('alice', 'bob');
    await world.api('PUT', '/api/data/notes', { token: 'alice', body: { text: 'before' } });
    await events.waitFor((e) => e.event === 'data' && (e.data as { name: string }).name === 'notes');
    expect((await world.api('DELETE', `/api/lists/${family}/members/bob`, { as: 'alice' })).status).toBe(200);
    await events.waitFor((e) => e.event === 'page');
    const count = events.events.length;
    await world.api('PUT', '/api/data/notes', { token: 'alice', body: { text: 'after' } });
    await world.api('PUT', '/api/data/clock', { token: 'alice', body: { text: 'tick' } });
    await events.waitFor((e) => e.event === 'data' && (e.data as { name: string }).name === 'clock');
    expect(events.events.slice(count).map((e) => (e.data as { name?: string }).name)).toEqual(['clock']);
    expect(names((await page('alice', 'bob')).body)).toEqual(['clock', 'todo']);
    expect((await pageData('alice', 'notes', 'bob')).status).toBe(404);
  });

  it('lets a signed-in visitor put a page widget on their own board, while the page is on', async () => {
    const runner = await world.runner('carol');
    const res = await world.api('PUT', '/api/layout', { as: 'carol', body: { pinned: [{ widget: '@alice/todo', x: 0, y: 0, w: 4, h: 3 }] } });
    expect(res.status, res.text).toBe(202);
    // A reference to something not shared with her right now is refused like one to
    // something that does not exist, whoever the owner is.
    const refused = async (widget: string) => (await world.api('PUT', '/api/layout', { as: 'carol', body: { pinned: [{ widget, x: 0, y: 0, w: 4, h: 3 }] } })).text.replace(widget, 'REF');
    const missing = await refused('@alice/ghost');
    expect(JSON.parse(missing).error.code).toBe('invalid_layout');
    for (const widget of ['@alice/notes', '@alice/secret', '@alice/link', '@nobody/todo']) expect(await refused(widget)).toBe(missing);
    runner.close();
    const files = boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'Carol', pinned: [{ widget: '@alice/todo', x: 0, y: 0, w: 4, h: 3 }] }) });
    await upload('carol', files);
    const board = (await world.api('GET', '/api/board', { as: 'carol' })).body;
    expect(board.widgets['@alice/todo']?.shared.via).toEqual(['page']);
    expect((await world.api('GET', '/api/shared/alice/todo/data', { as: 'carol' })).body.data).toEqual({ text: 'on the page' });
    // It is not listed under "Shared with me": the page is not a share with her.
    expect((await world.api('GET', '/api/shared', { as: 'carol' })).body.widgets.map((w: { ref: string }) => w.ref)).toEqual(['@alice/clock', '@bob/shared']);
    // Switching the page off ends it on her board too.
    const shell = await world.shell('carol');
    expect((await setPage('alice', { enabled: false })).status).toBe(200);
    await shell.waitFor((e) => e.event === 'shared');
    expect((await world.api('GET', '/api/board', { as: 'carol' })).body.widgets['@alice/todo']).toBeUndefined();
    expect((await world.api('GET', '/api/shared/alice/todo/data', { as: 'carol' })).status).toBe(404);
  });
});

describe('switching the page off', () => {
  it('ends everything at once, open event streams included', async () => {
    const stranger = await pageEvents('alice');
    const member = await pageEvents('alice', 'bob');
    const doc = (await page('alice')).body.widgets.todo!.url;
    expect((await setPage('alice', { enabled: false })).body).toMatchObject({ enabled: false, about: 'Things I share' });
    await stranger.ended;
    await member.ended;
    const unknown = await shape(await world.request('GET', '/api/pages/nobody'));
    expect(await shape(await world.request('GET', '/api/pages/alice'))).toEqual(unknown);
    expect((await pageData('alice', 'todo')).status).toBe(404);
    expect((await world.hub.widgetApp.request(doc)).status).toBe(404);
    // The audiences stay: switching it on again brings the page back as it was.
    expect((await setPage('alice', { enabled: true })).status).toBe(200);
    expect(names((await page('alice')).body)).toEqual(['todo']);
  });

  it('is refused for a handle that is a path of the shell, which keeps working otherwise', async () => {
    const server = world.hub.context.server!;
    // Written directly: no way of making an account allows such a handle, but a stored one may hold it.
    server.db.prepare(`INSERT INTO users (id, handle, name, password, created_at) VALUES ('${idFor('ab')}', 'ab', 'Short', '', '2026-01-01T00:00:00Z')`).run();
    const cookie = `board_session=${server.accounts.createSession(idFor('ab'))}`;
    const res = await world.hub.shellApp.request(`${BASE}/api/me/page`, { method: 'PUT', headers: { cookie, origin: BASE, 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('reserved_handle');
    const settings = await world.hub.shellApp.request(`${BASE}/api/me/page`, { headers: { cookie } });
    expect(await settings.json()).toMatchObject({ enabled: false, unavailable: 'reserved_handle' });
    expect((await world.hub.shellApp.request(`${BASE}/api/board`, { headers: { cookie } })).status).toBe(200);
  });
});

describe('view as', () => {
  /** What a visitor gets, without the sealed addresses (which differ per visitor by design). */
  const view = (body: PageResponse) => ({
    layout: body.layout,
    widgets: Object.fromEntries(Object.entries(body.widgets).map(([name, w]) => [name, { manifest: w.manifest, revision: w.revision }])),
    theme: body.theme,
    owner: body.owner,
    frameHosts: body.frameHosts,
  });

  it('shows the owner exactly what the real visitor gets, never more or less', async () => {
    // Dave is on Family and nothing else, like the stand-in of "Family".
    world.addUser('dave');
    expect((await world.api('PUT', `/api/lists/${family}/members/dave`, { as: 'alice' })).status).toBe(200);
    const friends = (await world.api('POST', '/api/lists', { as: 'alice', body: { name: 'Friends' } })).body.id;
    expect((await share('alice', 'secret', { lists: [friends] })).status).toBe(200);
    const pairs: [string, string | undefined][] = [
      ['public', undefined],
      [`list:${family}`, 'dave'],
      ['signed-in', 'carol'],
    ];
    for (const [as, real] of pairs) {
      const owner = await page('alice', 'alice', `?as=${as}`);
      expect(owner.status).toBe(200);
      expect(owner.body.viewer).toMatchObject({ kind: 'owner', as });
      const visitor = await page('alice', real);
      expect(view(owner.body)).toEqual(view(visitor.body));
      // Data and events through "view as" pass the same check.
      for (const widget of ['todo', 'notes', 'clock', 'secret', 'link']) {
        expect((await pageData('alice', widget, 'alice', `?as=${as}`)).status).toBe((await pageData('alice', widget, real)).status);
      }
    }
    expect(names((await page('alice', 'alice', `?as=list:${friends}`)).body)).toEqual(['clock', 'secret', 'todo']);
    // The owner's default is the public view; the choices are the owner's own lists.
    const plain = (await page('alice', 'alice')).body;
    expect(plain.viewer).toEqual({
      kind: 'owner',
      as: 'public',
      views: [
        { id: 'public', label: 'Anyone' },
        { id: 'signed-in', label: 'Anyone signed in here' },
        { id: `list:${family}`, label: 'Family' },
        { id: `list:${friends}`, label: 'Friends' },
      ],
    });
  });

  it('means nothing for anyone but the owner, and names only the owner\'s lists', async () => {
    const bobList = (await world.api('POST', '/api/lists', { as: 'bob', body: { name: 'Mine' } })).body.id;
    // Carol asking "as Family" still gets Carol's view.
    expect(names((await page('alice', 'carol', `?as=list:${family}`)).body)).toEqual(['clock', 'todo']);
    expect((await pageData('alice', 'notes', 'carol', `?as=list:${family}`)).status).toBe(404);
    // The owner naming a list that is not theirs gets the same answer as for no page at all.
    const unknown = await shape(await world.request('GET', '/api/pages/nobody'));
    expect(await shape(await world.request('GET', `/api/pages/alice?as=list:${bobList}`, { as: 'alice' }))).toEqual(unknown);
    expect(await shape(await world.request('GET', '/api/pages/alice?as=everything', { as: 'alice' }))).toEqual(unknown);
  });
});

describe('the page\'s arrangement', () => {
  it('follows the board, or the page\'s own arrangement, with hidden tiles out and the rest moved up', async () => {
    // Bob sees notes (top), todo and clock; the stranger only todo, moved up to the top.
    expect((await page('alice', 'bob')).body.layout).toEqual([
      { widget: 'notes', x: 4, y: 0, w: 4, h: 3 },
      { widget: 'todo', x: 0, y: 0, w: 4, h: 3 },
      { widget: 'clock', x: 4, y: 3, w: 4, h: 3 },
    ]);
    const files = aliceFiles();
    const board = JSON.parse(files['board.json']!) as Record<string, unknown>;
    board.page = { pinned: [{ widget: 'clock', x: 0, y: 0, w: 12, h: 2 }, { widget: 'secret', x: 0, y: 2, w: 6, h: 2 }, { widget: 'todo', x: 6, y: 4, w: 6, h: 3 }] };
    await upload('alice', { ...files, 'board.json': JSON.stringify(board) });
    // The arrangement never decides who sees a widget: secret stays hidden, notes (left out of it) follows below for Bob.
    expect((await page('alice', 'carol')).body.layout).toEqual([
      { widget: 'clock', x: 0, y: 0, w: 12, h: 2 },
      { widget: 'todo', x: 6, y: 2, w: 6, h: 3 },
    ]);
    expect((await page('alice', 'bob')).body.layout).toEqual([
      { widget: 'clock', x: 0, y: 0, w: 12, h: 2 },
      { widget: 'todo', x: 6, y: 2, w: 6, h: 3 },
      { widget: 'notes', x: 0, y: 2, w: 4, h: 3 },
    ]);
  });

  it('is edited from the page with a session, as a board-edit trigger', async () => {
    const runner = await world.runner('alice');
    const pinned = [{ widget: 'todo', x: 0, y: 0, w: 6, h: 3 }];
    expect((await world.api('PUT', '/api/layout', { as: 'alice', body: { page: { pinned } } })).status).toBe(202);
    const trigger = await runner.waitFor((e) => e.event === 'trigger');
    expect(trigger.data).toMatchObject({ type: 'board-edit', page: { pinned } });
    expect((await world.api('PUT', '/api/layout', { as: 'alice', body: { page: null } })).status).toBe(202);
    await runner.waitFor((e) => e.event === 'trigger' && (e.data as { page?: unknown }).page === null);
    // Someone else's widget, an unknown one, overlaps and a token are refused.
    const bad = [
      [{ widget: '@bob/shared', x: 0, y: 0, w: 4, h: 2 }],
      [{ widget: 'ghost', x: 0, y: 0, w: 4, h: 2 }],
      [{ widget: 'todo', x: 0, y: 0, w: 4, h: 2 }, { widget: 'clock', x: 2, y: 0, w: 4, h: 2 }],
    ];
    for (const tiles of bad) expect((await world.api('PUT', '/api/layout', { as: 'alice', body: { page: { pinned: tiles } } })).status).toBe(400);
    expect((await world.api('PUT', '/api/layout', { token: 'alice', body: { page: { pinned } } })).status).toBe(403);
  });
});

describe('explore', () => {
  it('does not exist unless the instance switches it on', async () => {
    expect((await world.api('GET', '/api/explore')).status).toBe(404);
    world.hub.config.explore = true;
    expect((await world.api('GET', '/api/explore')).body).toEqual({ pages: [] });
    expect((await setPage('alice', { listed: true })).status).toBe(200);
    expect((await setPage('bob', { listed: true, enabled: false })).status).toBe(200);
    expect((await world.api('GET', '/api/explore')).body).toEqual({ pages: [{ handle: 'alice', name: 'Alice Example', about: 'Things I share', kind: 'person' }] });
  });
});

describe('page settings', () => {
  it('are the owner\'s, checked, and only for a session', async () => {
    const res = await world.api('GET', '/api/me/page', { as: 'alice' });
    expect(res.body).toEqual({ enabled: true, about: 'Things I share', indexing: false, background: false, listed: false, url: `${BASE}/alice`, unavailable: null, explore: false });
    expect((await setPage('alice', { about: 'x'.repeat(161) })).status).toBe(400);
    expect((await setPage('alice', { about: 'two\nlines' })).status).toBe(400);
    expect((await setPage('alice', { owner: 'bob' })).status).toBe(400);
    expect((await world.api('PUT', '/api/me/page', { token: 'alice', body: { enabled: false } })).status).toBe(403);
    expect((await world.api('GET', '/api/me/page')).status).toBe(401);
    await waitFor(() => true);
  });
});
