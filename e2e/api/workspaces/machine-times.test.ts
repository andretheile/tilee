// How long a machine has for a job, how often a workspace is tried, and that a server that starts again goes on
// with both.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Making } from '../support/making-world.ts';
import { inventoryOf, type StandInProvisioner } from '../support/stand-in-provisioner.ts';
import { closeWorlds, DAY_MS } from '../support/world.ts';

const MINUTE = 60_000;
let making: Making;
let machine: StandInProvisioner;

const start = async (options?: Parameters<typeof Making.world>[0]) => {
  making = await Making.world(options);
  machine = await making.machine();
};
beforeEach(() => start());
afterEach(closeWorlds);

/** The next copy of a job, beside those that the machine was given already. */
const next = (id: string, before = machine.jobs.filter((job) => job.id === id).length) => machine.waitForJob((job) => job.id === id && machine.jobs.filter((other) => other.id === id).indexOf(job) >= before);
/** It failed for good: those who run the server hear of it, and its token counts no more. */
async function gaveUp(handle: string, code: string, token: string | undefined): Promise<void> {
  expect(making.job(handle)).toMatchObject({ state: 'failed', code });
  expect((await making.setup(handle)).state).toBe('failed');
  expect(await making.counts(token)).toBe(false);
  await making.world.settled();
  expect(making.world.logged('mail.not-set-up').filter((line) => new RegExp(`workspace-failed .*@${handle}\\b`).test(line))).toHaveLength(1);
}

test('one not taken on within two minutes is given again when the machine connects again', async () => {
  const job = await making.given('pia', machine);
  await making.passes(2 * MINUTE - 1000);
  expect(making.job('pia').state).toBe('sent');
  await making.passes(2000);
  expect(making.job('pia').state).toBe('queued');
  expect(machine.jobs).toHaveLength(1);
  machine = await making.again(machine);
  const again = await machine.waitForJob();
  expect([again.id, again.token === job.token]).toEqual([job.id, false]);
  expect((await machine.step(job.id, 'accepted')).status).toBe(200);
});

test('one without an end ten minutes after it was taken on is tried once more after a minute', async () => {
  const job = await making.given('pia', machine);
  expect((await machine.step(job.id, 'accepted')).status).toBe(200);
  await making.world.pass(5 * MINUTE);
  // A step gives it no more time.
  expect((await machine.step(job.id, 'prepare')).status).toBe(200);
  await making.passes(5 * MINUTE - 1000);
  expect(making.job('pia').state).toBe('accepted');
  await making.passes(2000);
  expect(making.job('pia')).toMatchObject({ state: 'queued', attempts: 1, code: 'timeout', step: null });
  // Its person hears nothing of that.
  expect((await making.setup('pia')).state).toBe('queued');
  await making.passes(MINUTE - 1000);
  expect(machine.jobs).toHaveLength(1);
  const retry = next(job.id);
  await making.passes(2000);
  const { token } = await retry;
  expect([token === job.token, await making.counts(job.token)]).toEqual([false, false]);
  expect((await machine.step(job.id, 'accepted')).status).toBe(200);
  await making.passes(10 * MINUTE + 1);
  await gaveUp('pia', 'timeout', token);
});

test('one that is done has three minutes for its runner, and is tried once more too', async () => {
  const job = await making.made('pia', machine);
  await making.passes(3 * MINUTE - 1000);
  expect(making.job('pia').state).toBe('done');
  await making.passes(2000);
  expect(making.job('pia')).toMatchObject({ state: 'queued', attempts: 1, code: 'no_connect' });
  const retry = next(job.id);
  await making.passes(MINUTE + 1);
  await making.makes(await retry, machine);
  await making.passes(3 * MINUTE + 1);
  await gaveUp('pia', 'no_connect', (await retry).token);
});

