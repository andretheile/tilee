// The runner with the mock hub, for the database, the file space and jobs between hub and runner: a
// widget's query and the database's view answered on their own path, the allowance reported and
// kept, jobs started, followed and stopped from the page, and a builder's request for a job. The
// database here is a stand-in that answers like the runner's link to the real one (that is in
// database.test.ts and containers.test.ts).

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Database, DbAnswer, DbInfo } from '../src/db.ts';
import { Git } from '../src/git.ts';
import { HubClient, type FetchLike } from '../src/hub.ts';
import { jobDigest } from '../src/jobs.ts';
import { readJob } from '../src/manifest.ts';
import { createLauncher } from '../src/process.ts';
import { Runner } from '../src/runner.ts';
import { agentWorkspace, call, keepProtected } from './agents-helpers.ts';
import { cleanupTmp, commitAll, memoryLogger, tmpDir, until, write } from './helpers.ts';
import { MockHub, type TriggerOutcome } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

function fakeDatabase(size = 1000): Database & { queries: unknown[] } {
  const queries: unknown[] = [];
  return {
    queries,
    state: { state: 'ready', message: '' },
    settled: async () => {},
    ensure: async () => ({ ok: true }),
    async query(sql, params, limits): Promise<DbAnswer> {
      queries.push({ sql, params, limits });
      if (typeof sql === 'string' && sql.startsWith('select')) return { columns: [{ name: 'day', type: 'date' }], rows: [[params instanceof Array ? params[0] : null]], more: false };
      return { error: { code: 'sql_error', message: 'Not run: only one query that reads is run.' } };
    },
    async info(): Promise<DbInfo> {
      return { tables: [{ name: 'runs', columns: [{ name: 'day', type: 'date' }], rows: 3, bytes: 8192 }], bytes: size };
    },
    size: async () => size,
    endSessions: async () => {},
    assistant: async () => ({ error: 'no database in this test' }),
    watch: () => {},
    stop: async () => {},
    onEnded: () => {},
  };
}

async function setup(opts: { limit?: number; fetch?: FetchLike; prepare?: (dir: string) => void } = {}) {
  const hub = new MockHub({ routineTickMs: 0, secretsNeedProtection: false });
  await hub.listen();
  cleanups.push(() => hub.close());
  const token = hub.issueToken('ann');
  // The account's time zone, which the runner learns from the hub and gives every script and job.
  hub.user('ann').timezone = 'Europe/Berlin';
  const ws = agentWorkspace();
  fs.mkdirSync(path.join(ws.dir, 'bin'), { recursive: true });
  fs.copyFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'workspace-template', 'bin', 'board'), path.join(ws.dir, 'bin', 'board'));
  fs.chmodSync(path.join(ws.dir, 'bin', 'board'), 0o755);
  opts.prepare?.(ws.dir);
  commitAll(ws.dir, ws.env, 'Add the widgets');
  const files = tmpDir('files-');
  const log = memoryLogger();
  const database = fakeDatabase();
  const env = { ...ws.env, BOARD_HUB_URL: hub.url, BOARD_TOKEN: token };
  const runner = new Runner({
    dir: ws.dir,
    git: new Git(ws.dir, ws.env),
    hub: new HubClient(hub.url, token, opts.fetch),
    log,
    launch: createLauncher(env),
    timings: { draftDebounceMs: 50, pollMs: 100, retryMinMs: 50, retryMaxMs: 200, refreshTimeLimitMs: 20_000, allowance: { firstMs: 10 }, jobs: { progressMs: 50, graceMs: 500 } },
    secretsFile: path.join(ws.home, '.board', 'secrets.json'),
    scriptEnv: env,
    database,
    allowance: { limit: opts.limit ?? 10 * 1024 * 1024, filesDir: files, filesState: 'ready' },
    jobsStateFile: path.join(ws.home, '.board-runner', 'jobs.json'),
  });
  await runner.start();
  cleanups.push(() => runner.stop());
  const user = hub.user('ann');
  await hub.waitFor(() => hub.online('ann') && user.snapshots.draft && user.usage, 15_000, 'runner ready');
  const cookie = hub.createSession('ann');
  return { hub, ws, runner, log, user, cookie, files, database };
}

