// A job's one question (`ask`): how widget.json writes it, how an answer is checked, and, through the
// runner with the mock hub, that the runner checks the answer of every start against the question
// widget.json has then and gives the job exactly that answer as BOARD_JOB_INPUT.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Git } from '../src/git.ts';
import { HubClient } from '../src/hub.ts';
import { addDays, checkAnswer, readAsk, utcDay, type JobAsk } from '../src/job-ask.ts';
import { jobDigest } from '../src/jobs.ts';
import { readJob } from '../src/manifest.ts';
import { createLauncher } from '../src/process.ts';
import { Runner } from '../src/runner.ts';
import { agentWorkspace } from './agents-helpers.ts';
import { cleanupTmp, commitAll, memoryLogger, RUNNER_DIR, tmpDir, until, write } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

const HOW_FAR = {
  label: 'How far back',
  type: 'choice',
  default: '730',
  choices: [
    { value: '365', label: 'The last year' },
    { value: '730', label: 'The last two years' },
    { value: '1825', label: 'The last five years' },
  ],
};
const FROM_DAY = { label: 'From which day', type: 'date', min: '2010-01-01', max: 'today', default: '2024-01-01' };

const problemOf = (raw: unknown) => {
  const read = readAsk(raw);
  return 'problem' in read ? `${read.problem.field} ${read.problem.rule}` : null;
};

