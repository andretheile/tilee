// The server makes workspaces on machines of its own: a provisioner on each is given jobs and says how they
// went, and an operator sees that and has it tried again.

import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { Machine } from '../support/machine.ts';
import { createMailWorld } from '../support/mail-world.ts';
import { StandInProvisioner, inventoryOf, socketRequest } from '../support/stand-in-provisioner.ts';
import { tempDir } from '../support/folders.ts';
import { closeWorlds, type World } from '../support/world.ts';

afterEach(closeWorlds);

const MINUTE = 60_000;

/** The last try to make their workspace failed for good. */
async function failed(world: World, handle: string): Promise<void> {
  const at = new Date(await world.now()).toISOString();
  world.db.prepare("INSERT INTO workspace_jobs (id, handle, type, state, code, attempts, created_at, updated_at) VALUES (?, ?, 'create', 'failed', 'image_missing', 1, ?, ?)").run(`pj_${handle}`, handle, at, at);
}

/** A job is queued to make their workspace, and the server looks for it. */
async function queued(world: World, handle: string): Promise<string> {
  await failed(world, handle);
  const id = await world.admin('provision', handle);
  await world.round('provisioning');
  return id;
}

test('a workspace that could not be made is made again, and its person hears that it is ready', async () => {
  const socket = path.join(await tempDir('tilee-machine-'), 'hub.sock');
  const world = await createMailWorld({ env: { PROVISIONER_SOCKET: socket } });
  await world.person('alice', 'alice@example.org');
  const machine = await Machine.connect(world);
  const id = await queued(world, 'alice');
  const job = await machine.provisioner.waitForJob();
  expect(job.raw).toEqual({ id, type: 'create', handle: 'alice', token: expect.stringMatching(/^bw_[\w-]{43}$/) });
  await machine.provisioner.steps(id);
  expect(await world.admin('jobs')).toMatch(new RegExp(`${id}\\s+create\\s+alice\\s+accepted\\s+start`));
  expect((await machine.provisioner.done(id, true)).status).toBe(200);
  expect(await world.admin('jobs')).toContain('done, waiting for its runner');

  const runner = await world.events('/api/workspace/triggers', { headers: { authorization: `Bearer ${job.token}` } });
  expect(await world.admin('jobs')).toContain('done, ready');
  await world.settled();
  expect(world.relay.mails.map(({ to, subject }) => [...to, subject])).toEqual([['alice@example.org', 'Your Example board is ready']]);
  expect((await world.tryAdmin('provision', 'alice')).err.join()).toContain('has not failed');
  runner.close();
});

test('what fails is tried once more, and then those who run the server hear why', async () => {
  const socket = path.join(await tempDir('tilee-machine-'), 'hub.sock');
  const world = await createMailWorld({ env: { PROVISIONER_SOCKET: socket, ADMIN_MAIL: 'ops@example.org' } });
  await world.person('alice', 'alice@example.org');
  const { provisioner } = await Machine.connect(world);
  const id = await queued(world, 'alice');
  const first = await provisioner.waitForJob();
  await provisioner.steps(id);
  await provisioner.done(id, false, 'docker_error', 'no answer from Docker');
  await world.round('provisioning');
  expect(provisioner.jobs).toHaveLength(1);
  await world.pass(MINUTE);
  await world.round('provisioning');
  const second = await provisioner.waitForJob(() => true, 4000, 1);
  expect([second.id, second.token === first.token]).toEqual([id, false]);
  await provisioner.steps(id);
  await world.pass(10 * MINUTE);
  await world.round('provisioning');
  await world.settled();
  expect(world.relay.mails.map(({ to, subject }) => [...to, subject])).toEqual([['ops@example.org', 'Example: the workspace of @alice could not be made']]);
  expect(await world.admin('jobs')).toMatch(new RegExp(`${id}\\s+create\\s+alice\\s+failed\\s+start\\s+timeout\\s+2`));
  const late = await world.api('GET', '/api/workspace/triggers', { headers: { authorization: `Bearer ${second.token}` } });
  expect(late.body.error.code).toBe('invalid_token');
});

