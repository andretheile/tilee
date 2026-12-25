// Codes that prove an address: the paths without a session with every answer, the code (8 digits,
// 10 minutes, 5 tries, bound to its browser by the cookie, the same code sent again), every limit and
// time with the tests' clock, mail being down, a restart, and the rule of the log. The sameness of addresses with and without an account is in sameness.test.ts.

import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { parseAddress } from '../src/addresses.ts';
import { CHALLENGE_TTL_MS, CODE_TTL_MS, MAX_CHALLENGES, RESEND_AFTER_MS } from '../src/codes.ts';
import { addressKey } from '../src/proxies.ts';
import type { CodeCurrent, CodeStarted } from '../src/shared/types.ts';
import { createInvite, removeTempDirs, waitFor } from './helpers.ts';
import { Browser, codeIn, createMailWorld, type MailWorld, type MailWorldOptions } from './mail-world.ts';
import { createWorld } from './world.ts';

let world: MailWorld;
let invite: string;
let n = 0;
/** An address no other test uses, so that the limits per address start at nothing. */
const fresh = (local = 'person') => `${local}${++n}@example.org`;

async function setUp(options: MailWorldOptions = {}): Promise<void> {
  world = await createMailWorld(options);
  invite = newInvite();
}
const newInvite = () => createInvite(world.hub.context.server!.accounts, null);
const server = () => world.hub.context.server!;

afterEach(async () => {
  await world?.close();
});
afterAll(removeTempDirs);

/** A code asked for; a registration gets an invitation of its own unless `extra` names one, so that the limits per invitation stay out of the way. */
const start = (browser: Browser, address: string, purpose: 'signup' | 'reset' = 'signup', extra: Record<string, unknown> = {}) =>
  browser.api<CodeStarted & { error?: { code: string } }>('POST', '/api/codes', { purpose, address, ...(purpose === 'signup' ? { invite: newInvite() } : {}), ...extra });
const verify = (browser: Browser, code: string) => browser.api('POST', '/api/codes/current/verify', { code });

