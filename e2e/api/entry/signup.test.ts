// Registering with an address: the invitation asks for one while mail is set up, and the sign-up makes
// the account with its address, the first visit and the session, and uses the invitation up. Nothing of
// the person is stored before.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMailWorld, codeIn, PASSWORD, type Browser, type MailWorld, type MailWorldOptions } from '../support/mail-world.ts';
import { accept, codeOf, hasAccount, invite, proven, signUp } from '../support/sign-up.ts';
import type { HandleCheck } from '../support/types.ts';
import { createWorld } from '../support/world.ts';

let world: MailWorld;
const start = async (options: MailWorldOptions = {}) => {
  world = await createMailWorld(options);
};
afterEach(() => world.close());

/** A browser that proved an address for an invitation of its own. */
const invited = async (address: string, handle?: string) => proven(world, address, { code: await invite(world, handle) });
const refusal = ({ status, body }: { status: number; body: { error?: { code: string } } }) => [status, body.error?.code];

describe('an invitation', () => {
  it('asks for an address while mail is set up, and accepting it without one is refused', async () => {
    await start();
    const code = await invite(world);
    expect((await world.api('GET', `/api/invites/${code}`)).body).toEqual({ valid: true, handle: null, address: true });
    expect(refusal(await accept(world, code))).toEqual([409, 'address_required']);
    // One that does not work is refused as that first.
    expect(refusal(await accept(world, 'x'.repeat(43)))).toEqual([404, 'invalid_invite']);
    expect(hasAccount(world, 'anna')).toBe(false);
  });

  it('asks for none without mail, and accepting it makes the account', async () => {
    await start();
    const plain = await createWorld();
    try {
      const code = await invite(plain);
      expect((await plain.api('GET', `/api/invites/${code}`)).body).toEqual({ valid: true, handle: null, address: false });
      expect((await accept(plain, code)).status).toBe(201);
    } finally {
      await plain.close();
    }
  });
});

describe('the sign-up', () => {
  beforeEach(() => start());

  it('makes the account with its address and the first visit, uses the invitation up, and signs the browser in', async () => {
    const code = await invite(world);
    const browser = await proven(world, 'Anna.Berg@Example.ORG', { code, language: 'de' });
    const made = await signUp(browser, { timezone: 'Europe/Berlin' });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ user: { handle: 'anna', name: 'Anna Berg' }, onboarding: 'agent', address: 'Anna.Berg@example.org', language: 'de', timezone: 'Europe/Berlin', admin: false });
    // The code's cookie is gone, the session's is there, and the code with it.
    expect(made.headers.getSetCookie().some((cookie) => /^board_code=; Max-Age=0/.test(cookie))).toBe(true);
    expect([...browser.cookies.keys()]).toEqual(['board_session']);
    expect((await browser.api('GET', '/api/codes/current')).status).toBe(404);
    expect((await browser.api('GET', '/api/me')).body).toMatchObject({ user: { handle: 'anna' }, address: 'Anna.Berg@example.org', onboarding: 'agent' });
    expect((await world.api('GET', `/api/invites/${code}`)).body.valid).toBe(false);
    for (const login of ['anna.berg@example.org', 'ANNA.BERG@example.org', 'anna']) {
      expect((await world.browser().api('POST', '/api/session', { login, password: PASSWORD })).status, login).toBe(200);
    }
  });

  it('nothing is stored before the account is made: not after the code was asked for, not after it was typed', async () => {
    const tables = (world.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(({ name }) => name);
    const kept = () => JSON.stringify(tables.map((table) => world.db.prepare(`SELECT * FROM "${table}"`).all()));
    await invited('noone@example.org');
    expect(kept()).not.toContain('noone');
    expect(world.db.prepare('SELECT count(*) AS n FROM users').get()).toEqual({ n: 0 });
  });

  it('needs an address that was proven for it', async () => {
    expect(refusal(await signUp(world.browser()))).toEqual([404, 'no_challenge']);
    // A code asked for and not typed yet.
    const asked = world.browser();
    await asked.api('POST', '/api/codes', { purpose: 'signup', invite: await invite(world), address: 'asked@example.org' });
    expect((await signUp(asked)).status).toBe(404);
    // A code for a new password is not one for an account.
    await world.person('rita', 'rita@example.org');
    const reset = world.browser();
    await reset.api('POST', '/api/codes', { purpose: 'reset', address: 'rita@example.org' });
    expect((await reset.api('POST', '/api/codes/current/verify', { code: codeIn((await world.mailsTo('rita@example.org'))[0]) })).status).toBe(200);
    expect(refusal(await signUp(reset))).toEqual([404, 'no_challenge']);
  });

  it('refuses the body field by field, and the proven address waits for a good one', async () => {
    const browser = await invited('fields@example.org');
    for (const [body, code] of [
      [{ handle: 'Not Valid!' }, 'invalid_handle'],
      [{ handle: 'help' }, 'reserved_handle'],
      [{ handle: 'privacy' }, 'reserved_handle'],
      // The help's German address.
      [{ handle: 'hilfe' }, 'reserved_handle'],
      [{ handle: 'ab' }, 'reserved_handle'],
      [{ name: 'Anna @anna' }, 'invalid_name'],
      [{ name: '' }, 'invalid_name'],
      [{ password: 'short' }, 'invalid_password'],
      [{ timezone: 'Mars/Base' }, 'invalid_timezone'],
      [{ language: 'fr' }, 'invalid_language'],
    ] as const) {
      expect(refusal(await signUp(browser, body)), JSON.stringify(body)).toEqual([400, code]);
    }
    expect((await signUp(browser)).status).toBe(201);
  });

  it('an invitation for one handle takes only that one', async () => {
    const browser = await invited('fixed@example.org', 'carla');
    expect(refusal(await signUp(browser, { handle: 'anna' }))[1]).toBe('handle_mismatch');
    expect((await signUp(browser, { handle: 'carla' })).status).toBe(201);
  });

  it('the check of a handle says why one cannot be had, to a browser that proved an address, 60 times a minute', async () => {
    const check = (browser: Browser, handle: string) => browser.api<HandleCheck>('GET', `/api/signup/handle?handle=${encodeURIComponent(handle)}`);
    expect(refusal((await check(world.browser(), 'anna')) as never)[1]).toBe('no_challenge');
    await world.addUser('taken');
    const browser = await invited('checks@example.org');
    expect((await check(browser, 'Carla')).body).toEqual({ handle: 'carla', available: true, problem: null, message: null });
    expect((await check(browser, 'taken')).body).toMatchObject({ handle: 'taken', available: false, problem: 'taken' });
    expect((await check(browser, 'help')).body).toMatchObject({ available: false, problem: 'reserved' });
    expect((await check(browser, 'no way')).body).toMatchObject({ available: false, problem: 'invalid', message: expect.stringContaining('not a valid handle') });
    for (let i = 4; i < 60; i++) expect((await check(browser, `h${i}xx`)).status).toBe(200);
    const blocked = await check(browser, 'more');
    expect([blocked.status, blocked.headers.get('retry-after')]).toEqual([429, '60']);
    await world.pass(60_000);
    expect((await check(browser, 'more')).status).toBe(200);
  });
});

