// Workspace networks and updates on a real Docker: 40 workspace networks made by the scripts' own
// function on a machine with Docker's default address pools (which hold about 31 networks), each
// with its block of the range; a workspace made and recreated (same network, its runner connected
// again); and two workspaces updated to a second image by scripts/update-workspaces, one of them
// busy for a while. No real agent runs: the workspaces' runners talk to a stand-in hub
// (stand-in-workspace-hub.ts) in a container of the workspace image, which the scripts attach to
// every workspace network as `hub`, and whose stand-in admin CLI answers them. Opt-in, because it
// builds an image and starts containers:
//
//   BOARD_CONTAINER_TEST=1 pnpm --filter @tilee/provisioner exec vitest run test/workspaces-docker.test.ts
//
// Every Docker object it makes is named board-up-<pid>-... or, for the workspaces, board-ws-up-<pid>-...
// (board-prep-up-<pid>-...), and all of them are removed at the end; it touches nothing else.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT, tmpDir, until } from './helpers.ts';

const ON = process.env.BOARD_CONTAINER_TEST === '1';
const P = `board-up-${process.pid}`;
const IMAGE = `${P}-workspace`;
const SECOND = `${P}-workspace-2`;
const HUB = `${P}-hub`;
const HUB_NET = `${P}-hub-net`;
const RANGE = '10.84.0.0/16';
const made = { containers: new Set<string>(), volumes: new Set<string>(), networks: new Set<string>(), images: new Set<string>() };

function docker(args: string[], opts: { input?: string; timeoutMs?: number } = {}) {
  const r = spawnSync('docker', args, { encoding: 'utf8', input: opts.input, maxBuffer: 64 * 1024 * 1024, timeout: opts.timeoutMs ?? 120_000, killSignal: 'SIGKILL' });
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}
function must(args: string[], opts: { input?: string; timeoutMs?: number } = {}): string {
  const r = docker(args, opts);
  if (r.code !== 0) throw new Error(`docker ${args.slice(0, 5).join(' ')} failed (${r.code}): ${(r.stderr || r.stdout).slice(-2000)}`);
  return r.stdout;
}
const inspect = (what: string, name: string) => JSON.parse(must([what, 'inspect', name]))[0];

/** [first, last] of an IPv4 subnet, as numbers. */
function span(cidr: string): [number, number] {
  const [address, prefix] = cidr.split('/');
  const start = address!.split('.').reduce((n, p) => n * 256 + Number(p), 0);
  const size = 2 ** (32 - Number(prefix));
  return [start, start + size - 1];
}
const subnetOf = (network: string): string => (inspect('network', network).IPAM.Config as Array<{ Subnet: string }>).map((c) => c.Subnet).find((s) => s.includes('.'))!;

