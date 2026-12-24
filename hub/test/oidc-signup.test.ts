// Accounts without a password, made through an identity provider: an identity no account has, at a
// sign-in, waits in its signed cookie for the open sign-up or for the invitation whose page started
// the flow, and the account is made with it (and with no password) in one transaction.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { HubConfig } from '../src/config.ts';
import { createInvite, idFor, removeTempDirs, tempDir } from './helpers.ts';
import { Browser, codeIn, PASSWORD, type MailWorld } from './mail-world.ts';
import { callback, createOidcWorld, failed, PENDING_COOKIE, sayAddress, signInWith, where } from './oidc-world.ts';
import type { OidcStandIn } from './oidc-stand-in.ts';

let opened: Awaited<ReturnType<typeof createOidcWorld>> | null = null;
afterEach(async () => {
  await opened?.close();
  opened = null;
});
afterAll(removeTempDirs);

const w = (): MailWorld => opened!.world;
const server = () => w().hub.context.server!;

async function setUp(options: { mailProven?: boolean; config?: Partial<HubConfig> } = {}): Promise<OidcStandIn> {
  opened = await createOidcWorld({ mailProven: options.mailProven, world: { config: { registration: 'open', workspaceMode: 'byo', ...options.config } } });
  return opened.standIn;
}

const row = (handle: string) => server().db.prepare('SELECT password FROM users WHERE id = ?').get(idFor(handle)) as { password: string } | undefined;
const identitiesOf = (handle: string) => server().identities!.store.forUser(idFor(handle)).map((identity) => identity.subject);
const signUp = (browser: Browser, more: Record<string, unknown> = {}) => browser.api('POST', '/api/signup', { handle: 'anna', name: 'Anna', language: 'en', ...more });

/** An unknown identity arrives with a proven address, and waits at the sign-up. */
async function arriveProven(standIn: OidcStandIn, subject = 'subject-of-anna', address = 'anna@example.org', browser = w().browser()): Promise<Browser> {
  sayAddress(standIn, { email: address, email_verified: true });
  expect(where(await signInWith(standIn, browser, subject))).toEqual({ status: 302, location: '/signup?with=example' });
  return browser;
}

/** The mail code for `address` in `browser`, verified. */
async function code(browser: Browser, address: string, invite?: string): Promise<void> {
  expect((await browser.api('POST', '/api/codes', { purpose: 'signup', address, ...(invite ? { invite } : {}) })).status).toBe(202);
  const mails = await w().mailsTo(address);
  expect((await browser.api('POST', '/api/codes/current/verify', { code: codeIn(mails.at(-1)) })).status).toBe(200);
}

