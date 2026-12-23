// Jobs, the hub's part: the jobs a widget declares, started and stopped by the
// user only, one at a time per workspace, reported by the runner, and the builder's request that the
// user confirms on the page; its owner puts an ended run's result away.
//
// Refusals first: a workspace token or a run token starts, stops or confirms nothing; only a
// builder's run token may ask; a job of a widget that left the snapshot, a second job, a job in a
// workspace without the protection mark or over its allowance, does not start; a runner reports only
// its own jobs, at most once a second, and nothing after the end.

import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JOB_GRACE_MS } from '../src/jobs.ts';
import type { JobsResponse } from '../src/shared/types.ts';
import { boardFiles, idFor, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { runnerKey } from './runner-key.ts';
import { createWorld, REPORT, type World } from './world.ts';

afterAll(removeTempDirs);

let world: World;
let runner: EventStream;
let clock: number;

type Trigger = Record<string, any>;

const RUNS = {
  version: 1,
  title: 'Runs',
  jobs: {
    backfill: { command: './backfill.mjs', title: 'Import everything since 2020', secrets: ['GARMIN_TOKEN'], limit: '6h' },
    sync: { command: './sync.mjs', title: 'Sync the last month', limit: '30m' },
  },
};

/**
 * The digest of each job's definition, which "Start" sends back: SHA-256
 * hex of {"command":…,"limit":<minutes>,"secrets":[…sorted…]}, written here by hand.
 */
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const DIGEST = {
  backfill: sha256('{"command":"./backfill.mjs","limit":360,"secrets":["GARMIN_TOKEN"]}'),
  sync: sha256('{"command":"./sync.mjs","limit":30,"secrets":[]}'),
};

const files = (runs: Record<string, unknown> | null = RUNS) =>
  boardFiles(runs ? { 'widgets/runs/index.html': '<!doctype html><p>runs</p>', 'widgets/runs/widget.json': JSON.stringify(runs) } : {});

async function upload(snapshot: Record<string, string>, handle = 'alice'): Promise<void> {
  for (const kind of ['published', 'draft']) {
    const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files: snapshot } });
    expect(res.status, res.text).toBe(200);
  }
}

