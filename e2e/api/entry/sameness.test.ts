// Nobody learns whether an address has an account: on every path that takes one, an address that has an
// account and one that has none get the same answers with the same headers, and after the same time. Only
// who reads the mailbox sees a difference.

import { performance } from 'node:perf_hooks';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { codeIn, createMailWorld, PASSWORD, type Browser, type MailWorld } from '../support/mail-world.ts';
import { invite } from '../support/sign-up.ts';

// Of one length, as the answers that name them say theirs.
const KNOWN = 'known@example.org';
const UNKNOWN = 'other@example.org';
const BOTH = [KNOWN, UNKNOWN];

let world: MailWorld;
beforeEach(async () => {
  world = await createMailWorld({ at: '2026-07-01T10:00:00Z' });
  await world.person('kim', KNOWN);
});
afterEach(() => world.close());

/** An answer as a stranger sees it, without what differs by the address and by chance alone. */
async function seen(browser: Browser, method: string, path: string, body: unknown, address: string): Promise<unknown> {
  const { status, text, headers } = await browser.api(method, path, body);
  const told = [...headers].map(([name, value]) => [name, name === 'set-cookie' ? value.replace(/=[\w-]{43};/, '=<id>;') : value]);
  return { status, text: text.replaceAll(address, '<address>'), told };
}

/** Everything a stranger sees of a code for `address`, from asking for it to five wrong tries. */
async function journey(purpose: 'signup' | 'reset', address: string): Promise<unknown[]> {
  const began = await world.now();
  const browser = world.browser();
  const sees = (method: string, path: string, body?: unknown) => seen(browser, method, path, body, address);
  const steps = [
    await sees('POST', '/api/codes', { purpose, address, ...(purpose === 'signup' ? { invite: await invite(world) } : {}) }),
    await sees('GET', '/api/codes/current'),
    await sees('POST', '/api/codes/current/verify', { code: '12345678' }),
    await sees('POST', '/api/codes/current/resend'),
  ];
  await world.pass(30_000);
  steps.push(await sees('POST', '/api/codes/current/resend'));
  for (let i = 0; i < 5; i++) steps.push(await sees('POST', '/api/codes/current/verify', { code: '87654321' }));
  steps.push(await sees('GET', '/api/codes/current'));
  // The next journey begins at the same moment, so that its times are the same.
  await world.settled();
  await world.setClock(began);
  return steps;
}

