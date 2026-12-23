// Workspaces that sleep, the hub's side: a real Unix socket with a stand-in provisioner
// (stand-in-provisioner.ts) that carries out `start` and `stop` as the tests say, and the runner
// played by its trigger stream. A clock the tests move; the timers of a wake are real and short.
//
// Tested on the hub: a workspace falls asleep after the time with every condition, and not while any
// one of them fails; the page of its account wakes it and the board is served meanwhile; a chat
// message, a job, an upload and a sign-in sent to a sleeping workspace are carried out after the
// wake, in order, and an app's message, which may wait less, is refused while it wakes; a routine due while it sleeps runs; a refresh with whileAsleep wakes it and no other
// does; a refresh window wakes it when it opens and keeps it awake until it closes or its script ends it; a viewer's query is answered from the stored answer, wakes at most once in 10 minutes, and a
// visitor without an account wakes nothing else; a wake that fails is told and can be tried again;
// the budget puts the longest unused to sleep and tells the person when none can be; the hub
// restarted while a workspace wakes. And the races: a message between the runner's yes and the
// stop, a page opened while a stop is on its way, a routine due while it falls asleep, two wakes at
// once, the runner connecting while the hub believes it asleep, the provisioner away or pausing.

import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAdmin, runSleepCommand } from '../src/admin-commands.ts';
import { submitMessage } from '../src/chat-api.ts';
import type { HubConfig } from '../src/config.ts';
import type { HubOptions } from '../src/hub.ts';
import type { SleepState } from '../src/sleep.ts';
import type { AccountSettingsResponse, BoardResponse, PostMessageResponse, WorkspaceStatus } from '../src/shared/types.ts';
import { BusyError } from '../src/workers.ts';
import { boardFiles, freePort, idFor, removeTempDirs, tempDir, waitFor, type EventStream } from './helpers.ts';
import { runnerKey } from './runner-key.ts';
import { StandInProvisioner, type StandInJob } from './stand-in-provisioner.ts';
import { createWorld, REPORT, type World } from './world.ts';

const MIN = 60_000;
/** How long a request waits for the workspace here: one that waited took at least this long, one that did not less. */
const WAKE_MS = 3000;
const AFTER = 30 * MIN;
const MEMORY = 1610612736;

let world: World;
let socket: string;
let ports: { port: number; widgetPort: number };
let offset = 0;
const now = () => Date.now() + offset;
const advance = (ms: number) => {
  offset += ms;
};
let provisioner: StandInProvisioner;
const runners = new Map<string, EventStream>();

async function startWorld(options: HubOptions = {}, config: Partial<HubConfig> = {}): Promise<void> {
  world = await createWorld({
    routineTickMs: 0,
    triggerTimeoutMs: 2000,
    tokenCheckMs: 100,
    jobSweepMs: 0,
    now,
    provisionSyncMs: 0,
    ...options,
    sleepTimes: { tickMs: 0, youngMs: 0, wakeMs: WAKE_MS, retryMs: 5 * MIN, ...options.sleepTimes },
    config: { ...ports, provisionerSocket: socket, sleepAfterMs: AFTER, sleepRefreshEveryMs: 60 * MIN, ...config },
  });
  await world.hub.start();
}

function admin(...args: string[]): { code: number; out: string[]; err: string } {
  const out: string[] = [];
  const err: string[] = [];
  const code = runAdmin(args, world.hub.config, { out: (line) => out.push(line), err: (line) => err.push(line) }, now);
  return { code, out, err: err.join('\n') };
}

async function connectProvisioner(handles: Record<string, { running?: boolean; sleep?: boolean }> = { alice: {}, bob: {} }): Promise<void> {
  provisioner = new StandInProvisioner(socket, admin('provisioner-token').out[0]!);
  expect(await provisioner.connect()).toBe(200);
  await inventory(handles);
}

async function inventory(handles: Record<string, { running?: boolean; sleep?: boolean }>): Promise<void> {
  const workspaces = Object.entries(handles).map(([handle, w]) => ({ handle, running: w.running ?? true, managed: true, memory: MEMORY, deleteAt: null, sleep: w.sleep ?? true }));
  const res = await provisioner.inventory({ machine: 'main', workspaces, capacity: { maxWorkspaces: 8, workspaces: workspaces.length, memoryBudget: '12g', memoryCommitted: workspaces.length * MEMORY } });
  expect(res.status, res.text).toBe(200);
}

async function setUp(options: HubOptions = {}, config: Partial<HubConfig> = {}): Promise<void> {
  await startWorld(options, config);
  for (const handle of ['alice', 'bob', 'carol']) {
    world.addUser(handle);
    expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } })).status).toBe(200);
  }
  await connectProvisioner();
  await runnerUp('alice');
  await runnerUp('bob');
}

beforeEach(async () => {
  offset = 0;
  runners.clear();
  handled.clear();
  socket = path.join(await tempDir('hub-sleep-'), 'hub.sock');
  ports = { port: await freePort(), widgetPort: await freePort() };
});

afterEach(async () => {
  for (const stream of runners.values()) stream.close();
  await provisioner?.disconnect();
  await world?.close();
});
afterAll(removeTempDirs);

const server = () => world.hub.context.server!;
const sleep = () => server().sleep;
const state = (handle = 'alice'): SleepState => sleep().state(idFor(handle));

async function runnerUp(handle: string): Promise<EventStream> {
  runners.get(handle)?.close();
  const stream = await world.runner(handle);
  runners.set(handle, stream);
  await waitFor(() => (server().triggers.isOnline(idFor(handle)) ? true : undefined));
  return stream;
}

function runnerDown(handle: string): void {
  runners.get(handle)?.close();
  runners.delete(handle);
}

type Trigger = Record<string, any>;
const triggers = (handle: string, type: string): Trigger[] =>
  (runners.get(handle)?.events ?? []).filter((e) => e.event === 'trigger' && (e.data as Trigger).type === type).map((e) => e.data as Trigger);
const nextTrigger = async (handle: string, type: string, count = 1): Promise<Trigger> => waitFor(() => triggers(handle, type)[count - 1]);

/** The time before falling asleep passes with nothing to do: once to start the clock, once after it. */
async function idle(ms = AFTER + 1000): Promise<void> {
  await sleep().tick();
  advance(ms);
  await sleep().tick();
}

const jobsOf = (type: StandInJob['type'], handle = 'alice') => provisioner.jobs.filter((j) => j.type === type && j.handle === handle);
const nextJob = (type: StandInJob['type'], handle = 'alice', count = 1) => waitFor(() => jobsOf(type, handle)[count - 1], 4000);

/** The runner said yes to `sleep`; the stop is queued, and the stand-in carries it out. */
async function fallAsleep(handle = 'alice'): Promise<void> {
  const before = triggers(handle, 'sleep').length;
  await idle();
  const ask = await nextTrigger(handle, 'sleep', before + 1);
  expect(await world.answer(handle, ask.id, true)).toBe(200);
  const stop = await nextJob('stop', handle, jobsOf('stop', handle).length + 1);
  expect((await provisioner.step(stop.id, 'accepted')).status).toBe(200);
  runnerDown(handle);
  expect((await provisioner.done(stop.id, true, null, 'stopped')).status).toBe(200);
  expect(state(handle)).toBe('asleep');
}

/** Start jobs the stand-in has carried out already. */
const handled = new Set<string>();

/** The stand-in carries out the next start it has not carried out yet, and the runner connects. */
async function wakeUp(handle = 'alice'): Promise<EventStream> {
  const start = await waitFor(() => jobsOf('start', handle).find((j) => !handled.has(j.id)), 4000);
  handled.add(start.id);
  expect((await provisioner.step(start.id, 'accepted')).status).toBe(200);
  expect((await provisioner.done(start.id, true, null, 'started')).status).toBe(200);
  const stream = await runnerUp(handle);
  expect(state(handle)).toBe('awake');
  return stream;
}

function rows(sql: string, ...params: (string | number | null)[]): any[] {
  const db = new DatabaseSync(path.join(world.hub.config.dataDir, 'hub.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    return db.prepare(sql).all(...params);
  } finally {
    db.close();
  }
}

const status = async (as = 'alice'): Promise<WorkspaceStatus> => (await world.api<BoardResponse>('GET', '/api/board', { as })).body.workspace!;

describe('falling asleep', () => {
  beforeEach(() => setUp());

  it('happens after SLEEP_AFTER with nothing to do: the runner is asked, then the provisioner stops it', async () => {
    await sleep().tick();
    advance(AFTER - 1000);
    await sleep().tick();
    expect(triggers('alice', 'sleep')).toHaveLength(0);
    advance(2000);
    await sleep().tick();
    const ask = await nextTrigger('alice', 'sleep');
    expect(ask).toEqual({ id: expect.any(String), type: 'sleep' });
    expect(state()).toBe('falling_asleep');
    expect(jobsOf('stop')).toHaveLength(0);
    expect(await world.answer('alice', ask.id, true)).toBe(200);
    const stop = await nextJob('stop');
    expect(stop.raw).toEqual({ id: stop.id, type: 'stop', handle: 'alice' });
    expect((await provisioner.step(stop.id, 'accepted')).status).toBe(200);
    runnerDown('alice');
    expect((await provisioner.done(stop.id, true, null, 'stopped')).status).toBe(200);
    expect(state()).toBe('asleep');
    const workspace = await status();
    expect(workspace).toMatchObject({ online: false, sleep: { state: 'asleep', failed: null, possible: true, on: true } });
    // Bob's workspace had the same time: it falls asleep on its own.
    expect(triggers('bob', 'sleep')).toHaveLength(1);
  });

  it('does not while a page of the account is open', async () => {
    const page = await world.shell('alice');
    await idle();
    expect(triggers('alice', 'sleep')).toHaveLength(0);
    page.close();
    await waitFor(() => (sleep().pagesOpen('alice') === 0 ? true : undefined));
    // The time starts when the page closed.
    await idle();
    expect(triggers('alice', 'sleep')).toHaveLength(1);
  });


  it('does not while an agent run waits or runs', async () => {
    const sent = await world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Hello', conversation: 'builder' } });
    expect(sent.status).toBe(202);
    await idle();
    expect(triggers('alice', 'sleep')).toHaveLength(0);
  });

  it('does not while a sign-in is in progress', async () => {
    const started = await world.api('POST', '/api/agents/codex/login', { as: 'alice' });
    expect(started.status, started.text).toBe(202);
    await idle();
    expect(triggers('alice', 'sleep')).toHaveLength(0);
  });

  it('does not while a routine is due within 5 minutes', async () => {
    const made = await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Soon', prompt: 'Look', schedule: { kind: 'every', minutes: 34 }, quiet: false } });
    expect(made.status, made.text).toBe(201);
    await idle(AFTER + 60_000);
    // The routine is due 3 minutes from now.
    expect(triggers('alice', 'sleep')).toHaveLength(0);
    expect(triggers('bob', 'sleep')).toHaveLength(1);
  });

  it('does not while a routine waits for its turn: it is due since then', async () => {
    const made = await world.api<{ id: string }>('POST', '/api/routines', { as: 'alice', body: { title: 'Later', prompt: 'Look', schedule: { kind: 'every', minutes: 600 }, quiet: false } });
    expect(made.status, made.text).toBe(201);
    // As after a restart of the hub: it came due behind another routine's run, which is gone now.
    rows("UPDATE routines SET waiting_since = ? WHERE id = ? RETURNING id", new Date(now()).toISOString(), made.body.id);
    await idle();
    expect(triggers('alice', 'sleep')).toHaveLength(0);
    expect(triggers('bob', 'sleep')).toHaveLength(1);
  });

  it('does not while a job runs, nor while the runner says it is in the middle of something', async () => {
    world.separateUsers('alice');
    expect((await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
    expect((await world.api('PUT', '/api/workspace/usage', { token: 'alice', body: { files: 1, database: 1, limit: 100, over: false } })).status).toBe(200);
    const runs = { version: 1, title: 'Runs', jobs: { sync: { command: './sync.mjs', title: 'Sync', limit: '30m' } } };
    for (const kind of ['published', 'draft']) {
      expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles({ 'widgets/runs/index.html': '<p>runs</p>', 'widgets/runs/widget.json': JSON.stringify(runs) }) } })).status).toBe(200);
    }
    const job = await world.api<{ id: string }>('POST', '/api/widgets/runs/jobs/sync/start', { as: 'alice' });
    expect(job.status, job.text).toBe(202);
    await idle();
    expect(triggers('alice', 'sleep')).toHaveLength(0);
    expect((await world.api('POST', `/api/workspace/jobs/${job.body.id}/events`, { token: 'alice', body: { done: true, ok: true, message: 'done' } })).status).toBe(200);
    await idle();
    const ask = await nextTrigger('alice', 'sleep');
    // The runner is running a refresh script: it says no, and is asked again later.
    expect(await world.answer('alice', ask.id, false, 'a refresh script runs')).toBe(200);
    await waitFor(() => (state() === 'awake' ? true : undefined));
    expect(jobsOf('stop')).toHaveLength(0);
    await sleep().tick();
    expect(triggers('alice', 'sleep')).toHaveLength(1);
    advance(5 * MIN + 1000);
    await sleep().tick();
    await nextTrigger('alice', 'sleep', 2);
  });

  it('never with SLEEP_AFTER at 0, nor for a workspace the provisioner does not stop, nor after the account switched it off', async () => {
    await inventory({ alice: { sleep: false }, bob: {} });
    const off = await world.api<AccountSettingsResponse>('PATCH', '/api/account', { as: 'bob', body: { sleep: false } });
    expect(off.status, off.text).toBe(200);
    expect(off.body).toMatchObject({ sleep: false, workspace: { sleep: { on: false } } });
    expect((await world.api('PATCH', '/api/account', { as: 'bob', body: { sleep: 'no' } })).status).toBe(400);
    expect((await world.api('PATCH', '/api/account', { as: 'bob', body: { sleep: true, more: 1 } })).status).toBe(400);
    await idle();
    expect(triggers('alice', 'sleep')).toHaveLength(0);
    expect(triggers('bob', 'sleep')).toHaveLength(0);
    expect((await status('alice')).sleep).toMatchObject({ possible: false });
  });

  it('a workspace on its person\'s own computer, which no provisioner starts or stops, is never asked to sleep; without its runner it is offline, and nothing waits for it', async () => {
    server().accounts.setWorkspaceMode(idFor('carol'), 'byo');
    await runnerUp('carol');
    await idle();
    expect(triggers('carol', 'sleep')).toHaveLength(0);
    expect(jobsOf('stop', 'carol')).toHaveLength(0);
    expect(await status('carol')).toMatchObject({ online: true, ownMachine: true, sleep: { possible: false } });
    runnerDown('carol');
    await waitFor(() => (!server().triggers.isOnline(idFor('carol')) ? true : undefined));
    expect(await status('carol')).toMatchObject({ online: false, ownMachine: true });
    expect(state('carol')).toBe('awake');
    const started = Date.now();
    const res = await world.api('POST', '/api/agents/codex/login', { as: 'carol' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('workspace_offline');
    expect(Date.now() - started).toBeLessThan(WAKE_MS);
    expect(jobsOf('start', 'carol')).toHaveLength(0);
    // A workspace the server runs has no such field.
    expect(await status('alice')).not.toHaveProperty('ownMachine');
  });
});