describe('a job\'s question in widget.json', () => {
  it('the hub\'s copy is this file, byte for byte', () => {
    expect(fs.readFileSync(path.join(RUNNER_DIR, '..', 'hub', 'src', 'shared', 'job-ask.ts'), 'utf8')).toBe(fs.readFileSync(path.join(RUNNER_DIR, 'src', 'job-ask.ts'), 'utf8'));
  });

  it('reads a choice and a date, with their labels trimmed', () => {
    expect(readAsk({ ...HOW_FAR, label: '  How far back ' })).toEqual({ ask: HOW_FAR });
    expect(readAsk(FROM_DAY)).toEqual({ ask: FROM_DAY });
    expect(readAsk({ label: 'Day', type: 'date' })).toEqual({ ask: { label: 'Day', type: 'date' } });
    expect(readAsk({ label: 'Pick', type: 'choice', choices: [{ value: 'a', label: 'A' }, { value: 'b.c_d-1', label: 'B' }] })).toEqual({
      ask: { label: 'Pick', type: 'choice', choices: [{ value: 'a', label: 'A' }, { value: 'b.c_d-1', label: 'B' }] },
    });
  });

  it('says what is wrong with a question that is not one', () => {
    const two = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }];
    expect(problemOf('How far')).toMatch(/^ask must be one question/);
    expect(problemOf({ label: 'x', type: 'text' })).toMatch(/^ask\.type must be "choice" or "date"/);
    expect(problemOf({ label: 'x', type: 'number' })).toMatch(/^ask\.type/);
    expect(problemOf({ type: 'choice', choices: two })).toMatch(/^ask\.label must be a short text/);
    expect(problemOf({ label: 'x'.repeat(81), type: 'choice', choices: two })).toMatch(/^ask\.label must be at most 80/);
    expect(problemOf({ label: 'a‮b', type: 'choice', choices: two })).toMatch(/^ask\.label must be plain text/);
    expect(problemOf({ label: 'x', type: 'choice', choices: [two[0]] })).toMatch(/^ask\.choices must be 2 to 8/);
    expect(problemOf({ label: 'x', type: 'choice', choices: Array.from({ length: 9 }, (_, i) => ({ value: `v${i}`, label: `L${i}` })) })).toMatch(/^ask\.choices must be 2 to 8/);
    expect(problemOf({ label: 'x', type: 'choice', choices: [two[0], { value: 'a', label: 'Again' }] })).toMatch(/^ask\.choices\[1\]\.value is "a" a second time/);
    expect(problemOf({ label: 'x', type: 'choice', choices: [two[0], { value: 'a b', label: 'B' }] })).toMatch(/^ask\.choices\[1\]\.value must be 1 to 64/);
    expect(problemOf({ label: 'x', type: 'choice', choices: [two[0], { value: 'v'.repeat(65), label: 'B' }] })).toMatch(/^ask\.choices\[1\]\.value/);
    expect(problemOf({ label: 'x', type: 'choice', choices: [two[0], { value: 'b' }] })).toMatch(/^ask\.choices\[1\]\.label must be a short text/);
    expect(problemOf({ label: 'x', type: 'choice', choices: [two[0], { value: 'b', label: 'B', note: 1 }] })).toMatch(/^ask\.choices\[1\] has "note"/);
    expect(problemOf({ label: 'x', type: 'choice', choices: two, default: 'c' })).toMatch(/^ask\.default must be one of the choices/);
    expect(problemOf({ label: 'x', type: 'choice', choices: two, min: '2020-01-01' })).toMatch(/^ask has "min"/);
    expect(problemOf({ label: 'x', type: 'date', choices: two })).toMatch(/^ask has "choices"/);
    expect(problemOf({ label: 'x', type: 'date', min: '2023-02-29' })).toMatch(/^ask\.min must be a day/);
    expect(problemOf({ label: 'x', type: 'date', max: 'tomorrow' })).toMatch(/^ask\.max must be a day/);
    expect(problemOf({ label: 'x', type: 'date', min: '2024-01-02', max: '2024-01-01' })).toMatch(/^ask\.min must not be after/);
    expect(problemOf({ label: 'x', type: 'date', default: 'today' })).toMatch(/^ask\.default must be a day/);
    expect(problemOf({ label: 'x', type: 'date', min: '2020-01-01', default: '2019-12-31' })).toMatch(/^ask\.default must be within/);
  });

  it('checks an answer: a choice\'s value, a day in its span, with today\'s slack; none for a job that asks nothing', () => {
    const choice = (readAsk(HOW_FAR) as { ask: JobAsk }).ask;
    const date = (readAsk(FROM_DAY) as { ask: JobAsk }).ask;
    const today = '2026-12-10';
    expect(checkAnswer(undefined, undefined, today, 1)).toBeNull();
    expect(checkAnswer(undefined, '365', today, 1)).toBe('not_asked');
    expect(checkAnswer(choice, '365', today, 1)).toBeNull();
    expect(checkAnswer(choice, undefined, today, 1)).toBe('missing');
    expect(checkAnswer(choice, '', today, 1)).toBe('missing');
    expect(checkAnswer(choice, '366', today, 1)).toBe('not_a_choice');
    expect(checkAnswer(choice, 365, today, 1)).toBe('not_a_choice');
    expect(checkAnswer(choice, 'The last year', today, 1)).toBe('not_a_choice');
    expect(checkAnswer(date, '2010-01-01', today, 1)).toBeNull();
    expect(checkAnswer(date, '2009-12-31', today, 1)).toBe('too_early');
    expect(checkAnswer(date, '2026-02-30', today, 1)).toBe('not_a_day');
    expect(checkAnswer(date, '2026-1-1', today, 1)).toBe('not_a_day');
    // `today`: the person may be a day ahead of UTC; not two.
    expect(checkAnswer(date, '2026-12-11', today, 1)).toBeNull();
    expect(checkAnswer(date, '2026-12-12', today, 1)).toBe('too_late');
    // The page, which knows the person's day, takes no slack.
    expect(checkAnswer(date, '2026-12-11', today, 0)).toBe('too_late');
    expect(checkAnswer({ label: 'x', type: 'date', min: 'today' }, '2026-12-09', today, 1)).toBeNull();
    expect(checkAnswer({ label: 'x', type: 'date', min: 'today' }, '2026-12-08', today, 1)).toBe('too_early');
  });

  it('a job\'s digest holds its question first, as the hub writes it; a job without one has the digest it had', async () => {
    const dir = tmpDir();
    write(dir, 'widgets/runs/job.mjs', '#!/bin/sh\n', 0o755);
    write(dir, 'widgets/runs/widget.json', JSON.stringify({
      version: 1,
      title: 'Runs',
      jobs: {
        import: { command: './job.mjs import', title: 'Import your history', limit: '6h', ask: HOW_FAR },
        since: { command: './job.mjs since', title: 'Import from a day', ask: FROM_DAY },
        plain: { command: './job.mjs', title: 'Plain' },
        broken: { command: './job.mjs', title: 'Broken', ask: { label: 'x', type: 'choice', choices: [] } },
      },
    }));
    const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
    const digestOf = async (job: string) => {
      const spec = await readJob(dir, 'runs', job);
      if ('error' in spec) throw new Error(spec.error);
      return jobDigest(spec);
    };
    expect(await digestOf('import')).toBe(sha256(
      '{"ask":{"choices":[{"label":"The last year","value":"365"},{"label":"The last two years","value":"730"},{"label":"The last five years","value":"1825"}],"default":"730","label":"How far back","type":"choice"},"command":"./job.mjs import","limit":360,"secrets":[]}',
    ));
    expect(await digestOf('since')).toBe(sha256('{"ask":{"default":"2024-01-01","label":"From which day","max":"today","min":"2010-01-01","type":"date"},"command":"./job.mjs since","limit":60,"secrets":[]}'));
    expect(await digestOf('plain')).toBe(sha256('{"command":"./job.mjs","limit":60,"secrets":[]}'));
    expect(await readJob(dir, 'runs', 'broken')).toEqual({ error: '"jobs.broken.ask.choices" of widget "runs" must be 2 to 8 choices, each { "value", "label" }.' });
  });
});