describe('POST /api/codes', () => {
  it('answers 202 with the address and the times, sets the cookie, and queues the code mail', async () => {
    await setUp();
    const browser = world.browser();
    const address = fresh('Anna.Berg');
    const res = await start(browser, `  ${address}  `);
    expect(res.status).toBe(202);
    expect(res.body).toEqual({
      purpose: 'signup',
      address,
      expiresAt: new Date(world.clock.now + CODE_TTL_MS).toISOString(),
      resendAt: new Date(world.clock.now + RESEND_AFTER_MS).toISOString(),
      sendsLeft: 2,
    });
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith('board_code='))!;
    expect(cookie).toMatch(/^board_code=[A-Za-z0-9_-]{43}; Max-Age=3600; Path=\/; HttpOnly; SameSite=Strict$/);
    const [mail] = await world.mailsTo(address);
    expect(mail!.subject).toMatch(/^\d{4} \d{4} is your Example code$/);
    expect(mail!.headers.from).toBe('Example <no-reply@example.org>');
    expect(mail!.text).toBe(
      [
        'Hello,',
        '',
        'here is the code to confirm your e-mail address for Example:',
        '',
        `    ${codeIn(mail).slice(0, 4)} ${codeIn(mail).slice(4)}`,
        '',
        'Enter it on the page where you asked for it. It works for 10 minutes.',
        '',
        "If you didn't ask for it, you can ignore this e-mail.",
        '',
        'Never give this code to anyone. Example will never ask you for it, not by phone, not in a chat and not by e-mail.',
        '',
        "This address doesn't receive replies. Questions? Ask the person who invited you to Example.",
        '',
      ].join('\n'),
    );
    // No link of any kind: a code mail signs nobody in.
    expect(mail!.text).not.toMatch(/https?:|\/\//);
  });

  it('writes the mail in the language of the page that asked, German included', async () => {
    await setUp();
    const address = fresh();
    expect((await start(world.browser(), address, 'signup', { language: 'de' })).status).toBe(202);
    const [mail] = await world.mailsTo(address);
    expect(mail!.subject).toMatch(/^\d{4} \d{4} ist dein Code für Example$/);
    expect(mail!.text).toContain('hier ist der Code, mit dem du deine E-Mail-Adresse für Example bestätigst:');
    expect(mail!.text).toContain('An diese Adresse kannst du nicht antworten.');
    expect((await start(world.browser(), fresh(), 'signup', { language: 'fr' })).body.error?.code).toBe('invalid_language');
  });

  it('on https the cookie is __Host-board_code and Secure', async () => {
    await setUp({ config: { publicOrigin: 'https://board.example.org' } });
    const res = await start(world.browser(), fresh());
    expect(res.status).toBe(202);
    expect(res.headers.getSetCookie().find((c) => c.startsWith('__Host-board_code='))).toMatch(/; Path=\/; HttpOnly; Secure; SameSite=Strict$/);
  });

  it('refuses what is not well formed: purpose, address, invitation, registration', async () => {
    await setUp();
    const refused = async (body: unknown, status: number, code: string) => {
      const res = await world.browser().api('POST', '/api/codes', body);
      expect(res.status, JSON.stringify(body)).toBe(status);
      expect(res.body.error.code, JSON.stringify(body)).toBe(code);
    };
    await refused({ purpose: 'login', address: fresh() }, 400, 'invalid_purpose');
    await refused({ purpose: 'address', address: fresh() }, 400, 'invalid_purpose');
    for (const address of ['', 'no-at-sign', 'two@@example.org', 'a@b@example.org', 'with space@example.org', 'quote"@example.org', 'x@localhost', 'x@example', 'x@-bad.example.org', 'x@1.2.3.4', `${'a'.repeat(65)}@example.org`, `x@${'a'.repeat(250)}.org`, 42]) {
      await refused({ purpose: 'signup', invite, address }, 400, 'invalid_address');
    }
    await refused({ purpose: 'signup', invite: 'x'.repeat(43), address: fresh() }, 404, 'invalid_invite');
    await refused({ purpose: 'signup', address: fresh() }, 404, 'invalid_invite');
    const accounts = server().accounts;
    const withdrawn = accounts.createInvitation({ handle: null, note: null, madeBy: null, total: 100, registration: 'invite' });
    if (!withdrawn.ok) throw new Error('no invitation');
    accounts.withdrawInvitation(withdrawn.invitation.id);
    await refused({ purpose: 'signup', invite: withdrawn.code, address: fresh() }, 404, 'invalid_invite');
    const json = await world.browser().api('POST', '/api/codes', 'not json');
    expect(json.body.error.code).toBe('invalid_json');
    await world.close();
    world = await createMailWorld({ config: { registration: 'closed' } });
    invite = newInvite();
    await refused({ purpose: 'signup', invite, address: fresh() }, 409, 'registration_closed');
    // A reset does not need an invitation, closed or not.
    expect((await start(world.browser(), fresh(), 'reset')).status).toBe(202);
  });

  it('without mail every path of codes answers 409 codes_off, and nothing else of mail is there', async () => {
    const plain = await createWorld({ routineTickMs: 0 });
    try {
      const res = await plain.api('POST', '/api/codes', { body: { purpose: 'reset', address: 'anna@example.org' } });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('codes_off');
      expect((await plain.api('GET', '/api/codes/current')).status).toBe(404);
      expect((await plain.api('GET', '/api/signin/options')).body).toEqual({ addresses: false, codes: false, privacy: false, imprint: false, appName: 'Tilee', registration: 'invite', workspaceMode: 'provisioned', accountsLeft: null, pages: true });
    } finally {
      await plain.close();
    }
    world = await createMailWorld();
  });

  it('a changing request needs the board’s Origin, takes no token of the board, and with TRUSTED_PROXIES comes from a proxy', async () => {
    await setUp({ config: { trustedProxies: ['10.9.0.2'] } });
    const body = JSON.stringify({ purpose: 'reset', address: fresh() });
    const send = (headers: Record<string, string>, socket: string) =>
      world.hub.shellApp.request('http://localhost:4400/api/codes', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body }, { incoming: { socket: { remoteAddress: socket } } });
    const origin = world.hub.config.publicOrigin;
    const answer = async (res: Response) => ({ status: res.status, code: ((await res.json()) as { error?: { code: string } }).error?.code });
    expect(await answer(await send({}, '10.9.0.2'))).toEqual({ status: 403, code: 'forbidden_origin' });
    expect(await answer(await send({ origin: 'https://evil.example.com' }, '10.9.0.2'))).toEqual({ status: 403, code: 'forbidden_origin' });
    // A workspace reaches the hub directly, never through the proxy.
    expect(await answer(await send({ origin }, '172.30.4.2'))).toEqual({ status: 403, code: 'not_from_workspace' });
    expect(await answer(await send({ origin, 'x-forwarded-for': '10.9.0.2' }, '172.30.4.2'))).toEqual({ status: 403, code: 'not_from_workspace' });
    world.addUser('wsuser');
    expect(await answer(await send({ origin, authorization: `Bearer ${world.tokenFor('wsuser')}` }, '10.9.0.2'))).toEqual({ status: 403, code: 'token_not_allowed' });
    expect((await send({ origin, 'x-forwarded-for': '203.0.113.9' }, '10.9.0.2')).status).toBe(202);
    // The reads too come through the proxy only.
    const read = await world.hub.shellApp.request('http://localhost:4400/api/codes/current', {}, { incoming: { socket: { remoteAddress: '172.30.4.2' } } });
    expect(read.status).toBe(403);
  });

  it('a second request ends the browser’s earlier challenge', async () => {
    await setUp();
    const browser = world.browser();
    await start(browser, fresh());
    const first = browser.cookieHeader;
    const firstMail = (await world.mailsTo(`person${n}@example.org`))[0];
    await start(browser, fresh());
    expect(browser.cookieHeader).not.toBe(first);
    expect((await world.browser().api('GET', '/api/codes/current', undefined, { cookie: first })).status).toBe(404);
    // The first code does not work for the second challenge.
    expect((await verify(browser, codeIn(firstMail))).body.error.code).toBe('wrong_code');
  });
});

