// A tile shared with one person, by their exact handle and without a list: each right, what the person
// sees and writes, a person who was removed, one who left, and one who only guesses handles. Also that
// the name of a private list never reaches the people on it, and that a share that ended still has the
// tile's title. What the page does with it is in e2e/tests/share-person.spec.ts.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hub } from '../src/hub.ts';
import { createHub } from './test-hub.ts';
import type { Audience, BoardResponse, HubEvent, ListsResponse, NoticesResponse, PeopleState, SharedResponse, SharesResponse } from '../src/shared/types.ts';
import { boardFiles, createInvite, idFor, removeTempDirs, serverConfig, tempDir } from './helpers.ts';

const BASE = 'http://localhost:4400';

let hub: Hub;
const cookies = new Map<string, string>();
const tokens = new Map<string, string>();
const server = () => hub.context.server!;

function addUser(handle: string): void {
  const accounts = server().accounts;
  const result = accounts.acceptInvite(createInvite(accounts, null), { handle, name: `${handle[0]!.toUpperCase()}${handle.slice(1)} Example`, password: 'not used here' });
  if (!result.ok) throw new Error(`could not create ${handle}`);
  cookies.set(handle, `board_session=${accounts.createSession(idFor(handle))}`);
  tokens.set(handle, accounts.createWorkspaceToken(idFor(handle)));
}

interface Answer<T> {
  status: number;
  body: T;
  text: string;
  headers: Headers;
}

async function api<T = any>(method: string, urlPath: string, init: { as?: string; token?: string; body?: unknown } = {}): Promise<Answer<T>> {
  const headers: Record<string, string> = {};
  if (init.as) headers.cookie = cookies.get(init.as)!;
  if (init.token) headers.authorization = `Bearer ${tokens.get(init.token)!}`;
  if (method !== 'GET') headers.origin = BASE;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  const res = await hub.shellApp.request(`${BASE}${urlPath}`, { method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  const text = await res.text();
  return { status: res.status, body: (text.startsWith('{') ? JSON.parse(text) : text) as T, text, headers: res.headers };
}

async function upload(handle: string, files: Record<string, string>): Promise<void> {
  for (const kind of ['published', 'draft']) {
    const res = await api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files } });
    expect(res.status, res.text).toBe(200);
  }
}

const TODO = { version: 1, title: 'To-do', de: { title: 'Aufgaben' } };
const aliceFiles = (more: Record<string, string> = {}) => boardFiles({ 'widgets/todo/widget.json': JSON.stringify(TODO), ...more });
const boardWith = (...refs: string[]) =>
  boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'Board', pinned: refs.map((widget, i) => ({ widget, x: i * 4, y: 0, w: 4, h: 3 })) }) });

beforeEach(async () => {
  hub = createHub(serverConfig(await tempDir('hub-person-')));
  cookies.clear();
  tokens.clear();
  for (const handle of ['alice', 'bob', 'carol']) addUser(handle);
  await upload('alice', aliceFiles());
  expect((await api('PUT', '/api/data/todo', { as: 'alice', body: { items: ['milk'] } })).status).toBe(200);
});
afterEach(async () => {
  await hub.close();
});
afterAll(removeTempDirs);

const give = (person: string, access: 'view' | 'edit' = 'view', widget = 'todo', as = 'alice') => api<Audience>('PUT', `/api/shares/${widget}/people/${person}`, { as, body: { access } });
const stop = (person: string, widget = 'todo', as = 'alice') => api<Audience>('DELETE', `/api/shares/${widget}/people/${person}`, { as });
const read = (as: string, widget = 'todo') => api('GET', `/api/shared/alice/${widget}/data`, { as });
const write = (as: string, data: unknown, widget = 'todo') => api('PUT', `/api/shared/alice/${widget}/data`, { as, body: data });
const sharedWith = async (as: string) => (await api<SharedResponse>('GET', '/api/shared', { as })).body.widgets;
const board = async (as: string) => (await api<BoardResponse>('GET', '/api/board', { as })).body;
const notices = async (as: string) => (await api<NoticesResponse>('GET', '/api/notices', { as })).body.notices;
const setAudience = (body: Record<string, unknown>, widget = 'todo') => api<Audience>('PUT', `/api/shares/${widget}`, { as: 'alice', body: { lists: [], instance: false, ...body } });
async function list(name: string, ...members: string[]): Promise<string> {
  const made = await api<{ id: string }>('POST', '/api/lists', { as: 'alice', body: { name } });
  expect(made.status, made.text).toBe(201);
  for (const member of members) expect((await api('PUT', `/api/lists/${made.body.id}/members/${member}`, { as: 'alice' })).status).toBe(200);
  return made.body.id;
}
function listen(handle: string): HubEvent[] {
  const events: HubEvent[] = [];
  hub.context.bus.subscribe(idFor(handle), (event) => events.push(event));
  return events;
}
/** What the data path answers about a tile that is not there at all. */
const nothingThere = async (as: string) => {
  const { status, text } = await read(as, 'ghost');
  return { status, text };
};

