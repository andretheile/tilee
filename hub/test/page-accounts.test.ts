// Page accounts: created by a user or the admin CLI, managed by users,
// switched into and back. From the attacker's side: a session may act only for a page account it
// manages, on every path that takes a handle; a page account can never be signed in to; acting ends
// the moment the manager is removed.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import { hashPassword } from '../src/secrets.ts';
import { boardFiles, createInvite, idFor, removeTempDirs } from './helpers.ts';
import { BASE, createWorld, type World } from './world.ts';

let world: World;

beforeEach(async () => {
  world = await createWorld({ routineTickMs: 0 });
  for (const handle of ['alice', 'bob', 'carol']) world.addUser(handle);
});
afterEach(async () => {
  await world.close();
});
afterAll(removeTempDirs);

/** A session of its own for `handle`, so that acting in one does not change the world's. */
function freshCookie(handle: string): string {
  return `board_session=${world.hub.context.server!.accounts.createSession(idFor(handle))}`;
}

async function call(cookie: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: any; text: string }> {
  const headers: Record<string, string> = { cookie };
  if (method !== 'GET') headers.origin = BASE;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await world.hub.shellApp.request(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed, text };
}

const create = (as: string, handle: string, name = 'Project X') => world.api('POST', '/api/page-accounts', { as, body: { handle, name } });

