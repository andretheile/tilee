// The hub the load benchmark measures: the built hub (hub/dist) as a child process of its own, in
// server mode, on 127.0.0.1 only, with a data folder in the temporary folder. The command never
// takes the address of another hub. 127.0.0.1 is the hub's trusted proxy (TRUSTED_PROXIES), so
// that each stand-in can be given an address of its own in X-Forwarded-For, as the proxy in front
// of a server gives each visitor theirs.
//
// The observer (observer.mjs) is loaded into the hub's process; it writes the main loop's delay,
// the memory and the processor time once a second to a file beside the data folder.

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, '..', '..');
const MAIN = path.join(REPO, 'hub', 'dist', 'main.js');
const OBSERVER = path.join(HERE, 'observer.mjs');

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

/** Whether the built hub is there. */
export function hubBuilt() {
  return fs.existsSync(MAIN);
}

/**
 * The hub's settings: server mode, this machine only, no outside service (no mail, no Telegram, no
 * embedding service, no gallery but the one the build carries), the provisioner's socket in `dir`
 * (nothing sleeps until a provisioner says in its inventory that it starts and stops workspaces).
 */
export function hubEnv({ dir, dataDir, port, widgetPort, accounts, sleepAfterMinutes, gcSeconds }) {
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    MODE: 'server',
    HOST: '127.0.0.1',
    PORT: String(port),
    WIDGET_PORT: String(widgetPort),
    PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
    WIDGET_ORIGIN: `http://127.0.0.1:${widgetPort}`,
    DATA_DIR: dataDir,
    TRUSTED_PROXIES: '127.0.0.1',
    REGISTRATION: 'invite',
    MAX_ACCOUNTS: String(Math.max(1000, accounts + 10)),
    // The places for workspaces the server runs count only for new invitations, which the
    // benchmark does not make; the hub takes at most 1,000.
    MAX_WORKSPACES: String(Math.min(1000, Math.max(8, accounts + 10))),
    PROVISIONER_SOCKET: path.join(dir, 'hub.sock'),
    SLEEP_AFTER: String(sleepAfterMinutes),
    TILEE_LOAD_OBSERVE: path.join(dir, 'observe.jsonl'),
    ...(gcSeconds ? { TILEE_LOAD_GC_SECONDS: String(gcSeconds) } : {}),
  };
  return env;
}

export class HubProcess {
  /**
   * @param {{ dir: string, dataDir: string, accounts: number, sleepAfterMinutes?: number, exposeGc?: boolean, gcSeconds?: number, log?: (line: string) => void }} options
   *   `exposeGc` starts the hub with --expose-gc, so that the observer reads the heap after a
   *   collection, every `gcSeconds` (60 when not given)
   */
  constructor(options) {
    this.options = { sleepAfterMinutes: 1, exposeGc: false, log: () => {}, ...options };
    this.child = null;
    this.exited = null;
    this.log = path.join(options.dir, 'hub.log');
    this.observeFile = path.join(options.dir, 'observe.jsonl');
  }

  get origin() {
    return `http://127.0.0.1:${this.port}`;
  }

  get widgetOrigin() {
    return `http://127.0.0.1:${this.widgetPort}`;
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
    const keep = !newPorts && this.port !== undefined;
    for (let attempt = 1; ; attempt++) {
      if (!keep) {
        this.port = await freePort();
        this.widgetPort = await freePort();
      }
      const from = this.logSize();
      try {
        return await this.startOnce(timeoutMs);
      } catch (error) {
        if (attempt === 5 || !fs.readFileSync(this.log).subarray(from).includes('Port already in use')) throw error;
        await this.stop();
        if (keep) await sleep(attempt * 500);
      }
    }
  }

  async startOnce(timeoutMs) {
    const env = hubEnv({ ...this.options, port: this.port, widgetPort: this.widgetPort });
    const out = fs.openSync(this.log, 'a');
    const started = performance.now();
    const flags = ['--disable-warning=ExperimentalWarning', ...(this.options.exposeGc ? ['--expose-gc'] : []), '--import', OBSERVER];
    const child = spawn(process.execPath, [...flags, MAIN], { cwd: REPO, env, stdio: ['ignore', out, out] });
    fs.closeSync(out);
    this.child = child;
    this.options.log(`  hub started, process ${child.pid}`);
    this.exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
    let gone = null;
    void this.exited.then((how) => (gone = how));
    for (;;) {
      if (gone) throw new Error(`the hub ended before it answered (${gone.signal ?? gone.code}); its log: ${this.log}`);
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
      await sleep(20);
    }
  }

  get pid() {
    return this.child?.pid ?? null;
  }

  /** Ends the hub by its process id: SIGTERM, and SIGKILL after 10 seconds. */
  async stop() {
    const child = this.child;
    if (!child) return;
    this.child = null;
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      const killed = setTimeout(() => child.kill('SIGKILL'), 10_000);
      await this.exited;
      clearTimeout(killed);
    }
    this.options.log(`  hub ended, process ${child.pid}`);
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
    child.kill(signal);
    const killed = setTimeout(() => child.kill('SIGKILL'), 10_000);
    const how = await this.exited;
    clearTimeout(killed);
    this.options.log(`  hub ended by ${signal}, process ${child.pid}`);
    return how;
  }

  /**
   * The hub's open file descriptors (its files, sockets and pipes): from /proc where there is one,
   * else from lsof; null when neither answers.
   */
  openFiles() {
    const pid = this.pid;
    if (!pid) return null;
    try {
      return fs.readdirSync(`/proc/${pid}/fd`).length;
    } catch {
      // No /proc: macOS.
    }
    try {
      const out = execFileSync('lsof', ['-n', '-P', '-p', String(pid), '-F', 'f'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 });
      return out.split('\n').filter((line) => /^f\d+$/.test(line)).length;
    } catch {
      return null;
    }
  }

  /** The size of the hub's log now: where the lines of what comes next begin. */
  logSize() {
    try {
      return fs.statSync(this.log).size;
    } catch {
      return 0;
    }
  }

  /** The hub's own report (load.json), or null before its first. */
  loadReport() {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.options.dataDir, 'load.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  /** The observer's lines from byte `from` on, and where the next read starts. */
  observed(from = 0) {
    let text = '';
    try {
      const fd = fs.openSync(this.observeFile, 'r');
      try {
        const size = fs.fstatSync(fd).size;
        const buffer = Buffer.alloc(Math.max(0, size - from));
        fs.readSync(fd, buffer, 0, buffer.length, from);
        text = buffer.toString('utf8');
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return { lines: [], next: from };
    }
    const end = text.lastIndexOf('\n') + 1;
    const lines = text
      .slice(0, end)
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    return { lines, next: from + Buffer.byteLength(text.slice(0, end)) };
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
 * shared files links its blobs into the boards' folders) counts once.
 */
export function folderBytes(dir) {
  let total = 0;
  const counted = new Set();
  const walk = (at) => {
    let entries;
    try {
      entries = fs.readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        try {
          const stat = fs.statSync(full);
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
  walk(dir);
  return total;
}
