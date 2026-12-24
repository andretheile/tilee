// Deleting an account, at its edges: several hub processes, a workspace that waits to be removed, page
// accounts made and deleted in a loop, the administrator's "Removed", the folders of a deleted account,
// a page account's last manager. The look at the raw bytes of the hub's database is in
// account-delete.test.ts.

import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { parseAddress } from '../src/addresses.ts';
import { runAdmin, runDeleteAccount } from '../src/admin-commands.ts';
import { PAGE_ACCOUNTS_PER_DAY, RETIRED_KEEP_MS, retiredHandleKey } from '../src/accounts.ts';
import { RETIRED_FILE } from '../src/deletions.ts';
import type { HubOptions } from '../src/hub.ts';
import { loadOrCreateSecret } from '../src/secrets.ts';
import { AccountFiles } from '../src/account-files.ts';
import { DataStore } from '../src/store.ts';
import { boardFiles, freePort, removeTempDirs, tempDir, waitFor, type EventStream } from './helpers.ts';
import { createMailWorld, PASSWORD, type MailWorld } from './mail-world.ts';
import { StandInProvisioner } from './stand-in-provisioner.ts';
import { createWorld, REPORT } from './world.ts';

const TIMES = { logoutMs: 300, syncMs: 50, keepMs: 0, removeWaitMs: 60_000, inventoryWaitMs: 0 };
const worlds: MailWorld[] = [];
const stands: StandInProvisioner[] = [];
const streams: EventStream[] = [];

afterEach(async () => {
  for (const s of streams.splice(0)) s.close();
  for (const s of stands.splice(0)) await s.disconnect();
  for (const w of worlds.splice(0)) await w.close();
});
afterAll(removeTempDirs);

const deletedMails = async (w: MailWorld, address: string) => (await w.mailsTo(address)).filter((m) => /account was deleted/.test(m.subject));
const stepsOf = (w: MailWorld, user: string) => w.log.filter((line) => line.startsWith(`account.step @${user} `)).map((line) => line.split(' ')[2]);
const retiredLine = (dataDir: string, handle: string, at: string) => `${createHmac('sha256', retiredHandleKey(loadOrCreateSecret(dataDir))).update(handle).digest('hex')} ${at}\n`;

/** A hub with a provisioner's socket, ADMIN_MAIL and root as its administrator; the stand-in provisioner connected. */
async function provisioned(maxWorkspaces: number): Promise<{ w: MailWorld; stand: StandInProvisioner }> {
  const socket = path.join(await tempDir('delete-further-prov-'), 'hub.sock');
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
  // The administrator's own account uses no place here.
  w.hub.context.server!.accounts.moveWorkspace('root', 'hub');
  return { w, stand };
}

/** A person on a hybrid server with a managed workspace made by the provisioner; then the person deletes the account and the provisioner's removals are off. */
async function managedThenDeleted(w: MailWorld, stand: StandInProvisioner, handle: string): Promise<void> {
  const server = w.hub.context.server!;
  await w.person(handle, `${handle}@example.org`);
  w.session(handle);
  server.accounts.moveWorkspace(handle, 'hub');
  const asked = await w.api('POST', '/api/me/workspace/request-managed', { as: handle });
  expect(asked.status, asked.text).toBe(202);
  const create = await stand.waitForJob((job) => job.handle === handle && job.type === 'create', 4000);
  await stand.steps(create.id);
  expect((await stand.done(create.id, true)).status).toBe(200);
  expect((await w.api('DELETE', '/api/me', { as: handle, body: { password: PASSWORD, handle } })).status).toBe(202);
  const remove = await stand.waitForJob((job) => job.handle === handle && job.type === 'remove', 4000);
  expect((await stand.done(remove.id, false, 'invalid_job', 'Removals are off (PROVISION_REMOVE).')).status).toBe(200);
  await waitFor(() => (server.accounts.deletion(handle) === null ? true : undefined), 4000);
}

