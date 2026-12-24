// Signing in with another service: a person adds it to their account and signs in with it from then on.
// What comes back from the provider counts only in the browser that went there, once, and for what it went
// there for. What the provider's token must hold is in oidc-tokens.test.ts.

import { afterEach, describe, expect, it } from 'vitest';
import { PASSWORD, type Browser } from '../support/mail-world.ts';
import { createOidcWorld, failed, type OidcWorld, type OidcWorldOptions } from '../support/oidc-world.ts';

let world: OidcWorld;
const start = async (options: OidcWorldOptions = {}) => {
  world = await createOidcWorld(options);
};
afterEach(() => world.close());

const HOME = '/';
const ADDED = '/settings/sign-ins';
const FLOW = 'board_oidc';
/** A person with a password, and an address if one is given, in a browser of theirs. */
async function person(handle: string, address?: string): Promise<Browser> {
  await world.person(handle, address);
  return world.signedIn(handle);
}
const starts = (browser: Browser, at = 'example') => browser.api('POST', `/api/signin/oidc/${at}`, { purpose: 'signin' });
/** A browser that is about to come back from the provider, and the address it comes back to. */
async function away(at: 'example' | 'other' = 'example', browser = world.browser()): Promise<{ browser: Browser; back: string }> {
  const { body } = await starts(browser, at);
  return { browser, back: await (at === 'example' ? world.provider : world.other).visit(body.url) };
}
const identities = async (browser: Browser) => (await browser.api('GET', '/api/me/identities')).body.identities;
const refusal = ({ status, body }: { status: number; body: any }) => [status, body.error?.code];

describe('a further way into an account', () => {
  it('is added with the password, and signs the person in from then on', async () => {
    await start();
    const anna = await person('anna');
    expect((await world.browser().api('GET', '/api/signin/options')).body.providers).toEqual([{ id: 'example', name: 'Example ID' }, { id: 'other', name: 'Other ID' }]);
    expect((await world.adds(anna, 'subject-of-anna')).location).toBe(ADDED);
    expect(anna.cookies.has(FLOW)).toBe(false);
    expect(await identities(anna)).toEqual([{ id: expect.stringMatching(/^oi_[A-Za-z0-9_-]{16}$/), provider: 'example', name: 'Example ID', createdAt: expect.any(String), lastUsedAt: null, available: true }]);
    // Kept are the issuer and the subject, and nothing else that the provider says.
    expect(world.db.prepare('SELECT provider, issuer, subject FROM account_identities').all()).toEqual([{ provider: 'example', issuer: world.provider.issuer, subject: 'subject-of-anna' }]);
    const { location, browser } = await world.signsIn('subject-of-anna');
    expect([location, (await browser.api('GET', '/api/me')).body.user.handle]).toEqual([HOME, 'anna']);
    expect((await identities(anna))[0].lastUsedAt).toEqual(expect.any(String));
    // The password still does too.
    await world.signedIn('anna');
  });

  it('a wrong password adds nothing and counts as a failed sign-in', async () => {
    await start();
    const anna = await person('anna');
    const add = (password?: string) => anna.api('POST', '/api/me/identities/example', { password });
    expect(refusal(await add())[1]).toBe('password_required');
    for (let i = 0; i < 5; i++) expect(refusal(await add('not the password'))[1]).toBe('bad_credentials');
    expect((await add(PASSWORD)).status).toBe(429);
    expect(anna.cookies.has(FLOW)).toBe(false);
    expect(await identities(anna)).toEqual([]);
  });

  it('is one for each provider, and belongs to one account', async () => {
    await start();
    const [anna, bert] = [await person('anna'), await person('bert')];
    await world.adds(anna, 'subject-of-anna');
    expect(refusal(await anna.api('POST', '/api/me/identities/example', { password: PASSWORD }))).toEqual([409, 'identity_exists']);
    expect((await world.adds(bert, 'subject-of-anna')).location).toBe(failed('oidc_taken'));
    expect(await identities(bert)).toEqual([]);
  });

  it('is told by mail when it is added and when it goes; the last way in cannot go', async () => {
    await start();
    const anna = await person('anna', 'anna@example.org');
    await world.adds(anna, 'subject-of-anna');
    const [{ id }] = await identities(anna);
    const [added] = await world.mailsTo('anna@example.org');
    expect(added!.subject).toBe('Sign-in with Example ID was added to your Example board');
    expect(added!.text).toContain('Sign-in with Example ID was added to the Example board @anna just now.');
    // As one who never had a password, for whom an empty one opens nothing.
    const { password } = world.db.prepare("SELECT password FROM users WHERE handle = 'anna'").get() as { password: string };
    const keep = (value: string) => world.db.prepare("UPDATE users SET password = ? WHERE handle = 'anna'").run(value);
    keep('');
    expect(refusal(await anna.api('DELETE', `/api/me/identities/${id}`))).toEqual([409, 'last_sign_in']);
    for (const typed of ['', 'anything at all']) expect(refusal(await world.browser().api('POST', '/api/session', { login: 'anna', password: typed }))[1]).toBe('bad_credentials');
    keep(password);
    expect((await anna.api('DELETE', `/api/me/identities/${id}`)).status).toBe(200);
    expect((await anna.api('DELETE', `/api/me/identities/${id}`)).status).toBe(404);
    expect((await world.mailsTo('anna@example.org')).at(-1)!.subject).toBe('Sign-in with Example ID was removed from your Example board');
    expect((await world.signsIn('subject-of-anna')).location).toBe(failed('oidc_unknown'));
  });

  it('goes when the password is set anew, and the mail says so', async () => {
    await start();
    await world.adds(await person('anna', 'anna@example.org'), 'subject-of-anna');
    const link = await world.admin('reset-password', 'anna');
    const code = /\/([A-Za-z0-9_-]{43})\b/.exec(link)![1];
    expect((await world.browser().api('POST', `/api/password-resets/${code}`, { password: 'a new password for anna' })).status).toBe(200);
    const mail = (await world.mailsTo('anna@example.org')).at(-1)!;
    expect(mail.subject).toBe('Your Example password was set anew');
    expect(mail.text).toContain('Its sign-ins with other services were removed with it');
    expect((await world.signsIn('subject-of-anna')).location).toBe(failed('oidc_unknown'));
  });
});

