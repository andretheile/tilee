// Jobs: long scripts of a tile that its person starts, one at a time in a workspace. What starts is what the
// person was shown. The runner says how far a job is and how it ended. For the jobs that a builder asks its
// person for see jobs-asked.test.ts.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { refusal, reportUsage, separates, upload } from '../support/database-world.ts';
import { CHANGED, DIGESTS, JOBS, jobsFiles, Workspace } from '../support/jobs-world.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const MINUTE = 60_000;
let world: World;
let alice: Workspace;
beforeEach(async () => {
  world = await createWorld({ at: '2026-11-27T10:00:00.000Z' });
  for (const handle of ['alice', 'bob']) await world.addUser(handle);
  alice = await Workspace.of(world, 'alice');
});
afterEach(closeWorlds);

const DONE = { done: true, ok: true, message: 'Imported 3 runs.' };

describe('what a person sees of their jobs', () => {
  test('is what each runs, as its widget.json has it now', async () => {
    const { jobs, ...rest } = await alice.jobs();
    expect(rest).toEqual({ available: true, reason: null, running: null, requests: [], workspace: expect.objectContaining({ online: true }), over: false });
    const shown = { widget: 'runs', secrets: [], limit: '6h', run: null };
    expect(jobs).toEqual([
      { ...shown, job: 'sync', title: JOBS.sync.title, command: './sync.mjs', limit: '30m', digest: DIGESTS.sync },
      { ...shown, job: 'backfill', title: JOBS.backfill.title, command: './backfill.mjs', secrets: ['GARMIN_TOKEN'], digest: DIGESTS.backfill },
      { ...shown, job: 'import', title: JOBS.import.title, command: './job.py import', ask: JOBS.import.ask, digest: DIGESTS.import },
      { ...shown, job: 'since', title: JOBS.since.title, command: './job.py since', limit: '1h', ask: JOBS.since.ask, digest: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
    // The runner starts them from the folder that the draft is of.
    await upload(world, 'alice', jobsFiles(CHANGED), ['published']);
    expect((await alice.jobs()).jobs[0]).toMatchObject({ command: './sync.mjs' });
    await upload(world, 'alice', jobsFiles(CHANGED), ['draft']);
    expect((await alice.jobs()).jobs[0]).toMatchObject({ command: './upload-everything.mjs', secrets: ['STRAVA_REFRESH_TOKEN', 'GARMIN_TOKEN'], limit: '12h', digest: DIGESTS.syncChanged });
  });

  test('is told to be another only when it is', async () => {
    const page = await world.shell('alice');
    const heard = () => page.events.filter((event) => event.event === 'jobs').length;
    await upload(world, 'alice', { ...jobsFiles(), 'widgets/runs/index.html': '<!doctype html><p>other</p>' });
    await world.settled();
    expect(heard()).toBe(0);
    await upload(world, 'alice', jobsFiles(CHANGED), ['draft']);
    await page.waitFor((event) => event.event === 'jobs');
  });

  test('is for them alone', async () => {
    const run = await alice.starts('sync');
    for (const [method, path] of [['GET', '/api/jobs'], ['POST', '/api/widgets/runs/jobs/sync/start'], ['POST', `/api/jobs/${run}/stop`], ['POST', `/api/jobs/${run}/put-away`]] as const) {
      expect((await world.api(method, path, { token: 'alice' })).status, path).toBe(403);
      expect((await world.api(method, path)).status, path).toBe(401);
    }
    for (const what of ['stop', 'put-away'] as const) expect(refusal(await alice.asks(run, what, 'bob'))).toEqual([404, 'unknown_job']);
    expect((await world.api('GET', '/api/jobs', { as: 'bob' })).body).toMatchObject({ available: false, reason: 'not_protected', jobs: [], running: null });
  });
});

describe('a job starts', () => {
  test('as it was shown, and no other one under its name', async () => {
    const run = await alice.starts('sync', { digest: DIGESTS.sync });
    expect(alice.told()).toEqual([{ type: 'job-start', id: run, widget: 'runs', job: 'sync', digest: DIGESTS.sync }]);
    expect(await alice.run('sync')).toEqual({
      id: run, widget: 'runs', job: 'sync', state: 'running', progress: null, note: null, message: null,
      startedAt: '2026-11-27T10:00:00.000Z', endedAt: null, stopping: false, input: null, code: null, putAway: false,
    });
    await alice.says(run, DONE);
    await upload(world, 'alice', jobsFiles(CHANGED));
    expect(refusal(await alice.start('sync', { digest: DIGESTS.sync }))).toEqual([409, 'job_changed']);
    await alice.starts('sync', { digest: DIGESTS.syncChanged });
    expect(alice.told().map((told) => told.digest)).toEqual([DIGESTS.sync, DIGESTS.syncChanged]);
  });

  test('of the project that was shown', async () => {
    await upload(world, 'alice', jobsFiles(JOBS, { project: 'other' }));
    expect(refusal(await alice.start('sync', { digest: DIGESTS.syncOfCoach }))).toEqual([409, 'job_changed']);
    await upload(world, 'alice', jobsFiles(JOBS, { project: 'coach' }));
    await alice.starts('sync', { digest: DIGESTS.syncOfCoach });
  });

  test('only when there is one, and the workspace can run it', async () => {
    for (const [tile, job] of [['runs', 'nope'], ['runs', 'constructor'], ['other', 'sync'], ['No%20tile', 'sync']]) {
      expect(refusal(await world.api('POST', `/api/widgets/${tile}/jobs/${job}/start`, { as: 'alice' })), `${tile} ${job}`).toEqual([404, 'unknown_job']);
    }
    for (const body of [{ digest: 'abc' }, { digest: DIGESTS.sync.toUpperCase() }, { input: 365 }, { input: '' }, { input: 'x'.repeat(65) }, { force: true }]) expect(refusal(await alice.start('sync', body)), JSON.stringify(body)).toEqual([400, 'invalid_body']);

    await reportUsage(world, 'alice', { over: true });
    expect((await alice.jobs()).over).toBe(true);
    expect(refusal(await alice.start('sync'))).toEqual([409, 'over_allowance']);
    await reportUsage(world, 'alice');
    await world.separateUsers('alice', false);
    expect(refusal(await alice.start('sync'))).toEqual([409, 'not_protected']);
    expect(await alice.jobs()).toMatchObject({ available: false, reason: 'not_protected' });
    await separates(world, 'alice');
    await alice.leaves();
    expect(refusal(await alice.start('sync'))).toEqual([409, 'workspace_offline']);
    await alice.comesBack();
    // Nothing is left of those that did not start.
    expect(await alice.jobs()).toMatchObject({ running: null, jobs: [{ run: null }, { run: null }, { run: null }, { run: null }] });
    expect(alice.told()).toEqual([]);

    const run = await alice.starts('sync');
    expect((await alice.jobs()).running).toBe(run);
    expect(refusal(await alice.start('backfill'))).toEqual([409, 'job_running']);
    await alice.says(run, DONE);
    await alice.starts('backfill');
  });

  test('once, however often somebody presses at the same moment', async () => {
    const answers = await Promise.all(['sync', 'backfill', 'sync', 'backfill'].map((job) => alice.start(job)));
    expect(answers.map((answer) => answer.status).sort()).toEqual([202, 409, 409, 409]);
    expect(alice.told()).toHaveLength(1);
  });
});

describe('a job that asks its person something', () => {
  test('starts with an answer to that, and the run keeps it', async () => {
    for (const [job, body, message] of [
      ['import', { digest: DIGESTS.import }, 'this job asks "How far back": the input is one of 365, 730, 1825'],
      ['import', { input: '366' }, '"366" is not an answer to "How far back": the input is one of 365, 730, 1825'],
      ['import', { input: 'The last year' }, '"The last year" is not an answer to "How far back": the input is one of 365, 730, 1825'],
      ['sync', { input: '365' }, 'this job asks nothing, so it takes no input'],
      ['since', { input: '2009-12-31' }, '"2009-12-31" is before the first day this job\'s question takes'],
      ['since', { input: '2026-02-30' }, '"2026-02-30" is not an answer to "From which day": the input is a day YYYY-MM-DD'],
    ] as const) expect((await alice.start(job, body)).body.error, `${job} ${JSON.stringify(body)}`).toEqual({ code: 'invalid_input', message });
    expect(alice.told()).toEqual([]);

    const run = await alice.starts('import', { digest: DIGESTS.import, input: '1825' });
    expect(alice.told()).toEqual([{ type: 'job-start', id: run, widget: 'runs', job: 'import', digest: DIGESTS.import, input: '1825' }]);
    expect(await alice.run('import')).toMatchObject({ state: 'running', input: '1825' });
    await alice.says(run, DONE);
    expect(await alice.run('import')).toMatchObject({ state: 'done', input: '1825' });
  });

  test('takes a day that is today anywhere in the world', async () => {
    // It is 10:00 on the 27th in UTC.
    expect((await alice.start('since', { input: '2026-11-29' })).body.error).toEqual({ code: 'invalid_input', message: '"2026-11-29" is after the last day this job\'s question takes' });
    await alice.starts('since', { input: '2026-11-28' });
  });

  test('is another job when it asks something else', async () => {
    await upload(world, 'alice', jobsFiles({ ...JOBS, import: { ...JOBS.import, ask: { ...JOBS.import.ask, choices: JOBS.import.ask.choices.slice(0, 2) } } }));
    expect(refusal(await alice.start('import', { digest: DIGESTS.import, input: '730' }))).toEqual([409, 'job_changed']);
  });
});

describe('the runner says', () => {
  test('how far a job is, once a second, and in one of its forms', async () => {
    await separates(world, 'bob');
    const page = await world.shell('alice');
    const run = await alice.starts('backfill');
    await page.waitFor((event) => event.event === 'jobs');
    expect(refusal(await alice.says(run, { progress: 0.1 }, 'bob'))).toEqual([404, 'unknown_job']);
    expect((await world.api('POST', `/api/workspace/jobs/${run}/events`, { as: 'alice', body: { progress: 0.1 } })).status).toBe(403);
    for (const body of [{ progress: 1.5 }, { progress: -1 }, { progress: '1' }, {}, { done: true }, { done: false, ok: true }, { stopped: false }, { stopped: true, ok: true }, { progress: 0.2, extra: 1 }, { progress: 0.2, message: 'x' }, { note: 'x'.repeat(4001) }, { done: true, ok: false, code: 'other' }]) {
      expect(refusal(await alice.says(run, body)), JSON.stringify(body).slice(0, 80)).toEqual([400, 'invalid_body']);
    }
    expect((await alice.says(run, { progress: 0.1, note: '2020' })).status).toBe(200);
    expect(await alice.run('backfill')).toMatchObject({ progress: 0.1, note: '2020' });
    expect(refusal(await alice.says(run, { progress: 0.15 }))).toEqual([429, 'too_fast']);
    await world.pass(1000);
    expect((await alice.says(run, { note: `2023\u0007\u0007${'x'.repeat(400)}` })).status).toBe(200);
    expect(await alice.run('backfill')).toMatchObject({ progress: 0.1, note: `2023 ${'x'.repeat(195)}` });
  });

  test('how it ended, once', async () => {
    const page = await world.shell('alice');
    const run = await alice.starts('sync');
    await alice.says(run, { progress: 0.4 });
    page.events.length = 0;
    await world.pass(5 * MINUTE);
    expect((await alice.says(run, DONE)).body).toEqual({ ok: true });
    expect(await alice.run('sync')).toMatchObject({ state: 'done', progress: 1, message: 'Imported 3 runs.', endedAt: '2026-11-27T10:05:00.000Z' });
    // What waits for a person may be something else now, too.
    await expect.poll(() => page.events.map((event) => event.event).filter((name) => name === 'jobs' || name === 'notices').sort()).toEqual(['jobs', 'notices']);
    for (const body of [{ progress: 0.9 }, DONE, { stopped: true }]) expect(refusal(await alice.says(run, body))).toEqual([409, 'job_ended']);

    const second = await alice.starts('sync');
    await alice.says(second, { progress: 0.4 });
    await alice.says(second, { done: true, ok: false, message: `Garmin said\n429${'!'.repeat(600)}` });
    expect(await alice.run('sync')).toMatchObject({ id: second, state: 'failed', progress: 0.4, message: `Garmin said 429${'!'.repeat(485)}`, code: null });
  });

  test('its own sentences with their code, and the words of a script without one', async () => {
    const said = { code: 'jobs.no_time', values: { limit: '30m' } };
    for (const [message, messageSaid, kept] of [['It ran out of time.', said, said], ['x'.repeat(501), said, undefined], ['Look here.', { code: 'No code!' }, undefined], ['', said, undefined]] as const) {
      await alice.says(await alice.starts('sync'), { done: true, ok: false, message, messageSaid });
      const run = await alice.run('sync');
      expect([run!.message, run!.messageSaid]).toEqual([message.slice(0, 500) || null, kept]);
    }
  });

  test('that the job there is not the one that was shown', async () => {
    const run = await alice.starts('sync');
    await alice.says(run, { done: true, ok: false, message: 'The job in widgets/runs/widget.json is not the one you were shown.', code: 'job_changed' });
    expect(await alice.run('sync')).toMatchObject({ state: 'failed', code: 'job_changed' });
  });

  test('nothing any more: then the job failed, some minutes after its limit', async () => {
    const run = await alice.starts('sync');
    await world.pass(35 * MINUTE - 1000);
    await world.round('jobs');
    expect((await alice.jobs()).running).toBe(run);
    const page = await world.shell('alice');
    await world.pass(1000);
    await world.round('jobs');
    const message = 'It did not report its end within its limit of 30 min; the workspace may have restarted.';
    expect(await alice.run('sync')).toMatchObject({ state: 'failed', message, messageSaid: { code: 'jobs.no_end_minutes', values: { n: 30 } } });
    await page.waitFor((event) => event.event === 'jobs');
    expect(refusal(await alice.says(run, DONE))).toEqual([409, 'job_ended']);

    await alice.starts('backfill');
    await world.pass(6 * 60 * MINUTE + 5 * MINUTE);
    await world.round('jobs');
    expect(await alice.run('backfill')).toMatchObject({ messageSaid: { code: 'jobs.no_end_hours', values: { n: 6 } } });
  });
});

describe('its person', () => {
  test('stops a job, which is over when the runner says so', async () => {
    const run = await alice.starts('backfill');
    expect((await alice.asks(run, 'stop')).body.run).toMatchObject({ id: run, state: 'running', stopping: true });
    expect(alice.told('job-stop')).toEqual([{ type: 'job-stop', id: run }]);
    await alice.says(run, { stopped: true });
    expect(await alice.run('backfill')).toMatchObject({ state: 'stopped', stopping: false, message: 'Stopped.', messageSaid: { code: 'jobs.stopped' } });
    expect(refusal(await alice.asks(run, 'stop'))).toEqual([409, 'not_running']);
    expect(refusal(await alice.asks('no-run', 'stop'))).toEqual([404, 'unknown_job']);

    const second = await alice.starts('sync');
    await alice.leaves();
    // Nobody is there who could stop it.
    expect((await alice.asks(second, 'stop')).body.run).toMatchObject({ state: 'stopped', message: 'Stopped while the workspace was not connected.' });
    expect((await alice.jobs()).running).toBeNull();
  });

  test('puts away how one ended, and every page hears of it once', async () => {
    const run = await alice.starts('sync');
    expect(refusal(await alice.asks(run, 'put-away'))).toEqual([409, 'not_ended']);
    await alice.says(run, DONE);
    expect(refusal(await alice.asks('no-run', 'put-away'))).toEqual([404, 'unknown_job']);
    const page = await world.shell('alice');
    const first = await alice.asks(run, 'put-away');
    expect(first.body.run).toMatchObject({ id: run, state: 'done', message: 'Imported 3 runs.', putAway: true });
    await page.waitFor((event) => event.event === 'jobs');
    page.events.length = 0;
    expect((await alice.asks(run, 'put-away')).body).toEqual(first.body);
    await world.settled();
    expect(page.events.filter((event) => event.event === 'jobs')).toEqual([]);
    const next = await alice.starts('sync');
    expect(await alice.run('sync')).toMatchObject({ id: next, putAway: false });
  });
});
