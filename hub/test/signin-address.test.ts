// Signing in with an address and a forgotten password, and an address for an existing account: what
// the sign-in page is offered, `login` as a handle or an address, the count of failures per account,
// the new password by code and its mail, adding and changing an address with the password and a code
// tied to the session, its mails, and the admin's way to take one away.

import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import { RESEND_AFTER_MS } from '../src/codes.ts';
import { idFor, removeTempDirs } from './helpers.ts';
import { codeIn, createMailWorld, PASSWORD, type Browser, type MailWorld, type MailWorldOptions } from './mail-world.ts';
import { createWorld } from './world.ts';

let world: MailWorld;
afterEach(() => world.close());
afterAll(removeTempDirs);

const server = () => world.hub.context.server!;
async function setUp(options: MailWorldOptions = {}): Promise<void> {
  world = await createMailWorld(options);
}
const signIn = (login: string, password = PASSWORD, browser: Browser = world.browser()) => browser.api('POST', '/api/session', { login, password });

describe('what the sign-in page is offered', () => {
  it('addresses once some account has one; codes while mail is set up; the privacy notice when there is one', async () => {
    await setUp({ privacy: '# Privacy\n\nWe keep your address to sign you in.' });
    const options = () => world.browser().api('GET', '/api/signin/options');
    expect((await options()).body).toEqual({ addresses: false, codes: true, privacy: true, imprint: false, appName: 'Example', registration: 'invite', workspaceMode: 'provisioned', accountsLeft: null, pages: true });
    await world.person('anna', 'anna@example.org');
    expect((await options()).body).toEqual({ addresses: true, codes: true, privacy: true, imprint: false, appName: 'Example', registration: 'invite', workspaceMode: 'provisioned', accountsLeft: null, pages: true });
    expect((await world.browser().api('GET', '/api/privacy')).body).toEqual({ text: '# Privacy\n\nWe keep your address to sign you in.' });
  });

  it('without a notice, /api/privacy is 404 and the start says so in the log', async () => {
    await setUp();
    expect((await world.browser().api('GET', '/api/privacy')).body.error.code).toBe('no_privacy');
    expect(world.log).toContain('mail.no-privacy-notice: mail is set up and PRIVACY_FILE is not, so no page that asks for an address links a privacy notice');
  });
});

