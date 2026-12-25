// The hub a benchmark measures: one of the two servers as a child process of its own, in server mode, on
// 127.0.0.1 only, with a data folder in the temporary folder. The command never takes the address of
// another hub. 127.0.0.1 is the hub's trusted proxy (TRUSTED_PROXIES), so that each stand-in can be given an
// address of its own in X-Forwarded-For, as the proxy in front of a server gives each visitor theirs.
//
// Nothing is loaded into the hub or switched in it: watch.mjs looks at it from outside.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Watch } from './watch.mjs';

export const REPO = fileURLToPath(new URL('../..', import.meta.url));

/** The servers: the hub in Rust, and the one in TypeScript that it takes the place of. The program and its words, and how it is built. */
const PROGRAMS = {
  new: { file: path.join(REPO, 'target', 'release', 'tilee-hub'), start: (file) => [file], build: 'cargo build --release --locked --package tilee-hub, and TILEE_TRIAL=new pnpm native' },
  old: { file: path.join(REPO, 'hub', 'dist', 'main.js'), start: (file) => [process.execPath, file], build: 'pnpm build' },
};
export const SERVERS = Object.keys(PROGRAMS);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A port no one listens on now, of 127.0.0.1. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** How the server is built, when it is not there yet; else null. */
export function missing(server) {
  const { file, build } = PROGRAMS[server];
  return fs.existsSync(file) ? null : build;
}

/** The ports of a hub: the page's, the tiles' and the one for monitoring programs. */
export async function freePorts() {
  return { page: await freePort(), tiles: await freePort(), metrics: await freePort() };
}

/**
 * The hub's settings: server mode, this machine only, no outside service (no mail, no Telegram, no
 * embedding service, no gallery but the one the build carries), the provisioner's socket in `dir`
 * (nothing sleeps until a provisioner says in its inventory that it starts and stops workspaces).
 */
export function hubEnv({ dir, dataDir, ports, accounts }) {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    MODE: 'server',
    HOST: '127.0.0.1',
    PORT: String(ports.page),
    WIDGET_PORT: String(ports.tiles),
    METRICS_PORT: String(ports.metrics),
    PUBLIC_ORIGIN: `http://127.0.0.1:${ports.page}`,
    WIDGET_ORIGIN: `http://127.0.0.1:${ports.tiles}`,
    DATA_DIR: dataDir,
    TRUSTED_PROXIES: '127.0.0.1',
    REGISTRATION: 'invite',
    MAX_ACCOUNTS: String(Math.max(1000, accounts + 10)),
    // The places for workspaces the server runs count only for new invitations, which the
    // benchmark does not make; the hub takes at most 1,000.
    MAX_WORKSPACES: String(Math.min(1000, Math.max(8, accounts + 10))),
    PROVISIONER_SOCKET: path.join(dir, 'hub.sock'),
    SLEEP_AFTER: '1',
  };
}

export class HubProcess {
  /** @param {{ server: 'new' | 'old', dir: string, dataDir: string, accounts: number, log?: (line: string) => void }} options */
  constructor(options) {
    this.options = { log: () => {}, ...options };
    this.child = null;
    this.exited = null;
    this.log = path.join(options.dir, 'hub.log');
    /** What was seen of it from outside, one line a second, over all its starts (watch.mjs). */
    this.lines = [];
    this.watch = null;
  }

  get port() {
    return this.ports.page;
  }

  get origin() {
    return `http://127.0.0.1:${this.port}`;
  }

  get socketPath() {
    return path.join(this.options.dir, 'hub.sock');
  }