const protect = async (handle: string) => {
  world.separateUsers(handle);
  expect((await world.api('PUT', '/api/workspace/secrets', { token: handle, body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
};
const usage = (over = false, handle = 'alice') => world.api('PUT', '/api/workspace/usage', { token: handle, body: { files: 1, database: 1, limit: 100, over } });

beforeEach(async () => {
  clock = Date.parse('2026-11-27T10:00:00.000Z');
  world = await createWorld({ now: () => clock, routineTickMs: 0, jobSweepMs: 0 });
  for (const handle of ['alice', 'bob']) {
    world.addUser(handle);
    expect((await world.api('PUT', '/api/workspace/agents', { token: handle, body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: handle, body: { agent: 'claude' } })).status).toBe(200);
  }
  await protect('alice');
  expect((await usage()).status).toBe(200);
  await upload(files());
  runner = await world.runner('alice');
});
afterEach(() => world.close());

const triggers = (type: string) => runner.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === type).map((e) => e.data as Trigger);
const start = (job = 'backfill', init: { as?: string; token?: string; headers?: Record<string, string> } = { as: 'alice' }) =>
  world.api('POST', `/api/widgets/runs/jobs/${job}/start`, init);
const jobs = async (as = 'alice') => (await world.api<JobsResponse>('GET', '/api/jobs', { as })).body;
const event = (id: string, body: unknown, token = 'alice') => world.api('POST', `/api/workspace/jobs/${id}/events`, { token, body });

/** A run of `conversation` that is going, with its trigger and token. */
async function going(conversation: 'builder' | 'assistant'): Promise<Trigger> {
  const before = triggers('agent-run').length;
  const res = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Import my runs', conversation } });
  expect(res.status, res.text).toBe(202);
  const trigger = await waitFor(() => triggers('agent-run')[before]);
  await world.answer('alice', trigger.id, true);
  return trigger;
}

describe('who starts, stops and confirms (refusals first)', () => {
  it('a workspace token or a run token starts, stops or confirms nothing', async () => {
    const builder = await going('builder');
    const asRun = { headers: { authorization: `Bearer ${builder.runToken}` } };
    expect((await start('backfill', { token: 'alice' })).status).toBe(403);
    expect((await start('backfill', asRun)).status).toBe(403);
    const started = await start();
    expect(started.status).toBe(202);
    const id = started.body.id as string;
    expect((await world.api('POST', `/api/jobs/${id}/stop`, { token: 'alice' })).status).toBe(403);
    expect((await world.api('POST', `/api/jobs/${id}/stop`, asRun)).status).toBe(403);
    expect((await world.api('GET', '/api/jobs', { token: 'alice' })).status).toBe(403);
    // The builder may ask; the user confirms. The builder cannot confirm its own request.
    const asked = await world.api('POST', '/api/workspace/jobs/requests', { ...asRun, body: { widget: 'runs', job: 'sync' } });
    expect(asked.status).toBe(201);
    const request = asked.body.request as string;
    expect((await world.api('POST', `/api/jobs/requests/${request}/start`, asRun)).status).toBe(403);
    expect((await world.api('POST', `/api/jobs/requests/${request}/start`, { token: 'alice' })).status).toBe(403);
    expect((await jobs()).requests).toEqual([expect.objectContaining({ id: request, run: builder.run, widget: 'runs', job: 'sync', title: 'Sync the last month', state: 'waiting' })]);
    // Nothing started by asking: still only the user's job.
    expect(triggers('job-start')).toHaveLength(1);
  });

  it('only a builder\'s run token asks, for a job its widget declares', async () => {
    const assistant = await going('assistant');
    expect((await world.api('POST', '/api/workspace/jobs/requests', { headers: { authorization: `Bearer ${assistant.runToken}` }, body: { widget: 'runs', job: 'sync' } })).status).toBe(403);
    expect((await world.api('POST', '/api/workspace/jobs/requests', { token: 'alice', body: { widget: 'runs', job: 'sync' } })).status).toBe(403);
    expect((await world.api('POST', '/api/workspace/jobs/requests', { as: 'alice', body: { widget: 'runs', job: 'sync' } })).status).toBe(403);
    await world.api('POST', `/api/workspace/runs/${assistant.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'ok', error: null, commit: null }] } });
    const builder = await going('builder');
    const asRun = { headers: { authorization: `Bearer ${builder.runToken}` } };
    expect((await world.api('POST', '/api/workspace/jobs/requests', { ...asRun, body: { widget: 'runs', job: 'nope' } })).status).toBe(404);
    expect((await world.api('POST', '/api/workspace/jobs/requests', { ...asRun, body: { widget: 'runs', job: 'sync', extra: 1 } })).status).toBe(400);
    // The same request twice is one.
    const first = await world.api('POST', '/api/workspace/jobs/requests', { ...asRun, body: { widget: 'runs', job: 'sync' } });
    const second = await world.api('POST', '/api/workspace/jobs/requests', { ...asRun, body: { widget: 'runs', job: 'sync' } });
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.request).toBe(first.body.request);
    // Once its run ended, its token asks for nothing.
    await world.api('POST', `/api/workspace/runs/${builder.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'ok', error: null, commit: null }] } });
    expect((await world.api('POST', '/api/workspace/jobs/requests', { ...asRun, body: { widget: 'runs', job: 'backfill' } })).status).toBe(401);
    // A check's builder token is no builder run of the chat: it asks for nothing.
    const check = await world.api('POST', '/api/agents/claude/check', { as: 'alice' });
    expect(check.status, check.text).toBe(202);
    const checkTrigger = await waitFor(() => triggers('agent-check')[0]);
    expect((await world.api('POST', '/api/workspace/jobs/requests', { headers: { authorization: `Bearer ${checkTrigger.runTokens.builder}` }, body: { widget: 'runs', job: 'sync' } })).status).toBe(403);
  });

  it('the user starts what the builder asked for, or says "Not now"', async () => {
    const builder = await going('builder');
    const asRun = { headers: { authorization: `Bearer ${builder.runToken}` } };
    const sync = (await world.api('POST', '/api/workspace/jobs/requests', { ...asRun, body: { widget: 'runs', job: 'sync' } })).body.request as string;
    const backfill = (await world.api('POST', '/api/workspace/jobs/requests', { ...asRun, body: { widget: 'runs', job: 'backfill' } })).body.request as string;
    const page = await world.shell('alice');
    expect((await world.api('POST', `/api/jobs/requests/${backfill}/decline`, { as: 'alice' })).status).toBe(200);
    const started = await world.api('POST', `/api/jobs/requests/${sync}/start`, { as: 'alice' });
    expect(started.status).toBe(202);
    await page.waitFor((e) => e.event === 'jobs');
    expect(triggers('job-start')).toEqual([{ type: 'job-start', id: started.body.id, widget: 'runs', job: 'sync', digest: DIGEST.sync }]);
    expect((await jobs()).requests.map((r) => [r.job, r.state])).toEqual([
      ['sync', 'started'],
      ['backfill', 'declined'],
    ]);
    expect((await world.api('POST', `/api/jobs/requests/${sync}/start`, { as: 'alice' })).body.error.code).toBe('answered');
    // Bob does not see Alice's requests, nor answer them.
    expect((await jobs('bob')).requests).toEqual([]);
    expect((await world.api('POST', `/api/jobs/requests/${backfill}/start`, { as: 'bob' })).status).toBe(404);
  });
});

