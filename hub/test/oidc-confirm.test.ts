// Where the password is asked again, for an account without one: it confirms through a provider it
// has (POST /api/me/confirm/:provider), and the one request after it passes, within five minutes.

import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { parseMcpSettings } from '../src/mcp-settings.ts';
import { DEFAULT_PASSKEY_ALGORITHMS } from '../src/passkey-settings.ts';
import { hashSecret } from '../src/secrets.ts';
import { CONFIRM_RETURNS, type ConfirmReturn } from '../src/shared/types.ts';
import { idFor, removeTempDirs } from './helpers.ts';
import { createMailWorld, PASSWORD, type Browser, type MailWorld } from './mail-world.ts';
import { APP_REDIRECT, pkce } from './mcp-world.ts';
import { callback, createOidcWorld, failed, sayAddress, signInWith, where, type Answer } from './oidc-world.ts';
import { OidcStandIn } from './oidc-stand-in.ts';
import { BASE } from './world.ts';

let opened: Awaited<ReturnType<typeof createOidcWorld>> | null = null;
afterEach(async () => {
  await opened?.close();
  opened = null;
});
afterAll(removeTempDirs);

const w = (): MailWorld => opened!.world;
const server = () => w().hub.context.server!;

async function setUp(config: Record<string, unknown> = {}): Promise<OidcStandIn> {
  opened = await createOidcWorld({
    mailProven: true,
    others: 1,
    world: { config: { registration: 'open', workspaceMode: 'byo', pages: true, passkeys: { algorithms: [...DEFAULT_PASSKEY_ALGORITHMS] }, ...config } },
  });
  return opened.standIn;
}

/** An account made through the provider, without a password, signed in on the browser it was made in. */
async function passwordless(standIn: OidcStandIn, handle = 'anna'): Promise<Browser> {
  const browser = w().browser();
  sayAddress(standIn, { email: `${handle}@example.org`, email_verified: true });
  expect(where(await signInWith(standIn, browser, `subject-of-${handle}`))).toEqual({ status: 302, location: '/signup?with=example' });
  const made = await browser.api('POST', '/api/signup', { handle, name: handle, language: 'en' });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  expect(made.body.noPassword).toBe(true);
  return browser;
}

const startConfirm = (browser: Browser, back: string, provider = 'example') => browser.api('POST', `/api/me/confirm/${provider}`, { return: back });

/** Confirms in `browser` as whoever `subject` is at the provider. */
async function confirm(standIn: OidcStandIn, browser: Browser, back: ConfirmReturn, subject = 'subject-of-anna', at: Browser = browser): Promise<Answer> {
  standIn.subject = subject;
  const started = await startConfirm(browser, back);
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  const url = new URL(started.body.url);
  expect([url.searchParams.get('prompt'), url.searchParams.get('max_age')]).toEqual(['login', '0']);
  if (at !== browser) at.cookies.set('board_oidc', browser.cookies.get('board_oidc')!);
  return callback(at, await standIn.visit(started.body.url));
}

type Call = () => Promise<{ status: number; body: any }>;

/** Refused without a confirmation (with or without a password sent), passes after one, and the same mark passes no second request. */
async function asksAgain(standIn: OidcStandIn, browser: Browser, back: ConfirmReturn, call: (password?: string) => ReturnType<Call>, ok: number, again = true): Promise<void> {
  for (const password of [undefined, PASSWORD]) {
    const refused = await call(password);
    expect([back, refused.status, refused.body.error?.code]).toEqual([back, 401, 'confirmation_required']);
  }
  expect(where(await confirm(standIn, browser, back))).toEqual({ status: 302, location: CONFIRM_RETURNS[back] });
  const passed = await call();
  expect([back, passed.status], JSON.stringify(passed.body)).toEqual([back, ok]);
  if (again) {
    const second = await call();
    expect([back, second.status, second.body.error?.code]).toEqual([back, 401, 'confirmation_required']);
  }
}