describe('whom it signs in', () => {
  it('nobody whom the server does not know, and nobody who is suspended or being deleted', async () => {
    await start();
    await world.adds(await person('anna'), 'subject-of-anna');
    const stranger = await world.signsIn('subject-of-a-stranger');
    expect([stranger.location, (await stranger.browser.api('GET', '/api/me')).status]).toEqual([failed('oidc_unknown'), 401]);
    await world.admin('suspend', 'anna');
    expect((await world.signsIn('subject-of-anna')).location).toBe(failed('oidc_suspended'));
    await world.admin('unsuspend', 'anna');
    expect((await world.signsIn('subject-of-anna')).location).toBe(HOME);
    // Marked, and in the hands of another process, so that this server does not go on with it now.
    const { id } = world.db.prepare("SELECT id FROM users WHERE handle = 'anna'").get() as { id: string };
    const now = new Date().toISOString();
    world.db
      .prepare("INSERT INTO account_deletions (user_id, handle, kind, workspace, by_whom, started_at, step, step_at, lease_owner, lease_until) VALUES (?, 'anna', 'person', 'provisioned', 'person', ?, 'marked', ?, 'another process', ?)")
      .run(id, now, now, Date.now() + 3_600_000);
    expect((await world.signsIn('subject-of-anna')).location).toBe(failed('oidc_unknown'));
  });

  it('adding counts only for the session it was begun in', async () => {
    await start();
    const [anna, bert] = [await person('anna'), await person('bert')];
    const adding = async (browser: Browser) => world.provider.visit((await browser.api('POST', '/api/me/identities/example', { password: PASSWORD })).body.url);
    // Another person's session came into the browser meanwhile.
    let back = await adding(anna);
    anna.cookies.set('board_session', bert.cookies.get('board_session')!);
    expect((await world.returns(anna, back)).location).toBe(failed('oidc_failed'));
    // None at all.
    const without = await world.signedIn('anna');
    back = await adding(without);
    without.cookies.delete('board_session');
    expect((await world.returns(without, back)).location).toBe(failed('oidc_failed'));
    // One that ended.
    const ended = await world.signedIn('anna');
    back = await adding(ended);
    const session = ended.cookies.get('board_session')!;
    await ended.api('DELETE', '/api/session');
    ended.cookies.set('board_session', session);
    expect((await world.returns(ended, back)).location).toBe(failed('oidc_failed'));
    expect([await identities(await world.signedIn('anna')), await identities(bert)]).toEqual([[], []]);
  });
});

