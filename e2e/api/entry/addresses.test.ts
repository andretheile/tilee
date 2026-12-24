// The e-mail address of an account: signing in with it as with the handle, setting one and changing it, and
// a new password by it. The way from nothing to a new password is in forgotten-password.test.ts.

import { afterEach, describe, expect, it } from 'vitest';
import { codeIn, createMailWorld, PASSWORD, type Browser, type MailWorld, type MailWorldOptions } from '../support/mail-world.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

afterEach(closeWorlds);

let world: MailWorld;
const start = async (options?: MailWorldOptions) => (world = await createMailWorld(options));

const signIn = (login: string, password = PASSWORD, browser: Browser = world.browser()) => browser.api('POST', '/api/session', { login, password });
const status = async (...how: Parameters<typeof signIn>) => (await signIn(...how)).status;
const newestCode = async (address: string) => codeIn((await world.mailsTo(address)).at(-1));

describe('the page to sign in', () => {
  it('asks for an address once somebody has one', async () => {
    await start();
    const options = async () => (await world.api('GET', '/api/signin/options')).body;
    const before = await options();
    expect(before).toEqual({ addresses: false, codes: true, privacy: false, imprint: false, appName: 'Example', registration: 'invite', workspaceMode: 'provisioned', accountsLeft: null, pages: true });
    await world.person('anna', 'anna@example.org');
    expect(await options()).toEqual({ ...before, addresses: true });
    // Whoever is asked for one should find out what becomes of it: the operator is told.
    expect(world.logged('mail.no-privacy-notice')).toEqual([expect.stringContaining('PRIVACY_FILE')]);
  });
});

describe('signing in', () => {
  it('goes with the address in any case, or with the handle', async () => {
    await start();
    await world.person('anna', 'Anna@example.org');
    for (const login of ['anna@example.org', ' ANNA@EXAMPLE.ORG ', 'anna', 'Anna', '@anna']) {
      const { status, body } = await signIn(login);
      expect([login, status, body.user?.handle, body.address]).toEqual([login, 200, 'anna', 'Anna@example.org']);
    }
    for (const login of ['anna@example.com', '@@anna']) expect([login, await status(login)]).toEqual([login, 401]);
    expect((await signIn('anna@example.org', 'wrong')).body.error.code).toBe('bad_credentials');
    for (const body of [{ password: PASSWORD }, { handle: 'anna', password: PASSWORD }]) {
      expect((await world.browser().api('POST', '/api/session', body)).body.error).toEqual({ code: 'invalid_body', message: expect.stringMatching(/^login: /) });
    }
  });

  it('goes with the full address on this server, and with none on another', async () => {
    await start({ env: { PUBLIC_ORIGIN: 'https://board.example.org' } });
    await world.person('anna', 'anna@example.org');
    for (const login of ['anna@board.example.org', '@Anna@Board.example.org', 'anna@board.example.org:443']) {
      const { status, body } = await signIn(login);
      expect([login, status, body.user?.handle, body.server]).toEqual([login, 200, 'anna', 'board.example.org']);
    }
    for (const login of ['anna@board.example.org:4400', 'anna@other.example.org']) expect([login, await status(login)]).toEqual([login, 401]);
    // A mail address that reads the same comes first, for it was proven; the handle still signs its person in.
    await world.person('bob', 'anna@board.example.org');
    expect((await signIn('anna@board.example.org')).body.user.handle).toBe('bob');
    expect((await signIn('anna')).body.user.handle).toBe('anna');
  });

  it('counts failures for each login as it was given: every spelling of it is one, the handle another', async () => {
    await start();
    await world.person('anna', 'anna@example.org');
    const here = new URL(world.origin).host;
    for (const spellings of [['anna@example.org', ' ANNA@Example.org '], [`anna@${here}`, `@Anna@${here.toUpperCase()}`], ['anna', '@ANNA'], ['nobody@example.org', 'NOBODY@example.org']]) {
      const browser = world.browser();
      for (let i = 0; i < 5; i++) expect([spellings, await status(spellings[i % 2]!, 'wrong', browser)]).toEqual([spellings, 401]);
      for (const login of spellings) {
        const refused = await signIn(login, PASSWORD, browser);
        expect([login, refused.status, refused.body.error.code, Number(refused.headers.get('retry-after')) > 0]).toEqual([login, 429, 'too_many_attempts', true]);
      }
      // Any other way to write who it is has a count of its own, and so has another address on the network.
      const others = ['anna@example.org', `anna@${here}`, 'anna'].filter((login) => !spellings.includes(login));
      expect([spellings, await status(others[0]!, PASSWORD, browser)]).toEqual([spellings, 200]);
      if (spellings[0] !== 'nobody@example.org') expect(await status(spellings[0]!)).toBe(200);
    }
  });
});

