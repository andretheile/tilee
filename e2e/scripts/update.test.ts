// Updating the workspaces one after another, with the real scripts and the stand-in docker, and a server
// of the tests from outside (e2e/api): its real admin CLI answers the scripts' `docker exec` on the server's
// data folder (the stand-in runs it, fake-docker.cjs). The test plays each workspace's runner: when a new
// container appears, it reports its agents to the server with the token add-workspace gave it, or reports a
// sign-in lost, or says nothing.

import { afterEach, describe, expect, it } from 'vitest';
import { REPORT } from '../api/support/board.ts';
import { triggers } from '../api/support/connector-world.ts';
import { Machine as Provisioned } from '../api/support/machine.ts';
import { idFor } from '../api/support/numbers.ts';
import { built } from '../api/support/trial.ts';
import type { EventStream } from '../api/support/wire.ts';
import { closeWorlds, createWorld, type World } from '../api/support/world.ts';
import { cleanupTmp, FakeDocker, IMAGE, IMAGE_ID, runScript, runScriptAsync, SCRIPTS, sleep, until, type FakeCall } from './support/docker.ts';

/** The admin CLI of the server on trial, as a process of its own. */
const ADMIN = { program: built('tilee-hub'), args: ['admin'] };

const NEXT = 'board-workspace:next';
const NEXT_ID = `sha256:${'b'.repeat(64)}`;
// `workspaces` only reads too.
const MUTATING = (c: FakeCall) => ['run', 'rm', 'stop', 'start'].includes(c.args[0]!) || ['create', 'connect', 'disconnect', 'rm'].includes(c.args[1]!) || (c.args[0] === 'exec' && !['busy', 'agents'].includes(c.args.at(-2)!) && !['busy', 'workspaces'].includes(c.args.at(-1)!));
const SIGNED_OUT = { agents: { ...REPORT.agents, claude: { ...REPORT.agents.claude, signedIn: false } } };
/** Short times, so that a test waits seconds where an update waits minutes. */
const QUICK = { BOARD_UPDATE_BACK_SECONDS: '3', BOARD_UPDATE_RETRY_SECONDS: '1', BOARD_UPDATE_POLL_SECONDS: '0.2' };

interface Machine {
  world: World;
  /** The stand-in provisioner, with sleeping on (machine(…, { sleeping: true })). */
  provisioned: Provisioned | null;
  /** What the stand-in provisioner does with a start: carry it out (the container runs, its runner connects) or fail it. */
  starts: 'run' | 'fail';
  /** What a runner answers when the server asks whether its workspace can sleep (machine(…, { room })). */
  mayStop: boolean;
  /** The most workspaces that ran at the same time after a start. */
  mostAwake: number;
  docker: FakeDocker;
  /** What the runner of a workspace does when its container is new: report its agents, report claude signed out, or nothing. */
  runner: Record<string, 'report' | 'lost' | 'silent'>;
  /** The workspace's container stops, and its runner's connection ends with it. */
  halts(handle: string): void;
  /** The order in which workspace containers were started, by name. */
  started(): string[];
  update(args?: string[], env?: Record<string, string>, onSpawn?: (child: import('node:child_process').ChildProcess) => void): Promise<{ code: number | null; stdout: string; stderr: string }>;
  stop(): Promise<void>;
}

const machines: Machine[] = [];
afterEach(async () => {
  for (const m of machines.splice(0)) await m.stop();
  await closeWorlds();
  cleanupTmp();
});

/**
 * A machine with the server and these workspaces, made by scripts/add-workspace (each with its own limits,
 * as BOARD_WS_* gave them), each of whose runners has reported REPORT (claude signed in). `room`: how many
 * of them the memory budget lets run at once; the provisioner refuses a start beyond that, holds what it is
 * asked while it is paused, and stops what the server puts to sleep to make room.
 */
