// Nobody learns whether an address has an account: on every path that
// takes an address, an address that has an account and one that has not get the same answer, the same
// mail-or-no-mail seen from outside, and the same time. These are the tests that would catch a
// difference: in what the answer says, its headers and cookie, what follows from it (the code's
// state, sending again, wrong tries), whether the hub looks at accounts before it answers, and how
// long the answer takes.

import { performance } from 'node:perf_hooks';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RESEND_AFTER_MS } from '../src/codes.ts';
import { createInvite, removeTempDirs } from './helpers.ts';
import { codeIn, createMailWorld, PASSWORD, type Browser, type MailWorld } from './mail-world.ts';

let world: MailWorld;
const KNOWN = 'known@example.org';
const UNKNOWN = 'unknown@example.org';

beforeEach(async () => {
  world = await createMailWorld();
  await world.person('kim', KNOWN);
});
afterEach(() => world.close());
afterAll(removeTempDirs);

const server = () => world.hub.context.server!;

/** An answer with what differs only by the address taken out: status, body, headers, cookie attributes. */
async function seen(browser: Browser, method: string, url: string, body: unknown, address: string): Promise<unknown> {
  const res = await browser.request(method, url, body);
  const text = (await res.text()).split(address).join('<address>');
  const headers = [...res.headers.entries()]
    .filter(([name]) => name !== 'date')
    .map(([name, value]) => [name, name === 'set-cookie' ? value.replace(/=[A-Za-z0-9_-]{43};/, '=<id>;') : value]);
  return { status: res.status, body: text, headers };
}

/** Everything a stranger sees of a code for `address`, from asking for it to five wrong tries. */
async function journey(purpose: 'signup' | 'reset', address: string): Promise<unknown[]> {
  const began = world.clock.now;
  const browser = world.browser();
  const invite = createInvite(server().accounts, null);
  const steps: unknown[] = [];
  steps.push(await seen(browser, 'POST', '/api/codes', { purpose, address, ...(purpose === 'signup' ? { invite } : {}) }, address));
  steps.push(await seen(browser, 'GET', '/api/codes/current', undefined, address));
  steps.push(await seen(browser, 'POST', '/api/codes/current/verify', { code: '12345678' }, address));
  steps.push(await seen(browser, 'POST', '/api/codes/current/resend', undefined, address));
  world.clock.advance(RESEND_AFTER_MS);
  steps.push(await seen(browser, 'POST', '/api/codes/current/resend', undefined, address));
  for (let i = 0; i < 5; i++) steps.push(await seen(browser, 'POST', '/api/codes/current/verify', { code: '87654321' }, address));
  steps.push(await seen(browser, 'GET', '/api/codes/current', undefined, address));
  // Everything queued goes out; the next journey starts at the same moment, so that its times match.
  await world.settle();
  world.clock.now = began;
  return steps;
}

