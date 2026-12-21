// The allowance and jobs, on one machine: the walk of the file
// space, what counts as over, what a script and a job are told, a job's progress and end, one job
// at a time, stopping, its limit, its secrets, and where a job reaches the runner's socket. The
// same in real containers, with real users and a real database: containers.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { place, type Peer } from '../src/board-socket.ts';
import { plainSpawn, type UserIds } from '../src/exec.ts';
import { jobDigest, Jobs, progressLine, type JobEvent } from '../src/jobs.ts';
import { readJob, parseJobLimit, readRefreshEntries } from '../src/manifest.ts';
import { SecretStore } from '../src/secrets.ts';
import { Allowance, formatBytes, parseAllowance, walkFiles, type AllowanceTimings, type Usage } from '../src/usage.ts';
import { cleanupTmp, memoryLogger, tmpDir, until, write } from './helpers.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

describe('the allowance', () => {
  it('reads sizes as the scripts write them', () => {
    expect(parseAllowance('8g')).toBe(8 * 1024 ** 3);
    expect(parseAllowance('500M')).toBe(500 * 1024 ** 2);
    expect(parseAllowance('1073741824')).toBe(1024 ** 3);
    expect(parseAllowance('1.5g')).toBe(1.5 * 1024 ** 3);
    for (const bad of ['', 'x', '-1', '8 gb please', '0']) expect(parseAllowance(bad), bad).toBeNull();
    expect(formatBytes(1536)).toBe('1.5 KB');
  });

  it('walks the file space without following a link, counts a file with two names once, and names a folder it cannot look into', async () => {
    const dir = tmpDir('files-');
    write(dir, 'a/one.bin', 'x'.repeat(100_000));
    fs.linkSync(path.join(dir, 'a/one.bin'), path.join(dir, 'a/same.bin'));
    fs.symlinkSync('/', path.join(dir, 'a/root-link'));
    const first = await walkFiles(dir);
    expect(first.bytes).toBeGreaterThanOrEqual(100_000);
    expect(first.bytes).toBeLessThan(200_000);
    expect(first.unreadable).toBe(0);
    fs.mkdirSync(path.join(dir, 'hidden'), { mode: 0o700 });
    write(dir, 'hidden/big.bin', 'y'.repeat(1000));
    fs.chmodSync(path.join(dir, 'hidden'), 0o000);
    cleanups.push(() => fs.chmodSync(path.join(dir, 'hidden'), 0o700));
    const second = await walkFiles(dir);
    if (process.getuid?.() !== 0) {
      expect(second.unreadable).toBe(1);
      expect(second.examples).toEqual([path.join(dir, 'hidden')]);
    }
  });

  it('counts a file with several names once and every other entry once: the same total as remembering every entry it met', async () => {
    const dir = tmpDir('files-');
    write(dir, 'a/one.bin', 'x'.repeat(100_000));
    write(dir, 'a/b/two.bin', 'y'.repeat(30_000));
    write(dir, 'c/three.bin', 'z'.repeat(70_000));
    fs.mkdirSync(path.join(dir, 'empty/deeper'), { recursive: true });
    // one.bin has three names in three folders; two.bin a second one beside it.
    fs.linkSync(path.join(dir, 'a/one.bin'), path.join(dir, 'c/one-again.bin'));
    fs.linkSync(path.join(dir, 'a/one.bin'), path.join(dir, 'empty/deeper/one-more.bin'));
    fs.linkSync(path.join(dir, 'a/b/two.bin'), path.join(dir, 'a/b/two-again.bin'));
    const outside = tmpDir('outside-');
    write(outside, 'big.bin', 'w'.repeat(500_000));
    fs.symlinkSync(path.join(outside, 'big.bin'), path.join(dir, 'c/big-link'));
    // What the walk counted before it remembered only linked entries: every (device, inode) once.
    const seen = new Set<string>();
    let reference = 0;
    const visit = (p: string) => {
      const st = fs.lstatSync(p, { bigint: true });
      const key = `${st.dev}:${st.ino}`;
      if (!seen.has(key)) {
        seen.add(key);
        reference += Number(st.blocks) * 512;
      }
      if (st.isDirectory()) for (const name of fs.readdirSync(p)) visit(path.join(p, name));
    };
    visit(dir);
    expect(Number(fs.lstatSync(path.join(dir, 'a/one.bin')).blocks) * 512).toBeGreaterThanOrEqual(100_000);
    const walked = await walkFiles(dir);
    expect(walked.bytes).toBe(reference);
    expect(walked.entries).toBe(12);
    expect(walked.unreadable).toBe(0);
    // Each name is an entry; the second and third names add no blocks.
    fs.rmSync(path.join(dir, 'c/one-again.bin'));
    fs.rmSync(path.join(dir, 'empty/deeper/one-more.bin'));
    fs.rmSync(path.join(dir, 'a/b/two-again.bin'));
    const unlinked = await walkFiles(dir);
    expect(unlinked.entries).toBe(9);
    expect(unlinked.bytes).toBe(walked.bytes);
  });

  function allowance(limit: number, sizes: { files: number; database: number | null; unreadable?: number }, report: (u: Usage) => Promise<unknown> = async () => {}, timings: Partial<AllowanceTimings> = {}) {
    const log = memoryLogger();
    const a = new Allowance({
      limit,
      filesDir: '/files',
      filesState: 'ready',
      walk: async () => ({ bytes: sizes.files, entries: 1, unreadable: sizes.unreadable ?? 0, examples: sizes.unreadable ? ['/files/hidden'] : [], truncated: null }),
      databaseSize: async () => sizes.database,
      report,
      log,
      timings: { firstMs: 10, databaseEveryMs: 60_000, filesEveryMs: 600_000, reportEveryMs: 600_000, ...timings },
    });
    cleanups.push(() => a.stop());
    return { a, log };
  }

  it('is over when files and database together pass the limit, or when something cannot be measured; a script and a job are told', async () => {
    const sizes = { files: 600, database: 300 as number | null, unreadable: 0 };
    const { a } = allowance(1000, sizes);
    await a.measureAll();
    expect(a.current).toEqual({ files: 600, database: 300, limit: 1000, over: false });
    expect(a.refusal()).toBeNull();
    expect(JSON.parse(a.env().BOARD_USAGE!)).toEqual({ files: 600, database: 300, limit: 1000, over: false });
    expect(a.env().BOARD_OVER_ALLOWANCE).toBeUndefined();
    expect(a.env().BOARD_FILES).toBe('/files');
    sizes.database = 500;
    await a.measureAll();
    expect(a.current.over).toBe(true);
    expect(a.refusal()).toMatch(/over its allowance.*together more than its allowance/);
    expect(a.env().BOARD_OVER_ALLOWANCE).toBe('1');
    sizes.database = 0;
    sizes.unreadable = 1;
    await a.measureAll();
    expect(a.current.over).toBe(true);
    expect(a.refusal()).toMatch(/cannot look into everything.*\/files\/hidden/);
    expect(a.view().unmeasured).toEqual({ folders: 1, examples: ['/files/hidden'], truncated: null });
  });

  it('reports at the start and at once when "over" changes', async () => {
    const reports: Usage[] = [];
    const sizes = { files: 100, database: 0 as number | null };
    const { a } = allowance(1000, sizes, async (u) => {
      reports.push(u);
    });
    await a.measureAll();
    expect(reports).toHaveLength(1);
    sizes.files = 200;
    await a.afterJob();
    expect(reports).toHaveLength(1); // changed, but not over: with the next report, within 10 minutes
    sizes.files = 2000;
    await a.afterJob();
    expect(reports.map((r) => r.over)).toEqual([false, true]);
  });

  it('a report that could not measure the database is followed by one as soon as it can', async () => {
    const reports: Usage[] = [];
    // Right after a start (every wake of a sleeping workspace is one) the database does not answer yet.
    const sizes = { files: 100, database: null as number | null };
    const { a } = allowance(1000, sizes, async (u) => {
      reports.push(u);
    }, { databaseRetryMs: 50 });
    a.start();
    await until(() => reports.length === 1, 2000, 'the first report');
    expect(reports[0]).toMatchObject({ files: 100, database: 0 });
    // It answers: its size goes up at once, not 10 minutes later.
    sizes.database = 300;
    await until(() => reports.length === 2, 2000, 'the report with the database');
    expect(reports[1]).toEqual({ files: 100, database: 300, limit: 1000, over: false });
    // Measured, nothing more is owed: the next change waits for its usual 10 minutes.
    sizes.database = 310;
    await new Promise((r) => setTimeout(r, 300));
    expect(reports).toHaveLength(2);
  });
});

