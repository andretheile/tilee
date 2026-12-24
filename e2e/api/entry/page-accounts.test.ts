// Page accounts: accounts for a thing, that people make and manage, and act for with their own sign-in.
// Nobody signs in to one, and nobody acts for one that they do not manage.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardFiles } from '../support/board.ts';
import { PASSWORD } from '../support/mail-world.ts';
import { accept, invite } from '../support/sign-up.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
beforeEach(async () => {
  world = await createWorld();
  await world.addUsers('alice', 'bob', 'carol');
});
afterEach(closeWorlds);

const ALICE = { handle: 'alice', name: 'Alice Example' };
const code = ({ body }: { body: any }) => body.error?.code;
const create = (as: string, handle: string, name = 'Project X') => world.api('POST', '/api/page-accounts', { as, body: { handle, name } });
const manages = (as: string, account: string, manager: string) => world.api('PUT', `/api/page-accounts/${account}/managers/${encodeURIComponent(manager)}`, { as });
const actAs = (as: string, handle: string) => world.api('POST', '/api/session/act-as', { as, body: { handle } });
/** Whose board the person's session is on. */
const onBoardOf = async (as: string) => (await world.api('GET', '/api/me', { as })).body.user.handle;

describe('making one', () => {
  it('its maker owns and manages it', async () => {
    const made = await create('alice', 'projectx');
    expect([made.status, made.body]).toEqual([201, { handle: 'projectx', name: 'Project X', managers: [ALICE], owner: 'alice' }]);
    expect((await world.api('GET', '/api/page-accounts', { as: 'alice' })).body).toEqual({ accounts: [made.body], max: 5 });
    expect((await world.api('GET', '/api/page-accounts', { as: 'bob' })).body.accounts).toEqual([]);
  });

  it('needs a handle that anybody could have, and a person manages at most five', async () => {
    for (const [handle, refusal] of [['bob', 'handle_taken'], ['lists', 'reserved_handle'], ['xy', 'reserved_handle'], ['Not valid!', 'invalid_handle']]) {
      expect([handle, code(await create('alice', handle!))]).toEqual([handle, refusal]);
    }
    for (let i = 1; i <= 5; i++) expect((await create('alice', `thing${i}`)).status).toBe(201);
    expect(code(await create('alice', 'thing6'))).toBe('too_many_page_accounts');
    // Also of others' making.
    expect((await create('bob', 'bobs')).status).toBe(201);
    expect(code(await manages('bob', 'bobs', 'alice'))).toBe('too_many_page_accounts');
  });

  it('the operator makes one for a person and adds managers', async () => {
    expect(await world.admin('page-account', 'club', '--manager', 'alice', '--name', 'The Club')).toBe('club');
    await world.admin('page-account', 'club', '--manager', 'bob');
    expect((await world.api('GET', '/api/page-accounts', { as: 'bob' })).body.accounts).toEqual([{ handle: 'club', name: 'The Club', managers: [ALICE, { handle: 'bob', name: 'Bob Example' }], owner: 'alice' }]);
    // A person's handle, a manager that is none, no manager at all.
    expect((await world.tryAdmin('page-account', 'carol', '--manager', 'bob')).code).toBe(1);
    expect((await world.tryAdmin('page-account', 'other', '--manager', 'club')).code).toBe(1);
    expect((await world.tryAdmin('page-account', 'other')).code).toBe(2);
    // Its workspace has a token like any other.
    expect((await world.api('GET', '/api/check', { token: 'club' })).status).toBe(200);
  });
});

it('nobody signs in to one: whatever password, there is no link for a new one, and its handle is taken', async () => {
  await create('alice', 'projectx');
  // Even with a password in its row.
  await world.addUser('dora', 'Dora', { password: PASSWORD });
  world.db.exec("UPDATE users SET password = (SELECT password FROM users WHERE handle = 'dora') WHERE handle = 'projectx'");
  const signIn = (login: string) => world.api('POST', '/api/session', { body: { login, password: PASSWORD } });
  const [person, page, nobody] = [await signIn('dora'), await signIn('projectx'), await signIn('nobody')];
  expect([person.status, page.status, page.text]).toEqual([200, 401, nobody.text]);
  expect((await world.tryAdmin('reset-password', 'projectx')).code).toBe(1);
  expect((await world.tryAdmin('invite', '--handle', 'projectx')).code).toBe(1);
  expect(code(await accept(world, await invite(world), { handle: 'projectx' }))).toBe('handle_taken');
  // A session of its own counts for nothing.
  const cookie = await world.session('dora');
  world.db.exec("UPDATE sessions SET user_id = (SELECT id FROM users WHERE handle = 'projectx') WHERE user_id = (SELECT id FROM users WHERE handle = 'dora')");
  expect((await world.api('GET', '/api/me', { headers: { cookie } })).status).toBe(401);
});

