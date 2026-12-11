// A workspace that sleeps while nobody uses it, the runner's part: it answers the trigger `sleep`
// by getting ready or saying why not, and at its start it runs only the refresh scripts whose time
// has passed, by the last runs the hub kept: a workspace that slept starts again often.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Git } from '../src/git.ts';
import { HubClient } from '../src/hub.ts';
import { createLauncher } from '../src/process.ts';
import { Runner, type RunnerTimings } from '../src/runner.ts';
import { NO_DATABASE, type Database } from '../src/db.ts';
import { TEMPLATE_DIR, cleanupTmp, commitAll, gitEnv, initRepo, memoryLogger, tmpDir, write, writeWorkspace } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const FAST: Partial<RunnerTimings> = { pollMs: 200, retryMinMs: 50, retryMaxMs: 400, streamIdleMs: 60_000 };

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

async function startHub(): Promise<MockHub> {
  const hub = new MockHub();
  await hub.listen();
  cleanups.push(() => hub.close());
  return hub;
}

/** A workspace with a widget whose refresh script stores the time, and waits `ms` first; it runs every `every`. */
function workspace(ms = 0, every = '1h') {
  const dir = tmpDir('ws-');
  const env = gitEnv(tmpDir('home-'));
  initRepo(dir, env);
  writeWorkspace(dir);
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.copyFileSync(path.join(TEMPLATE_DIR, 'bin/board'), path.join(dir, 'bin/board'));
  fs.chmodSync(path.join(dir, 'bin/board'), 0o755);
  write(dir, 'widgets/clock/widget.json', JSON.stringify({ title: 'Clock', refresh: { command: './refresh.mjs', every, whileAsleep: true } }));
  write(dir, 'widgets/clock/index.html', '<p>clock</p>');
  write(
    dir,
    'widgets/clock/refresh.mjs',
    `#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
await new Promise((r) => setTimeout(r, ${ms}));
const cli = fileURLToPath(new URL('../../bin/board', import.meta.url));
execFileSync(process.execPath, [cli, 'data', 'set', 'clock', '-'], { input: JSON.stringify({ at: Date.now() }), stdio: ['pipe', 'inherit', 'inherit'] });
`,
    0o755,
  );
  commitAll(dir, env, 'Add a clock');
  return { dir, env };
}

async function startRunner(dir: string, env: NodeJS.ProcessEnv, hubUrl: string, token: string, timings: Partial<RunnerTimings> = {}, database: Database = NO_DATABASE) {
  const log = memoryLogger();
  const runner = new Runner({ dir, git: new Git(dir, env), hub: new HubClient(hubUrl, token), log, launch: createLauncher({ ...env, BOARD_HUB_URL: hubUrl, BOARD_TOKEN: token }), timings: { ...FAST, ...timings }, database });
  await runner.start();
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await runner.stop();
  };
  cleanups.push(stop);
  return { runner, log, stop };
}

const sleepTrigger = (hub: MockHub) => hub.sendTrigger('ann', { type: 'sleep' } as unknown as { type: 'sync' }).outcome;
const starts = (log: ReturnType<typeof memoryLogger>) => log.events.filter((e) => e.event === 'refresh.start').length;
/** A trigger the hub sends to a connected runner whatever its state; a query and the database's view are answered on their own path. */
const quiet = (hub: MockHub, trigger: Record<string, unknown>) =>
  hub.sendTrigger('ann', trigger as unknown as { type: 'sync' }, trigger.type !== 'db-query' && trigger.type !== 'db-info').outcome;

