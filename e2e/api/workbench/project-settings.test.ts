// What the programs of a project are set to. Its package declares which settings there are, and only the person
// says on the page what each is set to. The workspace gets all values as one list with a version that rises. For
// what an assistant proposes see project-proposals.test.ts.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { refusal } from '../support/database-world.ts';
import { DECLARED, LOCKS, named, newPackages, packages, Projects, repository } from '../support/projects-world.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const AT = '2026-12-16T10:00:00.000Z';
let world: World;
let alice: Projects;

beforeEach(async () => {
  world = await createWorld({ at: AT });
  for (const handle of ['alice', 'bob']) await world.addUser(handle);
  alice = await Projects.of(world, 'alice');
  await alice.agree(packages());
});
afterEach(closeWorlds);

/** Alice's workspace read what the first version of her project's package declares. */
async function isRead(settings: unknown = DECLARED[0]): Promise<void> {
  expect((await alice.reads(settings)).status).toBe(200);
}
/** The person sets these, and it is taken. */
async function set(values: object): Promise<Record<string, any>> {
  const { status, text, body } = await alice.sets(values);
  expect(status, text).toBe(200);
  return named(body);
}
/** The newest list of values that the workspace was sent, once it was sent so many. */
const list = async (count: number) => (await waitFor(() => alice.lists().length === count && alice.lists().at(-1))) as { version: number; projects: { name: string; values: object }[] };
const summary = async () => (await alice.page()).projects[0].settings;

describe('a person sees', () => {
  test('what the package declares, what each setting is and where that comes from', async () => {
    expect((await alice.settings()).body).toEqual({
      ...{ project: 'coach_tool', state: 'not_read', problem: null, package: 'coach-tool 1.0.0', settings: [], missing: [], proposals: [], savedAt: null },
      account: { timeZone: 'UTC', language: 'en' },
    });
    expect(refusal(await alice.sets({ COACH_NAME: 'Kai' }))).toEqual([409, 'not_read']);
    await isRead();
    const { settings, ...rest } = (await alice.settings()).body;
    expect(rest).toMatchObject({ state: 'declared', problem: null, missing: ['COACH_HOME'], savedAt: null });
    const byDefault = { required: false, from: 'default', change: null };
    expect(settings).toEqual([
      { env: 'COACH_TZ', type: 'time_zone', default: 'UTC', required: false, value: 'UTC', from: 'account', change: null },
      { env: 'COACH_LANGUAGE', type: 'language', default: 'en', required: false, value: 'en', from: 'account', change: null },
      { env: 'COACH_NAME', type: 'text', max_length: 40, default: 'Ondrix', label: { en: "Coach's name", de: 'Name des Coachs' }, value: 'Ondrix', ...byDefault },
      { env: 'COACH_PER_PASS', type: 'number', min: 0, max: 50, default: '10', advanced: true, value: '10', ...byDefault },
      { env: 'COACH_SPORTS', type: 'choices', default: 'run', choices: expect.any(Array), label: { en: 'Sports', de: 'Sportarten' }, value: 'run', ...byDefault },
      { env: 'COACH_SEX', type: 'choice', default: '', choices: [{ value: 'f' }, { value: 'm' }], value: '', ...byDefault },
      { env: 'COACH_CYCLE', type: 'switch', default: 'false', consent: 'health', label: { en: 'Cycle data' }, value: 'false', ...byDefault },
      { env: 'COACH_HOME', type: 'text', max_length: 120, label: { en: 'Where you train' }, required: true, value: '', from: null, change: null },
    ]);
  });

  test('in the list of projects what a tile that needs them has to know', async () => {
    expect(await summary()).toEqual({ state: 'not_read', count: 0, missing: [], savedAt: null, proposals: [] });
    await isRead();
    expect(await summary()).toEqual({ state: 'declared', count: 8, missing: ['COACH_HOME'], savedAt: null, proposals: [] });
    await set({ COACH_HOME: 'Lisbon' });
    expect(await summary()).toEqual({ state: 'declared', count: 8, missing: [], savedAt: AT, proposals: [] });
    // Another setting that needs a value is missing again. That they were saved once stays.
    await alice.agree(newPackages());
    await alice.reads(DECLARED[1], LOCKS[1]);
    expect(await summary()).toEqual({ state: 'declared', count: 7, missing: ['COACH_GOAL'], savedAt: AT, proposals: [] });
  });

  test('that there are none, and why', async () => {
    await alice.agree(repository());
    expect((await alice.settings('coach')).body).toMatchObject({ project: 'coach', state: 'repository', package: null, settings: [] });
    for (const name of ['nothere', 'NOT-A-NAME']) expect(refusal(await alice.settings(name))).toEqual([404, 'not_found']);
    await isRead(null);
    expect((await alice.settings()).body).toMatchObject({ state: 'none', problem: null, settings: [] });
    expect(refusal(await alice.sets({ COACH_NAME: 'Kai' }))).toEqual([409, 'no_settings']);
    await alice.reads(null, LOCKS[0], { problem: 'contract.toml is not TOML (line 3, column 1)' });
    expect((await alice.settings()).body).toMatchObject({ state: 'refused', problem: 'contract.toml is not TOML (line 3, column 1)', settings: [] });
    // The server reads what a workspace sends by the same rules, and takes nothing that these refuse.
    await isRead({ optional: [{ env: 'PGHOST', type: 'text', default: '/elsewhere' }] });
    const { state, problem, settings } = (await alice.settings()).body;
    expect([state, problem, settings]).toEqual(['refused', expect.stringMatching(/^the workspace sent settings the rules refuse: .*PGHOST/), []]);
  });
});