describe('several hub processes', () => {
  it('one process carries out a mark, the one holding its lease: each step once, the mail once; a lease that is lost stops the work at once', async () => {
    const config = { registration: 'invite' as const, workspaceMode: 'provisioned' as const };
    const crashes: string[] = [];
    const caught = (error: Error) => crashes.push(error.message);
    process.on('uncaughtException', caught);
    try {
      // Process 1 gets the request and holds the runner; it waits long for the logout. Process 2 looks often.
      const one = await createMailWorld({ config, hub: { tokenCheckMs: 100, deletionTimes: { ...TIMES, logoutMs: 60_000, syncMs: 60_000, keepMs: 8000, leaseMs: 300 } } });
      worlds.push(one);
      const two = await createMailWorld({ config, hub: { deletionTimes: { ...TIMES, syncMs: 50, keepMs: 8000, leaseMs: 300 }, dataDir: one.dataDir } as HubOptions });
      worlds.push(two);
      await one.person('quentin', 'quentin@example.org');
      one.session('quentin');
      one.hub.context.server!.accounts.moveWorkspace('quentin', 'provisioned');
      const runner = await one.runner('quentin');
      streams.push(runner);
      expect((await one.api('PUT', '/api/workspace/agents', { token: 'quentin', body: REPORT })).status).toBe(200);
      expect((await one.api('DELETE', '/api/me', { as: 'quentin', body: { password: PASSWORD, handle: 'quentin' } })).status).toBe(202);
      await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'logout');
      // Process 2 looks many times meanwhile and does nothing: process 1 holds the lease, and renews it.
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(stepsOf(two, 'quentin')).toEqual([]);
      expect(two.hub.context.server!.accounts.deletion('quentin')?.step).toBe('marked');
      // The lease goes to another owner (a process that thought process 1 gone): process 1 stops at once,
      // without waiting for the logout's answer, and records nothing more.
      const db = two.hub.context.server!.db;
      db.prepare("UPDATE account_deletions SET lease_owner = 'another', lease_until = ? WHERE user_id = 'quentin'").run(Date.now() + 60_000);
      const stopped = Date.now();
      await one.hub.context.server!.deletions.settled();
      expect(Date.now() - stopped).toBeLessThan(2000);
      expect(stepsOf(one, 'quentin')).toEqual([]);
      // Once that lease ends, process 2 takes it and carries out every step, each once.
      db.prepare("UPDATE account_deletions SET lease_until = 0 WHERE user_id = 'quentin'").run();
      await waitFor(() => (two.log.includes('account.deleted @quentin') ? true : undefined), 15_000);
      expect(stepsOf(two, 'quentin')).toEqual(['logout', 'tokens', 'remove', 'database', 'disk', 'memory', 'workspace', 'mailed']);
      expect(stepsOf(one, 'quentin')).toEqual([]);
      await one.settle();
      await two.settle();
      expect([...(await deletedMails(one, 'quentin@example.org')), ...(await deletedMails(two, 'quentin@example.org'))]).toHaveLength(1);
      // Process 1 still had the runner's stream and timers keyed by the account: none of them ends the process.
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(crashes).toEqual([]);
    } finally {
      process.off('uncaughtException', caught);
    }
  }, 30_000);

  it('a step is recorded only over the one before it, by the lease\'s owner: an older process\'s step sets nothing back', async () => {
    const w = await createMailWorld({ config: { registration: 'invite' }, hub: { deletionTimes: { ...TIMES, syncMs: 0 }, deletionAfterStep: (_user, done) => (done === 'tokens' ? 'stop' : undefined) } });
    worlds.push(w);
    const server = w.hub.context.server!;
    await w.person('quentin', 'quentin@example.org');
    w.session('quentin');
    expect((await w.api('DELETE', '/api/me', { as: 'quentin', body: { password: PASSWORD, handle: 'quentin' } })).status).toBe(202);
    await server.deletions.settled();
    expect(server.accounts.deletion('quentin')?.step).toBe('tokens');
    // Another owner's lease: this one records nothing, and the one that holds it only over its own step.
    server.db.prepare("UPDATE account_deletions SET lease_owner = 'another', lease_until = ? WHERE user_id = 'quentin'").run(Date.now() + 60_000);
    expect(server.accounts.deletionStepIf('quentin', 'tokens', 'remove', 'me')).toBe(false);
    expect(server.accounts.deletionStepIf('quentin', 'marked', 'logout', 'another')).toBe(false);
    expect(server.accounts.deletionStepIf('quentin', 'tokens', 'remove', 'another')).toBe(true);
    expect(server.accounts.deletion('quentin')?.step).toBe('remove');
    expect(server.accounts.takeDeletionLease('quentin', 'me', Date.now(), 1000)).toBe(false);
    expect(server.accounts.endDeletion('quentin', 'another')).toBe(false);
  });

  it('a writer outside a request after the account\'s row went (a runner\'s stream in a process that had not looked yet) ends nothing', async () => {
    const config = { registration: 'invite' as const, workspaceMode: 'byo' as const };
    const crashes: string[] = [];
    const caught = (error: Error) => crashes.push(error.message);
    process.on('uncaughtException', caught);
    try {
      const one = await createMailWorld({ config, hub: { tokenCheckMs: 100, deletionTimes: { ...TIMES, syncMs: 60_000 } } });
      worlds.push(one);
      const two = await createMailWorld({ config, hub: { deletionTimes: TIMES, dataDir: one.dataDir } as HubOptions });
      worlds.push(two);
      await one.person('quentin', 'quentin@example.org');
      one.session('quentin');
      two.session('quentin');
      one.hub.context.server!.accounts.moveWorkspace('quentin', 'byo');
      const runner = await one.runner('quentin');
      streams.push(runner);
      expect((await one.api('PUT', '/api/workspace/agents', { token: 'quentin', body: REPORT })).status).toBe(200);
      // Process 2 deletes; process 1 learns of it only when its runner's token check finds the token gone.
      expect((await two.api('DELETE', '/api/me', { as: 'quentin', body: { password: PASSWORD, handle: 'quentin' } })).status).toBe(202);
      await waitFor(() => (two.log.includes('account.deleted @quentin') ? true : undefined), 10_000);
      await runner.ended;
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(crashes).toEqual([]);
      expect(one.hub.context.server!.db.prepare("SELECT COUNT(*) AS n FROM workspace_state WHERE user_id = 'quentin'").get()).toEqual({ n: 0 });
    } finally {
      process.off('uncaughtException', caught);
    }
  });
});

