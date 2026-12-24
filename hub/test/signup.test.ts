// Registering with an address: the invitation asks for one while mail is set up, accepting it without
// one answers 409 address_required, the handle check, and POST /api/signup with every answer: one
// transaction that makes the account with its address, the onboarding record, the invitation used up
// and its create job, then the session. Nothing of the person is stored before.

import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { RESEND_AFTER_MS } from '../src/codes.ts';
import type { HandleCheck, MeResponse } from '../src/shared/types.ts';
import { Database } from '../src/sqlite-db.ts';
import { createInvite, idFor, removeTempDirs } from './helpers.ts';
import { codeIn, createMailWorld, PASSWORD, type Browser, type MailWorld, type MailWorldOptions } from './mail-world.ts';
import { createWorld } from './world.ts';

let world: MailWorld;
afterEach(() => world.close());
afterAll(removeTempDirs);

const server = () => world.hub.context.server!;

async function setUp(options: MailWorldOptions = {}): Promise<void> {
  world = await createMailWorld({ ...options, config: { admins: ['ruth'], ...options.config } });
}

/** A browser that proved `address` for an invitation; the invitation's code. */
async function proven(address: string, handle: string | null = null): Promise<{ browser: Browser; invite: string }> {
  const invite = createInvite(server().accounts, handle);
  const browser = world.browser();
  expect((await browser.api('POST', '/api/codes', { purpose: 'signup', invite, address, language: 'de' })).status).toBe(202);
  const code = codeIn((await world.mailsTo(address)).at(-1));
  expect((await browser.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
  return { browser, invite };
}

const signUp = (browser: Browser, body: Record<string, unknown>) => browser.api<MeResponse & { error?: { code: string } }>('POST', '/api/signup', { handle: 'anna', name: 'Anna Berg', password: PASSWORD, ...body });
const rows = (sql: string, ...params: string[]) => {
  const db = new Database(path.join(world.hub.config.dataDir, 'hub.sqlite'));
  try {
    return db.prepare(sql).all(...params);
  } finally {
    db.close();
  }
};

describe('the invitation while mail is set up', () => {
  it('says it asks for an address, and accepting without one is 409 address_required', async () => {
    await setUp();
    const code = createInvite(server().accounts, null);
    expect((await world.browser().api('GET', `/api/invites/${code}`)).body).toEqual({ valid: true, handle: null, address: true });
    const old = await world.browser().api('POST', `/api/invites/${code}/accept`, { handle: 'anna', name: 'Anna', password: PASSWORD });
    expect(old.status).toBe(409);
    expect(old.body.error.code).toBe('address_required');
    // An invitation that does not work is still 404 first.
    expect((await world.browser().api('POST', `/api/invites/${'x'.repeat(43)}/accept`, {})).body.error.code).toBe('invalid_invite');
    expect(rows('SELECT id FROM users WHERE id = ?', idFor('anna'))).toEqual([]);
  });

  it('without mail it asks for none: address false, and accepting makes the account', async () => {
    const plain = await createWorld({ routineTickMs: 0 });
    try {
      const code = createInvite(plain.hub.context.server!.accounts, null);
      expect((await plain.api('GET', `/api/invites/${code}`)).body).toEqual({ valid: true, handle: null, address: false });
      expect((await plain.api('POST', `/api/invites/${code}/accept`, { body: { handle: 'anna', name: 'Anna', password: PASSWORD } })).status).toBe(201);
    } finally {
      await plain.close();
    }
    world = await createMailWorld();
  });
});

describe('POST /api/signup', () => {
  it('makes the account with its address, the first visit, the invitation used up, and signs the browser in', async () => {
    await setUp();
    const { browser } = await proven('Anna.Berg@Example.ORG');
    const res = await signUp(browser, { timezone: 'Europe/Berlin' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ user: { handle: 'anna', name: 'Anna Berg' }, onboarding: 'agent', address: 'Anna.Berg@example.org', language: 'de', timezone: 'Europe/Berlin', admin: false });
    // The code's cookie is gone, the session's is there.
    expect(res.headers.getSetCookie().some((c) => /^board_code=; Max-Age=0/.test(c))).toBe(true);
    expect([...browser.cookies.keys()]).toEqual(['board_session']);
    expect((await browser.api('GET', '/api/me')).body).toMatchObject({ user: { handle: 'anna' }, address: 'Anna.Berg@example.org' });
    expect(rows('SELECT user_id, address, display FROM account_addresses')).toEqual([{ user_id: idFor('anna'), address: 'anna.berg@example.org', display: 'Anna.Berg@example.org' }]);
    expect(rows(`SELECT state FROM onboarding WHERE user_id = '${idFor('anna')}'`)).toEqual([{ state: 'agent' }]);
    expect(rows(`SELECT used_by FROM invites WHERE used_by = '${idFor('anna')}'`)).toHaveLength(1);
    // The challenge ended: the browser has no code any more.
    expect((await browser.api('GET', '/api/codes/current')).status).toBe(404);
    // And signing in works with the address or the handle.
    for (const login of ['anna.berg@example.org', 'ANNA.BERG@example.org', 'anna']) {
      expect((await world.browser().api('POST', '/api/session', { login, password: PASSWORD })).status, login).toBe(200);
    }
  });

  it('nothing is stored before the account is made: not after the code, not after the right code', async () => {
    await setUp();
    const before = rows('SELECT name FROM sqlite_master').length;
    const address = 'noone@example.org';
    const { browser } = await proven(address);
    expect(rows('SELECT * FROM account_addresses')).toEqual([]);
    expect(rows('SELECT id FROM users')).toEqual([]);
    expect(rows('SELECT name FROM sqlite_master').length).toBe(before);
    await browser.api('DELETE', '/api/codes/current');
    expect(rows('SELECT * FROM account_addresses')).toEqual([]);
  });

  it('needs a verified challenge of its own purpose', async () => {
    await setUp();
    const stranger = world.browser();
    expect((await signUp(stranger, {})).body.error?.code).toBe('no_challenge');
    // A code asked for, not typed yet.
    const asked = world.browser();
    await asked.api('POST', '/api/codes', { purpose: 'signup', invite: createInvite(server().accounts, null), address: 'asked@example.org' });
    expect((await signUp(asked, {})).status).toBe(404);
    // A verified reset is not a registration.
    await world.person('rita', 'rita@example.org');
    const reset = world.browser();
    await reset.api('POST', '/api/codes', { purpose: 'reset', address: 'rita@example.org' });
    await reset.api('POST', '/api/codes/current/verify', { code: codeIn((await world.mailsTo('rita@example.org'))[0]) });
    expect((await signUp(reset, {})).body.error?.code).toBe('no_challenge');
  });

  it('refuses the body field by field, before anything is hashed', async () => {
    await setUp();
    const { browser } = await proven('fields@example.org');
    const cases: [Record<string, unknown>, number, string][] = [
      [{ handle: 'Not Valid!' }, 400, 'invalid_handle'],
      [{ handle: 'help' }, 400, 'reserved_handle'],
      [{ handle: 'privacy' }, 400, 'reserved_handle'],
      // The help's German address.
      [{ handle: 'hilfe' }, 400, 'reserved_handle'],
      [{ handle: 'ab' }, 400, 'reserved_handle'],
      [{ name: 'Anna @anna' }, 400, 'invalid_name'],
      [{ name: '' }, 400, 'invalid_name'],
      [{ password: 'short' }, 400, 'invalid_password'],
      [{ timezone: 'Mars/Base' }, 400, 'invalid_timezone'],
      [{ language: 'fr' }, 400, 'invalid_language'],
    ];
    for (const [body, status, code] of cases) {
      const res = await signUp(browser, body);
      expect(res.status, JSON.stringify(body)).toBe(status);
      expect(res.body.error?.code, JSON.stringify(body)).toBe(code);
    }
    expect(rows('SELECT id FROM users')).toEqual([]);
    // Still verified, and it works with a good body.
    expect((await signUp(browser, {})).status).toBe(201);
  });

  it('an invitation with a fixed handle takes only that one; the check of a handle says why one cannot be had', async () => {
    await setUp();
    world.addUser('taken');
    const { browser } = await proven('fixed@example.org', 'carla');
    const check = async (handle: string) => (await browser.api<HandleCheck>('GET', `/api/signup/handle?handle=${encodeURIComponent(handle)}`)).body;
    expect(await check('Carla')).toEqual({ handle: 'carla', available: true, problem: null, message: null });
    expect(await check('taken')).toMatchObject({ handle: 'taken', available: false, problem: 'taken' });
    expect(await check('help')).toMatchObject({ available: false, problem: 'reserved' });
    expect(await check('no way')).toMatchObject({ available: false, problem: 'invalid', message: expect.stringContaining('not a valid handle') });
    expect((await signUp(browser, { handle: 'anna' })).body.error?.code).toBe('handle_mismatch');
    expect((await signUp(browser, { handle: 'carla' })).status).toBe(201);
  });

  it('the handle check needs a verified challenge and allows 60 a minute', async () => {
    await setUp();
    expect((await world.browser().api('GET', '/api/signup/handle?handle=anna')).body.error.code).toBe('no_challenge');
    const { browser } = await proven('checks@example.org');
    for (let i = 0; i < 60; i++) expect((await browser.api('GET', `/api/signup/handle?handle=h${i}xx`)).status).toBe(200);
    const blocked = await browser.api('GET', '/api/signup/handle?handle=more');
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBe('60');
    world.clock.advance(60_000);
    expect((await browser.api('GET', '/api/signup/handle?handle=more')).status).toBe(200);
  });

  it('what changed meanwhile: the handle taken, the address taken, the invitation withdrawn', async () => {
    await setUp();
    // The handle: taken by someone else after the check.
    const first = await proven('first@example.org');
    world.addUser('anna');
    expect((await signUp(first.browser, {})).body.error?.code).toBe('handle_taken');
    // The address: registered meanwhile in another tab, with another invitation.
    const a = await proven('twice@example.org');
    const b = await proven('twice@example.org');
    expect((await signUp(a.browser, { handle: 'tab-one' })).status).toBe(201);
    const second = await signUp(b.browser, { handle: 'tab-two' });
    expect(second.status).toBe(409);
    expect(second.body.error?.code).toBe('address_taken');
    // The invitation: withdrawn after the code.
    const c = await proven('withdrawn@example.org');
    const id = (rows('SELECT id FROM invites WHERE used_at IS NULL ORDER BY created_at DESC LIMIT 1')[0] as { id: string }).id;
    server().accounts.withdrawInvitation(id);
    expect((await signUp(c.browser, { handle: 'withdrawn' })).body.error?.code).toBe('invalid_invite');
    expect(rows(`SELECT id FROM users WHERE id IN ('${idFor('withdrawn')}', '${idFor('tab-two')}')`)).toEqual([]);
  });

  it('registration closed or no place left are refused, and the account is not made', async () => {
    await setUp({ config: { maxWorkspaces: 1 } });
    const { browser } = await proven('full@example.org');
    world.addUser('someone');
    world.tokenFor('someone');
    const full = await signUp(browser, {});
    expect(full.status).toBe(409);
    expect(full.body.error?.code).toBe('no_places_left');
    await world.close();
    world = await createMailWorld({ config: { registration: 'closed' } });
    const invite = createInvite(server().accounts, null);
    const closed = world.browser();
    // Codes for a registration are refused at once while it is closed.
    expect((await closed.api('POST', '/api/codes', { purpose: 'signup', invite, address: 'closed@example.org' })).body.error.code).toBe('registration_closed');
  });

  it('a mail goes only to an address someone typed while holding the invitation', async () => {
    await setUp();
    // Without a valid invitation, nothing is sent anywhere.
    const res = await world.browser().api('POST', '/api/codes', { purpose: 'signup', invite: 'y'.repeat(43), address: 'victim@example.org' });
    expect(res.status).toBe(404);
    await world.settle();
    expect(world.relay.mails).toEqual([]);
    // Sending again goes to the same address as the first, never to another.
    await proven('again@example.org');
    const second = world.browser();
    await second.api('POST', '/api/codes', { purpose: 'signup', invite: createInvite(server().accounts, null), address: 'once@example.org' });
    world.clock.advance(RESEND_AFTER_MS);
    await second.api('POST', '/api/codes/current/resend', { address: 'other@example.org' });
    await world.settle();
    expect(world.relay.mails.map((m) => m.to[0])).toEqual(['again@example.org', 'once@example.org', 'once@example.org']);
  });
});
