// A tile that knows its people, the hub's part: the switch only where people were named and never
// brought by a take, an offer or a publish; a tile's page given exactly the people who said yes and
// who looks; a person cannot set, clear or forge another's mark through the API; the owner clears;
// the limits; a tile that is unshared or whose list changes loses the people who left, and their
// marks; a writer who did not say yes is stored as nobody's; a "no" is told to nobody else; a tile
// knows a person by an id of its own; a tile that knows its people is shared by name only; whose page
// it is comes from the hub's record. What the page does (the step that asks each person, a press on
// the frame, the notice) is in e2e/tests/people.spec.ts.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hub } from '../src/hub.ts';
import { createHub } from './test-hub.ts';
import { judgeCopy } from '../src/library-check.ts';
import { widgetJsonWithFrom } from '../src/library.ts';
import { checkPublishedWidget } from '../src/publish-check.ts';
import type { Audience, BoardResponse, HubEvent, LibraryFile, PageResponse, PeopleAnswersResponse, PeopleState, SharedResponse, ShareLogEntry, TileMark } from '../src/shared/types.ts';
import { createInvite, idFor, removeTempDirs, serverConfig, tempDir } from './helpers.ts';

const BASE = 'http://localhost:4400';
const PAGE = '<!doctype html><p id="v">-</p><script>board.onPeople(() => {});</script>';
const PEOPLE = { version: 1, title: 'Chores', size: { w: 4, h: 3 }, people: true };
const PLAIN = { version: 1, title: 'Plain', size: { w: 4, h: 3 } };

interface Tool {
  checkWidgetFiles(files: Record<string, string>): { ok: boolean; problems: { file: string; reason: string; message: string }[] };
}
const tool = (await import(new URL('../../tools/publish/check.mjs', import.meta.url).href)) as Tool;

let hub: Hub;
const cookies = new Map<string, string>();
const tokens = new Map<string, string>();
const server = () => hub.context.server!;

function addUser(handle: string, name: string): void {
  const accounts = server().accounts;
  const result = accounts.acceptInvite(createInvite(accounts, null), { handle, name, password: 'not used here' });
  if (!result.ok) throw new Error(`could not create ${handle}`);
  cookies.set(handle, `board_session=${accounts.createSession(idFor(handle))}`);
  tokens.set(handle, accounts.createWorkspaceToken(idFor(handle)));
}

