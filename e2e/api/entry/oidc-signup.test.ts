// An account made with another service, without a password: somebody whom no account knows comes back from
// the provider, and who they are there waits in a signed cookie of their browser until they have chosen a
// handle, on a server open to all or with the invitation they came with.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from '../support/folders.ts';
import { sha256 } from '../support/hash.ts';
import { Browser, codeIn, PASSWORD } from '../support/mail-world.ts';
import { createOidcWorld, failed, saysAddress, type OidcWorld, type OidcWorldOptions } from '../support/oidc-world.ts';
import { hasAccount, invite } from '../support/sign-up.ts';

let world: OidcWorld;
afterEach(() => world.close());

const WAITS = 'board_oidc_pending';
const HOME = '/';
const SIGN_UP = '/signup?with=example';

const refusal = ({ status, body }: { status: number; body: any }) => [status, body.error?.code];
/** Makes the account in a browser that came back, without a password. */
const signUp = (browser: Browser, body: Record<string, unknown> = {}) => browser.api('POST', '/api/signup', { handle: 'anna', name: 'Anna', language: 'en', ...body });
const waiting = (browser: Browser) => browser.api('GET', '/api/signup/identity');
/** Comes back from the provider as somebody new, with an address that the server believes. */
async function arrives(name = 'anna', browser = world.browser()): Promise<Browser> {
  saysAddress(world.provider, `${name}@example.org`);
  expect((await world.signsIn(`subject-of-${name}`, { browser })).location).toBe(SIGN_UP);
  return browser;
}
/** Proves an address with a code, as somebody whose provider says none. */
async function proves(browser: Browser, address: string, invitation?: string): Promise<void> {
  expect((await browser.api('POST', '/api/codes', { purpose: 'signup', address, invite: invitation })).status).toBe(202);
  expect((await browser.api('POST', '/api/codes/current/verify', { code: codeIn((await world.mailsTo(address)).at(-1)) })).status).toBe(200);
}
/** How somebody can sign in: which subjects of the provider, and whether with a password. */
const ways = (handle: string) => ({
  subjects: world.db.prepare('SELECT subject FROM account_identities JOIN users ON users.id = user_id WHERE handle = ?').all(handle).map((row) => row.subject),
  password: (world.db.prepare('SELECT password FROM users WHERE handle = ?').get(handle) as { password: string }).password !== '',
});