/** A job that writes what it got as BOARD_JOB_INPUT (or that it got none) as its last word. */
const SAYS_INPUT = `#!${process.execPath}
const input = process.env.BOARD_JOB_INPUT;
console.log(JSON.stringify({ done: true, message: input === undefined ? 'no input' : 'input=' + input + ' args=' + process.argv.slice(2).join(',') }));
`;

async function setup(manifest: Record<string, unknown>) {
  const hub = new MockHub({ routineTickMs: 0, secretsNeedProtection: false });
  await hub.listen();
  cleanups.push(() => hub.close());
  const token = hub.issueToken('ann');
  const ws = agentWorkspace();
  fs.mkdirSync(path.join(ws.dir, 'bin'), { recursive: true });
  fs.copyFileSync(path.join(RUNNER_DIR, '..', 'workspace-template', 'bin', 'board'), path.join(ws.dir, 'bin', 'board'));
  write(ws.dir, 'widgets/importer/index.html', '<!doctype html><p>importer</p>');
  write(ws.dir, 'widgets/importer/job.mjs', SAYS_INPUT, 0o755);
  write(ws.dir, 'widgets/importer/widget.json', JSON.stringify(manifest));
  commitAll(ws.dir, ws.env, 'Add the importer');
  // The runner's own environment has a BOARD_JOB_INPUT: no job gets it from there.
  const env = { ...ws.env, BOARD_HUB_URL: hub.url, BOARD_TOKEN: token, BOARD_JOB_INPUT: 'from-the-runner' };
  const runner = new Runner({
    dir: ws.dir,
    git: new Git(ws.dir, ws.env),
    hub: new HubClient(hub.url, token),
    log: memoryLogger(),
    launch: createLauncher(env),
    timings: { draftDebounceMs: 50, pollMs: 100, retryMinMs: 50, retryMaxMs: 200, refreshTimeLimitMs: 20_000, allowance: { firstMs: 10 }, jobs: { progressMs: 50, graceMs: 500 } },
    secretsFile: path.join(ws.home, '.board', 'secrets.json'),
    scriptEnv: env,
    jobsStateFile: path.join(ws.home, '.board-runner', 'jobs.json'),
  });
  await runner.start();
  cleanups.push(() => runner.stop());
  const user = hub.user('ann');
  await hub.waitFor(() => hub.online('ann') && user.snapshots.draft, 15_000, 'runner ready');
  /** Starts a job as the hub would, without the hub's checks, and waits for its end. */
  const run = async (job: string, input?: unknown) => {
    const res = await fetch(`${hub.url}/mock/jobs/ann/start-anyway`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ widget: 'importer', job, ...(input !== undefined ? { input } : {}) }) });
    const { id } = (await res.json()) as { id: string };
    return until(() => (user.jobs.get(id)?.state !== 'running' ? user.jobs.get(id) : null), 20_000, `the end of ${job}`);
  };
  return { run };
}