describe('setting an address', () => {
  const add = (browser: Browser, address: string, password = PASSWORD, more: Record<string, unknown> = {}) => browser.api('POST', '/api/me/address', { address, password, ...more });
  const verify = (browser: Browser, code: string) => browser.api('POST', '/api/me/address/verify', { code });

  it('takes the password and a code to the address, which signs in from then on', async () => {
    await start();
    await world.person('sam');
    const browser = await world.signedIn('sam');
    const mine = async () => (await browser.api('GET', '/api/me')).body.address;
    expect(await mine()).toBeNull();
    const asked = await add(browser, 'Sam@Example.org');
    expect([asked.status, asked.body]).toEqual([202, { address: 'Sam@example.org', expiresAt: expect.any(String), resendAt: expect.any(String), sendsLeft: 2 }]);
    const [mail] = await world.mailsTo('sam@example.org');
    expect(mail!.text).toContain('here is the code to confirm this address for your Example board:');
    await world.pass(30_000);
    expect((await browser.api('POST', '/api/me/address/resend')).body.sendsLeft).toBe(1);
    const code = await newestCode('sam@example.org');
    expect(code).toBe(codeIn(mail));
    expect((await verify(browser, 'nope')).body).toMatchObject({ error: { code: 'wrong_code' }, triesLeft: 4 });
    expect(await mine()).toBeNull();
    const done = await verify(browser, code);
    expect([done.status, done.body, await mine()]).toEqual([200, { address: 'Sam@example.org' }, 'Sam@example.org']);
    expect(await status('sam@example.org')).toBe(200);
    expect((await verify(browser, code)).body.error.code).toBe('no_challenge');
  });

  it('is the session’s that asked', async () => {
    await start();
    await world.person('sam');
    const [asked, other] = [await world.signedIn('sam'), await world.signedIn('sam')];
    await add(asked, 'sam@example.org');
    const code = await newestCode('sam@example.org');
    expect((await verify(other, code)).body.error.code).toBe('no_challenge');
    expect((await other.api('POST', '/api/me/address/resend')).body.error.code).toBe('no_challenge');
    expect((await verify(asked, code)).status).toBe(200);
  });

  it('with a wrong password is a failed sign-in of the person', async () => {
    await start();
    await world.person('sam', 'sam@example.org');
    const browser = await world.signedIn('sam');
    for (let i = 0; i < 4; i++) expect((await add(browser, 'new@example.org', 'not the password')).body.error.code).toBe('bad_credentials');
    expect(await status('sam', 'not the password', browser)).toBe(401);
    expect((await add(browser, 'new@example.org')).body.error.code).toBe('too_many_attempts');
    expect([await status('sam', PASSWORD, browser), await status('sam@example.org', PASSWORD, browser)]).toEqual([429, 200]);
    await world.settled();
    expect(world.relay.mails).toEqual([]);
  });

  it('is refused without a session, for the same address, for none at all, and for one that has had too many codes', async () => {
    await start();
    await world.person('sam', 'sam@example.org');
    const browser = await world.signedIn('sam');
    const refusal = ({ status, body }: Awaited<ReturnType<typeof add>>) => [status, body.error.code];
    expect((await add(world.browser(), 'new@example.org')).status).toBe(401);
    expect(refusal(await add(browser, 'not an address'))).toEqual([400, 'invalid_address']);
    expect(refusal(await add(browser, 'SAM@example.org'))).toEqual([409, 'same_address']);
    for (let i = 0; i < 5; i++) await world.browser().api('POST', '/api/codes', { purpose: 'reset', address: 'busy@example.org' });
    expect(refusal(await add(browser, 'busy@example.org'))).toEqual([429, 'too_many_codes']);
    const without = await createWorld();
    await without.addUser('sam', 'Sam', { password: PASSWORD });
    const off = await without.api('POST', '/api/me/address', { as: 'sam', body: { address: 'sam@example.org', password: PASSWORD } });
    expect(refusal(off)).toEqual([409, 'codes_off']);
  });

  it('tells the earlier one that it no longer signs in, with the new one hidden', async () => {
    await start();
    await world.person('sam', 'sam@example.org');
    const browser = await world.signedIn('sam');
    await add(browser, 'samuel@example.com', PASSWORD, { language: 'en' });
    expect((await verify(browser, await newestCode('samuel@example.com'))).body).toEqual({ address: 'samuel@example.com' });
    const [told] = await world.mailsTo('sam@example.org');
    expect([told!.subject, told!.text]).toEqual([
      'Your Example sign-in address was changed',
      "The e-mail address of the Example board @sam was changed to s•••@example.com. If you did this, there is nothing to do. If you didn't, ask the person who runs Example for help at once.\n\nThis address doesn't receive replies. Questions? Ask the person who invited you to Example.\n",
    ]);
    expect([await status('sam@example.org'), await status('samuel@example.com')]).toEqual([401, 200]);
  });

  it('is the person’s, also while they act for a page account', async () => {
    await start();
    await world.person('sam');
    const browser = await world.signedIn('sam');
    expect((await browser.api('POST', '/api/page-accounts', { handle: 'club', name: 'Club' })).status).toBe(201);
    expect((await browser.api('POST', '/api/session/act-as', { handle: 'club' })).status).toBe(200);
    await add(browser, 'sam@example.org');
    expect((await verify(browser, await newestCode('sam@example.org'))).status).toBe(200);
    expect((await browser.api('GET', '/api/me')).body).toMatchObject({ user: { handle: 'club' }, address: 'sam@example.org' });
    expect((await signIn('sam@example.org')).body.user.handle).toBe('sam');
  });

  it('is taken back by the administrator', async () => {
    await start();
    await world.person('sam', 'sam@example.org');
    const remove = async (handle: string) => {
      const { code, err } = await world.tryAdmin('remove-address', handle);
      return [code, err.at(-1)];
    };
    expect(await remove('sam')).toEqual([0, expect.stringMatching(/Removed the e-mail address of "sam"/)]);
    expect(await remove('sam')).toEqual([0, expect.stringMatching(/has no e-mail address/)]);
    expect((await remove('nobody'))[0]).toBe(1);
    expect([await status('sam@example.org'), await status('sam')]).toEqual([401, 200]);
  });
});