describe('creating page accounts', () => {
  it('makes an account with no password, managed by its creator', async () => {
    const res = await create('alice', 'projectx');
    expect(res.status, res.text).toBe(201);
    expect(res.body).toEqual({ handle: 'projectx', name: 'Project X', managers: [{ handle: 'alice', name: 'Alice Example' }], owner: 'alice' });
    expect((await world.api('GET', '/api/page-accounts', { as: 'alice' })).body).toEqual({ accounts: [res.body], max: 5 });
    expect((await world.api('GET', '/api/page-accounts', { as: 'bob' })).body.accounts).toEqual([]);
    expect(world.hub.context.server!.accounts.user(idFor('projectx'))).toMatchObject({ kind: 'page' });
  });

  it('refuses taken, reserved and invalid handles, and more than the limit', async () => {
    expect((await create('alice', 'bob')).body.error.code).toBe('handle_taken');
    expect((await create('alice', 'lists')).body.error.code).toBe('reserved_handle');
    expect((await create('alice', 'xy')).body.error.code).toBe('reserved_handle');
    expect((await create('alice', 'Not valid!')).body.error.code).toBe('invalid_handle');
    for (let i = 1; i <= 5; i++) expect((await create('alice', `thing${i}`)).status).toBe(201);
    expect((await create('alice', 'thing6')).body.error.code).toBe('too_many_page_accounts');
    // Being added as a manager counts too.
    expect((await create('bob', 'bobs')).status).toBe(201);
    expect((await world.api('PUT', '/api/page-accounts/bobs/managers/alice', { as: 'bob' })).body.error.code).toBe('too_many_page_accounts');
    // A workspace token can never create one.
    expect((await world.api('POST', '/api/page-accounts', { token: 'alice', body: { handle: 'tokens', name: 'T' } })).status).toBe(403);
  });

  it('can be made with the admin CLI, which also adds managers', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
    const config = world.hub.config;
    expect(runAdmin(['page-account', 'club', '--manager', 'alice', '--name', 'The Club'], config, io)).toBe(0);
    expect(out).toEqual(['club']);
    expect(runAdmin(['page-account', 'club', '--manager', 'bob'], config, io)).toBe(0);
    expect(runAdmin(['page-account', 'carol', '--manager', 'bob'], config, io)).toBe(1);
    expect(runAdmin(['page-account', 'other', '--manager', 'club'], config, io)).toBe(1);
    expect(runAdmin(['page-account', 'other'], config, io)).toBe(2);
    expect(runAdmin(['reset-password', 'club'], config, io)).toBe(1);
    const accounts = (await world.api('GET', '/api/page-accounts', { as: 'bob' })).body.accounts;
    expect(accounts).toEqual([{ handle: 'club', name: 'The Club', managers: [{ handle: 'alice', name: 'Alice Example' }, { handle: 'bob', name: 'Bob Example' }], owner: 'alice' }]);
    // A workspace token for it works like any other.
    expect(runAdmin(['workspace-token', 'club'], config, io)).toBe(0);
    const token = out.at(-1)!;
    const res = await world.hub.shellApp.request(`${BASE}/api/check`, { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
  });
});

describe('a page account can never be signed in to', () => {
  it('refuses every password, like an unknown handle, and has no reset link', async () => {
    await create('alice', 'projectx');
    const server = world.hub.context.server!;
    // Even with a password hash forced into the row, it is not a person.
    server.db.prepare(`UPDATE users SET password = ? WHERE id = '${idFor('projectx')}'`).run(await hashPassword('a very good password'));
    const signIn = (handle: string, password: string) => world.api('POST', '/api/session', { body: { login: handle, password } });
    const page = await signIn('projectx', 'a very good password');
    const unknown = await signIn('nobody', 'a very good password');
    expect(page.status).toBe(401);
    expect(page.body).toEqual(unknown.body);
    expect(() => server.accounts.createSession(idFor('projectx'))).toThrow();
    expect(() => server.accounts.createPasswordReset(idFor('projectx'))).toThrow();
    // An invite cannot take its handle.
    const code = createInvite(server.accounts, null);
    const accept = await world.api('POST', `/api/invites/${code}/accept`, { body: { handle: 'projectx', name: 'Me', password: 'long enough password' } });
    expect(accept.body.error.code).toBe('handle_taken');
    expect(() => createInvite(server.accounts, 'projectx')).toThrow();
    // A session row for it, if one appeared, counts for nothing.
    server.db.prepare(`INSERT INTO sessions (hash, user_id, created_at, last_used_at) VALUES ('x', '${idFor('projectx')}', '2026-11-25T00:00:00Z', '2026-11-25T00:00:00Z')`).run();
    expect(server.accounts.session('x')).toBeNull();
  });
});

describe('acting for a page account', () => {
  beforeEach(async () => {
    expect((await create('alice', 'projectx')).status).toBe(201);
    expect((await create('bob', 'bobsthing', 'Bob thing')).status).toBe(201);
  });

  it('makes every request behave as the page account, and goes back', async () => {
    const cookie = freshCookie('alice');
    await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'projectx', body: { commit: 'abc1234', files: boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'Project board', pinned: [] }) }) } });
    const acted = await call(cookie, 'POST', '/api/session/act-as', { handle: 'projectx' });
    expect(acted.body).toEqual({ user: { handle: 'projectx', name: 'Project X' }, timezone: null, language: null, kind: 'page', actor: { handle: 'alice', name: 'Alice Example' } });
    expect((await call(cookie, 'GET', '/api/me')).body).toMatchObject({ user: { handle: 'projectx' }, actor: { handle: 'alice' } });
    expect((await call(cookie, 'GET', '/api/board')).body).toMatchObject({ user: 'projectx', board: { title: 'Project board' } });
    // Its lists are its own; its page is its own.
    expect((await call(cookie, 'POST', '/api/lists', { name: 'Team' })).status).toBe(201);
    expect((await world.api('GET', '/api/lists', { as: 'alice' })).body.owned).toEqual([]);
    expect((await call(cookie, 'PUT', '/api/me/page', { enabled: true })).status).toBe(200);
    expect((await world.api('GET', '/api/pages/projectx')).body.owner).toMatchObject({ handle: 'projectx', kind: 'page' });
    // The other sessions of the person are not affected.
    expect((await world.api('GET', '/api/me', { as: 'alice' })).body.user.handle).toBe('alice');
    // Back.
    expect((await call(cookie, 'DELETE', '/api/session/act-as')).body).toEqual({ user: { handle: 'alice', name: 'Alice Example' }, timezone: null, language: null });
    expect((await call(cookie, 'GET', '/api/board')).body.user).toBe('alice');
  });

  it('is refused for every account the person does not manage, with one answer', async () => {
    const cookie = freshCookie('alice');
    const refusal = await call(cookie, 'POST', '/api/session/act-as', { handle: 'nobody' });
    expect(refusal.status).toBe(404);
    for (const handle of ['bobsthing', 'bob', 'alice', 'BOBSTHING', '../bobsthing', '']) {
      expect(await call(cookie, 'POST', '/api/session/act-as', { handle })).toEqual(refusal);
    }
    expect((await call(cookie, 'GET', '/api/me')).body.user.handle).toBe('alice');
    // Every path that takes a page account's handle.
    const paths: [string, string, unknown?][] = [
      ['PATCH', '/api/page-accounts/bobsthing', { name: 'Mine now' }],
      ['PUT', '/api/page-accounts/bobsthing/managers/alice'],
      ['DELETE', '/api/page-accounts/bobsthing/managers/bob'],
      ['PATCH', '/api/page-accounts/bob', { name: 'Mine now' }],
      ['PUT', '/api/page-accounts/bob/managers/alice'],
    ];
    const answer = await call(cookie, 'PATCH', '/api/page-accounts/nobody', { name: 'x' });
    for (const [method, path, body] of paths) expect(await call(cookie, method, path, body)).toEqual(answer);
    expect(world.hub.context.server!.accounts.managers(idFor('bobsthing')).map((m) => m.id)).toEqual([idFor('bob')]);
    expect(world.hub.context.server!.accounts.user(idFor('bobsthing'))?.name).toBe('Bob thing');
    // A workspace token cannot switch, even its own account's.
    expect((await world.api('POST', '/api/session/act-as', { token: 'alice', body: { handle: 'projectx' } })).status).toBe(403);
  });

  it('cannot reach further from inside a page account', async () => {
    const cookie = freshCookie('alice');
    await call(cookie, 'POST', '/api/session/act-as', { handle: 'projectx' });
    // Switching on goes by the person, not by the account: Bob's thing stays out of reach.
    expect((await call(cookie, 'POST', '/api/session/act-as', { handle: 'bobsthing' })).status).toBe(404);
    // A page account created from inside one is managed by the person.
    expect((await call(cookie, 'POST', '/api/page-accounts', { handle: 'second', name: 'Second' })).body.managers).toEqual([{ handle: 'alice', name: 'Alice Example' }]);
    // The account is not a manager of anything, and cannot be added as one.
    expect((await world.api('PUT', '/api/page-accounts/bobsthing/managers/projectx', { as: 'bob' })).body.error.code).toBe('unknown_user');
    // Nor is somebody on another server; the full address on this one names the person.
    expect((await world.api('PUT', `/api/page-accounts/bobsthing/managers/${encodeURIComponent('alice@example.org')}`, { as: 'bob' })).body.error.code).toBe('other_server');
    // The page accounts listed while acting are the person's.
    expect((await call(cookie, 'GET', '/api/page-accounts')).body.accounts.map((a: { handle: string }) => a.handle)).toEqual(['projectx', 'second']);
  });

  it('ends at once when the person stops managing the account', async () => {
    const cookie = freshCookie('alice');
    expect((await world.api('PUT', '/api/page-accounts/projectx/managers/carol', { as: 'alice' })).status).toBe(200);
    const carol = freshCookie('carol');
    expect((await call(carol, 'POST', '/api/session/act-as', { handle: 'projectx' })).status).toBe(200);
    expect((await call(carol, 'GET', '/api/board')).body.user).toBe('projectx');
    // Alice removes Carol: Carol's very next request is Carol's own.
    expect((await call(cookie, 'DELETE', '/api/page-accounts/projectx/managers/carol')).status).toBe(200);
    expect((await call(carol, 'GET', '/api/board')).body.user).toBe('carol');
    expect((await call(carol, 'POST', '/api/session/act-as', { handle: 'projectx' })).status).toBe(404);
    // The last manager stays.
    expect((await call(cookie, 'DELETE', '/api/page-accounts/projectx/managers/alice')).body.error.code).toBe('last_manager');
    // Also when the row is changed behind the hub's back (the admin CLI is another process).
    expect((await call(cookie, 'POST', '/api/session/act-as', { handle: 'projectx' })).status).toBe(200);
    world.hub.context.server!.db.prepare(`DELETE FROM page_managers WHERE account_id = '${idFor('projectx')}' AND manager_id = '${idFor('alice')}'`).run();
    expect((await call(cookie, 'GET', '/api/me')).body.user.handle).toBe('alice');
  });
});
