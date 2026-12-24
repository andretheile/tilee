// What the provisioner's tests share, besides the stand-in docker and hub of the scripts' tests
// (e2e/scripts/support): a world of a stand-in hub, a stand-in docker, a state folder, a token file and a
// provisioner that runs the repository's real scripts.

import fs from 'node:fs';
import path from 'node:path';
import { FakeDocker, SCRIPTS, sleep, tmpDir, until } from '../../e2e/scripts/support/docker.ts';
import { newProvisionerToken, StandInHub } from '../../e2e/scripts/support/stand-in-hub.ts';
import { loadSettings, type Settings } from '../src/config.ts';
import type { Logger, Fields } from '../src/log.ts';
import { formatLine } from '../src/log.ts';
import { Provisioner, type ProvisionerOptions } from '../src/provisioner.ts';

export * from '../../e2e/scripts/support/docker.ts';
export const PROVISIONER_DIR = path.resolve(import.meta.dirname, '..');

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