describe('the way back', () => {
  it('counts only with the cookie of the browser that went, for ten minutes', async () => {
    await start();
    const { back } = await away();
    expect((await world.returns(world.browser(), back)).location).toBe(failed('oidc_expired'));
    // One letter of the cookie changed.
    const changed = await away();
    const [, body, mac] = changed.browser.cookies.get(FLOW)!.split('.');
    const flow = JSON.parse(Buffer.from(body!, 'base64url').toString('utf8')) as { e: number };
    changed.browser.cookies.set(FLOW, `hs256.${Buffer.from(JSON.stringify({ ...flow, e: flow.e + 3600 })).toString('base64url')}.${mac}`);
    expect((await world.returns(changed.browser, changed.back)).location).toBe(failed('oidc_failed'));
    const late = await away();
    await world.pass(11 * 60_000);
    expect((await world.returns(late.browser, late.back)).location).toBe(failed('oidc_expired'));
    // The provider was not asked for any of them.
    expect(world.provider.count('/token')).toBe(0);
  });

  it('counts for its own provider and its own start, and once', async () => {
    await start();
    const query = (back: string) => back.slice(back.indexOf('?'));
    const elsewhere = await away('other');
    expect((await world.returns(elsewhere.browser, `/api/signin/oidc/example/callback${query(elsewhere.back)}`)).location).toBe(failed('oidc_failed'));
    const wrong = await away();
    expect((await world.returns(wrong.browser, wrong.back.replace(/state=[^&]+/, `state=${'x'.repeat(43)}`))).location).toBe(failed('oidc_failed'));
    expect(world.provider.count('/token') + world.other.count('/token')).toBe(0);

    await world.adds(await person('anna'), 'subject-of-anna');
    const { browser, back } = await away();
    const cookie = browser.cookies.get(FLOW)!;
    expect((await world.returns(browser, back)).location).toBe(HOME);
    const asked = world.provider.count('/token');
    // Somebody who has the cookie and the address of a sign-in that was, also with a code of their own.
    for (const again of [back, back.replace(/code=[^&]+/, 'code=a-code-of-the-thiefs-own')]) {
      const thief = world.browser();
      thief.cookies.set(FLOW, cookie);
      expect((await world.returns(thief, again)).location).toBe(failed('oidc_failed'));
    }
    expect(world.provider.count('/token')).toBe(asked);
  });

  it('leads to the paths of the server only, whatever the provider or a hostile page adds to it', async () => {
    await start();
    const extra = { return_to: 'https://evil.example/steal', redirect_uri: 'https://evil.example/cb', error_description: 'https://evil.example/' };
    const comes = async (options: { deny?: boolean } = {}) => {
      const browser = world.browser();
      return (await world.returns(browser, await world.provider.visit((await starts(browser)).body.url, { ...options, extra }))).location;
    };
    const anna = await person('anna');
    world.provider.subject = 'subject-of-anna';
    const adding = await anna.api('POST', '/api/me/identities/example', { password: PASSWORD });
    expect((await world.returns(anna, await world.provider.visit(adding.body.url, { extra }))).location).toBe(ADDED);
    expect(await comes()).toBe(HOME);
    world.provider.subject = 'subject-of-nobody';
    expect(await comes()).toBe(failed('oidc_unknown'));
    // The person said no there.
    expect(await comes({ deny: true })).toBe(failed('oidc_cancelled'));
    expect((await world.returns(world.browser(), `/api/signin/oidc/example/callback?code=x&state=y&${new URLSearchParams(extra)}`)).location).toBe(failed('oidc_expired'));
  });
});

