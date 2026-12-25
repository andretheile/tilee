// Ways to learn from mail whether an address has an account, to have mail sent to somebody who wants none, or to keep
// others from getting theirs; each tried as an attack. What an invitation can be used for is in
// mail-invitations.test.ts, and the limits themselves are in entry/codes-limits.test.ts.

import { afterEach, describe, expect, it } from 'vitest';
import { HostileRelay, type HostileOptions } from '../support/hostile-relay.ts';
import { Browser, codeIn, createMailWorld, PASSWORD, type MailWorld, type MailWorldOptions } from '../support/mail-world.ts';
import { moment, waitFor } from '../support/wait.ts';
import { closeWorlds } from '../support/world.ts';

afterEach(closeWorlds);

const HOUR_MS = 60 * 60_000;

let world: MailWorld;
let relay: HostileRelay;
const start = async (options: MailWorldOptions = {}) => void (world = await createMailWorld(options));
/** The server with a relay that misbehaves as it is told. */
const startWith = async (options: HostileOptions, more: MailWorldOptions = {}) => {
  relay = await HostileRelay.start(options);
  await start({ through: relay, ...more });
};
const forgot = (browser: Browser, address: string) => browser.api('POST', '/api/codes', { purpose: 'reset', address });
/** The same browser at another address. */
const elsewhere = (browser: Browser, address: string): Browser => {
  const there = new Browser(world, address);
  for (const [name, value] of browser.cookies) there.cookies.set(name, value);
  return there;
};

describe('every spelling of an address is that address', () => {
  const SPELLINGS = ['kim@ｅxample.org', 'kim@example。org', 'kim@exam\u00adple.org', 'KIM@EXAMPLE.ORG'];
  const signIn = async (browser: Browser, login: string, password = 'a wrong password') => (await browser.api('POST', '/api/session', { login, password })).status;

  it('so that another one does not tell whether it has an account', async () => {
    await start();
    await world.person('kim', 'kim@example.org');
    for (const who of ['kim', 'nobody']) {
      for (const spelling of SPELLINGS) {
        const browser = world.browser();
        for (let i = 0; i < 5; i++) expect(await signIn(browser, `${who}@example.org`)).toBe(401);
        expect(await signIn(browser, spelling.replace(/^kim/i, who)), `${who} as ${spelling}`).toBe(429);
      }
    }
  });

  it('and gives nobody more than five tries at a password; the handle has its own five', async () => {
    await start();
    await world.person('kim', 'kim@example.org');
    const browser = world.browser();
    for (const login of [...SPELLINGS, 'kim@example.org']) expect(await signIn(browser, login)).toBe(401);
    expect(await signIn(browser, 'kim@ＥＸＡＭＰＬＥ.org', PASSWORD)).toBe(429);
    expect(await signIn(browser, 'kim', PASSWORD)).toBe(200);
  });
});

describe('the arrival of one’s own mail', () => {
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

  it('says nothing of an address that was asked for just before, with places at the relay free and with none', { timeout: 90_000 }, async () => {
    // A slow relay, 60 ms for each answer: about 0.7 seconds for a mail. An arrival is judged less the time that this
    // thread waited for a processor meanwhile, which a busy machine adds to one round and not to the next.
    await startWith({ latencyMs: 60 }, { env: { MAIL_PER_HOUR: '10000' } });
    const people = Array.from({ length: 6 }, (_, n) => `kim${n}`);
    const others = Array.from({ length: 19 }, (_, n) => `other${n}`);
    const mine = Array.from({ length: 12 }, (_, n) => `mine${n}`);
    for (const handle of [...people, ...others, ...mine]) await world.addUser(handle, handle, { address: `${handle}@example.org` });
    const ask = async (address: string) => expect((await forgot(world.browser(), address)).status).toBe(202);
    const rows: { full: boolean; known: boolean; arrival: number }[] = [];
    for (const full of [false, true]) {
      for (let round = 0; round < 6; round++) {
        const known = round % 2 === 0;
        const own = `${mine.shift()}@example.org`;
        // Each address gets 5 an hour.
        await world.pass(HOUR_MS);
        const asked = moment();
        await ask(known ? `${people.shift()}@example.org` : `nobody${rows.length}@example.org`);
        // The other places are taken by mails to others.
        if (full) await Promise.all(others.map((handle) => ask(`${handle}@example.org`)));
        await ask(own);
        const got = await waitFor(() => relay.received.find(({ to }) => to === own), 10_000);
        rows.push({ full, known, arrival: got.moment.at - asked.at - (got.moment.waited - asked.waited) });
        await world.settled();
      }
    }
    const arrivals = (full: boolean, known?: boolean) => median(rows.filter((row) => row.full === full && (known ?? row.known) === row.known).map(({ arrival }) => arrival));
    for (const full of [false, true]) {
      const [known, unknown] = [arrivals(full, true), arrivals(full, false)];
      // One that waited for another would come a whole mail later: longer than what comes with every place free takes.
      expect(Math.abs(known - unknown), `places ${full ? 'taken' : 'free'}: known ${known.toFixed(0)} ms, unknown ${unknown.toFixed(0)} ms`).toBeLessThan(arrivals(false) / 2);
    }
    // With no place free it did wait, for whichever was asked for first.
    expect(arrivals(true) - arrivals(false)).toBeGreaterThan(300);
  });
});

