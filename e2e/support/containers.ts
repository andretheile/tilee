// What the browser container specs (tests/*containers.spec.ts) share: Docker and long commands
// called from the test, the images built for it, the real hub started as compose.yaml runs it, and
// the clean-up. Each spec names its Docker objects with its own prefix and keeps them in its own
// `made`, so one spec's clean-up never touches another's.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, freePorts, type ServerHub } from './hub.ts';

const FAKE_CLI = path.join(ROOT, 'runner', 'test', 'fixtures', 'fake-cli');
const FIXTURES = path.join(ROOT, 'e2e', 'fixtures', 'containers');

export interface Run {
  code: number | null;
  out: string;
  stdout: string;
}

/** The Docker objects and folders a spec made, all named with its own prefix. */
export interface Made {
  containers: Set<string>;
  networks: Set<string>;
  volumes: Set<string>;
  images: Set<string>;
  dirs: Set<string>;
}
export const newMade = (): Made => ({ containers: new Set(), networks: new Set(), volumes: new Set(), images: new Set(), dirs: new Set() });

/** Removes what a spec made: containers with their anonymous volumes, networks, volumes, images (the last built first), folders. */
export function removeMade(made: Made): void {
  for (const c of made.containers) docker(['rm', '-f', '-v', c]);
  for (const n of made.networks) docker(['network', 'rm', n]);
  for (const v of made.volumes) docker(['volume', 'rm', '-f', v]);
  for (const i of [...made.images].reverse()) docker(['image', 'rm', '-f', i]);
  for (const d of made.dirs) fs.rmSync(d, { recursive: true, force: true });
}

export function docker(args: string[], opts: { input?: string; timeoutMs?: number } = {}): Run {
  const r = spawnSync('docker', args, { encoding: 'utf8', input: opts.input, maxBuffer: 64 * 1024 * 1024, timeout: opts.timeoutMs ?? 120_000 });
  return { code: r.status, stdout: r.stdout ?? '', out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

export function must(args: string[], opts: { input?: string; timeoutMs?: number } = {}): string {
  const r = docker(args, opts);
  if (r.code !== 0) throw new Error(`docker ${args.slice(0, 6).join(' ')} failed (${r.code}): ${r.out.slice(-2000)}`);
  return r.stdout;
}

/** A long command (a build, a script), with its output kept for the report. */
export function run(command: string, args: string[], opts: { env?: NodeJS.ProcessEnv; input?: string; timeoutMs?: number } = {}): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env: opts.env ?? process.env, stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    let out = '';
    let stdout = '';
    child.stdout?.on('data', (c: Buffer) => {
      out += c.toString();
      stdout += c.toString();
    });
    child.stderr?.on('data', (c: Buffer) => (out += c.toString()));
    if (opts.input !== undefined) child.stdin?.end(opts.input);
    const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs ?? 30 * 60_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, stdout });
    });
  });
}

export async function build(made: Made, tag: string, args: string[]): Promise<void> {
  made.images.add(tag);
  const r = await run('docker', ['build', '-q', '-t', tag, ...args]);
  if (r.code !== 0) throw new Error(`docker build of ${tag} failed: ${r.out.slice(-3000)}`);
}

/**
 * The workspace image with the stand-in CLIs (runner/test/fixtures/fake-cli) first on its PATH and
 * the test's files (e2e/fixtures/containers) at /opt/board-e2e; its build folder is named after
 * `tmpPrefix`. With `prepHoldS`, its preparing of the volumes (board-prep) waits that many seconds
 * first, so that a create is still running when a test interrupts one.
 */
export async function buildTestImage(made: Made, tag: string, base: string, o: { tmpPrefix: string; prepHoldS?: number }): Promise<void> {
  const context = fs.mkdtempSync(path.join(os.tmpdir(), o.tmpPrefix));
  made.dirs.add(context);
  fs.cpSync(FAKE_CLI, path.join(context, 'fake-cli'), { recursive: true });
  fs.cpSync(FIXTURES, path.join(context, 'board-e2e'), { recursive: true });
  fs.writeFileSync(
    path.join(context, 'Dockerfile'),
    [
      `FROM ${base}`,
      'COPY fake-cli /opt/fake-cli',
      'COPY board-e2e /opt/board-e2e',
      'RUN chown -R root:root /opt/fake-cli /opt/board-e2e && chmod -R u=rwX,go=rX /opt/fake-cli /opt/board-e2e \\',
      ' && chmod 0755 /opt/fake-cli/claude /opt/fake-cli/codex /opt/fake-cli/grok /opt/fake-cli/agy /opt/board-e2e/*.sh /opt/board-e2e/widgets/*/*.mjs',
      'ENV PATH=/opt/fake-cli:/usr/local/bin:/usr/bin:/bin',
      ...(o.prepHoldS === undefined ? [] : [`RUN cd /opt/board/runner/exec && rm board-prep && printf '#!/bin/sh\\nsleep ${o.prepHoldS}\\nexec /opt/board/bin/tilee-workspace board-prep "$@"\\n' > board-prep && chmod 0755 board-prep`]),
      '',
    ].join('\n'),
  );
  await build(made, tag, [context]);
}

/**
 * A container's log. With `strict`, a `docker logs` that failed throws: for checks that read the log
 * for what is NOT there, which a failed look would otherwise pass. Without, it reads as what Docker
 * said, for a log kept with a report, which must not hide the test's own failure.
 */
