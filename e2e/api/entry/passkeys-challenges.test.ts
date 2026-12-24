// The challenges of passkeys: each is good once, for five minutes, for the browser that asked and for what
// it asked; and how many tries there are, counted apart from the password's.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PASSWORD, type Browser } from '../support/mail-world.ts';
import { createPasskeyWorld, NOT_SIGNED_IN, said, type PasskeyWorld } from '../support/passkey-world.ts';
import { makeKey, type SoftAuthenticator } from '../support/soft-authenticator.ts';

const FIVE_MINUTES = 5 * 60_000;

let world: PasskeyWorld;
let anna: { browser: Browser; device: SoftAuthenticator };
beforeEach(async () => {
  world = await createPasskeyWorld();
  anna = await world.owner('anna');
  await world.adds(anna.browser, anna.device);
});
afterEach(() => world.close());

const asks = async (browser: Browser) => (await browser.api('POST', '/api/signin/passkey/options')).body;
const answers = (browser: Browser, response: unknown, headers?: Record<string, string>) => browser.api('POST', '/api/signin/passkey', { response }, headers);
/** The second step of adding one; its status and why not. */
const finishes = async (browser: Browser, options: Record<string, unknown>) => {
  const { status, body } = await browser.api('POST', '/api/passkeys', { name: 'x', response: anna.device.register(options) });
  return [status, body.error?.code];
};
const NO_CHALLENGE = [404, 'no_challenge'];

describe('a challenge to sign in', () => {
  it('is good once, also when two answers come at the same time', async () => {
    const visitor = world.browser();
    const response = anna.device.signIn((await asks(visitor)).options);
    const cookie = visitor.cookieHeader;
    const both = await Promise.all([visitor, world.browser()].map((browser) => answers(browser, response, { cookie })));
    expect(both.map(({ status }) => status).sort()).toEqual([200, 401]);
    expect(said(await answers(world.browser(), response, { cookie }))).toEqual(NOT_SIGNED_IN);
  });

  it('is good for five minutes, and across a restart', async () => {
    const [late, early] = [world.browser(), world.browser()];
    const inTime = anna.device.signIn((await asks(early)).options);
    const tooLate = anna.device.signIn((await asks(late)).options);
    const cookies = [early.cookieHeader, late.cookieHeader];
    await world.pass(FIVE_MINUTES - 10_000);
    await world.restart();
    expect((await answers(world.browser(), inTime, { cookie: cookies[0]! })).status).toBe(200);
    await world.pass(11_000);
    expect(said(await answers(world.browser(), tooLate, { cookie: cookies[1]! }))).toEqual(NOT_SIGNED_IN);
  });

  it('is the browser’s that asked, as the server made it', async () => {
    const visitor = world.browser();
    const { options } = await asks(visitor);
    expect(said(await answers(world.browser(), anna.device.signIn(options)))).toEqual(NOT_SIGNED_IN);
    // The cookie says the challenge and its end; none of it can be changed, nor one of its own be made.
    const [scheme, end, challenge, seal] = visitor.cookies.get('board_passkey')!.split('.');
    const other = 'c'.repeat(43);
    for (const [cookie, asked] of [
      [`${scheme}.${end}.${other}.${seal}`, other],
      [`${scheme}.${Number(end) + 3600}.${challenge}.${seal}`, challenge],
      [`hs512.${end}.${challenge}.${seal}`, challenge],
      [`${scheme}.${end}.${other}.${other}`, other],
      [other, other],
      ['', other],
    ]) {
      expect([cookie, said(await answers(world.browser(), anna.device.signIn({ ...options, challenge: asked }), { cookie: `board_passkey=${cookie}` }))]).toEqual([cookie, NOT_SIGNED_IN]);
    }
    expect((await answers(visitor, anna.device.signIn(options))).status).toBe(200);
  });

  it('is the same for two tabs, until less than a minute is left', async () => {
    const browser = world.browser();
    const [one, two] = [await asks(browser), await asks(browser)];
    expect([two.options.challenge, two.expiresAt]).toEqual([one.options.challenge, one.expiresAt]);
    await world.pass(FIVE_MINUTES - 50_000);
    const renewed = await asks(browser);
    expect(renewed.options.challenge).not.toBe(one.options.challenge);
    expect((await answers(browser, anna.device.signIn(renewed.options))).status).toBe(200);
  });

  it('is there for everybody, however many are asked for', async () => {
    const visitor = world.browser();
    const waiting = await asks(visitor);
    // Asking costs the server nothing, so nobody is refused, from one address or from many.
    for (let i = 0; i < 10; i++) {
      const statuses = await Promise.all(Array.from({ length: 50 }, (_, one) => world.request('POST', '/api/signin/passkey/options', { from: `2001:db8:0:${i}::${one % 2 ? 1 : one}` })));
      expect(new Set(statuses.map(({ status }) => status))).toEqual(new Set([200]));
    }
    expect((await answers(visitor, anna.device.signIn(waiting.options))).status).toBe(200);
  });
});