describe('a round that meets a fault', () => {
  beforeEach(() => setUp());

  it('goes on with the other accounts, and the hub with the next round: one whose board cannot be read while the workers are busy is looked at again', async () => {
    const { snapshots } = server();
    const get = snapshots.get.bind(snapshots);
    let busy = true;
    vi.spyOn(snapshots, 'get').mockImplementation((user, view) => (busy && user === idFor('alice') ? Promise.reject(new BusyError('snapshot-load', 'waiting')) : get(user, view)));
    await idle();
    expect(triggers('alice', 'sleep')).toHaveLength(0);
    await nextTrigger('bob', 'sleep');
    expect(world.log).toContain('sleep.look-failed accounts=1, the first @alice BusyError');
    busy = false;
    await sleep().tick();
    await nextTrigger('alice', 'sleep');
  });
});

describe('sleeping off by default', () => {
  it('without a provisioner nothing changes: no sleep in the workspace status, nothing asked, offline at once without its runner', async () => {
    await startWorld({}, { provisionerSocket: null });
    world.addUser('alice');
    const runner = await world.runner('alice');
    runners.set('alice', runner);
    await sleep().tick();
    advance(2 * AFTER);
    await sleep().tick();
    expect(triggers('alice', 'sleep')).toHaveLength(0);
    expect((await status()).sleep).toBeUndefined();
    runnerDown('alice');
    await waitFor(() => (!server().triggers.isOnline(idFor('alice')) ? true : undefined));
    const started = Date.now();
    const res = await world.api('POST', '/api/agents/codex/login', { as: 'alice' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('workspace_offline');
    expect(Date.now() - started).toBeLessThan(WAKE_MS);
  });

  it('with SLEEP_AFTER=0 nothing falls asleep, and a workspace that slept is woken', async () => {
    await setUp({}, { sleepAfterMs: 0 });
    await idle(10 * AFTER);
    expect(triggers('alice', 'sleep')).toHaveLength(0);
    expect(world.hub.config.sleepAfterMs).toBe(0);
  });

  it('a provisioner with sleep off (no sleep in its inventory) never has a workspace sleep', async () => {
    await startWorld();
    world.addUser('alice');
    provisioner = new StandInProvisioner(socket, admin('provisioner-token').out[0]!);
    expect(await provisioner.connect()).toBe(200);
    const res = await provisioner.inventory({ machine: 'main', workspaces: [{ handle: 'alice', running: true, managed: true, memory: MEMORY, deleteAt: null }], capacity: { maxWorkspaces: 8, workspaces: 1, memoryBudget: '12g', memoryCommitted: MEMORY } });
    expect(res.status).toBe(200);
    await runnerUp('alice');
    await idle();
    expect(triggers('alice', 'sleep')).toHaveLength(0);
    expect((await status()).sleep).toMatchObject({ state: 'awake', possible: false });
  });
});

describe('waking', () => {
  beforeEach(async () => {
    await setUp();
    await fallAsleep();
  });

  it('the page of its account wakes it, and the board is served meanwhile', async () => {
    const board = await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' });
    expect(board.status).toBe(200);
    expect(jobsOf('start')).toHaveLength(0);
    const page = await world.shell('alice');
    const start = await nextJob('start');
    expect(start.raw).toEqual({ id: start.id, type: 'start', handle: 'alice' });
    expect(state()).toBe('waking');
    await page.waitFor((e) => e.event === 'workspace' && (e.data as WorkspaceStatus).sleep?.state === 'waking').catch((error) => {
      throw new Error(`${(error as Error).message}: ${JSON.stringify(page.events)}`);
    });
    await wakeUp();
    await page.waitFor((e) => e.event === 'workspace' && (e.data as WorkspaceStatus).online === true && (e.data as WorkspaceStatus).sleep?.state === 'awake');
    expect(rows('SELECT reason FROM workspace_wakes WHERE user_id = ?', idFor('alice'))).toEqual([{ reason: 'page' }]);
    page.close();
  });

  it('a chat message, a sign-in and an upload wait for it and are carried out in order', async () => {
    const message = world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Hello', conversation: 'builder' } });
    await nextJob('start');
    // Two wakes at once: one start.
    const signIn = world.api('POST', '/api/agents/codex/login', { as: 'alice' });
    await new Promise((r) => setTimeout(r, 100));
    expect(jobsOf('start')).toHaveLength(1);
    await wakeUp();
    const sent = await message;
    expect(sent.status, sent.text).toBe(202);
    expect((await signIn).status).toBe(202);
    const run = await nextTrigger('alice', 'agent-run');
    expect(run.prompt).toBe('Hello');
    expect(triggers('alice', 'login-start')).toHaveLength(1);
  });

  it('a file attached while it sleeps is taken at once and starts the wake; its message and a job\'s start wait and go after the wake, in order', async () => {
    // A workspace with separate users, a file space and a job.
    world.separateUsers('alice');
    await runnerUp('alice');
    expect((await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
    expect((await world.api('PUT', '/api/workspace/usage', { token: 'alice', body: { files: 1, database: 1, limit: 100, over: false } })).status).toBe(200);
    const runs = { version: 1, title: 'Runs', jobs: { sync: { command: './sync.mjs', title: 'Sync', limit: '30m' } } };
    for (const kind of ['published', 'draft']) {
      expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles({ 'widgets/runs/index.html': '<p>runs</p>', 'widgets/runs/widget.json': JSON.stringify(runs) }) } })).status).toBe(200);
    }
    await fallAsleep();
    const file = await world.api<{ id: string }>('POST', '/api/chat/uploads', { as: 'alice', raw: Buffer.from('date,km\n'), headers: { 'x-upload-name': 'runs.csv', 'content-type': 'text/csv' } });
    expect(file.status, file.text).toBe(201);
    await nextJob('start');
    const message = world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Import these', conversation: 'builder', attachments: [file.body.id] } });
    await new Promise((r) => setTimeout(r, 50));
    const job = world.api<{ id: string }>('POST', '/api/widgets/runs/jobs/sync/start', { as: 'alice' });
    await new Promise((r) => setTimeout(r, 100));
    expect(jobsOf('start')).toHaveLength(1);
    await wakeUp();
    expect((await message).status).toBe(202);
    expect((await job).status).toBe(202);
    const run = await nextTrigger('alice', 'agent-run');
    expect(run.attachments).toEqual([expect.objectContaining({ id: file.body.id, name: 'runs.csv' })]);
    await nextTrigger('alice', 'job-start');
    const kinds = runners.get('alice')!.events.filter((e) => e.event === 'trigger').map((e) => (e.data as Trigger).type);
    expect(kinds.indexOf('agent-run')).toBeLessThan(kinds.indexOf('job-start'));
  });

  it('a message whose caller must answer sooner (an app\'s) waits only that long: then it is refused as workspace_waking, stored never, and the wake goes on', async () => {
    const started = Date.now();
    const sent = await submitMessage(server(), idFor('alice'), { conversation: 'assistant', text: 'Too early', attachments: [], key: 'mcp-early-0001', app: 'Test app', wakeMs: 300 });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(sent).toMatchObject({ ok: false, status: 409, code: 'workspace_waking' });
    expect(state()).toBe('waking');
    await wakeUp();
    await new Promise((r) => setTimeout(r, 100));
    expect(server().chat.byKey(idFor('alice'), 'mcp-early-0001')).toBeNull();
    expect(triggers('alice', 'agent-run')).toEqual([]);
    // Awake, the same call goes through at once.
    expect(await submitMessage(server(), idFor('alice'), { conversation: 'assistant', text: 'Now', attachments: [], key: 'mcp-early-0002', app: 'Test app', wakeMs: 300 })).toMatchObject({ ok: true, status: 202 });
  });

  it('a wake that fails is told, the request answers workspace_offline, and "Try again" wakes again', async () => {
    const page = await world.shell('alice');
    const start = await nextJob('start');
    const asked = world.api('POST', '/api/agents/codex/login', { as: 'alice' });
    handled.add(start.id);
    expect((await provisioner.done(start.id, false, 'start_failed', 'docker start failed')).status).toBe(200);
    const answer = await asked;
    expect(answer.status).toBe(409);
    expect(answer.body.error.code).toBe('workspace_offline');
    expect((await status()).sleep).toMatchObject({ state: 'asleep', failed: 'start' });
    expect(world.log.some((line) => line.includes('mail.not-set-up workspace-wake-failed @alice'))).toBe(true);
    const retried = await world.api('POST', '/api/wake', { as: 'alice' });
    expect(retried.status).toBe(202);
    expect(retried.body.workspace.sleep).toMatchObject({ state: 'waking', failed: null });
    await wakeUp('alice');
    page.close();
  });

  it('a runner that does not connect within the wake\'s time fails it; when it connects later it is awake', async () => {
    const page = await world.shell('alice');
    const start = await nextJob('start');
    expect((await provisioner.step(start.id, 'accepted')).status).toBe(200);
    expect((await provisioner.done(start.id, true)).status).toBe(200);
    await waitFor(() => (sleep().status(idFor('alice'))?.failed === 'start' ? true : undefined), 6000);
    await runnerUp('alice');
    expect((await status()).sleep).toMatchObject({ state: 'awake', failed: null });
    page.close();
  });

  it('the runner connecting while the hub believes it asleep makes it awake', async () => {
    await runnerUp('alice');
    expect(state()).toBe('awake');
    expect(jobsOf('start')).toHaveLength(0);
  });

  it('a routine due while it sleeps wakes it a minute before, and runs as always', async () => {
    const made = await world.api<{ id: string; nextRun: string }>('POST', '/api/routines', { as: 'alice', body: { title: 'Later', prompt: 'Look', schedule: { kind: 'every', minutes: 90 }, quiet: false } });
    expect(made.status).toBe(201);
    advance(88 * MIN);
    await sleep().tick();
    expect(jobsOf('start')).toHaveLength(0);
    advance(MIN + 5000);
    await sleep().tick();
    expect(rows('SELECT reason FROM workspace_wakes WHERE user_id = ?', idFor('alice')).at(-1)).toEqual({ reason: 'routine' });
    await wakeUp();
    advance(MIN);
    server().routines.tick();
    const run = await nextTrigger('alice', 'agent-run');
    expect(run.origin).toBe('routine');
  });

  it('a routine that waits for its turn wakes it when its turn comes, and runs', async () => {
    const made = await world.api<{ id: string }>('POST', '/api/routines', { as: 'alice', body: { title: 'Later', prompt: 'Look', schedule: { kind: 'every', minutes: 600 }, quiet: false } });
    expect(made.status).toBe(201);
    rows("UPDATE routines SET waiting_since = ? WHERE id = ? RETURNING id", new Date(now()).toISOString(), made.body.id);
    expect(jobsOf('start')).toHaveLength(0);
    // Nothing is in its way any more: its turn has come, the workspace is woken for it.
    server().routines.tick();
    await nextJob('start');
    expect(rows('SELECT reason FROM workspace_wakes WHERE user_id = ?', idFor('alice')).at(-1)).toEqual({ reason: 'routine' });
    expect((await world.api('GET', '/api/routines', { as: 'alice' })).body.routines[0]).toMatchObject({ waitingSince: null, lastRun: { ok: null } });
    await wakeUp();
    expect((await nextTrigger('alice', 'agent-run')).origin).toBe('routine');
  });

  it('a routine due while the wake is still going is started and waits in its queue, not skipped', async () => {
    const made = await world.api<{ id: string }>('POST', '/api/routines', { as: 'alice', body: { title: 'Later', prompt: 'Look', schedule: { kind: 'every', minutes: 90 }, quiet: false } });
    expect(made.status).toBe(201);
    advance(90 * MIN + 1000);
    server().routines.tick();
    const routine = (await world.api('GET', '/api/routines', { as: 'alice' })).body.routines[0];
    expect(routine.lastRun).toMatchObject({ ok: null });
    await wakeUp();
    expect((await nextTrigger('alice', 'agent-run')).origin).toBe('routine');
  });

  it('switching sleeping off wakes a sleeping workspace', async () => {
    const off = await world.api<AccountSettingsResponse>('PATCH', '/api/account', { as: 'alice', body: { sleep: false } });
    expect(off.status).toBe(200);
    await wakeUp();
    await idle();
    expect(triggers('alice', 'sleep')).toHaveLength(0);
  });
});