describe('each right', () => {
  it('"can look": the person sees the tile and its data live, writes nothing, and nobody else sees anything', async () => {
    const res = await give('bob');
    expect(res.status, res.text).toBe(200);
    expect(res.body.persons).toEqual([{ handle: 'bob', name: 'Bob Example', access: 'view' }]);
    expect(res.body).toMatchObject({ lists: [], instance: false, public: null });
    expect((await sharedWith('bob')).map((w) => [w.ref, w.via, w.access])).toEqual([['@alice/todo', ['person'], 'view']]);
    expect((await read('bob')).body).toMatchObject({ data: { items: ['milk'] } });
    const events = listen('bob');
    const before = (await api('GET', '/api/data/todo', { as: 'alice' })).body;
    expect((await write('bob', { items: [] })).status).toBe(403);
    expect((await api('GET', '/api/data/todo', { as: 'alice' })).body).toEqual(before);
    expect((await api('PUT', '/api/data/todo', { as: 'alice', body: { items: ['milk', 'tea'] } })).status).toBe(200);
    expect(events.map((e) => e.event)).toContain('shared-data');
    // The one tile, not the board: another tile of hers is not there for him, nor this one for carol.
    const { status, text } = await read('bob', 'notes');
    expect({ status, text }).toEqual({ status: 404, text: (await nothingThere('bob')).text });
    expect(await sharedWith('carol')).toEqual([]);
    const carol = await read('carol');
    expect({ status: carol.status, text: carol.text }).toEqual(await nothingThere('carol'));
  });

  it('"can tick and add": the person changes the data, by their name, and never the tile, its page or whom it is shared with', async () => {
    expect((await give('bob', 'edit')).body.persons).toEqual([{ handle: 'bob', name: 'Bob Example', access: 'edit' }]);
    expect((await write('bob', { items: ['bread'] })).status).toBe(200);
    expect((await api('GET', '/api/data/todo', { as: 'alice' })).body).toMatchObject({ data: { items: ['bread'] }, by: { id: 'bob' } });
    const audience = (await api<SharesResponse>('GET', '/api/shares', { as: 'alice' })).body.widgets;
    // His own requests name his own tiles; none reaches hers.
    expect((await give('carol', 'edit', 'todo', 'bob')).body).toMatchObject({ error: { code: 'not_published' } });
    expect((await stop('bob', 'todo', 'bob')).status).toBe(200);
    expect((await api('POST', '/api/shares/todo/public-link', { as: 'bob' })).status).toBe(409);
    expect((await api<SharesResponse>('GET', '/api/shares', { as: 'alice' })).body.widgets).toEqual(audience);
  });

  it('a right is changed in place, at once in both directions; the strongest way in counts, and others keep theirs', async () => {
    await give('bob');
    await give('carol', 'edit');
    const events = listen('bob');
    expect((await give('bob', 'edit')).body.persons?.map((p) => [p.handle, p.access])).toEqual([['bob', 'edit'], ['carol', 'edit']]);
    expect(events.map((e) => e.event)).toContain('shared');
    expect((await write('bob', { items: ['a'] })).status).toBe(200);
    expect((await give('bob', 'view')).status).toBe(200);
    expect((await write('bob', { items: ['b'] })).status).toBe(403);
    // Also on a list that may edit: he may, as its member.
    const family = await list('Family', 'bob');
    expect((await setAudience({ lists: [{ id: family, access: 'edit' }] })).body.persons?.map((p) => p.handle)).toEqual(['bob', 'carol']);
    expect((await sharedWith('bob'))[0]).toMatchObject({ via: ['person', 'list'], access: 'edit' });
    expect((await write('bob', { items: ['c'] })).status).toBe(200);
    // Taking one way away leaves the other.
    expect((await stop('bob')).status).toBe(200);
    expect((await sharedWith('bob'))[0]).toMatchObject({ via: ['list'], access: 'edit' });
  });

  it('only the owner\'s session changes it: no workspace token, no site, not a tile that is not published', async () => {
    expect((await api('PUT', '/api/shares/todo/people/bob', { token: 'alice', body: { access: 'view' } })).status).toBe(403);
    expect((await api('DELETE', '/api/shares/todo/people/bob', { token: 'alice' })).status).toBe(403);
    await give('bob');
    expect((await api('DELETE', '/api/shared/alice', { token: 'bob' })).status).toBe(403);
    expect((await sharedWith('bob'))).toHaveLength(1);
    expect((await give('bob', 'view', 'ghost')).body).toMatchObject({ error: { code: 'not_published' } });
    expect((await api('PUT', '/api/shares/todo/people/bob', { as: 'alice', body: { access: 'own' } })).status).toBe(400);
    expect((await api('PUT', '/api/shares/todo/people/bob', { as: 'alice', body: { access: 'view', page: true } })).status).toBe(400);
    expect((await give('alice')).body).toMatchObject({ error: { code: 'own_tile' } });
  });

  it('several tiles at once get the same people, all or none', async () => {
    const both = (persons: unknown) => api('POST', '/api/shares', { as: 'alice', body: { widgets: ['todo', 'notes'], lists: [], instance: false, persons } });
    expect((await both([{ handle: 'bob', access: 'view' }, { handle: 'nobody', access: 'view' }])).body).toMatchObject({ error: { code: 'unknown_user' } });
    expect(await sharedWith('bob')).toEqual([]);
    const res = await both([{ handle: 'Bob', access: 'edit' }]);
    expect(res.status, res.text).toBe(200);
    expect((await sharedWith('bob')).map((w) => [w.ref, w.access])).toEqual([['@alice/notes', 'edit'], ['@alice/todo', 'edit']]);
  });

  it('a full address names the person as their handle does; one on another server is told apart and is no guess', async () => {
    for (const typed of ['bob@localhost:4400', '@Bob@LOCALHOST:4400', '@bob']) {
      expect((await give(encodeURIComponent(typed))).body.persons, typed).toEqual([{ handle: 'bob', name: 'Bob Example', access: 'view' }]);
      await stop('bob');
    }
    const list = await api('POST', '/api/lists', { as: 'alice', body: { name: 'Family' } });
    expect((await api('PUT', `/api/lists/${list.body.id}/members/${encodeURIComponent('carol@localhost:4400')}`, { as: 'alice' })).status).toBe(200);
    expect((await api('POST', '/api/shares', { as: 'alice', body: { widgets: ['todo'], lists: [], instance: false, persons: [{ handle: 'bob', access: 'view' }, { handle: 'bob@localhost:4400', access: 'edit' }] } })).body.widgets.todo.persons).toEqual([
      { handle: 'bob', name: 'Bob Example', access: 'edit' },
    ]);
    const elsewhere = encodeURIComponent('bob@example.org');
    for (let i = 0; i < 40; i++) expect((await give(elsewhere)).body).toMatchObject({ error: { code: 'other_server' } });
    expect((await api('PUT', `/api/lists/${list.body.id}/members/${elsewhere}`, { as: 'alice' })).body).toMatchObject({ error: { code: 'other_server' } });
    expect((await give('nobody')).body).toMatchObject({ error: { code: 'unknown_user' } });
    expect((await give(encodeURIComponent('nobody@localhost:4400'))).body).toMatchObject({ error: { code: 'unknown_user', message: 'there is no user "nobody"' } });
  });

  it('the agent of the owner is told how many people, never who', async () => {
    await give('bob');
    await give('carol', 'edit');
    const res = await api('GET', '/api/workspace/shares', { token: 'alice' });
    expect(res.body.widgets.todo).toMatchObject({ lists: ['2 people by name'], edit: ['1 person by name'] });
    expect(res.text).not.toMatch(/bob|carol/i);
  });
});

