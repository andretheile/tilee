// Sharing: lists, audiences, public links, what others share, the
// references on a board, live events and the documents behind them. Written from both sides: what a
// user may do, and what another user, a non-member, a workspace token or a stranger with a link
// must not be able to do. Every refusal of a shared widget must look like "does not exist".

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hub } from '../src/hub.ts';
import { createHub } from './test-hub.ts';
import { Sealer } from '../src/secrets.ts';
import { STYLE_PRESETS, themeBase, themeTokenSet } from '../src/shared/theme.ts';
import { validateTheme } from '../src/validate.ts';
import type {
  Audience,
  BoardResponse,
  CheckResponse,
  HubEvent,
  ListsResponse,
  PublicResponse,
  ShareLogEntry,
  SharedResponse,
  SharesResponse,
  WorkspaceSharedResponse,
  WorkspaceSharesResponse,
} from '../src/shared/types.ts';
import { entryKey } from '../src/shared/types.ts';
import { boardFiles, createInvite, idFor, readEvents, removeTempDirs, serverConfig, tempDir, waitFor, type EventStream } from './helpers.ts';

const BASE = 'http://localhost:4400';
const WIDGETS = 'http://localhost:4401';

let hub: Hub;
let dataDir: string;
const cookies = new Map<string, string>();
const tokens = new Map<string, string>();
const streams: EventStream[] = [];

const server = () => hub.context.server!;

/** A user without the cost of scrypt; signed in with a session of their own. */
function addUser(handle: string, name = `${handle[0]!.toUpperCase()}${handle.slice(1)} Example`): void {
  const accounts = server().accounts;
  const result = accounts.acceptInvite(createInvite(accounts, null), { handle, name, password: 'not used in these tests' });
  if (!result.ok) throw new Error(`could not create ${handle}`);
  cookies.set(handle, `board_session=${accounts.createSession(idFor(handle))}`);
}

function tokenFor(handle: string): string {
  let token = tokens.get(handle);
  if (!token) {
    token = server().accounts.createWorkspaceToken(idFor(handle));
    tokens.set(handle, token);
  }
  return token;
}

beforeEach(async () => {
  dataDir = await tempDir('hub-share-');
  hub = createHub(serverConfig(dataDir));
  cookies.clear();
  tokens.clear();
  for (const handle of ['alice', 'bob', 'carol']) addUser(handle);
  await upload('alice', 'published', boardFiles());
  await upload('alice', 'draft', boardFiles());
});
afterEach(async () => {
  for (const stream of streams.splice(0)) stream.close();
  await hub.close();
});
afterAll(removeTempDirs);

interface Init {
  /** Act with this user's session cookie. */
  as?: string;
  /** Act with this user's workspace token. */
  token?: string;
  body?: unknown;
  headers?: Record<string, string>;
  /** The address the connection comes from, as the Node server reports it. */
  socket?: string;
  signal?: AbortSignal;
}

/** What `c.env` holds for a request that came over a socket from `address`. */
const fromSocket = (address: string | undefined) => (address ? { incoming: { socket: { remoteAddress: address } } } : undefined);

async function request(method: string, urlPath: string, init: Init = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined) headers.set('content-type', 'application/json');
  if (init.as) headers.set('cookie', cookies.get(init.as) ?? '');
  if (init.token) headers.set('authorization', `Bearer ${tokenFor(init.token)}`);
  if (method !== 'GET') headers.set('origin', BASE);
  const body = init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body);
  return hub.shellApp.request(`${BASE}${urlPath}`, { method, headers, body, signal: init.signal }, fromSocket(init.socket));
}

async function api<T = any>(method: string, urlPath: string, init: Init = {}): Promise<{ status: number; body: T; text: string }> {
  const res = await request(method, urlPath, init);
  const text = await res.text();
  let body: T;
  try {
    body = JSON.parse(text) as T;
  } catch {
    body = text as T;
  }
  return { status: res.status, body, text };
}