describe('acting for one', () => {
  beforeEach(async () => {
    await create('alice', 'projectx');
    await create('bob', 'bobsthing', 'Bob thing');
  });

  it('the session is that account until the person goes back; their other sessions are not', async () => {
    const files = boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'Project board', pinned: [] }) });
    await world.api('PUT', '/api/workspace/snapshot/draft', { token: 'projectx', body: { commit: 'abc1234', files } });
    const other = await world.session('alice');
    await world.session('alice');
    expect((await actAs('alice', 'projectx')).body).toEqual({ user: { handle: 'projectx', name: 'Project X' }, timezone: null, language: null, kind: 'page', actor: ALICE });
    expect((await world.api('GET', '/api/me', { as: 'alice' })).body).toMatchObject({ user: { handle: 'projectx' }, actor: { handle: 'alice' } });
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body).toMatchObject({ user: 'projectx', board: { title: 'Project board' } });
    // Lists and the page are the account's.
    expect((await world.api('POST', '/api/lists', { as: 'alice', body: { name: 'Team' } })).status).toBe(201);
    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
    expect((await world.api('GET', '/api/pages/projectx')).body.owner).toMatchObject({ handle: 'projectx', kind: 'page' });
    const inOther = async (path: string) => (await world.api('GET', path, { headers: { cookie: other } })).body;
    expect([(await inOther('/api/me')).user.handle, (await inOther('/api/lists')).owned]).toEqual(['alice', []]);
    expect((await world.api('DELETE', '/api/session/act-as', { as: 'alice' })).body).toEqual({ user: ALICE, timezone: null, language: null });
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.user).toBe('alice');
  });

  it('is refused for every other account as for one that is not there', async () => {
    const nobody = await actAs('alice', 'nobody');
    expect(nobody.status).toBe(404);
    for (const handle of ['bobsthing', 'bob', 'alice', 'BOBSTHING', '../bobsthing', '']) expect([handle, (await actAs('alice', handle)).text]).toEqual([handle, nobody.text]);
    expect(await onBoardOf('alice')).toBe('alice');
    const refused = await world.api('PATCH', '/api/page-accounts/nobody', { as: 'alice', body: { name: 'x' } });
    expect(refused.status).toBe(404);
    for (const [method, path, body] of [
      ['PATCH', 'bobsthing', { name: 'Mine now' }],
      ['PUT', 'bobsthing/managers/alice'],
      ['DELETE', 'bobsthing/managers/bob'],
      ['PATCH', 'bob', { name: 'Mine now' }],
      ['PUT', 'bob/managers/alice'],
    ] as const) {
      const { status, text } = await world.api(method, `/api/page-accounts/${path}`, { as: 'alice', body });
      expect([method, path, status, text]).toEqual([method, path, 404, refused.text]);
    }
    expect((await world.api('GET', '/api/page-accounts', { as: 'bob' })).body.accounts).toEqual([expect.objectContaining({ name: 'Bob thing', managers: [{ handle: 'bob', name: 'Bob Example' }] })]);
  });

  it('reaches no further than the person does', async () => {
    await actAs('alice', 'projectx');
    expect((await actAs('alice', 'bobsthing')).status).toBe(404);
    // One made meanwhile is the person's, and so are those that are listed.
    expect((await create('alice', 'second', 'Second')).body.managers).toEqual([ALICE]);
    expect((await world.api('GET', '/api/page-accounts', { as: 'alice' })).body.accounts.map(({ handle }: { handle: string }) => handle)).toEqual(['projectx', 'second']);
    // Only a person of this server manages one.
    expect(code(await manages('bob', 'bobsthing', 'projectx'))).toBe('unknown_user');
    expect(code(await manages('bob', 'bobsthing', 'alice@example.org'))).toBe('other_server');
  });

  it('ends at once for somebody who manages it no more; its last manager stays', async () => {
    expect((await manages('alice', 'projectx', 'carol')).status).toBe(200);
    expect((await actAs('carol', 'projectx')).status).toBe(200);
    expect(await onBoardOf('carol')).toBe('projectx');
    const removes = (manager: string) => world.api('DELETE', `/api/page-accounts/projectx/managers/${manager}`, { as: 'alice' });
    expect((await removes('carol')).status).toBe(200);
    expect(await onBoardOf('carol')).toBe('carol');
    expect((await actAs('carol', 'projectx')).status).toBe(404);
    expect(code(await removes('alice'))).toBe('last_manager');
    // Also when another program of the operator's took them off.
    await actAs('alice', 'projectx');
    world.db.exec('DELETE FROM page_managers');
    expect(await onBoardOf('alice')).toBe('alice');
  });
});