describe('a person who was removed', () => {
  it('sees and writes nothing more at once, hears nothing more, and gets the answer of a tile that is not there', async () => {
    await give('bob', 'edit');
    await upload('bob', boardWith('@alice/todo'));
    expect((await write('bob', { items: ['his'] })).status).toBe(200);
    const frame = (await board('bob')).widgets['@alice/todo'];
    expect(frame).toBeDefined();
    const res = await stop('bob');
    expect(res.status).toBe(200);
    expect(res.body.persons).toBeUndefined();
    const events = listen('bob');
    const nothing = await nothingThere('bob');
    for (const answer of [await read('bob'), await write('bob', { items: [] })]) expect({ status: answer.status, text: answer.text }).toEqual(nothing);
    expect(await sharedWith('bob')).toEqual([]);
    expect((await board('bob')).widgets['@alice/todo']).toBeUndefined();
    expect((await api('PUT', '/api/data/todo', { as: 'alice', body: { items: ['secret'] } })).status).toBe(200);
    await upload('alice', aliceFiles({ 'widgets/todo/index.html': '<!doctype html><p>v2</p>' }));
    expect(events.filter((e) => e.event.startsWith('shared-'))).toEqual([]);
    expect((await notices('bob')).filter((n) => n.kind === 'share' || n.kind === 'shares')).toEqual([]);
  });

  it('is told on their board who stopped, by the title it last showed them, and nothing that happened since', async () => {
    await give('bob');
    await upload('bob', boardWith('@alice/todo'));
    expect((await board('bob')).ended).toBeUndefined();
    await stop('bob');
    const ended = { '@alice/todo': { owner: { handle: 'alice', name: 'Alice Example' }, title: { title: 'To-do', de: { title: 'Aufgaben' } } } };
    expect((await board('bob')).ended).toEqual(ended);
    // Renamed after it ended: he does not learn the new title.
    await upload('alice', aliceFiles({ 'widgets/todo/widget.json': JSON.stringify({ version: 1, title: 'Surprise for Bob' }) }));
    const later = await api<BoardResponse>('GET', '/api/board', { as: 'bob' });
    expect(later.body.ended).toEqual(ended);
    expect(later.text).not.toContain('Surprise');
    // Off his board, the title goes too; back on it, there is none.
    await upload('bob', boardWith());
    expect((await board('bob')).ended).toBeUndefined();
    await upload('bob', boardWith('@alice/todo'));
    expect((await board('bob')).ended).toBeUndefined();
    // Shared again, everything is back.
    await give('bob');
    expect((await board('bob')).widgets['@alice/todo']).toBeDefined();
    expect((await board('bob')).ended).toBeUndefined();
  });

  it('reads the same whatever ended it: the share, the tile, or the owner\'s account being suspended', async () => {
    await give('bob');
    await upload('bob', boardWith('@alice/todo'));
    await board('bob');
    await stop('bob');
    const stopped = await board('bob');
    await give('bob');
    await board('bob');
    server().accounts.setSuspended(idFor('alice'), true);
    const suspended = await board('bob');
    expect(suspended.ended).toEqual(stopped.ended);
    expect(suspended.problems).toEqual(stopped.problems);
    server().accounts.setSuspended(idFor('alice'), false);
    const files = aliceFiles();
    delete files['widgets/todo/index.html'];
    delete files['widgets/todo/widget.json'];
    await upload('alice', { ...files, 'board.json': JSON.stringify({ version: 1, title: 'Board', pinned: [] }) });
    expect((await board('bob')).ended).toEqual(stopped.ended);
    // The tile left the owner's board, so the share is over: the same name made again is not shared.
    await upload('alice', aliceFiles());
    expect(await sharedWith('bob')).toEqual([]);
  });

  it('a reference that was never shared says nothing: whether such a tile or account exists cannot be told', async () => {
    await upload('bob', boardWith('@alice/todo', '@alice/ghost', '@nobody/todo'));
    const mine = await board('bob');
    expect(mine.ended).toBeUndefined();
    const said = mine.problems.map((p) => p.message.replace(/@\S+/, 'REF'));
    expect(new Set(said).size).toBe(1);
  });
});