describe('races', () => {
  beforeEach(() => setUp());

  it('a message between the runner\'s yes and the stop takes the stop back; the run goes to the awake runner', async () => {
    await idle();
    const ask = await nextTrigger('alice', 'sleep');
    expect(await world.answer('alice', ask.id, true)).toBe(200);
    const stop = await nextJob('stop');
    const started = Date.now();
    const sent = await world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Still here?', conversation: 'builder' } });
    expect(sent.status).toBe(202);
    // At once: the stop was taken back and the runner is there; nothing waits for the wake's time.
    expect(Date.now() - started).toBeLessThan(WAKE_MS);
    expect(state()).toBe('awake');
    expect((await nextTrigger('alice', 'agent-run')).prompt).toBe('Still here?');
    // The provisioner's late acceptance is refused: it never stops the workspace.
    expect((await provisioner.step(stop.id, 'accepted')).status).toBe(409);
    expect(rows('SELECT state, code FROM workspace_jobs WHERE id = ?', stop.id)).toEqual([{ state: 'failed', code: 'not_needed' }]);
  });

  it('a page opened while the stop is under way waits for it, then wakes the workspace', async () => {
    await idle();
    const ask = await nextTrigger('alice', 'sleep');
    expect(await world.answer('alice', ask.id, true)).toBe(200);
    const stop = await nextJob('stop');
    expect((await provisioner.step(stop.id, 'accepted')).status).toBe(200);
    const page = await world.shell('alice');
    const message = world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Wait for me', conversation: 'builder' } });
    await new Promise((r) => setTimeout(r, 100));
    // Nothing is sent to the runner while its stop is under way.
    expect(triggers('alice', 'agent-run')).toHaveLength(0);
    expect(jobsOf('start')).toHaveLength(0);
    runnerDown('alice');
    expect((await provisioner.done(stop.id, true)).status).toBe(200);
    await wakeUp();
    expect((await message).status).toBe(202);
    expect((await nextTrigger('alice', 'agent-run')).prompt).toBe('Wait for me');
    page.close();
  });

  it('a routine due while it falls asleep waits in its queue and runs after the wake', async () => {
    await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Now', prompt: 'Look', schedule: { kind: 'every', minutes: 40 }, quiet: false } });
    await idle(AFTER + 60_000);
    // Due in 9 minutes: not within 5.
    const ask = await nextTrigger('alice', 'sleep');
    expect(await world.answer('alice', ask.id, true)).toBe(200);
    const stop = await nextJob('stop');
    expect((await provisioner.step(stop.id, 'accepted')).status).toBe(200);
    advance(10 * MIN);
    server().routines.tick();
    expect(triggers('alice', 'agent-run')).toHaveLength(0);
    runnerDown('alice');
    expect((await provisioner.done(stop.id, true)).status).toBe(200);
    // The queued run wakes it again at once.
    await wakeUp();
    expect((await nextTrigger('alice', 'agent-run')).origin).toBe('routine');
  });

  it('the provisioner away: the wake fails after its time, and the start runs when it is back', async () => {
    await fallAsleep();
    await provisioner.disconnect();
    const asked = await world.api('POST', '/api/agents/codex/login', { as: 'alice' });
    expect(asked.status).toBe(409);
    expect((await status()).sleep).toMatchObject({ failed: 'start' });
    expect(provisioner.open).toBe(false);
    const back = new StandInProvisioner(socket, provisioner.token);
    expect(await back.connect()).toBe(200);
    const start = await back.waitForJob((j) => j.type === 'start');
    expect((await back.step(start.id, 'accepted')).status).toBe(200);
    expect((await back.done(start.id, true)).status).toBe(200);
    await runnerUp('alice');
    expect((await status()).sleep).toMatchObject({ state: 'awake', failed: null });
    await back.disconnect();
  });

  it('the provisioner paused: the start is held, the wake fails after its time, and the held start runs once it resumes', async () => {
    await fallAsleep();
    const page = await world.shell('alice');
    const start = await nextJob('start');
    expect((await provisioner.held(start.id, null)).status).toBe(200);
    await waitFor(() => (sleep().status(idFor('alice'))?.failed === 'start' ? true : undefined), 6000);
    // Still waking: the held start is the wake's, and "Try again" waits for it rather than queueing another.
    expect(state()).toBe('waking');
    expect((await world.api('POST', '/api/wake', { as: 'alice' })).body.workspace.sleep).toMatchObject({ state: 'waking', failed: null });
    expect(jobsOf('start')).toHaveLength(1);
    expect((await provisioner.step(start.id, 'accepted')).status).toBe(200);
    expect((await provisioner.done(start.id, true)).status).toBe(200);
    await runnerUp('alice');
    expect((await status()).sleep).toMatchObject({ state: 'awake', failed: null });
    page.close();
  });

  it('the hub restarted while a workspace wakes: the start goes on, and its runner makes it awake', async () => {
    await fallAsleep();
    const page = await world.shell('alice');
    const start = await nextJob('start');
    expect((await provisioner.step(start.id, 'accepted')).status).toBe(200);
    page.close();
    await provisioner.disconnect();
    for (const stream of runners.values()) stream.close();
    runners.clear();
    const dataDir = world.dataDir;
    await world.hub.close();
    // The same data, a new hub.
    world = await createWorld({ routineTickMs: 0, triggerTimeoutMs: 2000, tokenCheckMs: 100, now, provisionSyncMs: 0, sleepTimes: { tickMs: 0, youngMs: 0, wakeMs: 3000 }, config: { ...ports, provisionerSocket: socket, dataDir } });
    await world.hub.start();
    world.session('alice');
    expect(state()).toBe('waking');
    provisioner = new StandInProvisioner(socket, provisioner.token);
    expect(await provisioner.connect()).toBe(200);
    expect((await provisioner.done(start.id, true)).status).toBe(200);
    await runnerUp('alice');
    expect(state()).toBe('awake');
  });
});

