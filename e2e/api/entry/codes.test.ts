// Codes that prove a mail address: the mail with 8 digits, the browser it is bound to, how long and how
// often it works, and what every path answers without one. How many go out is in codes-limits.test.ts.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codeIn, createMailWorld, type Browser, type MailWorld } from '../support/mail-world.ts';
import { invite } from '../support/sign-up.ts';
import type { CodeStarted } from '../support/types.ts';
import { createWorld } from '../support/world.ts';

const MINUTE_MS = 60_000;
const RESEND_AFTER_MS = 30_000;

let world: MailWorld;
beforeEach(async () => {
  world = await createMailWorld({ at: '2026-06-01T12:00:00Z' });
});
afterEach(() => world.close());

/** Asks for a code to an address, for a registration with an invitation of its own. */
const ask = async (browser: Browser, address: string, more: Record<string, unknown> = {}) =>
  browser.api<CodeStarted & { error?: { code: string } }>('POST', '/api/codes', { purpose: 'signup', invite: await invite(world), address, ...more });
const type = (browser: Browser, code: unknown) => browser.api('POST', '/api/codes/current/verify', { code });
const again = (browser: Browser) => browser.api('POST', '/api/codes/current/resend');
const current = (browser: Browser) => browser.api('GET', '/api/codes/current');
const codeTo = async (address: string) => codeIn((await world.mailsTo(address))[0]);
/** A browser that asked for a code to `address`, and the code. */
async function asked(address: string, more?: Record<string, unknown>): Promise<{ browser: Browser; code: string }> {
  const browser = world.browser();
  expect((await ask(browser, address, more)).status).toBe(202);
  return { browser, code: await codeTo(address) };
}
const other = (code: string) => (code === '00000000' ? '11111111' : '00000000');
const refusal = ({ status, body }: { status: number; body: any }) => [status, body.error?.code];
const inFuture = async (ms: number) => new Date((await world.now()) + ms).toISOString();