describe('a person who leaves by themself', () => {
  it('ends what this owner shares with them one by one, and only that; the owner\'s log says who left, and the board does not say that the owner stopped', async () => {
    await give('bob');
    await give('bob', 'view', 'notes');
    await give('carol');
    const family = await list('Family', 'bob');
    await setAudience({ lists: [{ id: family, access: 'view' }] }, 'notes');
    await upload('bob', boardWith('@alice/todo'));
    await board('bob');
    const owner = { handle: 'alice', name: 'Alice Example' };
    expect((await api<ListsResponse>('GET', '/api/lists', { as: 'bob' })).body.memberOf).toEqual([
      { id: null, owner, tiles: [{ ref: '@alice/notes', title: 'Notes' }, { ref: '@alice/todo', title: 'To-do' }] },
      { id: family, owner, tiles: [{ ref: '@alice/notes', title: 'Notes' }] },
    ]);
    const left = await api('DELETE', '/api/shared/alice', { as: 'bob' });
    expect(left.body).toEqual({ ok: true });
    expect((await sharedWith('bob')).map((w) => [w.ref, w.via])).toEqual([['@alice/notes', ['list']]]);
    expect(await sharedWith('carol')).toHaveLength(1);
    expect((await board('bob')).ended).toBeUndefined();
    const log = (await api('GET', '/api/shares/log', { as: 'alice' })).text;
    expect(log).toContain('Bob Example (@bob) no longer wants to see what you share');
    // The same answer for someone who shares nothing with him, and for nobody.
    for (const other of ['carol', 'nobody', 'alice']) {
      const res = await api('DELETE', `/api/shared/${other}`, { as: 'bob' });
      expect({ status: res.status, text: res.text }).toEqual({ status: left.status, text: left.text });
    }
  });
});

