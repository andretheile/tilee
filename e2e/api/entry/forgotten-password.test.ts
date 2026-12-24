// The way back in with nothing but one's mail: a code, a new password, and the address that both go to.

import { afterEach, expect, test } from 'vitest';
import { codeIn, createMailWorld, PASSWORD, type Browser, type MailWorld } from '../support/mail-world.ts';
import { closeWorlds } from '../support/world.ts';

afterEach(closeWorlds);

const NEW = 'a brand new password';
const signIn = (browser: Browser, login: string, password: string) => browser.api('POST', '/api/session', { login, password });
const status = async (browser: Browser) => (await browser.api('GET', '/api/me')).status;

/** Asks for a code to `address` in a new browser, and types the one that arrived. */
async function proven(world: MailWorld, address: string): Promise<Browser> {
  const browser = world.browser();
  expect((await browser.api('POST', '/api/codes', { purpose: 'reset', address })).status).toBe(202);
  const typed = await browser.api('POST', '/api/codes/current/verify', { code: codeIn((await world.mailsTo(address)).at(-1)) });
  expect(typed.status).toBe(200);
  return browser;
}

test('a person who forgot their password sets another one with a code by mail, and nobody else stays signed in', async () => {
  const world = await createMailWorld();
  await world.person('anna', 'anna@example.org');
  const elsewhere = await world.signedIn('anna');
  const browser = await proven(world, 'anna@example.org');
  expect((await browser.api('POST', '/api/password-reset', { password: 'too short' })).body.error.code).toBe('invalid_password');
  const done = await browser.api('POST', '/api/password-reset', { password: NEW });
  expect(done.body).toMatchObject({ user: { handle: 'anna' }, address: 'anna@example.org' });
  expect([await status(browser), await status(elsewhere)]).toEqual([200, 401]);
  expect((await signIn(world.browser(), 'anna', PASSWORD)).status).toBe(401);
  expect((await signIn(world.browser(), 'anna@example.org', NEW)).status).toBe(200);
  // The person hears of it, and the code was for this once.
  expect((await world.mailsTo('anna@example.org')).at(-1)?.subject).toBe('Your Example password was changed');
  expect((await browser.api('POST', '/api/password-reset', { password: PASSWORD })).body.error.code).toBe('no_challenge');
});

test('whoever asks for a code is not told whether the address has an account', async () => {
  const world = await createMailWorld({ at: '2026-07-01T10:00:00Z' });
  await world.person('anna', 'anna@example.org');
  const seen = async (address: string) => {
    const browser = world.browser();
    const answers = [await browser.api('POST', '/api/codes', { purpose: 'reset', address })];
    answers.push(await browser.api('GET', '/api/codes/current'));
    for (let i = 0; i < 6; i++) answers.push(await browser.api('POST', '/api/codes/current/verify', { code: 'no code' }));
    return answers.map(({ status, text }) => [status, text.replaceAll(address, '')]);
  };
  const answers = await seen('anna@example.org');
  expect(answers.map(([status]) => status)).toEqual([202, 200, 400, 400, 400, 400, 400, 410]);
  expect(await seen('nobody@example.org')).toEqual(answers);
  expect(await world.mailsTo('anna@example.org')).toHaveLength(1);
  expect(await world.mailsTo('nobody@example.org')).toEqual([]);
});

test('a person gives the account another address, with their password and a code to the new one', async () => {
  const world = await createMailWorld();
  await world.person('anna', 'anna@example.org');
  const browser = await world.signedIn('anna');
  const asked = (address: string, password = PASSWORD) => browser.api('POST', '/api/me/address', { address, password });
  expect((await asked('anita@example.com', 'not the password')).body.error.code).toBe('bad_credentials');
  expect((await asked('anita@example.com')).status).toBe(202);
  const code = codeIn((await world.mailsTo('anita@example.com'))[0]);
  // It is of no use in another session of the same person.
  expect((await (await world.signedIn('anna')).api('POST', '/api/me/address/verify', { code })).body.error.code).toBe('no_challenge');
  expect((await browser.api('POST', '/api/me/address/verify', { code })).body).toEqual({ address: 'anita@example.com' });
  expect((await signIn(world.browser(), 'anna@example.org', PASSWORD)).status).toBe(401);
  expect((await signIn(world.browser(), 'anita@example.com', PASSWORD)).status).toBe(200);
  // The earlier address hears of it, and not which the new one is.
  const [told] = await world.mailsTo('anna@example.org');
  expect(told?.text).toContain('was changed to a•••@example.com.');
  expect(told?.text).not.toContain('anita');
});