describe('a challenge to add one', () => {
  it('is good for five minutes, and not after a restart', async () => {
    const first = (await world.startsAdding(anna.browser)).body.options;
    await world.pass(FIVE_MINUTES + 1);
    expect(await finishes(anna.browser, first)).toEqual(NO_CHALLENGE);
    const second = (await world.startsAdding(anna.browser)).body.options;
    await world.restart();
    expect(await finishes(anna.browser, second)).toEqual(NO_CHALLENGE);
  });

  it('is the session’s that asked, of which each has one at a time', async () => {
    const [first, second] = [(await world.startsAdding(anna.browser)).body.options, (await world.startsAdding(anna.browser)).body.options];
    expect(await finishes(await world.signedIn('anna'), second)).toEqual(NO_CHALLENGE);
    // The second ended the first, and a try with the first ends the second.
    expect((await finishes(anna.browser, first))[0]).toBe(400);
    expect(await finishes(anna.browser, second)).toEqual(NO_CHALLENGE);
    expect((await world.adds(anna.browser, anna.device)).status).toBe(201);
  });

  it('signs nobody in, and one to sign in adds nothing', async () => {
    expect(await finishes(anna.browser, (await asks(anna.browser)).options)).toEqual(NO_CHALLENGE);
    const { options } = (await world.startsAdding(anna.browser)).body;
    expect(said(await answers(anna.browser, anna.device.signIn(options)))).toEqual(NOT_SIGNED_IN);
  });

  it('is not used up by somebody else who asks for many', async () => {
    const mallory = await world.owner('mallory');
    const { options } = (await world.startsAdding(anna.browser)).body;
    // Each asks for the password, whose limits hold: 30 from one address.
    const statuses: number[] = [];
    for (let i = 0; i < 32; i++) statuses.push((await world.startsAdding(mallory.browser)).status);
    expect([statuses[0], statuses.at(-1)]).toEqual([200, 429]);
    expect((await finishes(anna.browser, options))[0]).toBe(201);
  });
});

describe('the tries', () => {
  const password = (from: Browser, word = PASSWORD) => from.api('POST', '/api/session', { login: 'anna', password: word });

  it('are 30 from one address in a quarter of an hour, counted apart from the password’s', async () => {
    const [office, home] = [world.browser(), world.browser()];
    for (let i = 0; i < 30; i++) expect((await world.signsIn(anna.device, {}, { browser: office })).status).toBe(200);
    const refused = await world.signsIn(anna.device, {}, { browser: office });
    expect([refused.status, refused.body.error.code, Number(refused.headers.get('retry-after')) > 0]).toEqual([429, 'too_many_attempts', true]);
    expect((await password(office)).status).toBe(200);

    for (let i = 0; i < 30; i++) await home.api('POST', '/api/session', { login: 'nobody', password: 'wrong' });
    expect((await password(home)).status).toBe(429);
    expect((await world.signsIn(anna.device, {}, { browser: home })).status).toBe(200);
  });

  it('are 5 wrong ones for one passkey from one address', async () => {
    const office = world.browser();
    for (let i = 0; i < 5; i++) expect(said(await world.signsIn(anna.device, { signWith: makeKey() }, { browser: office }))).toEqual(NOT_SIGNED_IN);
    expect((await world.signsIn(anna.device, {}, { browser: office })).status).toBe(429);
    expect((await world.signsIn(anna.device)).status).toBe(200);
  });

  it('of one passkey are not used up by answers that nobody asked for', async () => {
    const office = world.browser();
    const id = anna.device.credentials[0]!.id.toString('base64url');
    const junk = { id, rawId: id, type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: 'e30', authenticatorData: 'AA', signature: 'AA' } };
    for (let i = 0; i < 10; i++) expect(said(await answers(office, junk))).toEqual(NOT_SIGNED_IN);
    expect((await world.signsIn(anna.device, {}, { browser: office })).status).toBe(200);
  });

  it('are checked a few at once; the others hear at once that the server is busy', async () => {
    const visitors = await Promise.all(
      Array.from({ length: 24 }, async () => {
        const browser = world.browser();
        return { browser, response: anna.device.signIn((await asks(browser)).options) };
      }),
    );
    const all = await Promise.all(visitors.map(({ browser, response }) => answers(browser, response)));
    const kinds = all.map(({ status, body }) => (status === 200 ? 'in' : `${status} ${body.error.code}`));
    expect(kinds.filter((kind) => kind === 'in').length).toBeGreaterThanOrEqual(4);
    expect(new Set([...kinds, 'in', '429 busy'])).toEqual(new Set(['in', '429 busy']));
    expect((await world.signsIn(anna.device)).status).toBe(200);
  });
});
