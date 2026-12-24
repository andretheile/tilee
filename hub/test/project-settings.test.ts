// A project's settings, the values, on the hub: only the person sets them, on the page, each checked
// against what the package's contract declares, all or none; what an update of the package, a removal
// and a new connection of the runner do to them; the versioned list the runner is sent; what a
// builder's or an assistant's run proposes, and the person sets with one press or puts away.

import { createHash } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readSettings } from '@tilee/rules/project-settings';
import { idFor, removeTempDirs, waitFor, type EventStream } from './helpers.ts';
import { runnerKey } from './runner-key.ts';
import { createWorld, REPORT, type World } from './world.ts';

afterAll(removeTempDirs);

type Trigger = Record<string, any>;
let world: World;
let runner: EventStream;
const triggersOf = (stream: EventStream, type: string) => stream.events.filter((e) => e.event === 'trigger' && (e.data as Trigger).type === type).map((e) => e.data as Trigger);
const lists = (stream: EventStream = runner) => triggersOf(stream, 'project-settings');

const H = (c: string) => c.repeat(64);
const LOCK1 = `coach-tool==1.0.0 --hash=sha256:${H('a')}\n`;
const LOCK2 = `coach-tool==2.0.0 --hash=sha256:${H('b')}\n`;
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const SPORTS = [{ value: 'run', label: { en: 'Running', de: 'Laufen' } }, { value: 'ride' }, { value: 'swim' }];

/** What version 1.0.0 of the package declares. */
const DECLARED1 = {
  no_dotenv_env: 'COACH_NO_DOTENV',
  optional: [
    { env: 'COACH_TZ', type: 'iana_timezone', default: 'UTC' },
    { env: 'COACH_LANGUAGE', type: 'language', default: 'en' },
    { env: 'COACH_NAME', type: 'text', default: 'Ondrix', max_length: 40, label: { en: "Coach's name", de: 'Name des Coachs' } },
    { env: 'COACH_PER_PASS', type: 'number', default: 10, min: 0, max: 50, advanced: true },
    { env: 'COACH_SPORTS', type: 'choices', default: 'run', choices: SPORTS, label: { en: 'Sports', de: 'Sportarten' } },
    { env: 'COACH_SEX', type: 'choice', default: '', choices: [{ value: 'f' }, { value: 'm' }] },
    { env: 'COACH_CYCLE', type: 'switch', default: false, consent: 'health', label: 'Cycle data' },
    { env: 'COACH_HOME', type: 'text', label: 'Where you train' },
  ],
};
/** Version 2.0.0: the name shorter, fewer per pass, no sex, the consent switch's words changed, a new required goal. */
const DECLARED2 = {
  no_dotenv_env: 'COACH_NO_DOTENV',
  optional: [
    { env: 'COACH_TZ', type: 'time_zone', default: 'UTC' },
    { env: 'COACH_NAME', type: 'text', default: 'Thr', max_length: 3 },
    { env: 'COACH_PER_PASS', type: 'number', default: 10, min: 0, max: 15 },
    { env: 'COACH_SPORTS', type: 'choices', default: 'run', choices: SPORTS, label: { en: 'Sports', de: 'Sportarten' } },
    { env: 'COACH_CYCLE', type: 'switch', default: false, consent: 'health', label: 'Cycle and pregnancy data' },
    { env: 'COACH_HOME', type: 'text', label: 'Where you train' },
    { env: 'COACH_GOAL', type: 'text', label: 'Your goal' },
  ],
};
const normal = (raw: unknown) => {
  const read = readSettings(raw);
  if ('problem' in read) throw new Error(read.problem);
  return read.settings;
};

async function runToken(mode: 'builder' | 'assistant'): Promise<string> {
  const before = triggersOf(runner, 'agent-run').length;
  const sent = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { conversation: mode, text: 'a run' } });
  expect(sent.status, sent.text).toBe(202);
  return (await waitFor(() => triggersOf(runner, 'agent-run')[before])).runToken as string;
}
const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });

/** A project of packages, agreed to, as the runner asks and the person says yes. */
async function project(lock = LOCK1, kind: 'add' | 'update' = 'add') {
  const body = { kind, source: 'packages', name: 'coach_tool', package: 'coach-tool', lock, hosts: ['api.example.org'], purpose: 'Coaching', ...(kind === 'update' ? { fromLock: sha(LOCK1) } : {}) };
  const made = await world.api('POST', '/api/workspace/projects/requests', { token: 'alice', body });
  expect(made.status, made.text).toBe(201);
  expect((await world.api('POST', `/api/projects/requests/${made.body.id}/approve`, { as: 'alice' })).status).toBe(202);
  await runner.waitFor((e) => e.event === 'trigger' && (e.data as Trigger).id === made.body.id);
  expect((await world.api('POST', `/api/workspace/projects/requests/${made.body.id}/done`, { token: 'alice', body: { ok: true } })).status).toBe(200);
}

/** The runner's reading of the package's contract, for `lock`. */
const reading = (lock: string, settings: unknown, more: Record<string, unknown> = {}) =>
  world.api('PUT', '/api/workspace/projects/state', {
    token: 'alice',
    body: { projects: [{ name: 'coach_tool', state: 'ready', commit: null, lock: sha(lock), env: 'python', message: null, contract: { lock: sha(lock), found: true, problem: null, settings, settingsProblem: null, commands: null, commandsProblem: null, ...more } }] },
  });

const get = () => world.api('GET', '/api/projects/coach_tool/settings', { as: 'alice' });
const put = (values: Record<string, unknown>) => world.api('PUT', '/api/projects/coach_tool/settings', { as: 'alice', body: { values } });
const byName = (view: { settings: Array<{ env: string }> }) => Object.fromEntries(view.settings.map((s) => [s.env, s])) as Record<string, any>;
const rows = (sql: string, ...params: string[]) => {
  const db = new DatabaseSync(path.join(world.dataDir, 'hub.sqlite'), { readOnly: true });
  try {
    return db.prepare(sql).all(...params);
  } finally {
    db.close();
  }
};

let clock = Date.parse('2026-12-16T10:00:00.000Z');

beforeEach(async () => {
  clock = Date.parse('2026-12-16T10:00:00.000Z');
  world = await createWorld({ now: () => clock, routineTickMs: 0, jobSweepMs: 0 });
  world.addUser('alice');
  world.separateUsers('alice');
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
  expect((await world.api('PUT', '/api/workspace/secrets', { token: 'alice', body: { secrets: [], publicKey: runnerKey().publicJwk, protected: true } })).status).toBe(200);
  runner = await world.runner('alice');
});
afterEach(() => world.close());