describe('a person who only guesses handles', () => {
  it('gets for a handle nobody has exactly what the lists page answers, and never a name, a suggestion or how close it was', async () => {
    const family = await list('Family');
    for (const guess of ['bo', 'bobb', 'bob-example', 'nobody', 'Bob Example']) {
      const here = await give(encodeURIComponent(guess));
      const there = await api('PUT', `/api/lists/${family}/members/${encodeURIComponent(guess)}`, { as: 'alice' });
      expect({ status: here.status, text: here.text }, guess).toEqual({ status: there.status, text: there.text });
      expect(here.status).toBe(404);
      expect(here.text).not.toContain('Example"');
    }
    expect((await api<SharesResponse>('GET', '/api/shares', { as: 'alice' })).body.widgets).toEqual({});
    // Stopping answers the same for a person it is not shared with and for a handle nobody has.
    expect((await stop('carol')).text).toBe((await stop('nobody')).text);
  });

  it('after 30 handles nobody has, on any of the ways, no new one is looked up for up to an hour, so that a hit and a miss read the same; the people already known still work', async () => {
    await give('bob');
    const family = await list('Family');
    for (let i = 0; i < 30; i += 1) {
      const way = i % 3;
      const guess = `guess${i}`;
      const res =
        way === 0
          ? await give(guess)
          : way === 1
            ? await api('PUT', `/api/lists/${family}/members/${guess}`, { as: 'alice' })
            : await api('POST', '/api/shares', { as: 'alice', body: { widgets: ['todo'], lists: [], instance: false, persons: [{ handle: guess, access: 'view' }] } });
      expect(res.status, res.text).toBe(404);
    }
    const hit = await give('carol');
    const miss = await give('nobody');
    expect(hit.status).toBe(429);
    expect({ status: hit.status, text: hit.text }).toEqual({ status: miss.status, text: miss.text });
    expect(Number(hit.headers.get('retry-after'))).toBeGreaterThan(3000);
    expect(Number(hit.headers.get('retry-after'))).toBeLessThanOrEqual(3600);
    expect((await api('PUT', `/api/lists/${family}/members/carol`, { as: 'alice' })).status).toBe(429);
    expect((await api('POST', '/api/shares', { as: 'alice', body: { widgets: ['notes'], lists: [], instance: false, persons: [{ handle: 'carol', access: 'view' }] } })).status).toBe(429);
    expect(await sharedWith('carol')).toEqual([]);
    // Bob is known: his right changes, and he can be put on a list. Another account is not held back.
    expect((await give('bob', 'edit')).status).toBe(200);
    expect((await api('PUT', `/api/lists/${family}/members/bob`, { as: 'alice' })).status).toBe(200);
    await upload('bob', boardFiles());
    expect((await give('carol', 'view', 'todo', 'bob')).status).toBe(200);
  });
});