describe('POST /api/session with a login', () => {
  it('takes the address in any case, or the handle', async () => {
    await setUp();
    await world.person('anna', 'Anna@example.org');
    for (const body of [{ login: 'anna@example.org' }, { login: ' ANNA@EXAMPLE.ORG ' }, { login: 'anna' }, { login: 'Anna' }]) {
      const res = await world.browser().api('POST', '/api/session', { ...body, password: PASSWORD });
      expect(res.status, JSON.stringify(body)).toBe(200);
      expect(res.body.user.handle).toBe('anna');
      expect(res.body.address).toBe('Anna@example.org');
    }
    expect((await world.browser().api('POST', '/api/session', { password: PASSWORD })).status).toBe(400);
    expect((await signIn('anna@example.org', 'wrong password')).body.error.code).toBe('bad_credentials');
    // A body with `handle` instead of `login` is an invalid body.
    const withHandle = await world.browser().api('POST', '/api/session', { handle: 'anna', password: PASSWORD });
    expect(withHandle.status).toBe(400);
    expect(withHandle.body.error).toEqual({ code: 'invalid_body', message: 'login: login is required: a handle or an e-mail address' });
    // An address that is not an account's confirmed one: a page account, or a stranger's.
    expect((await signIn('anna@example.com')).status).toBe(401);
  });

  it('takes the full address on this server, whose name the page is told, and none on another server', async () => {
    await setUp({ config: { publicOrigin: 'https://board.example.org' } });
    await world.person('anna', 'anna@example.org');
    for (const login of ['anna@board.example.org', '@Anna@Board.example.org', 'anna@board.example.org:443', '@anna']) {
      const res = await signIn(login);
      expect(res.status, login).toBe(200);
      expect(res.body, login).toMatchObject({ user: { handle: 'anna' }, address: 'anna@example.org', server: 'board.example.org' });
    }
    for (const login of ['anna@board.example.org:4400', 'anna@other.example.org', '@@anna']) expect((await signIn(login)).status, login).toBe(401);
    // Whose confirmed e-mail address it is comes first: it was proven, and the handle still signs its person in.
    await world.person('bob', 'anna@board.example.org');
    expect((await signIn('anna@board.example.org')).body.user.handle).toBe('bob');
    expect((await signIn('anna')).body.user.handle).toBe('anna');
  });

  it('every spelling of a full address is one count', async () => {
    await setUp();
    await world.person('anna');
    const browser = world.browser();
    const spellings = ['anna@localhost:4400', '@anna@localhost:4400', ' ANNA@LOCALHOST:4400 '];
    for (let i = 0; i < 5; i++) expect((await signIn(spellings[i % 3]!, 'wrong', browser)).status).toBe(401);
    for (const login of spellings) expect((await signIn(login, PASSWORD, browser)).status, login).toBe(429);
    for (let i = 0; i < 5; i++) expect((await signIn(i % 2 ? '@anna' : 'anna', 'wrong', browser)).status).toBe(401);
    expect((await signIn('anna', PASSWORD, browser)).status).toBe(429);
  });

  it('each login has its own count of 5 failures: the address in any case, and the handle apart', async () => {
    await setUp();
    await world.person('anna', 'anna@example.org');
    const browser = world.browser();
    for (let i = 0; i < 5; i++) expect((await signIn(i % 2 ? 'ANNA@example.org' : 'anna@example.org', 'wrong', browser)).status).toBe(401);
    // The address is limited as a handle is, also with the right password.
    for (const login of ['anna@example.org', ' Anna@Example.ORG ']) {
      const res = await signIn(login, PASSWORD, browser);
      expect(res.status, login).toBe(429);
      expect(res.body.error.code).toBe('too_many_attempts');
      expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    }
    // The handle of the same account is not: its own count is at nothing.
    expect((await signIn('anna', 'wrong', browser)).status).toBe(401);
    expect((await signIn('anna', PASSWORD, browser)).status).toBe(200);
    // And the handle on its own is limited the same way.
    for (let i = 0; i < 5; i++) expect((await signIn('anna', 'wrong', browser)).status).toBe(401);
    expect((await signIn('Anna', PASSWORD, browser)).status).toBe(429);
    // From another address neither is.
    expect((await signIn('anna@example.org')).status).toBe(200);
    expect((await signIn('anna')).status).toBe(200);
  });

  it('a login that names no account counts under its lower-case form', async () => {
    await setUp();
    const browser = world.browser();
    for (let i = 0; i < 5; i++) expect((await signIn(i % 2 ? 'Nobody@Example.org' : 'nobody@example.org', 'wrong', browser)).status).toBe(401);
    expect((await signIn('NOBODY@example.org', 'wrong', browser)).status).toBe(429);
  });
});

/** A browser that proved `address` for a new password. */
async function resetProven(address: string, browser: Browser = world.browser()): Promise<{ browser: Browser; handle: string | null }> {
  expect((await browser.api('POST', '/api/codes', { purpose: 'reset', address, language: 'en' })).status).toBe(202);
  const code = codeIn((await world.mailsTo(address)).at(-1));
  const verified = await browser.api('POST', '/api/codes/current/verify', { code });
  expect(verified.status).toBe(200);
  return { browser, handle: verified.body.handle };
}