const withPassword = (password?: string, more: Record<string, unknown> = {}) => ({ ...more, ...(password === undefined ? {} : { password }) });

describe('an account without a password, where the password is asked again', () => {
  it('each place: refused without a confirmation, passes after one, once', async () => {
    const standIn = await setUp({ admins: ['anna'] });
    const anna = await passwordless(standIn);
    await w().person('bert');
    expect(server().accounts.createPageAccount('annaclub', 'Anna Club', idFor('anna'), 5).ok).toBe(true);
    await asksAgain(standIn, anna, 'workspace', (p) => anna.api('POST', '/api/me/workspace/token', withPassword(p)), 201);
    await asksAgain(standIn, anna, 'connectors', (p) => anna.api('POST', '/api/connectors', withPassword(p, { name: 'home' })), 201);
    const connector = (await anna.api('GET', '/api/connectors')).body.connectors[0].id as string;
    await asksAgain(standIn, anna, 'connectors', (p) => anna.api('POST', `/api/connectors/${connector}/token`, withPassword(p)), 201);
    await asksAgain(standIn, anna, 'connectors', (p) => anna.api('DELETE', `/api/connectors/${connector}`, withPassword(p)), 200, false);
    await asksAgain(standIn, anna, 'workspace', (p) => anna.api('DELETE', '/api/me/workspace/token', withPassword(p)), 200);
    await asksAgain(standIn, anna, 'address', (p) => anna.api('POST', '/api/me/address', withPassword(p, { address: 'anna.new@example.org' })), 202);
    await asksAgain(standIn, anna, 'passkeys', (p) => anna.api('POST', '/api/passkeys/registration', withPassword(p)), 200);
    await asksAgain(standIn, anna, 'sign-ins', (p) => anna.api('POST', '/api/me/identities/other1', withPassword(p)), 200);
    await asksAgain(standIn, anna, 'page-accounts', (p) => anna.api('DELETE', '/api/page-accounts/annaclub', withPassword(p, { handle: 'annaclub' })), 202, false);
    await asksAgain(standIn, anna, 'accounts', (p) => anna.api('DELETE', '/api/admin/accounts/bert', withPassword(p, { handle: 'bert' })), 202, false);
    const cleo = await passwordless(standIn, 'cleo');
    standIn.subject = 'subject-of-cleo';
    for (const password of [undefined, PASSWORD]) expect((await cleo.api('DELETE', '/api/me', withPassword(password, { handle: 'cleo' }))).body.error.code).toBe('confirmation_required');
    expect(where(await confirm(standIn, cleo, 'account', 'subject-of-cleo'))).toEqual({ status: 302, location: '/settings/account' });
    expect((await cleo.api('DELETE', '/api/me', { handle: 'cleo' })).status).toBe(202);
  });

  it('letting an app in (apps with access): refused without a confirmation, passes after one, once', async () => {
    const standIn = await setUp({ mcp: parseMcpSettings(true, undefined, BASE) });
    const anna = await passwordless(standIn);
    const made = server().oauth!.register({ name: 'Test app', redirectUris: [APP_REDIRECT], authMethod: 'none' });
    if (made === 'full') throw new Error('full');
    const query = new URLSearchParams({ response_type: 'code', client_id: made.client.id, redirect_uri: APP_REDIRECT, code_challenge: pkce().challenge, code_challenge_method: 'S256' }).toString();
    await asksAgain(standIn, anna, 'apps', (p) => anna.api('POST', '/api/oauth/authorization', withPassword(p, { query, allow: true })), 200);
    expect(server().oauth!.grants(idFor('anna'))).toEqual([]);
  });

  it('a confirmation with another person\'s account at the provider confirms nothing', async () => {
    const standIn = await setUp();
    const anna = await passwordless(standIn);
    await passwordless(standIn, 'bert');
    for (const subject of ['subject-of-bert', 'subject-of-a-stranger']) expect(where(await confirm(standIn, anna, 'address', subject))).toEqual(failed('oidc_failed'));
    expect((await anna.api('POST', '/api/me/address', { address: 'x@example.org' })).body.error.code).toBe('confirmation_required');
  });

  it('a confirmation that comes back in another session confirms neither', async () => {
    const standIn = await setUp();
    const anna = await passwordless(standIn);
    const other = w().browser();
    expect(where(await signInWith(standIn, other, 'subject-of-anna'))).toEqual({ status: 302, location: '/' });
    expect(where(await confirm(standIn, anna, 'address', 'subject-of-anna', other))).toEqual(failed('oidc_failed'));
    for (const browser of [anna, other]) expect((await browser.api('POST', '/api/me/address', { address: 'x@example.org' })).body.error.code).toBe('confirmation_required');
  });

  it('a provider that says when the person signed in: a sign-in within the flow passes, an earlier one is stale, a token without it passes, one that is no number is refused', async () => {
    const standIn = await setUp();
    const anna = await passwordless(standIn);
    const now = () => Math.floor(w().clock.now / 1000);
    const asks = () => anna.api('POST', '/api/me/address', { address: 'anna.new@example.org' });
    // Fresh: the person signed in at the provider just now; and within the clock's leeway before the start.
    for (const ago of [0, 50]) {
      sayAddress(standIn, { auth_time: now() - ago });
      expect([ago, where(await confirm(standIn, anna, 'address'))]).toEqual([ago, { status: 302, location: '/settings/e-mail-address' }]);
      expect((await asks()).status).toBe(202);
    }
    // Stale: the provider let a sign-in of an hour ago stand.
    sayAddress(standIn, { auth_time: now() - 3600 });
    expect(where(await confirm(standIn, anna, 'address'))).toEqual(failed('oidc_stale'));
    expect(anna.cookies.has('board_confirm')).toBe(false);
    expect((await asks()).body.error.code).toBe('confirmation_required');
    // Not a number: refused as a claim.
    sayAddress(standIn, { auth_time: String(now()) });
    expect(where(await confirm(standIn, anna, 'address'))).toEqual(failed('oidc_failed'));
    expect(w().log).toContain('oidc.refused provider=example reason=auth_time');
    expect((await asks()).body.error.code).toBe('confirmation_required');
    // Absent: taken as it is.
    sayAddress(standIn, {});
    expect(where(await confirm(standIn, anna, 'address'))).toEqual({ status: 302, location: '/settings/e-mail-address' });
    expect((await asks()).status).toBe(202);
  });

  it('a confirmation lasts five minutes', async () => {
    const standIn = await setUp();
    const anna = await passwordless(standIn);
    expect(where(await confirm(standIn, anna, 'address'))).toEqual({ status: 302, location: '/settings/e-mail-address' });
    w().clock.advance(5 * 60_000 + 1);
    expect((await anna.api('POST', '/api/me/address', { address: 'x@example.org' })).body.error.code).toBe('confirmation_required');
  });

  it('the mark goes when the session ends, and its cookie with it', async () => {
    const standIn = await setUp();
    const anna = await passwordless(standIn);
    const hash = hashSecret(anna.cookies.get('board_session')!);
    expect(where(await confirm(standIn, anna, 'address'))).toEqual({ status: 302, location: '/settings/e-mail-address' });
    const value = anna.cookies.get('board_confirm')!;
    expect(value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await anna.api('DELETE', '/api/session');
    expect(anna.cookies.has('board_confirm')).toBe(false);
    expect(server().identities!.confirmations.take(hash, idFor('anna'), 'address', value)).toBe(false);
  });

  it('the confirmation\'s cookie: __Host-, Secure, HttpOnly, Lax and five minutes on https; without __Host- and Secure on http; ended by the request that used it', async () => {
    const standIn = await setUp();
    const anna = await passwordless(standIn);
    const answer = await confirm(standIn, anna, 'address');
    expect(answer.cookies.find((c) => c.startsWith('board_confirm='))).toMatch(/^board_confirm=[A-Za-z0-9_-]{43}; Max-Age=300; Path=\/; HttpOnly; SameSite=Lax$/);
    const used = await anna.request('POST', '/api/me/address', { address: 'anna.new@example.org' });
    expect(used.status).toBe(202);
    expect(used.headers.getSetCookie().find((c) => c.startsWith('board_confirm='))).toMatch(/^board_confirm=; Max-Age=0; Path=\/; HttpOnly; SameSite=Lax$/);
    await opened!.close();
    opened = null;
    const secure = await setUp({ publicOrigin: 'https://board.example.org' });
    const bert = await passwordless(secure, 'bert');
    const back = await confirm(secure, bert, 'address', 'subject-of-bert');
    expect(back.cookies.find((c) => c.startsWith('__Host-board_confirm='))).toMatch(/^__Host-board_confirm=[A-Za-z0-9_-]{43}; Max-Age=300; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
  });

  it('a copy of the session cookie in another browser takes no confirmation and uses none up', async () => {
    const standIn = await setUp();
    const anna = await passwordless(standIn);
    const thief = w().browser();
    thief.cookies.set('board_session', anna.cookies.get('board_session')!);
    const asks = () => thief.api('POST', '/api/me/address', { address: 'thief@example.org' });
    expect((await asks()).body.error.code).toBe('confirmation_required');
    expect(where(await confirm(standIn, anna, 'address'))).toEqual({ status: 302, location: '/settings/e-mail-address' });
    // Asked in a loop the moment the person confirmed: nothing passes, and nothing is used up.
    for (let i = 0; i < 3; i++) expect((await asks()).body.error.code).toBe('confirmation_required');
    // A made-up confirmation cookie neither.
    thief.cookies.set('board_confirm', 'x'.repeat(43));
    expect((await asks()).body.error.code).toBe('confirmation_required');
    expect((await anna.api('POST', '/api/me/address', { address: 'anna.new@example.org' })).status).toBe(202);
    expect((await anna.api('POST', '/api/me/address', { address: 'anna.new@example.org' })).body.error.code).toBe('confirmation_required');
  });

  it('a confirmation counts only for its own place, and a request for another place leaves it', async () => {
    const standIn = await setUp();
    const anna = await passwordless(standIn);
    expect(where(await confirm(standIn, anna, 'address'))).toEqual({ status: 302, location: '/settings/e-mail-address' });
    const deleted = await anna.api('DELETE', '/api/me', { handle: 'anna' });
    expect([deleted.status, deleted.body.error?.code]).toEqual([401, 'confirmation_required']);
    expect((await anna.api('POST', '/api/me/workspace/token', {})).body.error.code).toBe('confirmation_required');
    expect(server().accounts.beingDeleted(idFor('anna'))).toBe(false);
    expect((await anna.api('POST', '/api/me/address', { address: 'anna.new@example.org' })).status).toBe(202);
  });

  it('an account with a password confirms with it: it starts no confirmation, and a mark does not let it through', async () => {
    const standIn = await setUp();
    await w().person('bert');
    const bert = await w().signedIn('bert');
    server().identities!.store.add({ userId: idFor('bert'), provider: 'example', issuer: standIn.issuer, subject: 'subject-of-bert' });
    const started = await startConfirm(bert, 'address');
    expect([started.status, started.body.error.code]).toEqual([409, 'has_password']);
    expect(bert.cookies.has('board_oidc')).toBe(false);
    bert.cookies.set('board_confirm', server().identities!.confirmations.mark(hashSecret(bert.cookies.get('board_session')!), idFor('bert'), 'address'));
    expect((await bert.api('POST', '/api/me/address', { address: 'x@example.org' })).body.error.code).toBe('password_required');
    expect((await bert.api('POST', '/api/me/address', { address: 'x@example.org', password: PASSWORD })).status).toBe(202);
  });

  it('a return key outside the list, or a provider the account does not have, is refused at the start', async () => {
    const standIn = await setUp();
    const anna = await passwordless(standIn);
    for (const back of ['https://evil.example/', '/settings/look', 'look', '']) {
      const res = await startConfirm(anna, back);
      expect([back, res.status, res.body.error.code]).toEqual([back, 400, 'invalid_body']);
    }
    const other = await startConfirm(anna, 'address', 'other1');
    expect([other.status, other.body.error.code]).toEqual([409, 'no_sign_in']);
    expect(anna.cookies.has('board_oidc')).toBe(false);
  });

  it('the last sign-in cannot be removed; a second provider is added after a confirmation, and then one of them can go', async () => {
    const standIn = await setUp();
    const other = opened!.others[0]!;
    const anna = await passwordless(standIn);
    const first = (await anna.api('GET', '/api/me/identities')).body.identities[0].id as string;
    const last = await anna.api('DELETE', `/api/me/identities/${first}`);
    expect([last.status, last.body.error.code]).toEqual([409, 'last_sign_in']);
    expect((await anna.api('POST', '/api/me/identities/other1', {})).body.error.code).toBe('confirmation_required');
    expect(where(await confirm(standIn, anna, 'sign-ins'))).toEqual({ status: 302, location: '/settings/sign-ins' });
    const started = await anna.api('POST', '/api/me/identities/other1', {});
    expect(started.status).toBe(200);
    other.subject = 'anna-at-other';
    expect(where(await callback(anna, await other.visit(started.body.url)))).toEqual({ status: 302, location: '/settings/sign-ins' });
    expect((await anna.api('GET', '/api/me/identities')).body.identities.map((i: { provider: string }) => i.provider).sort()).toEqual(['example', 'other1']);
    expect((await anna.api('DELETE', `/api/me/identities/${first}`)).status).toBe(200);
    expect(where(await signInWith(other, w().browser(), 'anna-at-other', { purpose: 'signin' }, 'other1'))).toEqual({ status: 302, location: '/' });
  });

  it('at start, the log counts the accounts without a password that have no sign-in that is available, and names none', async () => {
    const standIn = await setUp();
    await passwordless(standIn);
    await passwordless(standIn, 'bert');
    await w().person('cleo');
    const stranded = () => w().log.filter((line) => line.startsWith('oidc.stranded'));
    expect(stranded()).toEqual([]);
    const dataDir = w().dataDir;
    // Restarted with another provider only: both lost their way in.
    await w().close();
    const other = await OidcStandIn.start();
    opened!.others.push(other);
    opened!.world = await createMailWorld({ config: { oidc: { providers: [other.provider('other', 'Other ID')] } }, hub: { dataDir } as never });
    expect(stranded()).toEqual(['oidc.stranded accounts=2']);
    // Restarted with the provider back: nobody.
    await w().close();
    opened!.world = await createMailWorld({ config: { oidc: { providers: [standIn.provider()] } }, hub: { dataDir } as never });
    expect(stranded()).toEqual([]);
    // Restarted without OIDC_FILE: both again.
    await w().close();
    opened!.world = await createMailWorld({ hub: { dataDir } as never });
    expect(stranded()).toEqual(['oidc.stranded accounts=2']);
  });

  it('it sets a password by the mail code, which is a reset: its identities go with it', async () => {
    const standIn = await setUp();
    await passwordless(standIn);
    const browser = w().browser();
    expect((await browser.api('POST', '/api/codes', { purpose: 'reset', address: 'anna@example.org' })).status).toBe(202);
    const mails = await w().mailsTo('anna@example.org');
    const code = /^(\d{4}) (\d{4}) /.exec(mails.at(-1)!.subject)!;
    expect((await browser.api('POST', '/api/codes/current/verify', { code: `${code[1]}${code[2]}` })).status).toBe(200);
    const set = await browser.api('POST', '/api/password-reset', { password: 'a new password for anna' });
    expect(set.status).toBe(200);
    expect(set.body.noPassword).toBeUndefined();
    expect(server().identities!.store.forUser(idFor('anna'))).toEqual([]);
    expect((await w().browser().api('POST', '/api/session', { login: 'anna', password: 'a new password for anna' })).status).toBe(200);
  });
});
