// How many codes a server sends, to one address, to one client and to all of them, so that nobody fills
// somebody's mailbox or keeps others from registering; and what it answers while its mail relay is away.

import { afterEach, describe, expect, it } from 'vitest';
import { Browser, codeIn, createMailWorld, type MailWorld, type MailWorldOptions } from '../support/mail-world.ts';
import { invite } from '../support/sign-up.ts';
import { waitFor } from '../support/wait.ts';

const HOUR_MS = 60 * 60_000;
const RESEND_AFTER_MS = 30_000;

let world: MailWorld;
const start = async (options: MailWorldOptions = {}) => {
  world = await createMailWorld(options);
};
afterEach(() => world.close());

let n = 0;
/** An address that no code went to before. */
const fresh = () => `person${++n}@example.org`;
const register = async (browser: Browser, address = fresh()) => browser.api('POST', '/api/codes', { purpose: 'signup', invite: await invite(world), address });
const forgot = (browser: Browser, address = fresh()) => browser.api('POST', '/api/codes', { purpose: 'reset', address });
const again = (browser: Browser) => browser.api('POST', '/api/codes/current/resend');
const refusal = ({ status, body }: { status: number; body: any }) => [status, body.error?.code];

describe('the limits', () => {
  it('a code is sent again after 30 seconds, and three times in all', async () => {
    await start({ at: '2026-06-01T12:00:00Z' });
    const [browser, address] = [world.browser(), fresh()];
    await register(browser, address);
    const soon = await again(browser);
    expect([...refusal(soon), soon.headers.get('retry-after')]).toEqual([429, 'too_soon', '30']);
    await world.pass(29_000);
    expect((await again(browser)).headers.get('retry-after')).toBe('1');
    await world.pass(1000);
    expect((await again(browser)).body).toMatchObject({ sendsLeft: 1 });
    await world.pass(RESEND_AFTER_MS);
    expect((await again(browser)).body).toEqual({ resendAt: null, sendsLeft: 0 });
    await world.pass(RESEND_AFTER_MS);
    expect(refusal(await again(browser))).toEqual([429, 'too_many_codes']);
    expect(await world.mailsTo(address)).toHaveLength(3);
  });

  it('an address gets 5 mails an hour and 10 a day, whatever asks for them and however it is written', async () => {
    await start();
    const address = fresh();
    const full = [429, 'too_many_codes'];
    for (const ask of [register, forgot, register, forgot, register]) expect((await ask(world.browser(), address)).status).toBe(202);
    expect(refusal(await register(world.browser(), address))).toEqual(full);
    expect(refusal(await register(world.browser(), address.toUpperCase()))).toEqual(full);
    expect((await register(world.browser())).status).toBe(202);
    await world.pass(HOUR_MS);
    for (let i = 0; i < 5; i++) expect((await forgot(world.browser(), address)).status).toBe(202);
    await world.pass(HOUR_MS);
    expect(refusal(await register(world.browser(), address))).toEqual(full);
    await world.pass(22 * HOUR_MS);
    expect((await register(world.browser(), address)).status).toBe(202);
  });

  it('one that is sent again counts among them', async () => {
    await start();
    const [browser, address] = [world.browser(), fresh()];
    await register(browser, address);
    for (let i = 0; i < 2; i++) {
      await world.pass(RESEND_AFTER_MS);
      expect((await again(browser)).status).toBe(202);
    }
    for (let i = 0; i < 2; i++) expect((await register(world.browser(), address)).status).toBe(202);
    expect(refusal(await register(world.browser(), address))).toEqual([429, 'too_many_codes']);
  });

  it('a client asks for 10 codes an hour; one with IPv6 is known by its network', async () => {
    await start({ at: '2026-06-01T12:00:00Z' });
    const browser = world.browser();
    for (let i = 0; i < 10; i++) expect((await register(browser)).status).toBe(202);
    const full = await register(browser);
    expect([...refusal(full), full.headers.get('retry-after')]).toEqual([429, 'too_many_attempts', '3600']);
    expect((await register(world.browser())).status).toBe(202);
    for (let i = 1; i <= 10; i++) expect((await register(new Browser(world, `2001:db8:1:2::${i}`))).status).toBe(202);
    expect(refusal(await register(new Browser(world, '2001:db8:1:2:ffff::1')))).toEqual([429, 'too_many_attempts']);
    await world.pass(HOUR_MS);
    expect((await register(browser)).status).toBe(202);
  });

  it('a client types 30 wrong codes in 15 minutes, however many it asked for', async () => {
    await start();
    const browser = world.browser();
    const wrong = () => browser.api('POST', '/api/codes/current/verify', { code: '0000000x' });
    for (let codes = 0; codes < 6; codes++) {
      await register(browser);
      for (let i = 0; i < 5; i++) expect((await wrong()).status).toBe(400);
    }
    await register(browser);
    const blocked = await wrong();
    expect([...refusal(blocked), Number(blocked.headers.get('retry-after')) > 0]).toEqual([429, 'too_many_attempts', true]);
    await world.pass(15 * 60_000);
    await register(browser);
    expect((await wrong()).status).toBe(400);
  });

  it('made-up addresses asked for from one network cannot use up the room for everybody', { timeout: 60_000 }, async () => {
    await start({ env: { MAIL_PER_HOUR: '100000' } });
    // 8 from each /64 of a /48, which is less than one of them may.
    const made = Array.from({ length: 1000 }, (_, i) => ({ browser: new Browser(world, `2001:db8:7:${(i >> 3).toString(16)}::1`), address: `made-up${i}@example.org` }));
    const answers: string[] = [];
    while (made.length > 0) answers.push(...(await Promise.all(made.splice(0, 50).map(async ({ browser, address }) => refusal(await forgot(browser, address)).join(' ')))));
    // A sixty-fourth of the 50,000 addresses it counts.
    expect(Object.fromEntries(['202 ', '429 too_many_codes'].map((kind) => [kind, answers.filter((answer) => answer === kind).length]))).toEqual({ '202 ': 781, '429 too_many_codes': 219 });
    expect((await register(world.browser())).status).toBe(202);
    expect((await register(new Browser(world, '2001:db8:8::1'))).status).toBe(202);
  });

  it('MAIL_PER_HOUR counts every mail that was asked for, also one that goes nowhere; new passwords have a quarter of it', async () => {
    await start({ env: { MAIL_PER_HOUR: '8' } });
    const none = [503, 'mail_unavailable'];
    // For addresses without an account: no mail goes out, and nobody learns it from the count.
    for (let i = 0; i < 2; i++) expect((await forgot(world.browser())).status).toBe(202);
    expect(refusal(await forgot(world.browser()))).toEqual(none);
    await world.settled();
    expect(world.relay.mails).toEqual([]);
    for (let i = 0; i < 6; i++) expect((await register(world.browser())).status).toBe(202);
    expect(refusal(await register(world.browser()))).toEqual(none);
    await world.pass(HOUR_MS);
    expect((await forgot(world.browser())).status).toBe(202);
  });
});