it('an account has ten codes a day sent for its address', async () => {
  await start();
  await world.person('sam');
  const sam = await world.signedIn('sam');
  const ask = (n: number) => elsewhere(sam, `203.0.113.${n + 1}`).api('POST', '/api/me/address', { address: `sam${n}@example.org`, password: PASSWORD });
  for (let n = 0; n < 10; n++) expect((await ask(n)).status).toBe(202);
  const refused = await ask(10);
  expect([refused.status, refused.body]).toEqual([429, expect.objectContaining({ error: expect.objectContaining({ code: 'too_many_codes' }), limit: 'account' })]);
});

describe('keeping others from their mail', () => {
  it.each<[string, HostileOptions]>([
    ['refuses the sender', { mail: () => '550 5.7.1 Sender address rejected: not owned by user' }],
    ['cannot find the domain of a made-up address', { rcpt: (to) => (to.endsWith('@blackhole.example.org') ? `450 4.1.2 <${to}>: Recipient address rejected: Domain not found` : '250 2.1.5 Ok') }],
  ])('a relay that %s takes mail from nobody else', async (_, options) => {
    await startWith(options, { at: '2026-12-10T12:00:00.000Z' });
    await world.addUser('sink', 'Sink', { address: 'x@blackhole.example.org' });
    await world.settled();
    expect((await forgot(world.browser(), 'x@blackhole.example.org')).status).toBe(202);
    for (const ms of [0, 10_000, 50_000]) {
      await world.pass(ms);
      await world.round('mail');
      await world.settled();
    }
    expect(world.logged('mail.refused')).toHaveLength(3);
    expect([world.logged('mail.down'), world.logged('mail.unreachable')]).toEqual([[], []]);
    expect((await forgot(world.browser(), 'kim@example.org')).status).toBe(202);
  });

  it('tries at a code that ended count for nobody, so that they fill nothing', { timeout: 120_000 }, async () => {
    await start();
    await world.addUser('kim', 'Kim', { address: 'kim@example.org' });
    const attacker = world.browser();
    expect((await forgot(attacker, 'nobody@example.org')).status).toBe(202);
    const tries = (browser: Browser, code = '00000000') => browser.api('POST', '/api/codes/current/verify', { code });
    for (let n = 0; n < 5; n++) expect((await tries(attacker)).status).toBe(400);
    // More networks than the server counts at once, 10,000.
    for (let n = 0; n < 10_001; n += 100) {
      const statuses = await Promise.all(Array.from({ length: 100 }, async (_, i) => (await tries(elsewhere(attacker, `2001:db8:aa:${(n + i).toString(16)}::1`))).status));
      expect(new Set(statuses)).toEqual(new Set([410]));
    }
    // From one client, more than the 30 that it has.
    for (let n = 0; n < 40; n++) expect((await tries(attacker)).status).toBe(410);
    expect((await forgot(attacker, 'nobody2@example.org')).status).toBe(202);
    expect((await tries(attacker)).status).toBe(400);
    const kim = world.browser();
    expect((await forgot(kim, 'kim@example.org')).status).toBe(202);
    expect((await tries(kim, codeIn((await world.mailsTo('kim@example.org'))[0]))).status).toBe(200);
  });
});