async function upload(handle: string, kind: 'draft' | 'published', files: Record<string, string>): Promise<void> {
  const res = await request('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files } });
  expect(res.status, await res.clone().text()).toBe(200);
}

const createList = async (owner: string, name: string): Promise<string> => {
  const res = await api<{ id: string }>('POST', '/api/lists', { as: owner, body: { name } });
  expect(res.status, res.text).toBe(201);
  return res.body.id;
};
const addMember = (owner: string, list: string, handle: string) => api('PUT', `/api/lists/${list}/members/${handle}`, { as: owner });
/** Shares `widget` to view with `lists` (their ids) and, with `everyone`, with everyone on the server. */
const share = (owner: string, widget: string, lists: string[], everyone = false) =>
  api<Audience>('PUT', `/api/shares/${widget}`, { as: owner, body: { lists: lists.map((id) => ({ id, access: 'view' })), instance: everyone ? 'view' : false } });
const sharedData = (as: string, owner = 'alice', widget = 'todo') => api('GET', `/api/shared/${owner}/${widget}/data`, { as });
const putData = (owner: string, widget: string, data: unknown) => api('PUT', `/api/data/${widget}`, { token: owner, body: data });
const sharedList = async (as: string) => (await api<SharedResponse>('GET', '/api/shared', { as })).body.widgets;
const doc = (url: string) => hub.widgetApp.request(url);

/** Alice shares `todo` with her list "Family", which has Bob on it. */
async function familyWithBob(): Promise<string> {
  const list = await createList('alice', 'Family');
  expect((await addMember('alice', list, 'bob')).status).toBe(200);
  expect((await share('alice', 'todo', [list])).status).toBe(200);
  return list;
}

function listen(handle: string): HubEvent[] {
  const events: HubEvent[] = [];
  hub.context.bus.subscribe(idFor(handle), (event) => events.push(event));
  return events;
}

/** The answer of the shared data path for a widget that is certainly not shared. */
async function notSharedAnswer(): Promise<{ status: number; text: string }> {
  const { status, text } = await sharedData('carol', 'alice', 'ghost');
  return { status, text };
}

// ---------------------------------------------------------------------------------------------

describe('lists', () => {
  it('are created, renamed and deleted, with opaque ids', async () => {
    const id = await createList('alice', '  Family ');
    expect(id).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(id).not.toContain('alice');
    expect((await api<ListsResponse>('GET', '/api/lists', { as: 'alice' })).body).toEqual({
      owned: [{ id, name: 'Family', members: [] }],
      memberOf: [],
    });
    expect((await api('PATCH', `/api/lists/${id}`, { as: 'alice', body: { name: 'Close family' } })).body).toEqual({ id, name: 'Close family' });
    expect((await api<ListsResponse>('GET', '/api/lists', { as: 'alice' })).body.owned[0]?.name).toBe('Close family');
    expect((await api('DELETE', `/api/lists/${id}`, { as: 'alice' })).status).toBe(200);
    expect((await api<ListsResponse>('GET', '/api/lists', { as: 'alice' })).body.owned).toEqual([]);
    expect((await api('DELETE', `/api/lists/${id}`, { as: 'alice' })).status).toBe(404);
  });

  it('have names of 1 to 40 characters, unique per owner in any case', async () => {
    for (const name of ['', '   ', 'x'.repeat(41), 'tab\there', 42, null]) {
      const res = await api('POST', '/api/lists', { as: 'alice', body: { name } });
      expect(res.status, JSON.stringify(name)).toBe(400);
    }
    await createList('alice', 'x'.repeat(40));
    await createList('alice', '🙂'.repeat(40));
    await createList('alice', 'Family');
    const taken = await api('POST', '/api/lists', { as: 'alice', body: { name: 'FAMILY' } });
    expect(taken.status).toBe(409);
    expect(taken.body).toMatchObject({ error: { code: 'list_name_taken' } });
    // Another user may use the same name.
    await createList('bob', 'Family');
    // Renaming: to another list's name is refused, to a new spelling of its own name is fine.
    const friends = await createList('alice', 'Friends');
    expect((await api('PATCH', `/api/lists/${friends}`, { as: 'alice', body: { name: 'family' } })).status).toBe(409);
    expect((await api('PATCH', `/api/lists/${friends}`, { as: 'alice', body: { name: 'FRIENDS' } })).status).toBe(200);
    expect((await api('PATCH', `/api/lists/${friends}`, { as: 'alice', body: { name: '' } })).status).toBe(400);
  });

  it('are limited to 20 per user and 50 members each', async () => {
    for (let i = 0; i < 20; i++) await createList('alice', `List ${i}`);
    const tooMany = await api('POST', '/api/lists', { as: 'alice', body: { name: 'One more' } });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body).toMatchObject({ error: { code: 'too_many_lists' } });
    await createList('bob', 'Mine');

    const list = await createList('carol', 'Everyone');
    for (let i = 0; i < 50; i++) {
      addUser(`member${i}`);
      expect((await addMember('carol', list, `member${i}`)).status).toBe(200);
    }
    addUser('member50');
    const full = await addMember('carol', list, 'member50');
    expect(full.status).toBe(409);
    expect(full.body).toMatchObject({ error: { code: 'list_full' } });
    // Adding someone who is already on it is not an addition.
    expect((await addMember('carol', list, 'member0')).status).toBe(200);
  });

  it('take members by handle; unknown handles and the owner are refused', async () => {
    const list = await createList('alice', 'Family');
    expect((await addMember('alice', list, 'BOB')).status).toBe(200);
    expect((await addMember('alice', list, 'bob')).status).toBe(200);
    const unknown = await addMember('alice', list, 'nobody');
    expect(unknown.status).toBe(404);
    expect(unknown.body).toMatchObject({ error: { code: 'unknown_user' } });
    expect((await addMember('alice', list, 'alice')).status).toBe(400);
    const lists = (await api<ListsResponse>('GET', '/api/lists', { as: 'alice' })).body;
    expect(lists.owned[0]?.members).toEqual([{ handle: 'bob', name: 'Bob Example' }]);
  });

  it('show their members and their name to the owner only; a member sees whose list it is and what it shows them', async () => {
    const list = await createList('alice', 'Family');
    await addMember('alice', list, 'bob');
    await addMember('alice', list, 'carol');
    const owner = { handle: 'alice', name: 'Alice Example' };
    const bob = await api<ListsResponse>('GET', '/api/lists', { as: 'bob' });
    expect(bob.body).toEqual({ owned: [], memberOf: [{ id: list, owner, tiles: [] }] });
    expect(bob.text).not.toContain('carol');
    await share('alice', 'todo', [list]);
    const after = await api<ListsResponse>('GET', '/api/lists', { as: 'bob' });
    expect(after.body.memberOf).toEqual([{ id: list, owner, tiles: [{ ref: '@alice/todo', title: 'Todo' }] }]);
    expect(after.text).not.toContain('Family');
  });

  it("answer 404 for another user's list on every path, exactly like a list that does not exist", async () => {
    const list = await createList('alice', 'Family');
    await addMember('alice', list, 'carol');
    await upload('bob', 'published', boardFiles());
    const missing = 'AAAAAAAAAAAAAAAA';
    const attempts: [string, string, unknown?][] = [
      ['PATCH', '/api/lists/{id}', { name: 'Mine now' }],
      ['DELETE', '/api/lists/{id}'],
      ['PUT', '/api/lists/{id}/members/bob'],
      ['DELETE', '/api/lists/{id}/members/carol'],
      ['DELETE', '/api/lists/{id}/members/bob'],
      ['PUT', '/api/shares/todo', { lists: [{ id: '{id}' }], instance: false }],
    ];
    for (const [method, template, body] of attempts) {
      const json = (id: string) => (body === undefined ? undefined : JSON.parse(JSON.stringify(body).replace('{id}', id)));
      const foreign = await api(method, template.replace('{id}', list), { as: 'bob', body: json(list) });
      const absent = await api(method, template.replace('{id}', missing), { as: 'bob', body: json(missing) });
      expect(foreign.status, `${method} ${template}`).toBe(404);
      expect(foreign.text, `${method} ${template}`).toBe(absent.text);
    }
    // Nothing changed.
    const lists = (await api<ListsResponse>('GET', '/api/lists', { as: 'alice' })).body;
    expect(lists.owned).toEqual([{ id: list, name: 'Family', members: [{ handle: 'carol', name: 'Carol Example' }] }]);
    expect((await api<SharesResponse>('GET', '/api/shares', { as: 'bob' })).body.widgets).toEqual({});
  });

  it('can be left by a member; the owner removes anyone; nobody else removes anyone', async () => {
    const list = await createList('alice', 'Family');
    await addMember('alice', list, 'bob');
    await addMember('alice', list, 'carol');
    // Carol cannot take Bob off; Bob can leave; leaving twice is "no such list".
    expect((await api('DELETE', `/api/lists/${list}/members/bob`, { as: 'carol' })).status).toBe(404);
    expect((await api('DELETE', `/api/lists/${list}/members/bob`, { as: 'bob' })).status).toBe(200);
    expect((await api('DELETE', `/api/lists/${list}/members/bob`, { as: 'bob' })).status).toBe(404);
    expect((await api<ListsResponse>('GET', '/api/lists', { as: 'bob' })).body.memberOf).toEqual([]);
    expect((await api('DELETE', `/api/lists/${list}/members/carol`, { as: 'alice' })).status).toBe(200);
    expect((await api<ListsResponse>('GET', '/api/lists', { as: 'alice' })).body.owned[0]?.members).toEqual([]);
  });

  it('are for a signed-in user only: a workspace token is refused', async () => {
    const list = await createList('alice', 'Family');
    for (const [method, url] of [
      ['GET', '/api/lists'],
      ['POST', '/api/lists'],
      ['PUT', `/api/lists/${list}/members/bob`],
      ['DELETE', `/api/lists/${list}`],
    ] as const) {
      const res = await api(method, url, { token: 'alice', body: method === 'POST' ? { name: 'x' } : undefined });
      expect(res.status, `${method} ${url}`).toBe(403);
      expect(res.body).toMatchObject({ error: { code: 'token_not_allowed' } });
    }
    expect((await api('GET', '/api/lists')).status).toBe(401);
  });
});

// ---------------------------------------------------------------------------------------------

