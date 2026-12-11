// Kept originals and the tables an assistant may write, in the runner with the mock hub:
// `bin/board file keep` from a job reaches the runner's socket and keeps the file, a run of any kind
// is refused, the page's look at the kept originals and the person's removal travel on their own
// paths; the person's list of tables reaches board-db (here a stand-in) at its arrival, when the
// database becomes ready and after a script, and what holds goes back to the hub with the list's
// version. Without users: the real users are in containers.test.ts, the real database in
// hub/test/assistant-tables-pg.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { AssistantTables } from '../src/assistant-tables.ts';
import { DatabaseLink, socketAt, type AssistantRequest, type Database, type DatabaseEvent, type DbAnswer, type DbInfo, type DbState } from '../src/db.ts';
import { Git } from '../src/git.ts';
import { HubClient } from '../src/hub.ts';
import { createLauncher } from '../src/process.ts';
import { Runner } from '../src/runner.ts';
import { agentWorkspace, call } from './agents-helpers.ts';
import { cleanupTmp, commitAll, memoryLogger, runBoard, tmpDir, until, write } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

const SHAPE = 'c'.repeat(64);

/** A database whose supervisor applies the list as board.sql would, for tables it knows. */
function standIn(): Database & { asked: AssistantRequest[]; ready(): void; tell(e: DatabaseEvent): void } {
  let state: DbState = { state: 'starting', message: 'starting' };
  const watchers: Array<(e: DatabaseEvent) => void> = [];
  const asked: AssistantRequest[] = [];
  const known: Record<string, number> = { plans: 16401 };
  return {
    asked,
    get state() {
      return state;
    },
    settled: async () => {},
    ensure: async () => ({ ok: true }),
    query: async (): Promise<DbAnswer> => ({ error: { code: 'unavailable', message: 'no queries here' } }),
    info: async (): Promise<DbInfo> => ({ tables: [], bytes: 0 }),
    size: async () => 1000,
    endSessions: async (user) => {
      for (const w of watchers) w({ kind: 'sessions-ended', user });
    },
    async assistant(request) {
      asked.push(request);
      if ('table' in request) return { table: { table: request.table, exists: request.table in known, ...(request.table in known ? { oid: known[request.table], shape: SHAPE, kind: 'table', rows: 0, columns: [{ name: 'id', type: 'integer' }], rules: 0, children: [], cascades: [] } : {}) } };
      return { results: request.grants.map((g) => (known[g.table] === g.oid && g.shape === SHAPE ? { table: g.table, oid: g.oid, held: true } : { table: g.table, oid: g.oid, held: false, reason: 'gone', detail: 'no such table' })) };
    },
    watch: (fn) => watchers.push(fn),
    stop: async () => {},
    onEnded: () => {},
    ready() {
      state = { state: 'ready', message: '' };
      for (const w of watchers) w({ kind: 'ready' });
    },
    tell(e) {
      for (const w of watchers) w(e);
    },
  };
}

async function setup(prepare?: (dir: string) => void) {
  const hub = new MockHub({ routineTickMs: 0, secretsNeedProtection: false });
  await hub.listen();
  cleanups.push(() => hub.close());
  const token = hub.issueToken('ann');
  const ws = agentWorkspace();
  fs.mkdirSync(path.join(ws.dir, 'bin'), { recursive: true });
  fs.copyFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'workspace-template', 'bin', 'board'), path.join(ws.dir, 'bin', 'board'));
  fs.chmodSync(path.join(ws.dir, 'bin', 'board'), 0o755);
  prepare?.(ws.dir);
  commitAll(ws.dir, ws.env, 'Add the widgets');
  const files = tmpDir('files-');
  const log = memoryLogger();
  const database = standIn();
  const env = { ...ws.env, BOARD_HUB_URL: hub.url, BOARD_TOKEN: token };
  const runner = new Runner({
    dir: ws.dir,
    git: new Git(ws.dir, ws.env),
    hub: new HubClient(hub.url, token),
    log,
    launch: createLauncher(env),
    timings: { draftDebounceMs: 50, pollMs: 100, retryMinMs: 50, retryMaxMs: 200, refreshTimeLimitMs: 20_000, allowance: { firstMs: 10 }, jobs: { progressMs: 50, graceMs: 500 } },
    secretsFile: path.join(ws.home, '.board', 'secrets.json'),
    scriptEnv: env,
    database,
    allowance: { limit: 50 * 1024 * 1024, filesDir: files, filesState: 'ready' },
    jobsStateFile: path.join(ws.home, '.board-runner', 'jobs.json'),
  });
  await runner.start();
  cleanups.push(() => runner.stop());
  const user = hub.user('ann');
  await hub.waitFor(() => hub.online('ann') && user.snapshots.draft && user.usage, 15_000, 'runner ready');
  const cookie = hub.createSession('ann');
  return { hub, ws, runner, log, user, cookie, files, database, env };
}