describe('what changed since the address was proven', () => {
  it('the handle or the address belongs to somebody by now, or the invitation was withdrawn', async () => {
    await start({ env: { ADMINS: 'ruth' } });
    await world.addUser('ruth');
    const first = await invited('first@example.org');
    await world.addUser('anna');
    expect(refusal(await signUp(first))).toEqual([409, 'handle_taken']);
    // The same address in two tabs, each with an invitation.
    const [one, two] = [await invited('twice@example.org'), await invited('twice@example.org')];
    expect((await signUp(one, { handle: 'tab-one' })).status).toBe(201);
    expect(refusal(await signUp(two, { handle: 'tab-two' }))).toEqual([409, 'address_taken']);
    const { invitation, link } = (await world.api('POST', '/api/admin/invitations', { as: 'ruth', body: {} })).body;
    const third = await proven(world, 'withdrawn@example.org', { code: codeOf(link) });
    expect((await world.api('DELETE', `/api/admin/invitations/${invitation.id}`, { as: 'ruth' })).status).toBe(200);
    expect(refusal(await signUp(third, { handle: 'withdrawn' }))).toEqual([404, 'no_challenge']);
    expect([hasAccount(world, 'tab-two'), hasAccount(world, 'withdrawn')]).toEqual([false, false]);
  });

  it('no place is left', async () => {
    await start({ env: { MAX_WORKSPACES: '1' } });
    const browser = await invited('full@example.org');
    await world.addUser('someone');
    await world.tokenFor('someone');
    expect(refusal(await signUp(browser))).toEqual([409, 'no_places_left']);
    expect(hasAccount(world, 'anna')).toBe(false);
  });

  it('a server that takes nobody any more sends no code for a registration', async () => {
    await start();
    const code = await invite(world);
    await world.restart(undefined, { REGISTRATION: 'closed' });
    expect(refusal(await world.browser().api('POST', '/api/codes', { purpose: 'signup', invite: code, address: 'closed@example.org' }))).toEqual([409, 'registration_closed']);
  });
});

it('a mail goes only to an address that somebody typed while they held an invitation', async () => {
  await start();
  expect((await world.browser().api('POST', '/api/codes', { purpose: 'signup', invite: 'y'.repeat(43), address: 'victim@example.org' })).status).toBe(404);
  await world.settled();
  expect(world.relay.mails).toEqual([]);
  // Sent again, it goes where the first one went, whatever the request names.
  const browser = world.browser();
  await browser.api('POST', '/api/codes', { purpose: 'signup', invite: await invite(world), address: 'once@example.org' });
  await world.pass(30_000);
  expect((await browser.api('POST', '/api/codes/current/resend', { address: 'other@example.org' })).status).toBe(202);
  await world.settled();
  expect(world.relay.mails.map((mail) => mail.to[0])).toEqual(['once@example.org', 'once@example.org']);
});
