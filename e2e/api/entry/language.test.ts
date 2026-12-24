// The language of an account: none until the person chooses one or their page guesses it, the same in all
// their sessions, and that of the page where an invitation was accepted.

import { afterEach, describe, expect, it } from 'vitest';
import { createLocalWorld } from '../support/local-world.ts';
import { accept, hasAccount, invite } from '../support/sign-up.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

afterEach(closeWorlds);

const start = async (...handles: string[]) => {
  const world = await createWorld();
  await world.addUsers(...handles);
  return world;
};
const languageOf = async (world: World, handle = 'alice') => (await world.api('GET', '/api/me', { as: handle })).body.language;
const put = async (world: World, body: unknown, handle = 'alice') => {
  const { status, body: said } = await world.api('PUT', '/api/me', { as: handle, body });
  return status === 200 ? { language: said.language, timezone: said.timezone } : [status, said.error.code];
};

describe('PUT /api/me', () => {
  it('sets it for every session of the person, and for nobody else', async () => {
    const world = await start('alice', 'bob');
    const first = world.cookieOf('alice');
    expect(await languageOf(world)).toBeNull();
    expect(await put(world, { language: 'de' })).toEqual({ language: 'de', timezone: null });
    await world.session('alice');
    expect(world.cookieOf('alice')).not.toBe(first);
    expect([await languageOf(world), await languageOf(world, 'bob')]).toEqual(['de', null]);
    expect((await world.api('PUT', '/api/me', { token: 'alice', body: { language: 'en' } })).status).toBe(403);
  });

  it('takes the language, the time zone or both, of which either is right or nothing is written', async () => {
    const world = await start('alice');
    expect(await put(world, { timezone: 'Europe/Berlin' })).toEqual({ language: null, timezone: 'Europe/Berlin' });
    expect(await put(world, { language: 'de', timezone: 'Europe/Vienna' })).toEqual({ language: 'de', timezone: 'Europe/Vienna' });
    for (const language of ['fr', 'DE', 'de-DE', '', null, 1, ['de'], { de: true }]) expect([language, await put(world, { language, timezone: 'UTC' })]).toEqual([language, [400, 'invalid_language']]);
    expect(await put(world, { language: 'en', timezone: 'Not/AZone' })).toEqual([400, 'invalid_timezone']);
    expect(await put(world, { timezone: 42 })).toEqual([400, 'invalid_body']);
    expect(await put(world, {})).toEqual([400, 'invalid_body']);
    expect(await put(world, { language: 'de' })).toEqual({ language: 'de', timezone: 'Europe/Vienna' });
  });

  it("with `ifNone`, the page's guess, it changes nothing that is set: the person's choice stays, in any order", async () => {
    const world = await start('alice', 'bob', 'cleo');
    const [english, german] = ['en', 'de'].map((language) => ({ language, ifNone: true }));
    const steps: Record<string, [unknown, string][]> = {
      alice: [[english, 'en'], [german, 'en'], [{ language: 'de' }, 'de']],
      bob: [[english, 'en'], [{ language: 'de' }, 'de'], [english, 'de']],
      cleo: [[{ language: 'de' }, 'de'], [english, 'de'], [german, 'de']],
    };
    for (const [handle, all] of Object.entries(steps)) for (const [body, language] of all) expect(await put(world, body, handle)).toEqual({ language, timezone: null });
    expect(await put(world, { timezone: 'UTC', ifNone: true })).toEqual([400, 'invalid_body']);
    expect(await put(world, { language: 'en', ifNone: 'yes' })).toEqual([400, 'invalid_body']);
    expect(await languageOf(world)).toBe('de');
  });

  it('is the person’s while they act for a page account, which has none', async () => {
    const world = await start('alice');
    await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'projectx', name: 'Project X' } });
    await put(world, { language: 'de' });
    const me = (method: string, path: string, body?: unknown) => world.api(method, path, { as: 'alice', body }).then((answer) => answer.body);
    expect(await me('POST', '/api/session/act-as', { handle: 'projectx' })).toMatchObject({ user: { handle: 'projectx' }, kind: 'page', language: 'de' });
    expect(await me('PUT', '/api/me', { language: 'en' })).toMatchObject({ user: { handle: 'projectx' }, language: 'en' });
    expect(await me('DELETE', '/api/session/act-as')).toMatchObject({ user: { handle: 'alice' }, language: 'en' });
    expect(world.db.prepare("SELECT language FROM users WHERE handle = 'projectx'").get()).toEqual({ language: null });
  });
});

it('a new account has that of the page where the invitation was accepted; without one the page says it later', async () => {
  const world = await createWorld();
  const accepted = async (handle: string, language?: unknown) => (await accept(world, await invite(world), { handle, language })).body;
  expect([(await accepted('greta', 'de')).language, (await accepted('edward', 'en')).language]).toEqual(['de', 'en']);
  expect([(await accepted('nolang')).language, (await accepted('nulllang', null)).language]).toEqual([null, null]);
  expect((await accepted('frida', 'fr')).error.code).toBe('invalid_language');
  expect(hasAccount(world, 'frida')).toBe(false);
});

it('a server without accounts keeps none: the choice is the browser’s', async () => {
  const { world } = await createLocalWorld();
  expect((await world.api('GET', '/api/me')).body).toEqual({ user: { handle: 'local', name: 'local' }, timezone: null, language: null });
  expect((await world.api('PUT', '/api/me', { body: { language: 'de' } })).status).toBe(404);
});
