// What becomes of the workspace that the server made when its account is deleted: a machine removes it, or it
// waits for an administrator who removes it by hand. Until then it keeps its place and its name.

import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { REPORT } from '../support/board.ts';
import { createDeletingWorld, deleted, deletedMails, gone } from '../support/deletions.ts';
import { tempDir } from '../support/folders.ts';
import { Machine } from '../support/machine.ts';
import { PASSWORD, type Browser, type MailWorld, type MailWorldOptions } from '../support/mail-world.ts';
import { codeOf, invite, proven, signUp } from '../support/sign-up.ts';
import { inventoryOf, StandInProvisioner } from '../support/stand-in-provisioner.ts';
import { both, columnsWith, tracesOf } from '../support/traces.ts';
import type { AdminAccountsResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { DAY_MS } from '../support/world.ts';

let world: MailWorld;
let machine: Machine;
/** A server with a machine for workspaces, whose administrator is ruth. */
const start = async ({ env, ...options }: MailWorldOptions = {}) => {
  world = await createDeletingWorld({
    ...options,
    env: { WORKSPACE_MODE: 'hybrid', ADMINS: 'ruth', ADMIN_MAIL: 'ruth@example.org', PROVISIONER_SOCKET: path.join(await tempDir('tilee-machine-'), 'hub.sock'), ...env },
  });
  await world.person('ruth');
  await world.workspace('ruth', 'hub');
  machine = await Machine.connect(world);
};
afterEach(() => world.close());

const jobOf = (type: 'create' | 'remove', handle: string) => machine.nextJob(type, handle);
/** Somebody signs up, and the machine makes their workspace; Claude Code signs in there. */
async function madeHere(handle: string, language = 'en'): Promise<Browser> {
  const browser = await proven(world, `${handle}@example.org`, { code: await invite(world), language });
  expect((await signUp(browser, { handle, name: 'Pia' })).status).toBe(201);
  const create = await jobOf('create', handle);
  await machine.provisioner.steps(create.id);
  expect((await machine.provisioner.done(create.id, true)).status).toBe(200);
  const headers = { authorization: `Bearer ${machine.provisioner.copy(create.id)!.token}` };
  await world.events('/api/workspace/triggers', { headers });
  expect((await world.api('PUT', '/api/workspace/agents', { headers, body: REPORT })).status).toBe(200);
  return browser;
}
/** Somebody whose board is on the server asks for a workspace: whether there is a place for one. */
async function placeFor(handle: string): Promise<boolean> {
  await world.person(handle, `${handle}@example.org`);
  await world.workspace(handle, 'hub');
  const asked = await world.api('POST', '/api/me/workspace/request-managed', { as: handle });
  if (asked.status !== 202) expect([asked.status, asked.body.error.code]).toEqual([409, 'no_places_left']);
  return asked.status === 202;
}
const goes = async (browser: Browser, handle: string) => expect((await browser.api('DELETE', '/api/me', { password: PASSWORD, handle })).status).toBe(202);
/** The machine does not remove workspaces: that is for the administrator. */
const removalsAreOff = async (handle: string) => {
  const { id } = await jobOf('remove', handle);
  expect((await machine.provisioner.done(id, false, 'invalid_job', 'Removals are off (PROVISION_REMOVE).')).status).toBe(200);
};
const reports = async (...handles: string[]) => expect((await machine.provisioner.inventory(inventoryOf('main', handles))).status).toBe(200);
const waiting = async () => (await world.api<AdminAccountsResponse>('GET', '/api/admin/accounts', { as: 'ruth' })).body.removals;
const removed = (handle: string) => world.api('DELETE', `/api/admin/workspace-removals/${handle}`, { as: 'ruth' });

describe('the machine', () => {
  it('removes it, and says until when it keeps the files; the person is told in their language', async () => {
    await start({ waits: { 'deletion-inventory': 60_000 } });
    const pia = await madeHere('pia', 'de');
    await goes(pia, 'pia');
    const { id } = await jobOf('remove', 'pia');
    expect((await machine.provisioner.step(id, 'accepted')).status).toBe(200);
    expect((await machine.provisioner.done(id, true, null, 'Removed.')).status).toBe(200);
    // The mail waits for the day, which stands in the machine's next report.
    await world.settled();
    expect(await deletedMails(world, 'pia@example.org')).toEqual([]);
    const report = inventoryOf('main', ['pia']) as { workspaces: object[] };
    Object.assign(report.workspaces[0]!, { running: false, memory: 0, deleteAt: new Date((await world.now()) + 5 * DAY_MS - 60_000).toISOString() });
    expect((await machine.provisioner.inventory(report)).status).toBe(200);
    await gone(world, 'pia');
    const [mail] = await deletedMails(world, 'pia@example.org');
    expect(mail!.subject).toBe('Dein Konto bei Example wurde gelöscht');
    expect(mail!.text).toContain('Was deine KI auf dem Server angelegt und aufbewahrt hat, wird innerhalb von 5 Tagen entfernt.');
    expect(await waiting()).toEqual([]);
    // Only the machine's own report still names it, for as long as it keeps the files.
    expect(tracesOf(world, 'pia')).toEqual(['provisioners.inventory']);
    await reports();
    expect(tracesOf(world, 'pia')).toEqual([]);
  });

  it('is asked for nothing when the board was on the server, and nothing is said of a workspace', async () => {
    await start();
    await world.person('hanna', 'hanna@example.org');
    await world.workspace('hanna', 'hub');
    await deleted(world, 'hanna');
    const [mail] = await deletedMails(world, 'hanna@example.org');
    expect(mail!.subject).toBe('Your Example account was deleted');
    expect(mail!.text).toContain('Your Example account @hanna and everything in it was deleted, as you asked.');
    expect(mail!.text).not.toMatch(/workspace/i);
    expect(machine.provisioner.jobs).toEqual([]);
  });

  it('that is away for too long leaves it to the administrator, and may still remove it when it comes back', async () => {
    await start({ waits: { 'deletion-remove': 60 * 60_000 } });
    const pia = await madeHere('pia');
    await machine.disconnect();
    await goes(pia, 'pia');
    await world.settled();
    expect(await waiting()).toEqual([]);
    await world.pass(60 * 60_000 + 1);
    await gone(world, 'pia');
    expect((await waiting()).map(({ handle, reason }) => [handle, reason])).toEqual([['pia', 'no_provisioner']]);
    const back = new StandInProvisioner(world.env.PROVISIONER_SOCKET!, machine.provisioner.token);
    expect(await back.connect()).toBe(200);
    const { id } = await back.waitForJob((job) => job.type === 'remove' && job.handle === 'pia');
    expect((await back.step(id, 'accepted')).status).toBe(200);
    expect((await back.done(id, true, null, 'Removed.')).status).toBe(200);
    await waitFor(async () => (await waiting()).length === 0);
    expect(world.logged('account.workspace-removed')).toEqual([expect.stringMatching(/@pia\b/)]);
    await world.settled();
    expect(tracesOf(world, 'pia')).toEqual([]);
  });
});

describe('by hand', () => {
  it('the administrator has a mail and an entry with the command, and says when it is done', async () => {
    await start();
    const pia = await madeHere('pia');
    await goes(pia, 'pia');
    await removalsAreOff('pia');
    await gone(world, 'pia');
    expect((await deletedMails(world, 'pia@example.org'))[0]!.text).toContain('What your AI made and kept on the server is removed within 7 days.');
    const command = 'scripts/remove-workspace pia --delete-volumes --no-dump';
    const [entry, ...more] = await waiting();
    expect([entry, more]).toEqual([{ handle: 'pia', deletedAt: expect.any(String), since: expect.any(String), until: expect.any(String), reason: 'invalid_job', command }, []]);
    expect(Date.parse(entry!.until) - Date.parse(entry!.deletedAt)).toBe(7 * DAY_MS);
    const told = (await world.mailsTo('ruth@example.org')).filter(({ subject }) => subject === 'Example: remove the workspace of the deleted account @pia');
    expect(told.map(({ text }) => [text.includes(`On the server: ${command}`), text.includes(`by ${entry!.until.slice(0, 10)}`)])).toEqual([[true, true]]);
    expect(world.logged('account.workspace-waits')).toEqual([expect.stringMatching(/@pia\b.*invalid_job/)]);
    // It is the one place that still names them.
    expect(columnsWith(world.db, both('pia'))).toEqual(['workspace_removals.handle']);

    expect((await world.api('DELETE', '/api/admin/workspace-removals/pia')).status).toBe(401);
    expect((await world.api('DELETE', '/api/admin/workspace-removals/pia', { token: 'ruth' })).status).toBe(403);
    const done = await removed('pia');
    expect([done.status, done.body.removals, (await removed('pia')).status]).toEqual([200, [], 404]);
    expect(world.logged('account.workspace-removed')).toEqual([expect.stringMatching(/@pia\b.*@ruth\b/)]);
    expect(tracesOf(world, 'pia')).toEqual([]);
    expect((await world.tryAdmin('invite', '--handle', 'pia')).code).toBe(1);
  });

  it('so it goes on a server with no machine; without a mail address for its administrators the log says it', async () => {
    world = await createDeletingWorld({ env: { ADMINS: 'ruth' } });
    for (const handle of ['ruth', 'pia', 'ida']) await world.person(handle, `${handle}@example.org`);
    // Pia's workspace was made by hand and has run, Ida's was never made.
    await world.runner('pia');
    await deleted(world, 'pia');
    expect((await waiting()).map(({ handle, reason }) => [handle, reason])).toEqual([['pia', 'no_provisioner']]);
    expect(world.logged('mail.no-admin-mail')).toEqual([expect.stringMatching(/@pia\b/)]);
    expect((await deletedMails(world, 'pia@example.org'))[0]!.text).toContain('within 7 days');
    // The command ends by taking the token away, which went with the account.
    expect((await world.tryAdmin('revoke-token', 'pia')).code).toBe(0);
    expect((await world.tryAdmin('revoke-token', 'nobody')).code).toBe(1);
    await deleted(world, 'ida');
    expect((await waiting()).map(({ handle }) => handle)).toEqual(['pia']);
    expect((await deletedMails(world, 'ida@example.org'))[0]!.text).not.toMatch(/workspace/i);
  });

  it('is not done as long as a machine lists it; what a machine that is gone said last can be forgotten', async () => {
    await start();
    const pia = await madeHere('pia');
    await reports('pia');
    await goes(pia, 'pia');
    await removalsAreOff('pia');
    await gone(world, 'pia');
    const reportedAt = expect.stringMatching(/^\d{4}-/);
    const listed = async () => {
      const refused = await removed('pia');
      expect([refused.status, refused.body.error.code]).toEqual([409, 'workspace_still_listed']);
      return refused.body;
    };
    expect(await listed()).toMatchObject({ machine: 'main', reportedAt, connected: true, command: null });
    // However long its last report is ago, as long as it is connected.
    await world.pass(60 * 60_000);
    expect(await listed()).toMatchObject({ connected: true, command: null });
    await reports('pia');
    await machine.disconnect();
    // It may come back in a moment.
    expect(await listed()).toMatchObject({ connected: true, command: null });
    expect((await world.tryAdmin('forget-inventory', 'main')).code).toBe(1);
    await world.pass(20 * 60_000);
    await waitFor(async () => (await listed()).connected === false);
    expect(await listed()).toMatchObject({ machine: 'main', reportedAt, command: 'forget-inventory main' });
    expect((await world.tryAdmin('forget-inventory', 'nosuchbox')).code).toBe(1);
    expect((await world.tryAdmin('forget-inventory', 'main')).code).toBe(0);
    // There is nothing left to forget, and nothing in the way.
    expect((await world.tryAdmin('forget-inventory', 'main')).code).toBe(1);
    expect((await removed('pia')).status).toBe(200);
  });
});

describe('until it is removed', () => {
  it('it keeps its place on the server', async () => {
    await start({ env: { MAX_WORKSPACES: '1' }, waits: { 'deletion-remove': 60_000 } });
    const pia = await madeHere('pia');
    expect(await placeFor('anna')).toBe(false);
    await goes(pia, 'pia');
    const { id } = await jobOf('remove', 'pia');
    expect(await placeFor('bert')).toBe(false);
    expect((await machine.provisioner.step(id, 'accepted')).status).toBe(200);
    expect(await placeFor('carl')).toBe(false);
    expect((await machine.provisioner.done(id, true, null, 'Removed.')).status).toBe(200);
    await gone(world, 'pia');
    expect(await placeFor('dora')).toBe(true);
  });

  it('and so it does while it waits for the administrator', async () => {
    await start({ env: { MAX_WORKSPACES: '1' } });
    const pia = await madeHere('pia');
    await goes(pia, 'pia');
    await removalsAreOff('pia');
    await gone(world, 'pia');
    expect(await placeFor('emil')).toBe(false);
    expect((await removed('pia')).status).toBe(200);
    expect(await placeFor('fred')).toBe(true);
  });

  it('its name is taken, longer than the year of a deleted account: while a machine lists it, and while it waits', async () => {
    await start();
    const pia = await madeHere('pia');
    await goes(pia, 'pia');
    await removalsAreOff('pia');
    await gone(world, 'pia');
    await reports('pia');
    const free = async (...more: string[]) => (await world.tryAdmin('invite', '--handle', 'pia', ...more)).code === 0;
    await world.pass(366 * DAY_MS);
    await world.restart();
    await world.session('ruth');
    expect(world.db.prepare('SELECT hash FROM retired_handles').all()).toEqual([]);
    // Not even to somebody who is said to have it: it waits to be removed.
    expect([await free(), await free('--take-listed')]).toEqual([false, false]);
    machine = await Machine.connect(world);
    expect([await free(), await free('--take-listed')]).toEqual([false, false]);
    expect((await removed('pia')).status).toBe(200);
    expect(await free()).toBe(true);
  });
});

describe('a workspace that a machine lists and no account has', () => {
  it('has its name taken, and only the operator hears why', async () => {
    world = await createDeletingWorld({ env: { WORKSPACE_MODE: 'hybrid', REGISTRATION: 'open', ADMINS: 'ruth', PROVISIONER_SOCKET: path.join(await tempDir('tilee-machine-'), 'hub.sock') } });
    for (const handle of ['ruth', 'rosa']) await world.person(handle, `${handle}@example.org`);
    machine = await Machine.connect(world);
    await reports('pia');
    const quiet = (text: string) => expect(text).not.toMatch(/listed|workspace|machine|"main"/i);
    for (const browser of [await proven(world, 'stranger@example.org'), await proven(world, 'invited@example.org', { code: await invite(world) })]) {
      // The check says what it says of a handle that an account has.
      const [listed, owned] = [await browser.api('GET', '/api/signup/handle?handle=pia'), await browser.api('GET', '/api/signup/handle?handle=rosa')];
      expect(listed.body).toEqual({ ...owned.body, handle: 'pia', message: owned.body.message.replaceAll('rosa', 'pia') });
      expect(listed.body).toMatchObject({ available: false, problem: 'taken' });
      const made = await signUp(browser, { handle: 'pia' });
      expect([made.status, made.body]).toEqual([409, { error: { code: 'handle_taken', message: expect.any(String) } }]);
      for (const { text } of [listed, made]) quiet(text);
    }
    const page = await world.api('POST', '/api/page-accounts', { as: 'rosa', body: { handle: 'pia', name: 'Pia' } });
    expect([page.status, page.body]).toEqual([409, { error: { code: 'handle_taken', message: expect.any(String) } }]);
    quiet(page.text);
    for (const args of [['invite', '--handle', 'pia'], ['page-account', 'pia', '--manager', 'ruth']]) {
      const { code, err } = await world.tryAdmin(...args);
      expect([code, err.join(' ')]).toEqual([1, expect.stringMatching(/machine "main".*--take-listed/s)]);
    }
  });

  it('is given by the operator, who says that it is theirs', async () => {
    await start({ env: { PAGE_ACCOUNTS: 'on' } });
    await reports('pia', 'club');
    expect((await world.tryAdmin('invite', '--take-listed')).code).not.toBe(0);
    const code = codeOf((await world.admin('invite', '--handle', 'pia', '--take-listed')).trim());
    // No other invitation takes it.
    expect((await signUp(await proven(world, 'other@example.org', { code: await invite(world) }), { handle: 'pia' })).status).toBe(409);
    expect((await signUp(await proven(world, 'pia@example.org', { code }), { handle: 'pia', name: 'Pia' })).status).toBe(201);
    await world.admin('page-account', 'club', '--take-listed', '--manager', 'ruth');
    expect((await world.api('GET', '/api/page-accounts', { as: 'ruth' })).body.accounts).toEqual([expect.objectContaining({ handle: 'club' })]);
  });
});
