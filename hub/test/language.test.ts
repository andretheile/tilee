// The account's language: `"language"` in every answer of the `GET /api/me` shape, `PUT /api/me`
// with the language, the time zone or both, and the language an invitation gives the new account.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { serverName } from '../src/config.ts';
import type { MeResponse } from '../src/shared/types.ts';
import { cookiesFrom, createInvite, idFor, removeTempDirs, serverConfig, tempDir } from './helpers.ts';
import { createHub } from './test-hub.ts';
import { BASE, createWorld, type World } from './world.ts';

afterAll(removeTempDirs);

const PASSWORD = 'correct horse battery staple';

describe('the account’s language', () => {
  let world: World;
  beforeEach(async () => {
    world = await createWorld({ routineTickMs: 0 });
    for (const handle of ['alice', 'bob']) world.addUser(handle);
  });
  afterEach(() => world.close());

  const me = (as = 'alice') => world.api<MeResponse & { error: { code: string } }>('GET', '/api/me', { as });
  const put = (body: unknown, as = 'alice') => world.api<MeResponse & { error: { code: string } }>('PUT', '/api/me', { as, body });

  it('is null until the person chooses one, and then the same in every session', async () => {
    expect((await me()).body.language).toBeNull();
    const set = await put({ language: 'de' });
    expect(set.status).toBe(200);
    expect(set.body).toEqual({ user: { handle: 'alice', name: 'Alice Example' }, server: serverName(world.hub.config), timezone: null, language: 'de', admin: false, onboarding: 'done', address: null, workspaceMode: 'provisioned' });
    // A second browser of the same account: a session of its own.
    const second = `board_session=${world.hub.context.server!.accounts.createSession(idFor('alice'))}`;
    const other = await world.request('GET', '/api/me', { headers: { cookie: second } });
    expect(((await other.json()) as MeResponse).language).toBe('de');
    expect((await me('bob')).body.language).toBeNull();
    expect((await put({ language: 'en' })).body.language).toBe('en');
    expect((await me()).body.language).toBe('en');
  });

  it('PUT /api/me takes the language, the time zone or both, and anything but "en" and "de" is invalid_language', async () => {
    expect((await put({ timezone: 'Europe/Berlin' })).body).toMatchObject({ timezone: 'Europe/Berlin', language: null });
    expect((await put({ language: 'de', timezone: 'Europe/Vienna' })).body).toMatchObject({ timezone: 'Europe/Vienna', language: 'de' });
    for (const bad of ['fr', 'DE', 'de-DE', '', null, 1, ['de'], { de: true }]) {
      const res = await put({ language: bad });
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(res.body.error.code).toBe('invalid_language');
    }
    // Both are checked before either is written.
    expect((await put({ language: 'xx', timezone: 'UTC' })).body.error.code).toBe('invalid_language');
    expect((await put({ language: 'en', timezone: 'Not/AZone' })).body.error.code).toBe('invalid_timezone');
    expect((await me()).body).toMatchObject({ timezone: 'Europe/Vienna', language: 'de' });
    // Neither is a body without anything to set.
    const empty = await put({});
    expect(empty.status).toBe(400);
    expect(empty.body.error.code).toBe('invalid_body');
    expect((await put({ timezone: 42 })).status).toBe(400);
    // Only a session sets it.
    expect((await world.api('PUT', '/api/me', { token: 'alice', body: { language: 'de' } })).status).toBe(403);
  });

  it('with "ifNone" it is saved only while the account has none, and the answer says the one it has', async () => {
    // None yet: the page's guess is saved.
    expect((await put({ language: 'en', ifNone: true })).body.language).toBe('en');
    // One set: the guess changes nothing, and the answer is the one set.
    expect((await put({ language: 'de', ifNone: true })).body.language).toBe('en');
    expect((await me()).body.language).toBe('en');
    // The person's own choice is saved whatever there is.
    expect((await put({ language: 'de' })).body.language).toBe('de');
    expect((await me()).body.language).toBe('de');
    // Two guesses and a choice, in any order: the choice is what stays.
    const orders: ('guessEn' | 'guessDe' | 'choose')[][] = [
      ['guessEn', 'guessDe', 'choose'],
      ['guessEn', 'choose', 'guessDe'],
      ['choose', 'guessEn', 'guessDe'],
      ['guessDe', 'choose', 'guessEn'],
      ['choose', 'guessDe', 'guessEn'],
      ['guessDe', 'guessEn', 'choose'],
    ];
    for (const [n, order] of orders.entries()) {
      const handle = `ifnone${n}`;
      world.addUser(handle);
      for (const step of order) {
        const res = await put(step === 'choose' ? { language: 'de' } : { language: step === 'guessEn' ? 'en' : 'de', ifNone: true }, handle);
        expect(res.status, `${order.join(' ')}: ${step}`).toBe(200);
      }
      expect((await me(handle)).body.language, order.join(' ')).toBe('de');
    }
    // Only with a language, and only true or false.
    expect((await put({ timezone: 'UTC', ifNone: true })).body.error.code).toBe('invalid_body');
    expect((await put({ language: 'en', ifNone: 'yes' })).body.error.code).toBe('invalid_body');
    expect((await me()).body).toMatchObject({ timezone: null, language: 'de' });
  });

  it('is the person’s while the session acts for a page account', async () => {
    expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'projectx', name: 'Project X' } })).status).toBe(201);
    await put({ language: 'de' });
    const cookie = `board_session=${world.hub.context.server!.accounts.createSession(idFor('alice'))}`;
    const call = async (method: string, url: string, body?: unknown) => {
      const res = await world.request(method, url, { headers: { cookie }, body });
      return (await res.json()) as MeResponse;
    };
    expect(await call('POST', '/api/session/act-as', { handle: 'projectx' })).toMatchObject({ user: { handle: 'projectx' }, kind: 'page', language: 'de' });
    expect(await call('GET', '/api/me')).toMatchObject({ user: { handle: 'projectx' }, language: 'de' });
    // Choosing while acting chooses for the person; the page account has none of its own.
    expect(await call('PUT', '/api/me', { language: 'en' })).toMatchObject({ user: { handle: 'projectx' }, language: 'en' });
    expect((await me()).body.language).toBe('en');
    expect(world.hub.context.server!.accounts.language(idFor('projectx'))).toBeNull();
    expect(await call('DELETE', '/api/session/act-as')).toMatchObject({ user: { handle: 'alice' }, language: 'en' });
  });

  it('accepting an invitation gives the new account the language of its page', async () => {
    const accounts = world.hub.context.server!.accounts;
    const accept = async (body: Record<string, unknown>) => {
      const res = await world.request('POST', `/api/invites/${createInvite(accounts, null)}/accept`, { body: { name: 'New Person', password: PASSWORD, ...body } });
      return { status: res.status, body: (await res.json()) as MeResponse & { error: { code: string } }, cookie: cookiesFrom(res).cookie };
    };
    const german = await accept({ handle: 'greta', language: 'de' });
    expect(german.status).toBe(201);
    expect(german.body.language).toBe('de');
    expect(((await (await world.request('GET', '/api/me', { headers: { cookie: german.cookie } })).json()) as MeResponse).language).toBe('de');
    expect((await accept({ handle: 'edward', language: 'en' })).body.language).toBe('en');
    // Without one, or with null, the account has none yet; the page saves the browser's later.
    expect((await accept({ handle: 'nolang' })).body.language).toBeNull();
    expect((await accept({ handle: 'nulllang', language: null })).body.language).toBeNull();
    // Anything else is refused, and no account is made.
    const bad = await accept({ handle: 'frida', language: 'fr' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('invalid_language');
    expect(accounts.user(idFor('frida'))).toBeNull();
  });
});

describe('local mode', () => {
  it('has no account language: the choice is kept in the browser', async () => {
    const dataDir = await tempDir('hub-local-language-');
    const local = createHub({ ...serverConfig(dataDir), mode: 'local', workspaces: { local: dataDir } });
    try {
      const res = await local.shellApp.request(`${BASE}/api/me`);
      expect(await res.json()).toEqual({ user: { handle: 'local', name: 'local' }, timezone: null, language: null });
      const put = await local.shellApp.request(`${BASE}/api/me`, { method: 'PUT', headers: { origin: BASE, 'content-type': 'application/json' }, body: '{"language":"de"}' });
      expect(put.status).toBe(404);
    } finally {
      await local.close();
    }
  });
});