export function containerLog(c: string, o: { strict?: boolean } = {}): string {
  const r = docker(['logs', c]);
  if (o.strict && r.code !== 0) throw new Error(`docker logs ${c} failed (${r.code}): ${r.out.slice(-1000)}`);
  return r.out;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type Check<T> = () => T | undefined | null | false | Promise<T | undefined | null | false>;

export async function until<T>(what: string, check: Check<T>, timeoutMs = 60_000, everyMs = 500): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(everyMs);
  }
}

/** The names scripts/add-workspace gives one user's workspace (scripts/lib.sh), registered for clean-up. */
export function workspaceOf(made: Made, handle: string) {
  const names = {
    container: `board-ws-${handle}`,
    prep: `board-prep-${handle}`,
    network: `board-ws-${handle}`,
    repo: `board-ws-${handle}-repo`,
    home: `board-ws-${handle}-home`,
    db: `board-ws-${handle}-db`,
    files: `board-ws-${handle}-files`,
  };
  made.containers.add(names.container);
  made.containers.add(names.prep);
  made.networks.add(names.network);
  for (const volume of [names.repo, names.home, names.db, names.files]) made.volumes.add(volume);
  return names;
}

/**
 * The real hub as compose.yaml runs it: a container of `image` in server mode on a network of its
 * own, its data in a volume, ALLOWED_HOSTS=hub:4400, its two ports published on 127.0.0.1 on free
 * ports for the test's browser. `env` adds environment entries, `args` options after the data volume.
 * Resolves when it answers its health check.
 */
export async function startHub(made: Made, o: { name: string; network: string; data: string; image: string; env?: string[]; args?: string[] }): Promise<{ url: string; widgetOrigin: string }> {
  const [port, widgetPort] = await freePorts(2);
  const url = `http://localhost:${port}`;
  const widgetOrigin = `http://localhost:${widgetPort}`;
  made.networks.add(o.network);
  must(['network', 'create', o.network]);
  made.volumes.add(o.data);
  must(['volume', 'create', o.data]);
  made.containers.add(o.name);
  must([
    'run', '-d', '--name', o.name, '--network', o.network, '--init', '--security-opt', 'no-new-privileges:true',
    '-e', 'MODE=server', '-e', 'HOST=0.0.0.0', '-e', 'DATA_DIR=/data', '-e', 'APP_NAME=Tilee',
    '-e', `PUBLIC_ORIGIN=${url}`, '-e', `WIDGET_ORIGIN=${widgetOrigin}`, '-e', 'ALLOWED_HOSTS=hub:4400',
    ...(o.env ?? []).flatMap((e) => ['-e', e]),
    '-p', `127.0.0.1:${port}:4400`, '-p', `127.0.0.1:${widgetPort}:4401`, '-v', `${o.data}:/data`, ...(o.args ?? []), o.image,
  ]);
  await until('the hub', async () => (await fetch(`${url}/api/health`).catch(() => null))?.ok, 60_000);
  return { url, widgetOrigin };
}

/**
 * Runs a Node program beside the hub in container `hub`, which has none: on its data and as its user, in a
 * container of `image`, a workspace's. What it wrote, with its exit code.
 */
export const besideHub = (hub: string, image: string, program: string, ...args: string[]): Run =>
  docker(['run', '--rm', '--network', 'none', '--volumes-from', hub, '--user', '1000:1000', '--entrypoint', 'node', image, '--disable-warning=ExperimentalWarning', '-e', program, ...args]);

/** Takes an account's onboarding record away, as skipFirstVisit (server.ts) does for a hub with its data on this machine. */
const SKIP_FIRST_VISIT = `
  const db = new (require('node:sqlite').DatabaseSync)('/data/hub.sqlite');
  db.exec('PRAGMA busy_timeout = 5000');
  db.prepare('DELETE FROM onboarding WHERE user_id = (SELECT id FROM users WHERE handle = ?)').run(process.argv[1]);
  db.close();`;

/**
 * The hub in container `hub` as the tests' ServerHub: its admin CLI run inside it; its data in its volume, for
 * which `workspace` is the image that has Node (besideHub).
 */
export function hubInContainer(hub: string, at: { url: string; widgetOrigin: string }, o: { output: () => string; workspace: string }): ServerHub {
  return {
    url: at.url,
    widgetOrigin: at.widgetOrigin,
    // Its data is in the volume, not in a folder of this machine.
    dataDir: '',
    output: o.output,
    admin: (...args: string[]) => must(['exec', hub, 'tilee-hub', 'admin', ...args]).trim(),
    skipFirstVisit: (handle: string) => {
      const { code, out } = besideHub(hub, o.workspace, SKIP_FIRST_VISIT, handle);
      if (code !== 0) throw new Error(`the first visit of ${handle}: ${out}`);
    },
  };
}

/** scripts/start-provisioner as scripts/up starts it, with the names in `env` (the scripts' BOARD_… variables). */
export function startProvisioner(made: Made, container: string, env: NodeJS.ProcessEnv): Promise<Run> {
  made.containers.add(container);
  made.containers.add(`${container}-setup`);
  return run(path.join(ROOT, 'scripts', 'start-provisioner'), ['--no-build'], { timeoutMs: 5 * 60_000, env: { ...process.env, BOARD_ENV_FILE: '/nonexistent/.env', BOARD_PROVISIONER_CONTAINER: container, ...env } });
}