describe('the code', () => {
  it('is 8 digits, the same when sent again, and typed with spaces or dashes', async () => {
    await setUp();
    const browser = world.browser();
    const address = fresh();
    await start(browser, address);
    world.clock.advance(RESEND_AFTER_MS);
    const again = await browser.api('POST', '/api/codes/current/resend');
    expect(again.status).toBe(202);
    expect(again.body).toEqual({ resendAt: new Date(world.clock.now + RESEND_AFTER_MS).toISOString(), sendsLeft: 1 });
    const mails = await world.mailsTo(address);
    expect(mails).toHaveLength(2);
    const code = codeIn(mails[0]);
    expect(codeIn(mails[1])).toBe(code);
    expect(code).toMatch(/^\d{8}$/);
    const typed = `${code.slice(0, 2)} ${code.slice(2, 4)}-${code.slice(4)}`;
    const ok = await verify(browser, typed);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ purpose: 'signup', address, handle: null });
    // Verified for 60 minutes from now: the cookie is set again for as long.
    expect(ok.headers.getSetCookie()[0]).toMatch(/^board_code=.*Max-Age=3600/);
    const current = await browser.api<CodeCurrent>('GET', '/api/codes/current');
    expect(current.body).toMatchObject({ purpose: 'signup', address, state: 'verified', handle: null, resendAt: null });
  });

  it('names the invitation’s fixed handle once verified, and nothing before', async () => {
    await setUp();
    invite = createInvite(server().accounts, 'carla');
    const browser = world.browser();
    const address = fresh();
    await start(browser, address, 'signup', { invite });
    expect((await browser.api('GET', '/api/codes/current')).body.handle).toBeNull();
    expect((await verify(browser, codeIn((await world.mailsTo(address))[0]))).body.handle).toBe('carla');
    expect((await browser.api('GET', '/api/codes/current')).body.handle).toBe('carla');
  });

  it('a wrong code says how many tries are left; the fifth ends it, and then even the right one is 410', async () => {
    await setUp();
    const browser = world.browser();
    const address = fresh();
    await start(browser, address);
    const code = codeIn((await world.mailsTo(address))[0]);
    const wrong = code === '00000000' ? '11111111' : '00000000';
    for (const left of [4, 3, 2, 1, 0]) {
      const res = await verify(browser, wrong);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: { code: 'wrong_code', message: expect.any(String) }, triesLeft: left });
    }
    const after = await verify(browser, code);
    expect(after.status).toBe(410);
    expect(after.body).toMatchObject({ error: { code: 'code_expired' }, reason: 'tries' });
    expect((await browser.api('POST', '/api/codes/current/resend')).status).toBe(410);
    // Something that is not 8 digits is simply wrong; a body without a code is not a try.
    const other = world.browser();
    await start(other, fresh());
    expect((await verify(other, 'abc')).body.triesLeft).toBe(4);
    expect((await other.api('POST', '/api/codes/current/verify', { code: 12345678 })).body.error.code).toBe('invalid_body');
    expect((await verify(other, 'x'.repeat(65))).body.error.code).toBe('invalid_body');
    expect((await verify(other, '1')).body.triesLeft).toBe(3);
  });

  it('lives 10 minutes; the challenge an hour, or an hour after the right code', async () => {
    await setUp();
    const browser = world.browser();
    const address = fresh();
    await start(browser, address);
    const code = codeIn((await world.mailsTo(address))[0]);
    world.clock.advance(CODE_TTL_MS);
    const late = await verify(browser, code);
    expect(late.status).toBe(410);
    expect(late.body.reason).toBe('time');
    expect((await browser.api('POST', '/api/codes/current/resend')).body.error.code).toBe('code_expired');
    expect((await browser.api('GET', '/api/codes/current')).body.state).toBe('sent');
    world.clock.advance(CHALLENGE_TTL_MS - CODE_TTL_MS);
    expect((await browser.api('GET', '/api/codes/current')).status).toBe(404);

    // Verified after 9 minutes: it holds for 60 minutes from then.
    const second = world.browser();
    const other = fresh();
    await start(second, other);
    const right = codeIn((await world.mailsTo(other))[0]);
    world.clock.advance(9 * 60_000);
    expect((await verify(second, right)).status).toBe(200);
    world.clock.advance(CHALLENGE_TTL_MS - 1000);
    expect((await second.api('GET', '/api/codes/current')).body.state).toBe('verified');
    world.clock.advance(1000);
    expect((await second.api('GET', '/api/codes/current')).status).toBe(404);
  });

  it('is used once: verifying or sending it again after the right code is 409 already_verified', async () => {
    await setUp();
    const browser = world.browser();
    const address = fresh();
    await start(browser, address);
    const code = codeIn((await world.mailsTo(address))[0]);
    expect((await verify(browser, code)).status).toBe(200);
    const again = await verify(browser, code);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('already_verified');
    expect((await browser.api('POST', '/api/codes/current/resend')).body.error.code).toBe('already_verified');
  });

  it('counts only in the browser that asked for it: the cookie', async () => {
    await setUp();
    const asked = world.browser();
    const address = fresh();
    await start(asked, address);
    const code = codeIn((await world.mailsTo(address))[0]);
    const stranger = world.browser();
    expect((await verify(stranger, code)).status).toBe(404);
    expect((await verify(stranger, code)).body.error.code).toBe('no_challenge');
    await start(stranger, fresh());
    expect((await verify(stranger, code)).body.error.code).toBe('wrong_code');
    expect((await verify(asked, code)).status).toBe(200);
  });

  it('DELETE ends the challenge and clears the cookie', async () => {
    await setUp();
    const browser = world.browser();
    await start(browser, fresh());
    const res = await browser.api('DELETE', '/api/codes/current');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(res.headers.getSetCookie()[0]).toMatch(/^board_code=; Max-Age=0/);
    expect(browser.cookies.size).toBe(0);
    expect((await browser.api('GET', '/api/codes/current')).status).toBe(404);
    // Without one, it is the same answer.
    expect((await world.browser().api('DELETE', '/api/codes/current')).body).toEqual({ ok: true });
  });

  it('a restart ends every challenge', async () => {
    await setUp();
    const browser = world.browser();
    const address = fresh();
    await start(browser, address);
    const code = codeIn((await world.mailsTo(address))[0]);
    const cookie = browser.cookieHeader;
    const dataDir = world.hub.config.dataDir;
    await world.close();
    world = await createMailWorld({ config: { dataDir } });
    const again = world.browser();
    expect((await again.api('GET', '/api/codes/current', undefined, { cookie })).status).toBe(404);
    expect((await again.api('POST', '/api/codes/current/verify', { code }, { cookie })).status).toBe(404);
  });
});

