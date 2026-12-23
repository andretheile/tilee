// Starts the built hub on free ports against a temporary copy of a workspace, once per worker.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base } from './browser.ts';
import { tempFolder, untilWorkerEnd } from './temp.ts';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const FIXTURE_WORKSPACE = path.join(ROOT, 'e2e', 'fixtures', 'workspace');
export const TEMPLATE_WORKSPACE = path.join(ROOT, 'workspace-template');

export interface RunningHub {
  /** Shell and API origin, e.g. http://localhost:51234 */
  url: string;
  widgetOrigin: string;
  workspace: string;
  dataDir: string;
  /** Everything the hub printed, for diagnosing failures. */
  output(): string;
}

/**
 * As many ports as asked for that nothing listens on, each a different one: all are held open until
 * the last is found. (Asked for one after another, the system gave the same port twice now and then,
 * and a hub does not start with one port for the board and for the tiles.)
 */
export async function freePorts<const N extends 1 | 2 | 3>(count: N): Promise<N extends 1 ? [number] : N extends 2 ? [number, number] : [number, number, number]> {
  const servers = await Promise.all(
    Array.from({ length: count }, () => new Promise<net.Server>((resolve, reject) => {
      const server = net.createServer();
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => resolve(server));
    })),
  );
  const ports = servers.map((server) => (server.address() as net.AddressInfo).port);
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  return ports as never;
}

async function waitForHealth(url: string, child: ChildProcess, output: () => string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`hub exited with ${child.exitCode}:\n${output()}`);
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`hub did not start within 15 s:\n${output()}`);
}

const ENTRY = path.join(ROOT, 'hub', 'dist', 'main.js');
const ADMIN = path.join(ROOT, 'hub', 'dist', 'admin.js');

function requireBuild(): void {
  if (!fs.existsSync(ENTRY) || !fs.existsSync(ADMIN) || !fs.existsSync(path.join(ROOT, 'shell', 'dist', 'index.html')) || !fs.existsSync(path.join(ROOT, 'target', 'release', 'tilee-front'))) {
    throw new Error('The end-to-end tests run against the production build. Run "pnpm build" first (pnpm e2e does).');
  }
}

async function startHub(source: string): Promise<{ hub: RunningHub; stop: () => Promise<void> }> {
  requireBuild();
  if (!fs.existsSync(source)) throw new Error(`workspace to test is missing: ${source}`);

  const temp = tempFolder('pa-e2e-');
  const workspace = path.join(temp, 'workspace');
  const dataDir = path.join(temp, 'data');
  fs.cpSync(source, workspace, { recursive: true, filter: (p) => !p.split(path.sep).includes('.git') });
  // Like a real workspace (pnpm dev:init), so the helper CLI and agents see a git repo.
  spawnSync('git', ['init', '--quiet'], { cwd: workspace });
  const { hub, stop } = await spawnHub(temp, { WORKSPACE_DIR: workspace, DATA_DIR: dataDir });
  return { hub: { ...hub, workspace }, stop };
}

/** A hub in server mode: accounts, and boards from uploaded snapshots. */
export interface ServerHub extends Omit<RunningHub, 'workspace'> {
  /** Runs the admin CLI against this hub's data and prints what it wrote to stdout. */
  admin(...args: string[]): string;
  /**
   * The admin CLI in a process of its own, while this one goes on: for a command that waits for the
   * running hub (`sleep`, `wake`) while the test plays what the hub waits for,
   * such as a stand-in provisioner in the test's own process. Resolves with its exit code and output.
   */
  adminLater?(...args: string[]): Promise<AdminRun>;
  /**
   * Makes an account one with no onboarding record (no first visit ahead), for a hub whose
   * database is not hub.sqlite in `dataDir` on this machine, such as a hub in a container. Left out,
   * skipFirstVisit (server.ts) changes hub.sqlite in `dataDir`.
   */
  skipFirstVisit?(handle: string): void;
}

/** Where a hub listens on this machine, whatever its addresses say. */
interface Ports {
  port: number;
  widgetPort: number;
}

/** What a run of the admin CLI ended with. */
interface AdminRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** The admin CLI as a process of its own, with the hub's environment; spawnSync would hold this process meanwhile. */
function adminLater(env: NodeJS.ProcessEnv, args: string[]): Promise<AdminRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ADMIN, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
  });
}

/**
 * `extraEnv` adds to the hub's settings; pages are on (PAGES) unless it says otherwise. `oidc` is
 * the providers of an OIDC_FILE the hub is given, such as a stand-in's (hub/test/oidc-stand-in.ts).
 * The tests
 * play many browsers from one machine: the hub believes X-Forwarded-For from loopback, as it would
 * from its proxy, so that the helpers that sign in (server.ts) can each come from an address of
 * their own, under the limit of 30 sign-in attempts per address. A request
 * without the header is counted under 127.0.0.1.
 */