describe('audiences', () => {
  it('need the widget in the published snapshot', async () => {
    const list = await createList('alice', 'Family');
    // In the draft only.
    await upload('alice', 'draft', { ...boardFiles(), 'widgets/draft-only/index.html': '<p>x</p>', 'widgets/draft-only/widget.json': '{"title":"D"}' });
    for (const res of [
      await share('alice', 'draft-only', [list]),
      await share('alice', 'draft-only', [], true),
      await share('alice', 'ghost', [], true),
      await api('POST', '/api/shares/draft-only/public-link', { as: 'alice' }),
    ]) {
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ error: { code: 'not_published' } });
    }
    // Taking nothing away from nothing is fine; invalid names are refused.
    expect((await share('alice', 'draft-only', [])).status).toBe(200);
    expect((await share('alice', 'Not-Valid', [])).status).toBe(400);
    expect((await api<SharesResponse>('GET', '/api/shares', { as: 'alice' })).body.widgets).toEqual({});
  });

  it('are replaced by PUT, and every change is logged for the owner', async () => {
    const family = await createList('alice', 'Family');
    const friends = await createList('alice', 'Friends');
    const res = await share('alice', 'todo', [family, friends, family]);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      lists: [
        { id: family, name: 'Family', access: 'view' },
        { id: friends, name: 'Friends', access: 'view' },
      ],
      instance: false,
      public: null,
      page: false,
    });
    await share('alice', 'todo', [friends], true);
    const shares = (await api<SharesResponse>('GET', '/api/shares', { as: 'alice' })).body;
    expect(shares).toEqual({ widgets: { todo: { lists: [{ id: friends, name: 'Friends', access: 'view' }], instance: 'view', public: null, page: false } } });
    await share('alice', 'todo', []);
    expect((await api<SharesResponse>('GET', '/api/shares', { as: 'alice' })).body.widgets).toEqual({});

    const log = (await api<ShareLogEntry[]>('GET', '/api/shares/log', { as: 'alice' })).body;
    expect(log.map((e) => e.change)).toEqual([
      'Stopped sharing with everyone on this server',
      'Stopped sharing with the list Friends',
      'Shared with everyone on this server',
      'Stopped sharing with the list Family',
      'Shared with the list Friends',
      'Shared with the list Family',
    ]);
    expect(log.every((e) => e.widget === 'todo' && !Number.isNaN(Date.parse(e.at)))).toBe(true);
    // Nobody else sees Alice's log or audiences.
    expect((await api('GET', '/api/shares/log', { as: 'bob' })).body).toEqual([]);
  });

  it('take only the owner\'s own lists; anything else changes nothing', async () => {
    const family = await createList('alice', 'Family');
    const bobs = await createList('bob', 'Bob list');
    await share('alice', 'todo', [family]);
    for (const lists of [[bobs], [family, bobs], ['AAAAAAAAAAAAAAAA'], ['../../x']]) {
      const res = await share('alice', 'todo', lists);
      expect(res.status, JSON.stringify(lists)).toBe(404);
      expect(res.body).toMatchObject({ error: { code: 'unknown_list' } });
    }
    expect((await api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: 'nope', instance: false } })).status).toBe(400);
    expect((await api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [] } })).status).toBe(400);
    // A list given by its id alone, and `instance: true`, are invalid bodies.
    for (const [body, message] of [
      [{ lists: [family], instance: false }, 'lists.0: lists holds { "id", "access" }'],
      [{ lists: [], instance: true }, 'instance: instance is false, "view" or "edit"'],
    ] as const) {
      const res = await api('PUT', '/api/shares/todo', { as: 'alice', body });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error).toEqual({ code: 'invalid_body', message });
    }
    const shares = (await api<SharesResponse>('GET', '/api/shares', { as: 'alice' })).body;
    expect(shares.widgets.todo?.lists).toEqual([{ id: family, name: 'Family', access: 'view' }]);
  });

  it('have one public link, which can be copied again, replaced and revoked', async () => {
    const created = await api<{ url: string }>('POST', '/api/shares/todo/public-link', { as: 'alice' });
    expect(created.status).toBe(201);
    expect(created.body.url).toMatch(/^http:\/\/localhost:4400\/p\/[A-Za-z0-9_-]{43}$/);
    const shares = (await api<SharesResponse>('GET', '/api/shares', { as: 'alice' })).body;
    expect(shares.widgets.todo).toEqual({ lists: [], instance: false, public: { url: created.body.url, createdAt: expect.any(String) }, page: false });

    const replaced = await api<{ url: string }>('POST', '/api/shares/todo/public-link', { as: 'alice' });
    expect(replaced.body.url).not.toBe(created.body.url);
    const oldToken = created.body.url.split('/p/')[1]!;
    const newToken = replaced.body.url.split('/p/')[1]!;
    expect((await api('GET', `/api/public/${oldToken}`)).status).toBe(404);
    expect((await api('GET', `/api/public/${newToken}`)).status).toBe(200);

    expect((await api('DELETE', '/api/shares/todo/public-link', { as: 'alice' })).status).toBe(200);
    expect((await api('GET', `/api/public/${newToken}`)).status).toBe(404);
    expect((await api<SharesResponse>('GET', '/api/shares', { as: 'alice' })).body.widgets).toEqual({});
    // Revoking again is fine.
    expect((await api('DELETE', '/api/shares/todo/public-link', { as: 'alice' })).status).toBe(200);
    const log = (await api<ShareLogEntry[]>('GET', '/api/shares/log', { as: 'alice' })).body.map((e) => e.change);
    expect(log).toEqual(['Revoked the public link', 'Replaced the public link with a new one; the old link stopped working', 'Created a public link']);
  });

  it('are read by the workspace token, which can never change one', async () => {
    const family = await createList('alice', 'Family');
    await share('alice', 'todo', [family], true);
    await api('POST', '/api/shares/notes/public-link', { as: 'alice' });
    const res = await api<WorkspaceSharesResponse>('GET', '/api/workspace/shares', { token: 'alice' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      widgets: {
        notes: { lists: [], instance: false, public: true, page: false, edit: [] },
        todo: { lists: ['Family'], instance: true, public: false, page: false, edit: [] },
      },
    });
    expect(res.text).not.toMatch(/\/p\//);

    const attempts: [string, string, unknown?][] = [
      ['GET', '/api/shares'],
      ['GET', '/api/shares/log'],
      ['PUT', '/api/shares/todo', { lists: [], instance: false }],
      ['PUT', '/api/shares/notes', { lists: [{ id: family, access: 'view' }], instance: 'view' }],
      ['POST', '/api/shares/todo/public-link'],
      ['DELETE', '/api/shares/notes/public-link'],
      ['DELETE', `/api/lists/${family}`],
      ['GET', '/api/shared'],
      ['GET', '/api/shared/alice/todo/data'],
    ];
    for (const [method, url, body] of attempts) {
      const attempt = await api(method, url, { token: 'alice', body });
      expect(attempt.status, `${method} ${url}`).toBe(403);
      expect(attempt.body).toMatchObject({ error: { code: 'token_not_allowed' } });
    }
    // A cookie next to the token adds nothing.
    expect((await api('PUT', '/api/shares/todo', { token: 'alice', headers: { cookie: cookies.get('alice')! }, body: { lists: [], instance: false } })).status).toBe(403);
    expect((await api('GET', '/api/workspace/shares', { token: 'alice' })).body).toEqual(res.body);
    // The workspace paths are for the token: a session is refused there.
    expect((await api('GET', '/api/workspace/shares', { as: 'alice' })).status).toBe(403);
  });

  it('of several tiles are given in one go: each gets the lists besides what it has, and the receiver gets one notice naming the owner’s folder', async () => {
    const folderBoard = boardFiles({
      'board.json': JSON.stringify({
        version: 1,
        title: 'Snapshot board',
        pinned: [{ folder: 'family', groupTitle: 'Family', x: 0, y: 0, w: 3, h: 3, subTiles: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }, { widget: 'notes', x: 0, y: 3, w: 4, h: 3 }] }],
      }),
    });
    await upload('alice', 'published', folderBoard);
    const family = await createList('alice', 'Family');
    const friends = await createList('alice', 'Friends');
    await addMember('alice', family, 'bob');
    // Notes is shared with Friends already: that stays.
    await share('alice', 'notes', [friends]);
    const many = (body: unknown) => api<SharesResponse>('POST', '/api/shares', { as: 'alice', body });
    expect((await many({ widgets: ['todo', 'notes'], lists: [], instance: false })).body).toMatchObject({ error: { code: 'nobody' } });
    expect((await many({ widgets: ['todo', 'ghost'], lists: [{ id: family, access: 'view' }], instance: false })).body).toMatchObject({ error: { code: 'not_published' } });
    expect((await many({ widgets: ['todo'], lists: [{ id: 'nope', access: 'view' }], instance: false })).status).toBe(404);
    // Refused: nothing changed.
    expect((await api<SharesResponse>('GET', '/api/shares', { as: 'alice' })).body.widgets.todo).toBeUndefined();

    const res = await many({ widgets: ['todo', 'notes'], lists: [{ id: family, access: 'edit' }], instance: false });
    expect(res.status, res.text).toBe(200);
    expect(res.body.widgets.todo!.lists).toEqual([{ id: family, name: 'Family', access: 'edit' }]);
    expect(res.body.widgets.notes!.lists).toHaveLength(2);
    expect(res.body.widgets.notes!.lists).toEqual(expect.arrayContaining([
      { id: friends, name: 'Friends', access: 'view' },
      { id: family, name: 'Family', access: 'edit' },
    ]));
    // Bob hears of both in one entry, with Alice's folder's name.
    const notices = (await api<{ notices: { kind: string }[] }>('GET', '/api/notices', { as: 'bob' })).body.notices.filter((n) => n.kind.startsWith('share'));
    expect(notices).toEqual([
      expect.objectContaining({
        kind: 'shares',
        owner: { handle: 'alice', name: 'Alice Example' },
        tiles: expect.arrayContaining([
          { ref: '@alice/todo', widget: 'todo', title: 'Todo' },
          { ref: '@alice/notes', widget: 'notes', title: 'Notes' },
        ]),
        folder: 'Family',
      }),
    ]);
    // Put on another list that has Notes too, Bob hears nothing new of Notes: it reached him already.
    await addMember('alice', friends, 'bob');
    const after = (await api<{ notices: { kind: string }[] }>('GET', '/api/notices', { as: 'bob' })).body.notices.map((n) => n.kind).filter((k) => k.startsWith('share'));
    expect(after).toEqual(['shares']);
  });

  it('lose a deleted list', async () => {
    const family = await createList('alice', 'Family');
    await addMember('alice', family, 'bob');
    await share('alice', 'todo', [family]);
    await share('alice', 'notes', [family], true);
    expect((await api('DELETE', `/api/lists/${family}`, { as: 'alice' })).status).toBe(200);
    const shares = (await api<SharesResponse>('GET', '/api/shares', { as: 'alice' })).body;
    expect(shares).toEqual({ widgets: { notes: { lists: [], instance: 'view', public: null, page: false } } });
    const log = (await api<ShareLogEntry[]>('GET', '/api/shares/log', { as: 'alice' })).body;
    expect(log.slice(0, 2)).toEqual([
      { at: expect.any(String), widget: 'todo', change: 'Stopped sharing with the list Family: the list was deleted', changeSaid: { code: 'share.list_deleted', values: { list: 'Family' } } },
      { at: expect.any(String), widget: 'notes', change: 'Stopped sharing with the list Family: the list was deleted', changeSaid: { code: 'share.list_deleted', values: { list: 'Family' } } },
    ]);
    expect(await sharedList('bob')).toEqual([expect.objectContaining({ ref: '@alice/notes', via: ['instance'] })]);
  });

  it('end when the widget leaves the published snapshot, and a new widget of that name inherits nothing', async () => {
    const family = await createList('alice', 'Family');
    await addMember('alice', family, 'bob');
    await share('alice', 'todo', [family], true);
    const { body: link } = await api<{ url: string }>('POST', '/api/shares/todo/public-link', { as: 'alice' });
    const token = link.url.split('/p/')[1]!;
    await share('alice', 'notes', [family]);

    // The draft losing it changes nothing: viewers see the published board.
    const withoutTodo = boardFiles();
    delete withoutTodo['widgets/todo/index.html'];
    delete withoutTodo['widgets/todo/widget.json'];
    await upload('alice', 'draft', withoutTodo);
    expect((await sharedData('bob')).status).toBe(200);

    await upload('alice', 'published', withoutTodo);
    const shares = (await api<SharesResponse>('GET', '/api/shares', { as: 'alice' })).body;
    expect(Object.keys(shares.widgets)).toEqual(['notes']);
    expect((await api<ShareLogEntry[]>('GET', '/api/shares/log', { as: 'alice' })).body[0]).toEqual({
      at: expect.any(String),
      widget: 'todo',
      change: 'Stopped sharing: the tile is no longer in the published board, or cannot be shown there',
      changeSaid: { code: 'share.unpublished' },
    });
    expect((await api('GET', `/api/public/${token}`)).status).toBe(404);

    // A new "todo" is published: it starts private.
    await upload('alice', 'published', boardFiles());
    expect(Object.keys((await api<SharesResponse>('GET', '/api/shares', { as: 'alice' })).body.widgets)).toEqual(['notes']);
    expect((await sharedData('bob')).status).toBe(404);
    expect((await sharedData('carol')).status).toBe(404);
    expect((await api('GET', `/api/public/${token}`)).status).toBe(404);
  });

  it('keep the last 200 changes in the log, newest first', async () => {
    for (let i = 0; i < 101; i++) {
      await share('alice', 'todo', [], true);
      await share('alice', 'todo', []);
    }
    const log = (await api<ShareLogEntry[]>('GET', '/api/shares/log', { as: 'alice' })).body;
    expect(log).toHaveLength(200);
    expect(log[0]?.change).toBe('Stopped sharing with everyone on this server');
    const rows = server().db.prepare(`SELECT COUNT(*) AS n FROM share_log WHERE owner_id = '${idFor('alice')}'`).get() as { n: number };
    expect(rows.n).toBe(200);
  });
});