describe('the person sets', () => {
  test('every kind of value, which the workspace gets as programs do', async () => {
    await isRead();
    const all = await set({ COACH_NAME: 'Kai', COACH_PER_PASS: 20, COACH_SPORTS: ['swim', 'run'], COACH_SEX: 'f', COACH_CYCLE: true, COACH_HOME: 'Lisbon' });
    expect(all.COACH_NAME).toMatchObject({ value: 'Kai', from: 'person', change: { how: 'person', at: AT } });
    // The choices stand in the order of the package.
    const values = { COACH_NAME: 'Kai', COACH_PER_PASS: '20', COACH_SPORTS: 'run,swim', COACH_SEX: 'f', COACH_CYCLE: 'true', COACH_HOME: 'Lisbon' };
    expect(Object.fromEntries(Object.keys(values).map((name) => [name, all[name].value]))).toEqual(values);
    expect(await list(1)).toEqual({ type: 'project-settings', id: expect.any(String), version: 1, projects: [{ name: 'coach_tool', values }] });
    // Everything as text, too.
    await set({ COACH_PER_PASS: '7', COACH_CYCLE: 'false', COACH_SPORTS: 'ride' });
    expect(await list(2)).toMatchObject({ version: 2, projects: [{ values: { ...values, COACH_PER_PASS: '7', COACH_CYCLE: 'false', COACH_SPORTS: 'ride' } }] });
    // The default again, and nothing at all where that may be.
    await world.pass(1000);
    const { COACH_NAME, COACH_SEX } = await set({ COACH_NAME: null, COACH_SEX: '' });
    expect([COACH_NAME, COACH_SEX]).toEqual([expect.objectContaining({ value: 'Ondrix', from: 'default', change: null }), expect.objectContaining({ value: '', from: 'person' })]);
    expect((await list(3)).projects[0]!.values).not.toHaveProperty('COACH_NAME');
    // What changes nothing goes to no workspace.
    await set({ COACH_SEX: '' });
    await world.settled();
    expect(alice.lists()).toHaveLength(3);
    expect((await alice.settings()).body.savedAt).toBe(AT);
    expect(world.log.join('\n')).not.toContain('Lisbon');
  });

  test('all of it or nothing, and reads below each what is wrong', async () => {
    await isRead();
    await set({ COACH_NAME: 'Kai' });
    const refused = await alice.sets({ COACH_NAME: 'Mia', COACH_HOME: 'x'.repeat(121), COACH_PER_PASS: 51, COACH_SPORTS: ['golf'], COACH_SEX: 'x', COACH_CYCLE: 'yes', COACH_TZ: 'Europe/Paris', COACH_LANGUAGE: 'de', COACH_OTHER: 'a' });
    expect([refused.status, refused.body.error]).toEqual([
      400,
      {
        code: 'invalid_settings',
        message: 'Nothing was saved: a value does not fit its setting.',
        fields: {
          COACH_HOME: 'Must be at most 120 characters.',
          COACH_PER_PASS: 'Must be at most 50.',
          COACH_SPORTS: 'Has "golf", which is none of the choices\' values.',
          COACH_SEX: "Must be one of the choices' values (f, m).",
          COACH_CYCLE: 'Must be true or false.',
          COACH_TZ: "Is the account's time zone, which is not set for a project.",
          COACH_LANGUAGE: "Is the account's language, which is not set for a project.",
          COACH_OTHER: 'Is not a setting of this project.',
        },
      },
    ]);
    const field = async (name: string, value: unknown) => (await alice.sets({ [name]: value })).body.error.fields[name];
    expect(await field('COACH_HOME', 'a\u202eb')).toContain('without control or direction characters');
    expect(await field('COACH_HOME', '')).toBe('Must be set: the package needs a value.');
    expect(await field('COACH_PER_PASS', 1.5)).toContain('Must be a whole number');
    expect(await field('COACH_TZ', null)).toContain("account's time zone");
    expect((await alice.setting()).COACH_NAME.value).toBe('Kai');
    expect((await world.api('PUT', '/api/projects/coach_tool/settings', { as: 'alice', body: { COACH_NAME: 'Kai' } })).status).toBe(400);
  });

  test('at most 4 KB for a project, with its defaults', async () => {
    const many = Array.from({ length: 21 }, (_, i) => ({ env: `COACH_T${i}`, type: 'text', max_length: 200, default: '' }));
    await isRead({ optional: many });
    const values: Record<string, string> = Object.fromEntries(many.map(({ env }) => [env, 'x'.repeat(200)]));
    const { status, body } = await alice.sets(values);
    expect([status, body.error]).toEqual([400, { code: 'invalid_settings', message: "Nothing was saved: the values together are 4200 bytes, more than the 4096 a project's settings hold.", fields: {} }]);
    expect((await alice.settings()).body.savedAt).toBeNull();
    delete values.COACH_T20;
    await set(values);
  });

  test('alone: no token does it, and nobody else', async () => {
    await isRead();
    for (const [init, code] of [[{ token: 'alice' }, 403], [{ as: 'bob' }, 404], [{}, 401]] as const) {
      expect((await world.api('GET', '/api/projects/coach_tool/settings', init)).status).toBe(code);
      expect((await world.api('PUT', '/api/projects/coach_tool/settings', { ...init, body: { values: { COACH_NAME: 'Mallory' } } })).status).toBe(code);
    }
    expect((await alice.setting()).COACH_NAME.from).toBe('default');
  });
});