test('a job goes on after a restart, with a new token until it was accepted', async () => {
  const world = await Machine.world();
  await world.addUsers('alice', 'bob');
  const { provisioner } = await Machine.connect(world);
  const [alice, bob] = [await queued(world, 'alice'), await queued(world, 'bob')];
  await provisioner.waitForJob((job) => job.id === bob);
  await provisioner.steps(alice);
  await world.restart();
  await provisioner.ended;
  const before = provisioner.jobs.length;
  await provisioner.connect();
  await provisioner.waitForJob(() => true, 4000, before);
  expect(provisioner.jobs.slice(before).map((job) => job.id)).toEqual([bob]);
  expect(new Set(provisioner.jobs.filter((job) => job.id === bob).map((job) => job.token)).size).toBe(2);
  expect((await provisioner.done(alice, true)).status).toBe(200);
  await provisioner.steps(bob);
});

test('only the provisioner of a machine reaches the socket, and only for what is its own', async () => {
  const world = await Machine.world();
  await world.addUsers('alice');
  const socket = world.env.PROVISIONER_SOCKET!;
  expect((await fs.stat(socket)).mode & 0o777).toBe(0o660);
  const code = async (answer: ReturnType<typeof socketRequest>) => {
    const { status, body } = await answer;
    return `${status} ${body.error?.code ?? ''}`;
  };
  expect(await code(socketRequest(socket, 'PUT', '/api/provisioner/inventory', { body: {} }))).toBe('401 token_required');
  expect(await code(socketRequest(socket, 'PUT', '/api/provisioner/inventory', { token: await world.tokenFor('alice'), body: {} }))).toBe('401 invalid_token');
  const { provisioner } = await Machine.connect(world);
  expect(await code(provisioner.request('GET', '/api/board'))).toBe('404 not_found');
  expect((await world.api('GET', '/api/provisioner/jobs', { headers: { authorization: `Bearer ${provisioner.token}` } })).status).toBe(404);
  expect(await code(provisioner.inventory(inventoryOf('second')))).toBe('400 invalid_body');

  const id = await queued(world, 'alice');
  await provisioner.waitForJob();
  const second = new StandInProvisioner(socket, (await world.admin('provisioner-token', 'second')).trim());
  expect(await code(second.step(id, 'accepted'))).toBe('404 unknown_job');
  expect(await code(provisioner.report(id, { step: 'dance' }))).toBe('400 invalid_body');
  expect(await code(provisioner.step(id, 'network'))).toBe('409 not_accepted');
  expect(await code(provisioner.report(id, { step: 'accepted', token: '0123456789abcdef' }))).toBe('409 stale_token');
  await provisioner.steps(id);
  expect(await code(provisioner.held(id, null))).toBe('409 already_accepted');
  await provisioner.done(id, true);
  expect(await code(provisioner.done(id, true))).toBe('409 job_ended');

  await world.admin('provisioner-token');
  await world.round('provisioning');
  await provisioner.ended;
  expect(await provisioner.connect()).toBe(401);
});

test('the scripts of a machine do there what an operator does on the server, for the workspaces made there', async () => {
  const world = await Machine.world();
  await world.addUsers('alice', 'bob');
  const { provisioner } = await Machine.connect(world);
  const runs = async (...args: string[]) => (await provisioner.request('POST', '/api/provisioner/admin', { body: { args } })).body;
  const id = await queued(world, 'alice');
  await provisioner.waitForJob();
  await provisioner.steps(id);
  await provisioner.done(id, true);
  expect(await runs('separate-users', 'alice', 'off')).toMatchObject({ code: 0, out: [], err: [expect.stringContaining('Took the mark away')] });
  expect(await runs('separate-users', 'bob', 'on')).toEqual({ code: 1, out: [], err: ['the hub had no workspace of "bob" made on this machine'] });
  expect((await runs('jobs')).code).toBe(2);
  const { code, out } = await runs('workspace-token', 'alice');
  expect([code, out]).toEqual([0, [expect.stringMatching(/^bw_/)]]);
});
