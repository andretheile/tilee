// Deleting an account, more edges: a gone machine's last report, a handle that only an inventory
// names, a checkpoint that a reader holds back, the data files of other accounts. The look at the raw
// bytes of every account's data file is in account-delete.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { parseAddress } from '../src/addresses.ts';
import { runAdmin, runDeleteAccount } from '../src/admin-commands.ts';
import { freePort, idFor, removeTempDirs, tempDir, waitFor } from './helpers.ts';
import { codeIn, createMailWorld, PASSWORD, type MailWorld } from './mail-world.ts';
import { inventoryOf, StandInProvisioner } from './stand-in-provisioner.ts';

const TIMES = { logoutMs: 300, syncMs: 50, keepMs: 0, removeWaitMs: 60_000, inventoryWaitMs: 0 };
const CHECKPOINTED = 'account.checkpoint: the database log is written back and emptied';
const worlds: MailWorld[] = [];
const stands: StandInProvisioner[] = [];

afterEach(async () => {
  for (const s of stands.splice(0)) await s.disconnect();
  for (const w of worlds.splice(0)) await w.close();
});

/** A hub with a provisioner's socket, ADMIN_MAIL and root as its administrator; the stand-in provisioner connected. */
async function provisioned(maxWorkspaces: number): Promise<{ w: MailWorld; stand: StandInProvisioner }> {
  const socket = path.join(await tempDir('delete-leftovers-prov-'), 'hub.sock');
  const w = await createMailWorld({
    config: { registration: 'invite', workspaceMode: 'hybrid', provisionerSocket: socket, port: await freePort(), widgetPort: await freePort(), admins: ['root'], maxWorkspaces },
    mail: { adminMail: parseAddress('root@example.org') },
    hub: { provisionSyncMs: 0, triggerTimeoutMs: 400, tokenCheckMs: 100, deletionTimes: TIMES },
  });
  worlds.push(w);
  await w.hub.start();
  const out: string[] = [];
  expect(runAdmin(['provisioner-token'], w.hub.config, { out: (line) => out.push(line), err: () => {} })).toBe(0);
  const stand = new StandInProvisioner(socket, out[0]!);
  stands.push(stand);
  expect(await stand.connect()).toBe(200);
  await w.person('root');
  w.session('root');
  w.hub.context.server!.accounts.moveWorkspace(idFor('root'), 'hub');
  return { w, stand };
}

/** The admin CLI's exit code and what it wrote. */
function admin(w: MailWorld, args: string[]): { code: number; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const code = runAdmin(args, w.hub.config, { out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out, err };
}
afterAll(removeTempDirs);

/** The needles found in the raw bytes of the given files of the data folder, in any case. */
function rawBytes(dataDir: string, files: readonly string[], needles: readonly string[]): string[] {
  const found: string[] = [];
  for (const name of files) {
    const file = path.join(dataDir, name);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file).toString('latin1').toLowerCase();
    for (const needle of needles) if (text.includes(needle.toLowerCase())) found.push(`${name}: ${needle}`);
  }
  return found;
}
const HUB_FILES = ['hub.sqlite', 'hub.sqlite-wal', 'hub.sqlite-shm'];
const dataFiles = (user: string) => ['', '-wal', '-shm'].map((suffix) => path.join('users', idFor(user), `data.sqlite${suffix}`));

// --- a gone machine -----------------------------------------------------------------------------

