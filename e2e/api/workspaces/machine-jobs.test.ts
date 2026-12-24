// What a machine is given to do and what it says of it: its jobs come on a stream, each with a token that
// counts from then on, and a report counts only where it fits what is known of the job.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Making } from '../support/making-world.ts';
import { oversizedRequest, StandInProvisioner, type SocketAnswer } from '../support/stand-in-provisioner.ts';
import { closeWorlds } from '../support/world.ts';

const MINUTE = 60_000;
let making: Making;
let machine: StandInProvisioner;

beforeEach(async () => {
  making = await Making.world();
  machine = await making.machine();
});
afterEach(closeWorlds);

/** What the server answered to a report. */
const said = async (report: Promise<SocketAnswer>) => {
  const { status, body } = await report;
  return status === 200 ? 200 : `${status} ${body.error.code}`;
};

describe('the stream', () => {
  test('gives what waits first, the oldest first, and each time with a new token', async () => {
    await making.leaves(machine);
    await making.joins('pia');
    await making.joins('quinn');
    machine = await making.machine(undefined, machine.token);
    await machine.waitForJob(({ handle }) => handle === 'quinn');
    expect(machine.jobs.map(({ handle }) => handle)).toEqual(['pia', 'quinn']);
    const [pia, quinn] = machine.jobs;
    // One that it holds for later waits as well.
    expect(await said(machine.held(quinn!.id, null))).toBe(200);
    const again = await making.again(machine);
    await again.waitForJob(({ handle }) => handle === 'quinn');
    expect(again.jobs.map(({ id }) => id)).toEqual([pia!.id, quinn!.id]);
    for (const old of [pia!, quinn!]) {
      expect(again.copy(old.id)!.token).not.toBe(old.token);
      expect([await making.counts(old.token), await making.counts(again.copy(old.id)!.token)]).toEqual([false, true]);
    }
    // Nobody finds a token in what the server keeps or says.
    const kept = JSON.stringify([making.world.db.prepare('SELECT * FROM workspace_jobs').all(), making.world.db.prepare('SELECT * FROM workspace_tokens').all(), making.world.log]);
    for (const token of [pia!.token!, again.jobs[0]!.token!, machine.token]) expect(kept).not.toContain(token);
  });

  test('is one for each machine: a newer one ends the older', async () => {
    await making.machine(undefined, machine.token);
    await machine.ended;
    expect(machine.open).toBe(false);
  });

  test('says nothing of a job that the machine has begun, whose token goes on', async () => {
    const job = await making.given('pia', machine);
    for (const step of ['accepted', 'prepare'] as const) expect(await said(machine.step(job.id, step))).toBe(200);
    const again = await making.again(machine);
    await making.world.settled();
    expect(again.jobs).toEqual([]);
    expect(await making.setup('pia')).toMatchObject({ state: 'making', step: 'prepare' });
    expect(await said(again.step(job.id, 'start'))).toBe(200);
    expect(await said(again.done(job.id, true))).toBe(200);
    await making.runner(job);
    expect((await making.setup('pia')).state).toBe('ready');
  });

  test('gives a job once more that the machine lost when it started again', async () => {
    const job = await making.given('pia', machine);
    await machine.step(job.id, 'accepted');
    const again = await making.again(machine);
    expect(await said(again.interrupted(job.id))).toBe(200);
    expect((await making.setup('pia')).state).toBe('queued');
    await making.passes(MINUTE + 1);
    const next = await again.waitForJob(({ id }) => id === job.id);
    expect(await making.counts(job.token)).toBe(false);
    await making.makes(next, again);
    await making.runner(next);
    expect((await making.setup('pia')).state).toBe('ready');
  });
});