describe('the mail relay', () => {
  it('while it cannot be used, nobody gets a code, whether they have an account or not, until it can be again', async () => {
    await start({ waits: { 'mail-down': 150 } });
    await world.person('known', 'known@example.org');
    world.relay.fail('auth');
    expect((await register(world.browser())).status).toBe(202);
    await world.settled();
    await waitFor(async () => refusal(await register(world.browser()))[0] === 503);
    expect(world.logged('mail.unreachable').at(-1)).toMatch(/535/);
    for (const answer of [await forgot(world.browser(), 'known@example.org'), await forgot(world.browser()), await register(world.browser())]) {
      expect(refusal(answer)).toEqual([503, 'mail_unavailable']);
    }
    world.relay.fail(null);
    await waitFor(async () => (await register(world.browser())).status === 202);
    expect(world.logged('mail.ready')).not.toEqual([]);
  });

  it('is looked at when the server starts', async () => {
    await start();
    world.relay.fail('auth');
    await world.restart();
    await waitFor(async () => refusal(await forgot(world.browser()))[0] === 503);
    expect(world.logged('mail.unreachable')).toEqual([expect.stringMatching(/535/)]);
  });

  it('that lets the server in and refuses its messages is not away', async () => {
    await start();
    world.relay.fail('message-later');
    for (let i = 0; i < 4; i++) expect((await register(world.browser())).status).toBe(202);
    await world.settled();
    expect(world.logged('mail.refused').filter((line) => line.includes('451'))).toHaveLength(4);
    for (const ask of [forgot, register]) expect((await ask(world.browser())).status).toBe(202);
    // Sent again after a while, with the same code.
    const address = fresh();
    await register(world.browser(), address);
    await world.settled();
    world.relay.fail(null);
    await world.pass(10_000);
    await world.round('mail');
    expect((await world.mailsTo(address)).map(codeIn)).toEqual([expect.stringMatching(/^\d{8}$/)]);
  });
});