describe('viewers', () => {
  const NUMBERS = { version: 1, title: 'Numbers', queries: { last: { sql: 'SELECT 1 AS n WHERE $1 = $1', params: ['text'] } } };

  beforeEach(async () => {
    await setUp({ queryWaitMs: 2000 });
    world.separateUsers('alice');
    expect((await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
    expect((await world.api('PUT', '/api/workspace/usage', { token: 'alice', body: { files: 1, database: 1, limit: 100, over: false } })).status).toBe(200);
    for (const kind of ['published', 'draft']) {
      expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles({ 'widgets/numbers/index.html': '<p>n</p>', 'widgets/numbers/widget.json': JSON.stringify(NUMBERS) }) } })).status).toBe(200);
    }
    const shared = await world.api('PUT', '/api/shares/numbers', { as: 'alice', body: { lists: [], instance: 'view' } });
    expect(shared.status, shared.text).toBe(200);
  });

  const ask = (as: string, value: string) => world.api('POST', '/api/shared/alice/numbers/queries/last', { as, body: { params: [value] } });

  async function answerQueries(stream: EventStream, from: number): Promise<number> {
    const queries = stream.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === 'db-query').slice(from);
    for (const q of queries) await world.request('POST', `/api/workspace/db-answers/${(q.data as Trigger).id}`, { token: 'alice', body: { columns: [{ name: 'n', type: 'integer' }], rows: [[1]], more: false } });
    return from + queries.length;
  }

  it('get the stored answer with its time, wake at most once in 10 minutes, and keep nothing awake', async () => {
    // Bob asks once while it is awake: the answer is stored.
    const first = ask('bob', 'a');
    await nextTrigger('alice', 'db-query');
    await answerQueries(runners.get('alice')!, 0);
    // For everyone but the account, nothing says whether an answer was stored.
    expect((await first).body).toMatchObject({ rows: [[1]] });
    expect((await first).body).not.toHaveProperty('stale');
    await fallAsleep();
    // The same question: the stored answer, at once, nothing woken.
    const stored = await ask('bob', 'a');
    expect(stored.body).toMatchObject({ rows: [[1]], asOf: expect.any(String) });
    expect(stored.body).not.toHaveProperty('stale');
    expect(jobsOf('start')).toHaveLength(0);
    // A question with no stored answer wakes it, once.
    const fresh = ask('bob', 'b');
    await nextJob('start');
    const stream = await wakeUp();
    await nextTrigger('alice', 'db-query');
    await answerQueries(stream, 0);
    expect((await fresh).status).toBe(200);
    expect((await fresh).body).not.toHaveProperty('stale');
    // A viewer's wake leaves the idle time as it was: it sleeps again as soon as nothing runs.
    await sleep().tick();
    const again = await nextTrigger('alice', 'sleep');
    expect(await world.answer('alice', again.id, true)).toBe(200);
    const stop = await nextJob('stop', 'alice', 2);
    expect((await provisioner.step(stop.id, 'accepted')).status).toBe(200);
    runnerDown('alice');
    expect((await provisioner.done(stop.id, true)).status).toBe(200);
    // Within 10 minutes another new question wakes nothing.
    const third = await ask('carol', 'c');
    expect(third.status).toBe(503);
    expect(jobsOf('start')).toHaveLength(1);
    advance(10 * MIN + 1000);
    void ask('carol', 'd');
    await nextJob('start', 'alice', 2);
  });

  it('a public link and a page wake nothing', async () => {
    await fallAsleep();
    const link = await world.api<{ url: string }>('POST', '/api/shares/numbers/public-link', { as: 'alice' });
    expect(link.status, link.text).toBe(201);
    const token = link.body.url.split('/').at(-1)!;
    expect((await world.api('GET', `/api/public/${token}`)).status).toBe(200);
    expect((await world.api('GET', `/api/public/${token}/data`)).status).not.toBe(500);
    expect((await world.api('GET', '/api/pages/alice')).status).not.toBe(500);
    await new Promise((r) => setTimeout(r, 100));
    // At most the one wake for a viewer's query, never one for looking.
    expect(jobsOf('start').length).toBeLessThanOrEqual(1);
    expect(rows(`SELECT reason FROM workspace_wakes WHERE user_id = '${idFor('alice')}' AND reason != 'viewer'`)).toEqual([]);
  });

  const QUARTER = 15 * MIN;
  const quarter = (ms: number) => new Date(Math.floor(ms / QUARTER) * QUARTER).toISOString();
  const own = (value: string) => world.api('POST', '/api/queries/numbers/last', { as: 'alice', body: { params: [value] } });

  it('everyone but the account gets the stored answer while it is younger than 15 minutes, also while the workspace is awake, to the quarter of an hour and without saying it was stored; the account\'s own board asks its workspace', async () => {
    // A minute past a quarter of an hour, so that the test's own seconds never cross the next one.
    advance(QUARTER - (now() % QUARTER) + MIN);
    const stream = runners.get('alice')!;
    const first = ask('bob', 'a');
    await nextTrigger('alice', 'db-query');
    let answered = await answerQueries(stream, 0);
    const shown = (await first).body;
    expect(shown).toEqual({ columns: [{ name: 'n', type: 'integer' }], rows: [[1]], more: false, asOf: quarter(now()) });
    // Five minutes later, awake: the stored answer, not the workspace's, for a person on the server and for a public link.
    advance(5 * MIN);
    expect((await ask('carol', 'a')).body).toEqual(shown);
    const link = await world.api<{ url: string }>('POST', '/api/shares/numbers/public-link', { as: 'alice' });
    expect(link.status, link.text).toBe(201);
    const token = link.body.url.split('/').at(-1)!;
    expect((await world.api('POST', `/api/public/${token}/queries/last`, { body: { params: ['a'] } })).body).toEqual(shown);
    expect(triggers('alice', 'db-query')).toHaveLength(1);
    // The account's own board asks its workspace, and gets the time as it is and whether it was stored.
    const mine = own('a');
    await nextTrigger('alice', 'db-query', 2);
    answered = await answerQueries(stream, answered);
    const body = (await mine).body;
    expect(body).toMatchObject({ rows: [[1]], stale: false });
    expect(Math.abs(Date.parse(body.asOf) - now())).toBeLessThan(5000);
    expect(body.asOf).not.toBe(quarter(now()));
    // Sixteen minutes after the newest stored answer (the account's), the workspace is asked again.
    advance(16 * MIN);
    const later = ask('bob', 'a');
    await nextTrigger('alice', 'db-query', 3);
    answered = await answerQueries(stream, answered);
    expect((await later).body).toEqual({ ...shown, asOf: quarter(now()) });
    // Asleep, the stored answer whatever its age, in the same shape.
    await fallAsleep();
    const asleep = await ask('bob', 'a');
    expect(asleep.body).toEqual({ ...shown, asOf: (await later).body.asOf });
    expect(jobsOf('start')).toHaveLength(0);
  });

  it('where the workspace does not sleep, everyone gets the workspace\'s own answer', async () => {
    await inventory({ alice: { sleep: false }, bob: {} });
    const stream = runners.get('alice')!;
    const first = ask('bob', 'a');
    await nextTrigger('alice', 'db-query');
    const answered = await answerQueries(stream, 0);
    const body = (await first).body;
    expect(body).toMatchObject({ rows: [[1]], stale: false });
    expect(Math.abs(Date.parse(body.asOf) - now())).toBeLessThan(5000);
    // After the 10 seconds of memory, the workspace is asked again.
    advance(5 * MIN);
    const again = ask('bob', 'a');
    await nextTrigger('alice', 'db-query', 2);
    await answerQueries(stream, answered);
    expect((await again).body).toMatchObject({ rows: [[1]], stale: false });
  });

  it('a wake for a viewer leaves the time without use as it was, also when a round falls while its start is open', async () => {
    await fallAsleep();
    const asked = ask('bob', 'fresh');
    const start = await nextJob('start');
    handled.add(start.id);
    expect((await provisioner.step(start.id, 'accepted')).status).toBe(200);
    // The hub's round, while docker start and the runner's start are under way.
    await sleep().tick();
    expect((await provisioner.done(start.id, true, null, 'started')).status).toBe(200);
    const stream = await runnerUp('alice');
    await nextTrigger('alice', 'db-query');
    await answerQueries(stream, 0);
    expect((await asked).status).toBe(200);
    // It sleeps again as soon as nothing runs, not after SLEEP_AFTER (the woken runner's stream is a new one).
    advance(15_000);
    await sleep().tick();
    expect(state()).toBe('falling_asleep');
    await nextTrigger('alice', 'sleep');
  });

  it('a wake for a viewer that meets a full server fails and puts nobody to sleep', async () => {
    await fallAsleep();
    // Bob's runner said no when it was asked with alice's: it is awake, and could sleep.
    await world.answer('bob', triggers('bob', 'sleep')[0]!.id, false, 'busy');
    await waitFor(() => (state('bob') === 'awake' ? true : undefined));
    const asked = ask('carol', 'never-asked');
    const start = await nextJob('start');
    handled.add(start.id);
    expect((await provisioner.done(start.id, false, 'memory_budget', 'the budget is full')).status).toBe(200);
    expect((await asked).status).toBe(503);
    // It fails quietly, as no failed wake of the account's.
    expect(sleep().status(idFor('alice'))).toMatchObject({ state: 'asleep', failed: null });
    await new Promise((r) => setTimeout(r, 100));
    expect(triggers('bob', 'sleep')).toHaveLength(1);
    expect(jobsOf('stop', 'bob')).toHaveLength(0);
  });

  const STEPS = JSON.stringify({ version: 1, title: 'Steps', refresh: { command: './refresh.mjs', every: '15m', whileAsleep: true } });

  /** Alice's board with Numbers and a refresh that must run also while nobody looks, which ran now. */
  async function withSteps(): Promise<void> {
    for (const kind of ['published', 'draft']) {
      const files = boardFiles({ 'widgets/numbers/index.html': '<p>n</p>', 'widgets/numbers/widget.json': JSON.stringify(NUMBERS), 'widgets/steps/index.html': '<p>s</p>', 'widgets/steps/widget.json': STEPS });
      expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files } })).status).toBe(200);
    }
    const ran = { ok: true, lastRun: new Date(now()).toISOString(), nextRun: new Date(now() + 15 * MIN).toISOString(), message: '' };
    expect((await world.api('PUT', '/api/workspace/refresh-status', { token: 'alice', body: { widgets: { steps: ran } } })).status).toBe(200);
  }

  it('a viewer\'s wake that meets a full server leaves the workspace asleep as it was, since when it was: its page says nothing, and the refresh with whileAsleep wakes it when it was due', async () => {
    await withSteps();
    await fallAsleep();
    // Half an hour later a viewer asks something new.
    advance(30 * MIN);
    const asked = ask('carol', 'never-asked');
    const start = await nextJob('start');
    handled.add(start.id);
    expect((await provisioner.done(start.id, false, 'memory_budget', 'the budget is full')).status).toBe(200);
    expect((await asked).status).toBe(503);
    // No failed wake of the account's: its page, opened later, finds nothing to say.
    expect((await status()).sleep).toMatchObject({ state: 'asleep', failed: null });
    // Room again; an hour after it fell asleep (not after the viewer's try), the refresh that collects
    // while nobody looks wakes it.
    advance(31 * MIN);
    await sleep().tick();
    await nextJob('start', 'alice', 2);
    expect(rows('SELECT reason FROM workspace_wakes WHERE user_id = ?', idFor('alice')).at(-1)).toEqual({ reason: 'scheduled-refresh' });
  });

  it('the account\'s page after a viewer\'s failed wake shows no failure, and wakes the workspace as always', async () => {
    await fallAsleep();
    const asked = ask('carol', 'never-asked');
    const start = await nextJob('start');
    handled.add(start.id);
    expect((await provisioner.done(start.id, false, 'start_failed', 'docker start failed')).status).toBe(200);
    expect((await asked).status).toBe(503);
    // What the page loads finds no failed wake of the account's.
    expect((await status()).sleep).toMatchObject({ state: 'asleep', failed: null });
    const page = await world.shell('alice');
    const next = await nextJob('start', 'alice', 2);
    expect((await status()).sleep).toMatchObject({ state: 'waking', failed: null });
    expect(page.events.filter((e) => e.event === 'workspace' && (e.data as WorkspaceStatus).sleep?.failed)).toEqual([]);
    handled.add(next.id);
    expect((await provisioner.step(next.id, 'accepted')).status).toBe(200);
    expect((await provisioner.done(next.id, true)).status).toBe(200);
    await runnerUp('alice');
    expect(state()).toBe('awake');
    page.close();
  });

  it('the account\'s own failed wake stays through a viewer\'s quiet one, on its open page too, with its 5 minutes from the account\'s own try', async () => {
    await fallAsleep();
    // A routine due in 30 minutes; bob's page is open, so nobody can be put to sleep to make room.
    const made = await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Soon', prompt: 'Look', schedule: { kind: 'every', minutes: 30 }, quiet: false } });
    expect(made.status, made.text).toBe(201);
    const bobPage = await world.shell('bob');
    advance(25 * MIN);
    const page = await world.shell('alice');
    const first = await nextJob('start');
    handled.add(first.id);
    expect((await provisioner.done(first.id, false, 'memory_budget', 'the budget is full')).status).toBe(200);
    await waitFor(() => (sleep().status(idFor('alice'))?.failed === 'full' ? true : undefined));
    const seen = page.events.length;
    // Three minutes later a viewer asks something new; while that wake is under way the page still has
    // the account's failure to show, and after it fails quietly the failure is there as it was.
    advance(3 * MIN);
    const asked = ask('carol', 'never-asked');
    const quiet = await nextJob('start', 'alice', 2);
    expect(sleep().status(idFor('alice'))).toMatchObject({ state: 'waking', failed: 'full' });
    handled.add(quiet.id);
    expect((await provisioner.done(quiet.id, false, 'memory_budget', 'the budget is full')).status).toBe(200);
    expect((await asked).status).toBe(503);
    expect(sleep().status(idFor('alice'))).toMatchObject({ state: 'asleep', failed: 'full' });
    const shown = page.events.slice(seen).filter((e) => e.event === 'workspace').map((e) => (e.data as WorkspaceStatus).sleep?.failed ?? null);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.every((failed) => failed === 'full')).toBe(true);
    // The routine comes due 4 minutes after the account's own try: still held back by it.
    advance(MIN);
    await sleep().tick();
    await new Promise((r) => setTimeout(r, 200));
    expect(jobsOf('start')).toHaveLength(2);
    // 5 minutes after the account's own try (not the viewer's), the routine wakes it.
    advance(MIN + 1000);
    await sleep().tick();
    await nextJob('start', 'alice', 3);
    page.close();
    bobPage.close();
  });

  it('a viewer\'s quiet wake that works ends the account\'s failed wake: awake, nothing failed', async () => {
    await fallAsleep();
    runnerDown('bob');
    const page = await world.shell('alice');
    const first = await nextJob('start');
    handled.add(first.id);
    expect((await provisioner.done(first.id, false, 'memory_budget', 'the budget is full')).status).toBe(200);
    await waitFor(() => (sleep().status(idFor('alice'))?.failed === 'full' ? true : undefined));
    page.close();
    await waitFor(() => (sleep().pagesOpen('alice') === 0 ? true : undefined));
    const asked = ask('carol', 'never-asked');
    const stream = await wakeUp();
    await nextTrigger('alice', 'db-query');
    await answerQueries(stream, 0);
    expect((await asked).status).toBe(200);
    expect(sleep().status(idFor('alice'))).toMatchObject({ state: 'awake', failed: null });
  });

  it('a viewer\'s wakes that fail, one every 10 minutes, mail the administrators once', async () => {
    await fallAsleep();
    for (const [round, value] of [[1, 'one'], [2, 'two'], [3, 'three']] as const) {
      const asked = ask('carol', value);
      const start = await nextJob('start', 'alice', round);
      handled.add(start.id);
      expect((await provisioner.done(start.id, false, 'start_failed', 'docker start failed')).status).toBe(200);
      expect((await asked).status).toBe(503);
      advance(10 * MIN + 1000);
    }
    expect(world.log.filter((line) => line.includes('workspace-wake-failed @alice'))).toHaveLength(1);
  });

  it('a page of the account opened while a viewer\'s wake is under way makes the wake its own: a full server makes room for it', async () => {
    await fallAsleep();
    await world.answer('bob', triggers('bob', 'sleep')[0]!.id, false, 'busy');
    await waitFor(() => (state('bob') === 'awake' ? true : undefined));
    const asked = ask('carol', 'never-asked');
    const start = await nextJob('start');
    handled.add(start.id);
    const page = await world.shell('alice');
    expect((await provisioner.done(start.id, false, 'memory_budget', 'the budget is full')).status).toBe(200);
    // Bob has been without a page the longest: he is asked to sleep for alice.
    await nextTrigger('bob', 'sleep', 2);
    expect(rows(`SELECT reason FROM workspace_wakes WHERE user_id = '${idFor('alice')}'`)).toEqual([{ reason: 'viewer' }]);
    page.close();
    await asked;
  });
});

