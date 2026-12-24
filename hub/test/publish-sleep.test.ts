// Publishing into a workspace that sleeps, which is woken, quietly, and takes it: the publish is
// answered 202 at once, waits at the hub on disk, the workspace is woken for it as for a viewer, and
// the runner takes it once it is there. A stand-in provisioner on a real socket carries out the start
// and the stop, as in sleep.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import type { MadeSourceResponse, SourcesResponse } from '../src/shared/types.ts';
import { boardFiles, freePort, idFor, removeTempDirs, tempDir, waitFor, type EventStream } from './helpers.ts';
import { StandInProvisioner, type StandInJob } from './stand-in-provisioner.ts';
import { BASE, createWorld, REPORT, type World } from './world.ts';

const MIN = 60_000;
const AFTER = 30 * MIN;
const MEMORY = 1610612736;

let world: World;
let socket: string;
let ports: { port: number; widgetPort: number };
let offset = 0;
const now = () => Date.now() + offset;
let provisioner: StandInProvisioner;
const runners = new Map<string, EventStream>();
const server = () => world.hub.context.server!;

beforeEach(async () => {
  offset = 0;
  runners.clear();
  socket = path.join(await tempDir('hub-publish-sleep-'), 'hub.sock');
  ports = { port: await freePort(), widgetPort: await freePort() };
  world = await createWorld({
    routineTickMs: 0,
    triggerTimeoutMs: 2000,
    tokenCheckMs: 100,
    jobSweepMs: 0,
    now,
    provisionSyncMs: 0,
    sleepTimes: { tickMs: 0, youngMs: 0, wakeMs: 3000, retryMs: 5 * MIN },
    config: { ...ports, provisionerSocket: socket, sleepAfterMs: AFTER, sleepRefreshEveryMs: 60 * MIN },
  });
  await world.hub.start();
  world.addUser('alice');
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
  const token: string[] = [];
  runAdmin(['provisioner-token'], world.hub.config, { out: (line) => token.push(line), err: () => {} }, now);
  provisioner = new StandInProvisioner(socket, token[0]!);
  expect(await provisioner.connect()).toBe(200);
  const workspaces = [{ handle: 'alice', running: true, managed: true, memory: MEMORY, deleteAt: null, sleep: true }];
  expect((await provisioner.inventory({ machine: 'main', workspaces, capacity: { maxWorkspaces: 8, workspaces: 1, memoryBudget: '12g', memoryCommitted: MEMORY } })).status).toBe(200);
  await runnerUp();
});
afterEach(async () => {
  for (const stream of runners.values()) stream.close();
  await provisioner?.disconnect();
  await world?.close();
});
afterAll(removeTempDirs);

async function runnerUp(): Promise<EventStream> {
  runners.get('alice')?.close();
  const stream = await world.runner('alice');
  runners.set('alice', stream);
  await waitFor(() => (server().triggers.isOnline(idFor('alice')) ? true : undefined));
  return stream;
}

type Trigger = Record<string, any>;
const triggers = (type: string): Trigger[] => (runners.get('alice')?.events ?? []).filter((e) => e.event === 'trigger' && (e.data as Trigger).type === type).map((e) => e.data as Trigger);
const jobs = (type: StandInJob['type']) => provisioner.jobs.filter((j) => j.type === type && j.handle === 'alice');

async function fallAsleep(): Promise<void> {
  await server().sleep.tick();
  offset += AFTER + 1000;
  await server().sleep.tick();
  const ask = await waitFor(() => triggers('sleep')[0]);
  expect(await world.answer('alice', ask.id, true)).toBe(200);
  const stop = await waitFor(() => jobs('stop')[0], 4000);
  expect((await provisioner.step(stop.id, 'accepted')).status).toBe(200);
  runners.get('alice')?.close();
  runners.delete('alice');
  expect((await provisioner.done(stop.id, true, null, 'stopped')).status).toBe(200);
  expect(server().sleep.state(idFor('alice'))).toBe('asleep');
}