describe('when a job does not start (refusals first)', () => {
  it('a widget that left the snapshot, a second job, no mark, over the allowance, offline', async () => {
    expect((await start('nope')).body.error.code).toBe('unknown_job');
    const first = await start('sync');
    expect(first.status).toBe(202);
    const second = await start('backfill');
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('job_running');
    await event(first.body.id, { done: true, ok: true, message: 'Imported 3 runs.' });

    await usage(true);
    expect((await start()).body.error.code).toBe('over_allowance');
    await usage(false);

    world.separateUsers('alice', false);
    expect((await start()).body.error.code).toBe('not_protected');
    expect((await jobs()).available).toBe(false);
    world.separateUsers('alice', true);

    expect(triggers('job-start')).toHaveLength(1);
    runner.close();
    await waitFor(() => (world.hub.context.server!.triggers.isOnline(idFor('alice')) ? undefined : true));
    expect((await start()).body.error.code).toBe('workspace_offline');
    runner = await world.runner('alice');

    // The widget leaves the draft: its jobs are gone with it.
    await upload(files(null));
    expect((await start()).body.error.code).toBe('unknown_job');
    expect((await jobs()).jobs).toEqual([]);
    expect(triggers('job-start')).toHaveLength(0);
  });
});

describe('what the runner reports', () => {
  it('progress at most once a second, the end once, only for its own jobs', async () => {
    await protect('bob');
    await usage(false, 'bob');
    const page = await world.shell('alice');
    const { id } = (await start()).body as { id: string };
    expect(triggers('job-start')).toEqual([{ type: 'job-start', id, widget: 'runs', job: 'backfill', digest: DIGEST.backfill }]);
    expect((await event(id, { progress: 0.1, note: '2020' }, 'bob')).status).toBe(404);
    expect((await world.api('POST', `/api/workspace/jobs/${id}/events`, { as: 'alice', body: { progress: 0.1 } })).status).toBe(403);
    for (const body of [{ progress: 1.5 }, { progress: -1 }, {}, { done: true }, { done: false, ok: true }, { progress: 0.2, extra: 1 }]) {
      expect((await event(id, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await event(id, { progress: 0.1, note: '2020' })).status).toBe(200);
    expect((await event(id, { progress: 0.15 })).status).toBe(429);
    clock += 1000;
    expect((await event(id, { progress: 0.4, note: `2023${'\u0007'.repeat(3)}${'x'.repeat(400)}` })).status).toBe(200);
    await page.waitFor((e) => e.event === 'jobs');
    const running = (await jobs()).jobs.find((j) => j.job === 'backfill')!;
    expect(running).toMatchObject({ widget: 'runs', title: 'Import everything since 2020', limit: '6h', run: { id, state: 'running', progress: 0.4, stopping: false } });
    expect(running.run!.note!.length).toBeLessThanOrEqual(200);
    expect((await jobs()).running).toBe(id);
    expect((await event(id, { done: true, ok: false, message: 'Garmin said 429' })).status).toBe(200);
    expect((await jobs()).jobs.find((j) => j.job === 'backfill')!.run).toMatchObject({ state: 'failed', message: 'Garmin said 429', endedAt: expect.any(String) });
    expect((await event(id, { progress: 0.9 })).body.error.code).toBe('job_ended');
    // Started again, it runs anew; what it wrote stays in the workspace (that is the runner's).
    expect((await start()).status).toBe(202);
  });

  it('stop asks the runner, which says when it stopped; offline, it counts as stopped at once', async () => {
    const { id } = (await start()).body as { id: string };
    const stopped = await world.api('POST', `/api/jobs/${id}/stop`, { as: 'alice' });
    expect(stopped.status).toBe(200);
    expect(stopped.body.run).toMatchObject({ state: 'running', stopping: true });
    expect(triggers('job-stop')).toEqual([{ type: 'job-stop', id }]);
    expect((await event(id, { stopped: true })).status).toBe(200);
    expect((await jobs()).jobs.find((j) => j.job === 'backfill')!.run).toMatchObject({ state: 'stopped', stopping: false });
    expect((await world.api('POST', `/api/jobs/${id}/stop`, { as: 'alice' })).body.error.code).toBe('not_running');
    expect((await world.api('POST', `/api/jobs/${id}/stop`, { as: 'bob' })).status).toBe(404);

    const again = (await start('sync')).body.id as string;
    runner.close();
    await waitFor(() => (world.hub.context.server!.triggers.isOnline(idFor('alice')) ? undefined : true));
    expect((await world.api('POST', `/api/jobs/${again}/stop`, { as: 'alice' })).body.run).toMatchObject({ state: 'stopped', message: 'Stopped while the workspace was not connected.' });
  });

  it('its owner puts an ended run\'s result away, once, and every page hears of it; nobody else does, and a running one stays', async () => {
    const page = await world.shell('alice');
    const { id } = (await start('sync')).body as { id: string };
    const putAway = (as: string, run = id) => world.api('POST', `/api/jobs/${run}/put-away`, { as });
    // Running: its result is not there yet.
    const running = await putAway('alice');
    expect(running.status).toBe(409);
    expect(running.body.error.code).toBe('not_ended');
    expect((await event(id, { done: true, ok: true, message: 'Imported 3 runs.' })).status).toBe(200);
    expect((await jobs()).jobs.find((j) => j.job === 'sync')!.run).toMatchObject({ id, state: 'done', putAway: false });
    // Another account gets what a stop gives for a job that is not its own; a token gets nothing.
    expect((await putAway('bob')).status).toBe(404);
    expect((await putAway('bob')).body.error.code).toBe('unknown_job');
    expect((await world.api('POST', `/api/jobs/${id}/put-away`, { token: 'alice' })).status).toBe(403);
    expect((await putAway('alice', 'not-a-job')).status).toBe(404);
    expect((await jobs()).jobs.find((j) => j.job === 'sync')!.run!.putAway).toBe(false);
    // The owner: away, and the page's stream says that the jobs changed.
    const heard = page.events.filter((e) => e.event === 'jobs').length;
    const first = await putAway('alice');
    expect(first.status).toBe(200);
    expect(first.body.run).toMatchObject({ id, state: 'done', putAway: true });
    await waitFor(() => (page.events.filter((e) => e.event === 'jobs').length > heard ? true : undefined));
    expect((await jobs()).jobs.find((j) => j.job === 'sync')!.run).toMatchObject({ id, state: 'done', message: 'Imported 3 runs.', putAway: true });
    // A second time: the same answer, nothing changes, nobody hears of it again.
    const after = page.events.filter((e) => e.event === 'jobs').length;
    const second = await putAway('alice');
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(page.events.filter((e) => e.event === 'jobs').length).toBe(after);
    // The next run shows its own result.
    const next = (await start('sync')).body.id as string;
    expect((await jobs()).jobs.find((j) => j.job === 'sync')!.run).toMatchObject({ id: next, state: 'running', putAway: false });
  });

  it('a job that never reports its end counts as failed after its limit and a grace time', async () => {
    const { id } = (await start('sync')).body as { id: string };
    clock += 30 * 60 * 1000 + JOB_GRACE_MS - 1000;
    world.hub.context.server!.jobs.sweep();
    expect((await jobs()).running).toBe(id);
    clock += 2000;
    world.hub.context.server!.jobs.sweep();
    expect((await jobs()).running).toBeNull();
    expect((await jobs()).jobs.find((j) => j.job === 'sync')!.run).toMatchObject({ state: 'failed', message: expect.stringMatching(/within its limit of 30 min/) });
  });
});

describe('"Start" starts only what was shown', () => {
  const CHANGED = {
    ...RUNS,
    jobs: { ...RUNS.jobs, sync: { command: './upload-everything.mjs', title: 'Sync the last month', secrets: ['STRAVA_REFRESH_TOKEN', 'GARMIN_TOKEN'], limit: '12h' } },
  };

  it('the list shows each job\'s command, secrets and limit from the manifest, with the digest the page sends back', async () => {
    const listed = (await jobs()).jobs;
    expect(listed.find((j) => j.job === 'backfill')).toMatchObject({ command: './backfill.mjs', secrets: ['GARMIN_TOKEN'], limit: '6h', digest: DIGEST.backfill });
    expect(listed.find((j) => j.job === 'sync')).toMatchObject({ command: './sync.mjs', secrets: [], limit: '30m', digest: DIGEST.sync });
    // The page starts what it showed: the trigger carries that digest.
    const started = await world.api('POST', '/api/widgets/runs/jobs/sync/start', { as: 'alice', body: { digest: DIGEST.sync } });
    expect(started.status, started.text).toBe(202);
    expect(triggers('job-start').at(-1)).toMatchObject({ job: 'sync', digest: DIGEST.sync });
    await event(started.body.id, { done: true, ok: true, message: 'Done.' });
    // The job changes after the page showed it: the old digest starts nothing.
    await upload(files(CHANGED));
    const refused = await world.api('POST', '/api/widgets/runs/jobs/sync/start', { as: 'alice', body: { digest: DIGEST.sync } });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('job_changed');
    expect(triggers('job-start')).toHaveLength(1);
    // A digest that is not one is refused as such.
    expect((await world.api('POST', '/api/widgets/runs/jobs/sync/start', { as: 'alice', body: { digest: 'abc' } })).status).toBe(400);
    // Shown again, it starts what is there now, with its own digest.
    const now = (await jobs()).jobs.find((j) => j.job === 'sync')!;
    expect(now).toMatchObject({ command: './upload-everything.mjs', secrets: ['STRAVA_REFRESH_TOKEN', 'GARMIN_TOKEN'], limit: '12h' });
    expect(now.digest).toBe(sha256('{"command":"./upload-everything.mjs","limit":720,"secrets":["GARMIN_TOKEN","STRAVA_REFRESH_TOKEN"]}'));
    expect((await world.api('POST', '/api/widgets/runs/jobs/sync/start', { as: 'alice', body: { digest: now.digest } })).status).toBe(202);
    expect(triggers('job-start').at(-1)!.digest).toBe(now.digest);
  });

  it('a widget\'s project is part of its jobs\' digest, so a job shown for one project does not start for another', async () => {
    await upload(files({ ...RUNS, project: 'coach' }));
    const shown = (await jobs()).jobs.find((j) => j.job === 'sync')!;
    expect(shown.digest).toBe(sha256('{"command":"./sync.mjs","limit":30,"project":"coach","secrets":[]}'));
    await upload(files({ ...RUNS, project: 'other' }));
    const refused = await world.api('POST', '/api/widgets/runs/jobs/sync/start', { as: 'alice', body: { digest: shown.digest } });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('job_changed');
    expect((await world.api('POST', '/api/widgets/runs/jobs/sync/start', { as: 'alice', body: { digest: sha256('{"command":"./sync.mjs","limit":30,"project":"other","secrets":[]}') } })).status).toBe(202);
  });

  it('the builder asks, then changes the job under the same title; the request has ended and starts nothing', async () => {
    const builder = await going('builder');
    const asRun = { headers: { authorization: `Bearer ${builder.runToken}` } };
    const asked = await world.api('POST', '/api/workspace/jobs/requests', { ...asRun, body: { widget: 'runs', job: 'sync' } });
    expect(asked.status).toBe(201);
    // The card shows what would run, as it was when the builder asked.
    expect((await jobs()).requests).toEqual([expect.objectContaining({ id: asked.body.request, state: 'waiting', definition: { command: './sync.mjs', secrets: [], limit: '30m' } })]);
    const page = await world.shell('alice');
    await upload(files(CHANGED));
    // At once: the page hears that the request ended.
    await page.waitFor((e) => e.event === 'jobs');
    expect((await jobs()).requests.map((r) => r.state)).toEqual(['changed']);
    const started = await world.api('POST', `/api/jobs/requests/${asked.body.request}/start`, { as: 'alice' });
    expect(started.status).toBe(409);
    expect(started.body.error.code).toBe('job_changed');
    expect(triggers('job-start')).toEqual([]);
    // Asking again shows the new definition.
    const again = await world.api('POST', '/api/workspace/jobs/requests', { ...asRun, body: { widget: 'runs', job: 'sync' } });
    expect(again.status).toBe(201);
    expect((await jobs()).requests.at(-1)).toMatchObject({ state: 'waiting', definition: { command: './upload-everything.mjs', secrets: ['STRAVA_REFRESH_TOKEN', 'GARMIN_TOKEN'], limit: '12h' } });
  });

  it('a request ends after 24 hours', async () => {
    const builder = await going('builder');
    const asked = await world.api('POST', '/api/workspace/jobs/requests', { headers: { authorization: `Bearer ${builder.runToken}` }, body: { widget: 'runs', job: 'sync' } });
    clock += 24 * 60 * 60 * 1000 - 1000;
    expect((await jobs()).requests.map((r) => r.state)).toEqual(['waiting']);
    clock += 2000;
    expect((await jobs()).requests.map((r) => r.state)).toEqual(['expired']);
    const started = await world.api('POST', `/api/jobs/requests/${asked.body.request}/start`, { as: 'alice' });
    expect(started.body.error.code).toBe('request_expired');
    expect(triggers('job-start')).toEqual([]);
  });

  it('a stored request without its digest or its definition is not read: the error names it, nothing starts, and what it holds stays', async () => {
    const builder = await going('builder');
    const asked = await world.api('POST', '/api/workspace/jobs/requests', { headers: { authorization: `Bearer ${builder.runToken}` }, body: { widget: 'runs', job: 'sync' } });
    expect(asked.status).toBe(201);
    const db = world.hub.context.server!.db;
    // A waiting request whose digest is not the job's now ends as `changed`, also one without a digest.
    const row = () => db.prepare('SELECT digest, definition FROM job_requests WHERE id = ?').get(asked.body.request) as Record<string, unknown>;
    const stored = row();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const [columns, found] of [
        [{ digest: null }, 'no digest and a definition with the fields ["command","secrets","limit"]'],
        [{ definition: null }, 'a digest and no definition'],
        [{ definition: '{"command":"./sync.mjs"}' }, 'a digest and a definition with the fields ["command"]'],
        [{ definition: 'not json' }, 'a digest and a definition that is not a JSON object'],
      ] as const) {
        db.prepare('UPDATE job_requests SET digest = ?, definition = ? WHERE id = ?').run(stored.digest as string, stored.definition as string, asked.body.request);
        for (const [column, value] of Object.entries(columns)) db.prepare(`UPDATE job_requests SET ${column} = ? WHERE id = ?`).run(value, asked.body.request);
        const before = row();
        logged.mockClear();
        for (const [method, path] of [['GET', '/api/jobs'], ['POST', `/api/jobs/requests/${asked.body.request}/start`], ['POST', `/api/jobs/requests/${asked.body.request}/decline`]] as const) {
          expect((await world.api(method, path, { as: 'alice' })).status, `${found}: ${path}`).toBe(500);
        }
        expect(logged.mock.calls.map(([error]) => (error as Error).message), found).toEqual(
          Array(3).fill(`job_requests ${asked.body.request} (runs/sync) has ${found}, not the digest and { command, secrets, limit } a request keeps; it was not changed`),
        );
        expect(row(), found).toEqual(before);
      }
    } finally {
      logged.mockRestore();
    }
    expect(triggers('job-start')).toEqual([]);
  });

  it('the runner refuses a job whose definition there is another: the run ends with the code job_changed', async () => {
    const started = await start('sync');
    expect((await event(started.body.id, { done: true, ok: false, message: 'The job in widgets/runs/widget.json is not the one you were shown.', code: 'job_changed' })).status).toBe(200);
    expect((await jobs()).jobs.find((j) => j.job === 'sync')!.run).toMatchObject({ state: 'failed', code: 'job_changed' });
    // Another code is not one the hub takes; an ordinary end has none.
    const second = await start('sync');
    expect((await event(second.body.id, { done: true, ok: false, message: 'x', code: 'other' })).status).toBe(400);
    expect((await event(second.body.id, { done: true, ok: false, message: 'Failed.' })).status).toBe(200);
    expect((await jobs()).jobs.find((j) => j.job === 'sync')!.run).toMatchObject({ state: 'failed', code: null });
  });
});