// ---------------------------------------------------------------------------------------------

describe('what others share', () => {
  it('is listed for the session user, with the reason, and only theirs', async () => {
    const family = await familyWithBob();
    await share('alice', 'notes', [family], true);
    await putData('alice', 'todo', { items: ['milk'] });

    const bob = await sharedList('bob');
    expect(bob.map((w) => [w.ref, w.via])).toEqual([
      ['@alice/notes', ['list', 'instance']],
      ['@alice/todo', ['list']],
    ]);
    const todo = bob[1]!;
    expect(todo).toMatchObject({ owner: { handle: 'alice', name: 'Alice Example' }, name: 'todo', manifest: { title: 'Todo' } });
    expect(todo.url).toMatch(/^http:\/\/localhost:4401\/s\/[A-Za-z0-9_-]{60,}\/$/);
    expect(todo.url).not.toContain('bob');
    expect(todo.revision).toBe((await api<BoardResponse>('GET', '/api/board?view=published', { as: 'alice' })).body.widgets.todo?.revision);

    expect((await sharedList('carol')).map((w) => [w.ref, w.via])).toEqual([['@alice/notes', ['instance']]]);
    // The owner's own widgets are not "shared with" her.
    expect(await sharedList('alice')).toEqual([]);
    // A query naming someone else changes nothing.
    expect((await api<SharedResponse>('GET', '/api/shared?user=bob', { as: 'carol' })).body.widgets.map((w) => w.ref)).toEqual(['@alice/notes']);
    expect((await api('GET', '/api/shared')).status).toBe(401);
  });

  it('is listed for the workspace token too, without addresses', async () => {
    await familyWithBob();
    const res = await api<WorkspaceSharedResponse>('GET', '/api/workspace/shared-with-me', { token: 'bob' });
    expect(res.status).toBe(200);
    expect(res.body.widgets).toEqual([
      {
        ref: '@alice/todo',
        owner: { handle: 'alice', name: 'Alice Example' },
        name: 'todo',
        manifest: expect.objectContaining({ title: 'Todo' }),
        revision: expect.any(String),
        via: ['list'],
        access: 'view',
      },
    ]);
    expect(res.text).not.toContain('url');
    expect((await api('GET', '/api/workspace/shared-with-me', { as: 'bob' })).status).toBe(403);
  });

  it('gives its data to a viewer, and one identical 404 for every reason it does not', async () => {
    const list = await familyWithBob();
    await putData('alice', 'todo', { items: ['milk'] });
    const ok = await sharedData('bob');
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ data: { items: ['milk'] }, updatedAt: expect.any(String), by: null });

    await upload('alice', 'published', boardFiles({ 'widgets/broken/index.html': '<p>x</p>', 'widgets/broken/widget.json': '{}' }));
    // A widget that cannot be shown cannot be shared either.
    expect((await share('alice', 'broken', [list])).status).toBe(409);
    await upload('alice', 'draft', { ...boardFiles(), 'widgets/draft-only/index.html': '<p>x</p>', 'widgets/draft-only/widget.json': '{"title":"D"}' });
    const reference = await notSharedAnswer();
    expect(reference.status).toBe(404);
    expect(JSON.parse(reference.text)).toEqual({ error: { code: 'not_found', message: 'this widget is not shared with you' } });
    const cases: [string, string, string][] = [
      ['carol', 'alice', 'todo'], // not on the list
      ['bob', 'alice', 'notes'], // not shared at all
      ['bob', 'alice', 'ghost'], // no such widget
      ['bob', 'nobody', 'todo'], // no such user
      ['bob', 'alice', 'draft-only'], // only in the draft
      ['bob', 'alice', 'broken'], // published, but its manifest is broken
      ['alice', 'alice', 'todo'], // her own
      ['bob', 'Alice', 'todo'], // not a handle
      ['bob', 'alice', 'To-Do'], // not a widget name
      ['bob', 'alice', '%2E%2Fsecret'],
    ];
    for (const [as, owner, widget] of cases) {
      const res = await sharedData(as, owner, widget);
      expect({ status: res.status, text: res.text }, `${as} -> ${owner}/${widget}`).toEqual(reference);
    }
  });

  it('can never be written by a viewer, by any path', async () => {
    await familyWithBob();
    await putData('alice', 'todo', { items: ['milk'] });
    const before = (await sharedData('bob')).body;
    await upload('bob', 'published', { 'board.json': '{"title":"Bob"}' });

    const attempts: [string, string, Init][] = [
      ['PUT', '/api/shared/alice/todo/data', { as: 'bob', body: { items: ['hacked'] } }],
      ['POST', '/api/shared/alice/todo/data', { as: 'bob', body: { items: ['hacked'] } }],
      ['PATCH', '/api/shared/alice/todo/data', { as: 'bob', body: { items: ['hacked'] } }],
      ['DELETE', '/api/shared/alice/todo/data', { as: 'bob' }],
      ['PUT', '/api/shared/alice/todo', { as: 'bob', body: {} }],
      ['PUT', '/api/data/todo', { as: 'bob', body: { items: ['hacked'] } }],
      ['PUT', '/api/data/todo?user=alice', { as: 'bob', body: { items: ['hacked'] } }],
      ['PUT', '/api/data/@alice%2Ftodo', { as: 'bob', body: { items: ['hacked'] } }],
      ['PUT', '/api/data/%40alice%2Ftodo', { as: 'bob', body: { items: ['hacked'] } }],
      ['PUT', '/api/data/..%2F..%2Falice%2Ftodo', { as: 'bob', body: { items: ['hacked'] } }],
      ['PUT', '/api/data/todo', { token: 'bob', body: { items: ['hacked'] } }],
      ['PUT', '/api/data/todo', { token: 'bob', body: { items: ['hacked'] }, headers: { 'x-user': 'alice' } }],
    ];
    for (const [method, url, init] of attempts) {
      const res = await api(method, url, init);
      expect(res.status, `${method} ${url}`).toBeGreaterThanOrEqual(400);
    }
    expect((await api('PUT', '/api/shared/alice/todo/data', { as: 'bob', body: {} })).body).toMatchObject({ error: { code: 'read_only' } });
    expect((await sharedData('bob')).body).toEqual(before);
    expect((await api('GET', '/api/data/todo', { as: 'alice' })).body).toEqual(before);
    // Bob writing his own widget of the same name touches only his own data.
    await upload('bob', 'published', boardFiles());
    expect((await api('PUT', '/api/data/todo', { as: 'bob', body: { items: ['bob'] } })).status).toBe(200);
    expect((await sharedData('bob')).body).toEqual(before);
  });

  it('has its document served from the published snapshot, with the viewer\'s light or dark, style and text size and nothing else of their theme', async () => {
    await familyWithBob();
    await upload('alice', 'draft', boardFiles({ 'widgets/todo/index.html': '<!doctype html><p>todo draft</p>' }));
    const theme = '{"version":1,"mode":"dark","style":"soft","fontSize":"large","accent":"#ff0000","radius":3,"font":"mono","palette":"sage"}';
    await upload('bob', 'published', { 'theme.json': theme });
    await upload('bob', 'draft', { 'theme.json': theme });
    const url = (await sharedList('bob'))[0]!.url;
    const res = await doc(url);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('todo v1');
    expect(html).not.toContain('todo draft');
    // Bob's dark, soft and large text, and of everything else soft's own: his accent in none of its
    // shades, his radius, font and colour plate not at all.
    const bobs = themeTokenSet(validateTheme(JSON.parse(theme), []));
    const given = themeTokenSet({ ...themeBase('soft'), mode: 'dark', fontSize: 'large' });
    expect(bobs.dark.accent).not.toBe(given.dark.accent);
    expect(html).toContain(JSON.stringify(given.dark));
    for (const his of [bobs.dark.accent, bobs.light.accent, bobs.dark.bg, '"radius":3,', bobs.dark.font]) expect(html).not.toContain(his);
    expect(html).toContain(`"radius":${STYLE_PRESETS.soft.radius},`);
    expect(html).toContain('"name":"todo"');
    // As a word: the tile base itself names the role "combobox".
    expect(html).not.toMatch(/\bbob\b/);
    expect(res.headers.get('content-security-policy')).toMatch(/^default-src 'none'/);
    expect(res.headers.get('permissions-policy')).toContain('camera=()');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-site');
    // Without the trailing slash: redirected, like the owner's own addresses.
    const bare = await doc(url.slice(0, -1));
    expect(bare.status).toBe(308);
  });

  it('has an address that works for one viewer, widget and view only, and not when tampered with', async () => {
    await familyWithBob();
    await upload('bob', 'published', boardFiles());
    const url = new URL((await sharedList('bob'))[0]!.url);
    const sealed = url.pathname.split('/')[2]!;
    const flip = (s: string, i: number) => s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1);
    const secret = Buffer.from(fs.readFileSync(path.join(dataDir, 'secret'), 'utf8').trim(), 'hex');
    const hours = (n: number) => () => Date.now() + n * 3600_000;
    const forbidden = [
      `${WIDGETS}/s/${flip(sealed, 5)}/`,
      `${WIDGETS}/s/${flip(sealed, 40)}/`,
      `${WIDGETS}/s/${sealed.slice(0, -2)}/`,
      `${WIDGETS}/s/${sealed}AA/`,
      `${WIDGETS}/s/x/`,
      // Not an address for a public page, nor a signed owner's address.
      `${WIDGETS}/p/${sealed}/`,
      `${WIDGETS}/w/${idFor('alice')}/todo/?v=published&t=${sealed}`,
      // Bob's own signed address for his own "todo" does not open Alice's.
      `${WIDGETS}/w/${idFor('alice')}/todo/?v=published&t=${new URL((await api<BoardResponse>('GET', '/api/board?view=published', { as: 'bob' })).body.widgets.todo!.url).searchParams.get('t')}`,
      // Sealed with another secret, or expired.
      `${WIDGETS}/s/${new Sealer(Buffer.alloc(32, 9)).seal('shared', { o: idFor('alice'), w: 'todo', u: idFor('bob') })}/`,
      `${WIDGETS}/s/${new Sealer(secret, hours(-13)).seal('shared', { o: idFor('alice'), w: 'todo', u: idFor('bob') })}/`,
      `${WIDGETS}/s/${new Sealer(secret).seal('public', { o: idFor('alice'), w: 'todo', u: idFor('bob') })}/`,
    ];
    for (const candidate of forbidden) {
      const res = await doc(candidate);
      expect(res.status, candidate).toBe(403);
      expect(await res.text()).not.toContain('todo v1');
    }
    expect((await doc(url.href)).status).toBe(200);
    expect((await doc(`${WIDGETS}/s/${new Sealer(secret, hours(-11)).seal('shared', { o: idFor('alice'), w: 'todo', u: idFor('bob') })}/`)).status).toBe(200);

    // Even a genuine address names one viewer, and that viewer's access is checked every time:
    // made for Carol, who is not on the list, or for a widget not shared, it opens nothing.
    for (const fields of [
      { o: idFor('alice'), w: 'todo', u: idFor('carol') },
      { o: idFor('alice'), w: 'notes', u: idFor('bob') },
      { o: idFor('alice'), w: 'todo', u: idFor('alice') },
      { o: idFor('bob'), w: 'todo', u: idFor('alice') },
    ]) {
      const res = await doc(`${WIDGETS}/s/${new Sealer(secret).seal('shared', fields)}/`);
      expect(res.status, JSON.stringify(fields)).toBe(404);
    }
  });

  describe('ends at once', () => {
    const endings: [string, (list: string) => Promise<unknown>][] = [
      ['when the member is removed', (list) => api('DELETE', `/api/lists/${list}/members/bob`, { as: 'alice' })],
      ['when the member leaves', (list) => api('DELETE', `/api/lists/${list}/members/bob`, { as: 'bob' })],
      ['when the list is deleted', (list) => api('DELETE', `/api/lists/${list}`, { as: 'alice' })],
      ['when the audience is changed', () => share('alice', 'todo', [])],
      [
        'when the widget is unpublished',
        () => {
          const files = boardFiles();
          delete files['widgets/todo/index.html'];
          delete files['widgets/todo/widget.json'];
          return upload('alice', 'published', files);
        },
      ],
    ];

    for (const [when, end] of endings) {
      it(when, async () => {
        const list = await familyWithBob();
        await upload('bob', 'draft', {
          'board.json': JSON.stringify({ title: 'Bob', pinned: [{ widget: '@alice/todo', x: 0, y: 0, w: 4, h: 3 }] }),
        });
        const events = listen('bob');
        await putData('alice', 'todo', { n: 1 });
        expect(events.filter((e) => e.event === 'shared-data')).toHaveLength(1);
        const url = (await sharedList('bob'))[0]!.url;
        expect((await doc(url)).status).toBe(200);
        expect((await api<BoardResponse>('GET', '/api/board', { as: 'bob' })).body.widgets['@alice/todo']).toBeDefined();

        events.length = 0;
        await end(list);
        expect(events.map((e) => e.event)).toContain('shared');
        events.length = 0;
        await putData('alice', 'todo', { n: 2 });
        expect(events).toEqual([]);
        expect(await sharedData('bob').then((r) => ({ status: r.status, text: r.text }))).toEqual(await notSharedAnswer());
        expect((await doc(url)).status).toBe(404);
        expect(await sharedList('bob')).toEqual([]);
        const board = (await api<BoardResponse>('GET', '/api/board', { as: 'bob' })).body;
        expect(board.widgets['@alice/todo']).toBeUndefined();
        expect(board.problems).toContainEqual({ level: 'warning', file: 'board.json', message: '@alice/todo is not shared with you', messageSaid: { code: 'problem.not_shared', values: { ref: '@alice/todo' } } });
      });
    }
  });
});