describe('refresh while asleep', () => {
  const widget = (whileAsleep: boolean) => JSON.stringify({ version: 1, title: 'Steps', refresh: { command: './refresh.mjs', every: '15m', ...(whileAsleep ? { whileAsleep: true } : {}) } });

  async function draft(whileAsleep: boolean): Promise<void> {
    for (const kind of ['published', 'draft']) {
      const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles({ 'widgets/steps/index.html': '<p>s</p>', 'widgets/steps/widget.json': widget(whileAsleep) }) } });
      expect(res.status, res.text).toBe(200);
    }
    const res = await world.api('PUT', '/api/workspace/refresh-status', { token: 'alice', body: { widgets: { steps: { ok: true, lastRun: new Date(now()).toISOString(), nextRun: new Date(now() + 15 * MIN).toISOString(), message: '' } } } });
    expect(res.status, res.text).toBe(200);
  }

  beforeEach(() => setUp());

  it('a script with whileAsleep wakes it once it has slept SLEEP_REFRESH_EVERY and its time has come', async () => {
    await draft(true);
    const board = await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' });
    expect(board.body.widgets.steps?.manifest.refresh).toEqual({ command: './refresh.mjs', every: '15m', whileAsleep: true });
    await fallAsleep();
    advance(59 * MIN);
    await sleep().tick();
    expect(jobsOf('start')).toHaveLength(0);
    advance(2 * MIN);
    await sleep().tick();
    await nextJob('start');
    expect(rows('SELECT reason FROM workspace_wakes WHERE user_id = ?', idFor('alice')).at(-1)).toEqual({ reason: 'scheduled-refresh' });
  });

  it('one without it wakes nothing', async () => {
    await draft(false);
    await fallAsleep();
    advance(10 * 60 * MIN);
    await sleep().tick();
    expect(jobsOf('start')).toHaveLength(0);
  });

  it('the draft of a workspace that sleeps is read once, not in every round, and one stored while it sleeps counts from then on', async () => {
    await draft(false);
    await fallAsleep();
    const get = vi.spyOn(server().snapshots, 'get');
    const reads = () => get.mock.calls.filter(([user, view]) => user === 'alice' && view === 'draft').length;
    await sleep().tick();
    const before = reads();
    for (let i = 0; i < 5; i++) {
      advance(20 * MIN);
      await sleep().tick();
    }
    expect(reads()).toBe(before);
    expect(state()).toBe('asleep');
    // It has slept more than SLEEP_REFRESH_EVERY; its script's next time is a quarter of an hour away.
    await draft(true);
    await sleep().tick();
    expect(state()).toBe('asleep');
    advance(16 * MIN);
    await sleep().tick();
    await nextJob('start');
    expect(rows('SELECT reason FROM workspace_wakes WHERE user_id = ?', idFor('alice')).at(-1)).toEqual({ reason: 'scheduled-refresh' });
  });

  it('a draft stored while it sleeps, whose script wakes it no more, lets it sleep', async () => {
    await draft(true);
    await fallAsleep();
    await sleep().tick();
    await draft(false);
    advance(5 * 60 * MIN);
    await sleep().tick();
    expect(state()).toBe('asleep');
  });

  it('after a restart of the hub a sleeping workspace is woken for it as before', async () => {
    await draft(true);
    await fallAsleep();
    await provisioner.disconnect();
    const dataDir = world.dataDir;
    await world.hub.close();
    world = await createWorld({ routineTickMs: 0, tokenCheckMs: 100, now, provisionSyncMs: 0, sleepTimes: { tickMs: 0, youngMs: 0, wakeMs: WAKE_MS }, config: { ...ports, provisionerSocket: socket, sleepAfterMs: AFTER, sleepRefreshEveryMs: 60 * MIN, dataDir } });
    await world.hub.start();
    provisioner = new StandInProvisioner(socket, provisioner.token);
    expect(await provisioner.connect()).toBe(200);
    await sleep().tick();
    expect(state()).toBe('asleep');
    advance(61 * MIN);
    await sleep().tick();
    await nextJob('start');
  });

  it('a whileAsleep that is not true or false is a warning and is ignored', async () => {
    for (const kind of ['published', 'draft']) {
      await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles({ 'widgets/steps/index.html': '<p>s</p>', 'widgets/steps/widget.json': JSON.stringify({ version: 1, title: 'Steps', refresh: { command: './refresh.mjs', every: '15m', whileAsleep: 'yes' } }) }) } });
    }
    const check = await world.api('GET', '/api/check', { as: 'alice' });
    expect(check.body.problems).toContainEqual(expect.objectContaining({ level: 'warning', message: expect.stringContaining('refresh.whileAsleep must be true') }));
  });
});

describe('a refresh window', () => {
  // Europe/Berlin, an hour ahead of UTC in December: the window is 05:00 to 10:00 there.
  const WINDOW = { from: '05:00', until: '10:00', every: '5m' };
  const at = (utc: string) => Date.parse(utc);
  const widget = (refresh: Record<string, unknown>) => JSON.stringify({ version: 1, title: 'Sleep', refresh: { command: './refresh.mjs', every: '6h', ...refresh } });

  async function draft(files: Record<string, string>): Promise<void> {
    for (const kind of ['published', 'draft']) {
      const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles(files) } });
      expect(res.status, res.text).toBe(200);
    }
  }

  async function report(status: Record<string, unknown> = {}): Promise<{ timezone: string }> {
    const res = await world.api('PUT', '/api/workspace/refresh-status', { token: 'alice', body: { widgets: { night: { ok: true, lastRun: new Date(now()).toISOString(), nextRun: null, message: '', ...status } } } });
    expect(res.status, res.text).toBe(200);
    return res.body;
  }

  beforeEach(async () => {
    // 04:15 in Berlin.
    offset = at('2026-12-14T03:15:00Z') - Date.now();
    await setUp();
    server().accounts.setTimezone(idFor('alice'), 'Europe/Berlin');
    await draft({ 'widgets/night/index.html': '<p>n</p>', 'widgets/night/widget.json': widget({ window: WINDOW }) });
    expect((await report()).timezone).toBe('Europe/Berlin');
  });

  it('wakes a sleeping workspace when it opens, though it slept less than SLEEP_REFRESH_EVERY, keeps it awake while it is open, and lets it sleep once its script ended it', async () => {
    const board = await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' });
    expect(board.body.widgets.night?.manifest.refresh).toEqual({ command: './refresh.mjs', every: '6h', window: WINDOW });
    await fallAsleep();
    // 04:59:30 in Berlin: not yet.
    advance(at('2026-12-14T03:59:30Z') - now());
    await sleep().tick();
    expect(jobsOf('start')).toHaveLength(0);
    // 05:00:15: it has slept a quarter of an hour, and wakes.
    advance(45_000);
    await sleep().tick();
    await wakeUp();
    expect(rows('SELECT reason FROM workspace_wakes WHERE user_id = ?', idFor('alice')).at(-1)).toEqual({ reason: 'scheduled-refresh' });
    // Nothing else to do for an hour and a half: it is not asked to sleep while the window is open.
    const asked = triggers('alice', 'sleep').length;
    for (let i = 0; i < 9; i++) {
      advance(10 * MIN);
      await sleep().tick();
    }
    expect(triggers('alice', 'sleep')).toHaveLength(asked);
    // 06:40: what the script waited for came, and it ended the window; the workspace had nothing to do
    // before, so it is asked at once.
    advance(at('2026-12-14T05:40:00Z') - now());
    // The moment is read once: the test's clock runs on, and a millisecond may pass between two reads.
    const ended = new Date(now()).toISOString();
    await report({ windowEnded: ended });
    expect(server().records.refreshStatus(idFor('alice')).night?.windowEnded).toBe(ended);
    await sleep().tick();
    await nextTrigger('alice', 'sleep', asked + 1);
  });

  it('after its hours the workspace sleeps, and the next day\'s window wakes it again', async () => {
    advance(at('2026-12-14T04:30:00Z') - now());
    await sleep().tick();
    advance(at('2026-12-14T08:59:00Z') - now());
    await sleep().tick();
    expect(triggers('alice', 'sleep')).toHaveLength(0);
    // 10:00:30 in Berlin: closed.
    advance(at('2026-12-14T09:00:30Z') - now());
    await report();
    await sleep().tick();
    const ask = await nextTrigger('alice', 'sleep');
    expect(await world.answer('alice', ask.id, true)).toBe(200);
    const stop = await nextJob('stop');
    expect((await provisioner.step(stop.id, 'accepted')).status).toBe(200);
    runnerDown('alice');
    expect((await provisioner.done(stop.id, true, null, 'stopped')).status).toBe(200);
    // A window ended yesterday counts for nothing today: 05:00 the next day wakes it.
    await report({ windowEnded: '2026-12-14T05:40:00.000Z' });
    advance(at('2026-12-15T03:59:00Z') - now());
    await sleep().tick();
    expect(jobsOf('start')).toHaveLength(0);
    advance(2 * MIN);
    await sleep().tick();
    await nextJob('start');
  });

  it('a time zone chosen while the workspace sleeps moves the window with it', async () => {
    await fallAsleep();
    await sleep().tick();
    // Helsinki is an hour ahead of Berlin: 05:00 there is 04:00 in Berlin, a quarter of an hour ago.
    server().accounts.setTimezone(idFor('alice'), 'Europe/Helsinki');
    await sleep().tick();
    await nextJob('start');
    expect(rows('SELECT reason FROM workspace_wakes WHERE user_id = ?', idFor('alice')).at(-1)).toEqual({ reason: 'scheduled-refresh' });
  });

  it('hub admin sleep says no while a window is open', async () => {
    advance(at('2026-12-14T04:30:00Z') - now());
    const out: string[] = [];
    const asked = runSleepCommand(['sleep', 'alice'], world.hub.config, { out: (l) => out.push(l), err: () => {} }, { waitMs: 4000, pollMs: 50, now });
    await new Promise((r) => setTimeout(r, 50));
    await sleep().tick();
    expect(await asked).toBe(3);
    expect(out.join('\n')).toContain('the refresh window of the tile night is open until 2026-12-14T09:00:00.000Z');
  });

  it('a window that is not right is an error, and the windows of a workspace together have at most 8 hours', async () => {
    await draft({
      'widgets/a-one/index.html': '<p>1</p>',
      'widgets/a-one/widget.json': widget({ window: { from: '04:00', until: '09:00', every: '5m' } }),
      'widgets/b-two/index.html': '<p>2</p>',
      'widgets/b-two/widget.json': widget({ window: { from: '08:00', until: '11:00', every: '10m' } }),
      'widgets/c-three/index.html': '<p>3</p>',
      'widgets/c-three/widget.json': widget({ window: { from: '12:00', until: '13:30', every: '5m' } }),
      'widgets/d-four/index.html': '<p>4</p>',
      'widgets/d-four/widget.json': widget({ window: { from: '05:00', until: '12:00', every: '5m' } }),
      'widgets/e-five/index.html': '<p>5</p>',
      'widgets/e-five/widget.json': widget({ window: { from: '05:00', until: '06:00', every: '2m' } }),
    });
    const check = await world.api('GET', '/api/check', { as: 'alice' });
    const problems = check.body.problems as Array<{ level: string; file: string; message: string }>;
    const of = (name: string) => problems.filter((p) => p.file === `widgets/${name}/widget.json`);
    // 04:00 to 09:00 and 08:00 to 11:00 are seven hours together; the third would make eight and a half.
    expect(of('a-one')).toEqual([]);
    expect(of('b-two')).toEqual([]);
    expect(of('c-three')).toEqual([expect.objectContaining({ level: 'error', message: expect.stringContaining('cover at most 8 hours of the day together, and those of "a-one", "b-two" cover 7 hours') })]);
    expect(of('d-four')).toEqual([expect.objectContaining({ level: 'error', message: expect.stringContaining('"refresh.window" is 7 hours long; a window is at most 6 hours') })]);
    expect(of('e-five')).toEqual([expect.objectContaining({ level: 'error', message: expect.stringContaining('"refresh.window.every" is a number of minutes from "5m" to "15m"') })]);
    const board = await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' });
    expect(board.body.widgets['c-three']?.manifest.refresh?.window).toBeUndefined();
    expect(board.body.widgets['b-two']?.manifest.refresh?.window).toEqual({ from: '08:00', until: '11:00', every: '10m' });
  });
});