describe('a report', () => {
  const HEX = '0123456789abcdef';

  test('has one of three forms, and is not large', async () => {
    const { id } = await making.given('pia', machine);
    const end = { done: true, ok: true, code: null, message: '', image: null };
    const failed = { ...end, ok: false };
    for (const body of [
      {}, [], 'accepted', null,
      { step: 'begin' }, { step: 'accepted', extra: 1 }, { step: 'accepted', held: true }, { step: 'network', token: HEX },
      { step: 'accepted', token: HEX.slice(1) }, { step: 'accepted', token: `${HEX}a` }, { step: 'accepted', token: 'not-hexadecimal!' }, { step: 'accepted', token: null },
      { held: false, until: null }, { held: true, until: 'tomorrow' }, { held: true, until: '2026-13-45T99:00:00Z' }, { held: true, until: 42 },
      { done: true }, { done: false, ok: true }, { ...end, ok: 'yes' }, { ...end, code: 'docker_error' }, { ...end, machine: 'main' },
      // Its end has a reason, and one that a machine can have.
      { done: true, ok: false, message: 'no code' }, failed, ...['no_connect', 'timeout', 'something'].map((code) => ({ ...failed, code })),
      { ...end, message: 'x'.repeat(501) }, { ...end, message: 42 }, ...['', 'board workspace', `board-workspace:${'x'.repeat(300)}`].map((image) => ({ ...end, image })),
    ]) expect(await said(machine.report(id, body)), JSON.stringify(body)).toBe('400 invalid_body');
    const url = `/api/provisioner/jobs/${id}/events`;
    expect(await said(machine.request('POST', url, { raw: '{ nope' }))).toBe('400 invalid_body');
    expect(await said(oversizedRequest(machine.socketPath, 'POST', url, machine.token, 32 * 1024))).toBe('413 payload_too_large');
    // Without its length it is read as far as the limit, and the connection ends.
    expect([0, 413]).toContain((await oversizedRequest(machine.socketPath, 'POST', url, machine.token, 32 * 1024, true)).status);
    expect(making.job('pia')).toMatchObject({ state: 'sent', step: null });
    expect(await said(machine.step(id, 'accepted'))).toBe(200);
    expect(await said(machine.done(id, true, null, 'ü'.repeat(500)))).toBe(200);
  });

  test('is of a job that the machine was given and that goes on', async () => {
    const { id } = await making.given('pia', machine);
    for (const unknown of ['pj_AAAAAAAAAAAAAAAAAAAAAA', 'nope', `${id}x`]) expect(await said(machine.step(unknown, 'accepted')), unknown).toBe('404 unknown_job');
    await making.leaves(machine);
    await making.joins('quinn');
    expect(await said(machine.step(making.job('quinn').id, 'accepted'))).toBe('404 unknown_job');
    expect(await said(machine.done(id, false, 'full'))).toBe(200);
    for (const body of [{ step: 'start' }, { held: true, until: null }, { done: true, ok: true, code: null, message: '', image: null }]) expect(await said(machine.report(id, body))).toBe('409 job_ended');
  });

  test('that it took a job on names the token that it was given last', async () => {
    const first = await making.given('pia', machine);
    const again = await making.again(machine);
    const { id, token } = await again.waitForJob();
    for (const old of [undefined, HEX, StandInProvisioner.tokenRef(first.token)]) expect(await said(again.report(id, { step: 'accepted', token: old }))).toBe('409 stale_token');
    expect(making.job('pia')).toMatchObject({ state: 'sent', step: null });
    expect(await said(again.report(id, { step: 'accepted', token: StandInProvisioner.tokenRef(token)!.toUpperCase() }))).toBe(200);
    // Said again, as its answer may have been lost.
    await again.step(id, 'prepare');
    expect(await said(again.step(id, 'accepted'))).toBe(200);
    expect(await said(again.report(id, { step: 'accepted', token: HEX }))).toBe('409 stale_token');
    expect(await making.setup('pia')).toMatchObject({ state: 'making', step: 'prepare' });
  });

  test('before that is only that it holds the job, or refuses it', async () => {
    const { id } = await making.given('pia', machine);
    const tooSoon = async () => {
      for (const step of ['network', 'volumes', 'prepare', 'start'] as const) expect(await said(machine.step(id, step))).toBe('409 not_accepted');
      expect(await said(machine.done(id, true))).toBe('409 not_accepted');
    };
    await tooSoon();
    // It may hold it for as long as it likes.
    expect(await said(machine.held(id, new Date((await making.world.now()) + 6 * 60 * MINUTE).toISOString()))).toBe(200);
    await making.passes(24 * 60 * MINUTE);
    expect([making.job('pia').state, (await making.setup('pia')).state]).toEqual(['held', 'queued']);
    await tooSoon();
    expect(await said(machine.held(id, null))).toBe(200);
    expect(await said(machine.step(id, 'accepted'))).toBe(200);
    expect(await said(machine.held(id, null))).toBe('409 already_accepted');
    expect(await making.world.admin('separate-users')).not.toMatch(/^pia\b/m);

    const refused = await making.given('quinn', machine);
    expect(await said(machine.done(refused.id, false, 'full', 'no room'))).toBe(200);
    expect(making.job('quinn')).toMatchObject({ state: 'failed', code: 'full' });
  });

  test('of a removal is the same, without a token', async () => {
    const at = new Date(await making.world.now()).toISOString();
    making.world.db.prepare("INSERT INTO workspace_jobs (id, handle, type, state, created_at, updated_at) VALUES ('pj_RemovalRemovalRemova22', 'gone', 'remove', 'queued', ?, ?)").run(at, at);
    await making.world.round('provisioning');
    const { id, raw } = await machine.waitForJob();
    expect(raw).toEqual({ id: 'pj_RemovalRemovalRemova22', type: 'remove', handle: 'gone' });
    expect(await said(machine.step(id, 'start'))).toBe('409 not_accepted');
    expect(await said(machine.report(id, { step: 'accepted', token: HEX }))).toBe('409 stale_token');
    expect([await said(machine.step(id, 'accepted')), await said(machine.step(id, 'accepted'))]).toEqual([200, 200]);
    expect(await said(machine.held(id, null))).toBe('409 already_accepted');
    expect(await said(machine.done(id, true, null, 'removed', null))).toBe(200);
    expect(making.job('gone')).toMatchObject({ state: 'done' });
  });
});