async function machine(workspaces: Array<{ handle: string; env?: Record<string, string>; args?: string[] }>, opts: { sleeping?: boolean; room?: number } = {}): Promise<Machine> {
  const world = await (opts.sleeping ? Provisioned.world({ every: { sleep: 100, provisioning: 100 }, waits: { 'sleep-wake': 8000 } }) : createWorld());
  const docker = new FakeDocker();
  docker.addHub();
  docker.update((s) => {
    s.images[NEXT] = NEXT_ID;
    s.hubAdmin = { ...ADMIN, env: { MODE: 'server', DATA_DIR: world.dataDir } };
  });
  const runner: Machine['runner'] = {};
  const reportedFor = new Map<string, string>();
  /** The token add-workspace gave the workspace last; none for one it did not make (made by hand). */
  const tokenOf = (handle: string) =>
    docker
      .calls()
      .filter((c) => c.args[0] === 'run' && c.args.includes(`board-prep-${handle}`))
      .at(-1)
      ?.stdin?.trim();
  // The runners, as the test plays them.
  const problems: string[] = [];
  const streams: EventStream[] = [];
  let provisioned: Provisioned | null = null;
  /** The runners that are connected, by their workspace. */
  const lines = new Map<string, { stream: EventStream; token: string }>();
  const connects = async (handle: string, token: string) => {
    lines.get(handle)?.stream.close();
    const stream = await world.events('/api/workspace/triggers', { token });
    streams.push(stream);
    lines.set(handle, { stream, token });
  };
  let playing = false;
  let stopped = false;
  const play = async () => {
    if (playing || stopped) return;
    playing = true;
    try {
      for (const [name, c] of Object.entries(docker.read().containers)) {
        const handle = /^board-ws-(.+)$/.exec(name)?.[1];
        const token = handle ? tokenOf(handle) : undefined;
        if (!handle || !token || reportedFor.get(handle) === c.id || !c.running) continue;
        const how = runner[handle] ?? 'report';
        if (how !== 'silent') {
          if (opts.room && provisioned) await connects(handle, token);
          const res = await world.request('PUT', '/api/workspace/agents', { token, body: how === 'lost' ? SIGNED_OUT : REPORT });
          if (res.status !== 200) problems.push(`the report of ${handle}: ${res.status}`);
        }
        // Not before the server has it: a runner that connects to a workspace put to sleep meanwhile wakes it.
        reportedFor.set(handle, c.id);
      }
    } finally {
      playing = false;
    }
  };
  const timer = setInterval(() => void play(), 50);
  for (const w of workspaces) {
    await world.addUser(w.handle);
    const r = runScript(SCRIPTS, 'add-workspace', [w.handle, ...(w.args ?? [])], { docker, env: w.env });
    if (r.code !== 0) throw new Error(`add-workspace ${w.handle}: ${r.stderr}`);
  }
  // The tokens the workspaces were made with, before the calls that hold them are cleared.
  const madeWith = new Map(workspaces.map((w) => [w.handle, tokenOf(w.handle)]));
  // The provisioner, played: its inventory says it starts and stops every workspace, and a start makes the
  // container run and its runner connect (or fails, as `starts` says).
  provisioned = opts.sleeping ? await Provisioned.connect(world) : null;
  await provisioned?.has(workspaces);
  const done = new Set<string>();
  const awake = () => Object.entries(docker.read().containers).filter(([name, c]) => name.startsWith('board-ws-') && c.running).length;
  const start = async (id: string, handle: string) => {
    const { provisioner } = provisioned!;
    if (m.starts === 'fail') return void (await provisioner.done(id, false, 'start_failed', 'docker start failed'));
    if (opts.room && awake() >= opts.room) return void (await provisioner.done(id, false, 'memory_budget', 'no room'));
    const runs = () =>
      docker.update((s) => {
        s.containers[`board-ws-${handle}`]!.running = true;
      });
    // Its place is taken before the next one is looked at.
    if (opts.room) runs();
    await provisioner.step(id, 'accepted');
    if (stopped) return;
    runs();
    m.mostAwake = Math.max(m.mostAwake, awake());
    await provisioner.done(id, true, null, 'started');
    await connects(handle, tokenOf(handle) ?? madeWith.get(handle)!);
  };
  const halts = (handle: string) => {
    docker.update((s) => {
      s.containers[`board-ws-${handle}`]!.running = false;
    });
    lines.get(handle)?.stream.close();
    lines.delete(handle);
  };
  const stop = async (id: string, handle: string) => {
    const { provisioner } = provisioned!;
    await provisioner.step(id, 'accepted');
    halts(handle);
    await provisioner.done(id, true, null, 'stopped');
  };
  const serving = setInterval(() => {
    if (opts.room && docker.read().provisionerPaused) return;
    for (const { type, id, handle } of provisioned?.provisioner.jobs ?? []) {
      if (done.has(id) || (type !== 'start' && !(type === 'stop' && opts.room))) continue;
      done.add(id);
      void (type === 'start' ? start : stop)(id, handle);
    }
    for (const { stream, token } of opts.room ? lines.values() : []) {
      for (const { id } of triggers(stream, 'sleep')) {
        if (done.has(id)) continue;
        done.add(id);
        void world.request('POST', `/api/workspace/triggers/${id}/result`, { token, body: { ok: m.mayStop, message: m.mayStop ? '' : 'busy' } });
      }
    }
  }, 50);
  await until('every runner to report', async () => {
    await play();
    return workspaces.every((w) => reportedFor.has(w.handle));
  });
  docker.clearCalls();
  const m: Machine = {
    world,
    provisioned,
    starts: 'run',
    mayStop: true,
    mostAwake: 0,
    docker,
    runner,
    halts,
    started: () => docker.calls().filter((c) => c.args[0] === 'run' && c.args.includes('--detach')).map((c) => c.args[c.args.indexOf('--name') + 1]!),
    update: (args = [], env = {}, onSpawn) => runScriptAsync(SCRIPTS, 'update-workspaces', args, { docker, env: { ...QUICK, ...env }, onSpawn }),
    async stop() {
      stopped = true;
      clearInterval(timer);
      clearInterval(serving);
      for (const stream of streams) stream.close();
      await provisioned?.disconnect();
      while (playing) await sleep(10);
      // Every report the test's runners sent was taken.
      expect(problems).toEqual([]);
    },
  };
  machines.push(m);
  return m;
}