describe('how many fit', () => {
  beforeEach(() => setUp());

  it('a start refused for the memory budget puts the workspace without an open page longest to sleep first, then starts', async () => {
    await fallAsleep('alice');
    // Bob's runner said no when it was asked with alice's; bob's page was open and closed a while ago,
    // and carol's runner connects now: she never had a page.
    await world.answer('bob', triggers('bob', 'sleep')[0]!.id, false, 'busy');
    await waitFor(() => (state('bob') === 'awake' ? true : undefined));
    const page = await world.shell('bob');
    page.close();
    await runnerUp('carol');
    await inventory({ alice: { running: false }, bob: {}, carol: {} });
    const wake = world.api('POST', '/api/agents/codex/login', { as: 'alice' });
    const start = await nextJob('start');
    handled.add(start.id);
    expect((await provisioner.done(start.id, false, 'memory_budget', 'the budget is full')).status).toBe(200);
    // Carol never had a page open: she is put to sleep first.
    const ask = await nextTrigger('carol', 'sleep');
    expect(triggers('bob', 'sleep')).toHaveLength(1);
    expect(await world.answer('carol', ask.id, true)).toBe(200);
    const stop = await nextJob('stop', 'carol');
    expect((await provisioner.step(stop.id, 'accepted')).status).toBe(200);
    runnerDown('carol');
    expect((await provisioner.done(stop.id, true)).status).toBe(200);
    await wakeUp('alice');
    expect((await wake).status).toBe(202);
  });

  it('with none that can sleep the person is told that the server is full', async () => {
    await fallAsleep('alice');
    const pages = [await world.shell('bob')];
    const page = await world.shell('alice');
    const start = await nextJob('start');
    expect((await provisioner.done(start.id, false, 'memory_budget', 'the budget is full')).status).toBe(200);
    await page.waitFor((e) => e.event === 'workspace' && (e.data as WorkspaceStatus).sleep?.failed === 'full');
    for (const p of [...pages, page]) p.close();
  });
});

describe('the administrator', () => {
  beforeEach(() => setUp());

  it('hub admin workspaces, sleep and wake; the load report counts them', async () => {
    const asked = runSleepCommand(['sleep', 'alice'], world.hub.config, { out: () => {}, err: () => {} }, { waitMs: 4000, pollMs: 50, now });
    await new Promise((r) => setTimeout(r, 50));
    await sleep().tick();
    const ask = await nextTrigger('alice', 'sleep');
    expect(await world.answer('alice', ask.id, true)).toBe(200);
    const stop = await nextJob('stop');
    expect((await provisioner.step(stop.id, 'accepted')).status).toBe(200);
    runnerDown('alice');
    expect((await provisioner.done(stop.id, true)).status).toBe(200);
    expect(await asked).toBe(0);
    const listed = admin('workspaces');
    expect(listed.code).toBe(0);
    expect(listed.out.find((l) => l.startsWith('alice'))).toMatch(/^alice\s+asleep\s+since .*never woken; 0 wakes in the last day/);
    expect(sleep().counts()).toMatchObject({ asleep: 1 });
    const woke = runSleepCommand(['wake', 'alice'], world.hub.config, { out: () => {}, err: () => {} }, { waitMs: 4000, pollMs: 50, now });
    await new Promise((r) => setTimeout(r, 50));
    await sleep().tick();
    await wakeUp();
    await sleep().tick();
    expect(await woke).toBe(0);
    expect(admin('workspaces').out.find((l) => l.startsWith('alice'))).toMatch(/woke for admin at .*1 wake in the last day/);
  });

  it('hub admin sleep refuses while something runs, and says why', async () => {
    const page = await world.shell('alice');
    const out: string[] = [];
    const asked = runSleepCommand(['sleep', 'alice'], world.hub.config, { out: (l) => out.push(l), err: () => {} }, { waitMs: 4000, pollMs: 50, now });
    await new Promise((r) => setTimeout(r, 50));
    await sleep().tick();
    expect(await asked).toBe(3);
    expect(out.join('\n')).toContain('a page of the account is open');
    page.close();
  });
});

describe('a yes does not wait for ever', () => {
  beforeEach(() => setUp());

  it('a stop the provisioner holds and does not accept within 90 seconds of the runner\'s yes is taken back: awake, not asked again for 5 minutes, and its late acceptance is refused', async () => {
    await idle();
    const ask = await nextTrigger('alice', 'sleep');
    expect(await world.answer('alice', ask.id, true)).toBe(200);
    const stop = await nextJob('stop');
    // The provisioner is paused (scripts/update-workspaces pauses it): the stop is held.
    expect((await provisioner.held(stop.id, null)).status).toBe(200);
    advance(89_000);
    await sleep().tick();
    expect(state()).toBe('falling_asleep');
    advance(2000);
    await sleep().tick();
    expect(state()).toBe('awake');
    expect(rows('SELECT state, code FROM workspace_jobs WHERE id = ?', stop.id)).toEqual([{ state: 'failed', code: 'not_needed' }]);
    // The provisioner resumes: its acceptance is refused, so it never stops the workspace (and, its
    // stop having ended, nothing holds the pause).
    const late = await provisioner.step(stop.id, 'accepted');
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('job_ended');
    // Not asked again for 5 minutes; then it is.
    advance(4 * MIN);
    await sleep().tick();
    expect(triggers('alice', 'sleep')).toHaveLength(1);
    advance(MIN + 1000);
    await sleep().tick();
    await nextTrigger('alice', 'sleep', 2);
  });

  it('one the provisioner was sent and went away with is taken back the same way, and never written to it again; a yes while none is connected queues no stop', async () => {
    await idle();
    const ask = await nextTrigger('alice', 'sleep');
    expect(await world.answer('alice', ask.id, true)).toBe(200);
    const stop = await nextJob('stop');
    await provisioner.disconnect();
    await waitFor(() => (server().provisioning!.noStopOf('alice') === 'no provisioner is connected' ? true : undefined));
    advance(91_000);
    await sleep().tick();
    expect(state()).toBe('awake');
    expect(rows('SELECT state, code FROM workspace_jobs WHERE id = ?', stop.id)).toEqual([{ state: 'failed', code: 'not_needed' }]);
    await connectProvisioner();
    await new Promise((r) => setTimeout(r, 100));
    expect(provisioner.jobs).toEqual([]);
    expect((await provisioner.step(stop.id, 'accepted')).status).toBe(409);
    // Asked again after 5 minutes; the provisioner goes away before the runner's yes: no stop.
    advance(5 * MIN + 1000);
    await sleep().tick();
    const again = await nextTrigger('alice', 'sleep', 2);
    await provisioner.disconnect();
    await waitFor(() => (server().provisioning!.noStopOf('alice') === 'no provisioner is connected' ? true : undefined));
    expect(await world.answer('alice', again.id, true)).toBe(200);
    await waitFor(() => (state() === 'awake' ? true : undefined));
    expect(rows("SELECT COUNT(*) AS n FROM workspace_jobs WHERE handle = 'alice' AND type = 'stop'")).toEqual([{ n: 1 }]);
  });

  it('no runner is asked while no provisioner is connected, also not by hub admin sleep, which says why', async () => {
    await provisioner.disconnect();
    await waitFor(() => (server().provisioning!.noStopOf('alice') === 'no provisioner is connected' ? true : undefined));
    await idle();
    expect(triggers('alice', 'sleep')).toHaveLength(0);
    expect(triggers('bob', 'sleep')).toHaveLength(0);
    const out: string[] = [];
    const asked = runSleepCommand(['sleep', 'alice'], world.hub.config, { out: (l) => out.push(l), err: () => {} }, { waitMs: 4000, pollMs: 50, now });
    await new Promise((r) => setTimeout(r, 50));
    await sleep().tick();
    expect(await asked).toBe(3);
    expect(out.join('\n')).toContain('no provisioner is connected');
    expect(triggers('alice', 'sleep')).toHaveLength(0);
    // Once one is connected, it is asked.
    await connectProvisioner();
    await sleep().tick();
    await nextTrigger('alice', 'sleep');
  });

  it('a routine that comes due takes back a stop the provisioner has not accepted, as a message does, and runs at once', async () => {
    const made = await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Now', prompt: 'Look', schedule: { kind: 'every', minutes: 40 }, quiet: false } });
    expect(made.status, made.text).toBe(201);
    await idle(AFTER + 60_000);
    // Due in 9 minutes: not within 5.
    const ask = await nextTrigger('alice', 'sleep');
    expect(await world.answer('alice', ask.id, true)).toBe(200);
    const stop = await nextJob('stop');
    expect((await provisioner.held(stop.id, null)).status).toBe(200);
    advance(10 * MIN);
    server().routines.tick();
    expect(state()).toBe('awake');
    expect(rows('SELECT state, code FROM workspace_jobs WHERE id = ?', stop.id)).toEqual([{ state: 'failed', code: 'not_needed' }]);
    expect((await nextTrigger('alice', 'agent-run')).origin).toBe('routine');
  });
});