describe('a new password by mail', () => {
  const NEW = 'a brand new password';
  const reset = async (browser: Browser, password = NEW) => {
    const { status, body } = await browser.api('POST', '/api/password-reset', { password });
    return [status, body.error?.code];
  };
  /** A browser that typed the code for `address`. */
  const proven = async (address: string) => {
    const browser = world.browser();
    await browser.api('POST', '/api/codes', { purpose: 'reset', address, language: 'en' });
    const { body } = await browser.api('POST', '/api/codes/current/verify', { code: await newestCode(address) });
    expect(body.handle).toBe('anna');
    return browser;
  };

  it('names the account to who typed the code, and is told in the language of the account', async () => {
    await start();
    await world.person('anna', 'anna@example.org');
    await (await world.signedIn('anna')).api('PUT', '/api/me', { language: 'de' });
    const browser = await proven('anna@example.org');
    expect((await browser.api('GET', '/api/codes/current')).body).toMatchObject({ state: 'verified', handle: 'anna', purpose: 'reset' });
    expect(await reset(browser)).toEqual([200, undefined]);
    expect([...browser.cookies.keys()]).toEqual(['board_session']);
    const told = (await world.mailsTo('anna@example.org')).at(-1)!;
    expect([told.subject, told.text]).toEqual(['Dein Passwort für Example wurde geändert', expect.stringContaining('Das Passwort des Boards @anna bei Example wurde gerade geändert')]);
    expect(told.text).not.toMatch(/https?:/);
  });

  it('needs a code, and the address must still be the account’s', async () => {
    await start();
    await world.person('anna', 'anna@example.org');
    expect(await reset(world.browser())).toEqual([404, 'no_challenge']);
    const browser = await proven('anna@example.org');
    await world.admin('remove-address', 'anna');
    expect(await reset(browser)).toEqual([404, 'no_challenge']);
    expect(await status('anna')).toBe(200);
  });

  it('goes to nobody without an address; there is the administrator’s link', async () => {
    await start();
    await world.person('olga');
    expect((await world.browser().api('POST', '/api/codes', { purpose: 'reset', address: 'olga@example.org' })).status).toBe(202);
    expect(await world.mailsTo('olga@example.org')).toEqual([]);
    expect(await world.admin('reset-password', 'olga')).toMatch(/\/reset\/[\w-]{43}$/m);
  });
});