describe('the limits', () => {
  it('sending again: after 30 seconds, at most 3 sends in all', async () => {
    await setUp();
    const browser = world.browser();
    const address = fresh();
    await start(browser, address);
    const soon = await browser.api('POST', '/api/codes/current/resend');
    expect(soon.status).toBe(429);
    expect(soon.body.error.code).toBe('too_soon');
    expect(soon.headers.get('retry-after')).toBe('30');
    world.clock.advance(29_000);
    expect((await browser.api('POST', '/api/codes/current/resend')).headers.get('retry-after')).toBe('1');
    world.clock.advance(1000);
    expect((await browser.api('POST', '/api/codes/current/resend')).body).toMatchObject({ sendsLeft: 1 });
    world.clock.advance(RESEND_AFTER_MS);
    const third = await browser.api('POST', '/api/codes/current/resend');
    expect(third.body).toEqual({ resendAt: null, sendsLeft: 0 });
    world.clock.advance(RESEND_AFTER_MS);
    const fourth = await browser.api('POST', '/api/codes/current/resend');
    expect(fourth.status).toBe(429);
    expect(fourth.body.error.code).toBe('too_many_codes');
    expect(await world.mailsTo(address)).toHaveLength(3);
  });

  it('per address: 5 mails an hour and 10 a day, whatever asks for them', async () => {
    await setUp();
    const address = fresh();
    for (let i = 0; i < 5; i++) expect((await start(world.browser(), address, i % 2 ? 'reset' : 'signup')).status).toBe(202);
    const sixth = await start(world.browser(), address);
    expect(sixth.status).toBe(429);
    expect(sixth.body.error?.code).toBe('too_many_codes');
    // In any case: the address is counted as typed in lower case.
    expect((await start(world.browser(), address.toUpperCase())).body.error?.code).toBe('too_many_codes');
    // Another address is not.
    expect((await start(world.browser(), fresh())).status).toBe(202);
    world.clock.advance(60 * 60_000);
    for (let i = 0; i < 5; i++) expect((await start(world.browser(), address, 'reset')).status).toBe(202);
    world.clock.advance(60 * 60_000);
    expect((await start(world.browser(), address)).body.error?.code).toBe('too_many_codes');
    world.clock.advance(22 * 60 * 60_000);
    expect((await start(world.browser(), address)).status).toBe(202);
  });

  it('a resend counts toward the address’s mails too', async () => {
    await setUp();
    const address = fresh();
    const browser = world.browser();
    await start(browser, address);
    for (let i = 0; i < 2; i++) {
      world.clock.advance(RESEND_AFTER_MS);
      expect((await browser.api('POST', '/api/codes/current/resend')).status).toBe(202);
    }
    expect((await start(world.browser(), address)).status).toBe(202);
    expect((await start(world.browser(), address)).status).toBe(202);
    expect((await start(world.browser(), address)).body.error?.code).toBe('too_many_codes');
  });

  it('per client address: 10 challenges an hour, an IPv6 client by its /64', async () => {
    await setUp();
    const browser = world.browser();
    for (let i = 0; i < 10; i++) expect((await start(browser, fresh())).status).toBe(202);
    const eleventh = await start(browser, fresh());
    expect(eleventh.status).toBe(429);
    expect(eleventh.body.error?.code).toBe('too_many_attempts');
    expect(Number(eleventh.headers.get('retry-after'))).toBe(3600);
    expect((await start(world.browser(), fresh())).status).toBe(202);
    // Two addresses of one /64 are one client.
    for (let i = 0; i < 10; i++) expect((await start(new Browser(world, `2001:db8:1:2::${i + 1}`), fresh())).status).toBe(202);
    expect((await start(new Browser(world, '2001:db8:1:2:ffff::1'), fresh())).body.error?.code).toBe('too_many_attempts');
    world.clock.advance(60 * 60_000);
    expect((await start(browser, fresh())).status).toBe(202);
  });

  it('per client address: 30 tries in 15 minutes, across challenges', async () => {
    await setUp();
    const browser = world.browser();
    let tries = 0;
    while (tries < 30) {
      await start(browser, fresh());
      for (let i = 0; i < 5 && tries < 30; i++, tries++) expect((await verify(browser, '0000000x')).status).toBe(400);
    }
    await start(browser, fresh());
    const blocked = await verify(browser, '0000000x');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('too_many_attempts');
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    world.clock.advance(15 * 60_000);
    await start(browser, fresh());
    expect((await verify(browser, '0000000x')).status).toBe(400);
  });

  it('made-up addresses from one /48 cannot fill the counts per address and keep others out: the /48 holds at most 1/64 of them', async () => {
    await setUp({ hub: { codesLater: () => {} }, mail: { perHour: 100_000 } });
    const codes = server().codes!;
    let started = 0;
    for (let i = 0; i < 1000; i++) {
      // 8 from each /64, under its 10 an hour.
      const client = addressKey(`2001:db8:7:${(i >> 3).toString(16)}::1`);
      const address = parseAddress(`made-up${i}@example.org`)!;
      const refused = codes.startRefusal(client, address, 'reset');
      if (refused) {
        expect(refused).toEqual({ reason: 'too_many_codes', limit: 'address' });
        continue;
      }
      codes.startBrowser({ purpose: 'reset', address, language: 'en', invite: null, client });
      started++;
    }
    expect(started).toBe(781);
    expect((await start(world.browser(), fresh())).status).toBe(202);
    expect((await start(new Browser(world, '2001:db8:8::1'), fresh())).status).toBe(202);
  });

  it('at most 10,000 challenges at once: beyond that 503 busy', async () => {
    // The lookups after the answers never run here, so that 10,000 challenges send nothing.
    await setUp({ hub: { codesLater: () => {} }, mail: { perHour: 100_000 } });
    const codes = server().codes!;
    for (let i = 0; i < MAX_CHALLENGES; i++) codes.startBrowser({ purpose: 'reset', address: parseAddress(`many${i}@example.org`)!, language: 'en', invite: null, client: `client-${i % 2000}` });
    expect(codes.size).toBe(MAX_CHALLENGES);
    const res = await start(world.browser(), fresh());
    expect(res.status).toBe(503);
    expect(res.body.error?.code).toBe('busy');
    world.clock.advance(CHALLENGE_TTL_MS);
    expect((await start(world.browser(), fresh())).status).toBe(202);
  });
});