describe('asking for a code', () => {
  it('answers with the address and the times, gives the browser a cookie, and sends the mail', async () => {
    const browser = world.browser();
    const answer = await ask(browser, '  Anna.Berg@example.org  ');
    expect([answer.status, answer.body]).toEqual([202, { purpose: 'signup', address: 'Anna.Berg@example.org', expiresAt: await inFuture(10 * MINUTE_MS), resendAt: await inFuture(RESEND_AFTER_MS), sendsLeft: 2 }]);
    expect(answer.headers.getSetCookie()).toEqual([expect.stringMatching(/^board_code=[A-Za-z0-9_-]{43}; Max-Age=3600; Path=\/; HttpOnly; SameSite=Strict$/)]);
    const [mail] = await world.mailsTo('Anna.Berg@example.org');
    const code = codeIn(mail);
    expect(mail!.subject).toBe(`${code.slice(0, 4)} ${code.slice(4)} is your Example code`);
    expect(mail!.headers.from).toBe('Example <no-reply@example.org>');
    // No link of any kind: a mail with a code signs nobody in.
    expect(mail!.text).toBe(
      [
        'Hello,',
        '',
        'here is the code to confirm your e-mail address for Example:',
        '',
        `    ${code.slice(0, 4)} ${code.slice(4)}`,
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
  });

  it('the mail is in the language of the page that asked', async () => {
    await asked('eva@example.org', { language: 'de' });
    const [mail] = await world.mailsTo('eva@example.org');
    expect(mail!.subject).toMatch(/^\d{4} \d{4} ist dein Code für Example$/);
    expect(mail!.text).toContain('hier ist der Code, mit dem du deine E-Mail-Adresse für Example bestätigst:');
    expect(mail!.text).toContain('An diese Adresse kannst du nicht antworten.');
    expect(refusal(await ask(world.browser(), 'eva@example.org', { language: 'fr' }))[1]).toBe('invalid_language');
  });

  it('is refused for what is not well formed, and for an invitation that does not work', async () => {
    const answers = async (body: unknown) => refusal(await world.browser().api('POST', '/api/codes', body));
    for (const purpose of ['login', 'address']) expect(await answers({ purpose, address: 'eva@example.org' })).toEqual([400, 'invalid_purpose']);
    const code = await invite(world);
    for (const address of ['', 'no-at-sign', 'two@@example.org', 'a@b@example.org', 'with space@example.org', 'quote"@example.org', 'x@localhost', 'x@example', 'x@-bad.example.org', 'x@1.2.3.4', `${'a'.repeat(65)}@example.org`, `x@${'a'.repeat(250)}.org`, 42]) {
      expect(await answers({ purpose: 'signup', invite: code, address }), String(address)).toEqual([400, 'invalid_address']);
    }
    for (const wrong of [undefined, 'x'.repeat(43)]) expect(await answers({ purpose: 'signup', invite: wrong, address: 'eva@example.org' })).toEqual([404, 'invalid_invite']);
    expect(await answers('not json')).toEqual([400, 'invalid_json']);
  });

  it('for a registration it needs one that is open, for a new password none', async () => {
    const code = await invite(world);
    await world.restart(undefined, { REGISTRATION: 'closed' });
    const answers = async (body: unknown) => refusal(await world.browser().api('POST', '/api/codes', body));
    expect(await answers({ purpose: 'signup', invite: code, address: 'eva@example.org' })).toEqual([409, 'registration_closed']);
    expect(await answers({ purpose: 'reset', address: 'eva@example.org' })).toEqual([202, undefined]);
  });

  it('a second one in the same browser ends the first', async () => {
    const { browser, code } = await asked('first@example.org');
    const cookie = browser.cookieHeader;
    expect((await ask(browser, 'second@example.org')).status).toBe(202);
    expect(browser.cookieHeader).not.toBe(cookie);
    expect((await world.browser().api('GET', '/api/codes/current', undefined, { cookie })).status).toBe(404);
    expect(refusal(await type(browser, code))).toEqual([400, 'wrong_code']);
  });

  it("comes from the server's own page and through its proxy only, and never with a token of a workspace", async () => {
    await world.addUser('alice');
    const body = { purpose: 'reset', address: 'eva@example.org' };
    const send = async (init: Parameters<typeof world.api>[2]) => refusal(await world.api('POST', '/api/codes', { body, ...init }));
    expect(await send({ noOrigin: true })).toEqual([403, 'forbidden_origin']);
    expect(await send({ headers: { origin: 'https://evil.example.com' } })).toEqual([403, 'forbidden_origin']);
    expect(await send({ token: 'alice' })).toEqual([403, 'token_not_allowed']);
    // A workspace reaches the server directly: it is not among the proxies.
    await world.restart(undefined, { TRUSTED_PROXIES: '10.9.0.2' });
    expect(await send({})).toEqual([403, 'not_from_workspace']);
    expect(await send({ from: '10.9.0.2' })).toEqual([403, 'not_from_workspace']);
    expect((await world.api('GET', '/api/codes/current')).status).toBe(403);
  });
});

it('on https the cookie is bound to the host', async () => {
  await world.restart(undefined, { PUBLIC_ORIGIN: 'https://board.example.org' });
  const secure = await createMailWorld({ env: { PUBLIC_ORIGIN: 'https://board.example.org', WIDGET_ORIGIN: 'https://tiles.example.org' } });
  try {
    const answer = await secure.browser().api('POST', '/api/codes', { purpose: 'reset', address: 'eva@example.org' });
    expect(answer.headers.getSetCookie()).toEqual([expect.stringMatching(/^__Host-board_code=[A-Za-z0-9_-]{43}; Max-Age=3600; Path=\/; HttpOnly; Secure; SameSite=Strict$/)]);
  } finally {
    await secure.close();
  }
});

it('a server without mail has no codes, and says so to its page', async () => {
  const plain = await createWorld();
  try {
    expect(refusal(await plain.api('POST', '/api/codes', { body: { purpose: 'reset', address: 'eva@example.org' } }))).toEqual([409, 'codes_off']);
    expect((await plain.api('GET', '/api/codes/current')).status).toBe(404);
    expect((await plain.api('GET', '/api/signin/options')).body).toEqual({ addresses: false, codes: false, privacy: false, imprint: false, appName: 'Tilee', registration: 'invite', workspaceMode: 'provisioned', accountsLeft: null, pages: true });
  } finally {
    await plain.close();
  }
});

describe('the code', () => {
  it('is the same when it is sent again, and may be typed with spaces and dashes', async () => {
    const { browser, code } = await asked('eva@example.org');
    await world.pass(RESEND_AFTER_MS);
    const sent = await again(browser);
    expect([sent.status, sent.body]).toEqual([202, { resendAt: await inFuture(RESEND_AFTER_MS), sendsLeft: 1 }]);
    expect((await world.mailsTo('eva@example.org')).map(codeIn)).toEqual([code, code]);
    const typed = await type(browser, `${code.slice(0, 2)} ${code.slice(2, 4)}-${code.slice(4)}`);
    expect([typed.status, typed.body]).toEqual([200, { purpose: 'signup', address: 'eva@example.org', handle: null }]);
    // Good for an hour from now.
    expect(typed.headers.getSetCookie()[0]).toMatch(/^board_code=.*Max-Age=3600/);
    expect((await current(browser)).body).toMatchObject({ purpose: 'signup', address: 'eva@example.org', state: 'verified', handle: null, resendAt: null });
  });

  it("names the handle that the invitation is for once it was typed, and not before", async () => {
    const { browser, code } = await asked('eva@example.org', { invite: await invite(world, 'carla') });
    expect((await current(browser)).body.handle).toBeNull();
    expect((await type(browser, code)).body.handle).toBe('carla');
    expect((await current(browser)).body.handle).toBe('carla');
  });

  it('five wrong ones end it, and then the right one does not work either', async () => {
    const { browser, code } = await asked('eva@example.org');
    for (const triesLeft of [4, 3, 2, 1, 0]) {
      const { status, body } = await type(browser, other(code));
      expect([status, body]).toEqual([400, { error: { code: 'wrong_code', message: expect.any(String) }, triesLeft }]);
    }
    const late = await type(browser, code);
    expect([refusal(late), late.body.reason]).toEqual([[410, 'code_expired'], 'tries']);
    expect((await again(browser)).status).toBe(410);
  });

  it('what is not 8 digits is a wrong one; a body without a code is no try', async () => {
    const { browser } = await asked('eva@example.org');
    expect((await type(browser, 'abc')).body.triesLeft).toBe(4);
    for (const none of [12345678, 'x'.repeat(65)]) expect(refusal(await type(browser, none))).toEqual([400, 'invalid_body']);
    expect((await type(browser, '1')).body.triesLeft).toBe(3);
  });

  it('works for 10 minutes; the browser is known for an hour, or an hour from the right code on', async () => {
    const late = await asked('late@example.org');
    await world.pass(10 * MINUTE_MS);
    const typed = await type(late.browser, late.code);
    expect([refusal(typed), typed.body.reason]).toEqual([[410, 'code_expired'], 'time']);
    expect(refusal(await again(late.browser))).toEqual([410, 'code_expired']);
    expect((await current(late.browser)).body.state).toBe('sent');
    await world.pass(50 * MINUTE_MS);
    expect((await current(late.browser)).status).toBe(404);

    const { browser, code } = await asked('eva@example.org');
    await world.pass(9 * MINUTE_MS);
    expect((await type(browser, code)).status).toBe(200);
    await world.pass(60 * MINUTE_MS - 1000);
    expect((await current(browser)).body.state).toBe('verified');
    await world.pass(1000);
    expect((await current(browser)).status).toBe(404);
  });

  it('works once', async () => {
    const { browser, code } = await asked('eva@example.org');
    expect((await type(browser, code)).status).toBe(200);
    expect(refusal(await type(browser, code))).toEqual([409, 'already_verified']);
    expect(refusal(await again(browser))).toEqual([409, 'already_verified']);
  });

  it('works only in the browser that asked for it', async () => {
    const { browser, code } = await asked('eva@example.org');
    const stranger = world.browser();
    expect(refusal(await type(stranger, code))).toEqual([404, 'no_challenge']);
    // Not in one that waits for a code of its own either.
    await ask(stranger, 'stranger@example.org');
    expect(refusal(await type(stranger, code))).toEqual([400, 'wrong_code']);
    expect((await type(browser, code)).status).toBe(200);
  });

  it('is forgotten when the person goes back, and when the server starts again', async () => {
    const { browser } = await asked('eva@example.org');
    const back = await browser.api('DELETE', '/api/codes/current');
    expect([back.status, back.body, back.headers.getSetCookie()]).toEqual([200, { ok: true }, [expect.stringMatching(/^board_code=; Max-Age=0/)]]);
    expect((await current(browser)).status).toBe(404);
    // Without one it is the same answer.
    expect((await world.browser().api('DELETE', '/api/codes/current')).body).toEqual({ ok: true });

    const waiting = await asked('max@example.org');
    await world.restart();
    expect((await current(waiting.browser)).status).toBe(404);
    expect((await type(waiting.browser, waiting.code)).status).toBe(404);
  });
});

it('the log names a code by its purpose and a reference, never by the address, the code or the browser', async () => {
  const { browser, code } = await asked('Secret.Person@example.org');
  await type(browser, other(code));
  await world.pass(RESEND_AFTER_MS);
  await again(browser);
  await world.settled();
  const id = browser.cookies.get('board_code')!;
  await type(browser, code);
  const lines = world.log.filter((line) => /^(codes|mail)\./.test(line) && line.includes('ref='));
  const references = lines.map((line) => /ref=([0-9a-f]{8})\b/.exec(line)?.[1]);
  expect([references[0], new Set(references).size]).toEqual([expect.any(String), 1]);
  expect(lines.map((line) => line.split(/[\s:]/, 1)[0])).toEqual(['codes.started', 'mail.code', 'codes.wrong', 'codes.resent', 'mail.code', 'codes.verified']);
  const all = world.log.join('\n');
  for (const secret of ['Secret.Person', 'secret.person', code, `${code.slice(0, 4)} ${code.slice(4)}`, id]) expect(all).not.toContain(secret);
});