test('why it failed says whether it is worth another try', async () => {
  for (const code of ['docker_error', 'prepare_failed', 'start_failed']) {
    const handle = code.replace('_', '-');
    const { id, token } = await making.given(handle, machine);
    expect((await machine.done(id, false, code)).status).toBe(200);
    expect(making.job(handle)).toMatchObject({ state: 'queued', attempts: 1, code });
    expect(await making.counts(token)).toBe(true);
  }
  for (const code of ['invalid_job', 'busy', 'exists_unmanaged', 'not_managed', 'full', 'image_missing', 'hub_missing']) {
    const handle = code.replace('_', '-');
    const { id, token } = await making.given(handle, machine);
    expect((await machine.done(id, false, code)).status).toBe(200);
    await gaveUp(handle, code, token);
  }
  // There is memory again once another workspace sleeps, so it is tried when the machine says so, however long that takes.
  const { id } = await making.given('patient', machine);
  expect((await machine.done(id, false, 'memory_budget')).status).toBe(200);
  await making.passes(DAY_MS);
  expect(making.job('patient')).toMatchObject({ state: 'queued', attempts: 0, code: 'memory_budget' });
  expect((await making.setup('patient')).state).toBe('queued');
  const again = next(id);
  expect((await machine.inventory(inventoryOf('main'))).status).toBe(200);
  await making.makes(await again, machine);
  expect(making.job('patient')).toMatchObject({ state: 'done', code: null });
});

test('the server looks at the times by itself', async () => {
  await start({ every: { provisioning: 100 }, waits: { 'job-sent': 500, 'job-accepted': 1500, 'job-connect': 300, 'job-retry': 300 } });
  const job = await making.given('pia', machine);
  await expect.poll(() => making.job('pia').state).toBe('queued');
  machine = await making.again(machine);
  await machine.waitForJob();
  const retry = next(job.id);
  expect((await machine.step(job.id, 'accepted')).status).toBe(200);
  await expect.poll(() => making.job('pia').code, { timeout: 4000 }).toBe('timeout');
  await making.makes(await retry, machine);
  await expect.poll(() => making.job('pia'), { timeout: 4000 }).toMatchObject({ state: 'failed', code: 'no_connect' });
});

describe('after the server started again', () => {
  test('each job is where it was, and its time goes on', async () => {
    const sent = await making.given('sent', machine);
    const begun = await making.given('begun', machine);
    for (const step of ['accepted', 'prepare'] as const) await machine.step(begun.id, step);
    const held = await making.given('held', machine);
    await machine.held(held.id, null);
    await making.made('waiting', machine);
    await machine.done((await making.given('again', machine)).id, false, 'docker_error');
    await machine.done((await making.given('failed', machine)).id, false, 'full');
    await making.runner(await making.made('ready', machine));
    await making.leaves(machine);
    await making.joins('queued');
    const states = () => Object.fromEntries(['queued', 'sent', 'begun', 'held', 'waiting', 'again', 'failed', 'ready'].map((handle) => [handle, making.job(handle).state]));
    const before = { queued: 'queued', sent: 'sent', begun: 'accepted', held: 'held', waiting: 'done', again: 'queued', failed: 'failed', ready: 'done' };
    expect(states()).toEqual(before);

    await making.world.restart(async () => void (await making.world.pass(MINUTE / 2)));
    await making.world.round('provisioning');
    expect(states()).toEqual(before);
    expect((await making.setup('waiting')).state).toBe('starting');
    machine = await making.machine(undefined, machine.token);
    await machine.waitForJob(({ handle }) => handle === 'queued');
    // The one that is begun runs with the token it has, and the retry is not due yet.
    expect(machine.jobs.map(({ handle }) => handle)).toEqual(['sent', 'held', 'queued']);
    expect([await making.counts(begun.token), await making.counts(sent.token)]).toEqual([true, false]);
    expect((await machine.step(begun.id, 'start')).status).toBe(200);
    await machine.held(held.id, null);
    await making.passes(3 * MINUTE);
    expect(making.job('waiting')).toMatchObject({ state: 'queued', code: 'no_connect' });
    await machine.waitForJob(({ handle }) => handle === 'again');
    await making.passes(MINUTE + 1);
    await machine.waitForJob(({ handle }) => handle === 'waiting');
    expect([making.job('failed').state, (await making.setup('ready')).state]).toEqual(['failed', 'ready']);
  });

  test('what was due meanwhile is done at once', async () => {
    const job = await making.given('pia', machine);
    await machine.step(job.id, 'accepted');
    await making.world.restart(async () => void (await making.world.pass(10 * MINUTE + 1)));
    await expect.poll(() => making.job('pia')).toMatchObject({ state: 'queued', attempts: 1, code: 'timeout' });
  });

  test('a runner that comes then makes its workspace ready', async () => {
    const job = await making.made('pia', machine);
    await making.world.restart();
    await making.runner(job);
    expect((await making.setup('pia')).state).toBe('ready');
    await making.passes(3 * MINUTE);
    expect(making.job('pia').state).toBe('done');
  });
});