// ---------------------------------------------------------------------------------------------

describe('references on a board', () => {
  const pin = (widget: string, x: number) => ({ widget, x, y: 0, w: 2, h: 2 });

  it('show a shared widget, and warn about every other one', async () => {
    await upload('bob', 'published', boardFiles());
    await upload('bob', 'draft', {
      ...boardFiles(),
      'board.json': JSON.stringify({
        title: 'Bob',
        pinned: [pin('@alice/todo', 0), pin('@alice/notes', 2), pin('@carol/todo', 4), pin('@bob/todo', 6), pin('todo', 8)],
      }),
    });
    const now = await api('PUT', '/api/now', { as: 'bob', body: { entries: [{ widget: '@alice/todo', reason: 'Shopping today', until: '2099-01-01T00:00:00Z' }] } });
    expect(now.status).toBe(200);
    const before = (await api<BoardResponse>('GET', '/api/board', { as: 'bob' })).body;
    expect(Object.keys(before.widgets).sort()).toEqual(['notes', 'todo']);
    expect(before.board.pinned.map((p) => entryKey(p))).toEqual(['@alice/todo', '@alice/notes', '@carol/todo', '@bob/todo', 'todo']);
    expect(before.problems.filter((p) => p.file === 'board.json')).toEqual([
      // Each with its code, which the page says in the person's language.
      { level: 'warning', file: 'board.json', message: '@alice/todo is not shared with you', messageSaid: { code: 'problem.not_shared', values: { ref: '@alice/todo' } } },
      { level: 'warning', file: 'board.json', message: '@alice/notes is not shared with you', messageSaid: { code: 'problem.not_shared', values: { ref: '@alice/notes' } } },
      { level: 'warning', file: 'board.json', message: '@carol/todo is not shared with you', messageSaid: { code: 'problem.not_shared', values: { ref: '@carol/todo' } } },
      { level: 'warning', file: 'board.json', message: '@bob/todo is your own widget: write "todo" instead', messageSaid: { code: 'problem.own_ref', values: { ref: '@bob/todo', name: 'todo' } } },
    ]);

    await familyWithBob();
    const after = (await api<BoardResponse>('GET', '/api/board', { as: 'bob' })).body;
    const shared = after.widgets['@alice/todo'];
    expect(shared).toEqual({
      manifest: expect.objectContaining({ title: 'Todo' }),
      revision: expect.any(String),
      url: expect.stringMatching(/^http:\/\/localhost:4401\/s\/[A-Za-z0-9_-]+\/$/),
      shared: { owner: { handle: 'alice', name: 'Alice Example' }, via: ['list'], access: 'view' },
      news: { on: true },
    });
    expect(shared?.refresh).toBeUndefined();
    expect((await doc(shared!.url)).status).toBe(200);
    expect(after.problems.map((p) => p.message)).not.toContain('@alice/todo is not shared with you');
    // Bob's published board has no reference pinned yet; its Now zone is data, the same in both
    // views. The agent sees the draft's warnings in check.
    const published = (await api<BoardResponse>('GET', '/api/board?view=published', { as: 'bob' })).body;
    expect(published.board.pinned.map((p) => entryKey(p))).not.toContain('@alice/todo');
    expect(published.board.now.map((e) => e.widget)).toEqual(['@alice/todo']);
    expect((await api<BoardResponse>('GET', '/api/board?view=published', { as: 'bob' })).body.widgets['@alice/notes']).toBeUndefined();
    const check = (await api<CheckResponse>('GET', '/api/check', { token: 'bob' })).body;
    expect(check.problems).toContainEqual({ level: 'warning', file: 'board.json', message: '@carol/todo is not shared with you', messageSaid: { code: 'problem.not_shared', values: { ref: '@carol/todo' } } });
    // Alice's own board shows nothing of Bob's.
    expect(Object.keys((await api<BoardResponse>('GET', '/api/board', { as: 'alice' })).body.widgets).sort()).toEqual(['notes', 'todo']);
  });

  it('must be well formed', async () => {
    await upload('bob', 'draft', {
      'board.json': JSON.stringify({
        pinned: [pin('@Alice/todo', 0), pin('@alice', 2), pin('alice/todo', 4), pin('@alice/todo/x', 6), pin('@/todo', 8)],
      }),
    });
    const problems = (await api<BoardResponse>('GET', '/api/board', { as: 'bob' })).body.problems;
    for (const i of [0, 1, 2, 3, 4]) {
      expect(problems.some((p) => p.level === 'error' && p.message.startsWith(`pinned[${i}].widget must be a widget name`)), String(i)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------------------------

describe('events', () => {
  it('go to the users who have access at that moment, and to nobody else', async () => {
    const alice = listen('alice');
    const bob = listen('bob');
    const carol = listen('carol');
    const list = await createList('alice', 'Family');
    expect(alice.map((e) => e.event)).toEqual(['shares']);
    await addMember('alice', list, 'bob');
    // Being put on a list is a notice too.
    expect(bob.map((e) => e.event)).toEqual(['shares', 'shared', 'notices']);
    bob.length = 0;
    alice.length = 0;

    await share('alice', 'todo', [list]);
    expect(alice).toEqual([{ event: 'shares', data: {} }]);
    expect(bob).toEqual([{ event: 'shared', data: {} }, { event: 'notices', data: {} }]);
    expect(carol).toEqual([]);
    bob.length = 0;

    // Data: the owner hears `data`, viewers `shared-data`, nobody else anything.
    const { body: put } = await putData('alice', 'todo', { items: ['milk'] });
    expect(bob).toEqual([{ event: 'shared-data', data: { ref: '@alice/todo', data: { items: ['milk'] }, updatedAt: put.updatedAt, by: null } }]);
    expect(alice.at(-1)).toEqual({ event: 'data', data: { name: 'todo', data: { items: ['milk'] }, updatedAt: put.updatedAt, by: null } });
    await putData('alice', 'notes', { secret: true });
    expect(bob).toHaveLength(1);
    expect(carol).toEqual([]);
    bob.length = 0;

    // A new published document: `shared-widget`. A draft change: nothing for viewers.
    await upload('alice', 'draft', boardFiles({ 'widgets/todo/index.html': '<p>todo v2</p>' }));
    expect(bob).toEqual([]);
    await upload('alice', 'published', boardFiles({ 'widgets/todo/index.html': '<p>todo v2</p>' }));
    const revision = (await sharedList('bob'))[0]!.revision;
    expect(bob).toEqual([{ event: 'shared-widget', data: { ref: '@alice/todo', revision } }]);
    bob.length = 0;
    // A changed manifest: the list and the board change, so `shared`.
    await upload('alice', 'published', boardFiles({ 'widgets/todo/index.html': '<p>todo v2</p>', 'widgets/todo/widget.json': '{"title":"Shopping"}' }));
    expect(bob).toEqual([{ event: 'shared', data: {} }, { event: 'notices', data: {} }]);
    expect(carol).toEqual([]);
  });

  it('reach every signed-in user with an open stream for a widget shared with everyone', async () => {
    const bob = listen('bob');
    const carol = listen('carol');
    await share('alice', 'notes', [], true);
    expect(bob).toEqual([{ event: 'shared', data: {} }, { event: 'notices', data: {} }]);
    expect(carol).toEqual([{ event: 'shared', data: {} }, { event: 'notices', data: {} }]);
    await putData('alice', 'notes', { n: 1 });
    expect(carol.at(-1)).toMatchObject({ event: 'shared-data', data: { ref: '@alice/notes', data: { n: 1 } } });
    await share('alice', 'notes', [], false);
    carol.length = 0;
    await putData('alice', 'notes', { n: 2 });
    expect(carol).toEqual([]);
  });

  it('arrive on the session\'s event stream', async () => {
    await familyWithBob();
    const controller = new AbortController();
    const res = await hub.shellApp.request(`${BASE}/api/events`, { headers: { cookie: cookies.get('bob')! }, signal: controller.signal });
    const stream = await readEvents(res, controller);
    streams.push(stream);
    await putData('alice', 'todo', { via: 'stream' });
    expect((await stream.waitFor((e) => e.event === 'shared-data')).data).toMatchObject({ ref: '@alice/todo', data: { via: 'stream' } });
    await share('alice', 'todo', []);
    await stream.waitFor((e) => e.event === 'shared');
  });

  it('about a renamed list reach its owner alone: its members never learn its name, or that it changed', async () => {
    const list = await familyWithBob();
    const bob = listen('bob');
    const alice = listen('alice');
    await api('PATCH', `/api/lists/${list}`, { as: 'alice', body: { name: 'Family and friends' } });
    expect(alice.map((e) => e.event)).toEqual(['shares']);
    expect(bob).toEqual([]);
    expect((await sharedList('bob'))[0]?.via).toEqual(['list']);
  });
});

// ---------------------------------------------------------------------------------------------

describe('public links', () => {
  async function publish(widget = 'todo'): Promise<string> {
    const { body } = await api<{ url: string }>('POST', `/api/shares/${widget}/public-link`, { as: 'alice' });
    return body.url.split('/p/')[1]!;
  }

  let clients = 0;
  /** A public page's event stream, from a client address of its own unless one is given. */
  async function publicStream(token: string, socket = `198.51.100.${++clients}`): Promise<EventStream> {
    const controller = new AbortController();
    const res = await request('GET', `/api/public/${token}/events`, { signal: controller.signal, socket });
    const stream = await readEvents(res, controller);
    streams.push(stream);
    return stream;
  }

  it('show one widget without a login, without the owner\'s handle, marked as not to be indexed', async () => {
    await putData('alice', 'todo', { items: ['milk'] });
    const token = await publish();
    const res = await request('GET', `/api/public/${token}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const text = await res.text();
    const body = JSON.parse(text) as PublicResponse;
    expect(body).toEqual({
      appName: 'Tilee',
      owner: { name: 'Alice Example' },
      manifest: expect.objectContaining({ title: 'Todo' }),
      revision: expect.any(String),
      url: expect.stringMatching(/^http:\/\/localhost:4401\/p\/[A-Za-z0-9_-]+\/$/),
      theme: expect.objectContaining({ mode: 'dark' }),
      data: { items: ['milk'] },
      updatedAt: expect.any(String),
      by: null,
    });
    expect(text).not.toContain('alice');

    const page = await doc(body.url);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('todo v1');
    expect(html).not.toContain('alice');
    expect(html).toContain('"mode":"dark"');

    for (const bad of ['x'.repeat(43), 'short', `${token}x`]) {
      const missing = await request('GET', `/api/public/${bad}`);
      expect(missing.status).toBe(404);
      expect(missing.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    }
    // The page itself (here without a built shell) carries the header too.
    const shellPage = await request('GET', `/p/${token}`);
    expect(shellPage.headers.get('x-robots-tag')).toBe('noindex, nofollow');
  });

  it('follow the widget live, and stop working the moment the link is revoked', async () => {
    const token = await publish();
    const probe = new AbortController();
    const head = await hub.shellApp.request(`${BASE}/api/public/${token}/events`, { signal: probe.signal });
    expect(head.headers.get('content-type')).toMatch(/^text\/event-stream/);
    expect(head.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    probe.abort();
    const stream = await publicStream(token);
    const { body: put } = await putData('alice', 'todo', { items: ['eggs'] });
    expect((await stream.waitFor((e) => e.event === 'data')).data).toEqual({ data: { items: ['eggs'] }, updatedAt: put.updatedAt, by: null });
    await upload('alice', 'published', boardFiles({ 'widgets/todo/index.html': '<p>todo v2</p>' }));
    const widget = await stream.waitFor((e) => e.event === 'widget');
    expect(widget.data).toEqual({ revision: (await api<PublicResponse>('GET', `/api/public/${token}`)).body.revision });
    // Nothing about other widgets.
    await putData('alice', 'notes', { secret: true });
    const url = (await api<PublicResponse>('GET', `/api/public/${token}`)).body.url;

    await api('DELETE', '/api/shares/todo/public-link', { as: 'alice' });
    await stream.ended;
    expect(stream.events.map((e) => e.event)).toEqual(['data', 'widget']);
    expect((await request('GET', `/api/public/${token}`)).status).toBe(404);
    expect((await request('GET', `/api/public/${token}/events`)).status).toBe(404);
    expect((await doc(url)).status).toBe(404);
  });

  it('end with the widget leaving the published snapshot, and when replaced', async () => {
    const first = await publish();
    const firstStream = await publicStream(first);
    const second = await publish();
    await firstStream.ended;
    expect((await request('GET', `/api/public/${first}`)).status).toBe(404);
    const secondStream = await publicStream(second);
    const files = boardFiles();
    delete files['widgets/todo/index.html'];
    delete files['widgets/todo/widget.json'];
    await upload('alice', 'published', files);
    await secondStream.ended;
    expect((await request('GET', `/api/public/${second}`)).status).toBe(404);
  });

  it('allow 20 open streams per link', async () => {
    const token = await publish();
    for (let i = 0; i < 20; i++) await publicStream(token);
    const refused = await request('GET', `/api/public/${token}/events`, { socket: '203.0.113.1' });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ error: { code: 'too_many_streams' } });
    streams.pop()?.close();
    await waitFor(() => (server().publicBus.count() < 20 ? true : undefined));
    await publicStream(token);
  });

  it('allow 3 open streams per link and client address', async () => {
    const token = await publish();
    const other = await publish('notes');
    for (let i = 0; i < 3; i++) await publicStream(token, '192.0.2.10');
    const refused = await request('GET', `/api/public/${token}/events`, { socket: '192.0.2.10' });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ error: { code: 'too_many_streams' } });
    // The same client may open another link, and another client the same link.
    await publicStream(other, '192.0.2.10');
    await publicStream(token, '192.0.2.11');
    // A closed stream frees its place.
    streams[0]?.close();
    await waitFor(() => (server().publicBus.count() <= 4 ? true : undefined));
    await publicStream(token, '192.0.2.10');
  });

  it('are limited to 120 requests per minute per client address', async () => {
    await hub.close();
    hub = createHub({ ...serverConfig(dataDir), trustedProxies: ['10.1.0.1'] });
    // Through the trusted proxy, the address it names is counted.
    const from = (address: string) => ({ socket: '10.1.0.1', headers: { 'x-forwarded-for': address } });
    const token = await publish();
    for (let i = 0; i < 120; i++) {
      const res = await request('GET', i % 2 ? `/api/public/${token}` : `/p/${token}`, from('198.51.100.1'));
      expect(res.status, String(i)).not.toBe(429);
    }
    const limited = await request('GET', `/api/public/${token}`, from('198.51.100.1'));
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    expect(limited.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect((await request('GET', `/p/${token}`, from('198.51.100.1'))).status).toBe(429);
    expect((await request('GET', `/api/public/${token}`, from('198.51.100.2'))).status).toBe(200);
    // Signed-in paths are not affected.
    expect((await api('GET', '/api/lists', { as: 'alice', ...from('198.51.100.1') })).status).toBe(200);
    // A client that connects directly and claims another address is counted under its own.
    for (let i = 0; i < 120; i++) {
      await request('GET', `/api/public/${token}`, { socket: '192.0.2.50', headers: { 'x-forwarded-for': `198.51.100.${i}` } });
    }
    expect((await request('GET', `/api/public/${token}`, { socket: '192.0.2.50', headers: { 'x-forwarded-for': '198.51.100.200' } })).status).toBe(429);
  });

  it('do not exist in local mode', async () => {
    const local = createHub({ ...serverConfig(dataDir), mode: 'local', workspaces: { local: dataDir } });
    expect((await local.shellApp.request(`${BASE}/api/public/${'x'.repeat(43)}`)).status).toBe(404);
    expect((await local.shellApp.request(`${BASE}/api/shared`)).status).toBe(404);
    expect((await local.widgetApp.request(`${WIDGETS}/s/${'x'.repeat(60)}/`)).status).toBe(404);
    await local.close();
  });
});

// ---------------------------------------------------------------------------------------------

describe('edge cases', () => {
  const createLink = async (widget = 'todo') =>
    (await api<{ url: string }>('POST', `/api/shares/${widget}/public-link`, { as: 'alice' })).body.url.split('/p/')[1]!;

  it('a commit that breaks a shared widget ends its shares, so a different widget of that name later inherits nothing', async () => {
    const family = await familyWithBob();
    const token = await createLink();
    // The commit keeps widget.json but drops the document: the widget cannot be shown.
    const broken = boardFiles();
    delete broken['widgets/todo/index.html'];
    await upload('alice', 'published', broken);
    expect((await api<SharesResponse>('GET', '/api/shares', { as: 'alice' })).body.widgets).toEqual({});
    // Later the agent commits something else entirely under the same name.
    await upload('alice', 'published', boardFiles({ 'widgets/todo/index.html': '<p>diary</p>', 'widgets/todo/widget.json': '{"title":"Diary"}' }));
    expect(await sharedList('bob')).toEqual([]);
    expect((await sharedData('bob')).status).toBe(404);
    expect((await api('GET', `/api/public/${token}`)).status).toBe(404);
    // Sharing it again is the owner's decision.
    expect((await share('alice', 'todo', [family])).status).toBe(200);
    expect((await sharedList('bob')).map((w) => w.manifest.title)).toEqual(['Diary']);
  });

  it('a manifest reaches viewers and public pages without the refresh command', async () => {
    await upload('alice', 'published', boardFiles({
      'widgets/todo/widget.json': JSON.stringify({ title: 'Todo', description: 'Things', refresh: { command: './refresh.mjs --api-key sk-SECRET', every: '15m' } }),
    }));
    await familyWithBob();
    const token = await createLink();
    await upload('bob', 'draft', { 'board.json': JSON.stringify({ pinned: [{ widget: '@alice/todo', x: 0, y: 0, w: 4, h: 3 }] }) });
    const answers = [
      (await api('GET', '/api/shared', { as: 'bob' })).text,
      (await api('GET', '/api/workspace/shared-with-me', { token: 'bob' })).text,
      (await api('GET', '/api/board', { as: 'bob' })).text,
      (await api('GET', `/api/public/${token}`)).text,
    ];
    for (const text of answers) {
      expect(text).toContain('"description":"Things"');
      expect(text).not.toContain('sk-SECRET');
      expect(text).not.toContain('refresh');
    }
    // The owner still sees it on her own board.
    expect((await api('GET', '/api/board?view=published', { as: 'alice' })).text).toContain('sk-SECRET');
  });

  it('HEAD on an event stream opens no stream, so it can neither use up the limit nor leak', async () => {
    const token = await createLink();
    for (let i = 0; i < 25; i++) {
      const res = await request('HEAD', `/api/public/${token}/events`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/);
    }
    expect(server().publicBus.count()).toBe(0);
    expect((await request('HEAD', '/api/events', { as: 'bob' })).status).toBe(200);
    expect(hub.context.bus.count(idFor('bob'))).toBe(0);
    expect((await request('HEAD', '/api/workspace/triggers', { token: 'alice' })).status).toBe(200);
    expect(server().triggers.isOnline(idFor('alice'))).toBe(false);
    expect((await request('HEAD', `/api/public/${'x'.repeat(43)}/events`)).status).toBe(404);
  });

  it('the public document on the widget origin is marked not to be indexed, and limited like the page', async () => {
    const token = await createLink();
    const url = (await api<PublicResponse>('GET', `/api/public/${token}`)).body.url;
    const from = (address: string) => hub.widgetApp.request(url, {}, fromSocket(address));
    const first = await from('198.51.100.7');
    expect(first.status).toBe(200);
    expect(first.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    for (let i = 1; i < 120; i++) expect((await from('198.51.100.7')).status).toBe(200);
    const limited = await from('198.51.100.7');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect((await from('198.51.100.8')).status).toBe(200);
  });
});