const image = (m: Machine, handle: string) => m.docker.read().containers[`board-ws-${handle}`]!.image;

/** Asleep by the hub's word: the workspace sleeps, its container is stopped. */
function asleep(m: Machine, handle: string): void {
  m.halts(handle);
  m.world.db.prepare("INSERT INTO workspace_sleep (user_id, state, since) VALUES (?, 'asleep', ?) ON CONFLICT (user_id) DO UPDATE SET state = 'asleep'").run(idFor(handle), new Date().toISOString());
}
/**
 * A routine due within the next two minutes makes the workspace busy; returns how to end that. Its time is a whole
 * minute, so this one is due in one to two minutes.
 */
async function dueRoutine(m: Machine, handle: string): Promise<() => Promise<void>> {
  const time = new Date(Date.now() + 120_000).toISOString().slice(11, 16);
  const body = { title: 'Morning', prompt: 'Say hello', quiet: false, schedule: { kind: 'daily', times: [time] } };
  const made = await m.world.api('POST', '/api/routines', { as: handle, body });
  expect(made.status, made.text).toBe(201);
  return async () => {
    expect((await m.world.api('DELETE', `/api/routines/${made.body.id}`, { as: handle })).status).toBeLessThan(300);
  };
}

describe('scripts/update-workspaces', () => {
  it('goes through the workspaces in the order of their names, each with the limits its container has, and reports each and a summary', async () => {
    const m = await machine([
      { handle: 'zed', env: { BOARD_WS_MEMORY: '1536m', BOARD_WS_CPUS: '1.5', BOARD_WS_PIDS: '500', BOARD_WS_ALLOWANCE: '2g' } },
      { handle: 'ann' },
      { handle: 'bob', env: { BOARD_WS_MEMORY: '3g', BOARD_WS_CPUS: '0.25', BOARD_WS_PIDS: '2048', BOARD_WS_ALLOWANCE: '500m' } },
    ]);
    const r = await m.update(['--image', NEXT]);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(m.started()).toEqual(['board-ws-ann', 'board-ws-bob', 'board-ws-zed']);
    const s = m.docker.read();
    for (const h of ['ann', 'bob', 'zed']) expect(s.containers[`board-ws-${h}`]!.image).toBe(NEXT_ID);
    // Read from the container, not from the defaults.
    expect(s.containers['board-ws-zed']).toMatchObject({ memory: 1536 * 1024 ** 2, nanoCpus: 1.5e9, pids: 500 });
    expect(s.containers['board-ws-zed']!.env).toContain(`BOARD_ALLOWANCE=${2 * 1024 ** 3}`);
    expect(s.containers['board-ws-bob']).toMatchObject({ memory: 3 * 1024 ** 3, nanoCpus: 0.25e9, pids: 2048 });
    expect(s.containers['board-ws-bob']!.env).toContain(`BOARD_ALLOWANCE=${500 * 1024 ** 2}`);
    expect(s.containers['board-ws-ann']).toMatchObject({ memory: 2 * 1024 ** 3, nanoCpus: 2e9, pids: 1024 });
    // add-workspace --recreate, with the hub's new token each, and nothing else.
    const adds = m.docker.calls().filter((c) => c.args[0] === 'run' && c.args.includes('--detach'));
    expect(adds.map((c) => c.env.BOARD_WORKSPACE_IMAGE)).toEqual([NEXT, NEXT, NEXT]);
    const lines = r.stdout.trim().split('\n');
    expect(lines[0]).toBe(`Updating 3 workspace(s) to ${NEXT} (bbbbbbbbbbbb), one after another:`);
    expect(lines[1]).toMatch(/^ann: updated in \d+ s, with memory 2g, cpus 2, pids 1024, allowance 8g; signed in as before: claude$/);
    expect(lines[2]).toMatch(/^bob: updated in \d+ s, with memory 3g, cpus 0.25, pids 2048, allowance 500m; signed in as before: claude$/);
    expect(lines[3]).toMatch(/^zed: updated in \d+ s, with memory 1536m, cpus 1.5, pids 500, allowance 2g; signed in as before: claude$/);
    expect(r.stdout).toContain(`Summary:\n  updated to ${NEXT} (bbbbbbbbbbbb): ann bob zed\n`);
    expect(r.stdout + r.stderr).not.toMatch(/bw_[A-Za-z0-9_-]{20}/);
    // Run again: each runs the image already.
    m.docker.clearCalls();
    const again = await m.update(['--image', NEXT]);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('ann: runs board-workspace:next (bbbbbbbbbbbb) already');
    expect(again.stdout).toContain('on it already: ann bob zed');
    expect(m.docker.calls().filter(MUTATING)).toEqual([]);
  }, 120_000);

  it('a container without a processor or process limit and without an allowance keeps none, and gets add-workspace\'s allowance', async () => {
    const m = await machine([]);
    // As one made by hand long ago: memory only, no allowance in its environment, no report yet.
    await m.world.addUser('old');
    m.docker.addHandMade('old');
    const r = await m.update(['--image', NEXT]);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/old: updated in \d+ s, with memory 1536m, cpus none, pids none, allowance add-workspace's own \(the container has none\); signed in as before: none/);
    const c = m.docker.read().containers['board-ws-old']!;
    expect(c).toMatchObject({ image: NEXT_ID, memory: 1536 * 1024 ** 2, nanoCpus: 0, pids: -1 });
    expect(c.env).toContain(`BOARD_ALLOWANCE=${8 * 1024 ** 3}`);
  }, 120_000);

  it('puts a busy workspace at the end of its list and does it once it is not busy any more', async () => {
    const m = await machine([{ handle: 'ann' }, { handle: 'bob' }, { handle: 'carol' }]);
    const notBusy = await dueRoutine(m, 'bob');
    const updating = m.update(['--image', NEXT]);
    // Bob is no longer busy once carol is done.
    await until('carol done', () => m.docker.read().containers['board-ws-carol']?.image === NEXT_ID, 60_000);
    await notBusy();
    const r = await updating;
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(m.started()).toEqual(['board-ws-ann', 'board-ws-carol', 'board-ws-bob']);
    expect(r.stdout).toMatch(/\nbob: busy \(a routine is due at [^)]+\(r_[A-Za-z0-9_-]+\)\); tried again when the others are done\n/);
    expect(r.stdout).toMatch(/\nbob: updated in \d+ s/);
    expect(image(m, 'bob')).toBe(NEXT_ID);
  }, 120_000);

  it('leaves a workspace still busy at the end as it is, names it, and ends with exit code 4', async () => {
    const m = await machine([{ handle: 'ann' }, { handle: 'bob' }]);
    await dueRoutine(m, 'bob');
    const before = m.docker.read().containers['board-ws-bob']!;
    const started = Date.now();
    const r = await m.update(['--image', NEXT, '--wait', '0.05']);
    expect(r.code, r.stdout + r.stderr).toBe(4);
    expect(Date.now() - started).toBeGreaterThan(2_000);
    expect(r.stdout).toContain('Trying the busy ones again now and every 1 s for 0.05 minute(s): bob');
    expect(r.stdout).toMatch(/still busy after 0.05 minute\(s\), left as they are:\n {4}bob: a routine is due at /);
    expect(m.docker.read().containers['board-ws-bob']).toEqual(before);
    expect(image(m, 'ann')).toBe(NEXT_ID);
  }, 120_000);

  it('stops at a workspace that does not come back, says what it found, and touches no further one (exit code 5)', async () => {
    const m = await machine([{ handle: 'ann' }, { handle: 'bob' }, { handle: 'carol' }]);
    m.docker.update((s) => (s.faults.noConnect = ['board-ws-bob']));
    const r = await m.update(['--image', NEXT]);
    expect(r.code, r.stdout + r.stderr).toBe(5);
    expect(r.stdout).toContain('bob: stopped: did not come back within 3 s: its runner has not connected to the hub (docker logs board-ws-bob)');
    expect(r.stdout).toContain('  stopped at bob: did not come back within 3 s');
    expect(r.stdout).toContain('  not touched: carol');
    expect(image(m, 'ann')).toBe(NEXT_ID);
    expect(image(m, 'bob')).toBe(NEXT_ID);
    expect(image(m, 'carol')).toBe(IMAGE_ID);
    expect(m.started()).toEqual(['board-ws-ann', 'board-ws-bob']);
  }, 120_000);

  it('a runner that connects and reports nothing has not come back either', async () => {
    const m = await machine([{ handle: 'ann' }, { handle: 'bob' }]);
    m.runner.ann = 'silent';
    const r = await m.update(['--image', NEXT]);
    expect(r.code).toBe(5);
    expect(r.stdout).toContain('ann: stopped: did not come back within 3 s: its runner connected, and has reported no agents since it started');
    expect(image(m, 'bob')).toBe(IMAGE_ID);
  }, 120_000);

  it('stops at a workspace that lost a sign-in it had', async () => {
    const m = await machine([{ handle: 'ann' }, { handle: 'bob' }, { handle: 'carol' }]);
    m.runner.bob = 'lost';
    const r = await m.update(['--image', NEXT]);
    expect(r.code, r.stdout + r.stderr).toBe(5);
    expect(r.stdout).toContain('bob: stopped: lost a sign-in it had: claude (signed-out); it runs board-workspace:next (bbbbbbbbbbbb) now, and the person signs in again, or it goes back with --image');
    expect(r.stdout).toContain('  not touched: carol');
    expect(image(m, 'carol')).toBe(IMAGE_ID);
  }, 120_000);

  it('an agent whose chosen time ran out meanwhile is no lost sign-in', async () => {
    const m = await machine([{ handle: 'ann' }]);
    m.runner.ann = 'lost';
    // Signed in, and its time is up: the runner signs it out.
    m.world.file('ann').putRecord('agent-access', 'claude', { agent: 'claude', stay: 1, signedInUntil: new Date(Date.now() - 1000).toISOString(), counting: true, paused: false, pausedUntil: null });
    const r = await m.update(['--image', NEXT]);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/ann: updated in \d+ s, .*; signed in as before: claude; the time chosen for claude ran out meanwhile/);
  }, 120_000);

  it('recreates a workspace the provisioner made with --managed, so that its labels stay', async () => {
    const m = await machine([{ handle: 'ann', args: ['--managed', 'main'] }, { handle: 'bob' }]);
    const r = await m.update(['--image', NEXT]);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/ann: updated in \d+ s, with .*, managed main;/);
    const s = m.docker.read();
    const want = { 'board.workspace': 'ann', 'board.provisioned': 'main' };
    expect(s.containers['board-ws-ann']!.labels).toEqual(want);
    expect(s.networks['board-ws-ann']!.labels).toEqual(want);
    for (const v of ['repo', 'home', 'db', 'files']) expect(s.volumes[`board-ws-ann-${v}`]!.labels).toEqual(want);
    expect(s.containers['board-ws-bob']!.labels).toEqual({ 'board.workspace': 'bob' });
    const runs = m.docker.calls().filter((c) => c.args[0] === 'run' && c.args.includes('--detach'));
    expect(runs[0]!.args).toContain('board.provisioned=main');
    expect(runs[1]!.args).not.toContain('board.provisioned=main');
  }, 120_000);

  it('--dry-run says what it would do for each, with its limits and whether it is busy, and changes nothing', async () => {
    const m = await machine([{ handle: 'ann', env: { BOARD_WS_MEMORY: '1536m' } }, { handle: 'bob' }]);
    await dueRoutine(m, 'bob');
    const before = m.docker.read();
    const r = await m.update(['--image', NEXT, '--dry-run']);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain(`A dry run: nothing is changed. 2 workspace(s), to ${NEXT} (bbbbbbbbbbbb):`);
    expect(r.stdout).toContain(`ann: would recreate it from ${IMAGE_ID.slice(0, 19)} with memory 1536m, cpus 2, pids 1024, allowance 8g; signed in: claude; busy: no`);
    expect(r.stdout).toMatch(/\nbob: would recreate it from .* with memory 2g, cpus 2, pids 1024, allowance 8g; signed in: claude; busy: yes \(a routine is due at [^()]+\(r_[A-Za-z0-9_-]+\)\)\n/);
    expect(r.stdout).toContain('Nothing was changed (--dry-run).');
    expect(m.docker.calls().filter(MUTATING)).toEqual([]);
    expect(m.docker.read()).toEqual(before);
  }, 120_000);

  it('--only, a workspace that is not running, one without an account, and the arguments', async () => {
    const m = await machine([{ handle: 'ann' }, { handle: 'bob' }, { handle: 'carol' }]);
    m.docker.update((s) => (s.containers['board-ws-carol']!.running = false));
    m.docker.addHandMade('stray');
    const only = await m.update(['--image', NEXT, '--only', 'carol', '--only', 'ann']);
    expect(only.code, only.stdout + only.stderr).toBe(0);
    expect(m.started()).toEqual(['board-ws-ann']);
    expect(only.stdout).toContain('carol: not running; left as it is');
    expect(image(m, 'bob')).toBe(IMAGE_ID);
    const all = await m.update(['--image', NEXT]);
    expect(all.code).toBe(0);
    expect(all.stdout).toContain('stray: the hub has no account of this handle; left as it is');
    expect(all.stdout).toContain('without an account in the hub, left as they are: stray');
    for (const args of [['--only', 'nobody'], ['--image', 'board-workspace:missing']]) {
      m.docker.clearCalls();
      const r = await m.update(args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(m.docker.calls().filter(MUTATING)).toEqual([]);
    }
    for (const args of [['--wait', 'x'], ['--only', 'Ann'], ['--frobnicate'], ['--image']]) expect((await m.update(args)).code, args.join(' ')).toBe(2);
  }, 120_000);
});