describe('on a server open to all', () => {
  const start = async ({ env, ...options }: OidcWorldOptions = {}) => {
    world = await createOidcWorld({ mailProven: true, ...options, env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo', ...env } });
  };

  it('an address that the provider proved needs no code; the account has no password, and signs in with the provider', async () => {
    await start();
    saysAddress(world.provider, 'Anna@example.org');
    const { browser, location, cookies } = await world.signsIn('subject-of-anna');
    expect(location).toBe(SIGN_UP);
    expect(cookies.find((cookie) => cookie.startsWith(`${WAITS}=`))).toMatch(/^board_oidc_pending=hs256\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}; Max-Age=900; Path=\/; HttpOnly; SameSite=Lax$/);
    expect((await waiting(browser)).body).toEqual({ provider: { id: 'example', name: 'Example ID' }, address: 'Anna@example.org', code: false });
    expect((await browser.api('GET', '/api/signup/handle?handle=anna')).body).toMatchObject({ handle: 'anna', available: true });
    const made = await signUp(browser);
    expect([made.status, made.body]).toEqual([201, expect.objectContaining({ user: { handle: 'anna', name: 'Anna' }, address: 'Anna@example.org', noPassword: true })]);
    expect([browser.cookies.has(WAITS), (await waiting(browser)).status]).toEqual([false, 404]);
    expect((await browser.api('GET', '/api/me')).body.noPassword).toBe(true);
    expect(await world.mailsTo('Anna@example.org')).toEqual([]);
    expect(ways('anna')).toEqual({ subjects: ['subject-of-anna'], password: false });
    const again = await world.signsIn('subject-of-anna');
    expect([again.location, (await again.browser.api('GET', '/api/me')).body.user.handle]).toEqual([HOME, 'anna']);
    // Whatever is typed as a password is answered as for somebody who is not there.
    const typed = [];
    for (const [login, password] of [['anna', 'any password at all'], ['Anna@example.org', ''], ['nobody-here', 'any password at all']]) {
      const { status, text } = await world.browser().api('POST', '/api/session', { login, password });
      typed.push([status, text]);
    }
    expect(typed).toEqual(Array(3).fill([401, expect.stringContaining('bad_credentials')]));
    expect(new Set(typed.map(([, text]) => text)).size).toBe(1);
  });

  it('an address that the operator or the provider does not vouch for is proven with a code', async () => {
    await start({ mailProven: false });
    saysAddress(world.provider, 'anna@example.org');
    const { browser } = await world.signsIn('subject-of-anna');
    expect((await waiting(browser)).body).toEqual({ provider: { id: 'example', name: 'Example ID' }, address: null, code: true });
    expect(refusal(await signUp(browser))[1]).toBe('no_challenge');
    await proves(browser, 'anna.code@example.org');
    const made = await signUp(browser);
    expect([made.status, made.body.address]).toEqual([201, 'anna.code@example.org']);
    expect(ways('anna')).toEqual({ subjects: ['subject-of-anna'], password: false });
    expect([browser.cookies.has(WAITS), browser.cookies.has('board_code')]).toEqual([false, false]);
    await world.close();

    await start();
    // Only `true` is a yes, and only an address is one.
    for (const [address, verified] of [['bert@example.org', 'true'], ['bert@example.org', false], ['bert@example.org', undefined], ['not an address', true]] as const) {
      world.provider.claims = (claims) => ({ ...claims, email: address, email_verified: verified });
      const { browser } = await world.signsIn('subject-of-bert');
      expect((await waiting(browser)).body.address).toBeNull();
      expect(refusal(await signUp(browser, { handle: 'bert' }))[1]).toBe('no_challenge');
    }
    expect(hasAccount(world, 'bert')).toBe(false);
  });

  it("an address that has an account is refused, and the account is not opened to whoever says it", async () => {
    await start();
    await world.person('bert', 'anna@example.org');
    const refused = await signUp(await arrives());
    expect(refusal(refused)).toEqual([409, 'address_taken']);
    expect(refused.body.error.message).toContain('Example ID');
    expect(hasAccount(world, 'anna')).toBe(false);
    expect(ways('bert')).toEqual({ subjects: [], password: true });
    // Still somebody new.
    await arrives();
  });

  it('a taken handle and the terms of use are asked for as of everybody', async () => {
    const file = path.join(await tempDir('terms-'), 'terms.md');
    fs.writeFileSync(file, '# Terms\n\nBe kind.\n');
    const terms = sha256('# Terms\n\nBe kind.\n');
    await start({ env: { TERMS_FILE: file } });
    await world.person('anna');
    const browser = await arrives();
    expect(refusal(await signUp(browser, { terms }))[1]).toBe('handle_taken');
    for (const none of [undefined, true]) expect(refusal(await signUp(browser, { handle: 'anne', terms: none }))[1]).toBe('terms_required');
    expect((await signUp(browser, { handle: 'anne', terms })).status).toBe(201);
  });

  it('every limit of an open server holds', async () => {
    await start({ env: { MAX_ACCOUNTS: '2' } });
    await world.person('bert');
    const browser = await arrives();
    await world.person('cleo');
    expect(refusal(await signUp(browser))[1]).toBe('accounts_full');
    expect((await world.signsIn('subject-of-dora')).location).toBe(failed('oidc_full'));
    await world.close();
    await start({ env: { MAX_PEOPLE: '1' } });
    await world.person('bert');
    expect((await world.signsIn('subject-of-anna')).location).toBe(failed('oidc_full'));
    await world.close();
    await start({ env: { MAX_SIGNUPS_PER_DAY: '1' } });
    expect((await signUp(await arrives('one'), { handle: 'one' })).status).toBe(201);
    expect(refusal(await signUp(await arrives('two'), { handle: 'two' }))).toEqual([429, 'too_many_signups']);
    await world.close();
    // Five a day from one client.
    await start();
    for (let i = 1; i <= 6; i++) {
      const made = await signUp(await arrives(`person${i}`, new Browser(world, '203.0.113.7')), { handle: `person${i}` });
      expect([i, ...refusal(made)]).toEqual(i <= 5 ? [i, 201, undefined] : [i, 429, 'too_many_attempts']);
    }
    await world.close();
    await start({ env: { REGISTRATION: 'closed' } });
    const closed = await world.signsIn('subject-of-anna');
    expect([closed.location, closed.browser.cookies.has(WAITS)]).toEqual([failed('oidc_closed'), false]);
  });

  it('who somebody is waits for 15 minutes, cannot be changed, and makes one account', async () => {
    await start();
    const changed = await arrives();
    const [, body, mac] = changed.cookies.get(WAITS)!.split('.');
    const who = JSON.parse(Buffer.from(body!, 'base64url').toString('utf8')) as object;
    changed.cookies.set(WAITS, `hs256.${Buffer.from(JSON.stringify({ ...who, s: 'subject-of-someone-else' })).toString('base64url')}.${mac}`);
    expect((await waiting(changed)).status).toBe(404);
    expect(refusal(await signUp(changed))[1]).toBe('no_challenge');
    const late = await arrives();
    await world.pass(16 * 60_000);
    expect((await waiting(late)).status).toBe(404);
    expect(refusal(await signUp(late))[1]).toBe('identity_expired');
    // In two tabs, and by somebody who has the cookie.
    const [first, second] = [await arrives(), await arrives()];
    const thief = world.browser();
    thief.cookies.set(WAITS, first.cookies.get(WAITS)!);
    expect((await signUp(first)).status).toBe(201);
    for (const browser of [second, thief]) expect(refusal(await signUp(browser, { handle: 'thief' }))).toEqual([409, 'identity_taken']);
    expect(hasAccount(world, 'thief')).toBe(false);
  });

  it('the account and its way in are made together or not at all', async () => {
    await start();
    const browser = await arrives();
    world.db.exec("CREATE TRIGGER no_identity BEFORE INSERT ON account_identities BEGIN SELECT RAISE(ABORT, 'refused by the test'); END");
    expect((await signUp(browser)).status).toBe(500);
    expect(hasAccount(world, 'anna')).toBe(false);
    expect(world.db.prepare('SELECT count(*) AS n FROM account_addresses').get()).toEqual({ n: 0 });
    world.db.exec('DROP TRIGGER no_identity');
    expect((await signUp(browser)).status).toBe(201);
    expect(ways('anna').subjects).toEqual(['subject-of-anna']);
  });
});

describe('with an invitation', () => {
  const start = async (options: OidcWorldOptions = {}) => {
    world = await createOidcWorld({ mailProven: true, ...options });
  };
  const comes = (code: string, browser = world.browser()) => world.signsIn('subject-of-anna', { browser, body: { invite: code } });
  const accept = (browser: Browser, code: string, body: Record<string, unknown> = {}) => browser.api('POST', `/api/invites/${code}/accept`, { handle: 'anna', name: 'Anna', ...body });
  const valid = async (code: string) => (await world.api('GET', `/api/invites/${code}`)).body.valid;

  it('without mail: back on its page, it is accepted without a password, and only that one', async () => {
    await start({ mail: false });
    const [code, other] = [await invite(world), await invite(world)];
    const { browser, location } = await comes(code);
    expect(location).toBe(`/invite/${code}?with=example`);
    expect((await waiting(browser)).body).toEqual({ provider: { id: 'example', name: 'Example ID' }, address: null, code: false });
    expect(refusal(await accept(browser, other))[1]).toBe('identity_mismatch');
    const made = await accept(browser, code);
    expect([made.status, made.body.noPassword, made.body.address, browser.cookies.has(WAITS)]).toEqual([201, true, null, false]);
    expect(ways('anna')).toEqual({ subjects: ['subject-of-anna'], password: false });
    expect([await valid(code), await valid(other)]).toEqual([false, true]);
    expect((await world.signsIn('subject-of-anna')).location).toBe(HOME);
    // Without a password and without a provider there is no way in.
    expect(refusal(await accept(world.browser(), other, { handle: 'cleo' }))[1]).toBe('invalid_body');
  });

  it('with mail: the address is proven with a code first', async () => {
    await start();
    const code = await invite(world);
    const { browser, location } = await comes(code);
    expect([location, (await waiting(browser)).body.code]).toEqual([`/invite/${code}?with=example`, true]);
    expect(refusal(await accept(browser, code))[1]).toBe('address_required');
    expect(refusal(await signUp(browser))[1]).toBe('no_challenge');
    await proves(browser, 'anna@example.org', code);
    const made = await signUp(browser);
    expect([made.status, made.body.address]).toEqual([201, 'anna@example.org']);
    expect(ways('anna')).toEqual({ subjects: ['subject-of-anna'], password: false });
    expect(await valid(code)).toBe(false);
  });

  it('that was never made, was used, ran out or was withdrawn makes no account', async () => {
    await start({ mail: false, env: { ADMINS: 'ruth' } });
    await world.addUser('ruth');
    expect((await world.signsIn('subject-of-anna')).location).toBe(failed('oidc_unknown'));
    expect((await comes('x'.repeat(43))).location).toBe(failed('oidc_unknown'));
    const used = await invite(world);
    expect((await accept(world.browser(), used, { handle: 'bert', password: PASSWORD })).status).toBe(201);
    expect((await comes(used)).location).toBe(failed('oidc_unknown'));
    const old = await invite(world);
    await world.pass(8 * 24 * 60 * 60_000);
    expect((await comes(old)).location).toBe(failed('oidc_unknown'));
    const { invitation, link } = (await world.api('POST', '/api/admin/invitations', { as: 'ruth', body: {} })).body;
    const code = link.split('/').at(-1);
    const { browser, location } = await comes(code);
    expect(location).toBe(`/invite/${code}?with=example`);
    expect((await world.api('DELETE', `/api/admin/invitations/${invitation.id}`, { as: 'ruth' })).status).toBe(200);
    expect(refusal(await accept(browser, code))[1]).toBe('invalid_invite');
    expect(hasAccount(world, 'anna')).toBe(false);
  });

  it('somebody who has an account just signs in, and the invitation stays for another', async () => {
    await start({ mail: false });
    await world.person('anna');
    await world.adds(await world.signedIn('anna'), 'subject-of-anna');
    const code = await invite(world);
    const { browser, location } = await comes(code);
    expect([location, (await browser.api('GET', '/api/me')).body.user.handle, browser.cookies.has(WAITS)]).toEqual([HOME, 'anna', false]);
    expect(await valid(code)).toBe(true);
  });
});
