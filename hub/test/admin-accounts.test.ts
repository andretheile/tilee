// The administrators' list of every account on the hub (Settings, Admin, Accounts), and deleting an
// account from it: who may read it, what it holds (with where making each workspace stands, the
// workspaces to remove by hand and who has not accepted the terms), that it holds 600 accounts in one
// answer, and that the deletion is the admin command's, with its refusals in its words.

import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { parseAddress } from '../src/addresses.ts';
import type { AdminAccount, AdminAccountsResponse, AdminDeletionPreview } from '../src/shared/types.ts';
import { idFor, removeTempDirs } from './helpers.ts';
import { createMailWorld, PASSWORD, type MailWorld } from './mail-world.ts';

let world: MailWorld | null = null;

afterEach(async () => {
  await world?.close();
  world = null;
});
afterAll(removeTempDirs);

const TIMES = { logoutMs: 300, syncMs: 50, keepMs: 0, removeWaitMs: 60_000, inventoryWaitMs: 0 };

async function adminWorld(config: Record<string, unknown> = {}, times: Record<string, number> = {}): Promise<MailWorld> {
  world = await createMailWorld({ config: { registration: 'invite', pages: true, admins: ['root', 'second'], ...config }, hub: { deletionTimes: { ...TIMES, ...times } } });
  await world.person('root', 'root@example.org');
  world.session('root');
  return world;
}

const list = async (w: MailWorld, as = 'root') => w.api<AdminAccountsResponse>('GET', '/api/admin/accounts', { as });
const byHandle = (accounts: readonly AdminAccount[], handle: string) => accounts.find((a) => a.handle === handle)!;

describe('who may read the list', () => {
  it('an administrator from their own board only; never cached', async () => {
    const w = await adminWorld();
    await w.person('quentin', 'quentin@example.org');
    w.session('quentin');
    expect((await w.api('POST', '/api/page-accounts', { as: 'root', body: { handle: 'rootclub', name: 'Root club' } })).status).toBe(201);

    expect((await w.api('GET', '/api/admin/accounts')).status).toBe(401);
    expect((await w.api('GET', '/api/admin/accounts', { token: 'root' })).status).toBe(403);
    const other = await list(w, 'quentin');
    expect([other.status, other.body]).toMatchObject([403, { error: { code: 'not_admin' } }]);
    expect(other.text).not.toContain('example.org');

    const res = await w.request('GET', '/api/admin/accounts', { as: 'root' });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');

    // Acting for a page account, the session is the page account's, which is no administrator.
    expect((await w.api('POST', '/api/session/act-as', { as: 'root', body: { handle: 'rootclub' } })).status).toBe(200);
    for (const path of ['/api/admin/accounts', '/api/admin/accounts/quentin/deletion']) {
      const acting = await w.api('GET', path, { as: 'root' });
      expect([acting.status, acting.body.error?.code], path).toEqual([403, 'not_admin']);
      expect(acting.text).not.toContain('example.org');
    }
    const deleting = await w.api('DELETE', '/api/admin/accounts/quentin', { as: 'root', body: { handle: 'quentin', password: PASSWORD } });
    expect([deleting.status, deleting.body.error?.code]).toEqual([403, 'not_admin']);
    const removed = await w.api('DELETE', '/api/admin/workspace-removals/quentin', { as: 'root' });
    expect([removed.status, removed.body.error?.code]).toEqual([403, 'not_admin']);
    expect(w.hub.context.server!.accounts.deletions()).toEqual([]);
  });
});

