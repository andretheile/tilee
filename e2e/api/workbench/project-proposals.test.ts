// A value for a project's setting that an assistant or the builder proposes in a chat. Nothing is set by it: the
// person sets it with one press, or puts it away, and nobody else does either.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { REPORT } from '../support/board.ts';
import { triggers } from '../support/connector-world.ts';
import { refusal } from '../support/database-world.ts';
import { DECLARED, LOCKS, named, newPackages, packages, Projects } from '../support/projects-world.ts';
import type { PostMessageResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, createWorld, type Answer, type World } from '../support/world.ts';

const AT = '2026-12-16T10:00:00.000Z';
const HOUR = 60 * 60_000;
let world: World;
let alice: Projects;

beforeEach(async () => {
  world = await createWorld({ at: AT });
  for (const handle of ['alice', 'bob']) await world.addUser(handle);
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
  expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
  alice = await Projects.of(world, 'alice');
  await alice.agree(packages());
  expect((await alice.reads(DECLARED[0])).status).toBe(200);
});
afterEach(closeWorlds);

/** A run that was just begun, and its token. */
async function running(conversation: 'assistant' | 'builder'): Promise<{ run: string; token: string }> {
  const sent = await world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Do it', conversation } });
  expect(sent.status, sent.text).toBe(202);
  const { run, runToken } = await waitFor(() => triggers(alice.runner, 'agent-run').find((trigger) => trigger.run === sent.body.run.id));
  return { run, token: runToken };
}
const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });
const propose = (token: string, name: string, value: string, project = 'coach_tool'): Promise<Answer<any>> =>
  world.api('POST', `/api/workspace/projects/${project}/settings/proposals`, { ...bearer(token), body: { name, value } });
/** What this run proposes, taken: its id. */
async function proposed(token: string, name: string, value: string): Promise<string> {
  const { status, text, body } = await propose(token, name, value);
  expect(status, text).toBe(201);
  return body.proposal;
}
const waiting = async (): Promise<any[]> => (await alice.settings()).body.proposals;
const press = (id: string, init: object = { as: 'alice' }) => world.api('POST', `/api/projects/coach_tool/settings/proposals/${id}/set`, init);
const putAway = (id: string, init: object = { as: 'alice' }) => world.api('DELETE', `/api/projects/coach_tool/settings/proposals/${id}`, init);

test('waits for the person, below the answer and on the page of projects', async () => {
  const { run, token } = await running('assistant');
  const { status, body } = await propose(token, 'COACH_NAME', 'Kai');
  expect([status, body]).toEqual([
    201,
    {
      proposal: expect.any(String),
      replaced: false,
      message: 'Proposed COACH_NAME = "Kai". Nothing is set yet: the person sets it with one press under your answer, or in Settings, Projects. Say in one sentence what you proposed and why.',
    },
  ]);
  const proposal = { id: body.proposal, project: 'coach_tool', projectTitle: 'coach-tool', setting: expect.objectContaining({ env: 'COACH_NAME', max_length: 40 }), value: 'Kai', current: 'Ondrix', by: 'assistant', run, at: AT };
  expect(await waiting()).toEqual([proposal]);
  expect((await alice.page()).projects[0].settings.proposals).toEqual([proposal]);
  await proposed((await running('builder')).token, 'COACH_SPORTS', 'ride,run');
  expect(await waiting()).toEqual([proposal, expect.objectContaining({ value: 'run,ride', current: 'run', by: 'builder' })]);
  expect((await alice.setting()).COACH_NAME).toMatchObject({ value: 'Ondrix', from: 'default' });
  expect(alice.lists()).toEqual([]);
});

test('is refused in a sentence that the assistant can act on', async () => {
  const { token } = await running('assistant');
  for (const [name, value, code, words] of [
    ['COACH_CYCLE', 'true', [403, 'consent_setting'], 'only the person turns it on, themselves, in Settings, Projects. Never propose it'],
    ['COACH_TZ', 'Europe/Lisbon', [409, 'account_setting'], "COACH_TZ is always the account's time zone, never set for the project: the person changes it in Settings, Your account"],
    ['COACH_LANGUAGE', 'de', [409, 'account_setting'], 'Settings, Your account'],
    ['COACH_MOOD', 'calm', [404, 'unknown_setting'], 'coach_tool declares no setting COACH_MOOD: bin/board project settings coach_tool lists them.'],
    ['COACH_NAME', 'K'.repeat(41), [400, 'invalid_value'], 'COACH_NAME: Must be at most 40 characters. Nothing was proposed.'],
    ['COACH_PER_PASS', '99', [400, 'invalid_value'], 'COACH_PER_PASS: Must be at most 50.'],
    ['COACH_SPORTS', 'run', [409, 'same_value'], 'COACH_SPORTS is "run" already: nothing to propose.'],
    ['COACH_SEX', '', [409, 'same_value'], 'COACH_SEX is not set already'],
  ] as const) {
    const refused = await propose(token, name, value);
    expect(refusal(refused), name).toEqual(code);
    expect(refused.body.error.message).toContain(words);
  }
  for (const project of ['no_such', 'NOT-ONE']) {
    const refused = await propose(token, 'COACH_NAME', 'Kai', project);
    expect(refusal(refused)).toEqual([404, 'not_found']);
    expect(refused.body.error.message).toContain(`There is no project ${project}: bin/board project list names them.`);
  }
  await alice.agree(newPackages());
  const refused = await propose(token, 'COACH_NAME', 'Kai');
  expect(refusal(refused)).toEqual([409, 'not_read']);
  expect(refused.body.error.message).toContain('propose again once bin/board project settings coach_tool lists its settings');
  expect(await waiting()).toEqual([]);
});

