import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AccountStore } from '../src/accounts.ts';
import { LOCAL_USER, type HubConfig } from '../src/config.ts';
import type { CheckedUpload } from '../src/snapshots.ts';

export const FIXTURE = fileURLToPath(new URL('./fixtures/workspace', import.meta.url));

/** The web front as `pnpm native` builds it. */
export const FRONT_PROGRAM = fileURLToPath(new URL('../../target/release/tilee-front', import.meta.url));
export const PICTURE_PROGRAM = fileURLToPath(new URL('../../target/release/tilee-picture', import.meta.url));

const created: string[] = [];

/** A fresh copy of the fixture workspace (or an empty directory) in a temp folder. */
export async function tempDir(prefix = 'hub-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  created.push(dir);
  return dir;
}

/**
 * A temp folder in memory (/dev/shm) where the system has one, else as tempDir. For a test that
 * times what the hub does with a database in it: there every write waits for the disk (each
 * commit's fsync, and on a busy disk even a write without one), and on the shared test machine
 * other jobs' image builds keep the disk busy, so such a wait varied by more than what is judged.
 */
export async function memoryDir(prefix = 'hub-test-'): Promise<string> {
  let base = os.tmpdir();
  try {
    await fs.access('/dev/shm', fs.constants.W_OK);
    base = '/dev/shm';
  } catch {
    // No such place here: on disk, as tempDir.
  }
  const dir = await fs.mkdtemp(path.join(base, prefix));
  created.push(dir);
  return dir;
}

export async function copyFixture(): Promise<string> {
  const dir = await tempDir('hub-ws-');
  await fs.cp(FIXTURE, dir, { recursive: true });
  return dir;
}

export async function removeTempDirs(): Promise<void> {
  await Promise.all(created.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
}

export async function writeJson(dir: string, rel: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await fs.writeFile(path.join(dir, rel), typeof value === 'string' ? value : JSON.stringify(value, null, 2));
}

/** An invitation's code, made as the admin CLI does, with places for everyone. */
export function createInvite(accounts: AccountStore, handle: string | null): string {
  const made = accounts.createInvitation({ handle, note: null, madeBy: null, total: 1_000_000, registration: 'invite' });
  if (!made.ok) throw new Error(`no invitation for "${handle}": ${made.reason}`);
  return made.code;
}

/** Whether a server can listen on `port` of this machine right now. */
function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.on('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

let portsGiven = 0;

/**
 * A port for a server the test starts next. Each test process takes its ports from a range of its
 * own (by vitest's number of the process, 250 ports each from 20000), below the ranges systems give
 * to outgoing connections: a port the system picked (`listen(0)`, closed again) was now and then
 * taken by another test file's server, or by a connection, before the test listened on it.
 */
export async function freePort(): Promise<number> {
  const first = 20000 + (Number(process.env.VITEST_POOL_ID ?? 0) % 40) * 250;
  for (;;) {
    const port = first + (portsGiven++ % 250);
    if (await canListen(port)) return port;
  }
}

export function testConfig(workspaceDir: string, dataDir: string, ports = { port: 4400, widgetPort: 4401 }): HubConfig {
  return {
    appName: 'Tilee',
    mode: 'local',
    host: '127.0.0.1',
    extraHosts: [],
    trustedProxies: [],
    clientAddressHeader: null,
    port: ports.port,
    publicOrigin: `http://localhost:${ports.port}`,
    widgetPort: ports.widgetPort,
    widgetOrigin: `http://localhost:${ports.widgetPort}`,
    dataDir,
    workspaces: workspaceDir ? { [LOCAL_USER]: workspaceDir } : {},
    shellDistDir: path.join(dataDir, 'no-shell'),
    shellSourceDir: path.join(dataDir, 'no-shell'),
    dev: false,
    explore: false,
    // The tests of pages need them; the hub's own default is off (e2e/api/sharing/pages-off.test.ts).
    pages: true,
    maxPageAccounts: 5,
    dataLimitBytes: 200 * 1024 * 1024,
    admins: [],
    // Tests make many accounts; the hub's own default of 8 places is tested in e2e/api/entry/places.test.ts.
    maxWorkspaces: 100,
    registration: 'invite',
    // No provisioner unless a test gives one: provisioning.test.ts.
    provisionerSocket: null,
    // No embedding service unless a test of the index gives one (embed.test.ts).
    embedUrl: null,
    // No mail and no privacy notice unless a test of mail gives them (mail-world.ts).
    mail: null,
    privacyFile: null,
    workers: 2,
    frontProgram: FRONT_PROGRAM,
    pictureProgram: PICTURE_PROGRAM,
  };
}

export async function waitFor<T>(check: () => T | undefined | Promise<T | undefined>, timeoutMs = 4000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** A server-mode config: accounts in dataDir, no workspace folder. */
export function serverConfig(dataDir: string, ports = { port: 4400, widgetPort: 4401 }): HubConfig {
  return { ...testConfig('', dataDir, ports), mode: 'server' };
}

/** The `name=value` part of each Set-Cookie header, and the full headers. */
export function cookiesFrom(res: Response): { cookie: string; raw: string[] } {
  const raw = res.headers.getSetCookie();
  return { cookie: raw.map((c) => c.split(';')[0]).join('; '), raw };
}

/**
 * The id that a test's account with this handle has: a lasting number as the hub draws them, but the same
 * one in every test, so that a test can name the account of `anna` before it is made and after it is gone.
 * `draw` counts the numbers drawn for one account: one that comes back under the handle of an account that
 * is gone gets `idFor(handle, 1)`.
 */
export function idFor(handle: string, draw = 0): string {
  // A test that asks for the number of a number would look where nothing is, and pass.
  if (/^\d{15}$/.test(handle)) throw new Error(`${handle} is the number of an account, not a handle`);
  const drawn = createHash('sha256').update(`${draw} ${handle}`).digest().readBigUInt64BE();
  return String(100_000_000_000_000n + (drawn % 900_000_000_000_000n));
}

/** Files of a small board, as a runner would upload them. */
export function boardFiles(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    'board.json': JSON.stringify({ version: 1, title: 'Snapshot board', pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }] }),
    'theme.json': JSON.stringify({ version: 1, mode: 'dark' }),
    'widgets/todo/index.html': '<!doctype html><p>todo v1</p>',
    'widgets/todo/widget.json': JSON.stringify({ version: 1, title: 'Todo', refresh: { command: './refresh.mjs', every: '15m' } }),
    'widgets/notes/index.html': '<!doctype html><p>notes</p>',
    'widgets/notes/widget.json': JSON.stringify({ version: 1, title: 'Notes' }),
    ...overrides,
  };
}

