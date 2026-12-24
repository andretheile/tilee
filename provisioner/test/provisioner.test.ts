// The provisioner as a whole: it holds the stand-in hub's stream on a Unix socket, takes its jobs,
// runs the repository's real scripts with bash against the stand-in docker program, and reports.
// Every refusal code, the rules every job keeps, holding and releasing, the commands, the state
// across a restart, the grace period, garbage on the stream and the reconnect.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DAY_MS } from '../src/state.ts';
import { cleanupTmp, HUB, IMAGE, IMAGE_ID, PROVISIONER_DIR, sleep, tmpDir, until, world, type World } from './helpers.ts';
import { hash16, newJobId, newWorkspaceToken } from '../../e2e/scripts/support/stand-in-hub.ts';

let worlds: World[] = [];
afterEach(async () => {
  const outOfOrder = worlds.flatMap((w) => w.hub.refused().filter((e) => ['not_accepted', 'already_accepted', 'invalid_body'].includes(e.why as string)));
  for (const w of worlds) await w.stop();
  worlds = [];
  cleanupTmp();
  // The provisioner never sends a report out of order or of another shape.
  expect(outOfOrder).toEqual([]);
});

/** A world whose provisioner takes removals (PROVISION_REMOVE=on), which most of these tests are about; the default is tried apart. */
async function make(opts: Parameters<typeof world>[0] = {}): Promise<World> {
  const w = await world({ ...opts, env: { PROVISION_REMOVE: 'on', ...opts.env } });
  worlds.push(w);
  return w;
}

const done = (w: World, id: string, timeoutMs = 40_000) => w.hub.until(`the end of ${id}`, () => w.hub.done(id), timeoutMs);
/** The events of a job as short words: steps, held:time|null, done:ok|<code>. */
const steps = (w: World, id: string) =>
  w.hub.events(id).map((e) => (e.refused ? `refused:${e.why}` : e.step ?? (e.held ? `held:${e.until === null ? 'null' : 'time'}` : e.done ? `done:${e.ok ? 'ok' : e.code}` : JSON.stringify(e))) as string);
const runs = (w: World) => w.docker.calls().filter((c) => c.args[0] === 'run');
const MANAGED = { 'board.workspace': 'ann', 'board.provisioned': 'main' };

/** Lets the stand-in docker's `docker run --detach --name <name>` wait until go(). */
function hold(w: World, ...names: string[]) {
  w.docker.update((s) => (s.faults.wait = names));
  return {
    waiting: (name: string) => fs.existsSync(path.join(w.docker.dir, `waiting-${name}`)),
    go: (name: string) => fs.writeFileSync(path.join(w.docker.dir, `go-${name}`), ''),
  };
}

async function made(w: World, handle: string): Promise<void> {
  const id = w.hub.queue('create', handle);
  expect((await done(w, id)).ok).toBe(true);
}

// ------------------------------------------------------------------------------- create

describe('a create', () => {
  it('runs scripts/add-workspace with the token on standard input, reports every step in order, and ends well', async () => {
    const w = await make();
    const id = w.hub.queue('create', 'ann');
    const end = await done(w, id);
    expect(end).toEqual({ done: true, ok: true, code: null, message: expect.stringContaining('board-ws-ann'), image: IMAGE_ID });
    expect(steps(w, id)).toEqual(['accepted', 'network', 'volumes', 'prepare', 'start', 'done:ok']);
    const s = w.docker.read();
    expect(s.containers['board-ws-ann']!.labels).toEqual(MANAGED);
    expect(s.containers['board-ws-ann']!.memory).toBe(1536 * 1024 ** 2);
    expect(s.containers['board-ws-ann']!.nanoCpus).toBe(2e9);
    expect(s.containers['board-ws-ann']!.pids).toBe(1024);
    expect(s.containers['board-ws-ann']!.env).toContain(`BOARD_ALLOWANCE=${8 * 1024 ** 3}`);
    // The token: on the preparing container's standard input, and nowhere else.
    const token = w.hub.jobs.get(id)!.tokens[0]!;
    const withToken = w.docker.calls().filter((c) => JSON.stringify(c).includes(token));
    expect(withToken.map((c) => [c.args[0], c.stdin])).toEqual([['run', `${token}\n`]]);
    expect(w.log.text()).not.toContain(token.slice(3));
    expect(fs.readFileSync(path.join(w.stateDir, 'state.json'), 'utf8')).not.toContain(token.slice(3));
  });

  it('the hub hears at once what a job changed here: the new workspace, whether it may sleep, and the room that is left', async () => {
    const w = await make({ env: { PROVISION_SLEEP: 'on' } });
    const heard = (workspaces: number) => () => w.hub.inventories.some((i: any) => i.capacity.workspaces === workspaces);
    await until('the inventory of the connection', heard(0));
    expect((await done(w, w.hub.queue('create', 'ann'))).ok).toBe(true);
    await until('the inventory after the create', heard(1));
    expect(w.hub.inventories.at(-1)).toMatchObject({ workspaces: [{ handle: 'ann', sleep: true }] });
  });

  it('exists_unmanaged: a container, network or volume of that name without its label is left alone, and no script runs', async () => {
    const w = await make();
    const cases: Array<[string, () => void]> = [
      ['hand1', () => w.docker.addHandMade('hand1')],
      ['hand2', () => w.docker.addNetwork('board-ws-hand2', { 'board.workspace': 'hand2' })],
      ['hand3', () => w.docker.addVolume('board-ws-hand3-home')],
      ['hand4', () => w.docker.addContainer('board-ws-hand4', { labels: { 'board.workspace': 'hand4', 'board.provisioned': 'another' } })],
      ['hand5', () => w.docker.addContainer('board-prep-hand5', { labels: { 'board.workspace': 'someone-else' } })],
      ['hand6', () => w.docker.addContainer('board-ws-hand6', {})],
    ];
    for (const [, setup] of cases) setup();
    const before = w.docker.read();
    for (const [handle] of cases) {
      const id = w.hub.queue('create', handle);
      expect(await done(w, id), handle).toMatchObject({ ok: false, code: 'exists_unmanaged' });
    }
    expect(runs(w)).toEqual([]);
    expect(w.docker.read()).toEqual(before);
  });

  it('full: the ceiling counts every workspace container, those made by hand included, and not the job\'s own twice', async () => {
    const w = await make({ env: { PROVISION_MAX_WORKSPACES: '3' } });
    w.docker.addHandMade('thea');
    w.docker.addHandMade('dora', { running: false });
    // The preparing container of a workspace, a container of a workspace's name without its label,
    // and the hub are no workspaces.
    w.docker.addContainer('board-prep-thea', { labels: { 'board.workspace': 'thea' } });
    w.docker.addContainer('board-ws-strange', {});
    w.docker.addHandMade('carl');
    const first = w.hub.queue('create', 'ann');
    expect(await done(w, first)).toMatchObject({ ok: false, code: 'full', message: expect.stringContaining('3 workspace containers (3 made by hand)') });
    w.docker.update((s) => delete s.containers['board-ws-carl']);
    await made(w, 'ann');
    const id = w.hub.queue('create', 'bob');
    expect(await done(w, id)).toMatchObject({ ok: false, code: 'full', message: expect.stringContaining('3 workspace containers (2 made by hand)') });
    // ann's own create given again is no new workspace.
    const again = w.hub.queue('create', 'ann');
    expect((await done(w, again)).ok).toBe(true);
  });

  it('full: creates run one at a time, so the second counts the container of the first', async () => {
    const w = await make({ env: { PROVISION_MAX_WORKSPACES: '2' } });
    w.docker.addHandMade('thea');
    const gate = hold(w, 'board-ws-ann', 'board-ws-bob');
    const a = w.hub.queue('create', 'ann');
    const b = w.hub.queue('create', 'bob');
    await until('ann at its docker run', () => gate.waiting('board-ws-ann'));
    await sleep(300);
    expect(steps(w, b)).toEqual([]);
    gate.go('board-ws-ann');
    expect((await done(w, a)).ok).toBe(true);
    expect(await done(w, b)).toMatchObject({ ok: false, code: 'full', message: expect.stringContaining('holds 2 workspace containers (1 made by hand)') });
    expect(Object.keys(w.docker.read().containers).filter((n) => /^board-ws-[a-z]+$/.test(n)).sort()).toHaveLength(2);
  });

  it('memory_budget: the limits of all workspace containers, made by hand too, and one without a limit counts as one of the provisioner\'s', async () => {
    const w = await make({ env: { PROVISION_MEMORY: '1g', PROVISION_MEMORY_BUDGET: '3g' } });
    w.docker.addHandMade('thea', { memory: 2 * 1024 ** 3 });
    w.docker.addContainer('board-ws-old', { labels: { 'board.workspace': 'old' }, memory: 0 });
    const id = w.hub.queue('create', 'ann');
    expect(await done(w, id)).toMatchObject({ ok: false, code: 'memory_budget' });
    w.docker.update((s) => delete s.containers['board-ws-old']);
    const ok = w.hub.queue('create', 'ann');
    expect((await done(w, ok)).ok).toBe(true);
    expect(runs(w).length).toBe(2);
  });

  it('image_missing: the image is not there; nothing is pulled', async () => {
    const w = await make();
    w.docker.update((s) => delete s.images[IMAGE]);
    const id = w.hub.queue('create', 'ann');
    expect(await done(w, id)).toMatchObject({ ok: false, code: 'image_missing', image: IMAGE });
    expect(runs(w)).toEqual([]);
    expect(w.docker.read().pulled).toBeUndefined();
  });

  it('hub_missing: the hub\'s container is not running', async () => {
    const w = await make();
    w.docker.update((s) => (s.containers[HUB]!.running = false));
    const id = w.hub.queue('create', 'ann');
    expect(await done(w, id)).toMatchObject({ ok: false, code: 'hub_missing' });
    expect(runs(w)).toEqual([]);
  });

  it('prepare_failed, start_failed and docker_error by where the script stopped', async () => {
    const w = await make();
    w.docker.update((s) => (s.faults.prepFails = true));
    const a = w.hub.queue('create', 'ann');
    expect(await done(w, a)).toMatchObject({ ok: false, code: 'prepare_failed', message: expect.stringContaining('stand-in failure while preparing') });
    expect(steps(w, a)).toEqual(['accepted', 'network', 'volumes', 'prepare', 'done:prepare_failed']);
    w.docker.update((s) => ((s.faults.prepFails = false), (s.faults.runFails = true)));
    const b = w.hub.queue('create', 'bob');
    expect(await done(w, b)).toMatchObject({ ok: false, code: 'start_failed' });
    w.docker.update((s) => ((s.faults.runFails = false), (s.faults.networkCreateFails = true)));
    const c = w.hub.queue('create', 'cyd');
    expect(await done(w, c)).toMatchObject({ ok: false, code: 'docker_error', message: expect.stringContaining('non-overlapping') });
    w.docker.update((s) => ((s.faults.networkCreateFails = false), (s.faults.lsFails = true)));
    const d = w.hub.queue('create', 'dan');
    expect(await done(w, d)).toMatchObject({ ok: false, code: 'docker_error', message: expect.stringContaining('Cannot connect') });
  });
});