// ------------------------------------------------------------------------------- jobs

const NODE = process.execPath;

function jobWidget(dir: string, script: string, decl: Record<string, unknown> = {}) {
  write(dir, 'widgets/importer/index.html', '<!doctype html><p>importer</p>');
  write(dir, 'widgets/importer/backfill.mjs', `#!${NODE}\n${script}`, 0o755);
  write(dir, 'widgets/importer/widget.json', JSON.stringify({ version: 1, title: 'Importer', jobs: { backfill: { command: './backfill.mjs', title: 'Import everything', limit: '5m', ...decl } } }));
}

function jobs(dir: string, opts: { refusal?: () => string | null; secrets?: SecretStore; timings?: Record<string, number> } = {}) {
  const events: Array<{ id: string; event: JobEvent }> = [];
  let settled = 0;
  const log = memoryLogger();
  const j = new Jobs({
    read: (widget, job) => readJob(dir, widget, job),
    env: () => ({ PATH: process.env.PATH, BOARD_USAGE: '{"over":false}' }),
    secrets: opts.secrets ?? null,
    refusal: opts.refusal ?? (() => null),
    settle: async () => {
      settled += 1;
    },
    post: async (id, event) => {
      events.push({ id, event });
    },
    log,
    timings: { progressMs: 50, graceMs: 300, ...opts.timings },
  });
  cleanups.push(() => j.shutdown());
  // Every job-start carries the digest of what the page showed, as the hub sends it.
  const start = j.start.bind(j);
  j.start = async (trigger) => start({ digest: await digestOf(dir, String(trigger.widget), String(trigger.job)), ...trigger });
  return { j, events, log, settled: () => settled };
}