async function api(method: string, pathname: string, opts: { as?: string; token?: string; body?: unknown } = {}): Promise<Response> {
  const headers: Record<string, string> = {};
  if (opts.as) headers.cookie = cookies.get(opts.as)!;
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (method !== 'GET' && method !== 'HEAD') headers.origin = BASE;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  return hub.shellApp.request(`${BASE}${pathname}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
}

async function json<T>(res: Response | Promise<Response>, status = 200): Promise<T> {
  const answer = await res;
  const text = await answer.text();
  expect(answer.status, text).toBe(status);
  return JSON.parse(text) as T;
}

/** The owner's board, published and as the draft: each widget with its manifest and a page. */
async function board(owner: string, widgets: Record<string, Record<string, unknown>>): Promise<void> {
  const files: Record<string, string> = {
    'board.json': JSON.stringify({ version: 1, title: 'Board', pinned: Object.keys(widgets).map((w, i) => ({ widget: w, x: (i * 4) % 12, y: Math.floor(i / 3) * 3, w: 4, h: 3 })) }),
    'theme.json': JSON.stringify({ version: 1, mode: 'auto' }),
  };
  for (const [name, manifest] of Object.entries(widgets)) {
    files[`widgets/${name}/widget.json`] = JSON.stringify(manifest);
    files[`widgets/${name}/index.html`] = PAGE;
  }
  for (const view of ['published', 'draft'] as const) {
    expect((await api('PUT', `/api/workspace/snapshot/${view}`, { token: tokens.get(owner), body: { files } })).status).toBe(200);
  }
}

async function list(owner: string, name: string, members: string[]): Promise<string> {
  const made = await json<{ id: string }>(api('POST', '/api/lists', { as: owner, body: { name } }), 201);
  for (const member of members) expect((await api('PUT', `/api/lists/${made.id}/members/${member}`, { as: owner })).status).toBe(200);
  return made.id;
}

const share = (owner: string, widget: string, body: Record<string, unknown>) => api('PUT', `/api/shares/${widget}`, { as: owner, body: { lists: [], instance: false, ...body } });
const answer = (person: string, owner: string, widget: string, value: 'yes' | 'no') => api('PUT', `/api/people/${owner}/${widget}/answer`, { as: person, body: { answer: value } });
const state = (person: string, owner: string, widget: string) => api('GET', `/api/people/${owner}/${widget}`, { as: person });
const setMark = (person: string, owner: string, widget: string, key: string, value?: unknown) =>
  api('PUT', `/api/people/${owner}/${widget}/marks`, { as: person, body: value === undefined ? { key } : { key, value } });
const clearMark = (person: string, owner: string, widget: string, key: string | string[], all = false) =>
  api('POST', `/api/people/${owner}/${widget}/marks/clear`, { as: person, body: { ...(Array.isArray(key) ? { keys: key } : { key }), ...(all ? { all: true } : {}) } });
/** The tile's id for a person who said yes, as the hub keeps it. */
const idOf = (person: string, owner = 'alice', widget = 'chores') => server().people.answers(idFor(owner), widget).get(idFor(person))?.tileId ?? null;
const byOf = async (person: string) => (await json<{ by: unknown }>(api('GET', person === 'alice' ? '/api/data/chores' : '/api/shared/alice/chores/data', { as: person }))).by;
const write = (person: string, data: unknown) => api('PUT', person === 'alice' ? '/api/data/chores' : '/api/shared/alice/chores/data', { as: person, body: data });

/** Alice's chores, shared with her family list (Bob and Carol) and switched on; Dave is on no list. */
async function family(): Promise<string> {
  await board('alice', { chores: PEOPLE, plain: PLAIN });
  const known = (await json<{ owned: { id: string; name: string }[] }>(api('GET', '/api/lists', { as: 'alice' }))).owned.find((l) => l.name === 'Family');
  const id = known?.id ?? (await list('alice', 'Family', ['bob', 'carol']));
  expect((await share('alice', 'chores', { lists: [{ id, access: 'edit' }], people: true })).status).toBe(200);
  return id;
}

beforeEach(async () => {
  hub = createHub(serverConfig(await tempDir('hub-people-')));
  cookies.clear();
  tokens.clear();
  addUser('alice', 'Alice Owner');
  addUser('bob', 'Bob Brother');
  addUser('carol', 'Carol Cousin');
  addUser('dave', 'Dave Elsewhere');
});

afterEach(async () => {
  await hub.close();
});

afterAll(removeTempDirs);

describe('the switch, only where people were named, and only by the owner', () => {
  it('is refused for a tile that is not made for it, one shared with nobody by name or with everyone, and one with more than 30 people', async () => {
    await board('alice', { chores: PEOPLE, plain: PLAIN });
    const id = await list('alice', 'Family', ['bob']);
    expect((await json<{ error: { code: string } }>(share('alice', 'plain', { lists: [{ id, access: 'view' }], people: true }), 409)).error.code).toBe('people_not_offered');
    expect((await json<{ error: { code: string } }>(share('alice', 'chores', { people: true }), 409)).error.code).toBe('people_need_list');
    // Everyone on this server names nobody: the switch does not go with it.
    expect((await json<{ error: { code: string } }>(share('alice', 'chores', { lists: [{ id, access: 'view' }], instance: 'view', people: true }), 409)).error.code).toBe('people_named_only');
    const big = await json<{ id: string }>(api('POST', '/api/lists', { as: 'alice', body: { name: 'Club' } }), 201);
    for (let i = 0; i < 30; i++) {
      addUser(`member${i}`, `Member ${i}`);
      expect((await api('PUT', `/api/lists/${big.id}/members/member${i}`, { as: 'alice' })).status).toBe(200);
    }
    expect((await json<{ error: { code: string } }>(share('alice', 'chores', { lists: [{ id: big.id, access: 'view' }], people: true }), 409)).error.code).toBe('too_many_people');
    expect(server().people.switches(idFor('alice')).size).toBe(0);
  });

  it('a manifest alone switches nothing on: the owner does, in a share, and the log says so', async () => {
    await board('alice', { chores: PEOPLE });
    const id = await list('alice', 'Family', ['bob']);
    expect(await json<Audience>(share('alice', 'chores', { lists: [{ id, access: 'view' }] }))).not.toHaveProperty('people');
    // The dialog is offered the switch, by the published board.
    const own = await json<BoardResponse>(api('GET', '/api/board', { as: 'alice' }));
    expect(own.widgets.chores).not.toHaveProperty('people');
    expect(own.widgets.chores?.peopleOffer).toEqual({});
    expect((await json<SharedResponse>(api('GET', '/api/shared', { as: 'bob' }))).widgets[0]).not.toHaveProperty('people');
    expect((await state('bob', 'alice', 'chores')).status).toBe(404);
    expect((await json<Audience>(share('alice', 'chores', { lists: [{ id, access: 'view' }], people: true }))).people).toBe(true);
    expect((await json<ShareLogEntry[]>(api('GET', '/api/shares/log', { as: 'alice' })))[0]?.changeSaid?.code).toBe('share.people_on');
    expect((await json<Audience>(share('alice', 'chores', { lists: [{ id, access: 'edit' }] }))).people).toBe(true);
    expect(await json<Audience>(share('alice', 'chores', { lists: [{ id, access: 'edit' }], people: false }))).not.toHaveProperty('people');
  });

  it('only the owner switches it, with a session: no other person and no workspace token', async () => {
    await family();
    expect((await share('bob', 'chores', { people: true })).status).not.toBe(200);
    expect((await api('PUT', '/api/shares/chores', { token: tokens.get('alice'), body: { lists: [], instance: false, people: false } })).status).toBe(403);
    expect(server().people.switched(idFor('alice'), 'chores')).not.toBeNull();
  });

  it('while it is on, the tile is shared with everyone on the server only by switching it off in the same step', async () => {
    const id = await family();
    expect((await json<{ error: { code: string } }>(share('alice', 'chores', { lists: [{ id, access: 'edit' }], instance: 'view' }), 409)).error.code).toBe('people_named_only');
    expect(server().people.switched(idFor('alice'), 'chores')).not.toBeNull();
    // Dave, on no list, is no person of it and is told nothing of it.
    expect((await state('dave', 'alice', 'chores')).status).toBe(404);
    expect((await setMark('dave', 'alice', 'chores', 'k')).status).toBe(404);
    expect((await answer('dave', 'alice', 'chores', 'yes')).status).toBe(404);
    // Switched off with it, it may.
    expect((await share('alice', 'chores', { lists: [{ id, access: 'edit' }], instance: 'view', people: false })).status).toBe(200);
    expect(server().people.switched(idFor('alice'), 'chores')).toBeNull();
    const dave = await json<SharedResponse>(api('GET', '/api/shared', { as: 'dave' }));
    expect(dave.widgets.find((w) => w.name === 'chores')).not.toHaveProperty('people');
  });

  it('a page of the account shows the tile without its people, to anyone', async () => {
    const config = serverConfig(await tempDir('hub-people-pages-'));
    await hub.close();
    hub = createHub({ ...config, pages: true });
    cookies.clear();
    tokens.clear();
    for (const [handle, name] of [['alice', 'Alice Owner'], ['bob', 'Bob Brother'], ['carol', 'Carol Cousin']] as const) addUser(handle, name);
    await family();
    expect((await api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
    const id = (await json<{ owned: { id: string }[] }>(api('GET', '/api/lists', { as: 'alice' }))).owned[0]!.id;
    expect((await share('alice', 'chores', { lists: [{ id, access: 'edit' }], page: true })).status).toBe(200);
    await answer('carol', 'alice', 'chores', 'yes');
    for (const who of [undefined, 'bob']) {
      const page = await json<PageResponse>(api('GET', '/api/pages/alice', who ? { as: who } : {}));
      expect(page.widgets.chores).toBeDefined();
      expect(page.widgets.chores).not.toHaveProperty('people');
      expect(JSON.stringify(page)).not.toContain('Carol Cousin');
    }
    // The step says where else the tile is shown.
    expect((await json<SharedResponse>(api('GET', '/api/shared', { as: 'bob' }))).widgets[0]?.people?.alsoShown).toEqual(['page']);
  });
});

describe('what comes from others never brings the switch along, and whose page it is by the hub\'s record', () => {
  it('an offer may carry "people": true and nothing else of it, and the take writes the word, never a switch', () => {
    const offer = (manifest: Record<string, unknown>): LibraryFile[] => [
      { path: 'index.html', content: PAGE },
      { path: 'widget.json', content: `${JSON.stringify(manifest, null, 2)}\n` },
      { path: 'example.json', content: '{}\n' },
    ];
    expect(judgeCopy(offer(PEOPLE), [], null, 'chores').problems).toEqual([]);
    for (const people of ['on', false, { on: true }, { switch: true, lists: ['family'] }]) {
      expect(judgeCopy(offer({ ...PEOPLE, people }), [], null, 'chores').problems.map((p) => p.reason)).toContain('widget_json');
    }
    expect(judgeCopy(offer({ ...PLAIN, viewer: 'name' }), [], null, 'chores').problems.map((p) => p.reason)).toContain('widget_json');
    const taken = JSON.parse(widgetJsonWithFrom(`${JSON.stringify(PEOPLE)}\n`, { entry: 'le_AAAAAAAAAAAA', version: 1, by: 'Mallory' })!) as Record<string, unknown>;
    expect(taken).toEqual({ ...PEOPLE, from: { entry: 'le_AAAAAAAAAAAA', version: 1, by: 'Mallory' } });
  });

  it('the author is the hub\'s record of the take, never the manifest\'s text; without a record it is unknown', async () => {
    // The manifest says "Mallory"; the hub recorded the take of that entry, offered by "Mallory Real".
    const taken = JSON.parse(widgetJsonWithFrom(JSON.stringify(PEOPLE), { entry: 'le_AAAAAAAAAAAA', version: 1, by: 'Mallory' })!) as Record<string, unknown>;
    await board('alice', { chores: taken, copied: { ...taken, from: { entry: 'le_BBBBBBBBBBBB', version: 1, by: 'A Friend' } } });
    server().people.noteOrigin(idFor('alice'), 'chores', { kind: 'entry', ref: 'le_AAAAAAAAAAAA', authorName: 'Mallory Real', authorId: null });
    const own = await json<BoardResponse>(api('GET', '/api/board', { as: 'alice' }));
    expect(own.widgets.chores).not.toHaveProperty('people');
    expect(own.widgets.chores?.peopleOffer).toEqual({ author: { kind: 'gallery', name: 'Mallory Real' } });
    // The other page says it came from an entry the hub has no record of taking into that name.
    expect(own.widgets.copied?.peopleOffer).toEqual({ author: { kind: 'unknown' } });
    const id = await list('alice', 'Family', ['bob']);
    expect((await share('alice', 'chores', { lists: [{ id, access: 'view' }], people: true })).status).toBe(200);
    expect((await json<BoardResponse>(api('GET', '/api/board', { as: 'alice' }))).widgets.chores?.people).toEqual({ answer: null, others: 1, author: { kind: 'gallery', name: 'Mallory Real' } });
    // A starter's take is the server's own and names nobody.
    await board('alice', { chores: { ...PEOPLE, from: { entry: 'st_who-does-what', version: 1, by: 'Tilee' } } });
    server().people.noteOrigin(idFor('alice'), 'chores', { kind: 'starter', ref: 'st_who-does-what', authorName: null, authorId: null });
    expect(whose(await json<BoardResponse>(api('GET', '/api/board', { as: 'alice' })))).toBeUndefined();
  });

  it('a new take, a source made anew under the same name, or a page that says another origin, ends the switch; a builder\'s own edit does not', async () => {
    await family();
    await answer('bob', 'alice', 'chores', 'yes');
    expect((await setMark('bob', 'alice', 'chores', 'dishes')).status).toBe(200);
    // A builder edits its own page by hand: the owner's own act, the switch stays.
    await board('alice', { chores: { ...PEOPLE, title: 'Chores, edited' }, plain: PLAIN });
    expect(server().people.switched(idFor('alice'), 'chores')).not.toBeNull();
    // The name now holds a copy of a stranger's entry the hub has no record of: its origin changed as far as the hub knows.
    const taken = JSON.parse(widgetJsonWithFrom(JSON.stringify(PEOPLE), { entry: 'le_BBBBBBBBBBBB', version: 1, by: 'Mallory' })!) as Record<string, unknown>;
    await board('alice', { chores: taken, plain: PLAIN });
    expect(server().people.switched(idFor('alice'), 'chores')).toBeNull();
    expect(server().people.marks(idFor('alice'), 'chores')).toEqual([]);
    expect((await json<ShareLogEntry[]>(api('GET', '/api/shares/log', { as: 'alice' })))[0]?.changeSaid?.code).toBe('share.people_ended_page');
    // A source's widget: switched on for that source's id; a source made anew with the same name has another.
    const published = { ...PEOPLE, from: { source: 'family-repo', version: 'v1' } };
    await board('alice', { chores: published, plain: PLAIN });
    server().people.noteOrigin(idFor('alice'), 'chores', { kind: 'source', ref: 'ps_first', authorName: 'family-repo', authorId: null });
    const id = (await json<{ owned: { id: string }[] }>(api('GET', '/api/lists', { as: 'alice' }))).owned[0]!.id;
    expect((await share('alice', 'chores', { lists: [{ id, access: 'edit' }], people: true })).status).toBe(200);
    expect((await json<BoardResponse>(api('GET', '/api/board', { as: 'alice' }))).widgets.chores?.people?.author).toEqual({ kind: 'source', name: 'family-repo' });
    server().people.noteOrigin(idFor('alice'), 'chores', { kind: 'source', ref: 'ps_second', authorName: 'family-repo', authorId: null });
    await board('alice', { chores: { ...published, from: { source: 'family-repo', version: 'v2' } }, plain: PLAIN });
    expect(server().people.switched(idFor('alice'), 'chores')).toBeNull();
    // A tile whose manifest no longer asks for it loses it too.
    await family();
    await board('alice', { chores: PLAIN });
    expect(server().people.switched(idFor('alice'), 'chores')).toBeNull();
  });

  it('a source publishes the word, the hub and check.mjs agree, and the published manifest holds no switch', () => {
    const publish = (manifest: Record<string, unknown>) => {
      const files = { 'index.html': PAGE, 'widget.json': JSON.stringify(manifest) };
      return { hub: checkPublishedWidget(new TextEncoder().encode(JSON.stringify({ files, version: 'v1' })), 'budget'), tool: tool.checkWidgetFiles(files) };
    };
    const good = publish(PEOPLE);
    expect(good.hub.ok).toBe(true);
    expect(good.tool.ok).toBe(true);
    if (!good.hub.ok) return;
    expect(JSON.parse(good.hub.widget.files.find((f) => f.path === 'widget.json')!.content)).toEqual({ ...PEOPLE, dataVersion: 1, from: { source: 'budget', version: 'v1' } });
    for (const manifest of [{ ...PEOPLE, people: 'on' }, { ...PEOPLE, people: { on: true } }, { ...PLAIN, viewer: 'name' }]) {
      const bad = publish(manifest);
      expect(bad.hub.ok, JSON.stringify(manifest)).toBe(false);
      expect(bad.tool.ok, JSON.stringify(manifest)).toBe(false);
    }
  });
});

/** The author the owner's board gives the switch of chores. */
const whose = (own: BoardResponse) => own.widgets.chores?.peopleOffer?.author;

describe('each person\'s answer, and exactly what the tile is given', () => {
  it('gives the people who said yes by an id of the tile and the name they chose, who of them looks, and nothing of a person who said no or was not asked; never a handle', async () => {
    await family();
    expect(await json<PeopleState>(state('bob', 'alice', 'chores'))).toEqual({ people: [], me: null, marks: {} });
    expect((await json<BoardResponse>(api('GET', '/api/board', { as: 'alice' }))).widgets.chores?.people).toEqual({ answer: null, others: 2 });
    await answer('alice', 'alice', 'chores', 'yes');
    await answer('bob', 'alice', 'chores', 'yes');
    await answer('carol', 'alice', 'chores', 'no');
    const alice = idOf('alice')!;
    const bob = idOf('bob')!;
    expect(alice).toMatch(/^pp_[A-Za-z0-9_-]{16}$/);
    expect(bob).toMatch(/^pp_[A-Za-z0-9_-]{16}$/);
    expect(idOf('carol')).toBeNull();
    const people = [
      { id: alice, name: 'Alice Owner', owner: true },
      { id: bob, name: 'Bob Brother' },
    ];
    expect(await json<PeopleState>(state('bob', 'alice', 'chores'))).toEqual({ people, me: bob, marks: {} });
    expect(await json<PeopleState>(state('alice', 'alice', 'chores'))).toEqual({ people, me: alice, marks: {} });
    const carol = await json<PeopleState>(state('carol', 'alice', 'chores'));
    expect(carol).toEqual({ people, me: null, marks: {} });
    // No handle reaches the tile, nor anything else of a person.
    for (const handle of ['alice', 'bob', 'carol']) expect(JSON.stringify(carol)).not.toContain(`"${handle}"`);
    for (const person of carol.people) expect(Object.keys(person).every((k) => ['id', 'name', 'owner'].includes(k))).toBe(true);
    // Another tile of the same owner knows Bob by another id.
    await board('alice', { chores: PEOPLE, plain: PLAIN, games: PEOPLE });
    const id = (await json<{ owned: { id: string }[] }>(api('GET', '/api/lists', { as: 'alice' }))).owned[0]!.id;
    expect((await share('alice', 'games', { lists: [{ id, access: 'edit' }], people: true })).status).toBe(200);
    await answer('bob', 'alice', 'games', 'yes');
    expect(idOf('bob', 'alice', 'games')).not.toBe(bob);
    // The answer is kept, listed in the settings with one's own marks there, and can be changed.
    expect((await setMark('bob', 'alice', 'chores', 't1', { text: 'Take the bins out' })).status).toBe(200);
    const listed = await json<PeopleAnswersResponse>(api('GET', '/api/me/people', { as: 'bob' }));
    expect(listed.answers.find((a) => a.widget === 'chores')).toEqual({
      owner: { handle: 'alice', name: 'Alice Owner' },
      widget: 'chores',
      title: 'Chores',
      answer: 'yes',
      at: expect.any(String),
      marks: [{ key: 't1', value: { text: 'Take the bins out' }, at: expect.any(String) }],
    });
  });

  it('a yes taken back and given again gives a new id: what the tile kept under the old one no longer points to the person', async () => {
    await family();
    await answer('bob', 'alice', 'chores', 'yes');
    const first = idOf('bob');
    await answer('bob', 'alice', 'chores', 'yes');
    expect(idOf('bob')).toBe(first);
    await answer('bob', 'alice', 'chores', 'no');
    expect(idOf('bob')).toBeNull();
    await answer('bob', 'alice', 'chores', 'yes');
    expect(idOf('bob')).not.toBe(first);
  });

  it('a "no" is told to nobody but the person; a change of who said yes is told to all', async () => {
    await family();
    await answer('alice', 'alice', 'chores', 'yes');
    await answer('carol', 'alice', 'chores', 'yes');
    const heard = new Map<string, HubEvent[]>();
    for (const who of ['alice', 'bob', 'carol']) {
      heard.set(who, []);
      hub.context.bus.subscribe(idFor(who), (event) => heard.get(who)!.push(event));
    }
    const people = (who: string) => heard.get(who)!.filter((e) => e.event === 'people');
    expect((await answer('bob', 'alice', 'chores', 'no')).status).toBe(200);
    expect(people('alice')).toEqual([]);
    expect(people('carol')).toEqual([]);
    expect(people('bob')).toHaveLength(1);
    // A yes changes what the tile is given: everyone hears it.
    expect((await answer('bob', 'alice', 'chores', 'yes')).status).toBe(200);
    expect(people('alice')).toHaveLength(1);
    expect(people('carol')).toHaveLength(1);
  });

  it('a person who says no later loses their marks; the others hear of it', async () => {
    await family();
    await answer('bob', 'alice', 'chores', 'yes');
    await answer('carol', 'alice', 'chores', 'yes');
    const heard: HubEvent[] = [];
    hub.context.bus.subscribe(idFor('carol'), (event) => heard.push(event));
    expect((await setMark('bob', 'alice', 'chores', 'dishes', { text: 'Dishes' })).status).toBe(200);
    expect(heard.find((e) => e.event === 'people')?.data).toEqual({
      ref: '@alice/chores',
      key: 'dishes',
      marks: [{ by: { id: idOf('bob'), name: 'Bob Brother' }, value: { text: 'Dishes' }, at: expect.any(String) }],
    });
    expect((await answer('bob', 'alice', 'chores', 'no')).status).toBe(200);
    expect((await json<PeopleState>(state('carol', 'alice', 'chores'))).marks).toEqual({});
    expect(server().people.marks(idFor('alice'), 'chores')).toEqual([]);
  });

  it('the old field is gone: a manifest with "viewer" is told so, and nothing is told who looks', async () => {
    await board('alice', { poll: { ...PLAIN, viewer: 'name' } });
    const own = await json<BoardResponse>(api('GET', '/api/board', { as: 'alice' }));
    expect(own.widgets.poll).toBeDefined();
    expect(JSON.stringify(own.widgets.poll)).not.toContain('Alice Owner');
    expect(own.problems.some((p) => p.file === 'widgets/poll/widget.json' && /viewer/.test(p.message))).toBe(true);
  });
});

describe('who changed the data of a tile that knows its people', () => {
  it('a person who did not say yes is stored as nobody\'s: switching off, leaving the list or a later yes names them for it never', async () => {
    const id = await family();
    await answer('alice', 'alice', 'chores', 'yes');
    await answer('carol', 'alice', 'chores', 'yes');
    await answer('bob', 'alice', 'chores', 'no');
    const heard: HubEvent[] = [];
    hub.context.bus.subscribe(idFor('carol'), (event) => heard.push(event));
    expect((await json<{ by: unknown }>(write('bob', { items: ['made while unnamed'] }))).by).toBeNull();
    expect(heard.find((e) => e.event === 'shared-data')?.data).toMatchObject({ by: null });
    for (const who of ['alice', 'carol']) expect(await byOf(who)).toBeNull();
    // Bob says yes later: that write stays nobody's.
    await answer('bob', 'alice', 'chores', 'yes');
    expect(await byOf('carol')).toBeNull();
    // The owner switches the people off: still nobody's.
    expect((await share('alice', 'chores', { lists: [{ id, access: 'edit' }], people: false })).status).toBe(200);
    expect(await byOf('alice')).toBeNull();
    expect(await byOf('carol')).toBeNull();
    // Switched on again, Bob says no and writes, then leaves the list: still nobody's.
    expect((await share('alice', 'chores', { lists: [{ id, access: 'edit' }], people: true })).status).toBe(200);
    await answer('bob', 'alice', 'chores', 'no');
    expect((await write('bob', { items: ['again unnamed'] })).status).toBe(200);
    expect((await api('DELETE', `/api/lists/${id}/members/bob`, { as: 'bob' })).status).toBe(200);
    expect(await byOf('alice')).toBeNull();
  });

  it('a person who said yes is told by the tile\'s id for them, never by the handle; a tile without its people names its editors by handle', async () => {
    const id = await family();
    expect((await share('alice', 'plain', { lists: [{ id, access: 'edit' }] })).status).toBe(200);
    await answer('bob', 'alice', 'chores', 'yes');
    expect((await json<{ by: unknown }>(write('bob', { items: [2] }))).by).toEqual({ id: idOf('bob'), name: 'Bob Brother' });
    expect(await byOf('carol')).toEqual({ id: idOf('bob'), name: 'Bob Brother' });
    expect((await api('PUT', '/api/shared/alice/plain/data', { as: 'carol', body: { n: 1 } })).status).toBe(200);
    expect((await json<{ by: unknown }>(api('GET', '/api/shared/alice/plain/data', { as: 'bob' }))).by).toEqual({ id: 'carol', name: 'Carol Cousin' });
  });
});

describe('a yes that ends leaves no name on what the person wrote', () => {
  const stored = async () => (await hub.context.store.get(idFor('alice'), 'chores'))?.by ?? null;

  it('a no, and a later yes with its new id: the write under the old yes is nobody\'s, also once the owner switches off', async () => {
    const id = await family();
    await answer('bob', 'alice', 'chores', 'yes');
    const first = idOf('bob');
    expect((await json<{ by: unknown }>(write('bob', { items: ['bins'] }))).by).toEqual({ id: first, name: 'Bob Brother' });
    expect(await stored()).toBe(idFor('bob'));
    const before = (await hub.context.store.get(idFor('alice'), 'chores'))!.updatedAt;
    await answer('bob', 'alice', 'chores', 'no');
    // In the same step as the answer: the data and its version stay, its writer is nobody.
    expect(await stored()).toBeNull();
    expect((await hub.context.store.get(idFor('alice'), 'chores'))!.updatedAt).toBe(before);
    expect(await byOf('carol')).toBeNull();
    await answer('bob', 'alice', 'chores', 'yes');
    expect(idOf('bob')).not.toBe(first);
    expect(await byOf('carol')).toBeNull();
    expect((await share('alice', 'chores', { lists: [{ id, access: 'edit' }], people: false })).status).toBe(200);
    expect(await byOf('alice')).toBeNull();
    expect(await byOf('carol')).toBeNull();
  });

  it('the owner switching off, a member leaving the list, and the switch ending by itself each leave nobody\'s name', async () => {
    const id = await family();
    // Switched off by the owner.
    await answer('bob', 'alice', 'chores', 'yes');
    expect((await write('bob', { items: [1] })).status).toBe(200);
    expect((await share('alice', 'chores', { lists: [{ id, access: 'edit' }], people: false })).status).toBe(200);
    expect(await stored()).toBeNull();
    expect(await byOf('alice')).toBeNull();
    // A member who leaves the list.
    expect((await share('alice', 'chores', { lists: [{ id, access: 'edit' }], people: true })).status).toBe(200);
    await answer('carol', 'alice', 'chores', 'yes');
    expect((await write('carol', { items: [2] })).status).toBe(200);
    expect(await stored()).toBe(idFor('carol'));
    expect((await api('DELETE', `/api/lists/${id}/members/carol`, { as: 'carol' })).status).toBe(200);
    expect(await stored()).toBeNull();
    expect(await byOf('alice')).toBeNull();
    // The switch ends by itself: its page says it came from an entry the hub has no record of.
    await answer('bob', 'alice', 'chores', 'yes');
    expect((await write('bob', { items: [3] })).status).toBe(200);
    expect(await stored()).toBe(idFor('bob'));
    const taken = JSON.parse(widgetJsonWithFrom(JSON.stringify(PEOPLE), { entry: 'le_BBBBBBBBBBBB', version: 1, by: 'Mallory' })!) as Record<string, unknown>;
    await board('alice', { chores: taken, plain: PLAIN });
    expect(server().people.switched(idFor('alice'), 'chores')).toBeNull();
    expect(await stored()).toBeNull();
    expect(await byOf('alice')).toBeNull();
    // Without the switch, a change is named by its editor's handle.
    expect((await json<{ by: unknown }>(write('bob', { items: [4] }))).by).toEqual({ id: 'bob', name: 'Bob Brother' });
  });

  it('a person who said no, or was never asked, keeps nothing of anyone else\'s: only the one whose yes ended loses the name', async () => {
    await family();
    await answer('bob', 'alice', 'chores', 'yes');
    await answer('carol', 'alice', 'chores', 'yes');
    expect((await write('carol', { items: ['carol'] })).status).toBe(200);
    await answer('bob', 'alice', 'chores', 'no');
    expect(await stored()).toBe(idFor('carol'));
    expect(await byOf('alice')).toEqual({ id: idOf('carol'), name: 'Carol Cousin' });
  });
});

describe('marks only their person sets or clears; the owner clears a key', () => {
  it('a person sets and clears their own mark, with what was marked, and nobody else\'s by any field of a request', async () => {
    await family();
    for (const who of ['alice', 'bob', 'carol']) await answer(who, 'alice', 'chores', 'yes');
    expect(await json<{ marks: TileMark[] }>(setMark('carol', 'alice', 'chores', 'bins', { text: 'Take the bins out' }))).toEqual({
      marks: [{ by: { id: idOf('carol'), name: 'Carol Cousin' }, value: { text: 'Take the bins out' }, at: expect.any(String) }],
    });
    expect((await api('PUT', '/api/people/alice/chores/marks', { as: 'bob', body: { key: 'bins', value: 'x', person: 'carol' } })).status).toBe(400);
    expect((await api('PUT', '/api/people/alice/chores/marks', { as: 'bob', body: { key: 'bins', value: 'x', by: { id: idOf('carol'), name: 'Carol Cousin' } } })).status).toBe(400);
    expect((await api('POST', '/api/people/alice/chores/marks/clear', { as: 'bob', body: { key: 'bins', person: 'carol' } })).status).toBe(400);
    const both = await json<{ marks: TileMark[] }>(setMark('bob', 'alice', 'chores', 'bins', { text: 'Take the bins out' }));
    expect(both.marks.map((m) => m.by.name)).toEqual(['Carol Cousin', 'Bob Brother']);
    expect((await json<{ marks: TileMark[] }>(clearMark('bob', 'alice', 'chores', 'bins'))).marks.map((m) => m.by.name)).toEqual(['Carol Cousin']);
    expect((await json<{ error: { code: string } }>(clearMark('bob', 'alice', 'chores', 'bins', true), 403)).error.code).toBe('not_owner');
    expect((await api('PUT', '/api/people/alice/chores/marks', { token: tokens.get('alice'), body: { key: 'bins' } })).status).toBe(403);
    expect((await api('PUT', '/api/people/alice/chores/marks', { token: tokens.get('carol'), body: { key: 'bins' } })).status).toBe(403);
    expect(await json<{ marks: TileMark[] }>(clearMark('alice', 'alice', 'chores', 'bins', true))).toEqual({ marks: [] });
  });

  it('the owner clears everyone\'s marks of several keys at once, whether or not they said yes; one\'s own several at once from Settings', async () => {
    await family();
    await answer('alice', 'alice', 'chores', 'no');
    await answer('carol', 'alice', 'chores', 'yes');
    for (const key of ['a', 'b', 'c']) expect((await setMark('carol', 'alice', 'chores', key)).status).toBe(200);
    const cleared = await json<{ keys: Record<string, TileMark[]> }>(clearMark('alice', 'alice', 'chores', ['a', 'b'], true));
    expect(cleared.keys).toEqual({ a: [], b: [] });
    expect(server().people.marks(idFor('alice'), 'chores').map((m) => m.key)).toEqual(['c']);
    expect(await json<{ keys: Record<string, TileMark[]> }>(clearMark('carol', 'alice', 'chores', ['c']))).toEqual({ keys: { c: [] } });
    expect((await clearMark('carol', 'alice', 'chores', Array.from({ length: 501 }, (_, i) => `k${i}`))).status).toBe(400);
  });

  it('a person without a name here has no marks, whether they said no or were not asked', async () => {
    await family();
    await answer('carol', 'alice', 'chores', 'no');
    for (const who of ['bob', 'carol']) expect((await json<{ error: { code: string } }>(setMark(who, 'alice', 'chores', 'bins'), 403)).error.code).toBe('unnamed');
  });
});

describe('the limits', () => {
  it('1 KB a mark, 500 keys a tile, 60 a minute a person, and a key of 1 to 120 characters', async () => {
    await family();
    await answer('bob', 'alice', 'chores', 'yes');
    await answer('carol', 'alice', 'chores', 'yes');
    expect((await setMark('bob', 'alice', 'chores', 'big', 'x'.repeat(1022))).status).toBe(200);
    expect((await json<{ error: { code: string } }>(setMark('bob', 'alice', 'chores', 'big', 'x'.repeat(1023)), 413)).error.code).toBe('mark_too_large');
    expect((await setMark('bob', 'alice', 'chores', '')).status).toBe(400);
    expect((await setMark('bob', 'alice', 'chores', 'k'.repeat(121))).status).toBe(400);
    expect((await setMark('bob', 'alice', 'chores', 'a\nb')).status).toBe(400);
    for (let i = 1; i < 500; i++) expect(server().people.setMark(idFor('alice'), 'chores', `key-${i}`, idFor('carol'), 'true')).toBe('ok');
    expect((await json<{ error: { code: string } }>(setMark('bob', 'alice', 'chores', 'one-more'), 409)).error.code).toBe('too_many_keys');
    expect((await setMark('bob', 'alice', 'chores', 'key-1')).status).toBe(200);
    let refused: Response | null = null;
    for (let i = 0; i < 61 && !refused; i++) {
      const res = await setMark('bob', 'alice', 'chores', 'key-1', i);
      if (res.status === 429) refused = res;
      else expect(res.status).toBe(200);
    }
    expect(refused?.status).toBe(429);
    expect(Number(refused?.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await setMark('carol', 'alice', 'chores', 'key-1')).status).toBe(200);
  });

  it('a tile whose lists grow past 30 people stops knowing them, and knows them again when they are fewer', async () => {
    const id = await family();
    await answer('bob', 'alice', 'chores', 'yes');
    const more = await json<{ id: string }>(api('POST', '/api/lists', { as: 'alice', body: { name: 'Club' } }), 201);
    for (let i = 0; i < 28; i++) {
      addUser(`member${i}`, `Member ${i}`);
      expect((await api('PUT', `/api/lists/${more.id}/members/member${i}`, { as: 'alice' })).status).toBe(200);
    }
    expect((await share('alice', 'chores', { lists: [{ id, access: 'edit' }, { id: more.id, access: 'view' }] })).status).toBe(200);
    expect((await state('bob', 'alice', 'chores')).status).toBe(404);
    expect((await json<BoardResponse>(api('GET', '/api/board', { as: 'alice' }))).widgets.chores).not.toHaveProperty('people');
    expect((await share('alice', 'chores', { lists: [{ id, access: 'edit' }] })).status).toBe(200);
    expect((await json<PeopleState>(state('bob', 'alice', 'chores'))).me).toBe(idOf('bob'));
  });
});

describe('a tile unshared, or whose lists change, loses the people who left, and their marks', () => {
  it('a member who leaves or is removed, a list taken off and a list deleted take their answers and marks along', async () => {
    const id = await family();
    for (const who of ['alice', 'bob', 'carol']) await answer(who, 'alice', 'chores', 'yes');
    await setMark('bob', 'alice', 'chores', 'bins');
    await setMark('carol', 'alice', 'chores', 'bins');
    const heard: HubEvent[] = [];
    hub.context.bus.subscribe(idFor('bob'), (event) => heard.push(event));
    expect((await api('DELETE', `/api/lists/${id}/members/bob`, { as: 'bob' })).status).toBe(200);
    expect(server().people.answer(idFor('alice'), 'chores', idFor('bob'))).toBeNull();
    expect(server().people.marks(idFor('alice'), 'chores').map((m) => m.person)).toEqual([idFor('carol')]);
    expect(heard.some((e) => e.event === 'people')).toBe(true);
    expect((await state('bob', 'alice', 'chores')).status).toBe(404);
    expect((await json<PeopleState>(state('alice', 'alice', 'chores'))).people.map((p) => p.name)).toEqual(['Alice Owner', 'Carol Cousin']);
    expect((await api('DELETE', `/api/lists/${id}/members/carol`, { as: 'alice' })).status).toBe(200);
    expect(server().people.marks(idFor('alice'), 'chores')).toEqual([]);
    const second = await list('alice', 'Cousins', ['carol']);
    expect((await share('alice', 'chores', { lists: [{ id, access: 'edit' }, { id: second, access: 'view' }], people: true })).status).toBe(200);
    await answer('carol', 'alice', 'chores', 'yes');
    expect((await api('DELETE', `/api/lists/${second}`, { as: 'alice' })).status).toBe(200);
    expect(server().people.answer(idFor('alice'), 'chores', idFor('carol'))).toBeNull();
    expect(server().people.switched(idFor('alice'), 'chores')).not.toBeNull();
    expect((await api('DELETE', `/api/lists/${id}`, { as: 'alice' })).status).toBe(200);
    expect(server().people.switched(idFor('alice'), 'chores')).toBeNull();
    expect((await json<ShareLogEntry[]>(api('GET', '/api/shares/log', { as: 'alice' })))[0]?.changeSaid?.code).toBe('share.people_ended_lists');
  });

  it('a tile unshared, switched off, or gone from the board keeps nothing of its people', async () => {
    await family();
    for (const who of ['alice', 'bob']) await answer(who, 'alice', 'chores', 'yes');
    await setMark('bob', 'alice', 'chores', 'bins');
    expect((await share('alice', 'chores', { lists: [] })).status).toBe(200);
    expect(server().people.switched(idFor('alice'), 'chores')).toBeNull();
    expect(server().people.marks(idFor('alice'), 'chores')).toEqual([]);
    expect(server().people.answersOf(idFor('bob'))).toEqual([]);
    await family();
    await answer('bob', 'alice', 'chores', 'yes');
    await board('alice', { plain: PLAIN });
    expect(server().people.switched(idFor('alice'), 'chores')).toBeNull();
    expect(server().people.answersOf(idFor('bob'))).toEqual([]);
  });
});

describe('a person whose account goes, and a handle that comes back', () => {
  it('takes their answers and marks along, and a new account of the same handle is asked anew', async () => {
    await family();
    await answer('bob', 'alice', 'chores', 'yes');
    expect((await setMark('bob', 'alice', 'chores', 'bins')).status).toBe(200);
    server().db.prepare('DELETE FROM users WHERE id = ?').run(idFor('bob'));
    expect(server().people.answersOf(idFor('bob'))).toEqual([]);
    expect(server().people.marks(idFor('alice'), 'chores')).toEqual([]);
    addUser('bob', 'Another Bob');
    const id = (await json<{ owned: { id: string; name: string }[] }>(api('GET', '/api/lists', { as: 'alice' }))).owned.find((l) => l.name === 'Family')!.id;
    expect((await api('PUT', `/api/lists/${id}/members/bob`, { as: 'alice' })).status).toBe(200);
    expect((await json<SharedResponse>(api('GET', '/api/shared', { as: 'bob' }))).widgets.find((w) => w.name === 'chores')?.people).toEqual({ answer: null, others: 2 });
    expect((await json<PeopleState>(state('carol', 'alice', 'chores'))).people).toEqual([]);
  });
});

describe('a widget that does not know its people', () => {
  it('no answer about it carries anything of people', async () => {
    const id = await family();
    expect((await share('alice', 'plain', { lists: [{ id, access: 'edit' }] })).status).toBe(200);
    const own = await json<BoardResponse>(api('GET', '/api/board', { as: 'alice' }));
    expect(Object.keys(own.widgets.plain!).sort()).toEqual(['manifest', 'news', 'revision', 'url']);
    // The owner's own switch, as others may change the tile (tile-news.ts).
    expect(own.widgets.plain?.news).toEqual({ on: true });
    expect(own.widgets.plain?.manifest).toEqual({ version: 1, title: 'Plain', size: { w: 4, h: 3 }, dataVersion: 1 });
    const shared = await json<SharedResponse>(api('GET', '/api/shared', { as: 'bob' }));
    expect(Object.keys(shared.widgets.find((w) => w.name === 'plain')!).sort()).toEqual(['access', 'manifest', 'name', 'owner', 'ref', 'revision', 'url', 'via']);
    expect(shared.widgets.find((w) => w.name === 'chores')?.manifest).toEqual({ version: 1, title: 'Chores', size: { w: 4, h: 3 }, dataVersion: 1 });
    const audience = await json<{ widgets: Record<string, Audience> }>(api('GET', '/api/shares', { as: 'alice' }));
    expect(Object.keys(audience.widgets.plain!).sort()).toEqual(['instance', 'lists', 'page', 'public']);
  });
});