// ------------------------------------------------------------------------------- what it accepts

describe('what it accepts', () => {
  it('refuses with invalid_job any other field, a bad handle, a reserved one, a bad token, and every other type', async () => {
    const w = await make();
    const token = newWorkspaceToken();
    const bad: Array<Record<string, unknown>> = [
      { type: 'create', handle: 'ann', token, image: 'evil:latest' },
      { type: 'create', handle: 'ann', token, args: ['--privileged'] },
      { type: 'remove', handle: 'ann', token },
      { type: 'create', handle: '-ann', token },
      { type: 'create', handle: '--privileged', token },
      { type: 'create', handle: 'a/b', token },
      { type: 'create', handle: 'a.b', token },
      { type: 'create', handle: 'a b', token },
      { type: 'create', handle: 'a\nb', token },
      { type: 'create', handle: 'Ann', token },
      { type: 'create', handle: 42, token },
      { type: 'create', handle: ['ann'], token },
      { type: 'create', handle: 'local', token },
      { type: 'create', handle: 'welcome', token },
      { type: 'create', handle: 'ab', token },
      { type: 'create', handle: 'ann', token: 'bw_short' },
      { type: 'create', handle: 'ann', token: `bp_${token.slice(3)}` },
      { type: 'create', handle: 'ann', token: null },
      { type: 'create', handle: 'ann' },
      { type: 'start', handle: 'ann' },
      { type: 'stop', handle: 'ann' },
      { type: 'destroy', handle: 'ann' },
      { type: 7, handle: 'ann' },
    ];
    const ids = bad.map((raw) => {
      const id = newJobId();
      // The stand-in writes exactly these fields, with nothing of its own.
      w.hub.jobs.set(id, { id, type: String(raw.type), handle: 'x', state: 'sent', current: null, events: [], tokens: [], raw });
      w.hub.writeRaw(`event: job\ndata: ${JSON.stringify({ id, ...raw })}\n\n`);
      return id;
    });
    for (const id of ids) expect(await done(w, id)).toMatchObject({ ok: false, code: 'invalid_job' });
    // A refusal comes without accepting.
    for (const id of ids) expect(steps(w, id)).toEqual(['done:invalid_job']);
    // Docker was asked for the inventory only: nothing was made, run or removed.
    expect(w.docker.calls().filter((c) => !['ls', 'inspect'].includes(c.args[1]!))).toEqual([]);
    expect(w.log.text()).not.toContain(token.slice(3));
  });

  it('a job whose id has not the form is not answered, since its id would go into the path, and nothing runs', async () => {
    const w = await make();
    for (const id of ['../../inventory', 'pj_short', `pj_${'a'.repeat(22)}/x`, 12]) {
      w.hub.writeRaw(`event: job\ndata: ${JSON.stringify({ id, type: 'remove', handle: 'ann' })}\n\n`);
    }
    const ok = w.hub.queue('remove', 'ann');
    await done(w, ok);
    expect(w.hub.requests.filter((r) => r.method === 'POST').every((r) => r.path === `/api/provisioner/jobs/${ok}/events`)).toBe(true);
    expect(w.log.has('job.invalid').length).toBe(4);
  });

  it('busy: more jobs than may wait, and a job the hub keeps sending after it ran three times', async () => {
    const w = await make({ options: { maxQueued: 2 } });
    const gate = hold(w, 'board-ws-ann');
    const a = w.hub.queue('create', 'ann');
    // One create at a time: ann runs, two wait, the next is one too many.
    await until('ann runs', () => gate.waiting('board-ws-ann'));
    const b = w.hub.queue('create', 'bob');
    const c = w.hub.queue('create', 'cyd');
    const e = w.hub.queue('create', 'eve');
    expect(await done(w, e)).toMatchObject({ ok: false, code: 'busy' });
    gate.go('board-ws-ann');
    for (const id of [a, b, c]) expect((await done(w, id)).ok).toBe(true);
    expect(steps(w, e)).toEqual(['done:busy']);
    // The same job queued again by the hub after it ended: it runs again, three times in all.
    for (let i = 0; i < 2; i++) {
      w.hub.requeue(a);
      await w.hub.until('another end', () => w.hub.events(a).filter((x) => x.done).length === i + 2, 40_000);
    }
    w.hub.requeue(a);
    await w.hub.until('the fourth end', () => w.hub.events(a).filter((x) => x.done).length === 4, 40_000);
    expect(steps(w, a).filter((s) => s.startsWith('done'))).toEqual(['done:ok', 'done:ok', 'done:ok', 'done:busy']);
  });

  it('garbage on the stream: it survives it, acts on none of it, and takes the next good job', async () => {
    const w = await make();
    const garbage = [
      'event: job\ndata: {not json\n\n',
      'event: job\ndata: [1,2,3]\n\n',
      'event: job\ndata: null\n\n',
      'event: job\ndata: "create ann"\n\n',
      `event: job\ndata: ${'{'.repeat(5000)}\n\n`,
      `event: job\ndata: ${JSON.stringify({ id: newJobId(), type: 'create', handle: 'ann', token: newWorkspaceToken(), pad: 'x'.repeat(100_000) })}\n\n`,
      `event: job\n${'data: x\n'.repeat(2000)}\n`,
      'event: trigger\ndata: {"type":"restore"}\n\n',
      'event: create\ndata: {"handle":"ann"}\n\n',
      `${'\u0000\u0001ÿ'.repeat(3000)}\n\n`,
      `${Buffer.from([0xc3, 0x28, 0xa0, 0xa1, 0xe2, 0x28, 0xa1]).toString('latin1')}\n\n`,
      'data: {"id":"x"}\n\n',
      ': a comment\n\n',
      'retry: 1\nid: 5\n\n',
      `${'z'.repeat(2_000_000)}`,
      '\n\n',
    ];
    for (const g of garbage) w.hub.writeRaw(g);
    const id = w.hub.queue('create', 'ann');
    expect((await done(w, id)).ok).toBe(true);
    expect(runs(w).length).toBe(2);
    expect(w.provisioner.stream.connected).toBe(true);
    expect(w.log.text().length).toBeLessThan(40_000);
  });

  it('a copy of a job that is going, with another handle, is refused with invalid_job, and the job that goes is not touched', async () => {
    const w = await make();
    const gate = hold(w, 'board-ws-ann');
    const id = w.hub.queue('create', 'ann');
    await until('the run', () => gate.waiting('board-ws-ann'));
    w.hub.writeRaw(`event: job\ndata: ${JSON.stringify({ id, type: 'remove', handle: 'thea' })}\n\n`);
    await w.hub.until('the refusal', () => w.hub.done(id));
    expect(w.hub.done(id)).toMatchObject({ ok: false, code: 'invalid_job', message: expect.stringContaining('an id is one job for good') });
    gate.go('board-ws-ann');
    await until('the create to end here', () => w.log.has('job.done').some((l) => l.includes(id) && l.includes('ok=true')));
    expect(w.docker.read().containers['board-ws-ann']).toBeDefined();
    expect(w.docker.calls().some((c) => c.args.join(' ').includes('thea'))).toBe(false);
  });
});