describe('a gone machine\'s last report can be forgotten, by the administrator', () => {
  it('the refusal says which machine and when it reported; forget-inventory refuses while it counts as connected, then forgets it, and "Removed" goes', async () => {
    const { w, stand } = await provisioned(2);
    const server = w.hub.context.server!;
    await w.person('pia', 'pia@example.org');
    w.session('pia');
    server.accounts.moveWorkspace(idFor('pia'), 'hub');
    expect((await w.api('POST', '/api/me/workspace/request-managed', { as: 'pia' })).status).toBe(202);
    const create = await stand.waitForJob((job) => job.handle === 'pia' && job.type === 'create', 4000);
    await stand.steps(create.id);
    expect((await stand.done(create.id, true)).status).toBe(200);
    expect((await stand.inventory(inventoryOf('main', ['pia']))).status).toBe(200);
    expect((await w.api('DELETE', '/api/me', { as: 'pia', body: { password: PASSWORD, handle: 'pia' } })).status).toBe(202);
    const remove = await stand.waitForJob((job) => job.handle === 'pia' && job.type === 'remove', 4000);
    expect((await stand.done(remove.id, false, 'invalid_job', 'Removals are off (PROVISION_REMOVE).')).status).toBe(200);
    await waitFor(() => (server.accounts.deletion(idFor('pia')) === null ? true : undefined), 4000);
    const reportedAt = (server.db.prepare("SELECT reported_at FROM provisioners WHERE machine = 'main'").get() as { reported_at: string }).reported_at;
    // Connected: the refusal names the machine and its report, and no command.
    const connected = await w.api('DELETE', '/api/admin/workspace-removals/pia', { as: 'root' });
    expect(connected.status).toBe(409);
    expect(connected.body).toMatchObject({ error: { code: 'workspace_still_listed' }, machine: 'main', reportedAt, connected: true, command: null });
    // Switched off: it reported a moment ago, so it still counts as connected.
    await stand.disconnect();
    const justGone = await w.api('DELETE', '/api/admin/workspace-removals/pia', { as: 'root' });
    expect(justGone.body).toMatchObject({ connected: true, command: null });
    const early = admin(w, ['forget-inventory', 'main']);
    expect(early.code).not.toBe(0);
    expect(early.err.join(' ')).toMatch(/the provisioner of the machine "main" reported .*, so it counts as connected/);
    // Twenty minutes without a report (once the hub has seen the stream end).
    await waitFor(() => (server.provisioning?.connectedTo('main') === false ? true : undefined), 4000);
    const old = new Date(Date.now() - 20 * 60_000).toISOString();
    server.db.prepare("UPDATE provisioners SET reported_at = ? WHERE machine = 'main'").run(old);
    const gone = await w.api('DELETE', '/api/admin/workspace-removals/pia', { as: 'root' });
    expect(gone.status).toBe(409);
    expect(gone.body).toMatchObject({ machine: 'main', reportedAt: old, connected: false, command: 'forget-inventory main' });
    expect(server.accounts.places(2).used).toBe(1);
    expect(admin(w, ['forget-inventory', 'nosuchbox']).err.join(' ')).toMatch(/no provisioner of the machine "nosuchbox"/);
    const forgot = admin(w, ['forget-inventory', 'main']);
    expect(forgot.code, forgot.err.join('\n')).toBe(0);
    expect(forgot.err.join(' ')).toMatch(/^Forgot the last inventory of the machine "main" \(reported .*, 1 workspace\)/);
    expect(admin(w, ['forget-inventory', 'main']).err.join(' ')).toMatch(/holds no inventory: nothing to forget/);
    // The token stays; "Removed" goes, and its place is free.
    expect(server.db.prepare("SELECT inventory, reported_at FROM provisioners WHERE machine = 'main'").get()).toEqual({ inventory: null, reported_at: null });
    expect((await w.api('DELETE', '/api/admin/workspace-removals/pia', { as: 'root' })).status).toBe(200);
    expect(server.accounts.places(2).used).toBe(0);
  });

  it('a machine whose stream this hub holds counts as connected, however old its last report', async () => {
    const { w, stand } = await provisioned(2);
    const server = w.hub.context.server!;
    expect((await stand.inventory(inventoryOf('main', ['olga']))).status).toBe(200);
    server.accounts.addWorkspaceRemoval({ handle: 'olga', deletedAt: new Date().toISOString(), until: new Date().toISOString(), reason: 'invalid_job' });
    server.db.prepare("UPDATE provisioners SET reported_at = ? WHERE machine = 'main'").run(new Date(Date.now() - 60 * 60_000).toISOString());
    const refused = await w.api('DELETE', '/api/admin/workspace-removals/olga', { as: 'root' });
    expect(refused.body).toMatchObject({ machine: 'main', connected: true, command: null });
  });
});

// --- a handle that only an inventory names -------------------------------------------------------

