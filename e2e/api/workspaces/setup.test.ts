// The workspace of somebody who was invited is made on a machine of the server's: what their page says until it
// is there, what the administrators see, and how it is tried again.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Making } from '../support/making-world.ts';
import type { StandInJob, StandInProvisioner } from '../support/stand-in-provisioner.ts';
import type { Notice, OnboardingResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds } from '../support/world.ts';

const MINUTE = 60_000;
const FAILED = "Your workspace couldn't be set up. The person who runs Tilee has been told and will fix it.";
let making: Making;

beforeEach(async () => void (making = await Making.world({ at: '2026-06-01T08:00:00.000Z' })));
afterEach(closeWorlds);

/** What a page was told of the making, one after the other. */
const heard = (page: EventStream) => page.events.filter(({ event }) => event === 'onboarding').map(({ data }) => (data as OnboardingResponse).workspace).map(({ state, step }) => [state, step].filter(Boolean).join(' '));

test('their page says how far it is, from the first moment until their runner is there', async () => {
  await making.joins('pia');
  const page = await making.world.shell('pia');
  const requestedAt = '2026-06-01T08:00:00.000Z';
  expect(await making.setup('pia')).toEqual({ state: 'queued', step: null, requestedAt, since: requestedAt, message: null });
  await making.world.pass(MINUTE);
  const machine = await making.machine();
  const job = await machine.waitForJob();
  expect(job.raw).toEqual({ id: expect.stringMatching(/^pj_[\w-]{22}$/), type: 'create', handle: 'pia', token: expect.stringMatching(/^bw_[\w-]{43}$/) });
  expect((await making.setup('pia')).state).toBe('queued');
  await machine.steps(job.id);
  // The last step stays, also when an earlier report comes late.
  expect((await machine.step(job.id, 'accepted')).body).toEqual({ ok: true });
  expect(await making.setup('pia')).toMatchObject({ state: 'making', step: 'start' });
  expect((await making.listed('pia')).setup).toMatchObject({ state: 'making', step: 'start' });
  expect((await machine.done(job.id, true)).status).toBe(200);
  expect(await making.setup('pia')).toEqual({ state: 'starting', step: null, requestedAt, since: '2026-06-01T08:01:00.000Z', message: null });
  // It is known to run its agents apart from its secrets.
  expect(await making.world.admin('separate-users')).toMatch(/^pia\b/m);
  await making.world.pass(MINUTE);
  await making.runner(job);
  expect(await making.setup('pia')).toEqual({ state: 'ready', step: null, requestedAt, since: '2026-06-01T08:02:00.000Z', message: null });
  expect((await making.listed('pia')).setup?.state).toBe('ready');
  await waitFor(() => heard(page).at(-1) === 'ready');
  expect(heard(page).filter((state, i, all) => state !== all[i - 1])).toEqual(expect.arrayContaining(['making accepted', 'making network', 'making volumes', 'making prepare', 'making start', 'starting', 'ready']));
  await making.passes(10 * MINUTE);
  expect((await making.setup('pia')).state).toBe('ready');
});

test('a runner that is there before its machine is done makes it ready at once', async () => {
  const machine = await making.machine();
  const job = await making.given('pia', machine);
  await machine.steps(job.id);
  await making.runner(job);
  expect((await making.setup('pia')).state).toBe('making');
  expect((await machine.done(job.id, true)).status).toBe(200);
  expect((await making.setup('pia')).state).toBe('ready');
});

test('why it failed is for those who run the server alone, and does nothing to their terminal', async () => {
  const machine = await making.machine();
  const job = await making.given('pia', machine);
  await machine.steps(job.id);
  expect((await machine.done(job.id, false, 'memory_budget', '<b>disk</b> \u001b[31mfull\u001b[0m\nline two \u202eevil', null)).status).toBe(200);
  expect(await making.setup('pia')).toMatchObject({ state: 'failed', message: FAILED, messageSaid: { code: 'workspace.failed' } });
  expect((await making.listed('pia')).setup).toMatchObject({ state: 'failed', message: FAILED });
  for (const [path, as] of [['/api/onboarding', 'pia'], ['/api/admin/accounts', 'ruth']] as const) expect((await making.world.api('GET', path, { as })).text).not.toMatch(/disk|memory_budget/);
  const jobs = await making.world.admin('jobs');
  expect(jobs).toMatch(/memory_budget[^]*disk/);
  // eslint-disable-next-line no-control-regex
  expect(jobs).not.toMatch(/[\u001b\u202e]/);
});

describe('one that failed for good', () => {
  let machine: StandInProvisioner;
  let job: StandInJob;
  beforeEach(async () => {
    machine = await making.machine();
    job = await making.given('pia', machine);
    expect((await machine.done(job.id, false, 'image_missing', 'it is not there')).status).toBe(200);
  });
  const notices = async () => (await making.world.api('GET', '/api/notices', { as: 'ruth' })).body.notices.filter(({ kind }: Notice) => kind === 'admin-workspace-failed');
  const refused = async (handle: string) => {
    const { status, body } = await making.retry(handle);
    return `${status} ${body.error.code}`;
  };

  test('is tried again by an administrator, once at a time', async () => {
    expect(await notices()).toMatchObject([{ key: 'admin-workspace-failed:pia', group: 'admin', handle: 'pia' }]);
    const { requestedAt } = await making.setup('pia');
    const page = await making.world.shell('pia');
    await making.world.pass(MINUTE);
    const { status, body } = await making.retry('pia');
    expect([status, body]).toEqual([202, { job: expect.stringMatching(/^pj_[\w-]{22}$/) }]);
    const next = await machine.waitForJob(({ id }) => id === body.job);
    expect(next.id).not.toBe(job.id);
    expect(await notices()).toEqual([]);
    await waitFor(() => heard(page).at(-1) === 'queued');
    expect((await making.setup('pia')).requestedAt).toBe(requestedAt);

    expect(await refused('pia')).toBe('409 not_failed');
    await making.makes(next, machine);
    expect(await refused('pia')).toBe('409 not_failed');
    await making.runner(next);
    expect(await refused('pia')).toBe('409 not_failed');
    // Who never had one made has nothing to try again.
    expect(await refused('ruth')).toBe('409 not_failed');
    expect(await refused('nobody')).toBe('404 unknown_account');
  });

  test('is tried again by an operator, and goes out when the server looks', async () => {
    const page = await making.world.shell('pia');
    const id = await making.world.admin('provision', 'pia');
    expect(id).toMatch(/^pj_/);
    await making.world.round('provisioning');
    await machine.waitForJob((next) => next.id === id);
    await waitFor(() => heard(page).at(-1) === 'queued');
    expect(await making.world.tryAdmin('provision', 'pia')).toMatchObject({ code: 1, err: [expect.stringContaining('has not failed')] });
    expect([(await making.world.tryAdmin('provision', 'nobody')).code, (await making.world.tryAdmin('provision')).code]).toEqual([1, 2]);
  });

  test('is ready when somebody makes it by hand', async () => {
    await making.world.runner('pia');
    expect((await making.setup('pia')).state).toBe('ready');
    expect(await refused('pia')).toBe('409 not_failed');
  });
});

test('a server without machines makes none, and says so to who asks', async () => {
  const without = await Making.world({ env: { PROVISIONER_SOCKET: undefined } });
  await without.joins('pia');
  expect((await without.setup('pia')).state).toBe('none');
  const { status, body } = await without.retry('pia');
  expect([status, body.error.code]).toEqual([409, 'no_provisioner']);
});