describe('the name of a private list', () => {
  it('reaches nobody on it, in any answer or event, whatever is shared, renamed or ended', async () => {
    const events = listen('bob');
    const secret = await list('People I owe money', 'bob', 'carol');
    await setAudience({ lists: [{ id: secret, access: 'edit' }] });
    await upload('bob', boardWith('@alice/todo'));
    const everything = async () => {
      const seen: string[] = [];
      for (const path of ['/api/board', '/api/board?view=draft', '/api/shared', '/api/lists', '/api/notices', '/api/shares', '/api/shared/alice/todo/data']) seen.push((await api('GET', path, { as: 'bob' })).text);
      seen.push((await api('GET', '/api/workspace/shared-with-me', { token: 'bob' })).text, JSON.stringify(events));
      return seen.join('\n');
    };
    expect(await everything()).toContain('@alice/todo');
    expect(await everything()).not.toContain('owe money');
    expect((await api('PATCH', `/api/lists/${secret}`, { as: 'alice', body: { name: 'People who owe money' } })).status).toBe(200);
    expect(await everything()).not.toContain('owe money');
    expect((await api('DELETE', `/api/lists/${secret}`, { as: 'alice' })).status).toBe(200);
    expect(await everything()).not.toContain('owe money');
    expect((await api('PUT', `/api/lists/${secret}/members/bob`, { as: 'bob' })).status).toBe(404);
  });

  it('the notice says who shares which tile, once for a person who is named and on a list', async () => {
    const secret = await list('People I owe money', 'bob');
    await setAudience({ lists: [{ id: secret, access: 'view' }] });
    await give('bob');
    expect(await notices('bob')).toMatchObject([{ kind: 'share', ref: '@alice/todo', owner: { handle: 'alice', name: 'Alice Example' } }]);
    await setAudience({});
    expect(await notices('bob')).toHaveLength(1);
    await stop('bob');
    expect(await notices('bob')).toEqual([]);
  });
});

describe('a tile that knows its people', () => {
  it('is switched on for people named one by one, counts each once, and forgets who was removed', async () => {
    await upload('alice', aliceFiles({ 'widgets/todo/widget.json': JSON.stringify({ ...TODO, people: true }), 'widgets/todo/index.html': '<!doctype html><p id="v"></p><script>board.onPeople(() => {});</script>' }));
    expect((await setAudience({ people: true })).body).toMatchObject({ error: { code: 'people_need_list' } });
    await give('bob');
    const on = await setAudience({ people: true });
    expect(on.status, on.text).toBe(200);
    expect(on.body.people).toBe(true);
    expect((await api('PUT', '/api/people/alice/todo/answer', { as: 'bob', body: { answer: 'yes' } })).status).toBe(200);
    expect((await api<PeopleState>('GET', '/api/people/alice/todo', { as: 'alice' })).text).toContain('Bob Example');
    expect((await api('PUT', '/api/people/alice/todo/answer', { as: 'carol', body: { answer: 'yes' } })).status).toBe(404);
    // Removed: his answer goes, and with the last person the switch.
    const off = await stop('bob');
    expect(off.body.people).not.toBe(true);
    expect(server().people.answers(idFor('alice'), 'todo').get(idFor('bob'))).toBeUndefined();
    expect((await api('GET', '/api/shares/log', { as: 'alice' })).text).toContain('no longer shared with anyone by name');
  });
});