describe('a workspace that waits to be removed uses its place', () => {
  it('with the provisioner\'s removals off, MAX_WORKSPACES bounds the workspaces on the machine: the place is free only once the administrator says "Removed"', async () => {
    const { w, stand } = await provisioned(1);
    const server = w.hub.context.server!;
    await managedThenDeleted(w, stand, 'strangera');
    expect(server.accounts.workspaceRemovals().map((r) => r.handle)).toEqual(['strangera']);
    expect(server.accounts.places(1)).toMatchObject({ used: 1, left: 0 });
    // The next stranger is refused a managed workspace, as on a full server.
    await w.person('strangerb', 'strangerb@example.org');
    w.session('strangerb');
    server.accounts.moveWorkspace('strangerb', 'hub');
    const refused = await w.api('POST', '/api/me/workspace/request-managed', { as: 'strangerb' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('no_places_left');
    // The administrator removed it (no inventory names it): the place is free.
    expect((await w.api('DELETE', '/api/admin/workspace-removals/strangera', { as: 'root' })).status).toBe(200);
    expect(server.accounts.places(1)).toMatchObject({ used: 0, left: 1 });
    expect((await w.api('POST', '/api/me/workspace/request-managed', { as: 'strangerb' })).status).toBe(202);
  });

  it('a mark whose workspace the server made holds its place from its `remove` until that `remove` ended well', async () => {
    const { w, stand } = await provisioned(1);
    const server = w.hub.context.server!;
    await w.person('pia', 'pia@example.org');
    w.session('pia');
    server.accounts.moveWorkspace('pia', 'hub');
    expect((await w.api('POST', '/api/me/workspace/request-managed', { as: 'pia' })).status).toBe(202);
    const create = await stand.waitForJob((job) => job.handle === 'pia' && job.type === 'create', 4000);
    await stand.steps(create.id);
    expect((await stand.done(create.id, true)).status).toBe(200);
    expect((await w.api('DELETE', '/api/me', { as: 'pia', body: { password: PASSWORD, handle: 'pia' } })).status).toBe(202);
    const remove = await stand.waitForJob((job) => job.handle === 'pia' && job.type === 'remove', 4000);
    await waitFor(() => (server.accounts.user('pia') === null ? true : undefined), 4000);
    // The row is gone; the workspace is not yet.
    expect(server.accounts.places(1).left).toBe(0);
    expect((await stand.step(remove.id, 'accepted')).status).toBe(200);
    expect(server.accounts.places(1).left).toBe(0);
    expect((await stand.done(remove.id, true, null, 'Removed; the volumes are deleted on 2027-01-05T00:00:00.000Z.')).status).toBe(200);
    await waitFor(() => (server.accounts.deletion('pia') === null ? true : undefined), 4000);
    expect(server.accounts.places(1).left).toBe(1);
  });
});

describe('making and deleting page accounts in a loop', () => {
  it(`a person makes at most ${PAGE_ACCOUNTS_PER_DAY} page accounts in 24 hours, counted in the database: a restart does not begin it again; the admin CLI is not counted`, async () => {
    const config = { registration: 'invite' as const, pages: true };
    const w = await createMailWorld({ config, hub: { deletionTimes: TIMES } });
    worlds.push(w);
    const server = w.hub.context.server!;
    await w.person('mallory', 'mallory@example.org');
    w.session('mallory');
    for (let i = 0; i < PAGE_ACCOUNTS_PER_DAY; i++) {
      const handle = `club${i}`;
      expect((await w.api('POST', '/api/page-accounts', { as: 'mallory', body: { handle, name: 'x' } })).status).toBe(201);
      expect((await w.api('DELETE', `/api/page-accounts/${handle}`, { as: 'mallory', body: { password: PASSWORD, handle } })).status).toBe(202);
      await server.deletions.settled();
    }
    const refused = await w.api('POST', '/api/page-accounts', { as: 'mallory', body: { handle: 'maria', name: 'x' } });
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe('page_accounts_today');
    const retryAt = Date.parse(refused.body.retryAt as string);
    expect(retryAt).toBeGreaterThan(Date.now() + 23 * 3_600_000);
    expect(server.accounts.handleProblem('maria')).toBeNull();
    // The administrator's CLI makes one all the same.
    expect(runAdmin(['page-account', 'maria', '--manager', 'mallory'], w.hub.config, { out: () => {}, err: () => {} })).toBe(0);
    const dataDir = w.dataDir;
    worlds.splice(worlds.indexOf(w), 1);
    await w.close();
    // A restart counts the same day.
    const again = await createMailWorld({ config, hub: { deletionTimes: TIMES, dataDir } as HubOptions });
    worlds.push(again);
    again.session('mallory');
    expect((await again.api('POST', '/api/page-accounts', { as: 'mallory', body: { handle: 'thomas', name: 'x' } })).body.error.code).toBe('page_accounts_today');
    // A day later, one more.
    again.hub.context.server!.db.prepare("UPDATE page_accounts_made SET made_at = '2000-01-01T00:00:00.000Z'").run();
    expect((await again.api('POST', '/api/page-accounts', { as: 'mallory', body: { handle: 'thomas', name: 'x' } })).status).toBe(201);
  });

  it('the writer\'s name goes from other accounts\' data in pieces, the loop let run between them: 2,000 accounts', async () => {
    const dir = await tempDir('delete-further-writers-');
    const files = new AccountFiles(dir);
    const store = new DataStore(files);
    for (let i = 0; i < 2000; i++) await store.write(`user${i}`, 'todo', '{"a":1}', { by: i % 2 === 0 ? 'quentin' : `user${i}` });
    await files.close();
    const fresh = new AccountFiles(dir);
    // How late a timer of 5 ms comes while it runs: the loop's longest hold.
    const delay = monitorEventLoopDelay({ resolution: 5 });
    delay.enable();
    let ticks = 0;
    const ticker = setInterval(() => ticks++, 5);
    const started = performance.now();
    const done = await fresh.forgetPerson({ id: 'quentin', handle: 'quentin' }, ['user4', 'user6'], true);
    const ms = performance.now() - started;
    clearInterval(ticker);
    delay.disable();
    const nobody = await fresh.forgetPerson({ id: 'nobodywrote', handle: 'nobodywrote' }, [], true);
    await fresh.close();
    console.log(
      `the writer's name out of 2,000 accounts' data files: ${done.changed} rows changed in ${ms.toFixed(0)} ms in all; the loop's longest delay ${(delay.max / 1e6).toFixed(1)} ms, ${ticks} timer ticks ran meanwhile`,
    );
    expect(done.changed).toBe(1000);
    expect(nobody.changed).toBe(0);
    // One account's file at a time: each piece far below a second, where the whole takes twenty seconds and more.
    // (The bounds leave room for a machine that runs other suites beside this one: a piece of 10 ms was seen to take 220 ms there.)
    expect(delay.max / 1e6).toBeLessThan(1000);
    expect(ticks).toBeGreaterThan(100);
    const after = new AccountFiles(dir);
    const check = new DataStore(after);
    expect((await check.get('user0', 'todo'))?.by).toBeNull();
    expect((await check.get('user1', 'todo'))?.by).toBe('user1');
    await after.close();
  }, 300_000);
});

describe('"Removed" only once no provisioner reports the workspace', () => {
  it('refused while the inventory names it; the handle is taken while an inventory or an entry names it, also after the 12 months', async () => {
    const { w, stand } = await provisioned(5);
    const server = w.hub.context.server!;
    await managedThenDeleted(w, stand, 'pia');
    const report = (workspaces: unknown[]) =>
      stand.inventory({ machine: 'main', workspaces, capacity: { maxWorkspaces: 8, workspaces: workspaces.length, memoryBudget: '12g', memoryCommitted: 100 } });
    expect((await report([{ handle: 'pia', running: true, managed: true, memory: 100, deleteAt: null }])).status).toBe(200);
    // Twelve months on (the retired row pruned): the inventory and the entry still keep the handle.
    server.db.prepare('DELETE FROM retired_handles').run();
    fs.writeFileSync(path.join(w.dataDir, RETIRED_FILE), '');
    expect(server.accounts.handleProblem('pia')).toBe('taken');
    const refused = await w.api('DELETE', '/api/admin/workspace-removals/pia', { as: 'root' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: { code: 'workspace_still_listed' }, machine: 'main' });
    expect(server.accounts.workspaceRemovals().map((r) => r.handle)).toEqual(['pia']);
    // The workspace is gone from the machine's report: still taken while the entry names it.
    expect((await report([])).status).toBe(200);
    expect(server.accounts.handleProblem('pia')).toBe('taken');
    expect((await w.api('DELETE', '/api/admin/workspace-removals/pia', { as: 'root' })).status).toBe(200);
    expect(server.accounts.workspaceRemovals()).toEqual([]);
    expect(server.accounts.handleProblem('pia')).toBeNull();
  });

  it('a handle that an inventory names is taken for every way an account is made', async () => {
    const { w, stand } = await provisioned(5);
    const server = w.hub.context.server!;
    expect((await stand.inventory({ machine: 'main', workspaces: [{ handle: 'leftover', running: false, managed: true, memory: 0, deleteAt: '2027-01-01T00:00:00.000Z' }], capacity: { maxWorkspaces: 8, workspaces: 1, memoryBudget: '12g', memoryCommitted: 0 } })).status).toBe(200);
    expect(server.accounts.handleProblem('leftover')).toBe('taken');
    expect(server.accounts.acceptInvite(server.accounts.createInvite(null), { id: 'leftover', name: 'L', password: 'x' }, { registration: 'invite' })).toMatchObject({ ok: false, reason: 'taken' });
    expect((await w.api('POST', '/api/page-accounts', { as: 'root', body: { handle: 'leftover', name: 'L' } })).status).toBe(409);
    expect(runAdmin(['page-account', 'leftover', '--manager', 'root'], w.hub.config, { out: () => {}, err: () => {} })).not.toBe(0);
  });
});

// A manager who removes the others and deletes the page account: account-delete-page-owner.test.ts.

describe('nothing is written into the folders of an account that is deleted or being deleted', () => {
  it('a background picture that arrives after the deletion ended is not kept, and a later account of the handle does not get it', async () => {
    const w = await createMailWorld({ config: { registration: 'invite', pages: true }, hub: { deletionTimes: TIMES } });
    worlds.push(w);
    const server = w.hub.context.server!;
    await w.person('quentin', 'quentin@example.org');
    w.session('quentin');
    const png = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'images', 'small.png'));
    let push: (chunk: Uint8Array | null) => void = () => {};
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        push = (chunk) => (chunk ? controller.enqueue(chunk) : controller.close());
      },
    });
    const uploading = w.request('PUT', '/api/assets/background', { as: 'quentin', raw: body, headers: { 'content-type': 'image/png' } });
    push(new Uint8Array(png.subarray(0, 100)));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const other = await w.signedIn('quentin');
    expect((await other.api('DELETE', '/api/me', { password: PASSWORD, handle: 'quentin' })).status).toBe(202);
    await server.deletions.settled();
    await waitFor(() => (server.accounts.deletion('quentin') === null ? true : undefined), 4000);
    push(new Uint8Array(png.subarray(100)));
    push(null);
    const answered = await uploading;
    expect(answered.status).toBe(401);
    expect(fs.existsSync(path.join(w.dataDir, 'users', 'quentin'))).toBe(false);
    // A widget's data written for it now (a late write of any store) makes no file either.
    await w.hub.context.store.write('quentin', 'todo', '{"late":true}', { by: null });
    expect(fs.existsSync(path.join(w.dataDir, 'users', 'quentin'))).toBe(false);
    // Twelve months on, a new person of the handle starts with nothing.
    server.db.prepare('DELETE FROM retired_handles').run();
    fs.writeFileSync(path.join(w.dataDir, RETIRED_FILE), '');
    await w.person('quentin', 'someone.else@example.org');
    w.session('quentin');
    expect((await w.api('GET', '/api/assets', { as: 'quentin' })).body.background).toBeNull();
    expect((await w.api('GET', '/api/data/todo', { as: 'quentin' })).status).not.toBe(200);
  });

  it('an account that is made never takes over a folder that is there: it is removed first, and the log says so', async () => {
    const w = await createMailWorld({ config: { registration: 'invite', pages: true }, hub: { deletionTimes: TIMES } });
    worlds.push(w);
    for (const part of ['users/newbie/assets', 'uploads/newbie', 'publish/newbie']) fs.mkdirSync(path.join(w.dataDir, part), { recursive: true });
    fs.writeFileSync(path.join(w.dataDir, 'users', 'newbie', 'assets', 'background'), 'someone else\'s');
    await w.person('newbie', 'newbie@example.org');
    for (const part of ['users', 'uploads', 'publish']) expect(fs.existsSync(path.join(w.dataDir, part, 'newbie')), part).toBe(false);
    expect(w.log).toContain('account.leftover-folder @newbie: users/newbie was there before the account was made; it is moved aside and removed');
    // A page account too.
    w.session('newbie');
    fs.mkdirSync(path.join(w.dataDir, 'users', 'newclub'), { recursive: true });
    expect((await w.api('POST', '/api/page-accounts', { as: 'newbie', body: { handle: 'newclub', name: 'N' } })).status).toBe(201);
    expect(fs.existsSync(path.join(w.dataDir, 'users', 'newclub'))).toBe(false);
  });
});