export interface Received {
  event: string;
  data: unknown;
}

export interface EventStream {
  events: Received[];
  /** Resolves when the stream ends, from either side. */
  ended: Promise<void>;
  close(): void;
  waitFor(predicate: (e: Received) => boolean, timeoutMs?: number): Promise<Received>;
}

/** Reads a server-sent event stream in the background. */
export async function openEvents(url: string, headers: Record<string, string> = {}): Promise<EventStream> {
  const controller = new AbortController();
  const res = await fetch(url, { signal: controller.signal, headers });
  return readEvents(res, controller);
}

/** Reads the event stream of a response, from fetch or from app.request with `controller`'s signal. */
export async function readEvents(res: Response, controller: AbortController): Promise<EventStream> {
  if (!res.ok || !/^text\/event-stream/.test(res.headers.get('content-type') ?? '')) {
    throw new Error(`not an event stream: ${res.status} ${await res.text()}`);
  }
  const events: Received[] = [];
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  const ended = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += value;
        let index: number;
        while ((index = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          let event = 'message';
          let data = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event: ')) event = line.slice(7);
            else if (line.startsWith('data: ')) data += line.slice(6);
          }
          if (data) events.push({ event, data: JSON.parse(data) });
        }
      }
    } catch {
      // Aborted.
    }
  })();
  return {
    events,
    ended,
    close: () => controller.abort(),
    waitFor: (predicate, timeoutMs = 4000) => waitFor(() => events.find(predicate), timeoutMs),
  };
}

/**
 * A moment by the clock, and how long this thread had waited for a processor until then (Linux
 * counts it in /proc/thread-self/schedstat; 0 where the system does not). The difference of two is
 * what a busy machine added to the time between them: for a test that judges how long the hub
 * waits on purpose, apart from how long the machine kept it waiting (main-loop.test.ts reads the
 * same count).
 */
export interface Moment {
  at: number;
  waited: number;
}

export function moment(): Moment {
  let waited = 0;
  try {
    const fields = readFileSync('/proc/thread-self/schedstat', 'latin1').trim().split(/\s+/);
    waited = Number(fields[1]) / 1e6 || 0;
  } catch {
    waited = 0;
  }
  return { at: performance.now(), waited };
}

/** SHA-256 of a text, as the names in the store of the boards' files are. */
export const hashOf = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** The path of the store's copy of a text. */
export const storedCopyOf = (dataDir: string, text: string): string => path.join(dataDir, 'snapshots', 'blobs', hashOf(text).slice(0, 2), hashOf(text));

/** The upload with one more file that no disk takes (its name is too long), so that writing it fails after the others. */
export const unwritable = (upload: CheckedUpload): CheckedUpload => ({ ...upload, files: [...upload.files, [`widgets/${'x'.repeat(300)}/index.html`, '']] });

/** The body of a site's upload, as the runner makes it. */
export function siteUploadBody(upload: { commit: string | null; hash: string; manifestText: string; files: { path: string; bytes: Uint8Array }[] }): Buffer {
  const header = JSON.stringify({ version: 1, commit: upload.commit ?? '', hash: upload.hash, site: upload.manifestText, files: upload.files.map((f) => ({ path: f.path, size: f.bytes.length })) });
  return Buffer.concat([Buffer.from(`${header}\n`), ...upload.files.map((f) => Buffer.from(f.bytes))]);
}