describe('a forgotten password', () => {
  it('a code, then a new password: every other session ends, this browser is signed in, and the address hears of it', async () => {
    await setUp();
    await world.person('anna', 'anna@example.org');
    server().accounts.setLanguage(idFor('anna'), 'de');
    const elsewhere = await world.signedIn('anna');
    const { browser, handle } = await resetProven('anna@example.org');
    expect(handle).toBe('anna');
    expect((await browser.api('GET', '/api/codes/current')).body).toMatchObject({ state: 'verified', handle: 'anna', purpose: 'reset' });
    const res = await browser.api('POST', '/api/password-reset', { password: 'a brand new password' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ user: { handle: 'anna' }, address: 'anna@example.org' });
    expect([...browser.cookies.keys()]).toEqual(['board_session']);
    expect((await browser.api('GET', '/api/me')).status).toBe(200);
    expect((await elsewhere.api('GET', '/api/me')).status).toBe(401);
    expect((await signIn('anna', PASSWORD)).status).toBe(401);
    expect((await signIn('anna@example.org', 'a brand new password')).status).toBe(200);
    // The challenge ended with it.
    expect((await browser.api('POST', '/api/password-reset', { password: 'another new password' })).body.error.code).toBe('no_challenge');
    // The mail, in the account's language.
    const mails = await world.mailsTo('anna@example.org');
    expect(mails.at(-1)!.subject).toBe('Dein Passwort für Example wurde geändert');
    expect(mails.at(-1)!.text).toContain('Das Passwort des Boards @anna bei Example wurde gerade geändert');
    expect(mails.at(-1)!.text).not.toMatch(/https?:/);
  });

  it('refuses without a verified reset, a password that is too short, and an address that changed meanwhile', async () => {
    await setUp();
    await world.person('anna', 'anna@example.org');
    expect((await world.browser().api('POST', '/api/password-reset', { password: 'a brand new password' })).body.error.code).toBe('no_challenge');
    const { browser } = await resetProven('anna@example.org');
    const short = await browser.api('POST', '/api/password-reset', { password: 'short' });
    expect(short.status).toBe(400);
    expect(short.body.error.code).toBe('invalid_password');
    server().accounts.setAddress(idFor('anna'), { lookup: 'anna@example.com', display: 'anna@example.com' });
    expect((await browser.api('POST', '/api/password-reset', { password: 'a brand new password' })).body.error.code).toBe('no_challenge');
    expect((await signIn('anna', PASSWORD)).status).toBe(200);
  });

  it('an account without an address gets no code: the administrator’s link stays the way', async () => {
    await setUp();
    await world.person('olga');
    expect((await world.browser().api('POST', '/api/codes', { purpose: 'reset', address: 'olga@example.org' })).status).toBe(202);
    expect(await world.mailsTo('olga@example.org')).toEqual([]);
    const out: string[] = [];
    expect(runAdmin(['reset-password', 'olga'], world.hub.config, { out: (l) => out.push(l), err: () => {} })).toBe(0);
    expect(out[0]).toMatch(/\/reset\/[A-Za-z0-9_-]{43}$/);
  });
});