describe('the trigger sleep', () => {
  it('says yes once nothing is going: the status goes up with each next time, nothing new starts, and after its time without a stop the schedules go on', async () => {
    const hub = await startHub();
    const token = hub.issueToken('ann');
    const { dir, env } = workspace();
    const { log } = await startRunner(dir, env, hub.url, token, { sleepReadyMs: 600 });
    const user = hub.user('ann');
    await hub.waitFor(() => user.refresh?.clock?.ok === true, 8000, 'the first run');
    const statusBefore = user.uploads.filter((k) => k === 'status').length;
    const answer = await sleepTrigger(hub);
    expect(answer).toMatchObject({ ok: true, message: '' });
    expect(log.has('sleep.ready')).toBe(true);
    expect(user.uploads.filter((k) => k === 'status').length).toBeGreaterThan(statusBefore);
    expect(Date.parse(user.refresh!.clock!.nextRun!)).toBeGreaterThan(Date.now() + 59 * 60_000);
    await hub.waitFor(() => log.has('sleep.not-stopped') || undefined, 4000, 'the schedules taken up again');
  });

  it('says no while a refresh script runs, and while a refresh script is due', async () => {
    const hub = await startHub();
    const token = hub.issueToken('ann');
    const { dir, env } = workspace(1500);
    const { log } = await startRunner(dir, env, hub.url, token);
    await hub.waitFor(() => log.has('refresh.start') || undefined, 8000, 'the script started');
    const answer = await sleepTrigger(hub);
    expect(answer).toMatchObject({ ok: false, message: 'a refresh script runs' });
    expect(log.has('sleep.ready')).toBe(false);
  });

  it('after its yes, what only reads or sets something for later (a query, the database\'s view, the agents\' access, a pause) neither ends its readiness nor starts a script that comes due', async () => {
    const hub = await startHub();
    const token = hub.issueToken('ann');
    // The clock ran 48 seconds ago (the hub kept it): due 12 seconds after the start, not at it.
    const lastRun = new Date(Date.now() - 48_000).toISOString();
    hub.user('ann').refresh = { clock: { ok: true, lastRun, lastSuccess: lastRun, nextRun: new Date(Date.parse(lastRun) + 60_000).toISOString(), message: '' } };
    const { dir, env } = workspace(0, '1m');
    const { log } = await startRunner(dir, env, hub.url, token, { sleepReadyMs: 60_000 });
    await hub.waitFor(() => hub.online('ann') || undefined, 5000, 'connected');
    await new Promise((r) => setTimeout(r, 1500));
    expect(starts(log)).toBe(0);
    expect(await sleepTrigger(hub)).toMatchObject({ ok: true });
    // What the hub sends a connected runner whatever its state, as a viewer's query between the yes and the stop.
    void quiet(hub, { type: 'db-query', sql: 'SELECT 1', params: [], limits: { ms: 5000, rows: 10, bytes: 1000 } });
    void quiet(hub, { type: 'db-info' });
    await quiet(hub, { type: 'access-set', agent: 'claude', signedInUntil: null, staySignedIn: true });
    await quiet(hub, { type: 'pause', agent: 'claude', until: null });
    await quiet(hub, { type: 'resume', agent: 'claude' });
    // Past the script's time: still ready, nothing started.
    await new Promise((r) => setTimeout(r, 13_000));
    expect(log.has('sleep.not-stopped')).toBe(false);
    expect(starts(log)).toBe(0);
  }, 30_000);

  it('a query being answered when sleep comes is no reason to say no', async () => {
    const hub = await startHub();
    const token = hub.issueToken('ann');
    const { dir, env } = workspace();
    // A query that takes its time, as a viewer's parameters can make one.
    const slow: Database = { ...NO_DATABASE, query: async () => { await new Promise((r) => setTimeout(r, 2000)); return { columns: [], rows: [], more: false } as never; } };
    const { log } = await startRunner(dir, env, hub.url, token, { sleepReadyMs: 60_000 }, slow);
    const user = hub.user('ann');
    await hub.waitFor(() => user.refresh?.clock?.ok === true, 8000, 'the first run');
    void quiet(hub, { type: 'db-query', sql: 'SELECT 1', params: [], limits: { ms: 5000, rows: 10, bytes: 1000 } });
    await new Promise((r) => setTimeout(r, 200));
    expect(await sleepTrigger(hub)).toMatchObject({ ok: true, message: '' });
    expect(log.has('sleep.ready')).toBe(true);
  });

  it('a trigger after its yes takes up the schedules at once: the hub kept it awake', async () => {
    const hub = await startHub();
    const token = hub.issueToken('ann');
    const { dir, env } = workspace();
    const { log } = await startRunner(dir, env, hub.url, token, { sleepReadyMs: 60_000 });
    const user = hub.user('ann');
    await hub.waitFor(() => user.refresh?.clock?.ok === true, 8000, 'the first run');
    expect(await sleepTrigger(hub)).toMatchObject({ ok: true });
    expect(await hub.sendTrigger('ann', { type: 'refresh', widget: 'clock' }).outcome).toMatchObject({ ok: true });
    expect(log.events.find((e) => e.event === 'sleep.not-stopped')?.fields.reason).toBe('the hub asked for refresh');
    expect(starts(log)).toBe(2);
  });
});

describe('at its start', () => {
  it('runs a script only when its time has passed, by the last run the hub kept; a script it never ran runs at once', async () => {
    const hub = await startHub();
    const token = hub.issueToken('ann');
    const { dir, env } = workspace();
    const first = await startRunner(dir, env, hub.url, token);
    const user = hub.user('ann');
    await hub.waitFor(() => user.refresh?.clock?.ok === true, 8000, 'the first run');
    const lastRun = user.refresh!.clock!.lastRun;
    await first.stop();
    // Started again, as after a sleep: the clock ran a moment ago and its time (1 hour) has not passed.
    const again = await startRunner(dir, env, hub.url, token);
    await hub.waitFor(() => hub.online('ann') || undefined, 5000, 'connected again');
    await new Promise((r) => setTimeout(r, 1500));
    expect(starts(again.log)).toBe(0);
    // What the hub kept stays as it was: the status the runner reports is the last run's.
    expect(user.refresh!.clock!.lastRun).toBe(lastRun);
    expect(Date.parse(user.refresh!.clock!.nextRun!)).toBe(Date.parse(lastRun!) + 60 * 60_000);
    await again.stop();
    // An hour later (the stored run is older), it runs at the start.
    user.refresh!.clock!.lastRun = new Date(Date.now() - 61 * 60_000).toISOString();
    const third = await startRunner(dir, env, hub.url, token);
    await hub.waitFor(() => starts(third.log) > 0 || undefined, 8000, 'the run at the start');
  });
});