describe('the person sets the values, on the page', () => {
  it('only the page\'s session: a run\'s token, the runner\'s and another account\'s session are refused, reading and setting', async () => {
    await project();
    expect((await reading(LOCK1, DECLARED1)).status).toBe(200);
    const builder = await runToken('builder');
    const assistant = await runToken('assistant');
    for (const init of [{ token: 'alice' }, bearer(builder), bearer(assistant)]) {
      expect((await world.api('GET', '/api/projects/coach_tool/settings', init)).status).toBe(403);
      expect((await world.api('PUT', '/api/projects/coach_tool/settings', { ...init, body: { values: { COACH_NAME: 'Mallory' } } })).status).toBe(403);
    }
    world.addUser('bob');
    expect((await world.api('GET', '/api/projects/coach_tool/settings', { as: 'bob' })).status).toBe(404);
    expect((await world.api('PUT', '/api/projects/coach_tool/settings', { as: 'bob', body: { values: { COACH_NAME: 'Mallory' } } })).status).toBe(404);
    expect(byName((await get()).body).COACH_NAME).toMatchObject({ value: 'Ondrix', from: 'default' });
    expect(lists()).toEqual([]);
  });

  it('what the page reads: before the contract is read, then the declared list with each value and where it comes from, the account\'s zone and language under the contract\'s names', async () => {
    await project();
    expect((await get()).body).toMatchObject({ project: 'coach_tool', state: 'not_read', package: 'coach-tool 1.0.0', settings: [], missing: [], savedAt: null });
    expect((await put({ COACH_NAME: 'Kai' })).body.error.code).toBe('not_read');
    expect((await reading(LOCK1, DECLARED1)).status).toBe(200);
    expect((await world.api('PUT', '/api/me', { as: 'alice', body: { timezone: 'Europe/Berlin', language: 'de' } })).status).toBe(200);
    const view = (await get()).body;
    expect(view).toMatchObject({ state: 'declared', problem: null, missing: ['COACH_HOME'], account: { timeZone: 'Europe/Berlin', language: 'de' } });
    expect(view.settings.map((s: { env: string }) => s.env)).toEqual(normal(DECLARED1).optional.map((s) => s.env));
    const s = byName(view);
    expect(s.COACH_TZ).toMatchObject({ type: 'time_zone', value: 'Europe/Berlin', from: 'account', required: false });
    expect(s.COACH_LANGUAGE).toMatchObject({ type: 'language', value: 'de', from: 'account' });
    expect(s.COACH_NAME).toMatchObject({ label: { en: "Coach's name", de: 'Name des Coachs' }, max_length: 40, default: 'Ondrix', value: 'Ondrix', from: 'default', change: null });
    expect(s.COACH_PER_PASS).toMatchObject({ type: 'number', value: '10', from: 'default', advanced: true });
    expect(s.COACH_CYCLE).toMatchObject({ consent: 'health', value: 'false', from: 'default' });
    expect(s.COACH_HOME).toMatchObject({ required: true, value: '', from: null });
    // A repository has none here; a project that is not there is none.
    expect((await world.api('GET', '/api/projects/nothere/settings', { as: 'alice' })).status).toBe(404);
    expect((await world.api('GET', '/api/projects/NOT-A-NAME/settings', { as: 'alice' })).status).toBe(404);
  });

  it('the list of projects says of each what the page needs for a tile\'s settings step: declared, how many, what is missing, the first save', async () => {
    const summary = async () => ((await world.api('GET', '/api/projects', { as: 'alice' })).body.projects as Array<{ name: string; settings: unknown }>).find((p) => p.name === 'coach_tool')?.settings;
    await project();
    expect(await summary()).toEqual({ state: 'not_read', count: 0, missing: [], savedAt: null, proposals: [] });
    await reading(LOCK1, DECLARED1);
    expect(await summary()).toEqual({ state: 'declared', count: 8, missing: ['COACH_HOME'], savedAt: null, proposals: [] });
    expect((await put({ COACH_HOME: 'Lisbon' })).status).toBe(200);
    expect(await summary()).toEqual({ state: 'declared', count: 8, missing: [], savedAt: '2026-12-16T10:00:00.000Z', proposals: [] });
    // An update with a new required setting: missing again, the first save stays.
    await project(LOCK2, 'update');
    await reading(LOCK2, DECLARED2);
    expect(await summary()).toEqual({ state: 'declared', count: 7, missing: ['COACH_GOAL'], savedAt: '2026-12-16T10:00:00.000Z', proposals: [] });
  });

  it('every type\'s value taken as the environment gets it, the account\'s never; the runner is sent the list with a new version', async () => {
    await project();
    await reading(LOCK1, DECLARED1);
    const ok = await put({ COACH_NAME: 'Kai', COACH_PER_PASS: 20, COACH_SPORTS: ['swim', 'run'], COACH_SEX: 'f', COACH_CYCLE: true, COACH_HOME: 'Lisbon' });
    expect(ok.status, ok.text).toBe(200);
    const s = byName(ok.body);
    expect(s.COACH_NAME).toMatchObject({ value: 'Kai', from: 'person', change: { how: 'person', at: '2026-12-16T10:00:00.000Z' } });
    expect(s.COACH_PER_PASS.value).toBe('20');
    // The choices in the order the contract lists them.
    expect(s.COACH_SPORTS.value).toBe('run,swim');
    expect(s.COACH_SEX.value).toBe('f');
    expect(s.COACH_CYCLE.value).toBe('true');
    expect(ok.body).toMatchObject({ missing: [], savedAt: '2026-12-16T10:00:00.000Z' });
    const sent = await waitFor(() => lists()[0]);
    expect(sent).toMatchObject({ version: 1, projects: [{ name: 'coach_tool', values: { COACH_CYCLE: 'true', COACH_HOME: 'Lisbon', COACH_NAME: 'Kai', COACH_PER_PASS: '20', COACH_SEX: 'f', COACH_SPORTS: 'run,swim' } }] });
    // Texts as the page sends them: a number as text, a switch as text, the choices joined.
    expect((await put({ COACH_PER_PASS: '7', COACH_CYCLE: 'false', COACH_SPORTS: 'ride' })).status).toBe(200);
    expect(await waitFor(() => lists()[1])).toMatchObject({ version: 2, projects: [{ values: { COACH_PER_PASS: '7', COACH_CYCLE: 'false', COACH_SPORTS: 'ride' } }] });
    // null: back to the default; "" for a choice that is not required: not set.
    const back = await put({ COACH_NAME: null, COACH_SEX: '' });
    expect(byName(back.body).COACH_NAME).toMatchObject({ value: 'Ondrix', from: 'default', change: null });
    expect(byName(back.body).COACH_SEX).toMatchObject({ value: '', from: 'person' });
    expect((await waitFor(() => lists()[2])).projects[0].values).not.toHaveProperty('COACH_NAME');
    // The same values again change nothing the runner gets.
    expect((await put({ COACH_SEX: '' })).status).toBe(200);
    expect(lists()).toHaveLength(3);
    // The first save is the mark.
    expect((await get()).body.savedAt).toBe('2026-12-16T10:00:00.000Z');
    // No value in the hub's log.
    expect(world.log.join('\n')).not.toContain('Lisbon');
  });

  it('a value that does not fit is refused with a sentence under its name, and nothing of the request is kept', async () => {
    await project();
    await reading(LOCK1, DECLARED1);
    expect((await put({ COACH_NAME: 'Kai' })).status).toBe(200);
    const refused = await put({
      COACH_NAME: 'Mia',
      COACH_HOME: 'x'.repeat(121),
      COACH_PER_PASS: 51,
      COACH_SPORTS: ['golf'],
      COACH_SEX: 'x',
      COACH_CYCLE: 'yes',
      COACH_TZ: 'Europe/Paris',
      COACH_LANGUAGE: 'de',
      COACH_OTHER: 'a',
    });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatchObject({ code: 'invalid_settings', message: 'Nothing was saved: a value does not fit its setting.' });
    expect(refused.body.error.fields).toEqual({
      COACH_HOME: 'Must be at most 120 characters.',
      COACH_PER_PASS: 'Must be at most 50.',
      COACH_SPORTS: 'Has "golf", which is none of the choices\' values.',
      COACH_SEX: "Must be one of the choices' values (f, m).",
      COACH_CYCLE: 'Must be true or false.',
      COACH_TZ: "Is the account's time zone, which is not set for a project.",
      COACH_LANGUAGE: "Is the account's language, which is not set for a project.",
      COACH_OTHER: 'Is not a setting of this project.',
    });
    expect((await put({ COACH_HOME: 'a‮b' })).body.error.fields.COACH_HOME).toContain('without control or direction characters');
    expect((await put({ COACH_HOME: '' })).body.error.fields.COACH_HOME).toBe('Must be set: the package needs a value.');
    expect((await put({ COACH_SPORTS: [] })).status).toBe(200);
    expect((await put({ COACH_PER_PASS: 1.5 })).body.error.fields.COACH_PER_PASS).toContain('Must be a whole number');
    expect((await put({ COACH_TZ: null })).body.error.fields.COACH_TZ).toContain("account's time zone");
    // Nothing of a refused request was kept: the name stays Kai.
    expect(byName((await get()).body).COACH_NAME.value).toBe('Kai');
    expect((await world.api('PUT', '/api/projects/coach_tool/settings', { as: 'alice', body: { COACH_NAME: 'Kai' } })).status).toBe(400);
  });

  it('all values of a project together at most 4 KB, defaults counted: refused whole', async () => {
    await project();
    const many = { optional: Array.from({ length: 21 }, (_, i) => ({ env: `COACH_T${i}`, type: 'text', max_length: 200, default: '' })) };
    await reading(LOCK1, many);
    const values = Object.fromEntries(many.optional.map((s) => [s.env, 'x'.repeat(200)]));
    const res = await put(values);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'invalid_settings', message: 'Nothing was saved: the values together are 4200 bytes, more than the 4096 a project\'s settings hold.', fields: {} });
    expect(rows('SELECT name FROM project_settings')).toEqual([]);
    delete values.COACH_T20;
    expect((await put(values)).status).toBe(200);
  });
});