describe('while it works, the provisioner is paused', () => {
  /** A provisioner's container on the machine, as scripts/start-provisioner starts it. */
  function withProvisioner(m: Machine, paused = false): void {
    m.docker.addContainer('board-provisioner', { labels: { 'board.role': 'provisioner' } });
    m.docker.update((s) => (s.provisionerPaused = paused));
  }
  const asked = (m: Machine) => m.docker.calls().filter((c) => c.args[0] === 'exec' && c.args[1] === 'board-provisioner').map((c) => c.args.slice(2).join(' '));
  const index = (m: Machine, test: (c: FakeCall) => boolean) => m.docker.calls().findIndex(test);
  const lastIndex = (m: Machine, test: (c: FakeCall) => boolean) => m.docker.calls().map(test).lastIndexOf(true);

  it('pauses a provisioner that runs and is not paused before the first workspace, and resumes it after the last', async () => {
    const m = await machine([{ handle: 'ann' }, { handle: 'bob' }]);
    withProvisioner(m);
    const r = await m.update(['--image', NEXT]);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(asked(m)).toEqual(['board-provisioner pause', 'board-provisioner resume']);
    const pause = index(m, (c) => c.args.join(' ').endsWith('board-provisioner pause'));
    const resume = index(m, (c) => c.args.join(' ').endsWith('board-provisioner resume'));
    const detached = (c: FakeCall) => c.args[0] === 'run' && c.args.includes('--detach');
    expect(pause).toBeLessThan(index(m, detached));
    expect(resume).toBeGreaterThan(lastIndex(m, detached));
    expect(r.stdout).toContain('Paused the provisioner (board-provisioner), so that none of its creates runs beside the update; it is resumed at the end');
    expect(r.stdout).toContain('Resumed the provisioner (board-provisioner): Resumed;');
    expect(m.docker.read().provisionerPaused).toBe(false);
  }, 120_000);

  it('resumes it however the script ends: with 4, with 5, and on a signal', async () => {
    const m = await machine([{ handle: 'ann' }, { handle: 'bob' }]);
    withProvisioner(m);
    const notBusy = await dueRoutine(m, 'bob');
    const four = await m.update(['--image', NEXT, '--wait', '0']);
    expect(four.code, four.stdout).toBe(4);
    expect(asked(m)).toEqual(['board-provisioner pause', 'board-provisioner resume']);
    expect(m.docker.read().provisionerPaused).toBe(false);

    m.docker.clearCalls();
    await notBusy();
    m.docker.update((s) => (s.faults.noConnect = ['board-ws-bob']));
    const five = await m.update(['--image', NEXT]);
    expect(five.code, five.stdout).toBe(5);
    expect(asked(m)).toEqual(['board-provisioner pause', 'board-provisioner resume']);
    expect(m.docker.read().provisionerPaused).toBe(false);

    // A signal while it waits for a workspace that does not come back.
    m.docker.clearCalls();
    m.docker.update((s) => (s.faults.noConnect = ['board-ws-bob']));
    let child: import('node:child_process').ChildProcess | null = null;
    const running = m.update(['--image', IMAGE], { BOARD_UPDATE_BACK_SECONDS: '60' }, (c) => (child = c));
    await until('bob recreated', () => m.docker.read().containers['board-ws-bob']?.image === IMAGE_ID && m.docker.read().provisionerPaused, 60_000);
    child!.kill('SIGTERM');
    const signalled = await running;
    expect(signalled.code).toBe(143);
    expect(asked(m)).toEqual(['board-provisioner pause', 'board-provisioner resume']);
    expect(m.docker.read().provisionerPaused).toBe(false);
  }, 180_000);

  it('leaves a provisioner that was paused already paused', async () => {
    const m = await machine([{ handle: 'ann' }]);
    withProvisioner(m, true);
    const r = await m.update(['--image', NEXT]);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(asked(m)).toEqual(['board-provisioner pause']);
    expect(r.stdout).toContain('The provisioner (board-provisioner) was paused already, and stays paused');
    expect(m.docker.read().provisionerPaused).toBe(true);
  }, 120_000);

  it('--dry-run pauses nothing, and without a provisioner nothing is asked of one', async () => {
    const m = await machine([{ handle: 'ann' }]);
    expect((await m.update(['--image', NEXT])).code).toBe(0);
    expect(asked(m)).toEqual([]);
    withProvisioner(m);
    const dry = await m.update(['--image', IMAGE, '--dry-run']);
    expect(dry.code).toBe(0);
    expect(asked(m)).toEqual([]);
    expect(m.docker.read().provisionerPaused).toBe(false);
  }, 120_000);

  it('a provisioner that runs and does not answer: nothing is changed (exit code 1)', async () => {
    const m = await machine([{ handle: 'ann' }]);
    withProvisioner(m);
    m.docker.update((s) => (s.faults.provisionerSilent = true));
    const r = await m.update(['--image', NEXT]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('the provisioner (board-provisioner) runs and could not be paused, so nothing was changed');
    expect(m.docker.calls().filter((c) => MUTATING(c) && c.args[1] !== 'board-provisioner')).toEqual([]);
    expect(asked(m)).toEqual(['board-provisioner pause']);
  }, 120_000);
});

describe('a workspace that sleeps', () => {
  it('is woken through the hub while the provisioner is not paused, updated as the others, and left to fall asleep by itself; one stopped for another reason is left alone and named', async () => {
    const m = await machine([{ handle: 'ann' }, { handle: 'bob' }, { handle: 'cyd' }], { sleeping: true });
    m.docker.addContainer('board-provisioner', { labels: { 'board.role': 'provisioner' } });
    asleep(m, 'ann');
    // Stopped by the administrator: the hub does not say it sleeps.
    m.docker.update((s) => (s.containers['board-ws-bob']!.running = false));
    const r = await m.update(['--image', NEXT]);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    const said = m.world.log.filter((line) => /^(sleep|provision)\./.test(line)).join('\n');
    expect(r.stdout, `${r.stdout}\n${r.stderr}\n${said}\n${JSON.stringify(m.docker.calls().filter((c) => c.args.includes('wake')))}`).toContain('ann: asleep: woken through the hub (awake)');
    expect(r.stdout).toContain('Waking the workspaces that sleep, through the hub, before the update: ann');
    expect(r.stdout).toContain('ann: asleep: woken through the hub (awake); it is updated in its turn and falls asleep again by itself');
    expect(r.stdout).toContain('bob: not running; left as it is');
    expect(r.stdout).toContain('asleep, woken through the hub for the update (they fall asleep again by themselves): ann');
    expect(r.stdout).toContain('not running, left as they are: bob');
    expect(image(m, 'ann')).toBe(NEXT_ID);
    expect(image(m, 'cyd')).toBe(NEXT_ID);
    expect(image(m, 'bob')).toBe(IMAGE_ID);
    expect(m.docker.read().containers['board-ws-bob']!.running).toBe(false);
    // Not woken while the provisioner is paused, which starts nothing then; and both are made again while it is.
    const steps = m.docker.calls().flatMap((c) => {
      const said = c.args.join(' ');
      if (c.args[0] === 'exec' && c.args[1] === 'board-provisioner') return [c.args.at(-1)!];
      if (c.args[0] === 'exec' && said.endsWith(' wake ann')) return ['wake ann'];
      return c.args[0] === 'run' && c.args.includes('--detach') ? [c.args[c.args.indexOf('--name') + 1]!] : [];
    });
    expect(steps).toEqual(['pause', 'board-ws-cyd', 'resume', 'wake ann', 'pause', 'board-ws-ann', 'resume']);
    expect(m.provisioned!.provisioner.jobs.filter((j) => j.type === 'start').map((j) => j.handle)).toEqual(['ann']);
    // Nothing here puts it to sleep again: that is the hub's, by itself.
    expect(m.provisioned!.provisioner.jobs.filter((j) => j.type === 'stop')).toEqual([]);
    expect(await m.world.admin('workspaces')).toMatch(/^ann +awake/m);
  }, 120_000);

  it('one that cannot be woken is named and left as it is; the others are updated', async () => {
    const m = await machine([{ handle: 'ann' }, { handle: 'bob' }], { sleeping: true });
    m.starts = 'fail';
    asleep(m, 'ann');
    const r = await m.update(['--image', NEXT]);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(r.stdout, r.stdout).toMatch(/ann: asleep, and could not be woken \(not awake: the provisioner's start failed \(start_failed\)\); left as it is/);
    expect(r.stdout).toContain('asleep, and could not be woken, left as they are:');
    expect(r.stdout).not.toContain('ann: not running; left as it is');
    expect(image(m, 'ann')).toBe(IMAGE_ID);
    expect(image(m, 'bob')).toBe(NEXT_ID);
  }, 120_000);

  it('more that sleep than may be awake together: they are woken and updated in turn, and none is left behind', async () => {
    const handles = ['ann', 'bob', 'cyd', 'dan', 'eve'];
    const m = await machine(handles.map((handle) => ({ handle })), { sleeping: true, room: 2 });
    m.docker.addContainer('board-provisioner', { labels: { 'board.role': 'provisioner' } });
    for (const handle of handles) asleep(m, handle);
    const r = await m.update(['--image', NEXT]);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(handles.filter((handle) => image(m, handle) !== NEXT_ID), r.stdout).toEqual([]);
    expect([...m.started()].sort(), r.stdout).toEqual(handles.map((handle) => `board-ws-${handle}`));
    expect(m.mostAwake).toBe(2);
    expect(r.stdout).not.toContain('left as they are');
    expect(m.docker.read().provisionerPaused).toBe(false);
  }, 180_000);

  it('no room, as nothing that runs can sleep: it is named, the exit code is 4, and a later run brings it up to date', async () => {
    const m = await machine([{ handle: 'ann' }, { handle: 'bob' }], { sleeping: true, room: 1 });
    m.mayStop = false;
    asleep(m, 'bob');
    const full = await m.update(['--image', NEXT]);
    expect(full.code, full.stdout + full.stderr).toBe(4);
    expect(full.stdout).toContain('asleep, and not woken this time, left as they are: bob');
    expect(full.stdout).toContain('bob: asleep, and there is no room to wake it now (not awake: @ann could not be put to sleep to make room)');
    expect([image(m, 'ann'), image(m, 'bob')]).toEqual([NEXT_ID, IMAGE_ID]);

    m.mayStop = true;
    const later = await m.update(['--image', NEXT]);
    expect(later.code, later.stdout + later.stderr).toBe(0);
    expect(later.stdout).toContain(`ann: runs ${NEXT}`);
    expect(image(m, 'bob')).toBe(NEXT_ID);
  }, 180_000);

  it('one that has the image already is not woken for it', async () => {
    const m = await machine([{ handle: 'ann' }, { handle: 'bob' }], { sleeping: true });
    expect((await m.update(['--image', NEXT])).code).toBe(0);
    asleep(m, 'ann');
    const r = await m.update(['--image', NEXT]);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/ann: asleep, on board-workspace:next \(b+\) already/);
    expect(m.provisioned!.provisioner.jobs).toEqual([]);
  }, 120_000);

  it('--dry-run says it would wake it, and wakes nothing', async () => {
    const m = await machine([{ handle: 'ann' }, { handle: 'bob' }], { sleeping: true });
    asleep(m, 'ann');
    m.docker.clearCalls();
    const r = await m.update(['--image', NEXT, '--dry-run']);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain('ann: asleep: would be woken through the hub first (hub admin wake), then updated as the others');
    expect(r.stdout).not.toContain('ann: not running');
    expect(m.docker.calls().filter(MUTATING)).toEqual([]);
    expect(m.provisioned!.provisioner.jobs).toEqual([]);
  }, 120_000);
});

describe('what it prints of other programs\' words', () => {
  it('has no control character and no token: neither of the hub\'s admin tool nor of Docker', async () => {
    const d = new FakeDocker();
    d.addHub();
    d.addHandMade('ann');
    d.addHandMade('bob');
    const ESC = '\x1b';
    d.update((s) => {
      s.images[NEXT] = NEXT_ID;
      // ann is busy, in words with escape sequences, a bell, a carriage return, C1 controls and a token.
      s.busy = { ann: [`a job runs ${ESC}[31mred${ESC}[0m ${ESC}]0;owned\x07 bw_${'x'.repeat(43)} \u009b2J\r back`] };
      // bob's docker run fails with words of the same kind.
      s.faults.runFailsWith = `docker: Error ${ESC}[2J${ESC}]8;;http://x\x07link\u0085 bp_${'y'.repeat(43)} end`;
    });
    const r = await runScriptAsync(SCRIPTS, 'update-workspaces', ['--image', NEXT], { docker: d, env: QUICK });
    expect(r.code, r.stdout + r.stderr).toBe(5);
    const all = r.stdout + r.stderr;
    expect(all).toContain('ann: busy (a job runs [31mred[0m ]0;owned bw_... 2J back)');
    expect(all).toMatch(/bob: stopped: scripts\/add-workspace bob --recreate --no-wait ended with exit code 125: .*docker: Error \[2J\]8;;http:\/\/xlink bp_\.\.\. end/);
    // Nothing but printable ASCII, the tab and the line end.
    expect([...all].filter((ch) => !/[\t\n\x20-\x7e]/.test(ch))).toEqual([]);
    expect(all).not.toMatch(/b[wp]_[A-Za-z0-9_-]{16}/);
  }, 120_000);
});
