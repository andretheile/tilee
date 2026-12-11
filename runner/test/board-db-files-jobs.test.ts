// bin/board for the database, the file space and jobs, on one machine: what it says on a board
// without a database or a file space, how `check` reads jobs and "files", and a builder's request
// for a job. psql and the real database are tried in containers.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupTmp, runBoard, TEMPLATE_DIR, tmpDir, write, writeWorkspace } from './helpers.ts';
import { MockHub } from './mock-hub.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

function workspace(): string {
  const dir = tmpDir('ws-');
  writeWorkspace(dir);
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.copyFileSync(path.join(TEMPLATE_DIR, 'bin', 'board'), path.join(dir, 'bin', 'board'));
  return dir;
}

const noDb = { PGHOST: '', BOARD_SOCKET: '' };

describe('bin/board db, files and jobs', () => {
  it('says plainly that a local board has no database and no file space', async () => {
    const dir = workspace();
    for (const args of [['db'], ['db', 'tables'], ['db', 'query', 'select 1'], ['db', 'size']]) {
      const r = await runBoard(dir, args, noDb);
      expect(r.stdout + r.stderr, args.join(' ')).toContain('This board has no database');
    }
    expect((await runBoard(dir, ['files'], noDb)).stdout).toContain('This board has no file space');
    expect((await runBoard(dir, ['db', 'import', 'bad name!', 'x.csv'], { ...noDb, PGHOST: '/nonexistent' })).stderr).toContain('is not a table name');
    expect((await runBoard(dir, ['db', 'nothing'], noDb)).status).toBe(2);
  });

  it('check reads "jobs" and "refresh.files"', async () => {
    const dir = workspace();
    write(dir, 'widgets/importer/index.html', '<!doctype html><p>importer</p>');
    write(dir, 'widgets/importer/backfill.mjs', '#!/bin/sh\n', 0o755);
    write(dir, 'widgets/importer/widget.json', JSON.stringify({ version: 1, title: 'Importer', jobs: { backfill: { command: './backfill.mjs', title: 'Import', limit: '13h' }, 'Bad Name': {}, '1st': { command: './backfill.mjs' }, gone: { command: './gone.mjs' } }, refresh: { command: './backfill.mjs', every: '1h', files: 'yes' }, queries: { Weeks: { sql: 'select 1' }, wipe: { sql: 'delete from runs' }, odd: { sql: 'select $1', params: ['when'] }, fine: { sql: '-- weekly\nselect week from weekly where week >= $1', params: ['date'] } } }));
    const r = await runBoard(dir, ['check'], noDb);
    const out = r.stdout + r.stderr;
    expect(out).toContain('"jobs.backfill.limit" must be a number followed by m or h, from 1m to 12h');
    expect(out).toContain('"jobs": "Bad Name" is not a job name');
    expect(out).toContain('job gone script ./gone.mjs does not exist');
    expect(out).toContain('"refresh.files" is true');
    expect(out).toContain('"jobs": "1st" is not a job name');
    expect(out).toContain('"queries": "Weeks" is not a query name');
    expect(out).toContain('"queries.wipe.sql" must be one query that reads');
    expect(out).toContain('"queries.odd.params" must be a list');
    expect(out).not.toContain('queries.fine');
    const listed = await runBoard(dir, ['jobs'], noDb);
    expect(listed.stdout).toContain('importer backfill  "Import", at most 13h: ./backfill.mjs');
  });

  it('job start: only in a builder run, only for a declared job, and it only asks the user', async () => {
    const hub = new MockHub({ routineTickMs: 0 });
    await hub.listen();
    cleanups.push(() => hub.close());
    hub.issueToken('ann');
    const dir = workspace();
    write(dir, 'widgets/importer/index.html', '<!doctype html><p>importer</p>');
    write(dir, 'widgets/importer/backfill.mjs', '#!/bin/sh\n', 0o755);
    write(dir, 'widgets/importer/widget.json', JSON.stringify({ version: 1, title: 'Importer', jobs: { backfill: { command: './backfill.mjs' } } }));
    hub.user('ann').snapshots.draft = { commit: '', files: { 'widgets/importer/widget.json': fs.readFileSync(path.join(dir, 'widgets/importer/widget.json'), 'utf8') }, at: '' };
    const builder = hub.issueRunToken('ann', 'chat', undefined, 'builder');
    const env = (mode: string, token: string) => ({ ...noDb, BOARD_HUB_URL: hub.url, BOARD_TOKEN: token, BOARD_RUN_MODE: mode });
    const asked = await runBoard(dir, ['job', 'start', 'importer', 'backfill'], env('builder', builder.token));
    expect(asked.stdout, asked.stderr).toContain('Asked the user');
    expect(hub.user('ann').jobRequests).toEqual([expect.objectContaining({ widget: 'importer', job: 'backfill' })]);
    const assistant = await runBoard(dir, ['job', 'start', 'importer', 'backfill'], env('assistant', builder.token));
    expect(assistant.stderr).toContain('Only the builder asks for a job');
    const unknown = await runBoard(dir, ['job', 'start', 'importer', 'other'], env('builder', builder.token));
    expect(unknown.stderr).toContain('declares no job "other"');
    expect(hub.user('ann').jobRequests).toHaveLength(1);
    expect(hub.user('ann').jobs.size).toBe(0);
  });
  it('check, jobs and job start know a job\'s question: a wrong one is reported, the list shows it, --input is checked and proposed', async () => {
    const hub = new MockHub({ routineTickMs: 0 });
    await hub.listen();
    cleanups.push(() => hub.close());
    hub.issueToken('ann');
    const dir = workspace();
    const howFar = { label: 'How far back', type: 'choice', default: '730', choices: [{ value: '365', label: 'The last year' }, { value: '730', label: 'The last two years' }, { value: '1825', label: 'The last five years' }] };
    write(dir, 'widgets/importer/index.html', '<!doctype html><p>importer</p>');
    write(dir, 'widgets/importer/job.mjs', '#!/bin/sh\n', 0o755);
    write(dir, 'widgets/importer/widget.json', JSON.stringify({ version: 1, title: 'Importer', jobs: {
      import: { command: './job.mjs import', title: 'Import your history', ask: howFar },
      since: { command: './job.mjs since', title: 'From a day', ask: { label: 'From which day', type: 'date', min: '2010-01-01', max: 'today' } },
      plain: { command: './job.mjs', title: 'Plain' },
    } }));
    expect((await runBoard(dir, ['check'], noDb)).stdout + '').not.toContain('ask');
    // A question that is not one is reported like any other fault of a job.
    write(dir, 'widgets/other/index.html', '<!doctype html><p>other</p>');
    write(dir, 'widgets/other/job.mjs', '#!/bin/sh\n', 0o755);
    write(dir, 'widgets/other/widget.json', JSON.stringify({ version: 1, title: 'Other', jobs: {
      a: { command: './job.mjs', ask: { label: 'How far', type: 'choice', choices: [{ value: '1', label: 'One' }] } },
      b: { command: './job.mjs', ask: { label: 'How far', type: 'text' } },
      c: { command: './job.mjs', ask: { label: 'Day', type: 'date', max: 'tomorrow' } },
      d: { command: './job.mjs', ask: { label: 'Pick', type: 'choice', choices: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], default: 'c' } },
    } }));
    const checked = await runBoard(dir, ['check'], noDb);
    const out = checked.stdout + checked.stderr;
    expect(out).toContain('"jobs.a.ask.choices" must be 2 to 8 choices');
    expect(out).toContain('"jobs.b.ask.type" must be "choice" or "date"');
    expect(out).toContain('"jobs.c.ask.max" must be a day, such as "2020-01-01", or "today"');
    expect(out).toContain('"jobs.d.ask.default" must be one of the choices\' values');
    expect(out).not.toContain('jobs.import');
    fs.rmSync(path.join(dir, 'widgets/other'), { recursive: true });
    const listed = await runBoard(dir, ['jobs'], noDb);
    expect(listed.stdout).toContain('  asks "How far back": 365 (The last year), 730 (The last two years), 1825 (The last five years); picked first: 730');
    expect(listed.stdout).toContain('  asks "From which day": a day YYYY-MM-DD from 2010-01-01 to today');
    expect(listed.stdout).toContain('BOARD_JOB_INPUT');

    hub.user('ann').snapshots.draft = { commit: '', files: { 'widgets/importer/widget.json': fs.readFileSync(path.join(dir, 'widgets/importer/widget.json'), 'utf8') }, at: '' };
    const builder = hub.issueRunToken('ann', 'chat', undefined, 'builder');
    const env = { ...noDb, BOARD_HUB_URL: hub.url, BOARD_TOKEN: builder.token, BOARD_RUN_MODE: 'builder' };
    const wrong = await runBoard(dir, ['job', 'start', 'importer', 'import', '--input', '366'], env);
    expect(wrong.stderr).toContain('--input for "How far back": "366" is not one of its answers: 365 (The last year)');
    expect((await runBoard(dir, ['job', 'start', 'importer', 'since', '--input', '2009-12-31'], env)).stderr).toContain('2009-12-31 is before 2010-01-01');
    expect((await runBoard(dir, ['job', 'start', 'importer', 'plain', '--input', '365'], env)).stderr).toContain('The job "plain" asks nothing, so it takes no --input.');
    expect(hub.user('ann').jobRequests).toEqual([]);
    const proposed = await runBoard(dir, ['job', 'start', 'importer', 'import', '--input', '1825'], env);
    expect(proposed.stdout, proposed.stderr).toContain('It asks "How far back": your answer 1825 is picked, and they can change it before Start.');
    const plain = await runBoard(dir, ['job', 'start', 'importer', 'import'], env);
    expect(plain.stdout).toContain('with 730 picked first. If they told you, ask again with --input <value>');
    expect(hub.user('ann').jobRequests).toEqual([
      expect.objectContaining({ widget: 'importer', job: 'import', input: '1825' }),
      expect.objectContaining({ widget: 'importer', job: 'import' }),
    ]);
    expect(hub.user('ann').jobRequests[1]).not.toHaveProperty('input');
    expect(hub.user('ann').jobs.size).toBe(0);
  });
});