describe('the start', () => {
  it('gives the browser a cookie for ten minutes, bound to the host on https, which ends with the way back', async () => {
    await start();
    const cookies = (await starts(world.browser())).headers.getSetCookie();
    expect(cookies).toEqual([expect.stringMatching(/^board_oidc=hs256\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}; Max-Age=600; Path=\/; HttpOnly; SameSite=Lax$/)]);
    await world.close();
    await start({ env: { PUBLIC_ORIGIN: 'https://board.example.org', WIDGET_ORIGIN: 'https://tiles.example.org' } });
    const browser = world.browser();
    const secure = await starts(browser);
    expect(secure.headers.getSetCookie()).toEqual([expect.stringMatching(/^__Host-board_oidc=hs256\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}; Max-Age=600; Path=\/; HttpOnly; Secure; SameSite=Lax$/)]);
    expect(new URL(secure.body.url).searchParams.get('redirect_uri')).toBe('https://board.example.org/api/signin/oidc/example/callback');
    expect((await world.returns(browser, await world.provider.visit(secure.body.url))).cookies).toContain('__Host-board_oidc=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax');
  });

  it("comes from the server's own page, through its proxy, and with no token of a workspace", async () => {
    await start();
    const anna = await person('anna');
    for (const origin of [world.widgetOrigin, 'https://evil.example']) expect((await world.browser().api('POST', '/api/signin/oidc/example', { purpose: 'signin' }, { origin })).status).toBe(403);
    for (const body of [{ purpose: 'link' }, { purpose: 'signin', invite: 'x' }]) expect(refusal(await world.browser().api('POST', '/api/signin/oidc/example', body))[1]).toBe('invalid_body');
    for (const [method, path] of [['POST', '/api/signin/oidc/example'], ['GET', '/api/signin/oidc/example/callback'], ['GET', '/api/me/identities'], ['POST', '/api/me/identities/example']] as const) {
      expect((await world.api(method, path, { token: 'anna', body: method === 'GET' ? undefined : {} })).status, path).toBe(403);
    }
    expect(refusal(await anna.api('POST', '/api/me/identities/nobody', { password: PASSWORD }))[1]).toBe('unknown_provider');
    // A workspace reaches the server directly: it is not among the proxies.
    await world.restart(undefined, { TRUSTED_PROXIES: '10.9.0.2' });
    expect(refusal(await starts(world.browser()))).toEqual([403, 'not_from_workspace']);
    expect((await world.browser().api('GET', '/api/signin/oidc/example/callback?code=x&state=y')).status).toBe(403);
    expect((await anna.api('GET', '/api/me/identities')).status).toBe(403);
  });

  it('is bounded for each client, and so are the ways back that lead somewhere', async () => {
    await start();
    const browser = world.browser();
    for (let i = 0; i < 30; i++) expect((await starts(browser)).status).toBe(200);
    const refused = await starts(browser);
    expect([...refusal(refused), refused.headers.has('retry-after')]).toEqual([429, 'too_many_attempts', true]);
    const shared = world.browser();
    // One without a start spends nothing.
    for (let i = 0; i < 40; i++) expect((await world.returns(shared, '/api/signin/oidc/example/callback?code=x&state=y')).location).toBe(failed('oidc_expired'));
    // Started in many places, they come back from one.
    const ends = [];
    for (let i = 0; i < 31; i++) {
      const { browser, back } = await away();
      shared.cookies.set(FLOW, browser.cookies.get(FLOW)!);
      ends.push((await world.returns(shared, back)).location);
    }
    expect(ends).toEqual([...Array(30).fill(failed('oidc_unknown')), failed('oidc_busy')]);
  });

  it('eight ways back wait for the provider at once; one more is told that the server is busy', async () => {
    await start();
    const waiting = await Promise.all(Array.from({ length: 9 }, () => away()));
    world.provider.misbehave.set('/token', 'silent');
    const ends = await Promise.all(waiting.map(({ browser, back }) => world.returns(browser, back)));
    expect(ends.map(({ location }) => location).sort()).toEqual([failed('oidc_busy'), ...Array(8).fill(failed('oidc_unreachable'))]);
  });
});

describe('the operator', () => {
  it('offers none: the page is not told of any, and every path says so', async () => {
    await start({ env: { OIDC_FILE: undefined } });
    const anna = await person('anna');
    expect((await world.browser().api('GET', '/api/signin/options')).body).not.toHaveProperty('providers');
    for (const [method, path, body] of [
      ['POST', '/api/signin/oidc/example', { purpose: 'signin' }],
      ['GET', '/api/signin/oidc/example/callback?code=x&state=y', undefined],
      ['GET', '/api/me/identities', undefined],
      ['POST', '/api/me/identities/example', { password: PASSWORD }],
      ['DELETE', '/api/me/identities/oi_aaaaaaaaaaaaaaaa', undefined],
    ] as const) {
      expect(refusal(await anna.api(method, path, body)), path).toEqual([404, 'oidc_off']);
    }
  });

  it('takes one away: it is listed as one that cannot be used, and signs nobody in', async () => {
    await start();
    await world.adds(await person('anna'), 'subject-of-anna');
    await world.restart(undefined, { OIDC_FILE: await world.offers(world.other.provider('other', 'Other ID')) });
    expect(await identities(await world.signedIn('anna'))).toEqual([expect.objectContaining({ provider: 'example', name: 'example', available: false })]);
    expect(refusal(await starts(world.browser()))[1]).toBe('unknown_provider');
    expect((await world.returns(world.browser(), '/api/signin/oidc/example/callback?code=x&state=y')).location).toBe(failed('oidc_failed'));
    // The same subject at another provider is somebody else.
    expect((await world.signsIn('subject-of-anna', { at: 'other' })).location).toBe(failed('oidc_unknown'));
  });
});