/** The environment the scripts get: this test's hub and image. */
const ENV = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '/tmp', LANG: 'C', BOARD_HUB_CONTAINER: HUB, BOARD_WORKSPACE_IMAGE: IMAGE };
function script(name: string, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync(path.join(ROOT, 'scripts', name), args, { encoding: 'utf8', env: { ...ENV, ...env }, timeout: 10 * 60_000, input: '' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
/** A script that runs while the test acts; `out()` is what it has printed so far. */
function scriptAsync(name: string, args: string[], env: Record<string, string> = {}) {
  let out = '';
  const child = spawn(path.join(ROOT, 'scripts', name), args, { env: { ...ENV, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (c) => (out += c));
  child.stderr.on('data', (c) => (out += c));
  const done = new Promise<{ code: number | null; out: string }>((resolve) => child.on('close', (code) => resolve({ code, out })));
  return { done, out: () => out };
}

let control = '';
/**
 * A request to the stand-in hub's control port. Each of them may be sent twice (they read or set a
 * value), and is, once, when the connection fails: a kept-alive connection the server closes at the
 * moment it is used again ends in "other side closed", as one run here showed.
 */
async function ask(method: string, route: string, body?: unknown): Promise<any> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(control + route, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      if (!res.ok) throw new Error(`${method} ${route}: ${res.status}`);
      return await res.json();
    } catch (error) {
      if (attempt >= 3 || !(error instanceof TypeError)) throw error;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}
const state = (handle: string) => ask('GET', `/control/state/${handle}`) as Promise<{ online: boolean; connections: number; agentReports: number }>;

function workspaceObjects(handle: string) {
  made.containers.add(`board-ws-${handle}`);
  made.containers.add(`board-prep-${handle}`);
  made.networks.add(`board-ws-${handle}`);
  for (const v of ['repo', 'home', 'db', 'files']) made.volumes.add(`board-ws-${handle}-${v}`);
}

/**
 * The scripts' own function (scripts/lib.sh, make_workspace_network), as scripts/add-workspace calls
 * it, in `makers` processes at once, each making its share of `count` networks one after another and
 * stopping at its first failure. The networks are board-ws-up-<pid>-<tag><n>.
 */
async function makeNetworks(tag: string, makers: number, count: number, env: Record<string, string> = {}) {
  const names = Array.from({ length: count }, (_, i) => `board-ws-up-${process.pid}-${tag}${String(i).padStart(2, '0')}`);
  for (const n of names) made.networks.add(n);
  const runs = await Promise.all(
    Array.from({ length: makers }, (_, m) =>
      new Promise<{ code: number | null; out: string; mine: string[] }>((resolve) => {
        const mine = names.filter((_, i) => i % makers === m);
        const child = spawn('/bin/bash', ['-c', 'set -euo pipefail; source "$0"; for n in "$@"; do make_workspace_network "$n" --label "board.test=$BOARD_TEST" >/dev/null; done', path.join(ROOT, 'scripts', 'lib.sh'), ...mine], { env: { ...ENV, BOARD_TEST: P, ...env } });
        let out = '';
        child.stdout.on('data', (c) => (out += c));
        child.stderr.on('data', (c) => (out += c));
        child.on('close', (code) => resolve({ code, out, mine }));
      }),
    ),
  );
  const existing = names.filter((n) => docker(['network', 'inspect', n]).code === 0);
  return { names, runs, existing };
}

/** Every network of these names gone again. */
function removeNetworks(names: string[]) {
  for (const n of names) docker(['network', 'rm', n]);
  for (const n of names) expect(docker(['network', 'inspect', n]).code, n).not.toBe(0);
}

/** That the subnets of these networks are blocks of /28 inside `range`, no two overlapping. */
function ownBlocks(networks: string[], range: string) {
  const [lo, hi] = span(range);
  const subnets = networks.map(subnetOf);
  for (const s of subnets) {
    expect(s).toMatch(/\/28$/);
    const [first, last] = span(s);
    expect(first >= lo && last <= hi, s).toBe(true);
  }
  const sorted = subnets.map(span).sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < sorted.length; i++) expect(sorted[i]![0]).toBeGreaterThan(sorted[i - 1]![1]);
  return subnets;
}

// Makers at once on a machine with Docker's default pools. No image is
// needed: these run alone, ten times in a row, so that makers that collide show.
describe.skipIf(!ON)('workspace networks made at once on a real Docker', () => {
  afterAll(() => {
    for (const n of made.networks) docker(['network', 'rm', n]);
  }, 10 * 60_000);

  it('40 workspace networks, four makers at once, each with its own block of the range, then removed', async () => {
    const { names, runs, existing } = await makeNetworks('n', 4, 40);
    for (const r of runs) expect(r.code, r.out).toBe(0);
    expect(existing).toEqual(names);
    ownBlocks(names, RANGE);
    for (const n of names) expect(inspect('network', n).Labels).toMatchObject({ 'board.test': P });
    // Docker's own pools are untouched by them: a network without a subnet still gets one there.
    const plain = `${P}-plain`;
    made.networks.add(plain);
    must(['network', 'create', plain]);
    const [plainFirst] = span(subnetOf(plain));
    expect(plainFirst < span(RANGE)[0] || plainFirst > span(RANGE)[1]).toBe(true);
    removeNetworks([...names, plain]);
  }, 10 * 60_000);

  it('harder: 80 workspace networks, eight makers at once', async () => {
    const { names, runs, existing } = await makeNetworks('e', 8, 80);
    for (const r of runs) expect(r.code, r.out).toBe(0);
    expect(existing).toEqual(names);
    ownBlocks(names, RANGE);
    removeNetworks(names);
  }, 15 * 60_000);

  // A range of 64 blocks of which 24 are taken already by three subnets of 8 blocks each.
  const SMALL = '10.85.0.0/22';
  const TAKEN = ['10.85.0.0/25', '10.85.1.0/25', '10.85.2.0/25'];
  const FREE = [
    ...[0, 1, 2].flatMap((n) => Array.from({ length: 8 }, (_, i) => `10.85.${n}.${128 + i * 16}/28`)),
    ...Array.from({ length: 16 }, (_, i) => `10.85.3.${i * 16}/28`),
  ];
  function takeSome(tag: string): string[] {
    const blockers = TAKEN.map((_, i) => `${P}-${tag}-taken${i}`);
    TAKEN.forEach((subnet, i) => {
      made.networks.add(blockers[i]!);
      must(['network', 'create', '--subnet', subnet, blockers[i]!]);
    });
    return blockers;
  }

  it('harder: four makers into a range with exactly 40 free blocks: every block is used, and nobody gives up while one is free', async () => {
    expect(FREE).toHaveLength(40);
    const blockers = takeSome('exact');
    const { names, runs, existing } = await makeNetworks('x', 4, 40, { BOARD_WS_SUBNETS: SMALL });
    for (const r of runs) expect(r.code, r.out).toBe(0);
    expect(existing).toEqual(names);
    expect(ownBlocks(names, SMALL).sort()).toEqual([...FREE].sort());
    removeNetworks([...names, ...blockers]);
  }, 15 * 60_000);

  it('a range that is full while others make networks: those left over say "full", not that Docker refused them 21 times', async () => {
    const blockers = takeSome('full');
    // 44 asked for, 40 free: four ask in vain.
    const { names, runs, existing } = await makeNetworks('f', 4, 44, { BOARD_WS_SUBNETS: SMALL });
    expect(existing).toHaveLength(40);
    expect(ownBlocks(existing, SMALL).sort()).toEqual([...FREE].sort());
    const failed = runs.filter((r) => r.code !== 0);
    expect(failed.length).toBeGreaterThan(0);
    for (const r of failed) {
      expect(r.out).toContain(`the range ${SMALL} is full`);
      expect(r.out).not.toContain('refused 21');
    }
    removeNetworks([...names, ...blockers]);
  }, 15 * 60_000);
});

describe.skipIf(!ON)('a workspace recreated and workspaces updated on a real Docker', () => {
  beforeAll(async () => {
    made.images.add(IMAGE);
    made.images.add(SECOND);
    must(['build', '-q', '-f', path.join(ROOT, 'docker/workspace.Dockerfile'), '-t', IMAGE, ROOT], { timeoutMs: 60 * 60_000 });
    // A second image: another id, the same content.
    must(['build', '-q', '-t', SECOND, '-'], { input: `FROM ${IMAGE}\nLABEL board.test.second="${P}"\n`, timeoutMs: 5 * 60_000 });

    // The stand-in hub, with its stand-in admin CLI where the scripts look for the hub's.
    const stub = tmpDir('bp-up-stub-');
    fs.mkdirSync(path.join(stub, 'hub', 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(stub, 'hub', 'dist', 'admin.js'),
      `const [command, ...args] = process.argv.slice(2);
const base = 'http://127.0.0.1:4499/control';
(async () => {
  if (command === 'workspace-token') {
    const { token } = await (await fetch(base + '/token/' + args[0], { method: 'POST' })).json();
    console.log(token);
    console.error('New workspace token. It is shown only this once.');
  } else if (command === 'separate-users') {
  } else if (command === 'busy') {
    if (!args[0]) return;
    const { reasons } = await (await fetch(base + '/busy/' + args[0])).json();
    for (const line of reasons) console.log(line);
    process.exitCode = reasons.length > 0 ? 3 : 0;
  } else if (command === 'agents') {
    const { lines } = await (await fetch(base + '/agents/' + args[0])).json();
    for (const line of lines) console.log(line);
  } else if (command === 'workspaces') {
    const { lines } = await (await fetch(base + '/workspaces')).json();
    for (const line of lines) console.log(line);
  } else if (command === 'wake') {
    console.error('Asked the running hub to wake the workspace of ' + args[0] + '.');
    const { answer } = await (await fetch(base + '/wake/' + args[0], { method: 'POST' })).json();
    console.log(answer);
    process.exitCode = answer === 'awake' ? 0 : 3;
  } else {
    console.error('unknown command "' + command + '"');
    process.exitCode = 2;
  }
})().catch((error) => { console.error(String(error)); process.exitCode = 1; });
`,
    );
    made.networks.add(HUB_NET);
    must(['network', 'create', HUB_NET]);
    made.containers.add(HUB);
    must([
      // As this test's own user, which can read the checkout and the stand-in's folder (mode 0700).
      'run', '-d', '--name', HUB, '--network', HUB_NET, '--user', `${process.getuid!()}:${process.getgid!()}`, '-p', '127.0.0.1::4499',
      '-v', `${path.join(ROOT, 'provisioner')}:/work/provisioner:ro`, '-v', `${path.join(ROOT, 'runner')}:/work/runner:ro`, '-v', `${path.join(ROOT, 'rules')}:/work/rules:ro`, '-v', `${stub}:/stub:ro`, '-w', '/stub',
      '--entrypoint', 'node', IMAGE, '--disable-warning=ExperimentalWarning', '/work/provisioner/test/stand-in-workspace-hub.ts',
    ]);
    const port = must(['port', HUB, '4499']).trim().split('\n')[0]!.split(':').pop();
    control = `http://127.0.0.1:${port}`;
    await until('the stand-in hub', async () => (await fetch(`${control}/control/state/x`).catch(() => null))?.ok, 60_000);
  }, 90 * 60_000);

  afterAll(() => {
    const log = docker(['logs', '--tail', '40', HUB]);
    console.log(`--- ${HUB}\n${(log.stdout + log.stderr).slice(-4000)}`);
    for (const c of made.containers) docker(['rm', '-f', c]);
    for (const n of made.networks) docker(['network', 'rm', n]);
    for (const v of made.volumes) docker(['volume', 'rm', '-f', v]);
    for (const i of made.images) docker(['image', 'rm', '-f', i]);
  }, 10 * 60_000);

  it('a workspace gets a block of the range and keeps its network through --recreate', async () => {
    const handle = `up-${process.pid}-r`;
    workspaceObjects(handle);
    const network = `board-ws-${handle}`;
    // --no-wait: the test waits for the runner itself, as long as a busy machine needs.
    const made1 = script('add-workspace', [handle, '--no-wait']);
    expect(made1.code, made1.out).toBe(0);
    await until('the runner', async () => (await state(handle)).online, 180_000);
    const id = inspect('network', network).Id;
    const block = subnetOf(network);
    expect(block).toMatch(/\/28$/);
    const [first, last] = span(block);
    expect(first >= span(RANGE)[0] && last <= span(RANGE)[1]).toBe(true);
    expect(made1.out).toContain(`Created network ${network} with the subnet ${block}`);

    const connections = (await state(handle)).connections;
    const recreated = script('add-workspace', [handle, '--recreate', '--no-wait']);
    expect(recreated.code, recreated.out).toBe(0);
    expect(inspect('network', network).Id).toBe(id);
    expect(subnetOf(network)).toBe(block);
    expect(recreated.out).not.toContain('Created network');
    // The hub is on it as `hub`, and the workspace's runner reached it there again.
    const hub = inspect('container', HUB).NetworkSettings.Networks[network];
    expect(hub.Aliases ?? hub.DNSNames).toEqual(expect.arrayContaining(['hub']));
    await until('the runner again', async () => {
      const s = await state(handle);
      return s.online && s.connections > connections;
    }, 180_000);
    expect(inspect('container', network).NetworkSettings.Networks[network].IPAddress).toMatch(new RegExp(`^${block.split('.').slice(0, 3).join('\\.')}\\.`));
  }, 20 * 60_000);

  it('two workspaces updated to a second image, one of them busy for a while; a third that sleeps is woken through the hub and updated too', async () => {
    const a = `up-${process.pid}-a`;
    const b = `up-${process.pid}-b`;
    const c = `up-${process.pid}-c`;
    for (const h of [a, b, c]) {
      workspaceObjects(h);
      const r = script('add-workspace', [h, '--no-wait'], h === b ? { BOARD_WS_MEMORY: '1536m', BOARD_WS_CPUS: '1.5', BOARD_WS_PIDS: '700', BOARD_WS_ALLOWANCE: '3g' } : {});
      expect(r.code, r.out).toBe(0);
    }
    for (const h of [a, b, c]) await until(`${h}'s agents`, async () => (await state(h)).agentReports > 0, 180_000);
    // c sleeps, by the hub's word, its container stopped as the provisioner's stop does.
    must(['stop', `board-ws-${c}`], { timeoutMs: 120_000 });
    await ask('PUT', `/control/sleep/${c}`, { state: 'asleep' });
    const sleptId = inspect('container', `board-ws-${c}`).Id;
    const secondId = inspect('image', SECOND).Id;
    const before = { a: inspect('container', `board-ws-${a}`), b: inspect('container', `board-ws-${b}`) };
    expect(before.a.Image).not.toBe(secondId);
    await ask('PUT', `/control/busy/${b}`, { reasons: ['a sign-in is in progress (codex, since a moment)'] });
    const reports = { a: (await state(a)).agentReports, b: (await state(b)).agentReports };

    const updating = scriptAsync('update-workspaces', ['--image', SECOND, '--only', a, '--only', b, '--only', c, '--wait', '5'], { BOARD_UPDATE_RETRY_SECONDS: '3' });
    // The hub wakes c by having its container started (the provisioner's start); here the test does that.
    await until(`the wake of ${c}`, async () => (await ask('GET', '/control/wakes')).handles.includes(c), 120_000);
    must(['start', `board-ws-${c}`]);
    // b is busy until the script has found it so, after a was done.
    await until(`${b} found busy`, () => updating.out().includes(`${b}: busy`), 6 * 60_000);
    expect(docker(['container', 'inspect', '-f', '{{.Image}}', `board-ws-${a}`]).stdout.trim()).toBe(secondId);
    expect(inspect('container', `board-ws-${b}`).Id).toBe(before.b.Id);
    await ask('PUT', `/control/busy/${b}`, { reasons: [] });
    const r = await updating.done;
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`${b}: busy (a sign-in is in progress (codex, since a moment)); tried again when the others are done`);
    expect(r.out).toMatch(new RegExp(`${a}: updated in \\d+ s, with memory 2g, cpus 2, pids 1024, allowance 8g; signed in as before: none`));
    expect(r.out).toMatch(new RegExp(`${b}: updated in \\d+ s, with memory 1536m, cpus 1.5, pids 700, allowance 3g; signed in as before: none`));
    expect(r.out.indexOf(`${a}: updated`)).toBeLessThan(r.out.indexOf(`${b}: updated`));
    // Woken before anything else, then updated as the others.
    expect(r.out).toContain(`${c}: asleep: woken through the hub (awake); it is updated in its turn and falls asleep again by itself`);
    expect(r.out.indexOf(`${c}: asleep: woken`)).toBeLessThan(r.out.indexOf(`${a}: updated`));
    expect(r.out).toMatch(new RegExp(`${c}: updated in \\d+ s`));
    expect(r.out).toContain(`asleep, woken through the hub for the update (they fall asleep again by themselves): ${c}`);
    const woken = inspect('container', `board-ws-${c}`);
    expect(woken.Image).toBe(secondId);
    expect(woken.Id).not.toBe(sleptId);
    expect(woken.State.Running).toBe(true);
    for (const [h, old] of [[a, before.a], [b, before.b]] as const) {
      const c = inspect('container', `board-ws-${h}`);
      expect(c.Image).toBe(secondId);
      expect(c.Id).not.toBe(old.Id);
      expect(c.HostConfig.Memory).toBe(old.HostConfig.Memory);
      expect(c.HostConfig.NanoCpus).toBe(old.HostConfig.NanoCpus);
      expect(c.HostConfig.PidsLimit).toBe(old.HostConfig.PidsLimit);
      expect(c.Config.Env.filter((e: string) => e.startsWith('BOARD_ALLOWANCE='))).toEqual(old.Config.Env.filter((e: string) => e.startsWith('BOARD_ALLOWANCE=')));
      // Its network stayed, and its runner reported again.
      expect(Object.keys(c.NetworkSettings.Networks)).toEqual([`board-ws-${h}`]);
    }
    expect((await state(a)).agentReports).toBeGreaterThan(reports.a);
    expect((await state(b)).agentReports).toBeGreaterThan(reports.b);
    expect(r.out).not.toMatch(/bw_[A-Za-z0-9_-]{20}/);
  }, 30 * 60_000);
});
