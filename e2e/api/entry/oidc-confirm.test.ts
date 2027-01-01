// Where the password is asked again, for an account without one: the person confirms at a provider that they
// sign in with, and the one request after it passes, within five minutes, at the place they confirmed for.

import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { PASSWORD, type Browser } from '../support/mail-world.ts';
import { createOidcWorld, failed, saysAddress, type OidcWorld } from '../support/oidc-world.ts';

let world: OidcWorld;
afterEach(() => world.close());

const start = async (env: Record<string, string> = {}) => {
  world = await createOidcWorld({ mailProven: true, env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo', ...env } });
};

/** The places, and where in the page each sends somebody back. */
const PLACES = {
  workspace: '/settings/workspace',
  connectors: '/settings/connectors',
  address: '/settings/e-mail-address',
  password: '/settings/password',
  passkeys: '/settings/passkeys',
  'sign-ins': '/settings/sign-ins',
  'page-accounts': '/settings/page-accounts',
  accounts: '/settings/accounts',
  account: '/settings/account',
  apps: '/oauth/authorize',
};
type Place = keyof typeof PLACES;

/** An account made with the provider, without a password, in the browser it was made in. */
async function passwordless(handle = 'anna'): Promise<Browser> {
  saysAddress(world.provider, `${handle}@example.org`);
  const { browser } = await world.signsIn(`subject-of-${handle}`);
  expect((await browser.api('POST', '/api/signup', { handle, name: handle, language: 'en' })).body.noPassword).toBe(true);
  return browser;
}

const asks = (browser: Browser, back: string, provider = 'example') => browser.api('POST', `/api/me/confirm/${provider}`, { return: back });

/** Confirms in `browser`, as whoever `subject` is at the provider; `into` is the browser that comes back. */
async function confirm(browser: Browser, place: Place, { subject = 'subject-of-anna', into = browser } = {}) {
  world.provider.subject = subject;
  const { status, body } = await asks(browser, place);
  expect(status).toBe(200);
  const { searchParams } = new URL(body.url);
  expect([searchParams.get('prompt'), searchParams.get('max_age')]).toEqual(['login', '0']);
  if (into !== browser) into.cookies.set('board_oidc', browser.cookies.get('board_oidc')!);
  return world.returns(into, await world.provider.visit(body.url));
}

const answer = ({ status, body }: { status: number; body: any }) => [status, body.error?.code];
const REFUSED = [401, 'confirmation_required'];
/** Changes the address: one of the places, for the tests that look at the confirmation itself. */
const changesAddress = async (browser: Browser) => answer(await browser.api('POST', '/api/me/address', { address: 'anna.new@example.org' }));

/** Refused without a confirmation, whatever password is sent; passes after one; and that passes no second request. */
async function eachTime(browser: Browser, place: Place, method: string, url: string, ok: number, body: Record<string, unknown> = {}, subject?: string): Promise<void> {
  const call = (more = {}) => browser.api(method, url, { ...body, ...more });
  for (const more of [{}, { password: PASSWORD }]) expect([url, ...answer(await call(more))]).toEqual([url, ...REFUSED]);
  expect((await confirm(browser, place, { subject })).location).toBe(PLACES[place]);
  expect([url, ...answer(await call())]).toEqual([url, ok, undefined]);
  // What is gone is not asked for again.
  if (method !== 'DELETE') expect([url, ...answer(await call())]).toEqual([url, ...REFUSED]);
}

describe('an account without a password', () => {
  it('confirms at each place, for one request', async () => {
    await start({ ADMINS: 'anna', PASSKEYS: 'on' });
    const anna = await passwordless();
    await world.person('bert');
    expect((await anna.api('POST', '/api/page-accounts', { handle: 'annaclub', name: 'Anna Club' })).status).toBe(201);
    await eachTime(anna, 'workspace', 'POST', '/api/me/workspace/token', 201);
    // Connectors are for a board on a machine of the person's own.
    await eachTime(anna, 'connectors', 'POST', '/api/connectors', 201, { name: 'home' });
    const connector = (await anna.api('GET', '/api/connectors')).body.connectors[0].id;
    await eachTime(anna, 'connectors', 'POST', `/api/connectors/${connector}/token`, 201);
    await eachTime(anna, 'connectors', 'DELETE', `/api/connectors/${connector}`, 200);
    await eachTime(anna, 'workspace', 'DELETE', '/api/me/workspace/token', 200);
    await eachTime(anna, 'address', 'POST', '/api/me/address', 202, { address: 'anna.new@example.org' });
    await eachTime(anna, 'passkeys', 'POST', '/api/passkeys/registration', 200);
    await eachTime(anna, 'sign-ins', 'POST', '/api/me/identities/other', 200);
    await eachTime(anna, 'page-accounts', 'DELETE', '/api/page-accounts/annaclub', 202, { handle: 'annaclub' });
    await eachTime(anna, 'accounts', 'DELETE', '/api/admin/accounts/bert', 202, { handle: 'bert' });
    await eachTime(await passwordless('cleo'), 'account', 'DELETE', '/api/me', 202, { handle: 'cleo' }, 'subject-of-cleo');
  });

  it('confirms to let an app in', async () => {
    await start({ MCP: 'on' });
    const anna = await passwordless();
    const back = 'https://claude.ai/api/mcp/auth_callback';
    const { body } = await world.browser().api('POST', '/api/oauth/register', { client_name: 'Test app', redirect_uris: [back], token_endpoint_auth_method: 'none' });
    const query = new URLSearchParams({ response_type: 'code', client_id: body.client_id, redirect_uri: back, code_challenge: createHash('sha256').update('v'.repeat(43)).digest('base64url'), code_challenge_method: 'S256' });
    await eachTime(anna, 'apps', 'POST', '/api/oauth/authorization', 200, { query: query.toString(), allow: true });
  });

  it("confirms with its own account at the provider, in the session that asked", async () => {
    await start();
    const anna = await passwordless();
    await passwordless('bert');
    for (const subject of ['subject-of-bert', 'subject-of-a-stranger']) expect((await confirm(anna, 'address', { subject })).location).toBe(failed('oidc_failed'));
    const { browser: other } = await world.signsIn('subject-of-anna');
    expect((await confirm(anna, 'address', { into: other })).location).toBe(failed('oidc_failed'));
    for (const browser of [anna, other]) expect(await changesAddress(browser)).toEqual(REFUSED);
  });

  it('has to have signed in there just now, where the provider says when it was', async () => {
    await start();
    const anna = await passwordless();
    const saysTime = (time: unknown) => {
      world.provider.claims = (claims) => ({ ...claims, auth_time: time });
    };
    const now = () => Math.floor(world.provider.now() / 1000);
    // The clocks may differ by a minute.
    for (const ago of [0, 50]) {
      saysTime(now() - ago);
      expect([ago, (await confirm(anna, 'address')).location, await changesAddress(anna)]).toEqual([ago, PLACES.address, [202, undefined]]);
    }
    for (const [time, code] of [[now() - 3600, 'oidc_stale'], [String(now()), 'oidc_failed']] as const) {
      saysTime(time);
      expect([(await confirm(anna, 'address')).location, anna.cookies.has('board_confirm'), await changesAddress(anna)]).toEqual([failed(code), false, REFUSED]);
    }
    expect(world.logged('oidc.refused').at(-1)).toMatch(/provider=example.*reason=auth_time/);
    // A provider that does not say it is taken as it is.
    world.provider.claims = (claims) => claims;
    expect([(await confirm(anna, 'address')).location, await changesAddress(anna)]).toEqual([PLACES.address, [202, undefined]]);
  });

  it('has five minutes, and the session it confirmed in', async () => {
    await start();
    const anna = await passwordless();
    expect((await confirm(anna, 'address')).location).toBe(PLACES.address);
    await world.pass(5 * 60_000 + 1000);
    expect(await changesAddress(anna)).toEqual(REFUSED);
    await confirm(anna, 'address');
    const confirmation = anna.cookies.get('board_confirm')!;
    await anna.api('DELETE', '/api/session');
    expect(anna.cookies.has('board_confirm')).toBe(false);
    await world.signsIn('subject-of-anna', { browser: anna });
    anna.cookies.set('board_confirm', confirmation);
    expect(await changesAddress(anna)).toEqual(REFUSED);
  });

  it('keeps the confirmation in a cookie of its browser, so that a copy of the session is not enough', async () => {
    await start();
    const anna = await passwordless();
    const thief = world.browser();
    thief.cookies.set('board_session', anna.cookies.get('board_session')!);
    const { cookies } = await confirm(anna, 'address');
    expect(cookies.find((cookie) => cookie.startsWith('board_confirm='))).toMatch(/^board_confirm=[A-Za-z0-9_-]{43}; Max-Age=300; Path=\/; HttpOnly; SameSite=Lax$/);
    // Nothing passes, and nothing is used up.
    expect(await changesAddress(thief)).toEqual(REFUSED);
    thief.cookies.set('board_confirm', 'x'.repeat(43));
    expect(await changesAddress(thief)).toEqual(REFUSED);
    const used = await anna.api('POST', '/api/me/address', { address: 'anna.new@example.org' });
    expect([used.status, used.headers.getSetCookie()]).toEqual([202, expect.arrayContaining(['board_confirm=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax'])]);
    await world.close();
    await start({ PUBLIC_ORIGIN: 'https://board.example.org' });
    const secure = await confirm(await passwordless('bert'), 'address', { subject: 'subject-of-bert' });
    expect(secure.cookies.find((cookie) => cookie.startsWith('__Host-board_confirm='))).toMatch(/^__Host-board_confirm=[A-Za-z0-9_-]{43}; Max-Age=300; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
  });

  it('confirms for one place; a request at another leaves the confirmation', async () => {
    await start();
    const anna = await passwordless();
    await confirm(anna, 'address');
    expect(answer(await anna.api('DELETE', '/api/me', { handle: 'anna' }))).toEqual(REFUSED);
    expect(answer(await anna.api('POST', '/api/me/workspace/token', {}))).toEqual(REFUSED);
    expect((await anna.api('GET', '/api/me')).status).toBe(200);
    expect(await changesAddress(anna)).toEqual([202, undefined]);
  });

  it('confirms only for a place there is, with a provider it has', async () => {
    await start();
    const anna = await passwordless();
    for (const back of ['https://evil.example/', '/settings/look', 'look', '']) expect([back, ...answer(await asks(anna, back))]).toEqual([back, 400, 'invalid_body']);
    expect(answer(await asks(anna, 'address', 'other'))).toEqual([409, 'no_sign_in']);
    expect(anna.cookies.has('board_oidc')).toBe(false);
  });

  it('keeps its last way to sign in; with a second one, the first can go', async () => {
    await start();
    const anna = await passwordless();
    const identities = async () => (await anna.api('GET', '/api/me/identities')).body.identities as { id: string; provider: string }[];
    const [first] = await identities();
    const remove = () => anna.api('DELETE', `/api/me/identities/${first!.id}`);
    expect(answer(await remove())).toEqual([409, 'last_sign_in']);
    await confirm(anna, 'sign-ins');
    world.other.subject = 'anna-at-other';
    const { body } = await anna.api('POST', '/api/me/identities/other', {});
    expect((await world.returns(anna, await world.other.visit(body.url))).location).toBe(PLACES['sign-ins']);
    expect((await identities()).map(({ provider }) => provider).sort()).toEqual(['example', 'other']);
    expect((await remove()).status).toBe(200);
    expect((await world.signsIn('anna-at-other', { at: 'other' })).location).toBe('/');
  });

  it('is counted in the log at the start when none of its providers is there any more', async () => {
    await start();
    await passwordless();
    await passwordless('bert');
    await world.person('cleo');
    const stranded = async (env: Record<string, string>) => {
      const lines = world.log.length;
      await world.restart(undefined, env);
      return world.log.slice(lines).filter((line) => line.startsWith('oidc.stranded'));
    };
    expect(world.logged('oidc.stranded')).toEqual([]);
    expect(await stranded({ OIDC_FILE: await world.offers(world.other.provider('other', 'Other ID')) })).toEqual([expect.stringMatching(/\baccounts=2$/)]);
    expect(await stranded({ OIDC_FILE: await world.offers(world.provider.provider()) })).toEqual([]);
    expect(await stranded({ OIDC_FILE: '' })).toEqual([expect.stringMatching(/\baccounts=2$/)]);
  });

  it('gets a password with a code by mail, and its other ways to sign in go with that', async () => {
    await start();
    const anna = await passwordless();
    const browser = world.browser();
    expect((await browser.api('POST', '/api/codes', { purpose: 'reset', address: 'anna@example.org' })).status).toBe(202);
    expect((await browser.api('POST', '/api/codes/current/verify', { code: await world.codeTo('anna@example.org') })).status).toBe(200);
    const set = await browser.api('POST', '/api/password-reset', { password: PASSWORD });
    expect([set.status, set.body.noPassword]).toEqual([200, undefined]);
    expect((await browser.api('GET', '/api/me/identities')).body.identities).toEqual([]);
    expect((await anna.api('GET', '/api/me')).status).toBe(401);
    expect((await world.signedIn('anna')).cookies.has('board_session')).toBe(true);
  });
});

it('an account with a password confirms with that', async () => {
  await start();
  await world.person('bert');
  const bert = await world.signedIn('bert');
  await world.adds(bert, 'subject-of-bert');
  expect(answer(await asks(bert, 'address'))).toEqual([409, 'has_password']);
  expect(await changesAddress(bert)).toEqual([400, 'password_required']);
  expect((await bert.api('POST', '/api/me/address', { address: 'bert.new@example.org', password: PASSWORD })).status).toBe(202);
});