describe('a workspace that sleeps', () => {
  it('is woken for a publish, which waits at the hub and is taken once the runner is there', async () => {
    const made = await world.api<MadeSourceResponse>('POST', '/api/sources', { as: 'alice', body: { name: 'budget-repo', widgets: ['budget'], place: true, ends: null } });
    expect(made.status).toBe(201);
    await fallAsleep();
    const res = await world.hub.shellApp.request(`${BASE}/api/publish/widgets/budget`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${made.body.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ files: { 'index.html': '<p>budget</p>', 'widget.json': JSON.stringify({ version: 1, title: 'Budget' }) }, data: { balance: 1 }, version: 'abc1234' }),
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ widget: 'budget', status: 'waking' });
    expect(fs.readdirSync(path.join(world.dataDir, 'publish', idFor('alice')))).toHaveLength(2);
    expect((await world.api<SourcesResponse>('GET', '/api/sources', { as: 'alice' })).body.sources[0]!.last).toMatchObject({ outcome: 'waiting' });
    // It woke the workspace: the provisioner was asked to start it.
    const start = await waitFor(() => jobs('start')[0], 4000);
    expect(server().db.prepare(`SELECT reason FROM workspace_wakes WHERE user_id = '${idFor('alice')}' ORDER BY at DESC LIMIT 1`).get()).toEqual({ reason: 'publish' });
    expect((await provisioner.step(start.id, 'accepted')).status).toBe(200);
    expect((await provisioner.done(start.id, true, null, 'started')).status).toBe(200);
    await runnerUp();
    const trigger = await waitFor(() => triggers('publish')[0], 4000);
    expect(trigger).toMatchObject({ kind: 'widget', name: 'budget', source: 'budget-repo', version: 'abc1234' });
    const fetched = await world.request('GET', `/api/workspace/publish/${trigger.id}`, { token: 'alice' });
    const { files } = (await fetched.json()) as { files: { path: string; content: string }[] };
    for (const kind of ['published', 'draft']) {
      await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles(Object.fromEntries(files.map((f) => [`widgets/budget/${f.path}`, f.content]))) } });
    }
    expect((await world.request('POST', `/api/workspace/publish/${trigger.id}/done`, { token: 'alice', body: { ok: true, commit: 'd'.repeat(40) } })).status).toBe(200);
    expect((await world.api<SourcesResponse>('GET', '/api/sources', { as: 'alice' })).body.sources[0]!.last).toMatchObject({ outcome: 'taken', commit: 'd'.repeat(40) });
    expect((await world.api('GET', '/api/data/budget', { as: 'alice' })).body.data).toEqual({ balance: 1 });
    expect(fs.readdirSync(path.join(world.dataDir, 'publish', idFor('alice')))).toEqual([]);
  });

  it('a wake that fails fails the publish, and its files go', async () => {
    const made = await world.api<MadeSourceResponse>('POST', '/api/sources', { as: 'alice', body: { name: 'budget-repo', widgets: ['budget'], place: true, ends: null } });
    await fallAsleep();
    const res = await world.hub.shellApp.request(`${BASE}/api/publish/widgets/budget`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${made.body.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ files: { 'index.html': '<p>budget</p>', 'widget.json': JSON.stringify({ version: 1, title: 'Budget' }) }, version: 'abc1234' }),
    });
    expect(res.status).toBe(202);
    const start = await waitFor(() => jobs('start')[0], 4000);
    expect((await provisioner.step(start.id, 'accepted')).status).toBe(200);
    expect((await provisioner.done(start.id, false, 'start_failed', 'docker start failed')).status).toBe(200);
    await waitFor(async () => ((await world.api<SourcesResponse>('GET', '/api/sources', { as: 'alice' })).body.sources[0]!.last?.outcome === 'not_woken' ? true : undefined), 6000);
    expect(fs.readdirSync(path.join(world.dataDir, 'publish', idFor('alice')))).toEqual([]);
  });
});

const publishBody = (version = 'abc1234') => JSON.stringify({ files: { 'index.html': '<p>budget</p>', 'widget.json': JSON.stringify({ version: 1, title: 'Budget' }) }, version });
const publish = (token: string, name = 'budget', version = 'abc1234') =>
  world.hub.shellApp.request(`${BASE}/api/publish/widgets/${name}`, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: publishBody(version) });