export async function startServerHub(extraEnv: Record<string, string> = {}, options: { oidc?: readonly object[] } = {}): Promise<{ hub: ServerHub & Ports; stop: () => Promise<void> }> {
  requireBuild();
  const temp = tempFolder('pa-e2e-server-');
  const dataDir = path.join(temp, 'data');
  if (options.oidc) {
    const file = path.join(temp, 'oidc.json');
    fs.writeFileSync(file, JSON.stringify({ providers: options.oidc }), { mode: 0o600 });
    extraEnv = { ...extraEnv, OIDC_FILE: file };
  }
  // The tests make many accounts by invitation, each taking a place.
  const { hub, env, stop } = await spawnHub(temp, { MODE: 'server', DATA_DIR: dataDir, PAGES: 'on', TRUSTED_PROXIES: '127.0.0.1,::1', MAX_WORKSPACES: '1000', ...extraEnv });
  const admin = (...args: string[]): string => {
    const result = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', ADMIN, ...args], { env, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`admin ${args.join(' ')} failed (${result.status}):\n${result.stderr}`);
    return result.stdout.trim();
  };
  return { hub: { ...hub, admin, adminLater: (...args) => adminLater(env, args) }, stop };
}

async function spawnHub(
  temp: string,
  extraEnv: Record<string, string>,
  fixed?: { port: number; widgetPort: number; publicOrigin?: string },
): Promise<{ hub: Omit<RunningHub, 'workspace'> & Ports; env: NodeJS.ProcessEnv; stop: () => Promise<void>; kill: () => Promise<void>; killFront: () => void }> {
  const dataDir = extraEnv.DATA_DIR ?? path.join(temp, 'data');
  const [port, widgetPort] = fixed ? [fixed.port, fixed.widgetPort] : await freePorts(2);
  const url = extraEnv.PUBLIC_ORIGIN ?? fixed?.publicOrigin ?? `http://localhost:${port}`;
  const widgetOrigin = extraEnv.WIDGET_ORIGIN ?? `http://localhost:${widgetPort}`;
  let log = '';
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(port),
    WIDGET_PORT: String(widgetPort),
    PUBLIC_ORIGIN: url,
    WIDGET_ORIGIN: widgetOrigin,
    ...extraEnv,
  };
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ENTRY], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (chunk: Buffer) => (log += chunk.toString()));
  child.stderr?.on('data', (chunk: Buffer) => (log += chunk.toString()));
  const output = () => log;

  /** Ends the process and keeps its data, as when a container is replaced. */
  const kill = async () => {
    if (child.exitCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await exited;
      clearTimeout(timer);
    }
  };
  const killFront = () => {
    const ended = spawnSync('pkill', ['-KILL', '-P', String(child.pid), 'tilee-front'], { encoding: 'utf8' });
    if (ended.status !== 0) throw new Error(`the hub has no web front to kill: ${ended.stderr}`);
  };
  const stop = async () => {
    forget();
    await kill();
    fs.rmSync(temp, { recursive: true, force: true });
  };
  // Stopped at the worker's end when the test that started it did not get to stop it.
  const forget = untilWorkerEnd(stop);

  try {
    await waitForHealth(`http://localhost:${port}`, child, output);
  } catch (error) {
    await stop();
    throw error;
  }
  return { hub: { url, widgetOrigin, port, widgetPort, dataDir, output }, env, stop, kill, killFront };
}

/**
 * A server-mode hub behind a small reverse proxy, which can be stopped and started again on the
 * same ports and data, as when its container is replaced. While the hub is gone the proxy answers
 * like Traefik does: 404 with a plain-text body. It can also pass one request through and lose the
 * hub's answer, as when the hub stops right after a request arrived.
 */
interface RestartableHub extends ServerHub {
  /** The hub itself, without the proxy, for the runner. */
  direct: string;
  /** The next POST /api/chat/messages reaches the hub, its answer is lost (502), and the proxy goes down. */
  loseNextChatAnswer(): Promise<void>;
  /** The route to the hub is gone: the proxy answers 404 with text. */
  down(): void;
  up(): void;
  /**
   * Cuts every event stream that goes through the proxy, as a connection that drops does, or as the
   * hub does with a stream that fell behind. The page reconnects.
   */
  cutStreams(): number;
  /** Stops the hub process, keeping its data. */
  kill(): Promise<void>;
  /** Kills the web front alone, as a crash does; the hub goes on. */
  killFront(): void;
  /** Starts it again on the same ports and data; `env` changes some of its settings, as a change of .env does. */
  restart(env?: Record<string, string>): Promise<void>;
  stop(): Promise<void>;
}

