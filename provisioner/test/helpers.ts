// What the provisioner's tests share: temporary folders, the stand-in docker program
// (fixtures/fake-docker.cjs) and a world of a stand-in hub, a stand-in docker, a state folder, a token
// file and a provisioner that runs the repository's real scripts.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSettings, type Settings } from '../src/config.ts';
import type { Logger, Fields } from '../src/log.ts';
import { formatLine } from '../src/log.ts';
import { Provisioner, type ProvisionerOptions } from '../src/provisioner.ts';
import { newProvisionerToken, StandInHub } from './stand-in-hub.ts';

export const PROVISIONER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ROOT = path.resolve(PROVISIONER_DIR, '..');
export const SCRIPTS = path.join(ROOT, 'scripts');

const made: string[] = [];

export function tmpDir(prefix = 'bp-'): string {
  // Short: a Unix socket's path must stay under about 100 characters on macOS.
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(dir);
  return dir;
}

/**
 * Removes the temporary folders, after the test has awaited what it started (World.stop). A writer
 * that ends a moment late gets a few tries; one that goes on still fails the removal, and so the test.
 */
export function cleanupTmp(): void {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function until<T>(what: string, check: () => T | undefined | null | false | Promise<T | undefined | null | false>, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

// ------------------------------------------------------------------------- what a provisioner leaves going

/** The docker calls of each followed provisioner that have not ended, and the promise of its first stop. */
const followedCalls = new WeakMap<Provisioner, Set<Promise<unknown>>>();
const firstStop = new WeakMap<Provisioner, Promise<void>>();

/**
 * A provisioner whose docker calls this file follows, from now on, so that `quiet` can wait for
 * them, and whose first stop it remembers. Its stop waits for its jobs' scripts (up to the grace)
 * and for a round of the clock, not for the docker calls it makes outside them: the inventory after
 * a connection asks twice, and the stand-in docker that answers writes into its folder meanwhile.
 */
export function followed(p: Provisioner): Provisioner {
  const calls = new Set<Promise<unknown>>();
  const docker = (p as unknown as { docker: { run: (args: readonly string[]) => Promise<unknown> } }).docker;
  const run = docker.run.bind(docker);
  docker.run = (args) => {
    const call = run(args);
    calls.add(call);
    const forget = () => calls.delete(call);
    call.then(forget, forget);
    return call;
  };
  followedCalls.set(p, calls);
  const stop = p.stop.bind(p);
  p.stop = (graceMs) => {
    const stopping = stop(graceMs);
    if (!firstStop.has(p)) firstStop.set(p, stopping);
    return stopping;
  };
  return p;
}

/** Stops a followed provisioner unless it was stopped already; either way, awaits that stop. */
export function stopOnce(p: Provisioner, graceMs = 20_000): Promise<void> {
  return firstStop.get(p) ?? p.stop(graceMs);
}

/**
 * Waits until nothing of these (followed, stopped) provisioners goes any more: no script of a job,
 * also one that outlived its stop's grace, and no docker call. One that is still going after
 * `timeoutMs` is not hidden: the test fails, saying so.
 */
export async function quiet(provisioners: readonly Provisioner[], timeoutMs = 30_000): Promise<void> {
  // The end of one docker call starts the next at once, before any timer runs: a look never falls between the two.
  const going = () => provisioners.flatMap((p) => [...(p as unknown as { runs: Set<Promise<void>> }).runs, ...(followedCalls.get(p) ?? [])]);
  const deadline = Date.now() + timeoutMs;
  while (going().length > 0) {
    if (Date.now() > deadline) throw new Error(`${going().length} script(s) or docker call(s) of a stopped provisioner still going after ${timeoutMs / 1000} s`);
    await sleep(20);
  }
}

// ------------------------------------------------------------------------- the stand-in docker

export interface FakeContainer {
  id: string;
  name: string;
  image: string;
  labels: Record<string, string>;
  running: boolean;
  memory: number;
  nanoCpus: number;
  pids: number | null;
  capAdd: string[] | null;
  capDrop: string[] | null;
  securityOpt: string[] | null;
  env: string[];
  networks: string[];
  mounts: string[];
  args: string[];
  [key: string]: unknown;
}
export interface FakeState {
  containers: Record<string, FakeContainer>;
  networks: Record<string, { id?: string; name: string; labels: Record<string, string>; containers: string[]; subnet?: string | null }>;
  volumes: Record<string, { name: string; labels: Record<string, string>; createdAt: string }>;
  images: Record<string, string>;
  /** What `docker pull` finds, by <name>:<tag>, and who signed it (scripts/official-build). */
  registry?: Record<string, { digest: string; labels?: Record<string, string>; signedBy?: string }>;
  /** false: Docker cannot limit a container's memory (`docker info`, MemoryLimit; true when not set). */
  memoryLimit?: boolean;
  faults: Record<string, unknown>;
  counter: number;
  pulled?: string[];
  deletedVolumes?: string[];
  /** What scripts/start-provisioner's store-token got on its standard input, and how many tokens the stand-in hub's admin CLI made. */
  storedToken?: string;
  tokensMade?: number;
  /** The machines the stand-in link lets in, each with the address it calls (scripts/machines), and what this machine joined with (scripts/join-hub). */
  machines?: Record<string, string>;
  link?: { machine: string; address: string; token: string };
  /** The lines the stand-in `ip -4 route` prints besides one per network (null: the default ones). */
  hostRoutes?: string[] | null;
  /** Whether the stand-in provisioner is paused. */
  provisionerPaused?: boolean;
  /** The hub of the tests whose admin CLI answers `docker exec` (fake-docker.cjs), or answers of `busy` and `agents` by handle. */
  hubAdmin?: { node: string; script: string; env: Record<string, string> };
  busy?: Record<string, string[]>;
  agents?: Record<string, string[]>;
}

/** What the stand-in `ip -4 route` prints when the test sets nothing: a machine's own network and its default route. */
export const HOST_ROUTES = [
  'default via 10.0.2.2 dev eth0 proto dhcp src 10.0.2.15 metric 100',
  '10.0.2.0/24 dev eth0 proto kernel scope link src 10.0.2.15 metric 100',
  '10.0.2.2 dev eth0 proto dhcp scope link src 10.0.2.15 metric 100',
];

/**
 * A stand-in for `ip`: `ip -4 route show` prints the state's hostRoutes and one
 * route per network that has a subnet, on a bridge named as Docker names its own (br- and the start
 * of its id), as the kernel has them. Its calls go to ip-calls.jsonl.
 */
const FAKE_IP = `
const fs = require('node:fs');
const path = require('node:path');
const dir = path.dirname(process.argv[1]);
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'ip-calls.jsonl'), JSON.stringify(args) + '\\n');
if (args.join(' ') !== '-4 route show') { process.stderr.write('fake ip: unknown call ' + args.join(' ') + '\\n'); process.exit(2); }
const file = path.join(dir, 'state.json');
const s = JSON.parse(fs.readFileSync(file, 'utf8'));
const lines = [...(s.hostRoutes ?? ${JSON.stringify(HOST_ROUTES)})];
for (const n of Object.values(s.networks ?? {})) if (n.subnet) lines.push(n.subnet + ' dev br-' + String(n.id ?? 'feedfacecafe').slice(0, 12) + ' proto kernel scope link');
process.stdout.write(lines.map((l) => l + '\\n').join(''));
// A network that another script removes the moment after the routes were read (faults.removeAfterRoutes).
const gone = (s.faults ?? {}).removeAfterRoutes;
if (gone) {
  delete s.networks[gone];
  delete s.faults.removeAfterRoutes;
  fs.writeFileSync(file + '.ip', JSON.stringify(s, null, 1));
  fs.renameSync(file + '.ip', file);
}
`;
export interface FakeCall {
  args: string[];
  env: Record<string, string>;
  stdin?: string;
}

/**
 * The lines of a file of calls that another process has finished writing. The stand-in docker and
 * `ip` each append a call as one line with its line end, in one write, and a test that reads while
 * one is written (update.test.ts reads them on a timer) can find the last line half there: a line
 * without its line end is not there yet. A file that is not there (yet, or removed by clearCalls
 * meanwhile) has none.
 */
function writtenLines(file: string): string[] {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean);
}

/** The next /16 of 172.18.0.0 and on that no network of the state has, as Docker's own pools give it. */
function poolSubnet(s: FakeState): string {
  const taken = new Set(Object.values(s.networks).map((n) => n.subnet));
  for (let k = 18; ; k++) if (!taken.has(`172.${k}.0.0/16`)) return `172.${k}.0.0/16`;
}

export const IMAGE = 'board-workspace:latest';
export const IMAGE_ID = `sha256:${'a'.repeat(64)}`;
export const HUB = 'board-hub';

export class FakeDocker {
  readonly dir: string;
  readonly program: string;

  constructor() {
    this.dir = tmpDir('bp-docker-');
    fs.copyFileSync(path.join(PROVISIONER_DIR, 'test', 'fixtures', 'fake-docker.cjs'), path.join(this.dir, 'fake-docker.cjs'));
    this.program = path.join(this.dir, 'docker');
    // The scripts run with a search path built from scratch, without node: the file names it.
    fs.writeFileSync(this.program, `#!${process.execPath}\nrequire(${JSON.stringify(path.join(this.dir, 'fake-docker.cjs'))});\n`, { mode: 0o755 });
    // The host's routes, where the scripts look for `ip`.
    fs.writeFileSync(path.join(this.dir, 'fake-ip.cjs'), FAKE_IP);
    fs.writeFileSync(path.join(this.dir, 'ip'), `#!${process.execPath}\nrequire(${JSON.stringify(path.join(this.dir, 'fake-ip.cjs'))});\n`, { mode: 0o755 });
    this.write({ containers: {}, networks: {}, volumes: {}, images: { [IMAGE]: IMAGE_ID }, faults: {}, counter: 0 });
  }

  /** The calls of the stand-in `ip`, each its arguments. */
  ipCalls(): string[][] {
    return writtenLines(path.join(this.dir, 'ip-calls.jsonl')).map((l) => JSON.parse(l) as string[]);
  }

  /** A search path with this docker first and nothing of the developer's own (no other docker). */
  get searchPath(): string {
    return `${this.dir}:/usr/bin:/bin`;
  }

  read(): FakeState {
    return JSON.parse(fs.readFileSync(path.join(this.dir, 'state.json'), 'utf8')) as FakeState;
  }

  write(state: FakeState): void {
    // Whole or not at all, as the stand-in docker writes it: the other side may read it meanwhile.
    const file = path.join(this.dir, 'state.json');
    fs.writeFileSync(`${file}.${process.pid}`, JSON.stringify(state, null, 1));
    fs.renameSync(`${file}.${process.pid}`, file);
  }

  update(change: (s: FakeState) => void): void {
    const s = this.read();
    change(s);
    this.write(s);
  }

  calls(): FakeCall[] {
    return writtenLines(path.join(this.dir, 'calls.jsonl')).map((l) => JSON.parse(l) as FakeCall);
  }

  clearCalls(): void {
    fs.rmSync(path.join(this.dir, 'calls.jsonl'), { force: true });
  }

  /** A container as an administrator's script or anyone else would have made it. */
  addContainer(name: string, opts: { labels?: Record<string, string>; running?: boolean; memory?: number; image?: string } = {}): void {
    this.update((s) => {
      s.counter++;
      s.containers[name] = {
        id: `${s.counter.toString(16).padStart(4, '0')}${'c'.repeat(60)}`,
        name,
        image: opts.image ?? IMAGE_ID,
        labels: opts.labels ?? {},
        running: opts.running ?? true,
        exitCode: 0,
        memory: opts.memory ?? 0,
        nanoCpus: 0,
        pids: null,
        capAdd: null,
        capDrop: null,
        securityOpt: null,
        env: [],
        networks: [],
        mounts: [],
        args: [],
      };
    });
  }

  /**
   * A workspace made by hand: container, network and volumes with board.workspace=<handle> only. Its
   * network has a /16 of Docker's own pools, as `docker network create` gives one.
   */
  addHandMade(handle: string, opts: { memory?: number; running?: boolean; subnet?: string } = {}): void {
    const labels = { 'board.workspace': handle };
    this.addContainer(`board-ws-${handle}`, { labels, memory: opts.memory ?? 1536 * 1024 ** 2, running: opts.running });
    this.update((s) => {
      s.counter++;
      s.networks[`board-ws-${handle}`] = { id: `${s.counter.toString(16).padStart(4, '0')}${'e'.repeat(60)}`, name: `board-ws-${handle}`, labels: { ...labels }, containers: [`board-ws-${handle}`], subnet: opts.subnet ?? poolSubnet(s) };
      s.containers[`board-ws-${handle}`]!.networks = [`board-ws-${handle}`];
      for (const v of ['repo', 'home', 'db', 'files']) s.volumes[`board-ws-${handle}-${v}`] = { name: `board-ws-${handle}-${v}`, labels: { ...labels }, createdAt: '2026-11-01T00:00:00Z' };
    });
  }

  addVolume(name: string, labels: Record<string, string> = {}): void {
    this.update((s) => {
      s.volumes[name] = { name, labels, createdAt: '2026-11-02T00:00:00Z' };
    });
  }

  /** A network as anyone would make it; with no subnet given, a /16 of Docker's own pools. */
  addNetwork(name: string, labels: Record<string, string> = {}, subnet?: string): void {
    this.update((s) => {
      s.counter++;
      s.networks[name] = { id: `${s.counter.toString(16).padStart(4, '0')}${'e'.repeat(60)}`, name, labels, containers: [], subnet: subnet ?? poolSubnet(s) };
    });
  }

  /** The hub's container, running. */
  addHub(name = HUB): void {
    this.addContainer(name, { labels: {}, running: true });
  }
}

/**
 * runScript without holding the test's own loop, for a script that waits on something the test
 * does meanwhile (scripts/update-workspaces waits for a runner the test plays).
 */
export function runScriptAsync(
  scriptsDir: string,
  name: string,
  args: string[],
  opts: { docker: FakeDocker; input?: string; env?: Record<string, string>; timeoutMs?: number; onSpawn?: (child: import('node:child_process').ChildProcess) => void },
) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn('/bin/bash', [path.join(scriptsDir, name), ...args], {
      env: { PATH: opts.docker.searchPath, HOME: tmpDir('bp-home-'), LANG: 'C', ...opts.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    opts.onSpawn?.(child);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs ?? 120_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.end(opts.input ?? '');
  });
}

/** Runs one of the scripts with the stand-in docker and an environment of the test's choosing. */
export function runScript(scriptsDir: string, name: string, args: string[], opts: { docker: FakeDocker; input?: string; env?: Record<string, string> }) {
  const r = spawnSync('/bin/bash', [path.join(scriptsDir, name), ...args], {
    encoding: 'utf8',
    input: opts.input ?? '',
    env: { PATH: opts.docker.searchPath, HOME: tmpDir('bp-home-'), LANG: 'C', ...opts.env },
    timeout: 60_000,
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

// ------------------------------------------------------------------------- a world

export class LogLines implements Logger {
  readonly lines: string[] = [];
  info(event: string, fields?: Fields) {
    this.lines.push(formatLine('info', event, fields));
  }
  warn(event: string, fields?: Fields) {
    this.lines.push(formatLine('warn', event, fields));
  }
  error(event: string, fields?: Fields) {
    this.lines.push(formatLine('error', event, fields));
  }
  text(): string {
    return this.lines.join('\n');
  }
  has(event: string): string[] {
    return this.lines.filter((l) => l.split(/\s+/)[2] === event);
  }
}

export interface World {
  hub: StandInHub;
  docker: FakeDocker;
  stateDir: string;
  tokenFile: string;
  socket: string;
  settings: Settings;
  log: LogLines;
  provisioner: Provisioner;
  clock: { now: number };
  /** A new provisioner on the same state folder, as after a restart (the old one must be stopped). */
  restart(): Provisioner;
  /** Stops every provisioner of the world and waits until none has a script or a docker call going; then the stand-in hub. */
  stop(): Promise<void>;
}

/**
 * A provisioner on the stand-in hub and docker. `limitLog`: the log's limit on lines a hub can cause
 * as in production; else no limit, so that a test may count such lines.
 */
export async function world(opts: { env?: Record<string, string>; options?: Partial<ProvisionerOptions>; start?: boolean; hub?: boolean; limitLog?: boolean; dockerHost?: string; testBuild?: boolean } = {}): Promise<World> {
  const dir = tmpDir('bp-w-');
  const docker = new FakeDocker();
  docker.addHub();
  const stateDir = path.join(dir, 'state');
  fs.mkdirSync(path.join(stateDir, 'commands'), { recursive: true, mode: 0o700 });
  const token = newProvisionerToken();
  const tokenFile = path.join(dir, 'provisioner-token');
  fs.writeFileSync(tokenFile, `${token}\n`, { mode: 0o400 });
  const socket = path.join(dir, 'hub.sock');
  const hub = new StandInHub({ socketPath: socket, token, keepAliveMs: 200 });
  if (opts.hub !== false) await hub.listen();
  const settings = loadSettings({
    PROVISION_SOCKET: socket,
    PROVISION_TOKEN_FILE: tokenFile,
    PROVISION_STATE_DIR: stateDir,
    PROVISION_SCRIPTS_DIR: SCRIPTS,
    PROVISION_DOCKER: docker.program,
    ...opts.env,
    // As an ordinary image unless the test says it was built for tests.
  }, { testBuild: opts.testBuild ?? false });
  const log = new LogLines();
  const clock = { now: Date.parse('2026-11-27T12:00:00Z') };
  const newProvisioner = () =>
    new Provisioner({
      settings,
      log,
      // dockerHost: a Docker that is not this machine's, as the scripts see it from the provisioner's container.
      base: { PATH: docker.searchPath, DOCKER_HOST: opts.dockerHost ?? 'unix:///nonexistent/docker.sock', DOCKER_CONFIG: path.join(dir, 'docker-config') },
      bash: '/bin/bash',
      now: () => clock.now,
      tickMs: 60_000,
      commandPollMs: 50,
      inventoryMs: 60_000,
      stream: { minDelayMs: 20, maxDelayMs: 200, idleTimeoutMs: 5_000 },
      ...(opts.limitLog ? {} : { hubLinesPerMinute: Number.MAX_SAFE_INTEGER }),
      ...opts.options,
    });
  // Every provisioner of this world, also those a restart replaced: stop() ends them all.
  const provisioners: Provisioner[] = [];
  const make = () => {
    const p = followed(newProvisioner());
    provisioners.push(p);
    return p;
  };
  const w: World = {
    hub,
    docker,
    stateDir,
    tokenFile,
    socket,
    settings,
    log,
    clock,
    provisioner: make(),
    restart() {
      w.provisioner = make();
      w.provisioner.start();
      return w.provisioner;
    },
    async stop() {
      // Each stopped once (a test may have stopped it already), then awaited until nothing of theirs
      // goes: only then may cleanupTmp remove the folders the stand-in docker writes into.
      for (const p of provisioners) await stopOnce(p);
      await quiet(provisioners);
      await hub.close().catch(() => {});
    },
  };
  if (opts.start !== false) {
    w.provisioner.start();
    if (opts.hub !== false) await until('the provisioner to connect', () => w.provisioner.stream.connected);
  }
  return w;
}