describe('what the list holds', () => {
  it('every account, newest first: name, address, kind and managers, how it came, workspace, last seen, state', async () => {
    // syncMs 0: the hub carries out a mark only when told, so that an account being deleted is seen.
    const w = await adminWorld({}, { syncMs: 0 });
    const server = w.hub.context.server!;
    const accounts = server.accounts;
    // An invitation from the page, by root.
    const invited = await w.api('POST', '/api/admin/invitations', { as: 'root', body: { note: 'for Hana' } });
    expect(invited.status).toBe(201);
    const code = (invited.body.link as string).split('/').at(-1)!;
    expect(accounts.acceptInvite(code, { handle: 'hana', name: 'Hana Example', password: 'x' }, { onboarding: true }).ok).toBe(true);
    accounts.setAddress(idFor('hana'), parseAddress('hana@example.org')!);
    // One of the admin command's (an invitation without a maker), without an address.
    await w.person('ivo');
    // One that registered by itself.
    const open = accounts.createOpenAccount(
      { handle: 'jola', name: 'Jola', password: 'x' },
      { registration: 'open', maxAccounts: 1000, address: { lookup: 'jola@example.org', display: 'Jola@example.org' } },
    );
    expect(open.ok).toBe(true);
    // A page account of hana's, which ivo manages too; hana made it first, so she is its owner.
    w.session('hana');
    expect((await w.api('POST', '/api/page-accounts', { as: 'hana', body: { handle: 'hanaclub', name: 'Hana club' } })).status).toBe(201);
    expect((await w.api('PUT', '/api/page-accounts/hanaclub/managers/ivo', { as: 'hana' })).status).toBe(200);
    // ivo is suspended; jola's runner reported once.
    accounts.setSuspended(idFor('ivo'), true);
    server.runnersSeen.touch(idFor('jola'), true);

    // Made a minute apart, in this order.
    const made = server.db.prepare('UPDATE users SET created_at = ? WHERE id = ?');
    ['root', 'hana', 'ivo', 'jola', 'hanaclub'].forEach((id, i) => made.run(new Date(Date.UTC(2026, 11, 1, 10, i)).toISOString(), idFor(id)));

    const res = await list(w);
    expect(res.status).toBe(200);
    expect(res.body.maxAccounts).toBe(1000);
    // Nothing waits to be removed; without terms of use, not even the key.
    expect(res.body.removals).toEqual([]);
    expect(res.body).not.toHaveProperty('terms');
    expect(res.body.accounts.map((a) => a.handle)).toEqual(['hanaclub', 'jola', 'ivo', 'hana', 'root']);
    expect(byHandle(res.body.accounts, 'hana')).toMatchObject({
      name: 'Hana Example',
      kind: 'person',
      managers: [],
      address: { display: 'hana@example.org', confirmedAt: expect.any(String) },
      came: { how: 'invitation', by: 'root', recorded: true },
      // Without a provisioner nothing makes it: `none`, and no AI yet.
      workspace: { mode: 'provisioned', sleep: null, setup: { state: 'none' }, agentConnected: false },
      lastSeen: expect.any(String),
      state: 'active',
      admin: false,
    });
    expect(byHandle(res.body.accounts, 'ivo')).toMatchObject({ address: null, came: { how: 'invitation', by: null, recorded: true }, state: 'suspended', lastSeen: null });
    expect(byHandle(res.body.accounts, 'jola')).toMatchObject({
      address: { display: 'Jola@example.org' },
      came: { how: 'registration' },
      // A board on the hub has no workspace to make.
      workspace: { mode: 'hub', runnerSeen: expect.any(String), setup: null, agentConnected: null },
    });
    expect(byHandle(res.body.accounts, 'hanaclub')).toMatchObject({ kind: 'page', managers: ['hana', 'ivo'], came: { how: 'page' }, address: null });
    expect(byHandle(res.body.accounts, 'root')).toMatchObject({ admin: true, lastSeen: expect.any(String) });

    // An invitation's record goes 90 days after it was used; the onboarding still says one made it.
    server.db.prepare(`DELETE FROM invites WHERE used_by = '${idFor('hana')}'`).run();
    expect(byHandle((await list(w)).body.accounts, 'hana').came).toEqual({ how: 'invitation', by: null, recorded: false });

    // Being deleted: listed, marked so, until its row goes.
    expect(accounts.beginDeletion(idFor('jola'), { by: 'admin', pageAccounts: [] }).ok).toBe(true);
    expect(byHandle((await list(w)).body.accounts, 'jola').state).toBe('deleting');
    // Asked to delete it again: the admin command's words.
    const again = await w.api('DELETE', '/api/admin/accounts/jola', { as: 'root', body: { handle: 'jola', password: PASSWORD } });
    expect([again.status, again.body.error?.code, again.body.error?.message]).toEqual([409, 'deleting', '"jola" is being deleted already; the running hub finishes it (users shows it as [being deleted] until then).']);
  });

  it('holds 600 accounts (MAX_ACCOUNTS) in one answer', async () => {
    const w = await adminWorld({ maxAccounts: 600 });
    const accounts = w.hub.context.server!.accounts;
    for (let i = 1; i < 600; i++) {
      const made = accounts.createOpenAccount(
        { handle: `person${i}`, name: `Person ${i}`, password: 'x' },
        { registration: 'open', maxAccounts: 600, address: { lookup: `person${i}@example.org`, display: `person${i}@example.org` } },
      );
      expect(made.ok).toBe(true);
    }
    const started = performance.now();
    const res = await list(w);
    const took = performance.now() - started;
    expect(res.status).toBe(200);
    expect(res.body.accounts).toHaveLength(600);
    expect(res.body.accounts.filter((a) => a.address !== null)).toHaveLength(600);
    // One query, not one per row (boards on the hub ask nothing more): well within a second on any machine.
    expect(took).toBeLessThan(1000);
  });
});