// ------------------------------------------------------------------------------- remove

describe('a remove', () => {
  it('runs scripts/remove-workspace --no-revoke: the container and network go, the four volumes stay and are recorded', async () => {
    const w = await make();
    await made(w, 'ann');
    const id = w.hub.queue('remove', 'ann');
    expect(await done(w, id)).toMatchObject({ ok: true, code: null });
    const s = w.docker.read();
    expect(s.containers['board-ws-ann']).toBeUndefined();
    expect(s.networks['board-ws-ann']).toBeUndefined();
    expect(Object.keys(s.volumes).sort()).toEqual(['board-ws-ann-db', 'board-ws-ann-files', 'board-ws-ann-home', 'board-ws-ann-repo']);
    expect(w.docker.calls().some((c) => c.args[0] === 'exec')).toBe(false);
    expect(w.provisioner.state.deletions).toEqual([
      { handle: 'ann', job: id, removedAt: w.clock.now, deleteAt: w.clock.now + 7 * DAY_MS, volumes: ['repo', 'home', 'db', 'files'].map((v) => ({ name: `board-ws-ann-${v}`, createdAt: s.volumes[`board-ws-ann-${v}`]!.createdAt, label: 'board.provisioned', value: 'main' })) },
    ]);
    // Given again: nothing left to remove, the first deadline stays.
    const again = w.hub.queue('remove', 'ann');
    expect(await done(w, again)).toMatchObject({ ok: true });
    expect(w.provisioner.state.deletions).toHaveLength(1);
  });

  it('not_managed: a workspace made by hand is never removed, whatever the hub asks', async () => {
    const w = await make();
    w.docker.addHandMade('thea');
    w.docker.addContainer('board-ws-other', { labels: { 'board.workspace': 'other', 'board.provisioned': 'machine2' } });
    const before = w.docker.read();
    for (const handle of ['thea', 'other']) {
      const id = w.hub.queue('remove', handle);
      expect(await done(w, id)).toMatchObject({ ok: false, code: 'not_managed' });
    }
    expect(w.docker.read()).toEqual(before);
    expect(w.provisioner.state.deletions).toEqual([]);
  });

  it('an adopted workspace made by hand is removed, and its volumes that carry board.workspace are recorded; a create still leaves it alone', async () => {
    const w = await make();
    w.docker.addHandMade('thea');
    w.docker.addVolume('board-ws-thea-files');
    const container = w.docker.read().containers['board-ws-thea']!.id;
    expect((await w.provisioner.command({ command: 'adopt', arg: 'thea' })).ok).toBe(true);
    const c = w.hub.queue('create', 'thea');
    expect(await done(w, c)).toMatchObject({ ok: false, code: 'exists_unmanaged' });
    const id = w.hub.queue('remove', 'thea');
    expect(await done(w, id)).toMatchObject({ ok: true, message: expect.stringContaining('Left alone, without the label: board-ws-thea-files') });
    expect(w.docker.read().containers['board-ws-thea']).toBeUndefined();
    // The adoption ends with its workspace. The script ran without --managed (no
    // label to look at) and removed the adopted container by its id.
    expect(w.provisioner.state.adopted).toEqual([]);
    expect(w.docker.calls().filter((c) => c.args[0] === 'rm').map((c) => c.args.slice(-1))).toEqual([[container]]);
    expect(w.provisioner.state.deletions[0]!.volumes.map((v) => [v.name, v.label])).toEqual([
      ['board-ws-thea-repo', 'board.workspace'],
      ['board-ws-thea-home', 'board.workspace'],
      ['board-ws-thea-db', 'board.workspace'],
    ]);
  });
});

// ------------------------------------------------------------------------------- rules

