// A builder asks its person to start a job (`bin/board job start`). Nothing starts by that: the person sees
// what the job was when the builder asked, and starts that, or says "Not now".

import { afterEach, beforeEach, expect, test } from 'vitest';
import { REPORT } from '../support/board.ts';
import { triggers } from '../support/connector-world.ts';
import { refusal, upload } from '../support/database-world.ts';
import { CHANGED, DIGESTS, JOBS, jobsFiles, Workspace } from '../support/jobs-world.ts';
import type { PostMessageResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const HOUR = 60 * 60 * 1000;
let world: World;
let alice: Workspace;
beforeEach(async () => {
  world = await createWorld({ at: '2026-11-27T10:00:00.000Z' });
  for (const handle of ['alice', 'bob']) await world.addUser(handle);
  alice = await Workspace.of(world, 'alice');
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
  expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
});
afterEach(closeWorlds);

/** What a runner was told of a run that just began, with its token. */
async function running(conversation: 'assistant' | 'builder'): Promise<{ run: string; runToken: string }> {
  const sent = await world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Import my runs', conversation } });
  expect(sent.status, sent.text).toBe(202);
  return waitFor(() => triggers(alice.runner, 'agent-run').find((trigger) => trigger.run === sent.body.run.id));
}
const withRun = (token: string, path: string, body?: unknown) => world.api('POST', path, { headers: { authorization: `Bearer ${token}` }, body });
const ask = (token: string, job: string, more: object = {}) => withRun(token, '/api/workspace/jobs/requests', { widget: 'runs', job, ...more });
const answer = (request: string, what: 'start' | 'decline', body?: unknown, as = 'alice') => world.api('POST', `/api/jobs/requests/${request}/${what}`, { as, body });
const states = async () => (await alice.jobs()).requests.map((request) => [request.job, request.state]);

test('only a builder in the chat asks, as long as its run goes on, and it starts nothing', async () => {
  const assistant = await running('assistant');
  expect((await ask(assistant.runToken, 'sync')).status).toBe(403);
  for (const init of [{ token: 'alice' }, { as: 'alice' }]) expect((await world.api('POST', '/api/workspace/jobs/requests', { ...init, body: { widget: 'runs', job: 'sync' } })).status).toBe(403);
  const { run, runToken } = await running('builder');
  expect(refusal(await ask(runToken, 'nope'))).toEqual([404, 'unknown_job']);
  for (const more of [{ extra: 1 }, { widget: 'No tile' }, { input: 365 }, { input: '' }]) expect(refusal(await ask(runToken, 'sync', more)), JSON.stringify(more)).toEqual([400, 'invalid_body']);
  const asked = await ask(runToken, 'sync');
  expect([asked.status, asked.body.message]).toEqual([201, 'Asked. The user starts it on the page, under your answer; nothing runs before that.']);
  for (const path of ['/api/widgets/runs/jobs/sync/start', `/api/jobs/requests/${asked.body.request}/start`, `/api/jobs/requests/${asked.body.request}/decline`]) expect((await withRun(runToken, path)).status, path).toBe(403);
  expect(alice.told()).toEqual([]);

  for (const over of [run, assistant.run]) await world.api('POST', `/api/workspace/runs/${over}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: 'ok', error: null, commit: null }] } });
  expect((await ask(runToken, 'backfill')).status).toBe(401);
  // Nobody would see what a check of the builder asks for.
  expect((await world.api('POST', '/api/agents/claude/check', { as: 'alice' })).status).toBe(202);
  const check = await waitFor(() => triggers(alice.runner, 'agent-check')[0]);
  expect((await ask(check.runTokens.builder, 'sync')).status).toBe(403);
});

test('its person starts it, or says "Not now", once', async () => {
  const { run, runToken } = await running('builder');
  const page = await world.shell('alice');
  const sync = (await ask(runToken, 'sync')).body.request as string;
  await page.waitFor((event) => event.event === 'jobs');
  const backfill = (await ask(runToken, 'backfill')).body.request as string;
  expect((await alice.jobs()).requests[0]).toEqual({
    id: sync, run, widget: 'runs', job: 'sync', title: JOBS.sync.title, state: 'waiting', createdAt: '2026-11-27T10:00:00.000Z',
    definition: { command: './sync.mjs', secrets: [], limit: '30m' }, input: null,
  });
  // Nobody else has it.
  for (const what of ['start', 'decline'] as const) expect(refusal(await answer(sync, what, undefined, 'bob'))).toEqual([404, 'unknown_request']);
  expect((await answer(backfill, 'decline')).body).toEqual({ ok: true });
  const started = await answer(sync, 'start');
  expect(started.status, started.text).toBe(202);
  expect(alice.told()).toEqual([{ type: 'job-start', id: started.body.id, widget: 'runs', job: 'sync', digest: DIGESTS.sync }]);
  expect(await states()).toEqual([['sync', 'started'], ['backfill', 'declined']]);
  for (const request of [sync, backfill]) expect(refusal(await answer(request, 'start'))).toEqual([409, 'answered']);
});

test('it still waits when it could not start', async () => {
  const { runToken } = await running('builder');
  const request = (await ask(runToken, 'sync')).body.request as string;
  const run = await alice.starts('backfill');
  expect(refusal(await answer(request, 'start'))).toEqual([409, 'job_running']);
  expect(await states()).toEqual([['sync', 'waiting']]);
  await alice.says(run, { done: true, ok: true });
  expect((await answer(request, 'start')).status).toBe(202);
});

test('the same is asked for once, and a run asks for five at most', async () => {
  const { runToken } = await running('builder');
  const first = await ask(runToken, 'sync');
  const again = await ask(runToken, 'sync');
  expect([again.status, again.body.request]).toEqual([200, first.body.request]);
  for (const job of ['backfill', 'import', 'since']) expect((await ask(runToken, job)).status).toBe(201);
  await answer(first.body.request, 'decline');
  expect((await ask(runToken, 'sync')).status).toBe(201);
  expect(refusal(await ask(runToken, 'more'))).toEqual([404, 'unknown_job']);
  await upload(world, 'alice', jobsFiles({ ...JOBS, more: JOBS.sync }));
  expect(refusal(await ask(runToken, 'more'))).toEqual([429, 'too_many_requests']);
});

test('the job as it was asked for is what starts: a change of it ends the request', async () => {
  const { runToken } = await running('builder');
  const request = (await ask(runToken, 'sync')).body.request as string;
  const page = await world.shell('alice');
  await upload(world, 'alice', jobsFiles(CHANGED));
  await page.waitFor((event) => event.event === 'jobs');
  expect(await states()).toEqual([['sync', 'changed']]);
  expect(refusal(await answer(request, 'start'))).toEqual([409, 'job_changed']);
  expect(alice.told()).toEqual([]);
  expect((await ask(runToken, 'sync')).status).toBe(201);
  expect((await alice.jobs()).requests.at(-1)).toMatchObject({ state: 'waiting', definition: { command: './upload-everything.mjs', limit: '12h' } });
  // It has ended, also when the job is what it was again, or gone.
  await upload(world, 'alice', jobsFiles({ backfill: JOBS.backfill }));
  await world.settled();
  expect(await states()).toEqual([['sync', 'changed'], ['sync', 'changed']]);
  await upload(world, 'alice', jobsFiles());
  await world.settled();
  expect(await states()).toEqual([['sync', 'changed'], ['sync', 'changed']]);
});

test('it waits for a day', async () => {
  const { runToken } = await running('builder');
  const request = (await ask(runToken, 'sync')).body.request as string;
  await world.pass(24 * HOUR - 1000);
  expect(await states()).toEqual([['sync', 'waiting']]);
  await world.pass(1000);
  expect(await states()).toEqual([['sync', 'expired']]);
  expect(refusal(await answer(request, 'start'))).toEqual([409, 'request_expired']);
});

test("the builder proposes an answer to the job's question, and the person gives one", async () => {
  const { runToken } = await running('builder');
  expect((await ask(runToken, 'import', { input: '42' })).body.error).toEqual({ code: 'invalid_input', message: '"42" is not an answer to "How far back": the input is one of 365, 730, 1825' });
  expect(refusal(await ask(runToken, 'sync', { input: '365' }))).toEqual([400, 'invalid_input']);
  const request = (await ask(runToken, 'import', { input: '365' })).body.request as string;
  const input = async () => (await alice.jobs()).requests.map((one) => [one.input, one.definition.ask]);
  expect(await input()).toEqual([['365', JOBS.import.ask]]);
  // Asked again with another answer, it is the same request.
  expect((await ask(runToken, 'import', { input: '1825' })).body.request).toBe(request);
  expect(await input()).toEqual([['1825', JOBS.import.ask]]);
  for (const body of [undefined, { input: '9' }]) expect(refusal(await answer(request, 'start', body))).toEqual([400, 'invalid_input']);
  expect(await states()).toEqual([['import', 'waiting']]);
  expect((await answer(request, 'start', { input: '730' })).status).toBe(202);
  expect(alice.told()).toEqual([expect.objectContaining({ job: 'import', input: '730', digest: DIGESTS.import })]);
});