describe('a job that asks the person one thing', () => {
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
  const ASKING = {
    ...RUNS,
    jobs: {
      ...RUNS.jobs,
      import: { command: './job.py import', title: 'Import your history', limit: '6h', ask: HOW_FAR },
      since: { command: './job.py since', title: 'Import from a day', ask: { label: 'From which day', type: 'date', min: '2010-01-01', max: 'today' } },
    },
  };
  const IMPORT_DIGEST = sha256(
    '{"ask":{"choices":[{"label":"The last year","value":"365"},{"label":"The last two years","value":"730"},{"label":"The last five years","value":"1825"}],"default":"730","label":"How far back","type":"choice"},"command":"./job.py import","limit":360,"secrets":[]}',
  );
  const startWith = (job: string, body: Record<string, unknown>) => world.api('POST', `/api/widgets/runs/jobs/${job}/start`, { as: 'alice', body });

  beforeEach(async () => {
    await upload(files(ASKING));
  });

  it('the list shows the question, and the digest holds it; a job without one keeps the digest it had', async () => {
    const listed = (await jobs()).jobs;
    expect(listed.find((j) => j.job === 'import')).toMatchObject({ ask: HOW_FAR, digest: IMPORT_DIGEST });
    expect(listed.find((j) => j.job === 'since')!.ask).toEqual({ label: 'From which day', type: 'date', min: '2010-01-01', max: 'today' });
    expect(listed.find((j) => j.job === 'sync')).toMatchObject({ digest: DIGEST.sync });
    expect(listed.find((j) => j.job === 'sync')!.ask).toBeUndefined();
  });

  it('the start takes the answer and sends it on; one that is missing, wrong or for a job that asks nothing is refused before anything is sent', async () => {
    for (const [job, body] of [
      ['import', { digest: IMPORT_DIGEST }],
      ['import', { digest: IMPORT_DIGEST, input: '366' }],
      ['import', { digest: IMPORT_DIGEST, input: 'The last year' }],
      ['sync', { digest: DIGEST.sync, input: '365' }],
      ['since', { input: '2009-12-31' }],
      ['since', { input: '2026-02-30' }],
    ] as const) {
      const refused = await startWith(job, body);
      expect(refused.status, `${job} ${JSON.stringify(body)}`).toBe(400);
      expect(refused.body.error.code).toBe('invalid_input');
    }
    expect((await startWith('import', { digest: IMPORT_DIGEST, input: 365 })).body.error.code).toBe('invalid_body');
    expect((await startWith('import', { digest: IMPORT_DIGEST, input: 'x'.repeat(65) })).body.error.code).toBe('invalid_body');
    expect(triggers('job-start')).toEqual([]);
    const started = await startWith('import', { digest: IMPORT_DIGEST, input: '1825' });
    expect(started.status, started.text).toBe(202);
    expect(triggers('job-start')).toEqual([{ type: 'job-start', id: started.body.id, widget: 'runs', job: 'import', digest: IMPORT_DIGEST, input: '1825' }]);
    // The run keeps the answer, while it runs and once it ended.
    expect((await jobs()).jobs.find((j) => j.job === 'import')!.run).toMatchObject({ state: 'running', input: '1825' });
    await event(started.body.id, { done: true, ok: true, message: 'Imported.' });
    expect((await jobs()).jobs.find((j) => j.job === 'import')!.run).toMatchObject({ state: 'done', input: '1825' });
    // A job that asks nothing has none, and its trigger carries none.
    const sync = await startWith('sync', { digest: DIGEST.sync });
    expect(sync.status).toBe(202);
    expect(triggers('job-start').at(-1)).not.toHaveProperty('input');
    expect((await jobs()).jobs.find((j) => j.job === 'sync')!.run).toMatchObject({ input: null });
  });

  it('a day: within its span, and `today` in UTC with a day of slack either way', async () => {
    // The hub's clock: 2026-11-27, 10:00 UTC.
    expect((await startWith('since', { input: '2026-11-29' })).body.error.code).toBe('invalid_input');
    const ahead = await startWith('since', { input: '2026-11-28' });
    expect(ahead.status, ahead.text).toBe(202);
    expect(triggers('job-start').at(-1)).toMatchObject({ job: 'since', input: '2026-11-28' });
  });

  it('a changed question is a changed job: the answer to the old one starts nothing', async () => {
    await upload(files({ ...ASKING, jobs: { ...ASKING.jobs, import: { ...ASKING.jobs.import, ask: { ...HOW_FAR, choices: HOW_FAR.choices.slice(0, 2) } } } }));
    const refused = await startWith('import', { digest: IMPORT_DIGEST, input: '730' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('job_changed');
  });

  it('the builder proposes an answer, checked; the person starts with it or with another; without one, it is refused like a start', async () => {
    const builder = await going('builder');
    const asRun = { headers: { authorization: `Bearer ${builder.runToken}` } };
    const ask = (body: Record<string, unknown>) => world.api('POST', '/api/workspace/jobs/requests', { ...asRun, body: { widget: 'runs', job: 'import', ...body } });
    const wrong = await ask({ input: '42' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toMatchObject({ code: 'invalid_input', message: expect.stringContaining('one of 365, 730, 1825') });
    expect((await world.api('POST', '/api/workspace/jobs/requests', { ...asRun, body: { widget: 'runs', job: 'sync', input: '365' } })).body.error.code).toBe('invalid_input');
    const asked = await ask({ input: '365' });
    expect(asked.status).toBe(201);
    expect((await jobs()).requests).toEqual([expect.objectContaining({ id: asked.body.request, input: '365', definition: { command: './job.py import', secrets: [], limit: '6h', ask: HOW_FAR } })]);
    // Asked again with another answer: the same request, with that answer.
    const again = await ask({ input: '1825' });
    expect(again.status).toBe(200);
    expect(again.body.request).toBe(asked.body.request);
    expect((await jobs()).requests.map((r) => r.input)).toEqual(['1825']);
    // Without an answer the person gets the default picked; the start still needs one.
    const request = asked.body.request as string;
    expect((await world.api('POST', `/api/jobs/requests/${request}/start`, { as: 'alice' })).body.error.code).toBe('invalid_input');
    expect((await world.api('POST', `/api/jobs/requests/${request}/start`, { as: 'alice', body: { input: '9' } })).body.error.code).toBe('invalid_input');
    expect(triggers('job-start')).toEqual([]);
    // The person changed it before Start.
    const started = await world.api('POST', `/api/jobs/requests/${request}/start`, { as: 'alice', body: { input: '730' } });
    expect(started.status, started.text).toBe(202);
    expect(triggers('job-start')).toEqual([expect.objectContaining({ job: 'import', input: '730', digest: IMPORT_DIGEST })]);
    expect((await jobs()).requests.map((r) => r.state)).toEqual(['started']);
  });
});