describe('the builder switch', () => {
  it('an administrator switches a person off and on: the list and the person\'s /api/me say so, their pages hear it; their own account too; a page account has none', async () => {
    const w = await adminWorld();
    await w.person('quentin', 'quentin@example.org');
    w.session('quentin');
    expect((await w.api('POST', '/api/page-accounts', { as: 'quentin', body: { handle: 'qclub', name: 'Q club' } })).status).toBe(201);

    const before = (await list(w)).body.accounts;
    expect(byHandle(before, 'quentin').builder).toBe(true);
    expect(byHandle(before, 'root').builder).toBe(true);
    // A page account has no switch of its own.
    expect(byHandle(before, 'qclub')).not.toHaveProperty('builder');

    const off = await w.api<AdminAccountsResponse>('PUT', '/api/admin/accounts/quentin/builder', { as: 'root', body: { on: false } });
    expect(off.status).toBe(200);
    expect(byHandle(off.body.accounts, 'quentin').builder).toBe(false);
    expect((await w.api('GET', '/api/me', { as: 'quentin' })).body).toMatchObject({ noBuilder: true });
    expect((await w.api('POST', '/api/chat/messages', { as: 'quentin', body: { text: 'Make me a tile', conversation: 'builder' } })).body.error?.code).toBe('builder_off');

    const on = await w.api<AdminAccountsResponse>('PUT', '/api/admin/accounts/quentin/builder', { as: 'root', body: { on: true } });
    expect(byHandle(on.body.accounts, 'quentin').builder).toBe(true);
    expect((await w.api('GET', '/api/me', { as: 'quentin' })).body).not.toHaveProperty('noBuilder');

    // The administrator's own account: no special case.
    const own = await w.api<AdminAccountsResponse>('PUT', '/api/admin/accounts/root/builder', { as: 'root', body: { on: false } });
    expect(byHandle(own.body.accounts, 'root').builder).toBe(false);
    expect((await w.api('GET', '/api/me', { as: 'root' })).body).toMatchObject({ admin: true, noBuilder: true });
    // Still an administrator: switched on again from the same page.
    expect(byHandle((await w.api<AdminAccountsResponse>('PUT', '/api/admin/accounts/root/builder', { as: 'root', body: { on: true } })).body.accounts, 'root').builder).toBe(true);

    const page = await w.api('PUT', '/api/admin/accounts/qclub/builder', { as: 'root', body: { on: false } });
    expect([page.status, page.body.error?.code]).toEqual([409, 'not_a_person']);
    const unknown = await w.api('PUT', '/api/admin/accounts/nobody/builder', { as: 'root', body: { on: false } });
    expect([unknown.status, unknown.body.error?.code]).toEqual([404, 'unknown_account']);
    for (const body of [{}, { on: 'off' }, { on: false, handle: 'x' }, '{ nope']) {
      expect((await w.api('PUT', '/api/admin/accounts/quentin/builder', { as: 'root', body })).status, JSON.stringify(body)).toBe(400);
    }
  });

  it('not an administrator: 403 not_admin, and nothing changes; acting for a page account neither', async () => {
    const w = await adminWorld();
    await w.person('quentin', 'quentin@example.org');
    w.session('quentin');
    const other = await w.api('PUT', '/api/admin/accounts/root/builder', { as: 'quentin', body: { on: false } });
    expect([other.status, other.body.error?.code]).toEqual([403, 'not_admin']);
    expect((await w.api('PUT', '/api/admin/accounts/root/builder', { body: { on: false } })).status).toBe(401);
    expect((await w.api('POST', '/api/page-accounts', { as: 'root', body: { handle: 'rootclub', name: 'Root club' } })).status).toBe(201);
    expect((await w.api('POST', '/api/session/act-as', { as: 'root', body: { handle: 'rootclub' } })).status).toBe(200);
    const acting = await w.api('PUT', '/api/admin/accounts/quentin/builder', { as: 'root', body: { on: false } });
    expect([acting.status, acting.body.error?.code]).toEqual([403, 'not_admin']);
    const server = w.hub.context.server!;
    expect(server.accounts.hasBuilder(idFor('root'))).toBe(true);
    expect(server.accounts.hasBuilder(idFor('quentin'))).toBe(true);
  });
});

