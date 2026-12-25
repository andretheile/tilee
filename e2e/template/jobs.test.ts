// bin/board jobs and job start: what a tile can run at Ann's word, and the builder that asks her for it.

import { describe, expect, it } from 'vitest';
import { AtWork } from './support/at-work.ts';
import { Repository } from './support/repository.ts';

const SPANS = [['365', 'The last year'], ['730', 'The last two years'], ['1825', 'The last five years']].map(([value, label]) => ({ value, label }));
const importer = () =>
  Repository.of({
    importer: {
      manifest: {
        title: 'Importer',
        jobs: {
          import: { command: './job.mjs import', title: 'Import your history', ask: { label: 'How far back', type: 'choice', default: '730', choices: SPANS } },
          since: { command: './job.mjs since', title: 'From a day', ask: { label: 'From which day', type: 'date', min: '2010-01-01', max: 'today' } },
          plain: { command: './job.mjs', title: 'Plain', limit: '3h' },
        },
      },
      scripts: { 'job.mjs': '' },
    },
  });

it('jobs lists them with what each asks, and without a server too', async () => {
  const { stdout } = await importer().run(['jobs']);
  expect(stdout).toContain('importer plain  "Plain", at most 3h: ./job.mjs');
  expect(stdout).toContain('  asks "How far back": 365 (The last year), 730 (The last two years), 1825 (The last five years); picked first: 730');
  expect(stdout).toContain('  asks "From which day": a day YYYY-MM-DD from 2010-01-01 to today');
  expect(stdout).toContain('BOARD_JOB_INPUT');
});

describe('job start', () => {
  const start = (job: string, ...more: string[]) => ['job', 'start', 'importer', job, ...more];

  it('asks her, with the answer that the builder picks, and starts nothing', async () => {
    const ann = await AtWork.with(importer());
    const builder = await ann.builder();
    const picked = await builder.board(start('import', '--input', '1825'));
    expect(picked.stdout, picked.stderr).toContain('Asked the user');
    expect(picked.stdout).toContain('It asks "How far back": your answer 1825 is picked, and they can change it before Start.');
    const first = await builder.board(start('import'));
    expect(first.stdout, first.stderr).toContain('with 730 picked first. If they told you, ask again with --input <value>');
    expect((await builder.board(start('plain'))).stdout).toContain('Asked the user');
    const { jobs, requests } = await ann.page<{ jobs: { run: unknown }[]; requests: { widget: string; job: string }[] }>('GET', '/api/jobs');
    expect(jobs.map(({ run }) => run)).toEqual([null, null, null]);
    expect(requests.map(({ widget, job }) => `${widget}/${job}`).sort()).toEqual(['importer/import', 'importer/plain']);
  });

  it('refuses an answer that is none, a job that is not there, and whoever is not the builder', async () => {
    const ann = await AtWork.with(importer());
    const builder = await ann.builder();
    const cases: [string[], string][] = [
      [start('import', '--input', '366'), '--input for "How far back": "366" is not one of its answers: 365 (The last year)'],
      [start('since', '--input', '2009-12-31'), '2009-12-31 is before 2010-01-01'],
      [start('plain', '--input', '365'), 'The job "plain" asks nothing, so it takes no --input.'],
      [start('other'), 'declares no job "other"'],
    ];
    for (const [args, says] of cases) expect((await builder.board(args)).stderr, args.join(' ')).toContain(says);
    expect((await (await ann.chat()).board(start('plain'))).stderr).toContain('Only the builder asks for a job');
    expect((await ann.page('GET', '/api/jobs')).requests).toEqual([]);
  });
});

it('a workspace without a database and a file space says so plainly', async () => {
  const repository = importer();
  for (const args of [['db'], ['db', 'tables'], ['db', 'query', 'select 1'], ['db', 'size']]) {
    const { stdout, stderr } = await repository.run(args);
    expect(stdout + stderr, args.join(' ')).toContain('This board has no database');
  }
  expect((await repository.run(['files'])).stdout).toContain('This board has no file space');
  expect((await repository.run(['db', 'nothing'])).status).toBe(2);
  expect((await repository.run(['db', 'import', 'bad name!', 'x.csv'], { env: { PGHOST: '/nonexistent' } })).stderr).toContain('is not a table name');
});
