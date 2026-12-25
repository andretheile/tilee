// The provisioner with the server: a workspace is made for somebody new, and what waits for a place on the
// machine is made in the end, however long it takes. The server gives a job two minutes to be accepted;
// after that it is queued again and written again only at the provisioner's next connection.

import { afterEach, expect, it } from 'vitest';
import { Provisioner } from '../support/provisioner.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, type World } from '../support/world.ts';

let provisioner: Provisioner | undefined;
afterEach(async () => {
  await provisioner?.stop();
  provisioner = undefined;
  await closeWorlds();
});

const isIn = (handle: string, state: string, timeoutMs = 40_000) => waitFor(async () => (await provisioner!.job(handle)).state === state || undefined, timeoutMs);

/** Workspaces are made one after the other: pia's is being made and rosa's waits, longer than the server does. */
async function rosaWaits(world: World): Promise<void> {
  provisioner = await Provisioner.start(world);
  provisioner.holds('board-ws-pia');
  await provisioner.invited('pia');
  await provisioner.isHeld('board-ws-pia');
  await provisioner.invited('rosa');
  await isIn('rosa', 'sent');
  await world.pass(3 * 60_000);
  await world.round('provisioning');
  expect((await provisioner.job('rosa')).state).toBe('queued');
  expect((await provisioner.job('pia')).state).toBe('accepted');
}

/** The workspace was made once, and the token in it is the one that the server knows. */
async function isReady(handle: string): Promise<void> {
  await isIn(handle, 'done, waiting for its runner');
  expect(provisioner!.tokensOf(handle)).toHaveLength(1);
  await provisioner!.runner(handle);
  await isIn(handle, 'done, ready');
  expect((await provisioner!.job(handle)).failed).toBe(0);
}

it('a job that waited for a place longer than the server waits is accepted late, and done', async () => {
  const world = await Provisioner.world();
  await rosaWaits(world);
  provisioner!.letGo('board-ws-pia');
  await isReady('rosa');
  await isReady('pia');
}, 120_000);

it('a job that waited while the server started again is written again, and done with its newer token', async () => {
  const world = await Provisioner.world();
  await rosaWaits(world);
  await world.restart();
  await isIn('rosa', 'sent');
  provisioner!.letGo('board-ws-pia');
  await isReady('rosa');
  await isReady('pia');
}, 120_000);
