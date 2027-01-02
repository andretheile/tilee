// The administrators' list of every account on the server, and what they do there: take the builder from a
// person, and delete an account as the operator's command does.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { publish, REPORT } from '../support/board.ts';
import { createMailWorld, PASSWORD, type MailWorld } from '../support/mail-world.ts';
import { codeOf, proven, signUp } from '../support/sign-up.ts';
import type { AdminAccount, AdminAccountsResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { DAY_MS } from '../support/world.ts';

let world: MailWorld;
beforeEach(async () => {
  world = await createMailWorld({ env: { ADMINS: 'ruth,second' }, waits: { 'deletion-logout': 300 } });
  for (const handle of ['ruth', 'quentin', 'rosa']) await world.person(handle, `${handle}@example.org`);
});
afterEach(() => world.close());

const answer = ({ status, body }: { status: number; body: any }) => [status, body.error?.code];
const list = async () => (await world.api<AdminAccountsResponse>('GET', '/api/admin/accounts', { as: 'ruth' })).body;
const row = async (handle: string) => (await list()).accounts.find((account) => account.handle === handle) as AdminAccount;
const makesPage = async (as: string, handle: string, ...managers: string[]) => {
  expect((await world.api('POST', '/api/page-accounts', { as, body: { handle, name: handle } })).status).toBe(201);
  for (const manager of managers) expect((await world.api('PUT', `/api/page-accounts/${handle}/managers/${manager}`, { as })).status).toBe(200);
};

it('is for an administrator on a board of their own, and is kept nowhere', async () => {
  const paths = [
    ['GET', '/api/admin/accounts'],
    ['GET', '/api/admin/accounts/quentin/deletion'],
    ['PUT', '/api/admin/accounts/quentin/builder', { on: false }],
    ['DELETE', '/api/admin/accounts/quentin', { handle: 'quentin', password: PASSWORD }],
    ['DELETE', '/api/admin/workspace-removals/quentin'],
  ] as const;
  const everywhere = async (init: { as?: string; token?: string }, refused: unknown[]) => {
    for (const [method, path, body] of paths) {
      const res = await world.api(method, path, { ...init, body });
      expect([method, path, ...answer(res)]).toEqual([method, path, ...refused]);
      expect(res.text).not.toContain('example.org');
    }
  };
  await everywhere({}, [401, 'not_signed_in']);
  await everywhere({ as: 'quentin' }, [403, 'not_admin']);
  await everywhere({ token: 'ruth' }, [403, 'token_not_allowed']);
  await makesPage('ruth', 'ruthclub');
  expect((await world.api('GET', '/api/admin/accounts', { as: 'ruth' })).headers.get('cache-control')).toBe('no-store');
  await world.api('POST', '/api/session/act-as', { as: 'ruth', body: { handle: 'ruthclub' } });
  await everywhere({ as: 'ruth' }, [403, 'not_admin']);
  await world.api('DELETE', '/api/session/act-as', { as: 'ruth' });
  expect(await row('quentin')).toMatchObject({ state: 'active', builder: true });
});

describe('the list', () => {
  it('has every account, the newest first: who it is, how it came, how its workspace is, when it was there and how it stands', async () => {
    await world.close();
    world = await createMailWorld({ env: { ADMINS: 'ruth', REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
    const minute = () => world.pass(60_000);
    await world.person('ruth', 'ruth@example.org');
    await minute();
    // Invited from the page, invited by the operator, and come by themselves.
    const { link } = (await world.api('POST', '/api/admin/invitations', { as: 'ruth', body: { note: 'for Hana' } })).body;
    expect((await signUp(await proven(world, 'hana@example.org', { code: codeOf(link) }), { handle: 'hana', name: 'Hana Example' })).status).toBe(201);
    await world.session('hana');
    await minute();
    await world.person('ivo');
    await minute();
    expect((await signUp(await proven(world, 'Jola@example.org'), { handle: 'jola' })).status).toBe(201);
    await minute();
    await makesPage('hana', 'hanaclub', 'ivo');
    await world.admin('suspend', 'ivo');
    await world.runner('jola');

    const { accounts, maxAccounts, removals, terms } = await list();
    expect([maxAccounts, removals, terms]).toEqual([1000, [], undefined]);
    expect(accounts.map(({ handle }) => handle)).toEqual(['hanaclub', 'jola', 'ivo', 'hana', 'ruth']);
    const time = expect.stringMatching(/^\d{4}-\d\d-\d\dT/);
    const person = { kind: 'person', managers: [], admin: false, state: 'active', builder: true, createdAt: time };
    expect(accounts[4]).toMatchObject({ ...person, admin: true, address: { display: 'ruth@example.org', confirmedAt: time }, lastSeen: time });
    expect(accounts[3]).toMatchObject({ ...person, name: 'Hana Example', address: { display: 'hana@example.org' }, came: { how: 'invitation', by: 'ruth', recorded: true }, lastSeen: time });
    expect(accounts[2]).toMatchObject({ ...person, address: null, came: { how: 'invitation', by: null, recorded: true }, state: 'suspended', lastSeen: null, workspace: { mode: 'provisioned', setup: { state: 'none' }, runnerSeen: null } });
    expect(accounts[1]).toMatchObject({ ...person, address: { display: 'Jola@example.org' }, came: { how: 'registration' }, workspace: { runnerSeen: time } });
    expect(accounts[0]).toMatchObject({ kind: 'page', managers: ['hana', 'ivo'], address: null, came: { how: 'page' } });
    // A page account has no switch of its own for the builder.
    expect(accounts[0]).not.toHaveProperty('builder');
  });

  it('knows of an account that it came by an invitation also when that is forgotten, 90 days after it was used', async () => {
    const { link } = (await world.api('POST', '/api/admin/invitations', { as: 'ruth', body: {} })).body;
    expect((await signUp(await proven(world, 'hana@example.org', { code: codeOf(link) }), { handle: 'hana' })).status).toBe(201);
    expect((await row('hana')).came).toEqual({ how: 'invitation', by: 'ruth', recorded: true });
    await world.pass(91 * DAY_MS);
    await world.session('ruth');
    await world.api('GET', '/api/admin/new-accounts', { as: 'ruth' });
    expect((await row('hana')).came).toEqual({ how: 'invitation', by: null, recorded: false });
  });

  it('is one answer, however many there are', async () => {
    const columns = (world.db.prepare("SELECT name FROM pragma_table_info('users') WHERE name NOT IN ('id', 'handle')").all() as { name: string }[]).map(({ name }) => name).join(', ');
    world.db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 600)
      INSERT INTO users (id, handle, ${columns}) SELECT 100000000000000 + i, 'person' || i, ${columns} FROM n, users WHERE handle = 'rosa'`);
    const started = performance.now();
    const { accounts } = await list();
    // Not one question to the database for each.
    expect(performance.now() - started).toBeLessThan(1000);
    expect(accounts).toHaveLength(603);
  });
});

describe('the builder of a person', () => {
  const turns = (handle: string, body: unknown) => world.api('PUT', `/api/admin/accounts/${handle}/builder`, { as: 'ruth', body });
  const without = async (as: string) => (await world.api('GET', '/api/me', { as })).body.noBuilder ?? false;

  it('is taken and given back, also by an administrator to themselves', async () => {
    for (const handle of ['quentin', 'ruth']) {
      const off = await turns(handle, { on: false });
      expect([off.status, off.body.accounts.find((account: AdminAccount) => account.handle === handle).builder, await without(handle)]).toEqual([200, false, true]);
      expect((await turns(handle, { on: true })).status).toBe(200);
      expect([(await row(handle)).builder, await without(handle)]).toEqual([true, false]);
    }
  });

  it('is on or off, and there is none of an account for a page', async () => {
    await makesPage('quentin', 'qclub');
    expect(answer(await turns('qclub', { on: false }))).toEqual([409, 'not_a_person']);
    expect(answer(await turns('nobody', { on: false }))).toEqual([404, 'unknown_account']);
    for (const body of [{}, { on: 'off' }, { on: false, handle: 'x' }, '{ nope']) expect((await turns('quentin', body)).status, JSON.stringify(body)).toBe(400);
    expect(await without('quentin')).toBe(false);
  });
});

describe('deleting an account there', () => {
  const deletes = (handle: string, body: Record<string, unknown> = {}, init = {}) => world.api('DELETE', `/api/admin/accounts/${handle}`, { as: 'ruth', body: { handle, password: PASSWORD, ...body }, ...init });
  const preview = (handle: string) => world.api('GET', `/api/admin/accounts/${handle}/deletion`, { as: 'ruth' });
  const gone = (...handles: string[]) => waitFor(async () => (await list()).accounts.every(({ handle }) => !handles.includes(handle)));

  it("refuses what the operator's command refuses, and in its words", async () => {
    await world.person('second');
    await makesPage('quentin', 'quentinclub');
    for (const [handle, status, code] of [['nobody', 404, 'unknown_account'], ['second', 409, 'administrator'], ['ruth', 409, 'administrator'], ['quentin', 409, 'last_manager']] as const) {
      const refused = await deletes(handle);
      expect([handle, ...answer(refused)]).toEqual([handle, status, code]);
      expect((await world.tryAdmin('delete-account', handle)).err).toEqual([refused.body.error.message]);
    }
    expect((await deletes('quentin')).body.pageAccounts).toEqual(['quentinclub']);
    expect((await preview('second')).body.refusal).toEqual({ code: 'administrator', message: (await deletes('second')).body.error.message });
    expect((await preview('nobody')).status).toBe(404);
    // The handle typed wrong, in both.
    const mistyped = await deletes('quentin', { handle: 'quentn', pageAccounts: ['quentinclub'] });
    expect(answer(mistyped)).toEqual([400, 'handle_mismatch']);
    expect((await world.adminReading('quentn\n', 'delete-account', 'quentin', '--with-page-accounts')).err.at(-1)).toBe(mistyped.body.error.message);
  });

  it('needs the password, the page accounts as they were shown, and the page itself as its origin', async () => {
    await makesPage('quentin', 'quentinclub');
    const pageAccounts = ['quentinclub'];
    for (const [body, status, code] of [
      [{ pageAccounts: ['otherclub'] }, 409, 'page_accounts_changed'],
      [{ pageAccounts, password: 'not the password at all' }, 401, 'bad_credentials'],
      [{ pageAccounts, password: undefined }, 400, 'password_required'],
      [{ pageAccounts, extra: 1 }, 400, 'invalid_body'],
    ] as const) {
      expect([body, ...answer(await deletes('quentin', body))]).toEqual([body, status, code]);
    }
    for (const init of [{ headers: { origin: 'https://evil.example' } }, { noOrigin: true }]) expect((await deletes('quentin', { pageAccounts }, init)).status).toBe(403);
    expect(await row('quentin')).toMatchObject({ state: 'active' });
  });

  it('takes a person with the page accounts that only they manage, tells them by mail, and names no address in the log', async () => {
    await makesPage('quentin', 'quentinclub');
    await makesPage('rosa', 'sharedclub', 'quentin');
    await publish(world, 'quentin');
    await publish(world, 'quentinclub');
    // One tile shown to everyone and on his page counts once.
    await world.api('PUT', '/api/me/page', { as: 'quentin', body: { enabled: true } });
    expect((await world.api('PUT', '/api/shares/todo', { as: 'quentin', body: { lists: [], instance: 'view', page: true } })).status).toBe(200);
    await world.api('POST', '/api/session/act-as', { as: 'quentin', body: { handle: 'quentinclub' } });
    expect((await world.api('PUT', '/api/shares/notes', { as: 'quentin', body: { lists: [], instance: 'view' } })).status).toBe(200);
    expect((await preview('quentin')).body).toEqual({
      handle: 'quentin',
      kind: 'person',
      pageAccounts: ['quentinclub'],
      workspaces: ['quentin', 'quentinclub'].map((handle) => ({ handle, mode: 'provisioned' })),
      sharedTiles: 2,
      refusal: null,
    });
    const deleted = await deletes('quentin', { handle: 'Quentin', pageAccounts: ['quentinclub'] });
    expect([deleted.status, deleted.body]).toEqual([202, { deleted: ['quentin', 'quentinclub'] }]);
    expect(world.logged('account.deleting')).toEqual([expect.stringMatching(/@quentin\b.*@ruth\b.*@quentinclub/)]);
    await gone('quentin', 'quentinclub');
    expect((await row('sharedclub')).managers).toEqual(['rosa']);
    const mails = (await world.mailsTo('quentin@example.org')).filter(({ subject }) => /account was deleted/.test(subject));
    expect(mails).toHaveLength(1);
    // It was not they who did it.
    expect(mails[0]!.text).toContain('The person who runs Example deleted your account @quentin');
    expect(world.log.join('\n')).not.toContain('quentin@example.org');
  });

  it('says so while it goes on, and is not begun twice', async () => {
    // Its agent has a sign-in, which the runner is asked to end.
    await world.close();
    world = await createMailWorld({ env: { ADMINS: 'ruth' }, waits: { 'deletion-logout': 2000 } });
    for (const handle of ['ruth', 'quentin']) await world.person(handle);
    await world.api('PUT', '/api/workspace/agents', { token: 'quentin', body: REPORT });
    await world.runner('quentin');
    expect((await deletes('quentin')).status).toBe(202);
    expect((await row('quentin')).state).toBe('deleting');
    expect(answer(await deletes('quentin'))).toEqual([409, 'deleting']);
    await gone('quentin');
  });

  it('takes a page account alone, whoever manages it; nobody gets a mail', async () => {
    await makesPage('rosa', 'rosaclub', 'quentin');
    expect((await preview('rosaclub')).body).toMatchObject({ kind: 'page', pageAccounts: [], refusal: null });
    const deleted = await deletes('rosaclub');
    expect([deleted.status, deleted.body]).toEqual([202, { deleted: ['rosaclub'] }]);
    await gone('rosaclub');
    expect([(await row('rosa')).state, (await row('quentin')).state]).toEqual(['active', 'active']);
    expect((await world.mailsTo('rosa@example.org')).filter(({ subject }) => /deleted/.test(subject))).toEqual([]);
  });
});