describe('the runner checks the answer of every start, and gives the job just that', () => {
  it('a choice: the right value reaches the script as BOARD_JOB_INPUT, never as an argument; missing, wrong or for a job that asks nothing, nothing starts', async () => {
    const { run } = await setup({
      version: 1,
      title: 'Importer',
      jobs: { import: { command: './job.mjs import', title: 'Import your history', ask: HOW_FAR }, plain: { command: './job.mjs plain', title: 'Plain' } },
    });
    expect(await run('import', '1825')).toMatchObject({ state: 'done', message: 'input=1825 args=import' });
    const missing = await run('import');
    expect(missing).toMatchObject({ state: 'failed', message: expect.stringContaining('This job asks “How far back”, and no answer came with the start') });
    expect(missing!.events.at(-1)).toMatchObject({ done: true, ok: false, messageSaid: { code: 'job.input_missing', values: { label: 'How far back' } } });
    const wrong = await run('import', '366; rm -rf ~');
    expect(wrong).toMatchObject({ state: 'failed', message: expect.stringContaining('is not an answer to “How far back”') });
    expect(wrong!.events.at(-1)).toMatchObject({ messageSaid: { code: 'job.input_wrong' } });
    expect((await run('import', 730))!.events.at(-1)).toMatchObject({ messageSaid: { code: 'job.input_wrong' } });
    // A job without a question gets no BOARD_JOB_INPUT, also not the runner's own; and refuses an answer.
    expect(await run('plain')).toMatchObject({ state: 'done', message: 'no input' });
    const notAsked = await run('plain', '365');
    expect(notAsked).toMatchObject({ state: 'failed', message: expect.stringContaining('This job asks nothing, but an answer came with the start') });
    expect(notAsked!.events.at(-1)).toMatchObject({ messageSaid: { code: 'job.input_not_asked' } });
  });

  it('a date: a day in its span starts; one before or after it, or not a day, does not; `today` with a day of slack', async () => {
    const { run } = await setup({
      version: 1,
      title: 'Importer',
      jobs: { since: { command: './job.mjs', title: 'Import from a day', ask: { label: 'From which day', type: 'date', min: '2010-01-01', max: 'today' } } },
    });
    const today = utcDay(Date.now());
    expect(await run('since', '2010-01-01')).toMatchObject({ state: 'done', message: 'input=2010-01-01 args=' });
    // The person's day may be ahead of UTC's by one.
    expect(await run('since', addDays(today, 1))).toMatchObject({ state: 'done', message: `input=${addDays(today, 1)} args=` });
    const late = await run('since', addDays(today, 2));
    expect(late).toMatchObject({ state: 'failed', message: expect.stringContaining(`is after ${addDays(today, 1)}, the last day “From which day” takes`) });
    expect(late!.events.at(-1)).toMatchObject({ messageSaid: { code: 'job.input_too_late' } });
    const early = await run('since', '2009-12-31');
    expect(early).toMatchObject({ state: 'failed', message: expect.stringContaining('2009-12-31 is before 2010-01-01') });
    expect(early!.events.at(-1)).toMatchObject({ messageSaid: { code: 'job.input_too_early' } });
    expect((await run('since', '2024-02-30'))!.events.at(-1)).toMatchObject({ messageSaid: { code: 'job.input_wrong' } });
  });
});