describe('the same answers', () => {
  it('registering: every step looks the same; the address that has a board gets a mail saying so instead of a code', async () => {
    const known = await journey('signup', KNOWN);
    const unknown = await journey('signup', UNKNOWN);
    expect(known).toEqual(unknown);
    // Mail or no mail, the same seen from outside: one mail each, and one more sent again.
    const toKnown = await world.mailsTo(KNOWN);
    const toUnknown = await world.mailsTo(UNKNOWN);
    expect(toKnown).toHaveLength(2);
    expect(toUnknown).toHaveLength(2);
    expect(toKnown.map((m) => m.subject)).toEqual(['About your Example invitation', 'About your Example invitation']);
    expect(toKnown[0]!.text).toBe(
      'Someone used a Example invitation to register with this address, which already belongs to a board. If that was you, sign in with this address and your password, or choose "Forgot your password?" on the sign-in page. If it wasn\'t you, you can ignore this e-mail.\n\nThis address doesn\'t receive replies. Questions? Ask the person who invited you to Example.\n',
    );
    // Nothing of the account is in it: not its handle, not its name.
    expect(toKnown[0]!.text).not.toMatch(/kim/i);
    expect(toUnknown[0]!.subject).toMatch(/^\d{4} \d{4} is your Example code$/);
  });

  it('a forgotten password: every step looks the same; only the address that has a board gets a code', async () => {
    const known = await journey('reset', KNOWN);
    const unknown = await journey('reset', UNKNOWN);
    expect(known).toEqual(unknown);
    const toKnown = await world.mailsTo(KNOWN);
    expect(toKnown.map((m) => m.subject)).toEqual([expect.stringMatching(/^\d{4} \d{4} is your Example code$/), expect.stringMatching(/is your Example code$/)]);
    expect(toKnown[0]!.text).toContain('here is the code to set a new password for your Example board:');
    expect(toKnown[0]!.text).toContain("If you didn't ask for it, you can ignore this e-mail. Your password stays as it is.");
    expect(await world.mailsTo(UNKNOWN)).toEqual([]);
  });

  it('an address of a board that has no code is wrong whatever is typed, also the code another browser got', async () => {
    // A reset for KNOWN in one browser gets a real code; a registration for KNOWN in another has none.
    const reset = world.browser();
    await reset.api('POST', '/api/codes', { purpose: 'reset', address: KNOWN });
    const code = codeIn((await world.mailsTo(KNOWN))[0]);
    const signup = world.browser();
    await signup.api('POST', '/api/codes', { purpose: 'signup', invite: createInvite(server().accounts, null), address: KNOWN });
    expect((await signup.api('POST', '/api/codes/current/verify', { code })).body.error.code).toBe('wrong_code');
    expect((await reset.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
  });

  it('the limits count every address alike', async () => {
    for (const address of [KNOWN, UNKNOWN]) {
      for (let i = 0; i < 5; i++) expect((await world.browser().api('POST', '/api/codes', { purpose: 'reset', address })).status).toBe(202);
      const res = await world.browser().api('POST', '/api/codes', { purpose: 'reset', address });
      expect(res.status).toBe(429);
      expect(res.body.error.code).toBe('too_many_codes');
    }
  });

  it('signing in: a wrong password and an address that names no account give the same 401', async () => {
    const answers = [];
    for (const login of [KNOWN, UNKNOWN, 'kim', 'nobody']) {
      const res = await world.browser().request('POST', '/api/session', { login, password: 'not the password' });
      answers.push({ status: res.status, body: await res.text(), cookies: res.headers.getSetCookie() });
    }
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(answers[0]).toMatchObject({ status: 401, cookies: [] });
  });

  it('the count of failed sign-ins says nothing about which handle an address belongs to', async () => {
    // Five failures with kim's address, then kim's handle; and the same with an address of nobody.
    const statuses = async (address: string) => {
      const browser = world.browser();
      const seenStatuses: number[] = [];
      for (let i = 0; i < 5; i++) seenStatuses.push((await browser.request('POST', '/api/session', { login: address, password: 'wrong' })).status);
      seenStatuses.push((await browser.request('POST', '/api/session', { login: address, password: 'wrong' })).status);
      seenStatuses.push((await browser.request('POST', '/api/session', { login: 'kim', password: 'wrong' })).status);
      seenStatuses.push((await browser.request('POST', '/api/session', { login: 'kim', password: PASSWORD })).status);
      return seenStatuses;
    };
    const withKims = await statuses(KNOWN);
    const withNobodys = await statuses(UNKNOWN);
    expect(withKims).toEqual([401, 401, 401, 401, 401, 429, 401, 200]);
    expect(withNobodys).toEqual(withKims);
  });

  it('a new address for an account: the same 202 for an address of another board, which learns of it only after the right code', async () => {
    await world.person('lea');
    const browser = await world.signedIn('lea');
    const free = 'free@example.org';
    const a = await seen(browser, 'POST', '/api/me/address', { address: KNOWN, password: PASSWORD }, KNOWN);
    const other = await world.signedIn('lea');
    const b = await seen(other, 'POST', '/api/me/address', { address: free, password: PASSWORD }, free);
    expect(a).toEqual(b);
    // Both mailboxes get the code: whoever reads that mailbox may confirm it.
    const takenCode = codeIn((await world.mailsTo(KNOWN))[0]);
    const freeCode = codeIn((await world.mailsTo(free))[0]);
    expect((await browser.api('POST', '/api/me/address/verify', { code: '00000000' === takenCode ? '11111111' : '00000000' })).body.error.code).toBe('wrong_code');
    const taken = await browser.api('POST', '/api/me/address/verify', { code: takenCode });
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe('address_taken');
    expect((await other.api('POST', '/api/me/address/verify', { code: freeCode })).body).toEqual({ address: free });
  });
});

describe('no account is looked at before the answer', () => {
  it('POST /api/codes answers before the hub looks the address up, for both purposes', async () => {
    const accounts = server().accounts;
    const lookups: string[] = [];
    const real = accounts.userByAddress.bind(accounts);
    accounts.userByAddress = (lookup: string) => {
      lookups.push(lookup);
      return real(lookup);
    };
    for (const purpose of ['signup', 'reset'] as const) {
      for (const address of [KNOWN, UNKNOWN]) {
        lookups.length = 0;
        const res = await world.browser().api('POST', '/api/codes', { purpose, address, ...(purpose === 'signup' ? { invite: createInvite(accounts, null) } : {}) });
        expect(res.status).toBe(202);
        // The answer is there, and nothing was looked up yet.
        expect(lookups, `${purpose} ${address}`).toEqual([]);
        await world.settle();
        expect(lookups).toEqual([address]);
      }
    }
  });
});

/** The median of `samples`. */
function median(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

/** Times `count` requests of each kind, taking turns, and returns the two medians in milliseconds. */
async function timed(count: number, known: () => Promise<unknown>, unknown: () => Promise<unknown>): Promise<[number, number]> {
  const a: number[] = [];
  const b: number[] = [];
  // Warm up both ways first.
  await known();
  await unknown();
  for (let i = 0; i < count; i++) {
    for (const [run, samples] of i % 2 ? ([[unknown, b], [known, a]] as const) : ([[known, a], [unknown, b]] as const)) {
      const begin = performance.now();
      await run();
      samples.push(performance.now() - begin);
    }
  }
  return [median(a), median(b)];
}

describe('the same time', () => {
  it('asking for a code takes as long for an address that has a board as for one that has not', async () => {
    const knowns: string[] = [];
    for (let i = 0; i < 8; i++) {
      const address = `timed${i}@example.org`;
      await world.person(`timed${i}`, address);
      knowns.push(address);
    }
    let i = 0;
    let j = 0;
    const [known, unknown] = await timed(
      24,
      () => world.browser().api('POST', '/api/codes', { purpose: 'reset', address: knowns[i++ % 8] }),
      () => world.browser().api('POST', '/api/codes', { purpose: 'reset', address: `nobody${j++ % 8}@example.org` }),
    );
    await world.settle();
    // A lookup in the answer would cost microseconds; a mail sent in it, a password hashed or a
    // relay asked would cost milliseconds. The medians stay within a millisecond and a half.
    expect(Math.abs(known - unknown), `known ${known.toFixed(2)} ms, unknown ${unknown.toFixed(2)} ms`).toBeLessThan(Math.max(1.5, 0.5 * Math.min(known, unknown)));
  });

  it('a wrong code takes as long for a challenge that has a code as for one that has none', async () => {
    const withCode = world.browser();
    await withCode.api('POST', '/api/codes', { purpose: 'reset', address: KNOWN });
    const without = world.browser();
    await without.api('POST', '/api/codes', { purpose: 'reset', address: UNKNOWN });
    await world.settle();
    // Each try is refused as wrong; the per-client limit of 30 tries is per browser here.
    const tryOnce = async (browser: Browser) => {
      const res = await browser.api('POST', '/api/codes/current/verify', { code: '1' });
      if (res.status !== 400 && res.status !== 410) throw new Error(String(res.status));
    };
    const [a, b] = await timed(12, () => tryOnce(withCode), () => tryOnce(without));
    expect(Math.abs(a - b), `with ${a.toFixed(2)} ms, without ${b.toFixed(2)} ms`).toBeLessThan(Math.max(1.5, 0.5 * Math.min(a, b)));
  });

  it('a wrong sign-in takes as long with an address that has a board as with one that has none', async () => {
    let n = 0;
    const attempt = (login: string) => world.browser().request('POST', '/api/session', { login, password: `wrong ${n++}` });
    const [known, unknown] = await timed(9, () => attempt(KNOWN), () => attempt(UNKNOWN));
    // Both check a password with scrypt (some tens of milliseconds). A path that skipped it for an
    // unknown address would take a few per cent of the other; scrypt shares its threads with every
    // other test file that runs at the same time, so the bound is half, not a fraction of noise.
    expect(Math.abs(known - unknown) / Math.max(known, unknown), `known ${known.toFixed(1)} ms, unknown ${unknown.toFixed(1)} ms`).toBeLessThan(0.5);
  });
});