describe('an address for an existing account', () => {
  const add = (browser: Browser, address: string, password = PASSWORD, extra: Record<string, unknown> = {}) => browser.api('POST', '/api/me/address', { address, password, ...extra });

  it('the password, then a code to the new address; confirmed, it signs in and shows in /api/me', async () => {
    await setUp();
    await world.person('sam');
    const browser = await world.signedIn('sam');
    expect((await browser.api('GET', '/api/me')).body.address).toBeNull();
    const started = await add(browser, 'Sam@Example.org');
    expect(started.status).toBe(202);
    expect(started.body).toEqual({ address: 'Sam@example.org', expiresAt: expect.any(String), resendAt: expect.any(String), sendsLeft: 2 });
    const [mail] = await world.mailsTo('sam@example.org');
    expect(mail!.text).toContain('here is the code to confirm this address for your Example board:');
    world.clock.advance(RESEND_AFTER_MS);
    expect((await browser.api('POST', '/api/me/address/resend')).body).toMatchObject({ sendsLeft: 1 });
    expect(codeIn((await world.mailsTo('sam@example.org'))[1])).toBe(codeIn(mail));
    expect((await browser.api('POST', '/api/me/address/verify', { code: 'nope' })).body).toMatchObject({ error: { code: 'wrong_code' }, triesLeft: 4 });
    const verified = await browser.api('POST', '/api/me/address/verify', { code: codeIn(mail) });
    expect(verified.status).toBe(200);
    expect(verified.body).toEqual({ address: 'Sam@example.org' });
    expect((await browser.api('GET', '/api/me')).body.address).toBe('Sam@example.org');
    expect((await signIn('sam@example.org')).status).toBe(200);
    // The challenge ended.
    expect((await browser.api('POST', '/api/me/address/verify', { code: codeIn(mail) })).body.error.code).toBe('no_challenge');
    expect((await world.browser().api('GET', '/api/signin/options')).body.addresses).toBe(true);
  });

  it('the code is tied to the session that asked: another session of the same person has none', async () => {
    await setUp();
    await world.person('sam');
    const asked = await world.signedIn('sam');
    const other = await world.signedIn('sam');
    await add(asked, 'sam@example.org');
    const code = codeIn((await world.mailsTo('sam@example.org'))[0]);
    expect((await other.api('POST', '/api/me/address/verify', { code })).body.error.code).toBe('no_challenge');
    expect((await other.api('POST', '/api/me/address/resend')).body.error.code).toBe('no_challenge');
    expect((await asked.api('POST', '/api/me/address/verify', { code })).status).toBe(200);
  });

  it('a wrong password counts as a failed sign-in with the person’s handle', async () => {
    await setUp();
    await world.person('sam', 'sam@example.org');
    const browser = await world.signedIn('sam');
    for (let i = 0; i < 4; i++) expect((await add(browser, 'new@example.org', 'not the password')).body.error.code).toBe('bad_credentials');
    expect((await signIn('sam', 'not the password', browser)).status).toBe(401);
    const blocked = await add(browser, 'new@example.org');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('too_many_attempts');
    // Counted as failed sign-ins with the person's handle; the address is a login of its own.
    expect((await signIn('sam', PASSWORD, browser)).status).toBe(429);
    expect((await signIn('sam@example.org', PASSWORD, browser)).status).toBe(200);
    await world.settle();
    expect(world.relay.mails).toEqual([]);
  });

  it('refuses without a session, without mail, the same address, and what is not an address', async () => {
    await setUp();
    await world.person('sam', 'sam@example.org');
    expect((await add(world.browser(), 'new@example.org')).status).toBe(401);
    const browser = await world.signedIn('sam');
    expect((await add(browser, 'not an address')).body.error.code).toBe('invalid_address');
    const same = await add(browser, 'SAM@example.org');
    expect(same.status).toBe(409);
    expect(same.body.error.code).toBe('same_address');
    // The refusals of POST /api/codes: five mails to one address in an hour.
    for (let i = 0; i < 5; i++) await world.browser().api('POST', '/api/codes', { purpose: 'reset', address: 'busy@example.org' });
    expect((await add(browser, 'busy@example.org')).body.error.code).toBe('too_many_codes');
    const plain = await createWorld({ routineTickMs: 0 });
    try {
      plain.addUser('sam');
      const off = await plain.api('POST', '/api/me/address', { as: 'sam', body: { address: 'sam@example.org', password: PASSWORD } });
      expect(off.status).toBe(409);
      expect(off.body.error.code).toBe('codes_off');
    } finally {
      await plain.close();
    }
  });

  it('a change: the earlier address hears of it with the new one hidden, and stops signing in', async () => {
    await setUp();
    await world.person('sam', 'sam@example.org');
    const browser = await world.signedIn('sam');
    await add(browser, 'samuel@example.com', PASSWORD, { language: 'en' });
    const code = codeIn((await world.mailsTo('samuel@example.com'))[0]);
    expect((await browser.api('POST', '/api/me/address/verify', { code })).body).toEqual({ address: 'samuel@example.com' });
    const [told] = await world.mailsTo('sam@example.org');
    expect(told!.subject).toBe('Your Example sign-in address was changed');
    expect(told!.text).toBe(
      "The e-mail address of the Example board @sam was changed to s•••@example.com. If you did this, there is nothing to do. If you didn't, ask the person who runs Example for help at once.\n\nThis address doesn't receive replies. Questions? Ask the person who invited you to Example.\n",
    );
    expect((await signIn('sam@example.org')).status).toBe(401);
    expect((await signIn('samuel@example.com')).status).toBe(200);
  });

  it('acts for the person who signed in, also while the session acts for a page account', async () => {
    await setUp();
    await world.person('sam');
    const browser = await world.signedIn('sam');
    expect((await browser.api('POST', '/api/page-accounts', { handle: 'club', name: 'Club' })).status).toBe(201);
    expect((await browser.api('POST', '/api/session/act-as', { handle: 'club' })).status).toBe(200);
    await add(browser, 'sam@example.org');
    const code = codeIn((await world.mailsTo('sam@example.org'))[0]);
    expect((await browser.api('POST', '/api/me/address/verify', { code })).status).toBe(200);
    expect((await browser.api('GET', '/api/me')).body).toMatchObject({ user: { handle: 'club' }, address: 'sam@example.org' });
    expect(server().accounts.address(idFor('club'))).toBeNull();
    expect(server().accounts.address(idFor('sam'))?.display).toBe('sam@example.org');
  });

  it('the administrator removes one with remove-address', async () => {
    await setUp();
    await world.person('sam', 'sam@example.org');
    const err: string[] = [];
    const io = { out: () => {}, err: (l: string) => err.push(l) };
    expect(runAdmin(['remove-address', 'sam'], world.hub.config, io)).toBe(0);
    expect(err.at(-1)).toMatch(/Removed the e-mail address of "sam"/);
    expect(runAdmin(['remove-address', 'sam'], world.hub.config, io)).toBe(0);
    expect(err.at(-1)).toMatch(/has no e-mail address/);
    expect(runAdmin(['remove-address', 'nobody'], world.hub.config, io)).toBe(1);
    expect((await signIn('sam@example.org')).status).toBe(401);
    expect((await signIn('sam')).status).toBe(200);
  });
});