export async function startRestartableHub(extraEnv: Record<string, string> = {}): Promise<RestartableHub> {
  requireBuild();
  const temp = tempFolder('pa-e2e-restart-');
  const dataDir = path.join(temp, 'data');
  const [port, widgetPort, proxyPort] = await freePorts(3);
  const ports = { port, widgetPort };
  const url = `http://localhost:${proxyPort}`;
  const extra = { MODE: 'server', DATA_DIR: dataDir, MAX_WORKSPACES: '1000', ...extraEnv };
  let running = await spawnHub(temp, extra, { ...ports, publicOrigin: url });
  let mode: 'up' | 'down' = 'up';
  let lose: (() => void) | null = null;
  /** The event streams going through the proxy now. */
  const streams = new Set<http.ServerResponse>();

  const proxy = http.createServer((req, res) => {
    if (/\/events(\?|$)/.test(req.url ?? '')) {
      streams.add(res);
      res.on('close', () => streams.delete(res));
    }
    const gone = () => {
      if (res.headersSent) return res.destroy();
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('404 page not found\n');
    };
    if (mode === 'down') return gone();
    const losing = lose !== null && req.method === 'POST' && req.url === '/api/chat/messages';
    const upstream = http.request({ host: '127.0.0.1', port: ports.port, method: req.method, path: req.url, headers: req.headers }, (answer) => {
      if (losing) {
        // The hub answered; the answer never reaches the page.
        answer.resume();
        answer.on('end', () => {
          mode = 'down';
          const done = lose;
          lose = null;
          res.writeHead(502, { 'content-type': 'text/html' }).end('<html><body><h1>502 Bad Gateway</h1></body></html>');
          done?.();
        });
        return;
      }
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
      // An answer that breaks off breaks off for the visitor too, as Caddy and Traefik do it.
      answer.on('error', () => res.destroy());
    });
    upstream.on('error', gone);
    // A stream the proxy cut ends at the hub too, as it would when the visitor's connection drops.
    if (streams.has(res)) res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });
  await new Promise<void>((resolve) => proxy.listen(proxyPort, '127.0.0.1', resolve));

  const admin = (...args: string[]): string => {
    const result = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', ADMIN, ...args], { env: running.env, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`admin ${args.join(' ')} failed (${result.status}):\n${result.stderr}`);
    return result.stdout.trim();
  };
  return {
    url,
    direct: `http://localhost:${ports.port}`,
    widgetOrigin: running.hub.widgetOrigin,
    dataDir,
    output: () => running.hub.output(),
    admin,
    loseNextChatAnswer: () => new Promise<void>((resolve) => (lose = resolve)),
    down: () => (mode = 'down'),
    up: () => (mode = 'up'),
    cutStreams: () => {
      const cut = streams.size;
      for (const res of [...streams]) res.destroy();
      return cut;
    },
    kill: () => running.kill(),
    killFront: () => running.killFront(),
    restart: async (env = {}) => {
      Object.assign(extra, env);
      running = await spawnHub(temp, extra, { ...ports, publicOrigin: url });
    },
    stop: async () => {
      proxy.closeAllConnections();
      await new Promise((resolve) => proxy.close(resolve));
      await running.stop();
    },
  };
}

interface WorkerFixtures {
  /** Workspace copied for this worker's hub. Override per file with test.use(). */
  workspaceSource: string;
  hub: RunningHub;
}

export const test = base.extend<{ hubOutputOnFailure: void }, WorkerFixtures>({
  workspaceSource: [FIXTURE_WORKSPACE, { scope: 'worker', option: true }],
  hub: [
    async ({ workspaceSource }, use) => {
      const { hub, stop } = await startHub(workspaceSource);
      await use(hub);
      await stop();
    },
    { scope: 'worker' },
  ],
  // For diagnosing a failure: what the hub printed while the test ran (a worker runs one test at a time).
  hubOutputOnFailure: [
    async ({ hub }, use, testInfo) => {
      const from = hub.output().length;
      await use();
      if (testInfo.status !== testInfo.expectedStatus) {
        await testInfo.attach('hub output', { body: hub.output().slice(from) || '(the hub printed nothing)', contentType: 'text/plain' });
      }
    },
    { auto: true },
  ],
  baseURL: async ({ hub }, use) => {
    await use(hub.url);
  },
});

export { expect } from '@playwright/test';