test('is made only in a chat, where the person is there to answer', async () => {
  const script = await world.api('POST', '/api/workspace/projects/coach_tool/settings/proposals', { token: 'alice', body: { name: 'COACH_NAME', value: 'Kai' } });
  expect(refusal(script)).toEqual([403, 'run_token_required']);
  const routine = await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Morning', prompt: 'Look.', schedule: { kind: 'daily', times: ['07:00'] } } });
  expect((await world.api('POST', `/api/routines/${routine.body.id}/run`, { as: 'alice' })).status).toBe(202);
  const { runToken } = await waitFor(() => triggers(alice.runner, 'agent-run')[0]);
  const refused = await propose(runToken, 'COACH_NAME', 'Kai');
  expect(refusal(refused)).toEqual([403, 'not_for_routines']);
  expect(refused.body.error.message).toContain('nobody is there to answer it');
  expect(await waiting()).toEqual([]);
});

test('takes the place of the one before it, twenty times in an hour', async () => {
  const { token } = await running('assistant');
  await proposed(token, 'COACH_HOME', 'Porto');
  const second = await propose(token, 'COACH_HOME', 'Lisbon');
  expect(second.body).toMatchObject({ replaced: true, message: expect.stringContaining('in place of the proposal that waited for it') });
  expect((await waiting()).map(({ id, value }) => [id, value])).toEqual([[second.body.proposal, 'Lisbon']]);
  for (let i = 3; i <= 20; i++) await proposed(token, 'COACH_HOME', `Town ${i}`);
  // What is refused in any case does not count.
  expect((await propose(token, 'COACH_PER_PASS', '99')).status).toBe(400);
  const over = await propose(token, 'COACH_NAME', 'Kai');
  expect(refusal(over)).toEqual([429, 'too_many_proposals']);
  expect(over.body.error.message).toContain('Tell the person what to set in Settings, Projects instead.');
  await world.pass(HOUR + 1);
  await proposed(token, 'COACH_NAME', 'Kai');
});

test("is set by the person's press and nobody else's, or put away", async () => {
  const { token } = await running('assistant');
  const [kai, porto] = [await proposed(token, 'COACH_NAME', 'Kai'), await proposed(token, 'COACH_HOME', 'Porto')];
  for (const init of [{ token: 'alice' }, bearer(token), bearer((await running('builder')).token)]) for (const answer of [press, putAway]) expect((await answer(kai, init)).status).toBe(403);
  for (const answer of [press, putAway]) expect(refusal(await answer(kai, { as: 'bob' }))).toEqual([404, 'proposal_gone']);

  const set = await press(kai);
  expect(set.status, set.text).toBe(200);
  expect(named(set.body).COACH_NAME).toMatchObject({ value: 'Kai', from: 'person', change: { how: 'proposal:assistant', at: AT } });
  expect(set.body.proposals).toEqual([expect.objectContaining({ id: porto })]);
  // They saw one value, which is not to have saved the settings.
  expect(set.body.savedAt).toBeNull();
  expect(await waitFor(() => alice.lists()[0])).toMatchObject({ version: 1, projects: [{ name: 'coach_tool', values: { COACH_NAME: 'Kai' } }] });
  expect(refusal(await press(kai))).toEqual([404, 'proposal_gone']);

  expect((await putAway(porto)).status).toBe(200);
  expect(await waiting()).toEqual([]);
  expect(refusal(await putAway(porto))).toEqual([404, 'proposal_gone']);

  // What they set themselves is no question any more.
  await proposed(token, 'COACH_HOME', 'Faro');
  expect((await alice.sets({ COACH_HOME: 'Braga' })).status).toBe(200);
  expect(await waiting()).toEqual([]);
});

test('ends with the setting, or when it fits that no more', async () => {
  const { token } = await running('assistant');
  for (const [name, value] of [['COACH_SEX', 'f'], ['COACH_NAME', 'Kaiser'], ['COACH_HOME', 'Porto']] as const) await proposed(token, name, value);
  await alice.agree(newPackages());
  await alice.reads(DECLARED[1], LOCKS[1]);
  expect((await waiting()).map(({ setting, value }) => [setting.env, value])).toEqual([['COACH_HOME', 'Porto']]);
  await alice.removes('coach_tool');
  await alice.agree(packages());
  await alice.reads(DECLARED[0]);
  expect(await waiting()).toEqual([]);
});

test('is among what waits for the person, until it is answered', async () => {
  const id = await proposed((await running('assistant')).token, 'COACH_NAME', 'Kai');
  const notices = async () => (await world.api('GET', '/api/notices', { as: 'alice' })).body.notices.filter(({ kind }: { kind: string }) => kind === 'setting-proposal');
  expect(await notices()).toEqual([
    expect.objectContaining({ key: `setting-proposal:${id}`, group: 'waiting', proposal: id, project: 'coach_tool', projectTitle: 'coach-tool', setting: 'COACH_NAME', label: { en: "Coach's name", de: 'Name des Coachs' }, by: 'assistant' }),
  ]);
  expect((await press(id)).status).toBe(200);
  expect(await notices()).toEqual([]);
});
