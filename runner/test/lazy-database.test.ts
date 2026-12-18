// Lazy PostgreSQL database creation:
// - A new workspace starts in state `absent` with zero database files and no postgres process.
// - An existing cluster starts right away on startup (a workspace that has a database keeps it untouched).
// - Each first need creates the database once, deduplicating concurrent callers:
//   * DatabaseLink.ensure() + BoardSocket POST /runner/db/ensure (builder/script allowed, assistant refused)
//   * RefreshScheduler (refresh.database: true) & Jobs (jobs.<name>.database: true)
//   * Manifest declaring queries / database: true (readRefreshEntries().needsDatabase)
//   * board-db ensure via db-only .control.sock (used by scripts/restore-database)
// - board-db drop-empty refuses when objects exist, removes cluster & returns to `absent` when empty.
// - Queries against an absent DB answer empty rows without creating it; info() reports
//   present: false; Allowance reports database: 0 and databasePresent: false without error; scripts
//   (backup, restore-database, ws --drop-empty-database) handle absent DBs cleanly.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { BoardSocket, DB_ENSURE_PATH } from '../src/board-socket.ts';
import { DatabaseLink, NO_DATABASE, socketAt, type Database, type DbState } from '../src/db.ts';
import type { HubClient } from '../src/hub.ts';
import { jobDigest, Jobs } from '../src/jobs.ts';
import { manifestNeedsDatabase, readConnect, readJob, readRefreshEntries } from '../src/manifest.ts';
import { RefreshScheduler } from '../src/scheduler.ts';
import { Allowance } from '../src/usage.ts';
import { agentWorkspace, startAgentRunner } from './agents-helpers.ts';
import { cleanupTmp, commitAll, memoryLogger, runBoard, RUNNER_DIR, TEMPLATE_DIR, tmpDir, until, write, writeWorkspace } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const BOARD_DB = path.join(RUNNER_DIR, 'exec', 'board-db');
const REPO_ROOT = path.resolve(RUNNER_DIR, '..');
const python = process.env.BOARD_PYTHON ?? 'python3';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

function fakeDatabaseLink() {
  const toRunner = new PassThrough();
  const fromRunner = new PassThrough();
  const runnerSide = Duplex.from({ readable: toRunner, writable: fromRunner } as unknown as Parameters<typeof Duplex.from>[0]);
  const log = memoryLogger();
  const db = new DatabaseLink({ channel: runnerSide, open: socketAt('/nonexistent'), log });
  const requests: Array<Record<string, unknown>> = [];
  let buf = '';
  fromRunner.setEncoding('utf8').on('data', (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (line.trim()) requests.push(JSON.parse(line) as Record<string, unknown>);
    }
  });
  const say = (obj: unknown) => toRunner.write(`${JSON.stringify(obj)}\n`);
  return { db, requests, say, log };
}