describe('mail being down', () => {
  it('only a relay that cannot be reached or refuses the login: then 503 mail_unavailable for every address alike, until a check passes', async () => {
    await setUp({ hub: { mailTimes: { tries: [0], downMs: 150 } } });
    world.relay.fail('auth');
    expect((await start(world.browser(), fresh())).status).toBe(202);
    await waitFor(() => (world.log.some((l) => l.startsWith('mail.down')) ? true : undefined));
    await world.person('known', 'known@example.org');
    for (const [address, purpose] of [['known@example.org', 'reset'], [fresh(), 'reset'], [fresh(), 'signup']] as const) {
      const res = await start(world.browser(), address, purpose);
      expect(res.status, address).toBe(503);
      expect(res.body.error?.code).toBe('mail_unavailable');
    }
    world.relay.fail(null);
    await waitFor(() => (world.log.some((l) => l.startsWith('mail.ready')) ? true : undefined));
    expect((await start(world.browser(), fresh())).status).toBe(202);
  });

  it('a relay that refuses the messages but takes the login: mail stays up', async () => {
    await setUp({ hub: { mailTimes: { tries: [0] } } });
    world.relay.fail('message-later');
    for (let i = 0; i < 4; i++) expect((await start(world.browser(), fresh())).status).toBe(202);
    await world.settle();
    expect(world.log.filter((l) => l.startsWith('mail.refused code reply=message 451 4.3.0 try=1, given up'))).toHaveLength(4);
    expect((await start(world.browser(), fresh(), 'reset')).status).toBe(202);
    expect(server().mail!.down).toBe(false);
  });

  it('a failed check at start: down at once, and checked again a while later', async () => {
    await setUp({ hub: { mailTimes: { downMs: 150 } } });
    world.relay.fail('auth');
    expect(await server().mail!.check()).toBe(false);
    expect(world.log).toContainEqual(expect.stringMatching(/^mail\.unreachable 127\.0\.0\.1:\d+ starttls: auth 535 5\.7\.8$/));
    expect((await start(world.browser(), fresh())).body.error?.code).toBe('mail_unavailable');
    world.relay.fail(null);
    // The check that follows: ready again.
    await waitFor(() => (world.log.some((l) => l.startsWith('mail.ready')) ? true : undefined));
    expect((await start(world.browser(), fresh())).status).toBe(202);
  });

  it('MAIL_PER_HOUR counts every send asked for, also one that goes nowhere; codes for a new password have a quarter of it', async () => {
    await setUp({ mail: { perHour: 8 } });
    // Resets for addresses that have no account: no mail goes out, and each counts.
    for (let i = 0; i < 2; i++) expect((await start(world.browser(), fresh(), 'reset')).status).toBe(202);
    await world.settle();
    expect(world.relay.mails).toHaveLength(0);
    const third = await start(world.browser(), fresh(), 'reset');
    expect(third.status).toBe(503);
    expect(third.body.error?.code).toBe('mail_unavailable');
    // The rest is the registrations' and the addresses'.
    for (let i = 0; i < 6; i++) expect((await start(world.browser(), fresh())).status).toBe(202);
    expect((await start(world.browser(), fresh())).body.error?.code).toBe('mail_unavailable');
    world.clock.advance(60 * 60_000);
    expect((await start(world.browser(), fresh(), 'reset')).status).toBe(202);
  });
});