describe('a page account is never left with no manager', () => {
  it('rosa cannot leave the page account she shares with quentin while his deletion runs: he no longer counts', async () => {
    const config = { registration: 'invite' as const, pages: true };
    const w = await createMailWorld({ config, hub: { deletionTimes: TIMES, deletionAfterStep: (_user, done) => (done === 'marked' ? 'stop' : undefined) } });
    worlds.push(w);
    const server = w.hub.context.server!;
    await w.person('quentin', 'quentin@example.org');
    await w.person('rosa', 'rosa@example.org');
    w.session('quentin');
    w.session('rosa');
    expect((await w.api('POST', '/api/page-accounts', { as: 'rosa', body: { handle: 'sharedclub', name: 'Shared' } })).status).toBe(201);
    expect((await w.api('PUT', '/api/page-accounts/sharedclub/managers/quentin', { as: 'rosa' })).status).toBe(200);
    expect((await w.api('DELETE', '/api/me', { as: 'quentin', body: { password: PASSWORD, handle: 'quentin' } })).status).toBe(202);
    const left = await w.api('DELETE', '/api/page-accounts/sharedclub/managers/rosa', { as: 'rosa' });
    expect(left.status).toBe(409);
    expect(left.body.error.code).toBe('last_manager');
    // His deletion took him off it when it began.
    expect(server.accounts.managers('sharedclub').map((m) => m.id)).toEqual(['rosa']);
  });
});