describe('the database, the file space and jobs between the runner and the hub', () => {
  it('answers a widget query and the database view once, on db-answers, and never with a trigger result', async () => {
    const { hub, user, database } = await setup();
    const answer = await hub.askDatabase('ann', { type: 'db-query', sql: 'select day from runs where day >= $1', params: ['2024-01-01'], limits: { ms: 3000, rows: 10, bytes: 10_000 } });
    expect(answer).toEqual({ columns: [{ name: 'day', type: 'date' }], rows: [['2024-01-01']], more: false });
    expect(database.queries[0]).toEqual({ sql: 'select day from runs where day >= $1', params: ['2024-01-01'], limits: { ms: 3000, rows: 10, bytes: 10_000 } });
    expect(await hub.askDatabase('ann', { type: 'db-query', sql: 'delete from runs', params: [] })).toEqual({ error: { code: 'sql_error', message: expect.any(String) } });
    expect(await hub.askDatabase('ann', { type: 'db-info' })).toEqual({ tables: [{ name: 'runs', columns: [{ name: 'day', type: 'date' }], rows: 3, bytes: 8192 }], bytes: 1000 });
    await new Promise((r) => setTimeout(r, 300));
    expect(user.outcomes.filter((o: TriggerOutcome) => o.trigger.type === 'db-query' || o.trigger.type === 'db-info')).toEqual([]);
    expect(user.dbAnswers).toHaveLength(3);
  });

  it('reports the use of the allowance at the start, and the page sees it beside the stored widget data', async () => {
    const { hub, user, cookie } = await setup({ limit: 5 * 1024 * 1024 });
    expect(user.usage).toMatchObject({ files: expect.any(Number), database: 1000, limit: 5 * 1024 * 1024, over: false });
    const storage = await call(hub, cookie, 'GET', '/api/me/storage');
    expect(storage.json.workspace).toMatchObject({ database: 1000, limit: 5 * 1024 * 1024, over: false });
  });


  it('jobs from the page: start, progress, stop; one at a time; done; and nothing while over the allowance', async () => {
    const script = `#!${process.execPath}
import fs from 'node:fs';
const say = (o) => console.log(JSON.stringify(o));
const usage = JSON.parse(process.env.BOARD_USAGE);
say({ progress: 0.5, note: 'half' });
if (process.argv[2] === 'slow') {
  process.on('SIGTERM', () => process.exit(0));
  setInterval(() => {}, 1000);
} else {
  fs.writeFileSync(process.env.BOARD_FILES + '/part.bin', Buffer.alloc(6 * 1024 * 1024, 1));
  say({ done: true, message: 'over before: ' + usage.over + ', in ' + process.env.BOARD_TIME_ZONE });
}
`;
    const { hub, user, cookie, log } = await setup({
      limit: 5 * 1024 * 1024,
      prepare: (dir) => {
        write(dir, 'widgets/importer/index.html', '<!doctype html><p>importer</p>');
        write(dir, 'widgets/importer/job.mjs', script, 0o755);
        write(dir, 'widgets/importer/widget.json', JSON.stringify({ version: 1, title: 'Importer', jobs: { backfill: { command: './job.mjs', title: 'Import everything' }, slow: { command: './job.mjs slow', title: 'Slow', limit: '2h' } } }));
      },
    });
    // This runner has no separate users, so it never reports the workspace as protected; the page's
    // hub needs that for jobs (not_protected), as it does for secrets.
    expect((await call(hub, cookie, 'POST', '/api/widgets/importer/jobs/slow/start')).json.error.code).toBe('not_protected');
    keepProtected(user);
    const startJob = (job: string) => call(hub, cookie, 'POST', `/api/widgets/importer/jobs/${job}/start`);
    const listed = await call(hub, cookie, 'GET', '/api/jobs');
    expect(listed.json.jobs).toEqual([
      { widget: 'importer', job: 'backfill', title: 'Import everything', limit: '1h', run: null },
      { widget: 'importer', job: 'slow', title: 'Slow', limit: '2h', run: null },
    ]);
    const slow = await startJob('slow');
    expect(slow.status).toBe(202);
    await until(() => user.jobs.get(slow.json.id)?.progress === 0.5, 15_000);
    expect(user.jobs.get(slow.json.id)).toMatchObject({ state: 'running', note: 'half' });
    expect((await startJob('backfill')).json.error.code).toBe('job_running');
    expect((await call(hub, cookie, 'POST', `/api/jobs/${slow.json.id}/stop`)).status).toBe(200);
    await until(() => user.jobs.get(slow.json.id)?.state === 'stopped', 15_000);
    expect(user.jobs.get(slow.json.id)!.message).toMatch(/Stopped on the page/);
    // A job's stop trigger carries the job's id, and is told apart from its start by its type; a job
    // reports through its events, never with a trigger result.
    expect(user.jobs.get(slow.json.id)!.id).toMatch(/^[0-9a-f-]{36}$/);

    const start = await startJob('backfill');
    expect(start.status).toBe(202);
    await until(() => user.jobs.get(start.json.id)?.state !== 'running', 15_000);
    expect(user.jobs.get(start.json.id)).toMatchObject({ state: 'done', message: 'over before: false, in Europe/Berlin' });
    expect(log.has('job.end')).toBe(true);
    // It wrote 6 MB into the file space: the walk after it finds the workspace over, reported at once.
    await until(() => user.usage?.over === true, 10_000);
    expect((await startJob('backfill')).json.error.code).toBe('over_allowance');
    // The runner refuses it too, should the hub not know yet, and says so as the job's end.
    user.usage!.over = false;
    const refused = await startJob('backfill');
    await until(() => user.jobs.get(refused.json.id)?.state === 'failed', 10_000);
    expect(user.jobs.get(refused.json.id)!.message).toMatch(/over its allowance/);
    await new Promise((r) => setTimeout(r, 300));
    expect(user.outcomes.filter((o: TriggerOutcome) => o.trigger.type === 'job-start' || o.trigger.type === 'job-stop')).toEqual([]);
  });

  it('a job starts only as the page showed it; a different digest is refused with job_changed, nothing starts, and its end says why', async () => {
    const { hub, user, cookie, log } = await setup({
      prepare: (dir) => {
        write(dir, 'widgets/importer/index.html', '<!doctype html><p>importer</p>');
        write(dir, 'widgets/importer/job.mjs', `#!${process.execPath}\nconsole.log(JSON.stringify({ done: true, message: 'ran' }));\n`, 0o755);
        write(dir, 'widgets/importer/widget.json', JSON.stringify({ version: 1, title: 'Importer', jobs: { backfill: { command: ' ./job.mjs ', secrets: ['ZETA', 'ALPHA', 'ZETA'] } } }));
      },
    });
    // As the job test above: this runner has no separate users, so the hub is told that it is protected.
    keepProtected(user);
    const start = () => call(hub, cookie, 'POST', '/api/widgets/importer/jobs/backfill/start');
    const ended = async (started: { json: { id: string } }) => until(() => (user.jobs.get(started.json.id)?.state !== 'running' ? user.jobs.get(started.json.id) : null), 30_000);
    // The digest of what the page showed: the command trimmed, the limit in minutes (60 by default), the secrets sorted.
    expect(jobDigest({ command: './job.mjs', limitMs: 3_600_000, secrets: ['ZETA', 'ALPHA', 'ZETA'] })).toBe(createHash('sha256').update('{"command":"./job.mjs","limit":60,"secrets":["ALPHA","ZETA"]}').digest('hex'));
    // A project's job names its project, as the hub's digest does.
    expect(jobDigest({ command: './job.mjs', limitMs: 3_600_000, secrets: [], project: 'coach' })).toBe(createHash('sha256').update('{"command":"./job.mjs","limit":60,"project":"coach","secrets":[]}').digest('hex'));
    // The page showed this very job: it starts.
    const same = await start();
    expect(same.status, JSON.stringify(same.json)).toBe(202);
    expect((await ended(same))!.state).toBe('done');
    // The page showed another definition: refused, nothing runs, and the end says why.
    hub.jobDigestOverride = '0'.repeat(64);
    const other = await start();
    expect(other.status, JSON.stringify(other.json)).toBe(202);
    const record = (await ended(other))!;
    expect(record.state).toBe('failed');
    expect(record.events.at(-1)).toMatchObject({ done: true, ok: false, code: 'job_changed', message: expect.stringContaining('changed after the page showed it') });
    expect(log.events.filter((e) => e.event === 'job.refused').at(-1)?.fields).toMatchObject({ reason: 'job_changed' });
  });

  it('the digest of a job read from its manifest is the hub\'s: its examples, written out by hand as e2e/api/support/jobs-world.ts writes them', async () => {
    const dir = tmpDir();
    for (const script of ['backfill.mjs', 'sync.mjs', 'upload-everything.mjs', 'plain.mjs']) write(dir, `widgets/runs/${script}`, '#!/bin/sh\n', 0o755);
    write(dir, 'widgets/runs/widget.json', JSON.stringify({
      version: 1,
      title: 'Runs',
      jobs: {
        backfill: { command: './backfill.mjs', title: 'Import everything since 2020', secrets: ['GARMIN_TOKEN'], limit: '6h' },
        sync: { command: './sync.mjs', title: 'Sync the last month', limit: '30m' },
        // White space around the command, a name twice, names out of order, the longest limit.
        upload: { command: '  ./upload-everything.mjs \n', secrets: ['STRAVA_REFRESH_TOKEN', 'GARMIN_TOKEN', 'STRAVA_REFRESH_TOKEN'], limit: '12h' },
        // No limit: 60 minutes. Sorted by code units, not by the locale (which puts "_" first).
        plain: { command: './plain.mjs', secrets: ['A_TOKEN', 'AB_KEY', 'A1_TOKEN'] },
      },
    }));
    const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
    const digestOf = async (job: string) => {
      const spec = await readJob(dir, 'runs', job);
      if ('error' in spec) throw new Error(spec.error);
      return jobDigest(spec);
    };
    expect(await digestOf('backfill')).toBe(sha256('{"command":"./backfill.mjs","limit":360,"secrets":["GARMIN_TOKEN"]}'));
    expect(await digestOf('sync')).toBe(sha256('{"command":"./sync.mjs","limit":30,"secrets":[]}'));
    expect(await digestOf('upload')).toBe(sha256('{"command":"./upload-everything.mjs","limit":720,"secrets":["GARMIN_TOKEN","STRAVA_REFRESH_TOKEN"]}'));
    expect(await digestOf('plain')).toBe(sha256('{"command":"./plain.mjs","limit":60,"secrets":["A1_TOKEN","AB_KEY","A_TOKEN"]}'));
    // And SHA-256 itself, as hex in lower case, for one of them.
    expect(sha256('{"command":"./sync.mjs","limit":30,"secrets":[]}')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a job that a restart of the runner cut off is reported as ended at the next start', async () => {
    const { hub, user, cookie, runner, ws } = await setup({
      prepare: (dir) => {
        write(dir, 'widgets/importer/index.html', '<!doctype html><p>importer</p>');
        write(dir, 'widgets/importer/job.mjs', `#!${process.execPath}\nprocess.on('SIGTERM', () => {});\nconsole.log(JSON.stringify({ progress: 0.1, note: 'going' }));\nsetInterval(() => {}, 1000);\n`, 0o755);
        write(dir, 'widgets/importer/widget.json', JSON.stringify({ version: 1, title: 'Importer', jobs: { slow: { command: './job.mjs' } } }));
      },
    });
    keepProtected(user);
    const started = await call(hub, cookie, 'POST', '/api/widgets/importer/jobs/slow/start');
    await until(() => user.jobs.get(started.json.id)?.progress === 0.1, 15_000);
    // As a container that stopped hard would leave it: the runner's own record, and no end.
    const state = path.join(ws.home, '.board-runner', 'jobs.json');
    expect(JSON.parse(fs.readFileSync(state, 'utf8')).started.map((j: { id: string }) => j.id)).toEqual([started.json.id]);
    const kept = fs.readFileSync(state);
    await runner.stop();
    user.jobs.get(started.json.id)!.state = 'running';
    fs.writeFileSync(state, kept);
    const log = memoryLogger();
    const again = new Runner({
      dir: ws.dir, git: new Git(ws.dir, ws.env), hub: new HubClient(hub.url, hub.issueToken('ann')), log, launch: createLauncher(ws.env),
      timings: { draftDebounceMs: 50, pollMs: 100, retryMinMs: 50, retryMaxMs: 200 },
      jobsStateFile: state,
    });
    await again.start();
    cleanups.push(() => again.stop());
    await until(() => user.jobs.get(started.json.id)?.state === 'failed', 15_000);
    expect(user.jobs.get(started.json.id)!.message).toMatch(/restarted while this job ran/);
    await until(() => JSON.parse(fs.readFileSync(state, 'utf8')).started.length === 0, 10_000);
    expect(log.has('job.cut-off')).toBe(true);
    await again.stop();

    // Once more, for a job whose end the hub has already (it was stopped while the workspace was
    // away): the hub answers 409 job_ended, which is done, not an error.
    fs.writeFileSync(state, kept);
    const log2 = memoryLogger();
    const third = new Runner({
      dir: ws.dir, git: new Git(ws.dir, ws.env), hub: new HubClient(hub.url, hub.issueToken('ann')), log: log2, launch: createLauncher(ws.env),
      timings: { draftDebounceMs: 50, pollMs: 100, retryMinMs: 50, retryMaxMs: 200 },
      jobsStateFile: state,
    });
    await third.start();
    cleanups.push(() => third.stop());
    await until(() => JSON.parse(fs.readFileSync(state, 'utf8')).started.length === 0, 10_000);
    expect(log2.has('job.end-known')).toBe(true);
    expect(log2.events.filter((e) => e.level !== 'info' && e.event.startsWith('job.') && e.event !== 'job.cut-off')).toEqual([]);
  });

  it('a refresh script that writes files is not started while over; one that does not still runs, and both are told the use', async () => {
    const { user } = await setup({
      limit: 500,
      prepare: (dir) => {
        for (const [name, files] of [['writer', true], ['reader', false]] as const) {
          write(dir, `widgets/${name}/index.html`, '<!doctype html><p>x</p>');
          write(dir, `widgets/${name}/refresh.mjs`, `#!${process.execPath}\nimport { execFileSync } from 'node:child_process';\nexecFileSync(process.execPath, ['../../bin/board', 'data', 'set', '${name}', '-'], { input: JSON.stringify({ usage: process.env.BOARD_USAGE, over: process.env.BOARD_OVER_ALLOWANCE ?? null, zone: process.env.BOARD_TIME_ZONE }) });\n`, 0o755);
          write(dir, `widgets/${name}/widget.json`, JSON.stringify({ version: 1, title: name, refresh: { command: './refresh.mjs', every: '1h', files } }));
        }
      },
    });
    // 500 bytes of allowance and a database of 1000 bytes: over from the first measurement.
    await until(() => user.data.get('reader'), 30_000);
    await until(() => user.refresh?.writer?.lastRun, 30_000);
    expect(user.refresh!.writer).toMatchObject({ ok: false, message: expect.stringContaining('Not started: The workspace is over its allowance') });
    expect(user.data.get('writer')).toBeUndefined();
    expect(user.data.get('reader')!.data).toMatchObject({ over: '1', usage: expect.stringContaining('"over":true'), zone: 'Europe/Berlin' });
  });


  it('a builder asks for a job and starts nothing; an assistant run may not ask', async () => {
    const { hub, user } = await setup({
      prepare: (dir) => {
        write(dir, 'widgets/importer/index.html', '<!doctype html><p>importer</p>');
        write(dir, 'widgets/importer/job.mjs', '#!/bin/sh\n', 0o755);
        write(dir, 'widgets/importer/widget.json', JSON.stringify({ version: 1, title: 'Importer', jobs: { backfill: { command: './job.mjs' } } }));
      },
    });
    const builder = hub.issueRunToken('ann', 'chat', undefined, 'builder');
    const assistant = hub.issueRunToken('ann', 'chat', undefined, 'assistant');
    const ask = (token: string, body: unknown) => fetch(`${hub.url}/api/workspace/jobs/requests`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect((await ask(builder.token, { widget: 'importer', job: 'backfill' })).status).toBe(201);
    expect((await ask(builder.token, { widget: 'importer', job: 'nothing' })).status).toBe(404);
    const refused = await ask(assistant.token, { widget: 'importer', job: 'backfill' });
    expect(refused.status).toBe(403);
    // The hub refuses an assistant's run at its guard (rules/run-paths.ts), before the route's own 'builder_only'.
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('token_not_allowed');
    expect(user.jobRequests).toEqual([expect.objectContaining({ run: builder.run, widget: 'importer', job: 'backfill' })]);
    expect(user.jobs.size).toBe(0);
  });
});