describe('the log', () => {
  it('names a code by its purpose and a reference, never the address, the code or the challenge', async () => {
    await setUp();
    const browser = world.browser();
    const address = fresh('Secret.Person');
    await start(browser, address);
    const code = codeIn((await world.mailsTo(address))[0]);
    await verify(browser, code === '00000000' ? '11111111' : '00000000');
    world.clock.advance(RESEND_AFTER_MS);
    await browser.api('POST', '/api/codes/current/resend');
    await world.settle();
    await verify(browser, code);
    const ref = server().codes!.ref({ lookup: address.toLowerCase(), display: address });
    expect(ref).toMatch(/^[0-9a-f]{8}$/);
    const lines = world.log.filter((line) => line.startsWith('codes.') || line.startsWith('mail.code') || line.startsWith('mail.sent') || line.startsWith('mail.failed'));
    expect(lines).toEqual([
      `codes.started signup ref=${ref}`,
      `mail.code ref=${ref} ok`,
      `codes.wrong signup ref=${ref} left=4`,
      `codes.resent signup ref=${ref}`,
      `mail.code ref=${ref} ok`,
      `codes.verified signup ref=${ref}`,
    ]);
    const all = world.log.join('\n');
    const id = browser.cookies.get('board_code')!;
    for (const secret of [address, address.toLowerCase(), 'secret.person', code, `${code.slice(0, 4)} ${code.slice(4)}`, id]) expect(all).not.toContain(secret);
  });
});
