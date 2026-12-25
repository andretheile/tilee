// On a server that is open to anyone, a person whose board is on the server asks for a workspace there: they
// have it as long as there are places, and are never left between the two when it does not come. What the
// board looks like after that is in boards/hub-board-ways.test.ts.

import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir } from '../support/folders.ts';
import { hubPerson } from '../support/hub-board.ts';
import { Machine } from '../support/machine.ts';
import { createMailWorld, type MailWorld } from '../support/mail-world.ts';
import type { StandInJob } from '../support/stand-in-provisioner.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, DAY_MS } from '../support/world.ts';

let world: MailWorld;
beforeEach(async () => {
  world = await createMailWorld({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'hybrid', MAX_WORKSPACES: '1', PROVISIONER_SOCKET: path.join(await tempDir('tilee-machine-'), 'hub.sock') } });
  for (const handle of ['alice', 'bob']) await hubPerson(world, handle);
});
afterEach(closeWorlds);

const MINUTE = 60_000;
const asks = async (as = 'alice') => {
  const { status, body } = await world.api('POST', '/api/me/workspace/request-managed', { as });
  return status === 202 ? body : `${status} ${body.error.code}`;
};
const workspace = async (as = 'alice') => {
  await world.session(as);
  return (await world.api('GET', '/api/me/workspace', { as })).body;
};
const jobs = () => world.db.prepare("SELECT handle, state, code FROM workspace_jobs WHERE type = 'create' ORDER BY created_at").all();
/** The machine makes the workspace; its runner is still to come. */
async function made(machine: Machine, handle = 'alice'): Promise<StandInJob> {
  const { id } = await machine.nextJob('create', handle);
  await machine.provisioner.steps(id);
  expect((await machine.provisioner.done(id, true)).status).toBe(200);
  return machine.provisioner.copy(id)!;
}

it('is given while there is a place, and says how many are left', async () => {
  expect(await workspace()).toMatchObject({ mode: 'hub', managedAvailable: true, managedSlotsLeft: 1 });
  expect(await asks()).toEqual({ ok: true, mode: 'provisioned' });
  expect(await workspace('bob')).toMatchObject({ mode: 'hub', managedAvailable: true, managedSlotsLeft: 0 });
  expect([await asks('bob'), await asks()]).toEqual(['409 no_places_left', '409 already_has_workspace']);
});

describe('one that does not come', () => {
  it('because the machine cannot make it: the board is on the server again, says so, and they may ask again', async () => {
    await asks();
    const machine = await Machine.connect(world);
    const { id } = await machine.nextJob('create', 'alice');
    expect((await machine.provisioner.done(id, false, 'full', 'the machine is full', null)).status).toBe(200);
    await waitFor(async () => (await workspace()).mode === 'hub');
    expect(await workspace()).toMatchObject({ mode: 'hub', request: null, managedSlotsLeft: 1 });
    const { messages } = (await world.api('GET', '/api/chat?conversation=assistant', { as: 'alice' })).body;
    expect(messages).toEqual([expect.objectContaining({ notice: 'workspace', text: expect.stringContaining("couldn't be set up") })]);
    expect(await asks()).toMatchObject({ ok: true });
  });

  it('within a day, as no machine took it on, is not waited for any longer', async () => {
    await asks();
    const { mode, request } = await workspace();
    expect([mode, Math.round((Date.parse(request.endsAt) - (await world.now())) / MINUTE)]).toEqual(['provisioned', 24 * 60]);
    await world.pass(DAY_MS + 1000);
    await world.round('provisioning');
    expect(await workspace()).toMatchObject({ mode: 'hub', managedSlotsLeft: 1 });
    expect(jobs()).toEqual([{ handle: 'alice', state: 'failed', code: 'expired' }]);
    // There is nothing that the operator could have tried again.
    expect((await world.tryAdmin('provision', 'alice')).code).toBe(1);
  });

  it('after it was made: it is tried once more, and given up when the day is over', async () => {
    await asks();
    await world.pass(DAY_MS - MINUTE);
    const machine = await Machine.connect(world);
    await made(machine);
    await world.pass(1.5 * MINUTE);
    await world.round('provisioning');
    // Its runner may come at any moment.
    expect((await workspace()).mode).toBe('provisioned');
    await world.pass(4 * MINUTE);
    await world.round('provisioning');
    expect(await workspace()).toMatchObject({ mode: 'hub', managedSlotsLeft: 1 });
    expect(jobs().filter(({ state }) => state !== 'done' && state !== 'failed')).toEqual([]);
  });
});

it('one that was made in time is theirs, also when its runner comes after the day', async () => {
  await asks();
  await world.pass(DAY_MS - MINUTE);
  const machine = await Machine.connect(world);
  const { token } = await made(machine);
  await world.pass(1.5 * MINUTE);
  await world.round('provisioning');
  await world.events('/api/workspace/triggers', { token: token! });
  expect(await workspace()).toMatchObject({ mode: 'provisioned', request: null, online: true });
  expect(await asks('bob')).toBe('409 no_places_left');
  await world.pass(DAY_MS);
  await world.round('provisioning');
  expect((await workspace()).mode).toBe('provisioned');
});

it('nothing is made for somebody whose board is on the server', async () => {
  const at = new Date(await world.now()).toISOString();
  // As an earlier version may have left it.
  world.db.prepare("INSERT INTO workspace_jobs (id, handle, type, state, created_at, updated_at) VALUES ('pj_aaaaaaaaaaaaaaaaaaaaaa', 'bob', 'create', 'queued', ?, ?)").run(at, at);
  const machine = await Machine.connect(world);
  await world.round('provisioning');
  expect([machine.provisioner.jobs, jobs()]).toEqual([[], [{ handle: 'bob', state: 'failed', code: 'not_needed' }]]);
});