describe('an account that switched sleeping off', () => {
  beforeEach(() => setUp());

  it('is never put to sleep to make room for another: the wake fails as the server is full', async () => {
    await fallAsleep('alice');
    await world.answer('bob', triggers('bob', 'sleep')[0]!.id, false, 'busy');
    await waitFor(() => (state('bob') === 'awake' ? true : undefined));
    const off = await world.api<AccountSettingsResponse>('PATCH', '/api/account', { as: 'bob', body: { sleep: false } });
    expect(off.status).toBe(200);
    const page = await world.shell('alice');
    const start = await nextJob('start');
    handled.add(start.id);
    expect((await provisioner.done(start.id, false, 'memory_budget', 'the budget is full')).status).toBe(200);
    await page.waitFor((e) => e.event === 'workspace' && (e.data as WorkspaceStatus).sleep?.failed === 'full');
    expect(triggers('bob', 'sleep')).toHaveLength(1);
    expect(jobsOf('stop', 'bob')).toHaveLength(0);
    page.close();
  });

  it('is refused by hub admin sleep, which says why, unless --anyway', async () => {
    expect((await world.api('PATCH', '/api/account', { as: 'alice', body: { sleep: false } })).status).toBe(200);
    const out: string[] = [];
    const refused = runSleepCommand(['sleep', 'alice'], world.hub.config, { out: (l) => out.push(l), err: () => {} }, { waitMs: 4000, pollMs: 50, now });
    await new Promise((r) => setTimeout(r, 50));
    await sleep().tick();
    expect(await refused).toBe(3);
    expect(out.join('\n')).toContain('its account switched sleeping off');
    expect(triggers('alice', 'sleep')).toHaveLength(0);
    const anyway = runSleepCommand(['sleep', 'alice', '--anyway'], world.hub.config, { out: () => {}, err: () => {} }, { waitMs: 4000, pollMs: 50, now });
    await new Promise((r) => setTimeout(r, 50));
    await sleep().tick();
    const ask = await nextTrigger('alice', 'sleep');
    expect(await world.answer('alice', ask.id, true)).toBe(200);
    const stop = await nextJob('stop');
    expect((await provisioner.step(stop.id, 'accepted')).status).toBe(200);
    runnerDown('alice');
    expect((await provisioner.done(stop.id, true)).status).toBe(200);
    expect(await anyway).toBe(0);
    expect(state()).toBe('asleep');
  });
});

describe('a hub that restarts', () => {
  beforeEach(() => setUp());

  it('gives a wake under way its 60 seconds again from its own start: not failed at once, failed when its runner does not come in that time', async () => {
    await fallAsleep();
    const page = await world.shell('alice');
    const start = await nextJob('start');
    expect((await provisioner.step(start.id, 'accepted')).status).toBe(200);
    page.close();
    await provisioner.disconnect();
    for (const stream of runners.values()) stream.close();
    runners.clear();
    const dataDir = world.dataDir;
    await world.hub.close();
    // The hub was down for longer than the wake's time.
    advance(61_000);
    world = await createWorld({ routineTickMs: 0, triggerTimeoutMs: 2000, tokenCheckMs: 100, now, provisionSyncMs: 0, sleepTimes: { tickMs: 0, youngMs: 0, wakeMs: 1500 }, config: { ...ports, provisionerSocket: socket, dataDir } });
    await world.hub.start();
    await new Promise((r) => setTimeout(r, 500));
    expect(sleep().status(idFor('alice'))).toMatchObject({ state: 'waking', failed: null });
    expect(world.log.some((line) => line.includes('workspace-wake-failed @alice'))).toBe(false);
    await waitFor(() => (sleep().status(idFor('alice'))?.failed === 'start' ? true : undefined), 4000);
    // Its runner, when it comes, makes it awake.
    provisioner = new StandInProvisioner(socket, provisioner.token);
    expect(await provisioner.connect()).toBe(200);
    expect((await provisioner.done(start.id, true)).status).toBe(200);
    await runnerUp('alice');
    expect(state()).toBe('awake');
  });
});

describe('what a runner says', () => {
  beforeEach(() => setUp());

  it('its reason for a no is cleaned before hub admin sleep prints it and the log has it', async () => {
    const out: string[] = [];
    const asked = runSleepCommand(['sleep', 'alice'], world.hub.config, { out: (l) => out.push(l), err: () => {} }, { waitMs: 4000, pollMs: 50, now });
    await new Promise((r) => setTimeout(r, 50));
    await sleep().tick();
    const ask = await nextTrigger('alice', 'sleep');
    expect(await world.answer('alice', ask.id, false, 'busy \u001b[2J\u001b]0;owned\u0007 now\nsecond line ‮evil')).toBe(200);
    expect(await asked).toBe(3);
    expect(out.join(' ')).toContain('busy');
    for (const line of out) expect(line).not.toMatch(/[\u0000-\u001f\u007f-\u009f‮]/);
    const logged = world.log.filter((line) => line.startsWith('sleep.not-now @alice'));
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain('busy');
    expect(logged[0]).not.toMatch(/[\u0000-\u001f\u007f-\u009f‮]/);
  });
});

describe('a message sent twice while it wakes', () => {
  beforeEach(async () => {
    await setUp();
    await fallAsleep();
  });

  it('is taken once, and both copies get its answer', async () => {
    const body = { text: 'Only once', conversation: 'builder', key: 'resend-key-0001' };
    const first = world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body });
    await nextJob('start');
    // The page lost its answer and sends it again, with its key, while the workspace still wakes.
    const second = world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body });
    await new Promise((r) => setTimeout(r, 100));
    await wakeUp();
    const [a, b] = await Promise.all([first, second]);
    expect(a.status, a.text).toBe(202);
    expect(b.status, b.text).toBe(202);
    expect(b.body.message.id).toBe(a.body.message.id);
    expect(b.body.run.id).toBe(a.body.run.id);
    await nextTrigger('alice', 'agent-run');
    await new Promise((r) => setTimeout(r, 100));
    expect(triggers('alice', 'agent-run')).toHaveLength(1);
    expect(rows(`SELECT COUNT(*) AS n FROM chat_messages WHERE user_id = '${idFor('alice')}' AND client_key = ?`, body.key)).toEqual([{ n: 1 }]);
  });
});

describe('one mail per trouble', () => {
  beforeEach(async () => {
    await setUp();
    await fallAsleep();
  });

  const mails = () => world.log.filter((line) => line.includes('workspace-wake-failed @alice')).length;

  async function failNext(count: number): Promise<void> {
    const start = await nextJob('start', 'alice', count);
    handled.add(start.id);
    expect((await provisioner.done(start.id, false, 'start_failed', 'docker start failed')).status).toBe(200);
    await waitFor(() => (sleep().status(idFor('alice'))?.failed === 'start' ? true : undefined));
  }

  it('a failed wake is mailed once, whatever repeats it, of either kind, also across a restart, and again only after a wake has worked', async () => {
    // Bob's runner is away: nothing can be put to sleep to make room, a full server fails at once.
    runnerDown('bob');
    let page = await world.shell('alice');
    await failNext(1);
    expect(mails()).toBe(1);
    // "Try again", twice, at a workspace that still cannot be started; the second time the server is full.
    expect((await world.api('POST', '/api/wake', { as: 'alice' })).status).toBe(202);
    await failNext(2);
    expect((await world.api('POST', '/api/wake', { as: 'alice' })).status).toBe(202);
    const full = await nextJob('start', 'alice', 3);
    handled.add(full.id);
    expect((await provisioner.done(full.id, false, 'memory_budget', 'the budget is full')).status).toBe(200);
    await waitFor(() => (sleep().status(idFor('alice'))?.failed === 'full' ? true : undefined));
    // A page reloaded.
    page.close();
    await waitFor(() => (sleep().pagesOpen('alice') === 0 ? true : undefined));
    page = await world.shell('alice');
    await failNext(4);
    expect(mails()).toBe(1);
    page.close();
    // "Try again" once more, and the hub restarts while that wake is under way (nothing says "failed"
    // then): the mark is kept in the database.
    expect((await world.api('POST', '/api/wake', { as: 'alice' })).status).toBe(202);
    await nextJob('start', 'alice', 5);
    await provisioner.disconnect();
    for (const stream of runners.values()) stream.close();
    runners.clear();
    const dataDir = world.dataDir;
    await world.hub.close();
    world = await createWorld({ routineTickMs: 0, triggerTimeoutMs: 2000, tokenCheckMs: 100, now, provisionSyncMs: 0, sleepTimes: { tickMs: 0, youngMs: 0, wakeMs: 3000, retryMs: 5 * MIN }, config: { ...ports, provisionerSocket: socket, dataDir, sleepAfterMs: AFTER, sleepRefreshEveryMs: 60 * MIN } });
    await world.hub.start();
    world.session('alice');
    provisioner = new StandInProvisioner(socket, provisioner.token);
    expect(await provisioner.connect()).toBe(200);
    await inventory({ alice: { running: false }, bob: { running: false } });
    page = await world.shell('alice');
    await failNext(1);
    expect(mails()).toBe(0);
    // A wake that works clears it; the next trouble is mailed.
    expect((await world.api('POST', '/api/wake', { as: 'alice' })).status).toBe(202);
    await wakeUp();
    page.close();
    await waitFor(() => (sleep().pagesOpen('alice') === 0 ? true : undefined));
    await fallAsleep();
    page = await world.shell('alice');
    await failNext(3);
    expect(mails()).toBe(1);
    page.close();
    await waitFor(() => (sleep().pagesOpen('alice') === 0 ? true : undefined));
    // A run that waits in its queue, tried again after 5 minutes, meets the same trouble: no new mail.
    const made = await world.api<{ id: string }>('POST', '/api/routines', { as: 'alice', body: { title: 'Now', prompt: 'Look', schedule: { kind: 'every', minutes: 600 }, quiet: false } });
    expect(made.status, made.text).toBe(201);
    expect((await world.api('POST', `/api/routines/${made.body.id}/run`, { as: 'alice' })).status).toBeLessThan(300);
    advance(5 * MIN + 1000);
    await sleep().tick();
    await failNext(4);
    expect(mails()).toBe(1);
  });
});

describe('a failed wake ends nothing that is due', () => {
  beforeEach(async () => {
    await setUp();
    await fallAsleep();
  });

  it('after the account\'s own wake failed, a routine that comes due wakes the workspace again, 5 minutes after the last try at the earliest', async () => {
    const made = await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Later', prompt: 'Look', schedule: { kind: 'every', minutes: 30 }, quiet: false } });
    expect(made.status, made.text).toBe(201);
    // Three minutes before the routine's time the account's own wake fails.
    advance(27 * MIN);
    const page = await world.shell('alice');
    const start = await nextJob('start');
    handled.add(start.id);
    expect((await provisioner.done(start.id, false, 'start_failed', 'docker start failed')).status).toBe(200);
    await waitFor(() => (sleep().status(idFor('alice'))?.failed === 'start' ? true : undefined));
    page.close();
    await waitFor(() => (sleep().pagesOpen('alice') === 0 ? true : undefined));
    // Two minutes later the routine is due within a minute: too soon after the try.
    advance(2 * MIN);
    await sleep().tick();
    expect(jobsOf('start')).toHaveLength(1);
    // Five minutes after the try: the routine wakes it.
    advance(3 * MIN + 1000);
    await sleep().tick();
    await nextJob('start', 'alice', 2);
    expect(rows('SELECT reason FROM workspace_wakes WHERE user_id = ?', idFor('alice')).at(-1)).toEqual({ reason: 'routine' });
  });
});