  /**
   * Starts the hub; resolves with the milliseconds from the spawn to its first answer. A hub started
   * again keeps its ports, as a server's hub does across a restart, so that the stand-ins find it
   * where it was; with `newPorts` it takes others, for a hub no one stands beside. Another program
   * can take a port in the moment before the hub does: then it is started again, on other ports, or
   * a little later on the ones it keeps.
   */
  async start({ timeoutMs = 120_000, newPorts = false } = {}) {
    if (this.child) throw new Error('the hub runs already');
    const keep = !newPorts && this.ports !== undefined;
    for (let attempt = 1; ; attempt++) {
      if (!keep) this.ports = await freePorts();
      const from = this.logSize();
      try {
        const ms = await this.startOnce(timeoutMs);
        this.watch = new Watch({ pid: this.child.pid, port: this.port, metricsPort: this.ports.metrics });
        this.watch.lines = this.lines;
        return ms;
      } catch (error) {
        if (attempt === 5 || this.logLines(/already in use/i, from).length === 0) throw error;
        await this.stop();
        if (keep) await sleep(attempt * 500);
      }
    }
  }

  async startOnce(timeoutMs) {
    const out = fs.openSync(this.log, 'a');
    const { file, start } = PROGRAMS[this.options.server];
    const [program, ...words] = start(file);
    const started = performance.now();
    const child = spawn(program, words, { cwd: REPO, env: hubEnv({ ...this.options, ports: this.ports }), stdio: ['ignore', out, out] });
    fs.closeSync(out);
    this.child = child;
    this.options.log(`  hub started, process ${child.pid}`);
    this.exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
    let gone = null;
    void this.exited.then((how) => (gone = how));
    for (;;) {
      if (gone) throw new Error(`the hub ended before it answered (${gone.signal ?? gone.code}): ${this.logLines(/./).slice(-3).join(' ')}`);
      try {
        const res = await fetch(`${this.origin}/api/health`, { signal: AbortSignal.timeout(2000) });
        await res.text();
        if (res.ok) return performance.now() - started;
      } catch {
        // Not listening yet.
      }
      if (performance.now() - started > timeoutMs) {
        await this.stop();
        throw new Error(`the hub did not answer within ${timeoutMs / 1000} s; its log: ${this.log}`);
      }
      await sleep(2);
    }
  }

  /** Ends the hub by its process id: SIGTERM, and SIGKILL after 10 seconds. */
  async stop() {
    if (!this.child) return;
    await this.kill('SIGTERM');
  }

  /**
   * Sends the hub `signal` by its process id and waits until it is gone: SIGKILL is a crash, SIGTERM
   * the stop a deployment makes (the hub closes its streams and servers, and ends within 3 seconds).
   * Resolves with how it ended.
   */
  async kill(signal) {
    const child = this.child;
    if (!child) throw new Error('the hub does not run');
    this.child = null;
    await this.watch?.stop();
    this.watch = null;
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    const killed = setTimeout(() => child.kill('SIGKILL'), 10_000);
    const how = await this.exited;
    clearTimeout(killed);
    this.options.log(`  hub ended${signal === 'SIGTERM' ? '' : ` by ${signal}`}, process ${child.pid}`);
    return how;
  }

  /** What was seen of it after `from` (Date.now()). */
  seen(from) {
    return this.lines.filter((line) => line.at > from);
  }

  /** The size of the hub's log now: where the lines of what comes next begin. */
  logSize() {
    try {
      return fs.statSync(this.log).size;
    } catch {
      return 0;
    }
  }

  /** Lines of the hub's log that match `pattern`, from byte `from` on. */
  logLines(pattern, from = 0) {
    try {
      return fs.readFileSync(this.log).subarray(from).toString('utf8').split('\n').filter((line) => pattern.test(line));
    } catch {
      return [];
    }
  }
}

/**
 * The size in bytes of a folder and everything in it. A file with several names (the hub's store of
 * shared files links its blobs into the boards' folders) counts once. It asks for one file after the
 * other without holding up this process, whose stand-ins may be waiting for an answer just then.
 */
export async function folderBytes(dir) {
  let total = 0;
  const counted = new Set();
  const walk = async (at) => {
    let entries;
    try {
      entries = await fs.promises.readdir(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) {
        try {
          const stat = await fs.promises.stat(full);
          const id = `${stat.dev}:${stat.ino}`;
          if (counted.has(id)) continue;
          counted.add(id);
          total += stat.size;
        } catch {
          // Gone meanwhile.
        }
      }
    }
  };
  await walk(dir);
  return total;
}