describe('an open sign-up through a provider', () => {
  it('with a proven address: no code mail, the address confirmed, no password, one identity; it signs in again, and no password signs it in', async () => {
    const standIn = await setUp({ mailProven: true });
    const browser = w().browser();
    sayAddress(standIn, { email: 'Anna@example.org', email_verified: true });
    const arrived = await signInWith(standIn, browser, 'subject-of-anna');
    expect(where(arrived)).toEqual({ status: 302, location: '/signup?with=example' });
    expect(arrived.cookies.find((cookie) => cookie.startsWith(`${PENDING_COOKIE}=`))).toMatch(/^board_oidc_pending=hs256\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}; Max-Age=900; Path=\/; HttpOnly; SameSite=Lax$/);
    expect((await browser.api('GET', '/api/signup/identity')).body).toEqual({ provider: { id: 'example', name: 'Example ID' }, address: 'Anna@example.org', code: false });
    // The handle can be checked with the identity that waits.
    expect((await browser.api('GET', '/api/signup/handle?handle=anna')).body).toMatchObject({ handle: 'anna', available: true });
    const made = await signUp(browser);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body).toMatchObject({ user: { handle: 'anna', name: 'Anna' }, address: 'Anna@example.org', noPassword: true });
    expect(browser.cookies.has(PENDING_COOKIE)).toBe(false);
    expect(await w().mailsTo('Anna@example.org')).toEqual([]);
    expect(row('anna')!.password).toBe('');
    expect(server().accounts.address(idFor('anna'))?.display).toBe('Anna@example.org');
    expect(identitiesOf('anna')).toEqual(['subject-of-anna']);
    expect((await browser.api('GET', '/api/me')).body.noPassword).toBe(true);
    expect((await browser.api('GET', '/api/signup/identity')).status).toBe(404);
    // Signing in again through the provider.
    const again = w().browser();
    expect(where(await signInWith(standIn, again, 'subject-of-anna'))).toEqual({ status: 302, location: '/' });
    expect((await again.api('GET', '/api/me')).body.user.handle).toBe('anna');
    // Any password answers as an unknown login does, through the same check of the dummy hash.
    const accounts = server().accounts;
    const real = accounts.unknownUserHash.bind(accounts);
    let dummy = 0;
    accounts.unknownUserHash = () => ((dummy += 1), real());
    for (const [login, password] of [['anna', 'any password at all'], ['Anna@example.org', ''], ['nobody-here', 'any password at all']]) {
      const res = await w().browser().api('POST', '/api/session', { login, password });
      expect([login, res.status, res.body.error.code]).toEqual([login, 401, 'bad_credentials']);
    }
    expect(dummy).toBe(3);
  });

  it('where the provider is not mailProven, or does not say the address is verified, the mail code is needed', async () => {
    let standIn = await setUp({ mailProven: false });
    let browser = w().browser();
    sayAddress(standIn, { email: 'anna@example.org', email_verified: true });
    expect(where(await signInWith(standIn, browser, 'subject-of-anna'))).toEqual({ status: 302, location: '/signup?with=example' });
    expect((await browser.api('GET', '/api/signup/identity')).body).toEqual({ provider: { id: 'example', name: 'Example ID' }, address: null, code: true });
    expect((await signUp(browser)).body.error.code).toBe('no_challenge');
    await code(browser, 'anna.code@example.org');
    const made = await signUp(browser);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(server().accounts.address(idFor('anna'))?.display).toBe('anna.code@example.org');
    expect(row('anna')!.password).toBe('');
    expect(identitiesOf('anna')).toEqual(['subject-of-anna']);
    expect(browser.cookies.has(PENDING_COOKIE)).toBe(false);
    expect(browser.cookies.has('board_code')).toBe(false);
    await opened!.close();

    standIn = await setUp({ mailProven: true });
    browser = w().browser();
    sayAddress(standIn, { email: 'bert@example.org', email_verified: 'true' });
    expect(where(await signInWith(standIn, browser, 'subject-of-bert'))).toEqual({ status: 302, location: '/signup?with=example' });
    expect((await browser.api('GET', '/api/signup/identity')).body.address).toBeNull();
    expect((await signUp(browser, { handle: 'bert' })).body.error.code).toBe('no_challenge');
    expect(row('bert')).toBeUndefined();
  });

  it('an address another account has is refused, and the identity is never tied to that account', async () => {
    const standIn = await setUp({ mailProven: true });
    await w().person('bert', 'anna@example.org');
    const browser = await arriveProven(standIn);
    const refused = await signUp(browser);
    expect([refused.status, refused.body.error.code]).toEqual([409, 'address_taken']);
    expect(refused.body.error.message).toContain('add sign-in with Example ID in Settings');
    expect(row('anna')).toBeUndefined();
    expect(identitiesOf('bert')).toEqual([]);
    expect(where(await signInWith(standIn, w().browser(), 'subject-of-anna'))).toEqual({ status: 302, location: '/signup?with=example' });
  });

  it('a handle that is taken, and terms not given, are refused as today', async () => {
    const dir = await tempDir('hub-oidc-terms-');
    const termsFile = path.join(dir, 'terms.md');
    fs.writeFileSync(termsFile, '# Terms\n\nBe kind.\n');
    const hash = createHash('sha256').update(fs.readFileSync(termsFile)).digest('hex');
    const standIn = await setUp({ mailProven: true, config: { termsFile } });
    await w().person('anna');
    const browser = await arriveProven(standIn);
    expect((await signUp(browser, { terms: hash })).body.error.code).toBe('handle_taken');
    expect((await signUp(browser, { handle: 'anne' })).body.error.code).toBe('terms_required');
    expect((await signUp(browser, { handle: 'anne', terms: true })).body.error.code).toBe('terms_required');
    expect((await signUp(browser, { handle: 'anne', terms: hash })).status).toBe(201);
    expect(identitiesOf('anne')).toEqual(['subject-of-anna']);
  });

  it('every limit of an open sign-up holds: MAX_ACCOUNTS at the callback and at the sign-up, MAX_PEOPLE, MAX_SIGNUPS_PER_DAY and the per-client limit', async () => {
    let standIn = await setUp({ mailProven: true, config: { maxAccounts: 2 } });
    await w().person('bert');
    const waiting = await arriveProven(standIn, 'subject-of-anna');
    await w().person('cleo');
    expect((await signUp(waiting)).body.error.code).toBe('accounts_full');
    sayAddress(standIn, { email: 'dora@example.org', email_verified: true });
    expect(where(await signInWith(standIn, w().browser(), 'subject-of-dora'))).toEqual(failed('oidc_full'));
    await opened!.close();

    standIn = await setUp({ mailProven: true, config: { maxPeople: 1 } });
    await w().person('bert');
    sayAddress(standIn, { email: 'anna@example.org', email_verified: true });
    expect(where(await signInWith(standIn, w().browser(), 'subject-of-anna'))).toEqual(failed('oidc_full'));
    await opened!.close();

    standIn = await setUp({ mailProven: true, config: { maxSignupsPerDay: 1 } });
    expect((await signUp(await arriveProven(standIn, 's-1', 'one@example.org'), { handle: 'one' })).status).toBe(201);
    const second = await signUp(await arriveProven(standIn, 's-2', 'two@example.org'), { handle: 'two' });
    expect([second.status, second.body.error.code]).toEqual([429, 'too_many_signups']);
    await opened!.close();

    // Five sign-ups a day from one client address; the sixth is refused.
    standIn = await setUp({ mailProven: true });
    for (let i = 1; i <= 6; i++) {
      const browser = new Browser(w(), '203.0.113.7');
      const made = await signUp(await arriveProven(standIn, `s-${i}`, `p${i}@example.org`, browser), { handle: `person${i}` });
      expect([i, made.status, made.body.error?.code]).toEqual(i <= 5 ? [i, 201, undefined] : [i, 429, 'too_many_attempts']);
    }
  });

  it('the pending cookie changed, ended, or replayed after its account exists', async () => {
    const standIn = await setUp({ mailProven: true });
    // Changed: another subject under the same MAC.
    const changed = await arriveProven(standIn);
    const [, body, mac] = changed.cookies.get(PENDING_COOKIE)!.split('.');
    const pending = JSON.parse(Buffer.from(body!, 'base64url').toString('utf8')) as Record<string, unknown>;
    changed.cookies.set(PENDING_COOKIE, `hs256.${Buffer.from(JSON.stringify({ ...pending, s: 'subject-of-someone-else' })).toString('base64url')}.${mac}`);
    expect((await changed.api('GET', '/api/signup/identity')).status).toBe(404);
    expect((await signUp(changed)).body.error.code).toBe('no_challenge');
    // Ended: sixteen minutes later.
    const ended = await arriveProven(standIn);
    w().clock.advance(16 * 60_000);
    expect((await ended.api('GET', '/api/signup/identity')).status).toBe(404);
    expect((await signUp(ended)).body.error.code).toBe('identity_expired');
    // Replayed: the same cookie once its account was made.
    const first = await arriveProven(standIn);
    const kept = first.cookies.get(PENDING_COOKIE)!;
    expect((await signUp(first)).status).toBe(201);
    const thief = w().browser();
    thief.cookies.set(PENDING_COOKIE, kept);
    const replayed = await signUp(thief, { handle: 'thief' });
    expect([replayed.status, replayed.body.error.code]).toEqual([409, 'identity_taken']);
    expect(row('thief')).toBeUndefined();
    expect(row('anna')).toBeDefined();
  });

  it('an identity that became another account\'s between the callback and the sign-up is refused', async () => {
    const standIn = await setUp({ mailProven: true });
    const browser = await arriveProven(standIn);
    await w().person('bert');
    expect(server().identities!.store.add(idFor('bert'), { provider: 'example', issuer: standIn.issuer, subject: 'subject-of-anna' }).ok).toBe(true);
    const refused = await signUp(browser);
    expect([refused.status, refused.body.error.code]).toEqual([409, 'identity_taken']);
    expect(row('anna')).toBeUndefined();
  });

  it('the account and the identity are made together or not at all', async () => {
    const standIn = await setUp({ mailProven: true });
    const browser = await arriveProven(standIn);
    server().db.exec("CREATE TEMP TRIGGER no_identity BEFORE INSERT ON account_identities BEGIN SELECT RAISE(ABORT, 'refused by the test'); END");
    expect((await signUp(browser)).status).toBe(500);
    expect(row('anna')).toBeUndefined();
    expect(server().accounts.userByAddress('anna@example.org')).toBeNull();
    server().db.exec('DROP TRIGGER no_identity');
    expect((await signUp(browser)).status).toBe(201);
    expect(identitiesOf('anna')).toEqual(['subject-of-anna']);
  });

  it('REGISTRATION=closed: oidc_closed', async () => {
    const standIn = await setUp({ mailProven: true, config: { registration: 'closed' } });
    sayAddress(standIn, { email: 'anna@example.org', email_verified: true });
    const browser = w().browser();
    const answer = await signInWith(standIn, browser, 'subject-of-anna');
    expect(where(answer)).toEqual(failed('oidc_closed'));
    expect(browser.cookies.has(PENDING_COOKIE)).toBe(false);
  });
});