describe('what holds for every job', () => {
  it('every program gets an environment built from scratch and the handle is the only argument from a job', async () => {
    process.env.PROVISION_SECRET_PROBE = 'must-not-leak';
    process.env.BOARD_WS_MEMORY = '99g';
    try {
      const w = await make();
      const id = w.hub.queue('create', 'ann');
      await done(w, id);
      const r = w.hub.queue('remove', 'ann');
      await done(w, r);
      const allowed = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'DOCKER_HOST', 'DOCKER_CONFIG', 'BOARD_HUB_CONTAINER', 'BOARD_WORKSPACE_IMAGE', 'BOARD_WS_MEMORY', 'BOARD_WS_CPUS', 'BOARD_WS_PIDS', 'BOARD_WS_ALLOWANCE', 'BOARD_WS_SUBNETS', 'BOARD_WS_SUBNET_SIZE', 'BOARD_WS_ROUTES_CHECKED'];
      for (const call of w.docker.calls()) {
        // bash adds a few of its own (PWD, SHLVL, _, OLDPWD); nothing of the provisioner's environment.
        // macOS gives every process __CF_USER_TEXT_ENCODING.
        const keys = Object.keys(call.env).filter((k) => !['PWD', 'SHLVL', '_', 'OLDPWD', '__CF_USER_TEXT_ENCODING'].includes(k));
        expect(keys.every((k) => allowed.includes(k)), keys.join(',')).toBe(true);
        expect(JSON.stringify(call.env)).not.toContain('must-not-leak');
        expect(call.args.join(' ')).not.toContain(id);
        expect(call.args.join(' ')).not.toContain(r);
      }
      expect(w.docker.read().containers).not.toHaveProperty('x');
      expect(w.docker.calls().find((c) => c.args[0] === 'run' && c.args.includes('--detach'))!.args).toContain('1536m');
    } finally {
      delete process.env.PROVISION_SECRET_PROBE;
      delete process.env.BOARD_WS_MEMORY;
    }
  });

  it('no docker run may pull an image', async () => {
    const w = await make();
    await made(w, 'ann');
    for (const run of runs(w)) expect(run.args.slice(0, run.args.indexOf(IMAGE))).toEqual(expect.arrayContaining(['--pull', 'never']));
  });

  it('at most two jobs at once, one per handle, and one create; the second place is for a removal', async () => {
    const w = await make();
    expect((await done(w, w.hub.queue('create', 'zed'))).ok).toBe(true);
    const gate = hold(w, 'board-ws-ann', 'board-ws-bob');
    const a = w.hub.queue('create', 'ann');
    const b = w.hub.queue('create', 'bob');
    const ra = w.hub.queue('remove', 'ann');
    const rz = w.hub.queue('remove', 'zed');
    await until('ann runs', () => gate.waiting('board-ws-ann'));
    // A removal of another handle takes the second place while ann's create runs.
    expect((await done(w, rz)).ok).toBe(true);
    // A job that waits for a place is not accepted yet: bob (one create at a time) and
    // ann's remove (one per handle).
    expect(steps(w, b)).toEqual([]);
    expect(steps(w, ra)).toEqual([]);
    gate.go('board-ws-ann');
    await done(w, a);
    // bob was first; ann's remove runs beside it.
    await until('bob runs', () => gate.waiting('board-ws-bob'));
    expect((await done(w, ra)).ok).toBe(true);
    gate.go('board-ws-bob');
    expect((await done(w, b)).ok).toBe(true);
  });

  it('a job given twice is safe: queued again after its end, it runs again with the new token and uses its objects again', async () => {
    const w = await make({ env: { PROVISION_CREATES_PER_DAY: '1' } });
    const id = w.hub.queue('create', 'ann');
    await done(w, id);
    const first = w.docker.read();
    w.hub.requeue(id);
    await w.hub.until('the second end', () => w.hub.events(id).filter((e) => e.done).length === 2, 40_000);
    const second = w.docker.read();
    expect(steps(w, id)).toEqual(['accepted', 'network', 'volumes', 'prepare', 'start', 'done:ok', 'accepted', 'network', 'volumes', 'prepare', 'start', 'done:ok']);
    expect(second.containers['board-ws-ann']!.id).not.toBe(first.containers['board-ws-ann']!.id);
    expect(second.volumes).toEqual(first.volumes);
    const tokens = w.hub.jobs.get(id)!.tokens;
    expect(runs(w).filter((r) => r.stdin !== undefined).map((r) => r.stdin)).toEqual(tokens.map((t) => `${t}\n`));
    // It counted once toward the day's limit.
    expect(w.provisioner.state.window.filter((e) => e.id === id)).toHaveLength(1);
  });

  it('a copy of a job the hub accepted is ignored, so that the token of a running script never changes', async () => {
    const w = await make();
    const gate = hold(w, 'board-ws-ann');
    const id = w.hub.queue('create', 'ann');
    await until('the run', () => gate.waiting('board-ws-ann'));
    // A reconnection writes no accepted job again (the stand-in keeps the hub's order), and a hub that broke
    // it would change nothing either.
    const n = w.hub.connections;
    w.hub.dropStreams();
    await w.hub.until('a new connection', () => w.hub.connections > n && w.provisioner.stream.connected);
    w.hub.writeAgain(id);
    await until('the copy to be ignored', () => w.log.has('job.copy-ignored').length > 0);
    gate.go('board-ws-ann');
    expect((await done(w, id)).ok).toBe(true);
    const tokens = w.hub.jobs.get(id)!.tokens;
    expect(tokens).toHaveLength(2);
    expect(runs(w).filter((r) => r.stdin !== undefined).map((r) => r.stdin)).toEqual([`${tokens[0]}\n`]);
    expect(w.hub.events(id).filter((e) => e.done)).toHaveLength(1);
  });

  it('creates and removals beyond the day\'s limits are held until the window allows them, or until released', async () => {
    const w = await make({ env: { PROVISION_CREATES_PER_DAY: '2', PROVISION_REMOVES_PER_DAY: '1' } });
    const start = w.clock.now;
    await made(w, 'ann');
    w.clock.now += 60_000;
    await made(w, 'bob');
    const c = w.hub.queue('create', 'cyd');
    await w.hub.until('cyd held', () => steps(w, c).includes('held:time'));
    expect(w.hub.events(c)).toEqual([{ held: true, until: new Date(start + DAY_MS).toISOString() }]);
    // Removals have their own count.
    const r1 = w.hub.queue('remove', 'ann');
    expect((await done(w, r1)).ok).toBe(true);
    const r2 = w.hub.queue('remove', 'bob');
    await w.hub.until('bob\'s removal held', () => steps(w, r2).includes('held:time'));
    // Not before the window opens.
    w.clock.now = start + DAY_MS - 1;
    await w.provisioner.tick();
    expect(steps(w, c)).toEqual(['held:time']);
    w.clock.now = start + DAY_MS + 1;
    await w.provisioner.tick();
    expect(await done(w, c)).toMatchObject({ ok: true });
    // Held before it is accepted, never after.
    expect(steps(w, c)).toEqual(['held:time', 'accepted', 'network', 'volumes', 'prepare', 'start', 'done:ok']);
    // The administrator releases the removal now.
    expect(steps(w, r2)).toEqual(['held:time']);
    expect((await w.provisioner.command({ command: 'release', arg: r2 })).ok).toBe(true);
    expect((await done(w, r2)).ok).toBe(true);
  });

  it('inventory counts workspaces made by hand, says which are managed, and names the pending deletions', async () => {
    const w = await make();
    w.docker.addHandMade('thea', { memory: 1024 ** 3 });
    w.docker.addHandMade('maxi', { memory: 1024 ** 3 });
    await w.provisioner.command({ command: 'adopt', arg: 'maxi' });
    await made(w, 'ann');
    await made(w, 'bob');
    const r = w.hub.queue('remove', 'bob');
    await done(w, r);
    const inv = await w.provisioner.inventory();
    expect(inv).toEqual({
      machine: 'main',
      workspaces: expect.arrayContaining([
        { handle: 'thea', running: true, managed: false, memory: 1024 ** 3, deleteAt: null },
        { handle: 'maxi', running: true, managed: true, memory: 1024 ** 3, deleteAt: null },
        { handle: 'ann', running: true, managed: true, memory: 1536 * 1024 ** 2, deleteAt: null },
        { handle: 'bob', running: false, managed: true, memory: 0, deleteAt: new Date(w.clock.now + 7 * DAY_MS).toISOString() },
      ]),
      capacity: { maxWorkspaces: 8, workspaces: 3, memoryBudget: 12 * 1024 ** 3, memoryCommitted: 2 * 1024 ** 3 + 1536 * 1024 ** 2 },
    });
    expect((inv.workspaces as unknown[]).length).toBe(4);
  });

  it('the log names every job with handle, type, steps and outcome, and never a token', async () => {
    const w = await make();
    const id = w.hub.queue('create', 'ann');
    await done(w, id);
    w.docker.addHandMade('thea');
    const bad = w.hub.queue('remove', 'thea');
    await done(w, bad);
    const text = w.log.text();
    for (const event of ['job.received', 'job.started', 'job.step', 'job.done']) expect(w.log.has(event).some((l) => l.includes(`id=${id}`) && l.includes('handle=ann') && l.includes('type=create'))).toBe(true);
    expect(w.log.has('job.step').map((l) => /step=(\w+)/.exec(l)![1])).toEqual(['network', 'volumes', 'prepare', 'start']);
    expect(w.log.has('job.done').find((l) => l.includes(bad))).toMatch(/ok=false code=not_managed/);
    for (const t of w.hub.jobs.get(id)!.tokens) expect(text).not.toContain(t.slice(3));
    expect(text).not.toContain(fs.readFileSync(w.tokenFile, 'utf8').trim().slice(3));
  });
});