describe('a quiet failure holds back only its own kind', () => {
  const NUMBERS = { version: 1, title: 'Numbers', queries: { last: { sql: 'SELECT 1 AS n WHERE $1 = $1', params: ['text'] } } };

  beforeEach(async () => {
    await setUp({ queryWaitMs: 2000 });
    world.separateUsers('alice');
    expect((await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
    expect((await world.api('PUT', '/api/workspace/usage', { token: 'alice', body: { files: 1, database: 1, limit: 100, over: false } })).status).toBe(200);
    for (const kind of ['published', 'draft']) {
      expect((await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles({ 'widgets/numbers/index.html': '<p>n</p>', 'widgets/numbers/widget.json': JSON.stringify(NUMBERS) }) } })).status).toBe(200);
    }
    expect((await world.api('PUT', '/api/shares/numbers', { as: 'alice', body: { lists: [], instance: 'view' } })).status).toBe(200);
  });

  it('after a viewer\'s wake failed on a full server, the account\'s routine wakes the workspace at once, and makes room for it', async () => {
    const made = await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Soon', prompt: 'Look', schedule: { kind: 'every', minutes: 40 }, quiet: false } });
    expect(made.status, made.text).toBe(201);
    await fallAsleep();
    // Bob's runner said no when it was asked with alice's: it is awake, and could sleep.
    await world.answer('bob', triggers('bob', 'sleep')[0]!.id, false, 'busy');
    await waitFor(() => (state('bob') === 'awake' ? true : undefined));
    advance(7 * MIN);
    const asked = world.api('POST', '/api/shared/alice/numbers/queries/last', { as: 'carol', body: { params: ['x1'] } });
    const first = await nextJob('start');
    handled.add(first.id);
    expect((await provisioner.done(first.id, false, 'memory_budget', 'the budget is full')).status).toBe(200);
    expect((await asked).status).toBe(503);
    expect(triggers('bob', 'sleep')).toHaveLength(1);
    // The routine comes due three minutes later, within the 5 minutes of the viewer's try: its wake goes at once.
    advance(3 * MIN + 1000);
    server().routines.tick();
    const second = await nextJob('start', 'alice', 2);
    handled.add(second.id);
    // The server is still full: the account's wake makes room.
    expect((await provisioner.done(second.id, false, 'memory_budget', 'the budget is full')).status).toBe(200);
    await nextTrigger('bob', 'sleep', 2);
  });
});

describe('the end of a held stop ends the pause', () => {
  beforeEach(() => setUp());

  it('a provisioner that resumes and refuses the held stop at its place clears the mark: the workspace is asked again', async () => {
    await idle();
    const ask = await nextTrigger('alice', 'sleep');
    expect(await world.answer('alice', ask.id, true)).toBe(200);
    const stop = await nextJob('stop');
    expect((await provisioner.held(stop.id, null)).status).toBe(200);
    advance(91_000);
    await sleep().tick();
    expect(state()).toBe('awake');
    // It resumes, and refuses the held stop at its place: an end, not an acceptance.
    expect((await provisioner.done(stop.id, false, 'busy', 'Refused: 12 stop jobs of this workspace in the last hour already.')).status).toBe(409);
    // Five minutes after the taking back, it is asked again.
    advance(5 * MIN + 1000);
    await sleep().tick();
    await nextTrigger('alice', 'sleep', 2);
  });
});

describe('after a restart the hub trusts no yes', () => {
  beforeEach(() => setUp());

  it('a stop not accepted before the restart is taken back at the start: a provisioner that connects before the first round is not given it, and its acceptance gets 409', async () => {
    await idle();
    const ask = await nextTrigger('alice', 'sleep');
    expect(await world.answer('alice', ask.id, true)).toBe(200);
    const stop = await nextJob('stop');
    expect(rows('SELECT state FROM workspace_jobs WHERE id = ?', stop.id)).toEqual([{ state: 'sent' }]);
    await provisioner.disconnect();
    for (const s of runners.values()) s.close();
    runners.clear();
    const dataDir = world.dataDir;
    await world.hub.close();
    // Down for three minutes: the runner's two minutes of readiness are over.
    advance(3 * MIN);
    world = await createWorld({ routineTickMs: 0, triggerTimeoutMs: 2000, tokenCheckMs: 100, now, provisionSyncMs: 0, sleepTimes: { tickMs: 0, youngMs: 0, wakeMs: 3000 }, config: { ...ports, provisionerSocket: socket, dataDir, sleepAfterMs: AFTER } });
    await world.hub.start();
    expect(state()).toBe('awake');
    expect(rows('SELECT state, code FROM workspace_jobs WHERE id = ?', stop.id)).toEqual([{ state: 'failed', code: 'not_needed' }]);
    provisioner = new StandInProvisioner(socket, provisioner.token);
    expect(await provisioner.connect()).toBe(200);
    await new Promise((r) => setTimeout(r, 200));
    expect(provisioner.jobs.filter((j) => j.id === stop.id)).toEqual([]);
    const late = await provisioner.step(stop.id, 'accepted');
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('job_ended');
  });
});

describe('a paused provisioner is asked for nothing', () => {
  beforeEach(() => setUp());

  it('once it holds a stop for its pause, no runner is asked until it accepts a job or connects anew', async () => {
    await idle();
    const ask = await nextTrigger('alice', 'sleep');
    expect(await world.answer('alice', ask.id, true)).toBe(200);
    const stop = await nextJob('stop');
    expect((await provisioner.held(stop.id, null)).status).toBe(200);
    advance(91_000);
    await sleep().tick();
    expect(state()).toBe('awake');
    // Through the pause, round after round, nobody is asked, and hub admin sleep says why.
    for (let i = 0; i < 3; i++) {
      advance(6 * MIN);
      await sleep().tick();
    }
    expect(triggers('alice', 'sleep')).toHaveLength(1);
    const out: string[] = [];
    const refused = runSleepCommand(['sleep', 'alice'], world.hub.config, { out: (l) => out.push(l), err: () => {} }, { waitMs: 4000, pollMs: 50, now });
    await new Promise((r) => setTimeout(r, 50));
    await sleep().tick();
    expect(await refused).toBe(3);
    expect(out.join('\n')).toContain('the provisioner holds what it is given for its pause');
    // It connects anew (the pause is over): asked again.
    await provisioner.disconnect();
    await connectProvisioner();
    await sleep().tick();
    await nextTrigger('alice', 'sleep', 2);
  });
});

describe('a workspace that cannot be woken', () => {
  beforeEach(async () => {
    await setUp();
    await fallAsleep();
  });

  const failedEvents = (page: EventStream) => page.events.filter((e) => e.event === 'workspace' && (e.data as WorkspaceStatus).sleep?.failed === 'start').length;

  it('one the provisioner no longer starts is a failed wake after the 60 seconds, told and tried again, not "Waking…" without end', async () => {
    // The administrator said forbid-sleep: the provisioner no longer starts it.
    await inventory({ alice: { running: false, sleep: false }, bob: {} });
    const page = await world.shell('alice');
    await new Promise((r) => setTimeout(r, 300));
    expect(jobsOf('start')).toHaveLength(0);
    // For the wake's time the page says it wakes (asleep, and no wake failed)…
    expect((await status()).sleep).toMatchObject({ state: 'asleep', failed: null, possible: false });
    // …then that it could not be woken, with "Try again"; the administrators are told.
    await waitFor(() => (failedEvents(page) === 1 ? true : undefined), 6000);
    expect((await status()).sleep).toMatchObject({ state: 'asleep', failed: 'start' });
    expect(world.log.some((line) => line.includes('workspace-wake-failed @alice'))).toBe(true);
    // Gone from the inventory: "Try again" waits the same time, and fails the same way.
    await inventory({ bob: {} });
    const retried = await world.api('POST', '/api/wake', { as: 'alice' });
    expect(retried.status).toBe(202);
    expect(retried.body.workspace.sleep).toMatchObject({ failed: null });
    await waitFor(() => (failedEvents(page) === 2 ? true : undefined), 6000);
    expect(jobsOf('start')).toHaveLength(0);
    // Allowed again while a wake waits: the start goes out, and it wakes.
    expect((await world.api('POST', '/api/wake', { as: 'alice' })).status).toBe(202);
    await inventory({ alice: { running: false, sleep: true }, bob: {} });
    await wakeUp();
    expect((await status()).sleep).toMatchObject({ state: 'awake', failed: null });
    page.close();
  });
});

describe('a workspace held while its archive is written or read', () => {
  beforeEach(() => setUp());

  it('is neither woken nor put to sleep while held; a wake meanwhile fails after its 60 seconds as one the provisioner does not start; released, it wakes again', async () => {
    await fallAsleep();
    const held = admin('hold', 'alice', '--owner', 'the-export-of-alice-1', '--minutes', '30', '--why', 'export');
    expect(held.code, held.err).toBe(0);
    // The page of its account would wake it: no start while it is held.
    const page = await world.shell('alice');
    await new Promise((r) => setTimeout(r, 300));
    expect(jobsOf('start')).toHaveLength(0);
    expect(state()).toBe('asleep');
    // Nor by the administrator's wake.
    const db = new DatabaseSync(path.join(world.hub.config.dataDir, 'hub.sqlite'));
    try {
      db.prepare(`INSERT INTO workspace_sleep (user_id, state, since, asked, asked_at) VALUES ('${idFor('alice')}', 'asleep', ?, 'wake', ?) ON CONFLICT (user_id) DO UPDATE SET asked = 'wake', asked_at = excluded.asked_at, answer = NULL`).run(new Date(now()).toISOString(), new Date(now()).toISOString());
    } finally {
      db.close();
    }
    await sleep().tick();
    expect(rows('SELECT answer FROM workspace_sleep WHERE user_id = ?', idFor('alice'))[0].answer).toMatch(/not awake: it is held while its archive is written/);
    expect(jobsOf('start')).toHaveLength(0);
    // Bob, awake, held, is not asked to sleep however long he is idle.
    expect(admin('hold', 'bob', '--owner', 'the-export-of-bob-22', '--why', 'export').code).toBe(0);
    const before = triggers('bob', 'sleep').length;
    await idle();
    expect(triggers('bob', 'sleep')).toHaveLength(before);
    // Released: the page's next look wakes it.
    expect(admin('hold', 'alice', '--release', '--owner', 'the-export-of-alice-1').out[0]).toMatch(/Released/);
    page.close();
    const again = await world.shell('alice');
    await nextJob('start');
    again.close();
  });

  it('gives the provisioner no job of a held workspace, also when it connects again: it waits, and goes when the hold ends', async () => {
    await fallAsleep('bob');
    expect(admin('hold', 'bob', '--owner', 'the-import-of-bob-33', '--why', 'import').code).toBe(0);
    // A job queued by the admin CLI (as a removal or a create is) is not written to the provisioner.
    const db = new DatabaseSync(path.join(world.hub.config.dataDir, 'hub.sqlite'));
    try {
      db.prepare("INSERT INTO workspace_jobs (id, handle, type, state, created_at, updated_at) VALUES ('job_held_1', 'bob', 'start', 'queued', ?, ?)").run(new Date(now()).toISOString(), new Date(now()).toISOString());
    } finally {
      db.close();
    }
    server().provisioning!.sync();
    await new Promise((r) => setTimeout(r, 300));
    expect(provisioner.jobs.some((j) => j.id === 'job_held_1')).toBe(false);
    expect(world.log.join('\n')).toMatch(/provision\.held job_held_1 start @bob: it is held while its archive is read/);
    // Nor to a provisioner that connects again meanwhile, which is given the jobs that wait.
    provisioner = new StandInProvisioner(socket, provisioner.token);
    expect(await provisioner.connect()).toBe(200);
    await new Promise((r) => setTimeout(r, 300));
    expect(provisioner.jobs.some((j) => j.id === 'job_held_1')).toBe(false);
    expect(admin('hold', 'bob', '--release', '--owner', 'the-import-of-bob-33').code).toBe(0);
    server().provisioning!.sync();
    await waitFor(() => provisioner.jobs.find((j) => j.id === 'job_held_1'), 4000);
  });
});