describe('what was set', () => {
  const VALUES = { COACH_NAME: 'Kai', COACH_PER_PASS: 20, COACH_SPORTS: ['run', 'swim'], COACH_SEX: 'f', COACH_CYCLE: true, COACH_HOME: 'Lisbon' };

  test('stays with a new version of the package as far as it fits that', async () => {
    await isRead();
    await set(VALUES);
    await alice.agree(newPackages());
    // Until its contract is read nothing is another, and nothing can be set.
    expect((await alice.settings()).body).toMatchObject({ state: 'not_read', package: 'coach-tool 2.0.0' });
    expect(refusal(await alice.sets({ COACH_NAME: 'Mia' }))).toEqual([409, 'not_read']);
    // What was read of the version before says nothing of this one.
    await isRead(DECLARED[1]);
    expect((await alice.settings()).body.state).toBe('not_read');

    for (let i = 0; i < 2; i++) expect((await alice.reads(DECLARED[1], LOCKS[1])).status).toBe(200);
    const reset = { from: 'default', change: { how: 'reset', at: AT, package: 'coach-tool 2.0.0' } };
    const now = await alice.setting();
    expect(now).toMatchObject({
      COACH_NAME: { value: 'Kai', from: 'person' },
      COACH_SPORTS: { value: 'run,swim', from: 'person' },
      COACH_HOME: { value: 'Lisbon', from: 'person' },
      COACH_PER_PASS: { value: '10', ...reset },
      // Its words are others, and the person agreed to those before.
      COACH_CYCLE: { value: 'false', ...reset },
      COACH_GOAL: { value: '', from: null },
    });
    expect(now).not.toHaveProperty('COACH_SEX');
    expect(await list(2)).toMatchObject({ version: 2, projects: [{ name: 'coach_tool', values: { COACH_NAME: 'Kai', COACH_SPORTS: 'run,swim', COACH_HOME: 'Lisbon' } }] });
    expect(Object.keys((await list(2)).projects[0]!.values)).toHaveLength(3);
    // They agree to these words, which stay.
    await set({ COACH_CYCLE: true, COACH_GOAL: 'A marathon' });
    expect((await alice.setting()).COACH_CYCLE).toMatchObject({ value: 'true', from: 'person' });
  });

  test('stays when the package says nothing that counts, and goes when it declares nothing any more', async () => {
    await isRead();
    await set({ COACH_NAME: 'Kai' });
    await alice.reads(null, LOCKS[0], { settingsProblem: 'the settings break a rule' });
    expect((await alice.settings()).body).toMatchObject({ state: 'refused', problem: 'the settings break a rule' });
    await isRead();
    expect((await alice.setting()).COACH_NAME.value).toBe('Kai');
    expect(alice.lists()).toHaveLength(1);
    await isRead(null);
    expect(await list(2)).toMatchObject({ version: 2, projects: [] });
    await isRead();
    expect((await alice.setting()).COACH_NAME).toMatchObject({ value: 'Ondrix', change: null });
  });

  test('goes with the project', async () => {
    await isRead();
    await set({ COACH_NAME: 'Kai' });
    expect((await alice.removes('coach_tool')).status).toBe(200);
    expect(await list(2)).toMatchObject({ version: 2, projects: [] });
    await alice.agree(packages());
    await isRead();
    expect((await alice.setting()).COACH_NAME.value).toBe('Ondrix');
  });

  test('goes to the workspace at every connection, which may have an older copy', async () => {
    // Nothing is set yet: it may have the values of another server, and learns that there are none.
    let again = await Projects.of(world, 'alice');
    expect(await waitFor(() => again.lists()[0])).toMatchObject({ version: 0, projects: [] });
    await isRead();
    await set({ COACH_NAME: 'Kai' });
    again = await Projects.of(world, 'alice');
    expect(await waitFor(() => again.lists()[0])).toMatchObject({ version: 1, projects: [{ name: 'coach_tool', values: { COACH_NAME: 'Kai' } }] });
    // Who has no project hears nothing of it.
    const bob = await Projects.of(world, 'bob');
    await world.settled();
    expect(bob.lists()).toEqual([]);
  });
});