// ------------------------------------------------------------------------------- grace period

describe('the deletion of volumes after the grace period', () => {
  async function removed(w: World, handle = 'ann') {
    await made(w, handle);
    const r = w.hub.queue('remove', handle);
    await done(w, r);
  }

  it('deletes exactly the four volumes recorded, and only once the grace is over', async () => {
    const w = await make();
    await removed(w);
    await made(w, 'bob');
    w.docker.addVolume('board-ws-ann-extra', { 'board.workspace': 'ann', 'board.provisioned': 'main' });
    w.docker.addVolume('board-ws-ann-repo-copy', { 'board.workspace': 'ann', 'board.provisioned': 'main' });
    w.clock.now += 7 * DAY_MS - 1000;
    await w.provisioner.tick();
    expect(w.docker.read().deletedVolumes).toBeUndefined();
    w.clock.now += 1000;
    await w.provisioner.tick();
    const s = w.docker.read();
    expect(s.deletedVolumes?.sort()).toEqual(['board-ws-ann-db', 'board-ws-ann-files', 'board-ws-ann-home', 'board-ws-ann-repo']);
    expect(Object.keys(s.volumes).sort()).toEqual(['board-ws-ann-extra', 'board-ws-ann-repo-copy', 'board-ws-bob-db', 'board-ws-bob-files', 'board-ws-bob-home', 'board-ws-bob-repo']);
    expect(w.provisioner.state.deletions).toEqual([]);
    expect(w.log.has('volumes.deleted')).toHaveLength(4);
  });

  it('keeps a volume that lost its label or was made again under its name', async () => {
    const w = await make();
    await removed(w);
    w.docker.update((s) => {
      delete s.volumes['board-ws-ann-home']!.labels['board.provisioned'];
      s.volumes['board-ws-ann-db']!.createdAt = '2030-01-01T00:00:00Z';
    });
    w.clock.now += 8 * DAY_MS;
    await w.provisioner.tick();
    expect(w.docker.read().deletedVolumes?.sort()).toEqual(['board-ws-ann-files', 'board-ws-ann-repo']);
    expect(w.log.has('volumes.kept').map((l) => /reason="([^"]+)"/.exec(l)![1])).toEqual(['it no longer carries board.provisioned=main', 'a volume of this name was made again after the workspace was removed']);
  });

  it('never while a workspace of that handle exists again; a create of the handle is refused until keep cancels the deletion, and then uses the volumes', async () => {
    const w = await make();
    await removed(w, 'ann');
    w.docker.addContainer('board-ws-ann', { labels: { 'board.workspace': 'ann' } });
    w.clock.now += 8 * DAY_MS;
    await w.provisioner.tick();
    expect(w.docker.read().deletedVolumes).toBeUndefined();
    expect(w.provisioner.state.deletions).toEqual([]);

    await removed(w, 'bob');
    const volumes = w.docker.read().volumes;
    const scripts = runs(w).length;
    const refused = w.hub.queue('create', 'bob');
    expect(await done(w, refused)).toMatchObject({ ok: false, code: 'exists_unmanaged', message: expect.stringContaining('board-provisioner keep bob') });
    expect(runs(w)).toHaveLength(scripts);
    expect(w.provisioner.state.deletions.map((d) => d.handle)).toEqual(['bob']);
    expect(w.docker.read().containers['board-ws-bob']).toBeUndefined();
    expect((await w.provisioner.command({ command: 'keep', arg: 'bob' })).ok).toBe(true);
    const c = w.hub.queue('create', 'bob');
    expect(await done(w, c)).toMatchObject({ ok: true });
    expect(w.provisioner.state.deletions).toEqual([]);
    expect(Object.fromEntries(Object.entries(w.docker.read().volumes).filter(([n]) => n.startsWith('board-ws-bob')))).toEqual(Object.fromEntries(Object.entries(volumes).filter(([n]) => n.startsWith('board-ws-bob'))));

    await removed(w, 'cyd');
    expect((await w.provisioner.command({ command: 'keep', arg: 'cyd' })).ok).toBe(true);
    w.clock.now += 8 * DAY_MS;
    await w.provisioner.tick();
    expect(w.docker.read().deletedVolumes).toBeUndefined();
  });
});

// ------------------------------------------------------------------------------- commands