describe('the admin CLI, a start, another process and waiting mails', () => {
  it('the admin CLI marks the page accounts it showed: a change while it asked refuses', async () => {
    const w = await createMailWorld({ config: { registration: 'invite', pages: true }, hub: { deletionTimes: TIMES } });
    worlds.push(w);
    const server = w.hub.context.server!;
    await w.person('quentin', 'quentin@example.org');
    await w.person('rosa');
    w.session('quentin');
    w.session('rosa');
    expect((await w.api('POST', '/api/page-accounts', { as: 'quentin', body: { handle: 'quentinclub', name: 'Club' } })).status).toBe(201);
    expect((await w.api('POST', '/api/page-accounts', { as: 'rosa', body: { handle: 'sharedclub', name: 'Shared' } })).status).toBe(201);
    expect((await w.api('PUT', '/api/page-accounts/sharedclub/managers/quentin', { as: 'rosa' })).status).toBe(200);
    const err: string[] = [];
    const code = await runDeleteAccount(['quentin', '--with-page-accounts'], w.hub.config, {
      out: () => {},
      err: (line) => err.push(line),
      // While the question waits, rosa leaves sharedclub: quentin is its last manager now.
      in: () => {
        server.db.prepare("DELETE FROM page_managers WHERE account_id = 'sharedclub' AND manager_id = 'rosa'").run();
        return 'quentin\n';
      },
    }, { waitMs: 1000, pollMs: 20 });
    expect(code).toBe(1);
    expect(err.join('\n')).toContain('the account "quentin" and its page accounts quentinclub');
    expect(err.at(-1)).toBe('Refused: its page accounts changed meanwhile (quentinclub, sharedclub); try again.');
    expect(server.accounts.deletions()).toEqual([]);
  });

  it('the start deletes only an account made before its handle was retired, and only by a retirement of the last 12 months', async () => {
    const config = { registration: 'invite' as const, pages: true };
    const first = await createMailWorld({ config, hub: { deletionTimes: TIMES } });
    worlds.push(first);
    await first.person('newperson', 'new@example.org');
    await first.person('oldperson', 'old@example.org');
    await first.person('backagain', 'back@example.org');
    const db = first.hub.context.server!.db;
    db.prepare("UPDATE users SET created_at = ? WHERE id = 'oldperson'").run(new Date(Date.now() - 2 * RETIRED_KEEP_MS).toISOString());
    db.prepare("UPDATE users SET created_at = ? WHERE id = 'backagain'").run(new Date(Date.now() - 10 * 86_400_000).toISOString());
    const made = (db.prepare("SELECT created_at FROM users WHERE id = 'newperson'").get() as { created_at: string }).created_at;
    const dataDir = first.dataDir;
    worlds.splice(worlds.indexOf(first), 1);
    await first.close();
    // A file such as a stage cloned from this server writes, with the same secret: backagain was made
    // 10 days ago and retired yesterday (a backup brought it back); newperson was retired a minute
    // before this newperson was made (another person's handle, there); oldperson's line is 13 months old.
    const lines = [
      retiredLine(dataDir, 'backagain', new Date(Date.now() - 86_400_000).toISOString()),
      retiredLine(dataDir, 'newperson', new Date(Date.parse(made) - 60_000).toISOString()),
      retiredLine(dataDir, 'oldperson', new Date(Date.now() - RETIRED_KEEP_MS - 30 * 86_400_000).toISOString()),
    ];
    fs.writeFileSync(path.join(dataDir, RETIRED_FILE), lines.join(''));
    const second = await createMailWorld({ config, hub: { deletionTimes: TIMES, dataDir } as HubOptions });
    worlds.push(second);
    const server = second.hub.context.server!;
    expect(second.log.filter((line) => line.startsWith('account.restored')).map((line) => line.split(':')[0])).toEqual(['account.restored @backagain']);
    await waitFor(() => (server.accounts.deletions().length === 0 ? true : undefined), 10_000);
    expect(server.accounts.user('backagain')).toBeNull();
    expect(server.accounts.user('newperson')).not.toBeNull();
    expect(server.accounts.user('oldperson')).not.toBeNull();
  });

  it('what a process keeps of an account is served only while the account exists, also by a process that missed the forgetting', async () => {
    const config = { registration: 'invite' as const, workspaceMode: 'byo' as const };
    // Process 1 serves the widget and looks at the marks seldom; process 2 deletes.
    const one = await createMailWorld({ config, hub: { deletionTimes: { ...TIMES, syncMs: 60_000 } } });
    worlds.push(one);
    const two = await createMailWorld({ config, hub: { deletionTimes: TIMES, dataDir: one.dataDir } as HubOptions });
    worlds.push(two);
    await one.person('quentin', 'quentin@example.org');
    one.session('quentin');
    two.session('quentin');
    one.hub.context.server!.accounts.moveWorkspace('quentin', 'byo');
    for (const view of ['draft', 'published']) {
      const put = await one.api('PUT', `/api/workspace/snapshot/${view}`, { token: 'quentin', body: { commit: 'abc1234', files: boardFiles({ 'widgets/todo/index.html': '<!doctype html><p>a list</p>' }) } });
      expect(put.status, put.text).toBe(200);
    }
    const signer = one.hub.context.server!.signer;
    const url = `${one.hub.config.widgetOrigin}/w/quentin/todo/?v=published&t=${encodeURIComponent(signer.sign('quentin', 'todo', 'published'))}`;
    expect((await one.hub.widgetApp.request(url)).status).toBe(200);
    expect((await two.api('DELETE', '/api/me', { as: 'quentin', body: { password: PASSWORD, handle: 'quentin' } })).status).toBe(202);
    await waitFor(() => (two.log.includes('account.deleted @quentin') ? true : undefined), 10_000);
    // Process 1 never looked: the mark is gone, and it still holds the snapshot in memory.
    expect(one.hub.context.server!.accounts.suspended('quentin')).toBe(false);
    expect((await one.hub.widgetApp.request(url)).status).toBe(404);
  });

  it('the deletion\'s database step deletes only the account\'s own waiting mails, not the administrator\'s at the same address', async () => {
    // No mail set up: what waits stays waiting, so that only the deletion takes rows away.
    const w = await createWorld({ config: { registration: 'invite' }, deletionTimes: { ...TIMES, syncMs: 0 } });
    try {
      const server = w.hub.context.server!;
      w.addUser('quentin');
      server.db.prepare("INSERT INTO account_addresses (user_id, address, display, verified_at) VALUES ('quentin', 'quentin@example.org', 'Quentin@example.org', ?)").run(new Date().toISOString());
      const insert = server.db.prepare('INSERT INTO mail_waiting (kind, code, recipient, ref, subject, body, queued_at, tries, delivering) VALUES (?, 0, ?, ?, ?, ?, ?, 0, 0)');
      insert.run('workspace-removal', 'QUENTIN@example.org', 'r1', 'to the administrator', 'b', Date.now());
      insert.run('password-changed', 'QUENTIN@example.org', 'r2', 'to the person', 'b', Date.now());
      insert.run('password-changed', 'rosa@example.org', 'r3', 'to someone else', 'b', Date.now());
      expect(server.deletions.begin('quentin', { by: 'admin', pageAccounts: [] })).toMatchObject({ ok: true });
      await server.deletions.run('quentin');
      expect(server.accounts.user('quentin')).toBeNull();
      expect((server.db.prepare("SELECT ref FROM mail_waiting WHERE ref IN ('r1', 'r2', 'r3') ORDER BY ref").all() as { ref: string }[]).map((r) => r.ref)).toEqual(['r1', 'r3']);
    } finally {
      await w.close();
    }
  });
});