describe('a handle that only an inventory names', () => {
  it('the admin CLI names the machine; invite --handle with --take-listed takes it, and the invitation is accepted', async () => {
    const { w, stand } = await provisioned(5);
    const server = w.hub.context.server!;
    expect((await stand.inventory(inventoryOf('main', ['pia']))).status).toBe(200);
    expect(server.accounts.handleProblem('pia')).toBe('taken');
    expect(server.accounts.listedOnly('pia')).toMatchObject({ machine: 'main' });
    // The admin CLI names the machine, and the flag that takes it (the public answers do not: below).
    const refused = admin(w, ['invite', '--handle', 'pia']);
    expect(refused.code).not.toBe(0);
    expect(refused.err.join(' ')).toMatch(/the handle "pia" is taken: the provisioner of the machine "main" lists a workspace of that name \(its last report .*\)\. If that workspace is this person's .*, give --take-listed/);
    expect(admin(w, ['invite', '--take-listed']).err.join(' ')).toMatch(/--take-listed goes with --handle/);
    const invited = admin(w, ['invite', '--handle', 'pia', '--take-listed', '--note', 'Pia, back after the restore']);
    expect(invited.code, invited.err.join('\n')).toBe(0);
    const code = invited.out[0]!.split('/').at(-1)!;
    // Its own invitation takes the handle; nobody else's does.
    expect(server.accounts.handleProblem('pia', { exceptInvite: code })).toBeNull();
    expect(server.accounts.acceptInvite(server.accounts.createInvite(null), { handle: 'pia', name: 'Not Pia', password: 'x' }, { registration: 'invite' })).toMatchObject({ ok: false, reason: 'taken' });
    expect(server.accounts.acceptInvite(code, { handle: 'pia', name: 'Pia', password: 'x' }, { registration: 'invite', workspaceMode: 'hub' })).toMatchObject({ ok: true });
    expect(server.accounts.user(idFor('pia'))?.name).toBe('Pia');
  });

  it('the public answers (the handle check, the open sign-up, an invitation\'s sign-up, making a page account) say only that the handle is taken: no machine, no listing', async () => {
    // A machine's name is the operator's, not for strangers.
    const w = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo', pages: true } });
    worlds.push(w);
    const server = w.hub.context.server!;
    const at = new Date().toISOString();
    server.db
      .prepare('INSERT INTO provisioners (machine, token_hash, created_at, inventory, reported_at) VALUES (?, ?, ?, ?, ?)')
      .run('secret-box-7', 'a'.repeat(64), at, JSON.stringify(inventoryOf('secret-box-7', ['pia'])), at);
    await w.person('rosa', 'rosa@example.org');
    expect(server.accounts.listedOnly('pia')).toMatchObject({ machine: 'secret-box-7' });
    const quiet = (body: unknown) => {
      const text = JSON.stringify(body);
      expect(text).not.toContain('secret-box-7');
      expect(text).not.toMatch(/listed|workspace|machine/i);
    };
    /** A browser past its code: the open sign-up's, or an invitation's. */
    const signingUp = async (address: string, invite?: string) => {
      const browser = w.browser();
      expect((await browser.api('POST', '/api/codes', { purpose: 'signup', address, language: 'en', ...(invite ? { invite } : {}) })).status).toBe(202);
      expect((await browser.api('POST', '/api/codes/current/verify', { code: codeIn((await w.mailsTo(address)).at(-1)) })).status).toBe(200);
      return browser;
    };
    for (const browser of [await signingUp('stranger@example.org'), await signingUp('invited@example.org', server.accounts.createInvite(null))]) {
      // The handle check says what it says of a handle an account has.
      const listed = await browser.api('GET', '/api/signup/handle?handle=pia');
      const owned = await browser.api('GET', '/api/signup/handle?handle=rosa');
      expect(listed.body).toEqual({ ...owned.body, handle: 'pia', message: owned.body.message.replaceAll('rosa', 'pia') });
      expect(listed.body).toMatchObject({ available: false, problem: 'taken' });
      quiet(listed.body);
      const made = await browser.api('POST', '/api/signup', { handle: 'pia', name: 'Pia', password: PASSWORD, language: 'en' });
      expect(made.status).toBe(409);
      expect(made.body).toEqual({ error: { code: 'handle_taken', message: expect.any(String) } });
      quiet(made.body);
    }
    w.session('rosa');
    const page = await w.api('POST', '/api/page-accounts', { as: 'rosa', body: { handle: 'pia', name: 'Pia' } });
    expect(page.status).toBe(409);
    expect(page.body).toEqual({ error: { code: 'handle_taken', message: expect.any(String) } });
    quiet(page.body);
    expect(server.accounts.user(idFor('pia'))).toBeNull();
  });

  it('page-account takes it with --take-listed; a handle that is retired or waits in the administrators\' list stays taken with it', async () => {
    const { w, stand } = await provisioned(5);
    const server = w.hub.context.server!;
    expect((await stand.inventory(inventoryOf('main', ['club', 'olga']))).status).toBe(200);
    expect(admin(w, ['page-account', 'club', '--manager', 'root']).err.join(' ')).toMatch(/the provisioner of the machine "main" lists a workspace of that name/);
    const made = admin(w, ['page-account', 'club', '--take-listed', '--manager', 'root']);
    expect(made.code, made.err.join('\n')).toBe(0);
    expect(server.accounts.users().find((user) => user.handle === 'club')?.kind).toBe('page');
    // olga's workspace waits in the administrators' list: not only the inventory takes it.
    server.accounts.addWorkspaceRemoval({ handle: 'olga', deletedAt: new Date().toISOString(), until: new Date().toISOString(), reason: 'invalid_job' });
    expect(server.accounts.listedOnly('olga')).toBeNull();
    const olga = admin(w, ['invite', '--handle', 'olga', '--take-listed']);
    expect(olga.code).not.toBe(0);
    expect(olga.err.join(' ')).toMatch(/the handle "olga" is already taken/);
  });
});

// --- checkpoints --------------------------------------------------------------------------------

describe('a checkpoint that a reader holds back never holds the hub', () => {
  it('a reader of another connection keeps its snapshot: the tries answer at once, the loop is never held for long, and the log is emptied once the reader goes', async () => {
    const w = await createMailWorld({ config: { registration: 'invite' }, hub: { deletionTimes: { ...TIMES, checkpointMs: 200 } } });
    worlds.push(w);
    const server = w.hub.context.server!;
    await w.person('quintessa', 'Quintessa.Forensic@example.org');
    await w.person('rosa', 'rosa@example.org');
    w.session('quintessa');
    const { password } = server.db.prepare(`SELECT password FROM users WHERE id = '${idFor('quintessa')}'`).get() as { password: string };
    // Another process's connection (a second hub, a backup) in a read transaction.
    const reader = new DatabaseSync(path.join(w.dataDir, 'hub.sqlite'), { readOnly: true });
    reader.exec('BEGIN');
    reader.prepare('SELECT COUNT(*) FROM users').get();
    try {
      expect((await w.api('DELETE', '/api/me', { as: 'quintessa', body: { password: PASSWORD, handle: 'quintessa' } })).status).toBe(202);
      await server.deletions.settled();
      let last = performance.now();
      let longest = 0;
      const tick = setInterval(() => {
        const now = performance.now();
        longest = Math.max(longest, now - last);
        last = now;
      }, 10);
      // About 15 tries while the reader holds its snapshot (one that waited for it would take 5 s).
      await new Promise((resolve) => setTimeout(resolve, 3000));
      clearInterval(tick);
      expect(longest).toBeLessThan(1000);
      expect(w.log).not.toContain(CHECKPOINTED);
      // The connection's own wait is as it was.
      expect((server.db.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout).toBe(5000);
    } finally {
      reader.exec('COMMIT');
      reader.close();
    }
    await waitFor(() => (w.log.includes(CHECKPOINTED) ? true : undefined), 10_000);
    expect(rawBytes(w.dataDir, HUB_FILES, ['quintessa', idFor('quintessa'), 'Quintessa.Forensic@example.org', password])).toEqual([]);
  }, 30_000);
});

// --- the data files of other accounts ------------------------------------------------------------

describe('the data files of other accounts hold the deleted account\'s number no more', () => {
  /** quintessa writes rosa's data: some rows twice (a longer first version, freed), one that rosa writes over later. */
  const written = async (w: MailWorld) => {
    const store = w.hub.context.store;
    for (let i = 0; i < 5; i++) expect((await store.write(idFor('rosa'), `todo${i}`, JSON.stringify({ item: i, note: 'a first, much longer version of the item'.repeat(i + 1) }), { by: idFor('quintessa') })).ok).toBe(true);
    for (let i = 0; i < 5; i++) expect((await store.write(idFor('rosa'), `todo${i}`, JSON.stringify({ item: i }), { by: idFor('quintessa') })).ok).toBe(true);
    expect((await store.write(idFor('rosa'), 'todo4', JSON.stringify({ item: 4, mine: true }), { by: idFor('rosa') })).ok).toBe(true);
    expect((await store.get(idFor('rosa'), 'todo0'))?.by).toBe(idFor('quintessa'));
  };

  it('rosa\'s data.sqlite, -wal and -shm hold quintessa\'s number nowhere once the deletion is done, also not in the bytes her earlier rows left; her data stays', async () => {
    const w = await createMailWorld({ config: { registration: 'invite' }, hub: { deletionTimes: { ...TIMES, checkpointMs: 50 } } });
    worlds.push(w);
    const server = w.hub.context.server!;
    await w.person('quintessa', 'quintessa@example.org');
    await w.person('rosa', 'rosa@example.org');
    w.session('quintessa');
    await written(w);
    expect(rawBytes(w.dataDir, dataFiles('rosa'), [idFor('quintessa')]).length).toBeGreaterThan(0);
    expect((await w.api('DELETE', '/api/me', { as: 'quintessa', body: { password: PASSWORD, handle: 'quintessa' } })).status).toBe(202);
    await server.deletions.settled();
    await w.settle();
    await waitFor(() => (w.log.includes(CHECKPOINTED) ? true : undefined), 10_000);
    const store = w.hub.context.store;
    expect(await store.get(idFor('rosa'), 'todo0')).toMatchObject({ json: JSON.stringify({ item: 0 }), by: null });
    expect(await store.get(idFor('rosa'), 'todo4')).toMatchObject({ json: JSON.stringify({ item: 4, mine: true }), by: idFor('rosa') });
    expect(rawBytes(w.dataDir, dataFiles('rosa'), [idFor('quintessa')])).toEqual([]);
    // Her file still takes writes.
    expect((await store.write(idFor('rosa'), 'todo5', '{"later":true}', { by: idFor('rosa') })).ok).toBe(true);
    expect((await store.get(idFor('rosa'), 'todo5'))?.json).toBe('{"later":true}');
  }, 30_000);

  it('a file that another connection holds is tried again with the log, and scrubbed once it is let go', async () => {
    const w = await createMailWorld({ config: { registration: 'invite' }, hub: { deletionTimes: { ...TIMES, checkpointMs: 100 } } });
    worlds.push(w);
    const server = w.hub.context.server!;
    await w.person('quintessa', 'quintessa@example.org');
    await w.person('rosa', 'rosa@example.org');
    w.session('quintessa');
    await written(w);
    // Another process reads rosa's file and keeps its snapshot.
    const reader = new DatabaseSync(path.join(w.dataDir, 'users', idFor('rosa'), 'data.sqlite'), { readOnly: true });
    reader.exec('BEGIN');
    reader.prepare('SELECT COUNT(*) FROM widget_data').get();
    try {
      expect((await w.api('DELETE', '/api/me', { as: 'quintessa', body: { password: PASSWORD, handle: 'quintessa' } })).status).toBe(202);
      await server.deletions.settled();
      await new Promise((resolve) => setTimeout(resolve, 500));
      // Her rows name nobody at once; the bytes wait for the reader.
      expect((await w.hub.context.store.get(idFor('rosa'), 'todo0'))?.by).toBeNull();
    } finally {
      reader.exec('COMMIT');
      reader.close();
    }
    await waitFor(() => (rawBytes(w.dataDir, dataFiles('rosa'), [idFor('quintessa')]).length === 0 ? true : undefined), 10_000);
    expect(w.log.filter((line) => line.startsWith('account.scrub'))).toEqual([]);
  }, 30_000);

  it('a file held back for all the tries is taken up again by the next deletion, as the log says', async () => {
    const w = await createMailWorld({ config: { registration: 'invite' }, hub: { deletionTimes: { ...TIMES, checkpointMs: 5 } } });
    worlds.push(w);
    const server = w.hub.context.server!;
    await w.person('quintessa', 'quintessa@example.org');
    await w.person('rosa', 'rosa@example.org');
    await w.person('zed', 'zed@example.org');
    await written(w);
    const reader = new DatabaseSync(path.join(w.dataDir, 'users', idFor('rosa'), 'data.sqlite'), { readOnly: true });
    reader.exec('BEGIN');
    reader.prepare('SELECT COUNT(*) FROM widget_data').get();
    try {
      w.session('quintessa');
      expect((await w.api('DELETE', '/api/me', { as: 'quintessa', body: { password: PASSWORD, handle: 'quintessa' } })).status).toBe(202);
      await server.deletions.settled();
      await waitFor(() => (w.log.includes('account.scrub-held: another connection held 1 data file back; the next deletion asks again') ? true : undefined), 25_000);
    } finally {
      reader.exec('COMMIT');
      reader.close();
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(rawBytes(w.dataDir, dataFiles('rosa'), [idFor('quintessa')]).length).toBeGreaterThan(0);
    w.session('zed');
    expect((await w.api('DELETE', '/api/me', { as: 'zed', body: { password: PASSWORD, handle: 'zed' } })).status).toBe(202);
    await server.deletions.settled();
    await waitFor(() => (rawBytes(w.dataDir, dataFiles('rosa'), [idFor('quintessa')]).length === 0 ? true : undefined), 10_000);
  }, 60_000);
});

// --- small things -------------------------------------------------------------------------------

describe('what the admin CLI says of the places a deletion frees', () => {
  it('the admin CLI says "its place is free" only of the place in MAX_ACCOUNTS: a workspace the server made keeps its place until it is removed', async () => {
    const w = await createMailWorld({ config: { registration: 'invite', pages: true }, hub: { deletionTimes: { ...TIMES, syncMs: 0 } } });
    worlds.push(w);
    await w.person('pia', 'pia@example.org');
    expect(w.hub.context.server!.accounts.user(idFor('pia'))?.workspaceMode).toBe('provisioned');
    const out: string[] = [];
    const code = await runDeleteAccount(['pia'], w.hub.config, { out: (line) => out.push(line), err: () => {}, in: () => 'pia\n' }, { waitMs: 200, pollMs: 20 });
    expect(code).toBe(0);
    expect(out[0]).toBe('Marked "pia" as being deleted: nobody signs in to it any more, and its place in MAX_ACCOUNTS is free; a workspace the server made for "pia" keeps its place in MAX_WORKSPACES until it is removed.');
  });
});

// --- the hour of downloads ----------------------------------------------------------------------

describe('the hour of downloads meets a deletion', () => {
  it('the hour a person used for downloads goes with the person at the memory step, like all the hub keeps in memory of them', async () => {
    const w = await createMailWorld({ config: { registration: 'invite' }, hub: { deletionTimes: TIMES } });
    worlds.push(w);
    const server = w.hub.context.server!;
    await w.person('quentin', 'quentin@example.org');
    expect(server.tileExports.perHour.take(idFor('quentin'))).toBe(true);
    expect(server.tileExports.holds(idFor('quentin'))).toBe(true);
    w.session('quentin');
    expect((await w.api('DELETE', '/api/me', { as: 'quentin', body: { password: PASSWORD, handle: 'quentin' } })).status).toBe(202);
    await server.deletions.settled();
    await waitFor(() => (server.accounts.deletion(idFor('quentin')) === null ? true : undefined), 10_000);
    expect(server.tileExports.perHour.holds(idFor('quentin'))).toBe(false);
    expect(server.tileExports.holds(idFor('quentin'))).toBe(false);
  });
});