describe('what an event does to the values', () => {
  it('an update: a value that still fits stays, one that does not goes back to the default and says which version did it, a removed setting goes, a changed consent switch starts off, a new required one is missing', async () => {
    await project();
    await reading(LOCK1, DECLARED1);
    expect((await put({ COACH_NAME: 'Kai', COACH_PER_PASS: 20, COACH_SPORTS: ['run', 'swim'], COACH_SEX: 'f', COACH_CYCLE: true, COACH_HOME: 'Lisbon' })).status).toBe(200);
    await waitFor(() => lists()[0]);
    await project(LOCK2, 'update');
    // Until the runner has read the new version's contract, nothing changes, and nothing is set.
    expect((await get()).body).toMatchObject({ state: 'not_read', package: 'coach-tool 2.0.0' });
    expect((await put({ COACH_NAME: 'Mia' })).body.error.code).toBe('not_read');
    expect(rows("SELECT name FROM project_settings WHERE value IS NOT NULL ORDER BY name").map((r: any) => r.name)).toEqual(['COACH_CYCLE', 'COACH_HOME', 'COACH_NAME', 'COACH_PER_PASS', 'COACH_SEX', 'COACH_SPORTS']);
    // A reading of the old lock is not the record's: nothing follows it.
    expect((await reading(LOCK1, DECLARED2)).status).toBe(200);
    expect(lists()).toHaveLength(1);
    expect((await reading(LOCK2, DECLARED2)).status).toBe(200);
    const s = byName((await get()).body);
    expect(s.COACH_NAME).toMatchObject({ value: 'Kai', from: 'person' });
    expect(s.COACH_SPORTS).toMatchObject({ value: 'run,swim', from: 'person' });
    expect(s.COACH_PER_PASS).toMatchObject({ value: '10', from: 'default', change: { how: 'reset', at: '2026-12-16T10:00:00.000Z', package: 'coach-tool 2.0.0' } });
    expect(s.COACH_CYCLE).toMatchObject({ value: 'false', from: 'default', change: { how: 'reset', package: 'coach-tool 2.0.0' } });
    expect(s).not.toHaveProperty('COACH_SEX');
    expect(s.COACH_HOME).toMatchObject({ value: 'Lisbon', from: 'person' });
    expect((await get()).body.missing).toEqual(['COACH_GOAL']);
    expect(rows("SELECT name FROM project_settings WHERE name = 'COACH_SEX'")).toEqual([]);
    const sent = await waitFor(() => lists()[1]);
    expect(sent).toMatchObject({ version: 2, projects: [{ name: 'coach_tool', values: { COACH_HOME: 'Lisbon', COACH_NAME: 'Kai', COACH_SPORTS: 'run,swim' } }] });
    expect(Object.keys(sent.projects[0].values).sort()).toEqual(['COACH_HOME', 'COACH_NAME', 'COACH_SPORTS']);
    // The same reading again changes nothing.
    expect((await reading(LOCK2, DECLARED2)).status).toBe(200);
    expect(lists()).toHaveLength(2);
    // A consent switch the person turns on for these words stays on while they stay.
    expect((await put({ COACH_CYCLE: true, COACH_GOAL: 'A marathon' })).status).toBe(200);
    expect(byName((await get()).body).COACH_CYCLE).toMatchObject({ value: 'true', from: 'person' });
  });

  it('a contract the rules refuse changes nothing; one that declares nothing any more takes every value', async () => {
    await project();
    await reading(LOCK1, DECLARED1);
    expect((await put({ COACH_NAME: 'Kai' })).status).toBe(200);
    await waitFor(() => lists()[0]);
    await project(LOCK2, 'update');
    expect((await reading(LOCK2, null, { settingsProblem: 'the settings break a rule' })).status).toBe(200);
    expect((await get()).body).toMatchObject({ state: 'refused', problem: 'the settings break a rule', settings: [] });
    expect(rows('SELECT name, value FROM project_settings')).toEqual([{ name: 'COACH_NAME', value: 'Kai' }]);
    expect((await reading(LOCK2, null)).status).toBe(200);
    expect((await get()).body).toMatchObject({ state: 'none', settings: [] });
    expect(rows('SELECT name FROM project_settings')).toEqual([]);
    expect(await waitFor(() => lists()[1])).toMatchObject({ version: 2, projects: [] });
  });

  it('the project removed: its values and proposals go, and the runner is sent the list without them; a new connection gets the list', async () => {
    await project();
    await reading(LOCK1, DECLARED1);
    expect((await put({ COACH_NAME: 'Kai' })).status).toBe(200);
    await waitFor(() => lists()[0]);
    const again = await world.runner('alice');
    expect(await waitFor(() => lists(again)[0])).toMatchObject({ version: 1, projects: [{ name: 'coach_tool', values: { COACH_NAME: 'Kai' } }] });
    const db = new DatabaseSync(path.join(world.dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    db.prepare(`INSERT INTO project_setting_proposals (id, user_id, project, name, value, by_whom, proposed_at) VALUES ('p1', '${idFor('alice')}', 'coach_tool', 'COACH_HOME', 'Porto', 'assistant', '2026-12-16T10:00:00.000Z')`).run();
    db.close();
    expect((await world.api('DELETE', '/api/projects/coach_tool', { as: 'alice' })).status).toBe(200);
    expect(rows('SELECT 1 FROM project_settings')).toEqual([]);
    expect(rows('SELECT 1 FROM project_setting_proposals')).toEqual([]);
    expect(await waitFor(() => lists(again)[1])).toMatchObject({ version: 2, projects: [] });
  });

  it('a runner of an account with a project of packages is sent the list at its connection, the empty one too; one without a project and without a list is sent none', async () => {
    runner = await world.runner('alice');
    await new Promise((r) => setTimeout(r, 50));
    expect(lists(runner)).toEqual([]);
    await project();
    const after = await world.runner('alice');
    expect(await waitFor(() => lists(after)[0])).toMatchObject({ type: 'project-settings', version: 0, projects: [] });
  });
});

describe('a run proposes a value, the person sets it', () => {
  const propose = (token: string, name: string, value: string, project = 'coach_tool') =>
    world.api('POST', `/api/workspace/projects/${project}/settings/proposals`, { ...bearer(token), body: { name, value } });
  const waiting = async () => (await get()).body.proposals as Array<Record<string, any>>;
  const setIt = (id: string, init: Record<string, unknown> = { as: 'alice' }) => world.api('POST', `/api/projects/coach_tool/settings/proposals/${id}/set`, init);

  async function routineToken(): Promise<string> {
    const made = await world.api('POST', '/api/routines', { as: 'alice', body: { title: 'Morning', prompt: 'Look.', schedule: { kind: 'daily', times: ['07:00'] } } });
    expect(made.status, made.text).toBe(201);
    const before = triggersOf(runner, 'agent-run').length;
    expect((await world.api('POST', `/api/routines/${made.body.id}/run`, { as: 'alice' })).status).toBeLessThan(300);
    return (await waitFor(() => triggersOf(runner, 'agent-run')[before])).runToken as string;
  }

  it('a builder\'s and an assistant\'s run in a chat propose; each refusal is a sentence the agent can act on', async () => {
    await project();
    await reading(LOCK1, DECLARED1);
    const assistant = await runToken('assistant');
    const made = await propose(assistant, 'COACH_NAME', 'Kai');
    expect(made.status, made.text).toBe(201);
    expect(made.body.message).toContain('Nothing is set yet: the person sets it with one press under your answer, or in Settings, Projects.');
    const run = triggersOf(runner, 'agent-run').at(-1)!.run;
    expect(await waiting()).toEqual([
      { id: made.body.proposal, project: 'coach_tool', projectTitle: 'coach-tool', setting: expect.objectContaining({ env: 'COACH_NAME', label: { en: "Coach's name", de: 'Name des Coachs' } }), value: 'Kai', current: 'Ondrix', by: 'assistant', run, at: '2026-12-16T10:00:00.000Z' },
    ]);
    // The list of projects carries it, for the card under the answer.
    expect((await world.api('GET', '/api/projects', { as: 'alice' })).body.projects[0].settings.proposals).toHaveLength(1);
    // Nothing is set by a proposal.
    expect(rows('SELECT 1 FROM project_settings')).toEqual([]);

    const refusal = async (res: Promise<{ status: number; body: any }>, status: number, code: string, words: string) => {
      const r = await res;
      expect(r.status, JSON.stringify(r.body)).toBe(status);
      expect(r.body.error.code).toBe(code);
      expect(r.body.error.message).toContain(words);
    };
    await refusal(propose(assistant, 'COACH_CYCLE', 'true'), 403, 'consent_setting', 'only the person turns it on, themselves, in Settings, Projects. Never propose it');
    await refusal(propose(assistant, 'COACH_TZ', 'Europe/Lisbon'), 409, 'account_setting', "COACH_TZ is always the account's time zone, never set for the project: the person changes it in Settings, Time zone");
    await refusal(propose(assistant, 'COACH_LANGUAGE', 'de'), 409, 'account_setting', 'Settings, Language');
    await refusal(propose(assistant, 'COACH_MOOD', 'calm'), 404, 'unknown_setting', 'coach_tool declares no setting COACH_MOOD: bin/board project settings coach_tool lists them.');
    // The same sentence the person gets under the field, with the name.
    await refusal(propose(assistant, 'COACH_NAME', 'K'.repeat(41)), 400, 'invalid_value', 'COACH_NAME: Must be at most 40 characters. Nothing was proposed.');
    await refusal(propose(assistant, 'COACH_PER_PASS', '99'), 400, 'invalid_value', 'COACH_PER_PASS: Must be at most 50.');
    await refusal(propose(assistant, 'COACH_SPORTS', 'run'), 409, 'same_value', 'COACH_SPORTS is "run" already: nothing to propose.');
    await refusal(propose(assistant, 'COACH_SEX', ''), 409, 'same_value', 'COACH_SEX is not set already');
    await refusal(propose(assistant, 'COACH_NAME', 'Kai', 'no_such'), 404, 'not_found', 'There is no project no_such');
    // A script or a job (the workspace token) and a routine's run.
    await refusal(world.api('POST', '/api/workspace/projects/coach_tool/settings/proposals', { token: 'alice', body: { name: 'COACH_NAME', value: 'Kai' } }), 403, 'run_token_required', "A tile's script or job does not propose a setting");
    // None of the refused made or changed a proposal.
    expect((await waiting()).map((p) => [p.setting.env, p.value])).toEqual([['COACH_NAME', 'Kai']]);
    // The builder proposes too.
    const builder = await runToken('builder');
    expect((await propose(builder, 'COACH_SPORTS', 'ride,run')).status).toBe(201);
    expect((await waiting()).find((p) => p.setting.env === 'COACH_SPORTS')).toMatchObject({ value: 'run,ride', current: 'run', by: 'builder' });
  });

  it("a routine's run is refused, with why", async () => {
    await project();
    await reading(LOCK1, DECLARED1);
    const routine = await routineToken();
    const res = await propose(routine, 'COACH_NAME', 'Mo');
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({ code: 'not_for_routines' });
    expect(res.body.error.message).toContain("A routine's run does not propose a setting: nobody is there to answer it.");
    expect(await waiting()).toEqual([]);
  });

  it('a new proposal for the same setting replaces the one that waits; at most 20 an hour per workspace', async () => {
    await project();
    await reading(LOCK1, DECLARED1);
    const assistant = await runToken('assistant');
    const first = await propose(assistant, 'COACH_HOME', 'Porto');
    const second = await propose(assistant, 'COACH_HOME', 'Lisbon');
    expect(second.body).toMatchObject({ replaced: true });
    expect(second.body.message).toContain('in place of the proposal that waited for it');
    expect((await waiting()).map((p) => [p.id, p.value])).toEqual([[second.body.proposal, 'Lisbon']]);
    expect(first.body.proposal).not.toBe(second.body.proposal);
    for (let i = 3; i <= 20; i++) expect((await propose(assistant, 'COACH_HOME', `Town ${i}`)).status).toBe(201);
    const over = await propose(assistant, 'COACH_NAME', 'Kai');
    expect(over.status).toBe(429);
    expect(over.body.error).toMatchObject({ code: 'too_many_proposals' });
    expect(over.body.error.message).toContain('Tell the person what to set in Settings, Projects instead.');
    // A refused one does not count, and an hour later there is room again.
    clock += 60 * 60_000 + 1;
    expect((await propose(assistant, 'COACH_NAME', 'Kai')).status).toBe(201);
  });

  it('Set: the person\'s own act, on the page alone, checked again; Not now puts it away; saving the setting ends it', async () => {
    await project();
    await reading(LOCK1, DECLARED1);
    const assistant = await runToken('assistant');
    const kai = (await propose(assistant, 'COACH_NAME', 'Kai')).body.proposal as string;
    const porto = (await propose(assistant, 'COACH_HOME', 'Porto')).body.proposal as string;
    // Another token, and another account, cannot set it.
    for (const init of [{ token: 'alice' }, bearer(assistant), bearer(await runToken('builder'))]) expect((await setIt(kai, init)).status).toBe(403);
    world.addUser('bob');
    expect((await setIt(kai, { as: 'bob' })).status).toBe(404);
    expect((await world.api('DELETE', `/api/projects/coach_tool/settings/proposals/${kai}`, { ...bearer(assistant) })).status).toBe(403);
    expect(rows('SELECT 1 FROM project_settings')).toEqual([]);

    const set = await setIt(kai);
    expect(set.status, set.text).toBe(200);
    expect(byName(set.body).COACH_NAME).toMatchObject({ value: 'Kai', from: 'person', change: { how: 'proposal:assistant', at: '2026-12-16T10:00:00.000Z' } });
    expect(set.body.proposals.map((p: { id: string }) => p.id)).toEqual([porto]);
    // Setting one value is not saving the form: the set-up step still waits for the person's Save.
    expect(set.body.savedAt).toBeNull();
    expect(await waitFor(() => lists()[0])).toMatchObject({ version: 1, projects: [{ name: 'coach_tool', values: { COACH_NAME: 'Kai' } }] });
    expect((await setIt(kai)).body.error.code).toBe('proposal_gone');

    // Not now.
    const lisbon = (await propose(assistant, 'COACH_HOME', 'Lisbon')).body.proposal as string;
    expect((await world.api('DELETE', `/api/projects/coach_tool/settings/proposals/${lisbon}`, { as: 'alice' })).status).toBe(200);
    expect(await waiting()).toEqual([]);
    expect((await world.api('DELETE', `/api/projects/coach_tool/settings/proposals/${lisbon}`, { as: 'alice' })).status).toBe(404);

    // The person saves that setting themselves: the proposal waits no longer.
    await propose(assistant, 'COACH_HOME', 'Faro');
    expect((await put({ COACH_HOME: 'Braga' })).status).toBe(200);
    expect(await waiting()).toEqual([]);
  });

  it('a proposal whose value no longer fits at Set is refused and goes; an update that takes the setting away ends it; so does removing the project', async () => {
    await project();
    await reading(LOCK1, DECLARED1);
    const assistant = await runToken('assistant');
    const name = (await propose(assistant, 'COACH_NAME', 'Kaiser')).body.proposal as string;
    // The hub's record moves on (as a contract read again would leave it, before the pruning).
    const db = new DatabaseSync(path.join(world.dataDir, 'hub.sqlite'));
    db.prepare(`UPDATE workspace_projects SET settings_json = ? WHERE user_id = '${idFor('alice')}' AND name = 'coach_tool'`).run(JSON.stringify(normal(DECLARED2)));
    db.close();
    const unfit = await setIt(name);
    expect(unfit.status).toBe(409);
    expect(unfit.body.error.code).toBe('proposal_unfit');
    expect(rows('SELECT 1 FROM project_setting_proposals')).toEqual([]);
    expect(rows('SELECT 1 FROM project_settings')).toEqual([]);

    // An update: a proposal for a setting no longer declared, or whose value no longer fits, goes; one that fits stays.
    await reading(LOCK1, DECLARED1);
    const sex = await propose(assistant, 'COACH_SEX', 'f');
    expect(sex.status, sex.text).toBe(201);
    await propose(assistant, 'COACH_NAME', 'Kaiser');
    await propose(assistant, 'COACH_HOME', 'Porto');
    await project(LOCK2, 'update');
    expect((await reading(LOCK2, DECLARED2)).status).toBe(200);
    expect((await waiting()).map((p) => [p.setting.env, p.value])).toEqual([['COACH_HOME', 'Porto']]);

    expect((await world.api('DELETE', '/api/projects/coach_tool', { as: 'alice' })).status).toBe(200);
    expect(rows('SELECT 1 FROM project_setting_proposals')).toEqual([]);
  });

  it('a waiting proposal is in Waiting of the notices, until it is answered', async () => {
    await project();
    await reading(LOCK1, DECLARED1);
    const assistant = await runToken('assistant');
    const id = (await propose(assistant, 'COACH_NAME', 'Kai')).body.proposal as string;
    const notices = async () => ((await world.api('GET', '/api/notices', { as: 'alice' })).body.notices as Array<Record<string, any>>).filter((n) => n.kind === 'setting-proposal');
    expect(await notices()).toEqual([
      expect.objectContaining({ key: `setting-proposal:${id}`, group: 'waiting', proposal: id, project: 'coach_tool', projectTitle: 'coach-tool', setting: 'COACH_NAME', label: { en: "Coach's name", de: 'Name des Coachs' }, by: 'assistant' }),
    ]);
    expect((await setIt(id)).status).toBe(200);
    expect(await notices()).toEqual([]);
  });
});