describe('the commands', () => {
  const cli = (w: World, ...words: string[]) => cliWith({ PATH: process.env.PATH, PROVISION_STATE_DIR: w.stateDir }, ...words);
  function cliWith(env: NodeJS.ProcessEnv, ...words: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(PROVISIONER_DIR, 'src', 'main.ts'), ...words], {
        env,
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c));
      child.stderr.on('data', (c) => (stderr += c));
      child.on('close', (code) => resolve({ code, stdout, stderr }));
    });
  }

  it('hub-admin asks the hub over its socket, and ends as the command did there', async () => {
    const dir = tmpDir('bp-ask-');
    const env = { PATH: process.env.PATH, PROVISION_SOCKET: path.join(dir, 'hub.sock'), PROVISION_TOKEN_FILE: path.join(dir, 'token'), PROVISION_STATE_DIR: dir };
    fs.writeFileSync(env.PROVISION_TOKEN_FILE, `bp_${'k'.repeat(43)}\n`, { mode: 0o400 });
    const asked: unknown[] = [];
    let answer = { status: 200, body: JSON.stringify({ code: 3, out: ['ann asleep'], err: ['a word of warning'] }) };
    const hub = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        asked.push([req.method, req.url, req.headers.authorization, JSON.parse(body)]);
        res.writeHead(answer.status).end(answer.body);
      });
    });
    const ask = () => cliWith(env, 'hub-admin', 'busy', 'ann');
    expect(await ask()).toMatchObject({ code: 1, stdout: '' });
    await new Promise<void>((resolve) => hub.listen(env.PROVISION_SOCKET, resolve));
    try {
      expect(await ask()).toEqual({ code: 3, stdout: 'ann asleep\n', stderr: 'a word of warning\n' });
      expect(asked).toEqual([['POST', '/api/provisioner/admin', `Bearer bp_${'k'.repeat(43)}`, { args: ['busy', 'ann'] }]]);
      // A hub that does not know the question, and an answer of another form: said, never taken for a yes.
      for (answer of [{ status: 404, body: '{}' }, { status: 200, body: '{"code":0}' }]) {
        const r = await ask();
        expect(r.code).toBe(1);
        expect(r.stderr).toContain('the hub gave no answer to this');
      }
    } finally {
      hub.close();
    }
  });

  it('status, through docker exec\'s way: a request file the running provisioner answers', async () => {
    const w = await make();
    w.docker.addHandMade('thea');
    await made(w, 'ann');
    const r = await cli(w, 'status');
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('Machine main: connected to the hub since');
    expect(r.stdout).toContain('In the last 24 hours: 1 of 10 creates, 0 of 2 removals counted toward the day\'s limits');
    expect(r.stdout).toMatch(/thea\s+running\s+made by hand/);
    expect(r.stdout).toMatch(/ann\s+running\s+managed/);
    expect(fs.readdirSync(path.join(w.stateDir, 'commands'))).toEqual([]);
    const usage = await cli(w, 'adopt', '../etc');
    expect(usage.code).toBe(2);
    expect((await cli(w, 'nonsense')).code).toBe(2);
  });

  it('pause holds what arrives and what waits; resume lets it go on', async () => {
    const w = await make();
    expect((await cli(w, 'pause')).code).toBe(0);
    const id = w.hub.queue('create', 'ann');
    await w.hub.until('held by the pause', () => steps(w, id).includes('held:null'));
    expect(runs(w)).toEqual([]);
    expect(w.provisioner.state.paused).toBe(true);
    expect((await cli(w, 'resume')).code).toBe(0);
    expect((await done(w, id)).ok).toBe(true);
    expect(steps(w, id)).toEqual(['held:null', 'accepted', 'network', 'volumes', 'prepare', 'start', 'done:ok']);
  });

  it('cancel ends a waiting or held job without running it, and refuses a running one', async () => {
    const w = await make({ env: { PROVISION_CREATES_PER_DAY: '1' } });
    const gate = hold(w, 'board-ws-ann');
    const a = w.hub.queue('create', 'ann');
    await until('ann runs', () => gate.waiting('board-ws-ann'));
    const b = w.hub.queue('create', 'bob');
    await w.hub.until('bob held', () => steps(w, b).includes('held:time'));
    const refused = await cli(w, 'cancel', a);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('runs now and cannot be cancelled');
    const ok = await cli(w, 'cancel', b);
    expect(ok.code, ok.stderr).toBe(0);
    expect(await done(w, b)).toMatchObject({ ok: false, code: 'busy', message: expect.stringContaining('Cancelled on the server') });
    gate.go('board-ws-ann');
    expect((await done(w, a)).ok).toBe(true);
    expect(runs(w).some((r) => r.args.includes('board-ws-bob'))).toBe(false);
  });

  it('adopt and release-ownership change what a remove may touch', async () => {
    const w = await make({ env: { PROVISION_REMOVES_PER_DAY: '10' } });
    w.docker.addHandMade('thea');
    expect((await cli(w, 'adopt', 'nobody')).code).toBe(1);
    expect((await cli(w, 'adopt', 'thea')).code).toBe(0);
    expect((await cli(w, 'release-ownership', 'thea')).code).toBe(0);
    const r = w.hub.queue('remove', 'thea');
    expect(await done(w, r)).toMatchObject({ code: 'not_managed' });
    // One this provisioner made, released: it counts as made by hand until adopted again.
    await made(w, 'ann');
    expect((await cli(w, 'release-ownership', 'ann')).code).toBe(0);
    const r2 = w.hub.queue('remove', 'ann');
    expect(await done(w, r2)).toMatchObject({ code: 'not_managed' });
    expect((await cli(w, 'adopt', 'ann')).code).toBe(0);
    const r3 = w.hub.queue('remove', 'ann');
    expect((await done(w, r3)).ok).toBe(true);
  });

  it('without a running provisioner, status says so and shows the stored state', async () => {
    const w = await make();
    await w.provisioner.command({ command: 'pause', arg: null });
    await w.provisioner.stop(1000);
    const r = await cli(w, 'status');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('does not answer');
    expect(r.stdout).toContain('It was paused');
    w.provisioner = w.restart();
  }, 60_000);
});

// ------------------------------------------------------------------------------- restart and reconnect