describe('kept originals and the tables an assistant may write, in the runner', () => {
  it('a job keeps a file through bin/board; a look and a removal from the page travel on their own paths; a run may not keep', async () => {
    const job = `#!${process.execPath}
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
fs.mkdirSync(process.env.BOARD_FILES + '/watch', { recursive: true });
fs.writeFileSync(process.env.BOARD_FILES + '/watch/a.fit', 'activity a');
fs.writeFileSync(process.env.BOARD_FILES + '/watch/b.fit', 'activity b');
const board = (...args) => { try { return execFileSync(process.execPath, ['../../bin/board', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch (e) { return 'FAILED ' + (e.stderr || e.message).trim(); } };
const kept = [board('file', 'keep', process.env.BOARD_FILES + '/watch/a.fit'), board('file', 'keep', process.env.BOARD_FILES + '/watch/b.fit', '--name', 'second.fit'), board('file', 'keep', process.env.BOARD_FILES + '/watch/a.fit')];
const list = board('file', 'kept');
execFileSync(process.execPath, ['../../bin/board', 'data', 'set', 'importer', '-'], { input: JSON.stringify({ kept, list }) });
console.log(JSON.stringify({ done: true, message: 'kept' }));
`;
    const { hub, user, cookie, files, ws, env, runner } = await setup((dir) => {
      write(dir, 'widgets/importer/index.html', '<!doctype html><p>importer</p>');
      write(dir, 'widgets/importer/job.mjs', job, 0o755);
      write(dir, 'widgets/importer/widget.json', JSON.stringify({ version: 1, title: 'Importer', jobs: { backfill: { command: './job.mjs', title: 'Import' } } }));
    });
    user.secrets = { secrets: [], publicKey: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' }, protected: true };
    const started = await call(hub, cookie, 'POST', '/api/widgets/importer/jobs/backfill/start');
    expect(started.status, JSON.stringify(started.json)).toBe(202);
    await until(() => user.jobs.get(started.json.id)?.state !== 'running', 30_000);
    const record = user.jobs.get(started.json.id)!;
    expect(record.state, JSON.stringify(record)).toBe('done');
    const said = user.data.get('importer')!.data as { kept: string[]; list: string };
    expect(said.kept[0]).toMatch(/^Kept .*\/kept\/importer\/a\.fit \(10 bytes, sha256 [0-9a-f]{64}\)/);
    expect(said.kept[1]).toMatch(/^Kept .*\/kept\/importer\/second\.fit/);
    expect(said.kept[2]).toMatch(/^FAILED .*is kept for importer already and is never replaced/);
    expect(said.list).toMatch(/^2 kept original\(s\), 20 bytes in all/);
    expect(fs.readFileSync(path.join(files, 'kept', 'importer', 'a.fit'), 'utf8')).toBe('activity a');
    // The page's look, on its own path, and the person's removal of several at once.
    const page = (await hub.askDatabase('ann', { type: 'kept-list', offset: 0, limit: 50 })) as { files: Array<{ widget: string; name: string }>; total: number };
    expect(page.total).toBe(2);
    expect(page.files.map((f) => `${f.widget}/${f.name}`)).toEqual(['importer/a.fit', 'importer/second.fit']);
    expect(await hub.askDatabase('ann', { type: 'kept-remove', refs: ['importer/a.fit', 'importer/second.fit'] })).toEqual({ removed: ['importer/a.fit', 'importer/second.fit'], failed: [] });
    expect(fs.readdirSync(path.join(files, 'kept', 'importer'))).toEqual([]);
    // Not a script or a job: refused at the socket.
    const outside = await runBoard(ws.dir, ['file', 'keep', path.join(files, 'watch', 'a.fit')], { ...env, BOARD_SOCKET: runner.socketPath });
    expect(outside.status).not.toBe(0);
    expect(outside.stderr).toMatch(/Only a widget's script or job keeps a file/);
  }, 60_000);

  it('the person\'s list reaches the database at its arrival, again when the database becomes ready and after a script, and what holds goes back with its version', async () => {
    const { hub, user, database } = await setup();
    const list = { version: 3, grants: [{ table: 'plans', oid: 16401, privileges: ['insert', 'update'], shape: SHAPE }, { table: 'gone', oid: 99, privileges: ['delete'], shape: SHAPE }] };
    hub.sendTrigger('ann', { type: 'db-assistant-grants', ...list } as never, false);
    // The database is still starting: nothing applied, and the hub hears that nothing holds.
    await until(() => user.assistantReports.length >= 1, 10_000);
    expect(user.assistantReports[0]).toEqual({ version: 3, results: [{ table: 'plans', oid: 16401, held: false, reason: 'database_starting' }, { table: 'gone', oid: 99, held: false, reason: 'database_starting' }] });
    expect(database.asked).toEqual([]);
    database.ready();
    await until(() => user.assistantReports.length >= 2, 10_000);
    expect(database.asked[0]).toEqual({ grants: list.grants });
    expect(user.assistantReports[1]).toEqual({ version: 3, results: [{ table: 'plans', oid: 16401, held: true }, { table: 'gone', oid: 99, held: false, reason: 'gone', detail: 'no such table' }] });
    // A builder's run, a script or a job ended: looked at again.
    database.tell({ kind: 'sessions-ended', user: 'work' });
    await until(() => user.assistantReports.length >= 3, 10_000);
    // The assistant's own sessions ending changes nothing of it.
    database.tell({ kind: 'sessions-ended', user: 'quiet' });
    await new Promise((r) => setTimeout(r, 300));
    expect(user.assistantReports).toHaveLength(3);
    // The table's question: answered on its own path with what the database says.
    expect(await hub.askDatabase('ann', { type: 'db-assistant-table', table: 'plans' })).toEqual({ table: { table: 'plans', exists: true, oid: 16401, shape: SHAPE, kind: 'table', rows: 0, columns: [{ name: 'id', type: 'integer' }], rules: 0, children: [], cascades: [] } });
    expect(await hub.askDatabase('ann', { type: 'db-assistant-table', table: 'plans; drop' })).toEqual({ error: { code: 'invalid', message: 'not a table name' } });
    // A list the runner does not take changes nothing, nor does one without the columns the person saw.
    hub.sendTrigger('ann', { type: 'db-assistant-grants', version: 4, grants: [{ table: 'plans', oid: 'x', privileges: ['insert'], shape: SHAPE }] } as never, false);
    hub.sendTrigger('ann', { type: 'db-assistant-grants', version: 4, grants: [{ table: 'plans', oid: 16401, privileges: ['insert'] }] } as never, false);
    await new Promise((r) => setTimeout(r, 300));
    expect(user.assistantReports).toHaveLength(3);
    // An older list that comes late changes nothing either.
    const asked = database.asked.length;
    hub.sendTrigger('ann', { type: 'db-assistant-grants', version: 2, grants: [] } as never, false);
    await new Promise((r) => setTimeout(r, 300));
    expect(database.asked.length).toBe(asked);
    expect(user.assistantReports).toHaveLength(3);
  }, 60_000);

  it('a database made on first need raises the same "ready": the list waits in the runner while there is none, and is applied when it is made', async () => {
    // board-db's side of the channel, as runner/exec/board-db speaks it.
    const toRunner = new PassThrough();
    const fromRunner = new PassThrough();
    const channel = Duplex.from({ readable: toRunner, writable: fromRunner } as unknown as Parameters<typeof Duplex.from>[0]);
    const database = new DatabaseLink({ channel, open: socketAt('/nonexistent'), log: memoryLogger() });
    const asked: Array<Record<string, unknown>> = [];
    let buffer = '';
    fromRunner.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (line.trim()) asked.push(JSON.parse(line) as Record<string, unknown>);
      }
    });
    const say = (obj: unknown) => toRunner.write(`${JSON.stringify(obj)}\n`);
    const reports: Array<{ version: number; results: Array<Record<string, unknown>> }> = [];
    const tables = new AssistantTables({
      database,
      hub: { request: async (_method, _route, body) => void reports.push(body as (typeof reports)[number]) },
      over: () => false,
      log: memoryLogger(),
    });
    // A new workspace: no database yet. The list comes, and nothing holds.
    say({ state: 'absent', message: 'no database yet' });
    await until(() => database.state.state === 'absent', 5_000);
    expect(tables.received({ version: 2, grants: [{ table: 'plans', oid: 16401, privileges: ['insert'], shape: SHAPE }] })).toEqual({ ok: true, message: '' });
    await until(() => reports.length === 1, 5_000);
    expect(reports[0]).toEqual({ version: 2, results: [{ table: 'plans', oid: 16401, held: false, reason: 'no_database' }] });
    expect(asked.filter((a) => 'assistant_grants' in a)).toEqual([]);
    // The first need makes it: ensure, then the states board-db goes through.
    const made = database.ensure();
    await until(() => asked.some((a) => a.ensure === true), 5_000);
    const ensureId = asked.find((a) => a.ensure === true)!.id;
    say({ state: 'starting', message: 'the database is being made' });
    say({ state: 'ready', message: '' });
    say({ id: ensureId, ok: true });
    expect((await made).ok).toBe(true);
    // The same "ready" as a start: the list goes to board-db now, and what holds is reported.
    await until(() => asked.some((a) => 'assistant_grants' in a), 5_000);
    const apply = asked.find((a) => 'assistant_grants' in a)!;
    expect(apply.assistant_grants).toEqual([{ table: 'plans', oid: 16401, privileges: ['insert'], shape: SHAPE }]);
    say({ id: apply.id, results: [{ table: 'plans', oid: 16401, held: true }] });
    await until(() => reports.length === 2, 5_000);
    expect(reports[1]).toEqual({ version: 2, results: [{ table: 'plans', oid: 16401, held: true }] });
  });
});