describe('an invitation through a provider', () => {
  /** A hub of invited people, without mail unless asked. */
  async function invited(options: { mail?: boolean } = {}): Promise<OidcStandIn> {
    return setUp({ mailProven: true, config: { registration: 'invite', ...(options.mail ? {} : { mail: null }) } });
  }
  const accept = (browser: Browser, invite: string, more: Record<string, unknown> = {}) => browser.api('POST', `/api/invites/${invite}/accept`, { handle: 'anna', name: 'Anna', ...more });

  it('without an invitation, or with a code that is none: oidc_unknown', async () => {
    const standIn = await invited();
    expect(where(await signInWith(standIn, w().browser(), 'subject-of-anna'))).toEqual(failed('oidc_unknown'));
    expect(where(await signInWith(standIn, w().browser(), 'subject-of-anna', { purpose: 'signin', invite: 'x'.repeat(43) }))).toEqual(failed('oidc_unknown'));
  });

  it('with a valid one and no mail: back to its page, and accepted without a password', async () => {
    const standIn = await invited();
    const invite = createInvite(server().accounts, null);
    const browser = w().browser();
    expect(where(await signInWith(standIn, browser, 'subject-of-anna', { purpose: 'signin', invite }))).toEqual({ status: 302, location: `/invite/${invite}?with=example` });
    expect((await browser.api('GET', '/api/signup/identity')).body).toEqual({ provider: { id: 'example', name: 'Example ID' }, address: null, code: false });
    // The identity waits for this invitation, no other.
    const other = createInvite(server().accounts, null);
    expect((await accept(browser, other)).body.error.code).toBe('identity_mismatch');
    const made = await accept(browser, invite);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.noPassword).toBe(true);
    expect(row('anna')!.password).toBe('');
    expect(identitiesOf('anna')).toEqual(['subject-of-anna']);
    expect(server().accounts.address(idFor('anna'))).toBeNull();
    expect(server().accounts.invite(invite)).toBeNull();
    expect(browser.cookies.has(PENDING_COOKIE)).toBe(false);
    expect(where(await signInWith(standIn, w().browser(), 'subject-of-anna'))).toEqual({ status: 302, location: '/' });
    // Without a password and without an identity that waits: refused as a body without a password.
    expect((await accept(w().browser(), other, { handle: 'cleo' })).body.error.code).toBe('invalid_body');
  });

  it('with a valid one and mail: the mail code runs, and the invitation is accepted without a password', async () => {
    const standIn = await invited({ mail: true });
    const invite = createInvite(server().accounts, null);
    const browser = w().browser();
    expect(where(await signInWith(standIn, browser, 'subject-of-anna', { purpose: 'signin', invite }))).toEqual({ status: 302, location: `/invite/${invite}?with=example` });
    expect((await browser.api('GET', '/api/signup/identity')).body.code).toBe(true);
    expect((await accept(browser, invite)).body.error.code).toBe('address_required');
    expect((await signUp(browser)).body.error.code).toBe('no_challenge');
    await code(browser, 'anna@example.org', invite);
    const made = await signUp(browser);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(row('anna')!.password).toBe('');
    expect(identitiesOf('anna')).toEqual(['subject-of-anna']);
    expect(server().accounts.address(idFor('anna'))?.display).toBe('anna@example.org');
    expect(server().accounts.invite(invite)).toBeNull();
  });

  it('with one already used, or one that ended: oidc_unknown; one that ends after the callback is refused at accepting', async () => {
    const standIn = await invited();
    const used = createInvite(server().accounts, null);
    await accept(w().browser(), used, { handle: 'bert', password: PASSWORD });
    expect(where(await signInWith(standIn, w().browser(), 'subject-of-anna', { purpose: 'signin', invite: used }))).toEqual(failed('oidc_unknown'));
    const ending = createInvite(server().accounts, null);
    server().db.prepare('UPDATE invites SET expires_at = ? WHERE used_at IS NULL').run(new Date(Date.now() - 1000).toISOString());
    expect(where(await signInWith(standIn, w().browser(), 'subject-of-anna', { purpose: 'signin', invite: ending }))).toEqual(failed('oidc_unknown'));
    const late = createInvite(server().accounts, null);
    const browser = w().browser();
    expect(where(await signInWith(standIn, browser, 'subject-of-anna', { purpose: 'signin', invite: late }))).toEqual({ status: 302, location: `/invite/${late}?with=example` });
    const id = server().accounts.invitations().find((invitation) => invitation.state === 'open')!.id;
    server().accounts.withdrawInvitation(id);
    expect((await accept(browser, late)).body.error.code).toBe('invalid_invite');
    expect(row('anna')).toBeUndefined();
  });

  it('a known identity with an invitation in the body just signs in, and leaves the invitation alone', async () => {
    const standIn = await invited();
    await w().person('anna');
    server().identities!.store.add(idFor('anna'), { provider: 'example', issuer: standIn.issuer, subject: 'subject-of-anna' });
    const invite = createInvite(server().accounts, null);
    const browser = w().browser();
    expect(where(await signInWith(standIn, browser, 'subject-of-anna', { purpose: 'signin', invite }))).toEqual({ status: 302, location: '/' });
    expect((await browser.api('GET', '/api/me')).body.user.handle).toBe('anna');
    expect(server().accounts.invite(invite)).not.toBeNull();
    expect(browser.cookies.has(PENDING_COOKIE)).toBe(false);
  });
});

describe('the callback of an unknown identity', () => {
  it('sends to fixed paths only, and the pending identity reaches nothing of the address but its provider', async () => {
    const standIn = await setUp({ mailProven: true });
    const browser = w().browser();
    sayAddress(standIn, { email: 'anna@example.org', email_verified: true });
    standIn.subject = 'subject-of-anna';
    const started = await browser.api('POST', '/api/signin/oidc/example', { purpose: 'signin' });
    const answer = await callback(browser, await standIn.visit(started.body.url, { extra: { return_to: 'https://evil.example/' } }));
    expect(where(answer)).toEqual({ status: 302, location: '/signup?with=example' });
  });
});