function httpOverSocket(socketPath: string, method: string, reqPath: string): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, path: reqPath, method }, (res) => {
      let data = '';
      res.setEncoding('utf8').on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(data || '{}') as Record<string, unknown> }));
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * runner/exec/board-db's real supervisor loop, state.json, channel protocol and control socket, with
 * a stand-in for initdb, the server, the set-up and the look into the database, each of which writes
 * what it did, and whether the server listened alone then (in db's own folder), to an events file.
 */
interface Harness {
  root: string;
  volume: string;
  sockDir: string;
  events(): Array<Record<string, unknown>>;
  clearEvents(): void;
  state(): string;
  waitState(state: string): Promise<void>;
  control(payload: Record<string, unknown>): Record<string, unknown>;
  /** The same, without waiting: it answers when board-db has answered. */
  controlLater(payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  stop(): void;
  /** With `runner`: the runner's end of the channel, and every line board-db sent on it. */
  runner?: { send(obj: Record<string, unknown>): void; lines: Array<Record<string, unknown>> };
}

const HARNESS = `
import importlib.machinery, importlib.util, json, os, socket, sys

loader = importlib.machinery.SourceFileLoader("boarddb", sys.argv[1])
spec = importlib.util.spec_from_loader("boarddb", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)

m.VOLUME = sys.argv[2]
m.CLUSTER = os.path.join(m.VOLUME, m.MAJOR)
m.SOCKET_DIR = sys.argv[3]
m.SOCKET = os.path.join(m.SOCKET_DIR, ".s.PGSQL.5432")
m.CONTROL_SOCKET = os.path.join(m.SOCKET_DIR, ".control.sock")
m.STATE_FILE = os.path.join(m.SOCKET_DIR, "state.json")
m.ALONE_DIR = os.path.join(m.SOCKET_DIR, ".alone")
m.mounted = lambda p: True
EVENTS = sys.argv[4]
FAIL = int(sys.argv[5])
m.RETRY_SECONDS = float(sys.argv[6])

def ev(**k):
    with open(EVENTS, "a") as f:
        f.write(json.dumps(k) + "\\n")

objects_flag = os.path.join(m.VOLUME, ".fake-objects")
# Objects that only the look alone finds: made between the open look and the close.
alone_objects_flag = os.path.join(os.path.dirname(m.VOLUME), "objects-when-alone")
slow_flag = os.path.join(os.path.dirname(m.VOLUME), "slow-setup")
init_count_file = os.path.join(os.path.dirname(m.VOLUME), "init-count")
fail_count_file = os.path.join(os.path.dirname(m.VOLUME), "fail-count")

def fake_first_setup(log):
    if os.path.exists(slow_flag):
        import time
        time.sleep(1.0)
    failed = int(open(fail_count_file).read()) if os.path.exists(fail_count_file) else 0
    if failed < FAIL:
        with open(fail_count_file, "w") as f:
            f.write(str(failed + 1))
        return "the first set-up of the database failed: initdb: could not create directory (stand-in)"
    os.makedirs(m.CLUSTER, exist_ok=True)
    with open(os.path.join(m.CLUSTER, "PG_VERSION"), "w") as f:
        f.write(m.MAJOR + "\\n")
    n = int(open(init_count_file).read()) + 1 if os.path.exists(init_count_file) else 1
    with open(init_count_file, "w") as f:
        f.write(str(n))
    return None

servers = []

class FakeServer:
    def __init__(self):
        self.running = False
        self.alone = False
        self.socket = m.SOCKET
        servers.append(self)
    def start(self, alone=False):
        self.running = True
        self.alone = alone
        self.socket = os.path.join(m.ALONE_DIR if alone else m.SOCKET_DIR, ".s.PGSQL.5432")
        ev(ev="start", alone=alone)
    def wait_ready(self):
        return None
    def alive(self):
        return self.running
    def stop(self, seconds=15):
        if self.running:
            ev(ev="stop")
        self.running = False
    def last(self, n=4):
        return ""

class FakeWatchdog:
    def look(self): pass
    def drop(self): pass
    def end_sessions(self, u): return {"ended": 0, "left": 0}
    # What the assistant's requests are answered with, and that the server ran then.
    def assistant(self, req):
        running = bool(servers) and servers[-1].running and not servers[-1].alone
        ev(ev="assistant", running=running)
        return {"results": [], "serverRan": running}

def alone():
    return bool(servers) and servers[-1].running and servers[-1].alone

def fake_setup(path=None):
    ev(ev="setup", path=path, whileAlone=alone())

def fake_objects(path=None):
    ev(ev="look", path=path, whileAlone=alone())
    if os.path.exists(objects_flag) or (alone() and os.path.exists(alone_objects_flag)):
        return ["table public.runs"]
    return []

# A loop that is slow to take what waits (the drain right after a making): it holds there, so that
# whatever is answered before the drain reaches its caller first.
slow_drain_flag = os.path.join(os.path.dirname(m.VOLUME), "slow-drain")
real_next_requests = m.next_requests
def held_next_requests(channel, control, timeout):
    if timeout == 0 and os.path.exists(slow_drain_flag):
        import time
        time.sleep(1.5)
    return real_next_requests(channel, control, timeout)
m.next_requests = held_next_requests

m.first_setup = fake_first_setup
m.Server = FakeServer
m.Watchdog = FakeWatchdog
m.setup = fake_setup
m.workspace_database_objects = fake_objects

# With a path, the runner's channel: board-db serves the one connection made to it there.
RUNNER = sys.argv[7] if len(sys.argv) > 7 else ""
if RUNNER:
    listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    listener.bind(RUNNER)
    listener.listen(1)
    conn, _ = listener.accept()
    listener.close()
    m.serve(os.dup(conn.fileno()))
else:
    m.serve(None)
`;

const CONTROL = `
import importlib.machinery, importlib.util, json, sys
loader = importlib.machinery.SourceFileLoader("boarddb", sys.argv[1])
spec = importlib.util.spec_from_loader("boarddb", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)
m.CONTROL_SOCKET = sys.argv[2]
print(json.dumps(m.control_call(json.loads(sys.argv[3]))))
`;

let harnesses = 0;
async function startHarness(opts: { failFirstSetups?: number; retrySeconds?: number; runner?: boolean } | Harness = {}): Promise<Harness> {
  const reuse = 'volume' in opts ? opts : null;
  const root = reuse?.root ?? tmpDir('board-db-lazy-');
  const volume = reuse?.volume ?? path.join(root, 'vol');
  const sockDir = reuse?.sockDir ?? path.join(root, 'sock');
  if (!reuse) {
    fs.mkdirSync(volume, { mode: 0o700 });
    fs.mkdirSync(sockDir, { mode: 0o750 });
  }
  const eventsFile = path.join(root, `events-${++harnesses}.jsonl`);
  const fail = 'failFirstSetups' in opts && opts.failFirstSetups ? opts.failFirstSetups : 0;
  const retry = 'retrySeconds' in opts && opts.retrySeconds !== undefined ? opts.retrySeconds : 60;
  const runnerPath = 'runner' in opts && opts.runner ? path.join(root, `runner-${harnesses}.sock`) : '';
  const proc = spawn(python, ['-I', '-B', '-c', HARNESS, BOARD_DB, volume, sockDir, eventsFile, String(fail), String(retry), ...(runnerPath ? [runnerPath] : [])], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  proc.stderr.setEncoding('utf8').on('data', (c: string) => (stderr += c));
  const exited = new Promise<void>((resolve) => proc.on('exit', () => resolve()));
  cleanups.push(async () => {
    proc.kill('SIGTERM');
    await exited;
  });
  const stateFile = path.join(sockDir, 'state.json');
  const controlSock = path.join(sockDir, '.control.sock');
  const state = () => {
    try {
      return String(JSON.parse(fs.readFileSync(stateFile, 'utf8')).state);
    } catch {
      return '';
    }
  };
  const h: Harness = {
    root,
    volume,
    sockDir,
    events: () => (fs.existsSync(eventsFile) ? fs.readFileSync(eventsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : []),
    clearEvents: () => fs.rmSync(eventsFile, { force: true }),
    state,
    waitState: async (wanted: string) => {
      for (let i = 0; i < 100; i++) {
        if (state() === wanted) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`board-db did not reach ${wanted} (it is ${state()}): ${stderr.slice(-2000)}`);
    },
    controlLater: (payload) =>
      new Promise((resolve) => {
        const child = spawn(python, ['-I', '-B', '-c', CONTROL, BOARD_DB, controlSock, JSON.stringify(payload)], { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        child.stdout.setEncoding('utf8').on('data', (c: string) => (out += c));
        child.on('close', () => resolve(JSON.parse(out || '{}') as Record<string, unknown>));
      }),
    control: (payload) => {
      const r = spawnSync(python, ['-I', '-B', '-c', CONTROL, BOARD_DB, controlSock, JSON.stringify(payload)], { encoding: 'utf8', timeout: 10_000 });
      expect(r.status, r.stderr + stderr.slice(-2000)).toBe(0);
      return JSON.parse(r.stdout) as Record<string, unknown>;
    },
    stop: () => {
      proc.kill('SIGTERM');
      spawnSync('sleep', ['0.3']);
    },
  };
  // A fresh start: the state file of an earlier one is not this one's.
  if (reuse) fs.rmSync(stateFile, { force: true });
  if (runnerPath) {
    for (let i = 0; i < 100 && !fs.existsSync(runnerPath); i++) await new Promise((r) => setTimeout(r, 50));
    const sock = net.connect(runnerPath);
    await new Promise<void>((resolve, reject) => sock.once('connect', () => resolve()).once('error', reject));
    const lines: Array<Record<string, unknown>> = [];
    let buf = '';
    sock.setEncoding('utf8').on('data', (c: string) => {
      buf += c;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (line.trim()) lines.push(JSON.parse(line) as Record<string, unknown>);
      }
    });
    cleanups.push(() => sock.destroy());
    h.runner = { send: (obj) => sock.write(`${JSON.stringify(obj)}\n`), lines };
  }
  for (let i = 0; i < 100 && !(fs.existsSync(stateFile) && fs.existsSync(controlSock)); i++) await new Promise((r) => setTimeout(r, 50));
  if (!fs.existsSync(stateFile) || !fs.existsSync(controlSock)) throw new Error(`board-db did not start: ${stderr.slice(-2000)}`);
  return h;
}

describe('lazy PostgreSQL database in runner', () => {
  it('answers queries with empty rows, info with present=false, and size=0 while absent without creating DB', async () => {
    const { db, requests, say } = fakeDatabaseLink();
    say({ state: 'absent', message: 'no database yet' });
    await db.settled(500);
    expect(db.state).toEqual({ state: 'absent', message: 'no database yet' });

    const ans = await db.query('select 1', [], {});
    expect(ans).toEqual({ columns: [], rows: [], more: false });

    const info = await db.info();
    expect(info).toEqual({ tables: [], bytes: 0, present: false });

    expect(await db.size()).toBe(0);
    // No ensure request was ever sent by read-only queries/info/size.
    expect(requests).toEqual([]);
  });

  it('deduplicates concurrent ensure() calls so initdb runs once and notifies state listeners', async () => {
    const { db, requests, say } = fakeDatabaseLink();
    const seenStates: string[] = [];
    db.onStateChange((s: DbState) => seenStates.push(s.state));
    say({ state: 'absent', message: 'no database yet' });
    await db.settled(500);

    // Fire three concurrent ensure() calls at the exact same moment.
    const p1 = db.ensure();
    const p2 = db.ensure();
    const p3 = db.ensure();

    await new Promise((r) => setTimeout(r, 20));
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ ensure: true });

    say({ state: 'starting', message: '' });
    say({ state: 'ready', message: '' });
    say({ id: requests[0]!.id, ok: true, state: 'ready', created: true });

    const results = await Promise.all([p1, p2, p3]);
    expect(results).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(seenStates).toEqual(['absent', 'starting', 'ready']);
    // Subsequent ensure() is an instant no-op.
    expect(await db.ensure()).toEqual({ ok: true });
    expect(requests).toHaveLength(1);
  });

  it('a project\'s schema is a first need: on a workspace without a database it is made first, then the schema', async () => {
    const { db, requests, say } = fakeDatabaseLink();
    say({ state: 'absent', message: 'no database yet' });
    await db.settled(500);
    const made = db.createSchema!('coach');
    await new Promise((r) => setTimeout(r, 20));
    // The making first, nothing of the schema before it answers.
    expect(requests).toEqual([expect.objectContaining({ ensure: true })]);
    say({ state: 'starting', message: '' });
    say({ state: 'ready', message: '' });
    say({ id: requests[0]!.id, ok: true, state: 'ready', created: true });
    await until(() => requests.length === 2, 2000);
    expect(requests[1]).toMatchObject({ schema: 'coach' });
    say({ id: requests[1]!.id, schema: 'coach' });
    await made;
    // A database that cannot be made says why, and no schema is asked for.
    const gone = fakeDatabaseLink();
    gone.say({ state: 'absent', message: 'no database yet' });
    await gone.db.settled(500);
    const refused = gone.db.createSchema!('coach');
    await new Promise((r) => setTimeout(r, 20));
    gone.say({ id: gone.requests[0]!.id, ok: false, error: 'the volume is full' });
    await expect(refused).rejects.toThrow('the volume is full');
    expect(gone.requests.map((r) => Object.keys(r).filter((k) => k !== 'id'))).toEqual([['ensure']]);
  });

  it('after a failed making, ensure() asks the supervisor again; a supervisor that went away is not asked', async () => {
    const { db, requests, say } = fakeDatabaseLink();
    say({ state: 'absent', message: 'no database yet' });
    await new Promise((r) => setTimeout(r, 10));
    const first = db.ensure();
    await new Promise((r) => setTimeout(r, 10));
    say({ state: 'starting', message: '' });
    say({ state: 'failed', message: 'the first set-up of the database failed: no space' });
    say({ id: requests[0]!.id, ok: false, state: 'failed', error: 'the first set-up of the database failed: no space' });
    expect(await first).toEqual({ ok: false, error: 'the first set-up of the database failed: no space' });
    expect(db.hasDatabase).toBe(false);
    const second = db.ensure();
    await new Promise((r) => setTimeout(r, 10));
    expect(requests).toHaveLength(2);
    say({ state: 'starting', message: '' });
    expect(db.hasDatabase).toBe(false);
    say({ state: 'ready', message: '' });
    say({ id: requests[1]!.id, ok: true, state: 'ready', created: true });
    expect(await second).toEqual({ ok: true });
    expect(db.hasDatabase).toBe(true);
  });

  it('a database being made, or whose making failed, is not counted as there; an existing one that starts is', async () => {
    const made = fakeDatabaseLink();
    made.say({ state: 'absent', message: 'no database yet' });
    await new Promise((r) => setTimeout(r, 10));
    expect(made.db.hasDatabase).toBe(false);
    made.say({ state: 'starting', message: '' });
    await new Promise((r) => setTimeout(r, 10));
    expect(made.db.hasDatabase).toBe(false);
    made.say({ state: 'failed', message: 'x' });
    await new Promise((r) => setTimeout(r, 10));
    expect(made.db.hasDatabase).toBe(false);
    const existing = fakeDatabaseLink();
    existing.say({ state: 'starting', message: '' });
    await new Promise((r) => setTimeout(r, 10));
    expect(existing.db.hasDatabase).toBe(true);
  });

  it('reports databasePresent=false while absent and immediately re-reports when database becomes ready', async () => {
    const reports: Array<{ files: number; database: number; databasePresent?: boolean; limit: number; over: boolean }> = [];
    let present = false;
    let dbBytes = 0;
    const allowance = new Allowance({
      limit: 1024 * 1024 * 1024,
      filesDir: null,
      filesState: 'ready',
      walk: async () => ({ bytes: 0, entries: 0, unreadable: 0, examples: [], truncated: null }),
      databaseSize: async () => (present ? dbBytes : 0),
      databasePresent: () => present,
      report: async (u) => {
        reports.push({ ...u });
      },
      log: memoryLogger(),
    });
    cleanups.push(() => allowance.stop());

    await allowance.measureAll();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ files: 0, database: 0, databasePresent: false, over: false });

    // Database gets created lazily.
    present = true;
    dbBytes = 8_500_000;
    await allowance.refreshDatabase();
    expect(reports).toHaveLength(2);
    expect(reports[1]).toEqual({ files: 0, database: 8_500_000, limit: 1024 * 1024 * 1024, over: false });

    // Database gets dropped via --drop-empty-database.
    present = false;
    dbBytes = 0;
    await allowance.refreshDatabase();
    expect(reports).toHaveLength(3);
    expect(reports[2]).toMatchObject({ files: 0, database: 0, databasePresent: false, over: false });
  });

  it('detects database declarations in manifests (queries, refresh.database, jobs.*.database, connect.database)', async () => {
    expect(manifestNeedsDatabase({ title: 'Plain' })).toBe(false);
    expect(manifestNeedsDatabase({ title: 'Embed', kind: 'embed', queries: { q: { sql: 'select 1', params: [] } } })).toBe(false);
    expect(manifestNeedsDatabase({ title: 'Site', kind: 'site', queries: { q: { sql: 'select 1', params: [] } } })).toBe(false);
    expect(manifestNeedsDatabase({ title: 'Q', queries: { runs: { sql: 'select 1', params: [] } } })).toBe(true);
    expect(manifestNeedsDatabase({ title: 'R', refresh: { command: './r.mjs', every: '5m', database: true } })).toBe(true);
    expect(manifestNeedsDatabase({ title: 'J', jobs: { import: { command: './j.mjs', title: 'Import', database: true } } })).toBe(true);
    expect(manifestNeedsDatabase({ title: 'C', connect: { command: './c.mjs', database: true } })).toBe(true);

    const dir = tmpDir('manifest-db-');
    const widgetDir = path.join(dir, 'widgets', 'tracker');
    fs.mkdirSync(widgetDir, { recursive: true });
    fs.writeFileSync(path.join(widgetDir, 'refresh.mjs'), '#!/usr/bin/env node\n', { mode: 0o755 });
    fs.writeFileSync(
      path.join(widgetDir, 'widget.json'),
      JSON.stringify({ version: 1, title: 'Tracker', refresh: { command: './refresh.mjs', every: '5m', database: true } }),
    );
    const scanned = await readRefreshEntries(dir);
    expect(scanned.needsDatabase).toBe(true);
    const entry = scanned.entries.get('tracker');
    expect(entry && !('error' in entry) && entry.database).toBe(true);
  });

  it('a "database" that is not true or false makes the runner refuse that script: a refresh, a job and a connect script alike', async () => {
    const dir = tmpDir('manifest-db-bad-');
    const widgetDir = path.join(dir, 'widgets', 'odd');
    fs.mkdirSync(widgetDir, { recursive: true });
    for (const f of ['refresh.mjs', 'job.mjs', 'connect.mjs']) fs.writeFileSync(path.join(widgetDir, f), '#!/usr/bin/env node\n', { mode: 0o755 });
    fs.writeFileSync(
      path.join(widgetDir, 'widget.json'),
      JSON.stringify({ version: 1, title: 'Odd', refresh: { command: './refresh.mjs', every: '5m', database: 'yes' }, jobs: { all: { command: './job.mjs', database: 1 } }, connect: { command: './connect.mjs', database: 'yes' } }),
    );
    const refresh = (await readRefreshEntries(dir)).entries.get('odd');
    expect(refresh && 'error' in refresh && refresh.error).toContain('"refresh.database" is true');
    expect(await readJob(dir, 'odd', 'all')).toMatchObject({ error: expect.stringContaining('"jobs.all.database"') });
    expect(await readConnect(dir, 'odd')).toMatchObject({ error: expect.stringContaining('"connect.database"') });
  });

  it('calls ensureDatabase before launching refresh scripts and jobs declaring database: true', async () => {
    let ensureCalls = 0;
    const launched: string[] = [];
    const scheduler = new RefreshScheduler({
      launch: (spec) => {
        launched.push(spec.widget);
        return { done: Promise.resolve({ code: 0, signal: null, stderr: '' }), kill: () => {} };
      },
      log: memoryLogger(),
      onStatus: () => {},
      ensureDatabase: async () => {
        ensureCalls += 1;
        return { ok: true };
      },
    });
    cleanups.push(() => scheduler.stop());
    scheduler.sync(
      new Map([
        ['plain', { widget: 'plain', command: './r.mjs', script: '/tmp/r.mjs', args: [], cwd: '/tmp', everyMs: 60_000, secrets: [] }],
        ['withdb', { widget: 'withdb', command: './r.mjs', script: '/tmp/r.mjs', args: [], cwd: '/tmp', everyMs: 60_000, secrets: [], database: true }],
      ]),
    );
    await scheduler.runNow('plain');
    expect(ensureCalls).toBe(0);
    await scheduler.runNow('withdb');
    expect(ensureCalls).toBe(1);
    expect(launched).toEqual(['plain', 'withdb']);

    // Jobs with database: true also call ensureDatabase() before running.
    let jobEnsureCalls = 0;
    const events: unknown[] = [];
    const scriptDir = tmpDir('job-db-');
    const jobScript = path.join(scriptDir, 'job.sh');
    fs.writeFileSync(jobScript, '#!/bin/sh\necho \'{"done":true,"message":"ok"}\'\n', { mode: 0o755 });
    const spec = { widget: 'tracker', job: 'backfill', command: './job.sh', script: jobScript, args: [], cwd: scriptDir, title: 'Backfill', limitMs: 60_000, secrets: [], database: true };
    const jobs = new Jobs({
      read: async () => spec,
      env: () => ({ PATH: process.env.PATH ?? '/usr/bin:/bin' }),
      secrets: null,
      refusal: () => null,
      ensureDatabase: async () => {
        jobEnsureCalls += 1;
        return { ok: true };
      },
      settle: async () => {},
      post: async (_id, ev) => {
        events.push(ev);
      },
      log: memoryLogger(),
    });
    cleanups.push(() => jobs.shutdown());
    const startRes = await jobs.start({ id: 'job_db_1', widget: 'tracker', job: 'backfill', digest: jobDigest(spec) });
    expect(startRes.ok).toBe(true);
    await new Promise((r) => setTimeout(r, 250));
    expect(jobEnsureCalls).toBe(1);
  });

  it('allows POST /runner/db/ensure for builder runs and scripts, refuses assistant runs', async () => {
    let ensureCalls = 0;
    let placementMode: 'builder' | 'assistant' | 'script' = 'builder';
    const socket = new BoardSocket({
      listen: null,
      inner: null,
      decide: () =>
        placementMode === 'script'
          ? { kind: 'script', script: { widget: 'tracker', kind: 'refresh', pid: process.pid } }
          : { kind: 'run', run: { run: 'r1', mode: placementMode, agent: 'claude', pids: [process.pid], token: 'tok' } },
      hub: {} as HubClient,
      workspaceToken: 'wtok',
      ensureDatabase: async () => {
        ensureCalls += 1;
        return { ok: true };
      },
      log: memoryLogger(),
    });
    await socket.start();
    cleanups.push(() => socket.stop());

    placementMode = 'assistant';
    const assistantRes = await httpOverSocket(socket.path, 'POST', DB_ENSURE_PATH);
    expect(assistantRes.status).toBe(403);
    expect(ensureCalls).toBe(0);

    placementMode = 'builder';
    const builderRes = await httpOverSocket(socket.path, 'POST', DB_ENSURE_PATH);
    expect(builderRes.status).toBe(200);
    expect(builderRes.body).toEqual({ ok: true });
    expect(ensureCalls).toBe(1);

    placementMode = 'script';
    const scriptRes = await httpOverSocket(socket.path, 'POST', DB_ENSURE_PATH);
    expect(scriptRes.status).toBe(200);
    expect(ensureCalls).toBe(2);
  });

  it('board-db starts absent on an empty volume, creates on ensure, refuses drop-empty when non-empty, and drops when empty', async () => {
    const h = await startHarness();
    // 1. Fresh workspace starts absent with zero files in volume, and no server was started.
    expect(h.state()).toBe('absent');
    expect(fs.readdirSync(h.volume)).toEqual([]);
    expect(h.events()).toEqual([]);

    // 2. drop-empty when already absent is a safe no-op.
    expect(h.control({ drop_empty: true })).toMatchObject({ ok: true, dropped: false });

    // 3. ensure creates and starts the DB once; second ensure is idempotent.
    expect(h.control({ ensure: true })).toMatchObject({ ok: true, state: 'ready', created: true });
    expect(h.state()).toBe('ready');
    expect(fs.existsSync(path.join(h.volume, '17', 'PG_VERSION'))).toBe(true);
    expect(h.control({ ensure: true })).toMatchObject({ ok: true, state: 'ready', created: false });
    expect(fs.readFileSync(path.join(h.root, 'init-count'), 'utf8').trim()).toBe('1');

    // 4. drop-empty refuses when objects exist in the DB!
    fs.writeFileSync(path.join(h.volume, '.fake-objects'), '1');
    const refused = h.control({ drop_empty: true });
    expect(refused.ok).toBe(false);
    expect(String(refused.error)).toContain('not empty');
    expect(String(refused.error)).toContain('public.runs');
    expect(fs.existsSync(path.join(h.volume, '17', 'PG_VERSION'))).toBe(true);
    expect(h.state()).toBe('ready');

    // 5. drop-empty succeeds when DB is empty, deletes cluster, and returns to absent!
    fs.unlinkSync(path.join(h.volume, '.fake-objects'));
    const dropped = h.control({ drop_empty: true });
    expect(dropped).toMatchObject({ ok: true, dropped: true });
    expect(fs.existsSync(path.join(h.volume, '17'))).toBe(false);
    expect(h.state()).toBe('absent');
  });

  it('the roles and the guard are set up while the server listens alone, in db\'s own folder; the workspace\'s socket opens only after, also at a later start', async () => {
    const h = await startHarness();
    expect(h.control({ ensure: true })).toMatchObject({ ok: true, created: true });
    // Started alone, set up there (and nowhere else), stopped, and only then started on the
    // workspace's socket.
    expect(h.events()).toEqual([
      { ev: 'start', alone: true },
      { ev: 'setup', path: path.join(h.sockDir, '.alone', '.s.PGSQL.5432'), whileAlone: true },
      { ev: 'stop' },
      { ev: 'start', alone: false },
    ]);
    // The folder it listened in is db's alone.
    expect(fs.statSync(path.join(h.sockDir, '.alone')).mode & 0o777).toBe(0o700);
    h.stop();
    // A later start of a workspace that has its database: the same order, before anything is open.
    const again = await startHarness(h);
    await again.waitState('ready');
    expect(again.events()).toEqual([
      { ev: 'start', alone: true },
      { ev: 'setup', path: path.join(h.sockDir, '.alone', '.s.PGSQL.5432'), whileAlone: true },
      { ev: 'stop' },
      { ev: 'start', alone: false },
    ]);
  });

  it('a drop looks first while the database is open and refuses at once, ending nobody\'s session; only when that look found nothing does it close, look again alone, and remove', async () => {
    const h = await startHarness();
    expect(h.control({ ensure: true })).toMatchObject({ ok: true });
    const open = path.join(h.sockDir, '.s.PGSQL.5432');
    const alone = path.join(h.sockDir, '.alone', '.s.PGSQL.5432');
    // Something there: refused at once, with the server never stopped (no session ended).
    h.clearEvents();
    fs.writeFileSync(path.join(h.volume, '.fake-objects'), '1');
    expect(h.control({ drop_empty: true })).toMatchObject({ ok: false, error: expect.stringContaining('not empty') });
    expect(h.events()).toEqual([{ ev: 'look', path: open, whileAlone: false }]);
    expect(h.state()).toBe('ready');
    // Made between the open look and the close: the look alone finds it, nothing is removed, and the
    // database is open again.
    fs.unlinkSync(path.join(h.volume, '.fake-objects'));
    fs.writeFileSync(path.join(h.root, 'objects-when-alone'), '1');
    h.clearEvents();
    expect(h.control({ drop_empty: true })).toMatchObject({ ok: false, error: expect.stringContaining('not empty') });
    expect(h.events()).toEqual([
      { ev: 'look', path: open, whileAlone: false },
      { ev: 'stop' },
      { ev: 'start', alone: true },
      { ev: 'look', path: alone, whileAlone: true },
      { ev: 'stop' },
      { ev: 'start', alone: false },
    ]);
    expect(h.state()).toBe('ready');
    expect(fs.existsSync(path.join(h.volume, '17', 'PG_VERSION'))).toBe(true);
    // Nothing anywhere: removed only after the look alone, with the server stopped.
    fs.rmSync(path.join(h.root, 'objects-when-alone'));
    h.clearEvents();
    expect(h.control({ drop_empty: true })).toMatchObject({ ok: true, dropped: true });
    expect(h.events()).toEqual([
      { ev: 'look', path: open, whileAlone: false },
      { ev: 'stop' },
      { ev: 'start', alone: true },
      { ev: 'look', path: alone, whileAlone: true },
      { ev: 'stop' },
    ]);
    expect(h.state()).toBe('absent');
  });

  it('a drop that waited behind a making does not remove the database a need has just been told exists', async () => {
    const h = await startHarness();
    fs.writeFileSync(path.join(h.root, 'slow-setup'), '1');
    const making = h.controlLater({ ensure: true });
    await new Promise((r) => setTimeout(r, 400));
    const drop = h.controlLater({ drop_empty: true });
    expect(await making).toMatchObject({ ok: true, created: true });
    expect(await drop).toMatchObject({ ok: false, error: expect.stringContaining('it is in use') });
    expect(h.state()).toBe('ready');
    expect(fs.existsSync(path.join(h.volume, '17', 'PG_VERSION'))).toBe(true);
    // A drop asked for afterwards, on its own, is judged as any drop: the database is empty, so it goes.
    expect(h.control({ drop_empty: true })).toMatchObject({ ok: true, dropped: true });
  });

  it('a drop that its caller sends after it had the answer to a making is judged as any drop, not as one that waited behind it', async () => {
    const h = await startHarness();
    // The loop is slow to take what waited behind the making: the answer must not go out before that
    // batch is taken, or a drop sent right after it would fall into the batch and be refused.
    fs.writeFileSync(path.join(h.root, 'slow-drain'), '1');
    expect(h.control({ ensure: true })).toMatchObject({ ok: true, created: true });
    expect(h.control({ drop_empty: true })).toMatchObject({ ok: true, dropped: true });
    expect(h.state()).toBe('absent');
  });

  it('an assistant\'s request that waited behind a making is taken in its drain, and none is answered from a database before it is ready', async () => {
    const h = await startHarness({ runner: true });
    const runner = h.runner!;
    // Without a database: answered at once that there is none, and the stand-in watchdog never asked.
    runner.send({ id: 1, assistant_table: 'plans' });
    await until(() => runner.lines.some((l) => l.id === 1), 5_000);
    expect(runner.lines.find((l) => l.id === 1)).toEqual({ id: 1, error: 'there is no database in this start' });
    // A making that is slow; the person's list comes meanwhile, as the runner sends it at "ready" or at its arrival.
    fs.writeFileSync(path.join(h.root, 'slow-setup'), '1');
    const making = h.controlLater({ ensure: true });
    await new Promise((r) => setTimeout(r, 400));
    runner.send({ id: 2, assistant_grants: [] });
    expect(await making).toMatchObject({ ok: true, created: true });
    await until(() => runner.lines.some((l) => l.id === 2), 5_000);
    const answer = runner.lines.findIndex((l) => l.id === 2);
    const ready = runner.lines.findIndex((l) => l.state === 'ready');
    expect(ready).toBeGreaterThanOrEqual(0);
    expect(answer).toBeGreaterThan(ready);
    expect(runner.lines[answer]).toEqual({ id: 2, results: [], serverRan: true });
    expect(h.events().filter((e) => e.ev === 'assistant')).toEqual([{ ev: 'assistant', running: true }]);
  });

  it('a making that failed is tried again without a restart, at most once in the retry time; a need in between gets the last reason at once', async () => {
    const h = await startHarness({ failFirstSetups: 1, retrySeconds: 1.5 });
    const failed = h.control({ ensure: true });
    expect(failed).toMatchObject({ ok: false, state: 'failed' });
    expect(String(failed.error)).toContain('the first set-up of the database failed');
    expect(h.state()).toBe('failed');
    // At once again: the same reason, and no new try (the stand-in counts its tries).
    const again = h.control({ ensure: true });
    expect(again).toMatchObject({ ok: false, state: 'failed' });
    expect(String(again.error)).toContain('the first set-up of the database failed');
    expect(String(again.error)).toMatch(/tried again in \d+ s at the earliest/);
    expect(fs.readFileSync(path.join(h.root, 'fail-count'), 'utf8')).toBe('1');
    expect(fs.existsSync(path.join(h.root, 'init-count'))).toBe(false);
    await new Promise((r) => setTimeout(r, 1700));
    expect(h.control({ ensure: true })).toMatchObject({ ok: true, state: 'ready', created: true });
    expect(h.state()).toBe('ready');
  });

  it('the control socket takes ensure and drop_empty only, nothing of the runner\'s', async () => {
    const h = await startHarness();
    expect(h.control({ stop: true })).toMatchObject({ ok: false, error: expect.stringContaining('only') });
    expect(h.control({ end: 'work' })).toMatchObject({ ok: false, error: expect.stringContaining('only') });
    expect(h.state()).toBe('absent');
  });

  it('bin/board: what only looks (db, db tables, db size) makes nothing and says "no database yet"; db create, db query and db import are a first use', async () => {
    const dir = tmpDir('ws-');
    writeWorkspace(dir);
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.copyFileSync(path.join(TEMPLATE_DIR, 'bin', 'board'), path.join(dir, 'bin', 'board'));
    const pgDir = tmpDir('pg-');
    const setState = (state: string) => fs.writeFileSync(path.join(pgDir, 'state.json'), JSON.stringify({ state, message: '' }));
    setState('absent');
    // The runner's socket: it records what bin/board asks, and answers as a builder's run (200, and
    // the database is then ready) or an assistant's (403).
    const asked: string[] = [];
    let answer: 'builder' | 'assistant' = 'builder';
    const sock = path.join(tmpDir('rs-'), 'board.sock');
    const server = http.createServer((req, res) => {
      asked.push(`${req.method} ${req.url}`);
      req.resume();
      if (answer === 'assistant') {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'token_not_allowed', message: 'An assistant or routine run reads the database only and does not create one.' } }));
        return;
      }
      setState('ready');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => server.listen(sock, resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const env = { PGHOST: pgDir, PGREQUIREPEER: '', BOARD_SOCKET: sock, PATH: '/nonexistent' };

    for (const args of [['db'], ['db', 'tables'], ['db', 'size']]) {
      const r = await runBoard(dir, args, env);
      expect(r.stdout, args.join(' ')).toContain('This workspace has no database yet');
      expect(r.stdout).toContain('bin/board db create');
      expect(r.status).toBe(0);
    }
    expect(asked).toEqual([]);

    // An assistant's run: a query is a first use only for those who may write; it makes nothing.
    answer = 'assistant';
    const reading = await runBoard(dir, ['db', 'query', 'select 1'], env);
    expect(reading.stderr).toContain('no database yet, so there is nothing to read');
    expect(reading.status).toBe(3);
    expect(asked).toEqual(['POST /runner/db/ensure']);

    answer = 'builder';
    const made = await runBoard(dir, ['db', 'create'], env);
    expect(made.stdout, made.stderr).toContain("The workspace's database is made and runs");
    expect(asked).toEqual(['POST /runner/db/ensure', 'POST /runner/db/ensure']);
    const again = await runBoard(dir, ['db', 'create'], env);
    expect(again.stdout).toContain('runs already');
    expect(asked).toHaveLength(2);

    // db query and db import ask too, when there is none yet (psql is not found here: what
    // matters is that the runner was asked first).
    for (const args of [['db', 'query', 'select 1'], ['db', 'import', 'runs', '-']]) {
      setState('absent');
      const before = asked.length;
      await runBoard(dir, args, env, 'a,b\n1,2\n');
      expect(asked.length, args.join(' ')).toBe(before + 1);
    }
  });

  it('while the hub refuses the workspace (its account suspended, its token ended), a widget that declares the database makes none; once the hub takes it, it does', async () => {
    const hub = new MockHub({ routineTickMs: 0, secretsNeedProtection: false });
    await hub.listen();
    cleanups.push(() => hub.close());
    const stand = () => {
      const ensured: string[] = [];
      const database: Database = { ...NO_DATABASE, state: { state: 'absent', message: 'no database yet' }, ensure: async () => (ensured.push('ensure'), { ok: true }) };
      return { ensured, database };
    };
    const workspace = () => {
      const ws = agentWorkspace();
      write(ws.dir, 'widgets/weeks/widget.json', JSON.stringify({ version: 1, title: 'Weeks', queries: { all: { sql: 'select 1' } } }));
      write(ws.dir, 'widgets/weeks/index.html', '<p>weeks</p>');
      commitAll(ws.dir, ws.env, 'A widget that asks the database');
      return ws;
    };
    // Refused: the token no longer counts (as a suspended account's does not).
    const refusedToken = hub.issueToken('ann');
    hub.revokeToken('ann');
    const refused = stand();
    const log = memoryLogger();
    await startAgentRunner(workspace(), hub, refusedToken, cleanups, { database: refused.database, log });
    await until(() => log.events.some((e) => e.event === 'triggers.connect-failed' && /401/.test(String(e.fields.reason))), 10_000, 'the hub refusing the stream');
    await new Promise((r) => setTimeout(r, 500));
    expect(refused.ensured).toEqual([]);
    // Taken: the same declaration makes it, once the stream is there.
    const taken = stand();
    await startAgentRunner(workspace(), hub, hub.issueToken('bob'), cleanups, { database: taken.database });
    await until(() => taken.ensured.length > 0, 10_000, 'the declaration to make the database');
  });

  it('a tile of the board the hub held, taken over by a workspace, that declares the database is a first need as any manifest is', async () => {
    const hub = new MockHub({ routineTickMs: 0, secretsNeedProtection: false });
    await hub.listen();
    cleanups.push(() => hub.close());
    const token = hub.issueToken('hana');
    hub.user('hana').handover = {
      id: 'c'.repeat(40),
      files: {
        'board.json': `${JSON.stringify({ version: 1, title: 'From the hub', pinned: [{ widget: 'weeks', x: 0, y: 0, w: 4, h: 3 }] })}\n`,
        'widgets/weeks/index.html': '<!doctype html><p>weeks</p>',
        'widgets/weeks/widget.json': JSON.stringify({ version: 1, title: 'Weeks', queries: { all: { sql: 'select 1' } } }),
      },
    };
    const ensured: string[] = [];
    const database: Database = { ...NO_DATABASE, state: { state: 'absent', message: 'no database yet' }, ensure: async () => (ensured.push('ensure'), { ok: true }) };
    const ws = agentWorkspace();
    await startAgentRunner(ws, hub, token, cleanups, { database });
    await until(() => hub.user('hana').handover === null, 15_000, 'the hand-over to be taken');
    expect(fs.existsSync(path.join(ws.dir, 'widgets', 'weeks', 'widget.json'))).toBe(true);
    await until(() => ensured.length > 0, 10_000, 'the taken tile to make the database');
  });

  it('the projects\' schemas: board-db names every schema under a project\'s name whoever owns it, dumps them with public, makes one and puts it right by its owner role, binds the slot that holds it again, and logs what the put-right said', () => {
    const PROJECTS = `
import importlib.machinery, importlib.util, io, json, sys, types
loader = importlib.machinery.SourceFileLoader("boarddb", sys.argv[1])
spec = importlib.util.spec_from_loader("boarddb", loader)
m = importlib.util.module_from_spec(spec)
loader.exec_module(m)
asked = []
class FakePg:
    def __init__(self, *a, **k): self.notices = []
    def __enter__(self): return self
    def __exit__(self, *a): asked.append("(closed)")
    def query(self, sql):
        asked.append(sql)
        if sql.startswith("select n.nspname from pg_catalog.pg_namespace"):
            return [["Odd"], ["board"], ["coach"], ["information_schema"], ["pg_x"], ["public"], ["sleep_log"]]
        if "board.project_put_right('tides'" in sql:
            raise m.PgError("P0001", "the extension pg_trgm has objects in the schema tides, and an extension's objects are never a project's")
        if "board.project_put_right('coach'" in sql:
            self.notices.append("board-project-owner coach|12 objects given to proj_coach; 3 functions made to run with the project's rights and to find names in its schema")
            return [[""]]
        if sql.startswith("select slot from board.slots"):
            return [["2"]] if "'coach'" in sql else []
        if "pg_database_size" in sql:
            return [["4096"]]
        return []
m.Pg = FakePg
log = io.StringIO()
sys.stderr = log
out = {}
out["names"] = m.project_schema_names(FakePg())
del asked[:]
out["made"] = m.project_schema("coach")
out["madeAsked"] = list(asked)
out["madeLog"] = log.getvalue()
del asked[:]
out["unbound"] = m.project_schema("sleep_log")
out["unboundAsked"] = list(asked)
del asked[:]
out["notRight"] = m.project_schema("tides")
out["notRightAsked"] = list(asked)
del asked[:]
out["notAProject"] = [m.project_schema(n) for n in ("Odd", "board", "public", "pg_x", "information_schema")]
out["notAProjectAsked"] = list(asked)
ran = []
m.cluster_state = lambda: {"state": "cluster"}
m.lock_volume = lambda: object()
m.setup = lambda path=None: None
class FakeServer:
    def start(self, alone=False): pass
    def wait_ready(self): return None
    def stop(self, seconds=15): pass
m.Server = FakeServer
m.subprocess = types.SimpleNamespace(run=lambda cmd, **k: ran.append(cmd) or types.SimpleNamespace(returncode=0, stderr=b""), DEVNULL=None, PIPE=None)
sys.stdout = types.SimpleNamespace(buffer=io.BytesIO(), flush=lambda: None, write=lambda t: None)
sys.stderr = io.StringIO()
out["dumped"] = m.dump()
out["dump"] = ran[0][3:]
listed = io.StringIO()
sys.stdout = listed
out["schemasExit"] = m.main(["schemas"])
out["schemas"] = listed.getvalue()
sys.stdout = sys.__stdout__
print(json.dumps(out))
`;
    const r = spawnSync(python, ['-I', '-B', '-c', PROJECTS, BOARD_DB], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout) as Record<string, any>;
    // By the name rule alone (the owner is not asked): board, public, information_schema, pg_* and a
    // name that is no project's are never taken.
    expect(out.names).toEqual(['coach', 'sleep_log']);
    expect(out.made).toEqual({ schema: 'coach' });
    expect(out.madeAsked).toEqual([
      'set search_path = pg_catalog, pg_temp',
      'begin',
      'create schema if not exists "coach"',
      "select board.project_put_right('coach'::pg_catalog.regnamespace)",
      "select slot from board.slots where schema = 'coach'",
      "select board.bind_slot(2, 'coach')",
      'commit',
      '(closed)',
    ]);
    // What the put-right did goes into the workspace's log.
    expect(out.madeLog).toMatch(/db\.project-owner schema=coach did="12 objects given to proj_coach; 3 functions made to run with the project's rights and to find names in its schema"/);
    expect(out.madeLog).toMatch(/db\.schema name=coach/);
    // A schema no slot holds is made and put right, and no slot is bound.
    expect(out.unbound).toEqual({ schema: 'sleep_log' });
    expect(out.unboundAsked).toEqual([
      'set search_path = pg_catalog, pg_temp',
      'begin',
      'create schema if not exists "sleep_log"',
      "select board.project_put_right('sleep_log'::pg_catalog.regnamespace)",
      "select slot from board.slots where schema = 'sleep_log'",
      'commit',
      '(closed)',
    ]);
    // A schema that cannot be put right is an error, never committed and never bound.
    expect(out.notRight).toEqual({ error: "the extension pg_trgm has objects in the schema tides, and an extension's objects are never a project's" });
    expect(out.notRightAsked).toEqual([
      'set search_path = pg_catalog, pg_temp',
      'begin',
      'create schema if not exists "tides"',
      "select board.project_put_right('tides'::pg_catalog.regnamespace)",
      '(closed)',
    ]);
    expect(out.notAProject).toEqual(Array(5).fill({ error: "not a project's name" }));
    expect(out.notAProjectAsked).toEqual([]);
    expect(out.dumped).toBe(0);
    expect(out.dump).toEqual(['--username=backup', '--dbname=board', '--schema=public', '--schema=coach', '--schema=sleep_log', '--large-objects', '--format=custom', '--compress=6']);
    expect(out.schemasExit).toBe(0);
    expect(out.schemas).toBe('coach\nsleep_log\n');
  });

  it('shell scripts pass bash -n syntax validation (lib.sh, ws, backup, restore-database, remove-workspace)', () => {
    for (const rel of ['scripts/lib.sh', 'scripts/ws', 'scripts/backup', 'scripts/restore-database', 'scripts/remove-workspace']) {
      execFileSync('bash', ['-n', path.join(REPO_ROOT, rel)]);
    }
  });
});