/** The digest of the job as its manifest says it, which the hub sends with job-start. */
async function digestOf(dir: string, widget: string, job: string): Promise<string> {
  const spec = await readJob(dir, widget, job);
  return 'error' in spec ? '' : jobDigest(spec);
}

const ended = (events: Array<{ event: JobEvent }>) => events.find((e) => !('progress' in e.event));

describe('jobs', () => {
  it('reads a job from widget.json: its command inside the widget, a limit of at most 12 hours, its secrets', async () => {
    const dir = tmpDir('ws-');
    jobWidget(dir, '');
    expect(await readJob(dir, 'importer', 'backfill')).toMatchObject({ widget: 'importer', job: 'backfill', title: 'Import everything', limitMs: 5 * 60_000, secrets: [] });
    expect(await readJob(dir, 'importer', 'other')).toEqual({ error: 'Widget "importer" has no job "other".' });
    expect(await readJob(dir, 'nobody', 'backfill')).toEqual({ error: 'There is no widget "nobody" in this workspace.' });
    expect(await readJob(dir, '../x', 'backfill')).toMatchObject({ error: expect.stringContaining('not a widget name') });
    expect(parseJobLimit(undefined)).toBe(3_600_000);
    expect(parseJobLimit('12h')).toBe(12 * 3_600_000);
    for (const bad of ['13h', '0m', '1d', 6, '6 h']) expect(parseJobLimit(bad), String(bad)).toBeNull();
    write(dir, 'widgets/importer/widget.json', JSON.stringify({ version: 1, title: 'I', jobs: { backfill: { command: '../../outside.mjs' } } }));
    expect(await readJob(dir, 'importer', 'backfill')).toMatchObject({ error: expect.stringContaining('must be inside widgets/importer/') });
    write(dir, 'widgets/importer/widget.json', JSON.stringify({ version: 1, title: 'I', jobs: { backfill: { command: './backfill.mjs', secrets: ['BOARD_TOKEN'] } } }));
    expect(await readJob(dir, 'importer', 'backfill')).toMatchObject({ error: expect.stringContaining('may not start with BOARD_') });
  });

  it('a refresh script declares "files": true when it writes the file space', async () => {
    const dir = tmpDir('ws-');
    write(dir, 'widgets/w/widget.json', JSON.stringify({ version: 1, title: 'W', refresh: { command: './r.mjs', every: '1h', files: true } }));
    write(dir, 'widgets/w/r.mjs', '#!/bin/sh\n', 0o755);
    write(dir, 'widgets/v/widget.json', JSON.stringify({ version: 1, title: 'V', refresh: { command: './r.mjs', every: '1h', files: 'yes' } }));
    write(dir, 'widgets/v/r.mjs', '#!/bin/sh\n', 0o755);
    const { entries } = await readRefreshEntries(dir);
    expect(entries.get('w')).toMatchObject({ files: true });
    expect(entries.get('v')).toMatchObject({ error: expect.stringContaining('"refresh.files"') });
  });

  it('takes progress from lines of JSON, passes it on at most once a second, and ends with done', async () => {
    expect(progressLine('{"progress": 0.4, "note": "2023"}')).toEqual({ progress: 0.4, note: '2023' });
    expect(progressLine('{"progress": 7}')).toEqual({ progress: 1, note: null });
    expect(progressLine('{"done": true, "message": "ok"}')).toEqual({ done: true, message: 'ok' });
    for (const other of ['', 'hello', '[1]', '{"progress": "x"}', `{"note": "${'x'.repeat(20_000)}"}`]) expect(progressLine(other)).toBeNull();
    const dir = tmpDir('ws-');
    jobWidget(dir, `const say = (o) => console.log(JSON.stringify(o));
for (let i = 1; i <= 10; i++) { say({ progress: i / 10, note: 'step ' + i }); await new Promise((r) => setTimeout(r, 20)); }
console.log('not a progress line');
say({ done: true, message: 'imported 10 parts; told ' + process.env.BOARD_USAGE + ' as job ' + process.env.BOARD_JOB });`);
    const { j, events, settled } = jobs(dir, { timings: { progressMs: 1000 } });
    expect(await j.start({ id: 'job_1', widget: 'importer', job: 'backfill' })).toEqual({ ok: true, message: '' });
    expect(j.running).toEqual({ id: 'job_1', widget: 'importer', job: 'backfill' });
    await until(() => ended(events), 10_000);
    expect(ended(events)!.event).toEqual({ done: true, ok: true, message: 'imported 10 parts; told {"over":false} as job job_1' });
    const progress = events.filter((e) => 'progress' in e.event);
    expect(progress.length).toBeLessThanOrEqual(2);
    await until(() => settled() === 1, 5000);
    expect(j.running).toBeNull();
  });

  it('one job at a time: a second is refused while one runs, and gets an end that says so', async () => {
    const dir = tmpDir('ws-');
    jobWidget(dir, `await new Promise((r) => setTimeout(r, 1500)); console.log(JSON.stringify({ done: true, message: 'slow' }));`);
    const { j, events } = jobs(dir);
    expect((await j.start({ id: 'job_a', widget: 'importer', job: 'backfill' })).ok).toBe(true);
    const second = await j.start({ id: 'job_b', widget: 'importer', job: 'backfill' });
    expect(second).toMatchObject({ ok: false, message: expect.stringContaining('one job runs at a time') });
    await until(() => events.find((e) => e.id === 'job_b'), 5000);
    expect(events.find((e) => e.id === 'job_b')!.event).toMatchObject({ done: true, ok: false });
    await until(() => events.find((e) => e.id === 'job_a' && !('progress' in e.event)), 10_000);
    // Started again after it ended: fine.
    expect((await j.start({ id: 'job_c', widget: 'importer', job: 'backfill' })).ok).toBe(true);
  });

  it('after a job whose processes could not all be ended, no job starts: the one that waited ends without running, and a later one is refused', async () => {
    // What is left of the job before could read the next one's environment and secrets; the
    // workspace restarts (Exec.endAll takes the job service for gone).
    const dir = tmpDir('ws-');
    const ran = path.join(dir, 'ran');
    jobWidget(dir, `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(ran)}, process.env.BOARD_JOB + '\\n');\nconsole.log(JSON.stringify({ done: true, message: 'ran' }));`);
    const events: Array<{ id: string; event: JobEvent }> = [];
    let failSettle!: (error: Error) => void;
    const j = new Jobs({
      read: (widget, job) => readJob(dir, widget, job),
      env: () => ({ PATH: process.env.PATH }),
      secrets: null,
      refusal: () => null,
      settle: () => new Promise((_, reject) => (failSettle = reject)),
      post: async (id, event) => void events.push({ id, event }),
      log: memoryLogger(),
      timings: { progressMs: 50, graceMs: 300 },
    });
    cleanups.push(() => j.shutdown());
    const end = (id: string) => events.find((e) => e.id === id && !('progress' in e.event))?.event;
    const digest = await digestOf(dir, 'importer', 'backfill');
    expect((await j.start({ id: 'job_a', widget: 'importer', job: 'backfill', digest })).ok).toBe(true);
    await until(() => end('job_a') && failSettle, 10_000);
    // The next one is taken while the end of the first one's processes is still going, and fails.
    expect((await j.start({ id: 'job_b', widget: 'importer', job: 'backfill', digest })).ok).toBe(true);
    failSettle(new Error('1 processes of job are still there after ending them'));
    expect(await until(() => end('job_b'), 10_000)).toMatchObject({ done: true, ok: false, message: expect.stringContaining('not every process of the job before could be ended') });
    expect(fs.readFileSync(ran, 'utf8')).toBe('job_a\n');
    expect(await j.start({ id: 'job_c', widget: 'importer', job: 'backfill', digest })).toMatchObject({ ok: false, message: 'The workspace is restarting; start the job again in a moment.' });
    expect(fs.readFileSync(ran, 'utf8')).toBe('job_a\n');
  });

  it('a project\'s job whose turn cannot be given back yet holds no later job', async () => {
    const dir = tmpDir('ws-');
    write(dir, 'widgets/importer/index.html', '<!doctype html><p>importer</p>');
    write(dir, 'widgets/importer/backfill.mjs', `#!${NODE}\nconsole.log(JSON.stringify({ done: true, message: 'project job' }));`, 0o755);
    write(dir, 'widgets/importer/quick.mjs', `#!${NODE}\nconsole.log(JSON.stringify({ done: true, message: 'quick' }));`, 0o755);
    write(dir, 'widgets/importer/widget.json', JSON.stringify({ version: 1, title: 'Importer', jobs: { backfill: { command: './backfill.mjs', title: 'Import' }, quick: { command: './quick.mjs', title: 'Quick' } } }));
    const events: Array<{ id: string; event: JobEvent }> = [];
    let releases = 0;
    const j = new Jobs({
      read: (widget, job) => readJob(dir, widget, job),
      env: () => ({ PATH: process.env.PATH }),
      secrets: null,
      refusal: () => null,
      settle: async () => {},
      // The project's turn: its release (the end of every process of its user) does not come back.
      project: (spec) => (spec.job === 'backfill' ? { spawn: plainSpawn, env: {}, release: () => ((releases += 1), new Promise<void>(() => {})) } : null),
      post: async (id, event) => void events.push({ id, event }),
      log: memoryLogger(),
      timings: { progressMs: 50, graceMs: 300 },
    });
    cleanups.push(() => j.shutdown());
    expect((await j.start({ id: 'job_p', widget: 'importer', job: 'backfill', digest: await digestOf(dir, 'importer', 'backfill') })).ok).toBe(true);
    await until(() => events.find((e) => e.id === 'job_p' && !('progress' in e.event)), 10_000);
    await until(() => releases === 1, 5000);
    expect((await j.start({ id: 'job_q', widget: 'importer', job: 'quick', digest: await digestOf(dir, 'importer', 'quick') })).ok).toBe(true);
    await until(() => events.find((e) => e.id === 'job_q' && !('progress' in e.event)), 10_000);
    expect(events.find((e) => e.id === 'job_q' && !('progress' in e.event))!.event).toMatchObject({ done: true, ok: true, message: 'quick' });
  });

  it('is not started while the workspace is over its allowance, nor for a job that does not exist, nor without the digest of what the page showed', async () => {
    const dir = tmpDir('ws-');
    jobWidget(dir, `console.log('ran')`);
    const { j, events } = jobs(dir, { refusal: () => 'The workspace is over its allowance: files 9 GB.' });
    expect(await j.start({ id: 'job_d', widget: 'importer', job: 'backfill', digest: undefined })).toEqual({ ok: false, message: 'job-start needs the "digest" of what the page showed' });
    expect(await j.start({ id: 'job_o', widget: 'importer', job: 'backfill' })).toMatchObject({ ok: false, message: expect.stringContaining('over its allowance') });
    expect(await j.start({ id: 'job_u', widget: 'importer', job: 'nothing' })).toMatchObject({ ok: false, message: expect.stringContaining('has no job') });
    await until(() => events.length >= 2, 5000);
    expect(events.map((e) => e.event)).toEqual([expect.objectContaining({ done: true, ok: false }), expect.objectContaining({ done: true, ok: false })]);
  });

  it('a job that fails says why (its own words or its error output, secrets replaced); one that is stopped says stopped; the limit ends it', async () => {
    const dir = tmpDir('ws-');
    jobWidget(dir, `console.error('the service said no'); process.exit(3);`);
    let { j, events } = jobs(dir);
    await j.start({ id: 'job_f', widget: 'importer', job: 'backfill' });
    await until(() => ended(events), 10_000);
    expect(ended(events)!.event).toEqual({
      done: true,
      ok: false,
      message: expect.stringMatching(/exited with code 3: the service said no/),
      // The runner's sentence with its code, the job's output as a value.
      messageSaid: { code: 'job.exit_output', values: { code: '3', output: expect.stringContaining('the service said no') } },
    });

    jobWidget(dir, `process.on('SIGTERM', () => { console.log(JSON.stringify({ progress: 0.5, note: 'stopping' })); process.exit(0); }); setInterval(() => {}, 1000); console.log(JSON.stringify({ progress: 0.1, note: 'started' }));`);
    ({ j, events } = jobs(dir));
    await j.start({ id: 'job_s', widget: 'importer', job: 'backfill' });
    await until(() => events.some((e) => 'progress' in e.event), 10_000);
    expect(await j.stop('job_s')).toEqual({ ok: true, message: '' });
    await until(() => ended(events), 10_000);
    expect(ended(events)!.event).toEqual({ stopped: true, message: expect.stringContaining('Stopped on the page'), messageSaid: { code: 'job.stopped' } });
    expect(await j.stop('job_s')).toEqual({ ok: true, message: 'the job had already ended' });
    expect(await j.stop('job_x')).toMatchObject({ ok: false });

    jobWidget(dir, `process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);`, { limit: '1m' });
    const spec = await readJob(dir, 'importer', 'backfill');
    expect('limitMs' in spec && spec.limitMs).toBe(60_000);
    // The same job with a limit too short for a declaration, and a stop it ignores: forced.
    const limited: Array<{ id: string; event: JobEvent }> = [];
    const shortSpec = { ...(spec as Exclude<typeof spec, { error: string }>), limitMs: 300 };
    const short = new Jobs({
      read: async () => shortSpec,
      env: () => ({ PATH: process.env.PATH }),
      secrets: null,
      refusal: () => null,
      settle: async () => {},
      post: async (id, event) => {
        limited.push({ id, event });
      },
      log: memoryLogger(),
      timings: { progressMs: 50, graceMs: 300 },
    });
    cleanups.push(() => short.shutdown());
    await short.start({ id: 'job_l', widget: 'importer', job: 'backfill', digest: jobDigest(shortSpec) });
    await until(() => ended(limited), 10_000);
    expect(ended(limited)!.event).toEqual({ done: true, ok: false, message: expect.stringContaining('stopped after its limit of 0 min'), messageSaid: { code: 'job.limit_minutes', values: { n: 0 } } });
  });

  it('gets exactly the secrets it declares; a new value it writes counts after it ran', async () => {
    const home = tmpDir('home-');
    const log = memoryLogger();
    const store = new SecretStore(path.join(home, '.board', 'secrets.json'), log);
    await store.load();
    // Values as the page sets them, without encryption (the store's own write).
    await (store as unknown as { write: (e: Array<[string, string]>, by: string) => Promise<unknown> }).write([['GARMIN_TOKEN', 'token-one-1234567'], ['OTHER_SECRET', 'other-value-98765']], 'page');
    const dir = tmpDir('ws-');
    jobWidget(dir, `import fs from 'node:fs';
const seen = Object.keys(process.env).filter((k) => k.endsWith('_TOKEN') || k.endsWith('_SECRET')).sort();
fs.appendFileSync(process.env.BOARD_SECRETS_OUT, 'GARMIN_TOKEN=token-two-7654321\\n');
console.error('using ' + process.env.GARMIN_TOKEN);
console.log(JSON.stringify({ done: true, message: 'saw ' + seen.join(',') }));`, { secrets: ['GARMIN_TOKEN'] });
    const { j, events } = jobs(dir, { secrets: store });
    await j.start({ id: 'job_k', widget: 'importer', job: 'backfill' });
    await until(() => ended(events), 10_000);
    expect(ended(events)!.event).toEqual({ done: true, ok: true, message: 'saw GARMIN_TOKEN' });
    expect(store.values().find((v) => v.name === 'GARMIN_TOKEN')?.value).toBe('token-two-7654321');
    expect(store.values().find((v) => v.name === 'OTHER_SECRET')?.value).toBe('other-value-98765');
  });

  it('a new value it writes counts also when it fails or is stopped by the person, and is redacted from its end', async () => {
    const home = tmpDir('home-');
    const store = new SecretStore(path.join(home, '.board', 'secrets.json'), memoryLogger());
    await store.load();
    await (store as unknown as { write: (e: Array<[string, string]>, by: string) => Promise<unknown> }).write([['GARMIN_TOKEN', 'token-one-1234567']], 'page');
    const token = () => store.values().find((v) => v.name === 'GARMIN_TOKEN')?.value;
    const dir = tmpDir('ws-');
    // Renewed, then failed: its error output quotes the new value.
    jobWidget(dir, `import fs from 'node:fs';
fs.appendFileSync(process.env.BOARD_SECRETS_OUT, 'GARMIN_TOKEN=token-failed-7654321\\n');
console.error('the service renewed token-failed-7654321 and then said no');
process.exit(3);`, { secrets: ['GARMIN_TOKEN'] });
    let { j, events } = jobs(dir, { secrets: store });
    await j.start({ id: 'job_rf', widget: 'importer', job: 'backfill' });
    await until(() => ended(events), 10_000);
    expect(ended(events)!.event).toMatchObject({ done: true, ok: false });
    expect(JSON.stringify(ended(events)!.event)).toContain('the service renewed [secret GARMIN_TOKEN] and then said no');
    expect(JSON.stringify(ended(events)!.event)).not.toContain('token-failed-7654321');
    expect(token()).toBe('token-failed-7654321');

    // Renewed, then stopped by the person.
    jobWidget(dir, `import fs from 'node:fs';
fs.appendFileSync(process.env.BOARD_SECRETS_OUT, 'GARMIN_TOKEN=token-stopped-7654321\\n');
console.log(JSON.stringify({ progress: 0.1, note: 'renewed' }));
setInterval(() => {}, 1000);`, { secrets: ['GARMIN_TOKEN'] });
    ({ j, events } = jobs(dir, { secrets: store }));
    await j.start({ id: 'job_rs', widget: 'importer', job: 'backfill' });
    await until(() => events.some((e) => 'progress' in e.event), 10_000);
    expect(await j.stop('job_rs')).toEqual({ ok: true, message: '' });
    await until(() => ended(events), 10_000);
    expect(ended(events)!.event).toMatchObject({ stopped: true });
    expect(token()).toBe('token-stopped-7654321');
  });

  it('a value it wrote earlier in the run is redacted from a later progress note, which still goes before its end', async () => {
    const store = new SecretStore(path.join(tmpDir('home-'), '.board', 'secrets.json'), memoryLogger());
    await store.load();
    await (store as unknown as { write: (e: Array<[string, string]>, by: string) => Promise<unknown> }).write([['GARMIN_TOKEN', 'token-one-1234567']], 'page');
    const dir = tmpDir('ws-');
    jobWidget(dir, `import fs from 'node:fs';
fs.appendFileSync(process.env.BOARD_SECRETS_OUT, 'GARMIN_TOKEN=token-renewed-7654321\\n');
console.log(JSON.stringify({ progress: 0.5, note: 'renewed token-renewed-7654321' }));
setTimeout(() => console.log(JSON.stringify({ done: true, message: 'done' })), 300);`, { secrets: ['GARMIN_TOKEN'] });
    const { j, events } = jobs(dir, { secrets: store });
    await j.start({ id: 'job_pn', widget: 'importer', job: 'backfill' });
    await until(() => ended(events), 10_000);
    const notes = events.filter((e) => 'progress' in e.event).map((e) => e.event);
    expect(notes).toEqual([{ progress: 0.5, note: 'renewed [secret GARMIN_TOKEN]' }]);
    expect(events.at(-1)!.event).toEqual({ done: true, ok: true, message: 'done' });
    expect(JSON.stringify(events)).not.toContain('token-renewed-7654321');
  });

  it('reads its BOARD_SECRETS_OUT for a note only when a progress event is sent: thousands of lines at once cost a few reads', async () => {
    const store = new SecretStore(path.join(tmpDir('home-'), '.board', 'secrets.json'), memoryLogger());
    await store.load();
    await (store as unknown as { write: (e: Array<[string, string]>, by: string) => Promise<unknown> }).write([['GARMIN_TOKEN', 'token-one-1234567']], 'page');
    let reads = 0;
    const counted = {
      beginRun: async (declared: readonly string[], what: Record<string, string>, outDir?: string | null) => {
        const run = await store.beginRun(declared, what, outDir);
        return { ...run, collect: async () => void (reads += 1, await run.collect()) };
      },
      redact: (t: string) => store.redact(t),
    };
    const dir = tmpDir('ws-');
    jobWidget(dir, `import fs from 'node:fs';
fs.appendFileSync(process.env.BOARD_SECRETS_OUT, 'GARMIN_TOKEN=token-renewed-7654321\\n');
let out = '';
for (let i = 1; i <= 2000; i++) out += JSON.stringify({ progress: i / 2000, note: 'row ' + i + ' token-renewed-7654321' }) + '\\n';
process.stdout.write(out);
setTimeout(() => console.log(JSON.stringify({ done: true, message: 'imported' })), 300);`, { secrets: ['GARMIN_TOKEN'] });
    const events: Array<{ id: string; event: JobEvent }> = [];
    const j = new Jobs({
      read: (widget, job) => readJob(dir, widget, job),
      env: () => ({ PATH: process.env.PATH }),
      secrets: counted,
      refusal: () => null,
      settle: async () => {},
      post: async (id, event) => void events.push({ id, event }),
      log: memoryLogger(),
      timings: { progressMs: 50, graceMs: 300 },
    });
    cleanups.push(() => j.shutdown());
    await j.start({ id: 'job_many', widget: 'importer', job: 'backfill', digest: await digestOf(dir, 'importer', 'backfill') });
    await until(() => ended(events), 10_000);
    const progress = events.filter((e) => 'progress' in e.event);
    expect(progress.length).toBeGreaterThan(0);
    expect(progress.length).toBeLessThan(20);
    expect(reads).toBe(progress.length);
    expect(ended(events)!.event).toEqual({ done: true, ok: true, message: 'imported' });
    expect(JSON.stringify(events)).not.toContain('token-renewed-7654321');
    expect(store.values().find((v) => v.name === 'GARMIN_TOKEN')?.value).toBe('token-renewed-7654321');
  });

  it('applies nothing for a job that never started: its database not ready, or stopped before its start', async () => {
    const dir = tmpDir('ws-');
    jobWidget(dir, `console.log('ran')`, { secrets: ['GARMIN_TOKEN'], database: true });
    const applied: boolean[] = [];
    const secrets = {
      beginRun: async () => ({ env: { BOARD_SECRETS_OUT: '/nowhere/out' }, missing: [], redact: (t: string) => t, collect: async () => {}, finish: async (apply: boolean) => (applied.push(apply), []) }),
      redact: (t: string) => t,
    };
    let database: (r: { ok: boolean; error?: string }) => void = () => {};
    const events: Array<{ id: string; event: JobEvent }> = [];
    const j = new Jobs({
      read: (widget, job) => readJob(dir, widget, job),
      env: () => ({ PATH: process.env.PATH }),
      secrets,
      refusal: () => null,
      settle: async () => {},
      ensureDatabase: () => new Promise((resolve) => (database = resolve)),
      post: async (id, event) => void events.push({ id, event }),
      log: memoryLogger(),
      timings: { progressMs: 50, graceMs: 300 },
    });
    cleanups.push(() => j.shutdown());
    const digest = await digestOf(dir, 'importer', 'backfill');
    const end = (id: string) => events.find((e) => e.id === id && !('progress' in e.event))?.event;
    await j.start({ id: 'job_n1', widget: 'importer', job: 'backfill', digest });
    await new Promise((r) => setTimeout(r, 50));
    database({ ok: false, error: 'no database' });
    await until(() => end('job_n1'), 10_000);
    expect(end('job_n1')).toMatchObject({ done: true, ok: false });
    // Stopped while it waited for the database.
    await j.start({ id: 'job_n2', widget: 'importer', job: 'backfill', digest });
    await new Promise((r) => setTimeout(r, 50));
    await j.stop('job_n2');
    database({ ok: true });
    await until(() => end('job_n2'), 10_000);
    expect(end('job_n2')).toMatchObject({ stopped: true });
    expect(applied).toEqual([false, false]);
  });

  it('a project\'s job writes its BOARD_SECRETS_OUT in the folder of the project\'s user, never in that of script or job', async () => {
    const home = tmpDir('home-');
    const scriptOut = tmpDir('script-out-');
    const jobOut = tmpDir('job-out-');
    const projectOut = tmpDir('project-out-');
    const store = new SecretStore(path.join(home, '.board', 'secrets.json'), memoryLogger(), scriptOut);
    await store.load();
    await (store as unknown as { write: (e: Array<[string, string]>, by: string) => Promise<unknown> }).write([['GARMIN_TOKEN', 'token-one-1234567']], 'page');
    const dir = tmpDir('ws-');
    jobWidget(dir, `import fs from 'node:fs';
import path from 'node:path';
const out = process.env.BOARD_SECRETS_OUT;
fs.appendFileSync(out, 'GARMIN_TOKEN=token-two-7654321\\nOTHER_SECRET=never-applied-12345\\n');
console.log(JSON.stringify({ done: true, message: path.dirname(out) + ' ' + (fs.statSync(out).mode & 0o777).toString(8) }));`, { secrets: ['GARMIN_TOKEN'] });
    const events: Array<{ id: string; event: JobEvent }> = [];
    let outDir: string | null | undefined = projectOut;
    const j = new Jobs({
      read: (widget, job) => readJob(dir, widget, job),
      env: () => ({ PATH: process.env.PATH }),
      secrets: store,
      secretsOutDir: jobOut,
      refusal: () => null,
      settle: async () => {},
      project: () => ({ spawn: plainSpawn, env: {}, ...(outDir === undefined ? {} : { secretsOutDir: outDir }), release: async () => {} }),
      post: async (id, event) => void events.push({ id, event }),
      log: memoryLogger(),
      timings: { progressMs: 50, graceMs: 300 },
    });
    cleanups.push(() => j.shutdown());
    const done = (id: string) => events.find((e) => e.id === id && !('progress' in e.event))?.event as { ok: boolean; message: string } | undefined;
    const digest = await digestOf(dir, 'importer', 'backfill');
    expect(await j.start({ id: 'job_p1', widget: 'importer', job: 'backfill', digest })).toMatchObject({ ok: true });
    await until(() => done('job_p1'), 10_000);
    expect(done('job_p1')).toMatchObject({ ok: true, message: `${projectOut} 620` });
    // Only the declared secret is applied, after the success; the file is gone.
    expect(store.values()).toEqual([{ name: 'GARMIN_TOKEN', value: 'token-two-7654321' }]);
    expect(fs.readdirSync(projectOut)).toEqual([]);
    expect(fs.readdirSync(jobOut)).toEqual([]);
    expect(fs.readdirSync(scriptOut)).toEqual([]);
    // A project's place without a folder of its user's (the job runs as the runner): a private
    // folder of the runner's, not the folder of script or job.
    outDir = undefined;
    expect(await j.start({ id: 'job_p2', widget: 'importer', job: 'backfill', digest })).toMatchObject({ ok: true });
    await until(() => done('job_p2'), 10_000);
    const used = done('job_p2')!.message.split(' ')[0]!;
    expect(done('job_p2')!.ok).toBe(true);
    expect([projectOut, jobOut, scriptOut]).not.toContain(used);
    expect(path.basename(used)).toMatch(/^board-secrets-/);
    expect(fs.existsSync(used)).toBe(false);
  });
});