describe('nothing of a job runs before the hub accepted it', () => {
  const eventsPosted = (w: World, id: string) => w.hub.requests.filter((r) => r.path === `/api/provisioner/jobs/${id}/events`).length;

  it('the script starts only after the hub answered accepted with 200; accepted names the token of a create, and of a remove none', async () => {
    const w = await make();
    w.hub.holdAccepted();
    const id = w.hub.queue('create', 'ann');
    await w.hub.until('accepted on its way', () => eventsPosted(w, id) > 0);
    await sleep(800);
    expect(runs(w)).toEqual([]);
    expect(w.hub.events(id)).toEqual([]);
    w.hub.releaseAccepted();
    expect((await done(w, id)).ok).toBe(true);
    expect(w.hub.events(id)[0]).toEqual({ step: 'accepted', token: hash16(w.hub.jobs.get(id)!.tokens[0]!) });
    const r = w.hub.queue('remove', 'ann');
    await done(w, r);
    expect(w.hub.events(r)[0]).toEqual({ step: 'accepted' });
  });

  it('a newer copy replaces one that is not accepted yet, and the script gets the newer token', async () => {
    const w = await make();
    w.hub.holdAccepted();
    const id = w.hub.queue('create', 'ann');
    await w.hub.until('accepted on its way', () => eventsPosted(w, id) > 0);
    // The connection breaks: the job is still sent, so the hub writes it again, with a new token.
    const n = w.hub.connections;
    w.hub.dropStreams();
    await w.hub.until('the copy', () => w.hub.connections > n && w.hub.jobs.get(id)!.tokens.length === 2);
    await until('the copy taken', () => w.log.has('job.received').some((l) => l.includes('again=true')));
    w.hub.releaseAccepted();
    expect((await done(w, id)).ok).toBe(true);
    const [older, newer] = w.hub.jobs.get(id)!.tokens;
    expect(steps(w, id).slice(0, 2)).toEqual(['refused:stale_token', 'accepted']);
    expect(w.hub.events(id)[1]).toEqual({ step: 'accepted', token: hash16(newer!) });
    expect(runs(w).filter((r) => r.stdin !== undefined).map((r) => r.stdin)).toEqual([`${newer}\n`]);
    expect(JSON.stringify(w.docker.calls())).not.toContain(older!);
  });

  it('a newer copy replaces a held one, its token included', async () => {
    const w = await make({ env: { PROVISION_CREATES_PER_DAY: '1' } });
    await made(w, 'ann');
    const b = w.hub.queue('create', 'bob');
    await w.hub.until('bob held', () => steps(w, b).includes('held:time'));
    const n = w.hub.connections;
    w.hub.dropStreams();
    await w.hub.until('bob written again', () => w.hub.connections > n && w.hub.jobs.get(b)!.tokens.length === 2);
    await w.hub.until('told held again', () => steps(w, b).filter((x) => x === 'held:time').length >= 2);
    expect((await w.provisioner.command({ command: 'release', arg: b })).ok).toBe(true);
    expect((await done(w, b)).ok).toBe(true);
    const [first, second] = w.hub.jobs.get(b)!.tokens;
    expect(runs(w).filter((r) => r.args.includes('board-prep-bob')).map((r) => r.stdin)).toEqual([`${second}\n`]);
    expect(JSON.stringify(w.docker.calls())).not.toContain(first!);
    expect(steps(w, b).filter((x) => x.startsWith('held')).length).toBeGreaterThanOrEqual(2);
    expect(steps(w, b).indexOf('accepted')).toBeGreaterThan(steps(w, b).lastIndexOf('held:time'));
  });

  it('409 stale_token starts nothing; it waits for the newer copy and runs with that one', async () => {
    const w = await make();
    w.hub.holdAccepted();
    const id = w.hub.queue('create', 'ann');
    await w.hub.until('accepted on its way', () => eventsPosted(w, id) > 0);
    // The hub has made a new token, and the copy that carried it was lost.
    w.hub.rotate(id);
    w.hub.releaseAccepted();
    await until('stale', () => w.log.has('job.stale-token').length > 0);
    await sleep(800);
    expect(runs(w)).toEqual([]);
    expect(steps(w, id)).toEqual(['refused:stale_token']);
    // The job is still sent: the hub writes it again, as at the next connection.
    w.hub.writeAgain(id);
    expect((await done(w, id)).ok).toBe(true);
    const tokens = w.hub.jobs.get(id)!.tokens;
    expect(runs(w).filter((r) => r.stdin !== undefined).map((r) => r.stdin)).toEqual([`${tokens[tokens.length - 1]}\n`]);
    expect(steps(w, id)).toEqual(['refused:stale_token', 'accepted', 'network', 'volumes', 'prepare', 'start', 'done:ok']);
  });
});

describe('a job that waits long for its newer copy', () => {
  it('gets one by a new connection, since the hub writes a job that went back to queued only then', async () => {
    const w = await make();
    w.hub.holdAccepted();
    const id = w.hub.queue('create', 'ann');
    await w.hub.until('accepted on its way', () => w.hub.requests.some((r) => r.path === `/api/provisioner/jobs/${id}/events`));
    w.hub.rotate(id);
    w.hub.releaseAccepted();
    await until('stale', () => w.log.has('job.stale-token').length > 0);
    const n = w.hub.connections;
    await w.provisioner.tick();
    expect(w.hub.connections).toBe(n);
    w.clock.now += 3 * 60_000;
    await w.provisioner.tick();
    await w.hub.until('a new connection', () => w.hub.connections > n);
    expect((await done(w, id)).ok).toBe(true);
    expect(w.log.has('hub.reconnect')).toHaveLength(1);
  });
});

describe('a job interrupted by a restart', () => {
  it('is reported once at the next connection as interrupted, with its id and handle kept without the token, and runs again only with a new copy', async () => {
    const w = await make();
    const gate = hold(w, 'board-ws-ann');
    const id = w.hub.queue('create', 'ann');
    await until('the run', () => gate.waiting('board-ws-ann'));
    await w.provisioner.stop(200);
    const text = fs.readFileSync(path.join(w.stateDir, 'state.json'), 'utf8');
    expect(JSON.parse(text).accepted).toEqual([{ id, type: 'create', handle: 'ann', since: expect.any(Number), outcome: null }]);
    for (const t of w.hub.jobs.get(id)!.tokens) expect(text).not.toContain(t.slice(3));
    // What the job had begun ends without the provisioner here (in the container it would be gone with it).
    gate.go('board-ws-ann');
    await until('the begun run to end', () => w.docker.read().containers['board-ws-ann']);
    await sleep(500);
    const before = runs(w).length;
    const p = w.restart();
    expect(await done(w, id)).toEqual({ done: true, ok: false, code: 'docker_error', message: 'interrupted by a restart', image: IMAGE });
    await sleep(800);
    expect(w.hub.events(id).filter((e) => e.done)).toHaveLength(1);
    expect(runs(w).length).toBe(before);
    expect(p.state.accepted).toEqual([]);
    // The hub tries again: its new copy runs, and uses what was made.
    w.hub.requeue(id);
    await w.hub.until('the second end', () => w.hub.events(id).filter((e) => e.done && !e.refused).length === 2, 40_000);
    expect(w.hub.events(id).filter((e) => e.done).pop()).toMatchObject({ ok: true });
    const tokens = w.hub.jobs.get(id)!.tokens;
    expect(runs(w).filter((r) => r.stdin !== undefined).map((r) => r.stdin)).toEqual(tokens.map((t) => `${t}\n`));
  });

  it('a job that ended while the hub could not hear of it is reported with its own outcome after a restart', async () => {
    const w = await make();
    const gate = hold(w, 'board-ws-ann');
    const id = w.hub.queue('create', 'ann');
    await until('the run', () => gate.waiting('board-ws-ann'));
    w.hub.refuseReports = 503;
    gate.go('board-ws-ann');
    await until('the end here', () => w.log.has('job.done').length > 0);
    await w.provisioner.stop(1000);
    expect(JSON.parse(fs.readFileSync(path.join(w.stateDir, 'state.json'), 'utf8')).accepted).toEqual([
      { id, type: 'create', handle: 'ann', since: expect.any(Number), outcome: { ok: true, code: null, message: expect.stringContaining('board-ws-ann'), image: IMAGE_ID } },
    ]);
    w.hub.refuseReports = null;
    const p = w.restart();
    expect(await done(w, id)).toMatchObject({ ok: true, code: null, image: IMAGE_ID });
    await until('nothing left to tell', () => p.state.accepted.length === 0);
    expect(runs(w).filter((r) => r.args.includes('--detach'))).toHaveLength(1);
  });
});