describe('the same answers', () => {
  it('to a registration; who has a board gets a mail that says so in place of a code', async () => {
    expect(await journey('signup', KNOWN)).toEqual(await journey('signup', UNKNOWN));
    const [known, unknown] = [await world.mailsTo(KNOWN), await world.mailsTo(UNKNOWN)];
    expect(known.map(({ subject }) => subject)).toEqual(['About your Example invitation', 'About your Example invitation']);
    expect(unknown.map(({ subject }) => subject)).toEqual(Array(2).fill(expect.stringMatching(/^\d{4} \d{4} is your Example code$/)));
    // Nothing of the account is in it, neither handle nor name.
    expect(known[0]!.text).toBe(
      'Someone used a Example invitation to register with this address, which already belongs to an account. If that was you, sign in with this address and your password, or choose "Forgot your password?" on the sign-in page. If it wasn\'t you, you can ignore this e-mail.\n\nThis address doesn\'t receive replies. Questions? Ask the person who invited you to Example.\n',
    );
  });

  it('to a forgotten password; only who has a board gets a code', async () => {
    expect(await journey('reset', KNOWN)).toEqual(await journey('reset', UNKNOWN));
    const known = await world.mailsTo(KNOWN);
    expect(known.map(({ subject }) => subject)).toEqual(Array(2).fill(expect.stringMatching(/^\d{4} \d{4} is your Example code$/)));
    expect(known[0]!.text).toContain('here is the code to set a new password for your Example account:');
    expect(known[0]!.text).toContain("If you didn't ask for it, you can ignore this e-mail. Your password stays as it is.");
    expect(await world.mailsTo(UNKNOWN)).toEqual([]);
  });

  it('to what is typed where no code was sent: it is wrong, also the code that another browser got', async () => {
    const [reset, signup] = [world.browser(), world.browser()];
    await reset.api('POST', '/api/codes', { purpose: 'reset', address: KNOWN });
    const code = codeIn((await world.mailsTo(KNOWN))[0]);
    await signup.api('POST', '/api/codes', { purpose: 'signup', invite: await invite(world), address: KNOWN });
    expect((await signup.api('POST', '/api/codes/current/verify', { code })).body.error.code).toBe('wrong_code');
    expect((await reset.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
  });

  it('at the limits', async () => {
    const statuses = async (address: string) => {
      const all = [];
      for (let i = 0; i < 6; i++) all.push((await world.browser().api('POST', '/api/codes', { purpose: 'reset', address })).status);
      return all;
    };
    expect(await Promise.all(BOTH.map(statuses))).toEqual(Array(2).fill([202, 202, 202, 202, 202, 429]));
  });

  it('to a wrong password, by the address or the handle, and nothing in the counts of failures says whose address it is', async () => {
    const answers: unknown[] = [];
    for (const login of [...BOTH, 'kim', 'nobody']) answers.push(await seen(world.browser(), 'POST', '/api/session', { login, password: 'wrong' }, login));
    expect(answers).toEqual(Array(4).fill(expect.objectContaining({ status: 401 })));
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
    for (const address of BOTH) {
      const browser = world.browser();
      const status = async (login: string, password = 'wrong') => (await browser.api('POST', '/api/session', { login, password })).status;
      for (let i = 0; i < 5; i++) expect(await status(address)).toBe(401);
      expect([address, await status(address), await status('kim'), await status('kim', PASSWORD)]).toEqual([address, 429, 401, 200]);
    }
  });

  it('to a new address for an account: that it is taken learns only who has its code', async () => {
    await world.person('lea');
    const [one, other] = [await world.signedIn('lea'), await world.signedIn('lea')];
    const asks = (browser: Browser, address: string) => seen(browser, 'POST', '/api/me/address', { address, password: PASSWORD }, address);
    expect(await asks(one, KNOWN)).toEqual(await asks(other, UNKNOWN));
    const [taken, free] = [codeIn((await world.mailsTo(KNOWN))[0]), codeIn((await world.mailsTo(UNKNOWN))[0])];
    const verify = async (browser: Browser, code: string) => {
      const { status, body } = await browser.api('POST', '/api/me/address/verify', { code });
      return [status, body.error?.code];
    };
    expect(await verify(one, taken === '00000000' ? '11111111' : '00000000')).toEqual([400, 'wrong_code']);
    expect(await verify(one, taken)).toEqual([409, 'address_taken']);
    expect(await verify(other, free)).toEqual([200, undefined]);
  });
});

describe('the same time', () => {
  /**
   * How many ms `count` requests for each take, which take turns. Of all their times it is the lower quartile: what an
   * answer costs is in each of them, and what other tests do meanwhile on the same machine is less in the shorter ones.
   */
  async function timed(count: number, ...asks: (() => Promise<unknown>)[]): Promise<number[]> {
    const times = asks.map((): number[] => []);
    for (const ask of asks) await ask();
    for (let i = 0; i < count; i++) {
      for (let turn = 0; turn < asks.length; turn++) {
        const who = (i + turn) % asks.length;
        const began = performance.now();
        await asks[who]!();
        times[who]!.push(performance.now() - began);
      }
    }
    return times.map((all) => all.sort((a, b) => a - b)[Math.floor(all.length / 4)]!);
  }
  /** A mail that was sent, a password that was hashed or a relay that was asked in the answer would cost milliseconds. */
  const alike = ([a, b]: number[], within: number) => expect(Math.abs(a! - b!), `${a!.toFixed(2)} ms and ${b!.toFixed(2)} ms`).toBeLessThan(Math.max(within, 0.5 * Math.min(a!, b!)));

  it('for a code that is asked for', async () => {
    for (let i = 0; i < 8; i++) await world.person(`timed${i}`, `timed${i}@example.org`);
    let n = 0;
    const ask = (name: string) => () => world.browser().api('POST', '/api/codes', { purpose: 'reset', address: `${name}${(n++ >> 1) % 8}@example.org` });
    alike(await timed(24, ask('timed'), ask('nobody')), 1.5);
  });

  it('for a wrong code, where one was sent and where none was', async () => {
    const browsers = BOTH.map(() => world.browser());
    for (const [i, address] of BOTH.entries()) await browsers[i]!.api('POST', '/api/codes', { purpose: 'reset', address });
    await world.settled();
    alike(await timed(12, ...browsers.map((browser) => () => browser.api('POST', '/api/codes/current/verify', { code: '1' }))), 1.5);
  });

  it('for a wrong password, which is checked for everybody', async () => {
    let n = 0;
    // Many, because the hashing itself takes longer or shorter by half where other tests run beside it.
    alike(await timed(40, ...BOTH.map((login) => () => world.browser().api('POST', '/api/session', { login, password: `wrong ${n++}` }))), 0);
  });
});