describe('where a job reaches the runner', () => {
  const ids: UserIds = { runner: 1001, cli: { claude: 1002, codex: 1003, grok: 1013, agy: 1005, copilot: 1011, opencode: 1012 }, work: 1006, quiet: 1007, script: 1008, job: 1010, repoGroup: 1100, memoryGroup: 1101 };
  const peer = (uid: number, sid: number): Peer => ({ uid, gid: uid, pid: sid + 1, sid, chain: [sid + 1, sid] });

  it('by the session the job service started for it, with its widget, and as nothing else', () => {
    const jobsGoing = [{ widget: 'importer', kind: 'job' as const, pid: 700 }];
    const scripts = [{ widget: 'weather', kind: 'refresh' as const, pid: 800 }];
    expect(place(peer(1010, 700), [], scripts, ids, jobsGoing)).toEqual({ kind: 'script', script: { widget: 'importer', kind: 'job', pid: 700 } });
    // Not as a script's session, nor a job's session from the script user, nor one it is not in.
    expect(place(peer(1010, 800), [], scripts, ids, jobsGoing)).toMatchObject({ kind: 'refused', reason: expect.stringContaining('not part of a job') });
    expect(place(peer(1008, 700), [], scripts, ids, jobsGoing)).toMatchObject({ kind: 'refused' });
    expect(place(peer(1010, 900), [], scripts, ids, [])).toMatchObject({ kind: 'refused' });
  });

  it('a project\'s script or job is placed with its own user, as whom the runner then acts for it (when it keeps a file)', () => {
    const withProjects: UserIds = { ...ids, projects: [1201, 1202, 1203, 1204] };
    const jobsGoing = [{ widget: 'coachjob', kind: 'job' as const, pid: 700 }];
    const scripts = [{ widget: 'coach', kind: 'refresh' as const, pid: 800 }];
    expect(place(peer(1202, 800), [], scripts, withProjects, jobsGoing)).toEqual({ kind: 'script', script: { widget: 'coach', kind: 'refresh', pid: 800, as: 'project2' } });
    expect(place(peer(1201, 700), [], scripts, withProjects, jobsGoing)).toEqual({ kind: 'script', script: { widget: 'coachjob', kind: 'job', pid: 700, as: 'project1' } });
    // The script and job users are placed plainly, with no other user to act as.
    expect(place(peer(1008, 800), [], scripts, withProjects, jobsGoing)).toEqual({ kind: 'script', script: { widget: 'coach', kind: 'refresh', pid: 800 } });
    expect(place(peer(1203, 900), [], scripts, withProjects, jobsGoing)).toMatchObject({ kind: 'refused' });
  });
});