describe('the state across a restart', () => {
  it('keeps held jobs without their token, the day\'s counts, pending deletions, adoptions and the pause', async () => {
    const w = await make({ env: { PROVISION_CREATES_PER_DAY: '1' } });
    w.docker.addHandMade('thea');
    await w.provisioner.command({ command: 'adopt', arg: 'thea' });
    await made(w, 'ann');
    const r = w.hub.queue('remove', 'ann');
    await done(w, r);
    const b = w.hub.queue('create', 'bob');
    await w.hub.until('bob held', () => steps(w, b).includes('held:time'));
    await w.provisioner.stop(5000);
    const text = fs.readFileSync(path.join(w.stateDir, 'state.json'), 'utf8');
    for (const t of w.hub.jobs.get(b)!.tokens) expect(text).not.toContain(t.slice(3));
    const stored = JSON.parse(text);
    expect(stored.held).toEqual([{ id: b, type: 'create', handle: 'bob', since: expect.any(Number), reason: 'window' }]);
    expect(stored.adopted).toEqual([{ handle: 'thea', container: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    expect(stored.deletions.map((d: { handle: string }) => d.handle)).toEqual(['ann']);

    const before = w.hub.connections;
    const p = w.restart();
    await until('connected again', () => p.stream.connected && w.hub.connections > before);
    // The hub wrote bob again with a new token: still held, the counts say so.
    await w.hub.until('held again', () => steps(w, b).filter((s) => s === 'held:time').length >= 2);
    expect(p.state.window.filter((e) => e.type === 'create')).toHaveLength(1);
    // Released: it runs with the token the hub wrote last.
    expect((await p.command({ command: 'release', arg: b })).ok).toBe(true);
    expect((await done(w, b)).ok).toBe(true);
    const tokens = w.hub.jobs.get(b)!.tokens;
    expect(runs(w).filter((x) => x.args.includes('board-prep-bob')).map((x) => x.stdin)).toEqual([`${tokens[tokens.length - 1]}\n`]);
    const c = w.hub.queue('remove', 'thea');
    expect((await done(w, c)).ok).toBe(true);
  });

  it('a held job the hub no longer has is forgotten at the next connection', async () => {
    const w = await make({ env: { PROVISION_CREATES_PER_DAY: '0' } });
    const id = w.hub.queue('create', 'ann');
    await w.hub.until('held', () => steps(w, id).includes('held:null'));
    w.hub.end(id);
    w.hub.dropStreams();
    await until('forgotten', () => w.log.has('job.forgotten').length > 0);
    expect(w.provisioner.state.held).toEqual([]);
  });

  it('refuses to start with a state file it did not write', async () => {
    const w = await make({ start: false });
    fs.writeFileSync(path.join(w.stateDir, 'state.json'), '{"version":1,"paused":"yes"}');
    expect(() => w.restart()).toThrow(/Move it away/);
    fs.rmSync(path.join(w.stateDir, 'state.json'));
    w.restart();
  });
});

describe('the connection to the hub', () => {
  it('connects again with backoff when the hub drops it, and sends its inventory at every connection', async () => {
    const w = await make();
    await w.hub.until('the first inventory', () => w.hub.inventories.length >= 1);
    for (let i = 0; i < 3; i++) {
      const n = w.hub.connections;
      w.hub.dropStreams();
      await w.hub.until('a new connection', () => w.hub.connections > n && w.provisioner.stream.connected);
    }
    await w.hub.until('an inventory per connection', () => w.hub.inventories.length >= 4);
    expect(w.log.has('hub.disconnected').length).toBeGreaterThanOrEqual(3);
    const id = w.hub.queue('create', 'ann');
    expect((await done(w, id)).ok).toBe(true);
  });

  it('waits for a hub that is not there yet, and for a token the hub accepts', async () => {
    const w = await make({ hub: false });
    await sleep(500);
    expect(w.log.has('hub.connect-failed').length).toBeGreaterThan(0);
    w.hub.token = 'bp_' + 'q'.repeat(43);
    await w.hub.listen();
    await until('refused for its token', () => w.log.has('hub.token-refused').length > 0);
    expect(w.provisioner.stream.connected).toBe(false);
    // A new token in the file is read at the next connection, without a restart.
    fs.chmodSync(w.tokenFile, 0o600);
    fs.writeFileSync(w.tokenFile, `${w.hub.token}\n`);
    await until('connected', () => w.provisioner.stream.connected);
    const id = w.hub.queue('remove', 'ann');
    expect((await done(w, id)).ok).toBe(true);
  });

  it('keeps its reports while the hub cannot take them; without the answer to accepted nothing starts', async () => {
    const w = await make();
    w.hub.refuseReports = 503;
    const id = w.hub.queue('create', 'ann');
    await until('the first try of accepted', () => w.log.has('report.failed').length > 0);
    await sleep(500);
    expect(runs(w)).toEqual([]);
    w.hub.refuseReports = null;
    await done(w, id, 20_000);
    expect(steps(w, id)).toEqual(['accepted', 'network', 'volumes', 'prepare', 'start', 'done:ok']);
  });
});

describe('the word of scripts/start-provisioner on the host\'s routes', () => {
  it('the provisioner hands the word through: its create reads no route; without the word, where none can be read, its create is refused', async () => {
    // As scripts/start-provisioner starts it: in a container whose scripts cannot read the host's routes.
    const w = await world({ dockerHost: 'tcp://docker.example:2376', env: { PROVISION_ROUTES_CHECKED: '10.84.0.0/16' } });
    worlds.push(w);
    w.docker.update((s) => (s.hostRoutes = ['10.84.0.0/16 dev tun0']));
    const id = w.hub.queue('create', 'ann');
    const end = await w.hub.until('the end', () => w.hub.done(id), 40_000);
    expect(end).toMatchObject({ ok: true });
    expect(w.docker.ipCalls()).toEqual([]);
    expect(w.docker.calls().filter((c) => c.args.includes('host'))).toEqual([]);
    expect(w.docker.read().networks['board-ws-ann']!.subnet).toBe('10.84.0.0/28');
    // Started some other way, without the word: the create is refused, and says how to start it.
    const v = await world({ dockerHost: 'tcp://docker.example:2376' });
    worlds.push(v);
    const other = v.hub.queue('create', 'ann');
    const refused = await v.hub.until('the end', () => v.hub.done(other), 40_000);
    expect(refused).toMatchObject({ ok: false, code: 'docker_error' });
    expect(String(refused.message)).toContain('start the provisioner with');
    expect(v.docker.read().networks['board-ws-ann']).toBeUndefined();
    expect(v.docker.read().containers['board-ws-ann']).toBeUndefined();
  });
});

describe('board-provisioner store-token', () => {
  it('writes the token, mode 0400, under a name of its own, also where a run killed half-way left its temporary file', () => {
    const dir = tmpDir('bp-tok-');
    const file = path.join(dir, 'provisioner-token');
    // As a run killed between its write and its rename leaves it; in a short-lived container its pid is 1.
    fs.writeFileSync(path.join(dir, '.provisioner-token.1'), 'half', { mode: 0o400 });
    const token = `bp_${'k'.repeat(43)}`;
    const store = () => spawnSync(process.execPath, [path.join(PROVISIONER_DIR, 'src', 'main.ts'), 'store-token'], { encoding: 'utf8', input: `${token}\n`, env: { PATH: process.env.PATH, PROVISION_TOKEN_FILE: file } });
    const r = store();
    expect(r.status, r.stderr).toBe(0);
    expect(fs.readFileSync(file, 'utf8')).toBe(`${token}\n`);
    expect(fs.statSync(file).mode & 0o777).toBe(0o400);
    expect(fs.readdirSync(dir)).toEqual(['provisioner-token']);
    expect(r.stdout + r.stderr).not.toContain(token.slice(3));
    // Again over the token that is there: replaced.
    expect(store().status).toBe(0);
    expect(fs.readdirSync(dir)).toEqual(['provisioner-token']);
  });
});