describe('deleting an account from the list', () => {
  const del = (w: MailWorld, handle: string, body: unknown, as = 'root') => w.api('DELETE', `/api/admin/accounts/${handle}`, { as, body });

  it('refuses what the admin command refuses, in its words; its own account; a handle typed wrong; a wrong password; nothing is marked', async () => {
    const w = await adminWorld();
    const server = w.hub.context.server!;
    await w.person('second');
    await w.person('quentin', 'quentin@example.org');
    w.session('quentin');
    expect((await w.api('POST', '/api/page-accounts', { as: 'quentin', body: { handle: 'quentinclub', name: 'Club' } })).status).toBe(201);

    const refusal = async (handle: string, body: unknown) => {
      const res = await del(w, handle, body);
      return [res.status, res.body.error?.code, res.body.error?.message];
    };
    expect(await refusal('nobody', { handle: 'nobody', password: PASSWORD })).toEqual([404, 'unknown_account', 'Failed: there is no account "nobody"']);
    // Another administrator, and one's own account: both are named in ADMINS.
    expect(await refusal('second', { handle: 'second', password: PASSWORD })).toEqual([409, 'administrator', 'Refused: "second" is named in ADMINS. Take it out of ADMINS and restart the hub first.']);
    expect(await refusal('root', { handle: 'root', password: PASSWORD })).toEqual([409, 'administrator', 'Refused: "root" is named in ADMINS. Take it out of ADMINS and restart the hub first.']);
    // The last manager of a page account, without naming it.
    const last = await del(w, 'quentin', { handle: 'quentin', password: PASSWORD });
    expect(last.status).toBe(409);
    expect(last.body).toMatchObject({
      error: { code: 'last_manager', message: 'Refused: "quentin" is the last manager of the page accounts quentinclub, which would be deleted with it. Give --with-page-accounts to delete them too, or give them another manager first.' },
      pageAccounts: ['quentinclub'],
    });
    // Named, but others than those that go.
    expect(await refusal('quentin', { handle: 'quentin', password: PASSWORD, pageAccounts: ['otherclub'] })).toEqual([409, 'page_accounts_changed', 'Refused: its page accounts changed meanwhile (quentinclub); try again.']);
    expect(await refusal('quentin', { handle: 'quentn', password: PASSWORD, pageAccounts: ['quentinclub'] })).toEqual([400, 'handle_mismatch', 'The handle did not match: nothing was deleted.']);
    expect((await refusal('quentin', { handle: 'quentin', password: 'not the password at all', pageAccounts: ['quentinclub'] }))[1]).toBe('bad_credentials');
    expect((await refusal('quentin', { handle: 'quentin', pageAccounts: ['quentinclub'] }))[1]).toBe('password_required');
    expect((await refusal('quentin', { handle: 'quentin', password: PASSWORD, extra: 1 }))[1]).toBe('invalid_body');
    // Another origin, no origin, and a token.
    expect((await w.api('DELETE', '/api/admin/accounts/quentin', { as: 'root', body: { handle: 'quentin', password: PASSWORD, pageAccounts: ['quentinclub'] }, headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect((await w.api('DELETE', '/api/admin/accounts/quentin', { as: 'root', body: { handle: 'quentin', password: PASSWORD, pageAccounts: ['quentinclub'] }, noOrigin: true })).status).toBe(403);
    expect((await w.api('DELETE', '/api/admin/accounts/quentin', { token: 'root', body: { handle: 'quentin', password: PASSWORD, pageAccounts: ['quentinclub'] } })).status).toBe(403);
    // Not an administrator.
    expect((await del(w, 'root', { handle: 'root', password: PASSWORD }, 'quentin')).status).toBe(403);
    expect(server.accounts.deletions()).toEqual([]);

    // The preview says the same.
    const preview = (handle: string) => w.api<AdminDeletionPreview>('GET', `/api/admin/accounts/${handle}/deletion`, { as: 'root' });
    expect((await preview('second')).body.refusal).toEqual({ code: 'administrator', message: 'Refused: "second" is named in ADMINS. Take it out of ADMINS and restart the hub first.' });
    expect((await preview('nobody')).status).toBe(404);
  });

  it('deletes a person with the page accounts that go with them, as the command does: the log names the administrator, never the address; the person gets the mail of the server\'s deletion', async () => {
    const w = await adminWorld();
    const server = w.hub.context.server!;
    await w.person('quentin', 'quentin@example.org');
    await w.person('rosa');
    w.session('quentin');
    w.session('rosa');
    expect((await w.api('POST', '/api/page-accounts', { as: 'quentin', body: { handle: 'quentinclub', name: 'Club' } })).status).toBe(201);
    expect((await w.api('POST', '/api/page-accounts', { as: 'rosa', body: { handle: 'sharedclub', name: 'Shared' } })).status).toBe(201);
    expect((await w.api('PUT', '/api/page-accounts/sharedclub/managers/quentin', { as: 'rosa' })).status).toBe(200);
    server.accounts.moveWorkspace(idFor('quentin'), 'byo');
    // Shares: one tile of his with everyone and on his page (one tile), one of the club's, one of rosa's.
    const share = server.db.prepare('INSERT INTO instance_shares (owner_id, widget) VALUES (?, ?)');
    share.run(idFor('quentin'), 'todo');
    server.db.prepare('INSERT INTO page_shares (owner_id, widget) VALUES (?, ?)').run(idFor('quentin'), 'todo');
    share.run(idFor('quentinclub'), 'news');
    share.run(idFor('rosa'), 'todo');

    const preview = await w.api<AdminDeletionPreview>('GET', '/api/admin/accounts/quentin/deletion', { as: 'root' });
    expect(preview.body).toMatchObject({ handle: 'quentin', kind: 'person', pageAccounts: ['quentinclub'], sharedTiles: 2, refusal: null });
    expect(preview.body.workspaces).toEqual([
      { handle: 'quentin', mode: 'byo' },
      { handle: 'quentinclub', mode: 'provisioned' },
    ]);

    const gone = await del(w, 'quentin', { handle: 'Quentin', password: PASSWORD, pageAccounts: ['quentinclub'] });
    expect([gone.status, gone.body]).toEqual([202, { deleted: ['quentin', 'quentinclub'] }]);
    expect(w.log).toContain('account.deleting @quentin by admin @root, with its page accounts @quentinclub');
    await server.deletions.settled();
    await w.settle();
    expect(server.accounts.user(idFor('quentin'))).toBeNull();
    expect(server.accounts.user(idFor('quentinclub'))).toBeNull();
    // rosa's page account stays, without him.
    expect(server.accounts.user(idFor('sharedclub'))).toBeTruthy();
    expect(server.accounts.ownerOf(idFor('sharedclub'))).toBe(idFor('rosa'));
    const mails = (await w.mailsTo('quentin@example.org')).filter((m) => /account was deleted/.test(m.subject));
    expect(mails).toHaveLength(1);
    expect(mails[0]!.text).toContain('was deleted by the person who runs Example.');
    expect(w.log.some((line) => line.includes('quentin@example.org'))).toBe(false);
    expect((await list(w)).body.accounts.map((a) => a.handle)).not.toContain('quentin');
  });

  it('deletes a page account alone, whoever manages it; its managers stay', async () => {
    const w = await adminWorld();
    const server = w.hub.context.server!;
    await w.person('rosa', 'rosa@example.org');
    await w.person('sven');
    w.session('rosa');
    expect((await w.api('POST', '/api/page-accounts', { as: 'rosa', body: { handle: 'rosaclub', name: 'Club' } })).status).toBe(201);
    expect((await w.api('PUT', '/api/page-accounts/rosaclub/managers/sven', { as: 'rosa' })).status).toBe(200);
    const preview = await w.api<AdminDeletionPreview>('GET', '/api/admin/accounts/rosaclub/deletion', { as: 'root' });
    expect(preview.body).toMatchObject({ kind: 'page', pageAccounts: [], refusal: null });
    const gone = await del(w, 'rosaclub', { handle: 'rosaclub', password: PASSWORD });
    expect([gone.status, gone.body]).toEqual([202, { deleted: ['rosaclub'] }]);
    expect(w.log).toContain('account.deleting @rosaclub by admin @root');
    await server.deletions.settled();
    expect(server.accounts.user(idFor('rosaclub'))).toBeNull();
    expect(server.accounts.user(idFor('rosa'))).toBeTruthy();
    expect(server.accounts.user(idFor('sven'))).toBeTruthy();
    // A page account gets no mail, and its managers none either.
    await w.settle();
    expect((await w.mailsTo('rosa@example.org')).filter((m) => /deleted/.test(m.subject))).toEqual([]);
  });
});