describe('a publish wakes quietly', () => {
  it('at most once in 10 minutes: one that comes sooner while it sleeps is refused 503 busy with Retry-After, and nothing of it stays', async () => {
    const made = await world.api<MadeSourceResponse>('POST', '/api/sources', { as: 'alice', body: { name: 'budget-repo', widgets: ['budget', 'other'], place: true, ends: null } });
    await fallAsleep();
    expect((await publish(made.body.token)).status).toBe(202);
    const start = await waitFor(() => jobs('start')[0], 4000);
    // The wake fails (a stand-in's refusal), quietly: no failed wake of the account's.
    expect((await provisioner.step(start.id, 'accepted')).status).toBe(200);
    expect((await provisioner.done(start.id, false, 'start_failed', 'docker start failed')).status).toBe(200);
    await waitFor(() => (server().sleep.state(idFor('alice')) === 'asleep' ? true : undefined));
    expect(server().sleep.status(idFor('alice'))?.failed).toBeNull();
    // A second publish within the 10 minutes: refused before its body, and no wake.
    const again = await publish(made.body.token, 'other');
    expect(again.status).toBe(503);
    expect(((await again.json()) as { error: { code: string } }).error.code).toBe('busy');
    expect(Number(again.headers.get('retry-after'))).toBeGreaterThanOrEqual(60);
    expect(jobs('start')).toHaveLength(1);
    expect(fs.readdirSync(path.join(world.dataDir, 'publish', idFor('alice')))).toEqual([]);
    // After them, one may wake it again.
    offset += 10 * MIN + 1000;
    expect((await publish(made.body.token, 'other')).status).toBe(202);
    await waitFor(() => jobs('start')[1], 4000);
  });

  it('is not the workspace being used: once the publish is taken, it sleeps again without waiting SLEEP_AFTER', async () => {
    const made = await world.api<MadeSourceResponse>('POST', '/api/sources', { as: 'alice', body: { name: 'budget-repo', widgets: ['budget'], place: true, ends: null } });
    await fallAsleep();
    expect((await publish(made.body.token)).status).toBe(202);
    const start = await waitFor(() => jobs('start')[0], 4000);
    expect((await provisioner.step(start.id, 'accepted')).status).toBe(200);
    expect((await provisioner.done(start.id, true, null, 'started')).status).toBe(200);
    await runnerUp();
    const trigger = await waitFor(() => triggers('publish')[0], 4000);
    // While it is on its way, once checked, the workspace is busy with it.
    expect(server().publishes.inProgress()).toHaveLength(1);
    expect((await world.request('POST', `/api/workspace/publish/${trigger.id}/done`, { token: 'alice', body: { ok: true, commit: 'd'.repeat(40) } })).status).toBe(200);
    // Taken: the next round asks it to sleep: the wake did not start a SLEEP_AFTER of its own.
    await server().sleep.tick();
    await waitFor(() => triggers('sleep')[0], 4000);
  });

  it('makes no room on a full server: the wake fails at once, puts nobody to sleep, and the publish is dropped', async () => {
    const made = await world.api<MadeSourceResponse>('POST', '/api/sources', { as: 'alice', body: { name: 'budget-repo', widgets: ['budget'], place: true, ends: null } });
    await fallAsleep();
    expect((await publish(made.body.token)).status).toBe(202);
    const start = await waitFor(() => jobs('start')[0], 4000);
    expect((await provisioner.step(start.id, 'accepted')).status).toBe(200);
    expect((await provisioner.done(start.id, false, 'memory_budget', 'the budget is full')).status).toBe(200);
    await waitFor(async () => ((await world.api<SourcesResponse>('GET', '/api/sources', { as: 'alice' })).body.sources[0]!.last?.outcome === 'not_woken' ? true : undefined), 6000);
    expect(jobs('stop')).toHaveLength(1);
    expect(server().sleep.status(idFor('alice'))?.failed).toBeNull();
    expect(fs.readdirSync(path.join(world.dataDir, 'publish', idFor('alice')))).toEqual([]);
  });
});
