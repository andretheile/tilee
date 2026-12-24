// Sign-in through an identity provider, through the hub's routes: a hub with mail set up, the
// stand-in provider (oidc-stand-in.ts) as its provider, and browsers that keep their cookies and
// follow the provider's redirect back to the callback by hand, so that a test can change what they
// send, as a hostile client does.

import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { HubConfig } from '../src/config.ts';
import type { OidcProvider } from '../src/oidc-settings.ts';
import { idFor, removeTempDirs } from './helpers.ts';
import { createMailWorld, PASSWORD, type Browser, type MailWorld } from './mail-world.ts';
import { DISCOVERY_PATH, OidcStandIn } from './oidc-stand-in.ts';
import { BASE } from './world.ts';

let world: MailWorld | null = null;
const standIns: OidcStandIn[] = [];
afterEach(async () => {
  await world?.close();
  world = null;
  for (const standIn of standIns.splice(0)) await standIn.close();
});
afterAll(removeTempDirs);

const w = () => world!;
const server = () => w().hub.context.server!;

async function newStandIn(): Promise<OidcStandIn> {
  const standIn = await OidcStandIn.start();
  standIns.push(standIn);
  return standIn;
}

/** A hub whose OIDC_FILE names the stand-in as `example` (or `providers` of the test's own); `off` names none. */
async function setUp(options: { config?: Partial<HubConfig>; providers?: OidcProvider[]; off?: boolean; dataDir?: string } = {}): Promise<OidcStandIn> {
  const standIn = await newStandIn();
  world = await createMailWorld({
    config: { ...(options.off ? {} : { oidc: { providers: options.providers ?? [standIn.provider()] } }), ...options.config },
    hub: { oidcLimits: { requestMs: 500 }, ...(options.dataDir ? { dataDir: options.dataDir } : {}) } as never,
  });
  standIn.now = () => w().clock.now;
  return standIn;
}

/** A person with a password (and an address, if given), signed in on a browser of their own. */
async function person(handle: string, address?: string): Promise<Browser> {
  await w().person(handle, address);
  return w().signedIn(handle);
}

interface Answer {
  status: number;
  location: string | null;
  cookies: string[];
}

/** The browser at the callback, as the provider's redirect sends it there. */
async function callback(browser: Browser, pathAndQuery: string): Promise<Answer> {
  const res = await browser.request('GET', pathAndQuery);
  await res.body?.cancel();
  return { status: res.status, location: res.headers.get('location'), cookies: res.headers.getSetCookie() };
}

const startLink = (browser: Browser, body: unknown = { password: PASSWORD }, provider = 'example') => browser.api('POST', `/api/me/identities/${provider}`, body);
const startSignIn = (browser: Browser, provider = 'example') => browser.api('POST', `/api/signin/oidc/${provider}`, { purpose: 'signin' });

/** Adds the sign-in in `browser`'s session: the password, the provider, the way back. */
async function link(browser: Browser, standIn: OidcStandIn, subject = 'subject-of-anna'): Promise<Answer> {
  standIn.subject = subject;
  const started = await startLink(browser);
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  return callback(browser, await standIn.visit(started.body.url));
}

/** Signs in through the provider in `browser` (a new one when left out). */
async function signInWith(standIn: OidcStandIn, subject = 'subject-of-anna', browser: Browser = w().browser(), provider = 'example'): Promise<Answer & { browser: Browser }> {
  standIn.subject = subject;
  const started = await startSignIn(browser, provider);
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  return { ...(await callback(browser, await standIn.visit(started.body.url))), browser };
}

const failed = (code: string) => ({ status: 302, location: `/?signin=${code}` });
const where = (answer: Answer) => ({ status: answer.status, location: answer.location });
const flowCookie = (browser: Browser) => browser.cookies.get('board_oidc');

describe('a further way into an account', () => {
  it('a person adds it in a session with the password, and then signs in with the provider', async () => {
    const standIn = await setUp();
    const browser = await person('anna');
    expect((await w().browser().api('GET', '/api/signin/options')).body.providers).toEqual([{ id: 'example', name: 'Example ID' }]);
    const started = await startLink(browser);
    expect(started.status).toBe(200);
    const url = new URL(started.body.url);
    expect(url.origin).toBe(standIn.issuer);
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:4400/api/signin/oidc/example/callback');
    const added = await callback(browser, await standIn.visit(started.body.url));
    expect(where(added)).toEqual({ status: 302, location: '/settings/sign-ins' });
    // The flow's cookie went with the callback.
    expect(flowCookie(browser)).toBeUndefined();
    const listed = await browser.api('GET', '/api/me/identities');
    expect(listed.body).toEqual({ identities: [{ id: expect.stringMatching(/^oi_[A-Za-z0-9_-]{16}$/), provider: 'example', name: 'Example ID', createdAt: expect.any(String), lastUsedAt: null, available: true }] });
    // Stored by the issuer and the subject, and nothing else of the provider's.
    expect(server().db.prepare('SELECT user_id, provider, issuer, subject FROM account_identities').all().map((r) => ({ ...r }))).toEqual([{ user_id: idFor('anna'), provider: 'example', issuer: standIn.issuer, subject: 'subject-of-anna' }]);

    const signedIn = await signInWith(standIn);
    expect(where(signedIn)).toEqual({ status: 302, location: '/' });
    expect((await signedIn.browser.api('GET', '/api/me')).body.user.handle).toBe('anna');
    expect((await browser.api('GET', '/api/me/identities')).body.identities[0].lastUsedAt).toEqual(expect.any(String));
    // The password still signs in.
    expect((await w().browser().api('POST', '/api/session', { login: 'anna', password: PASSWORD })).status).toBe(200);
  });

  it('adding asks for the password; a wrong one adds nothing, counts as a failed sign-in and starts no flow', async () => {
    await setUp();
    const browser = await person('anna');
    expect((await startLink(browser, {})).body.error.code).toBe('password_required');
    for (let i = 0; i < 5; i++) expect((await startLink(browser, { password: 'not the password' })).body.error.code).toBe('bad_credentials');
    expect((await startLink(browser)).status).toBe(429);
    expect(flowCookie(browser)).toBeUndefined();
    expect(server().identities!.store.forUser(idFor('anna'))).toEqual([]);
  });

  it('an account has one per provider; adding a second is refused before the provider is asked', async () => {
    const standIn = await setUp();
    const browser = await person('anna');
    expect(where(await link(browser, standIn))).toEqual({ status: 302, location: '/settings/sign-ins' });
    const again = await startLink(browser);
    expect([again.status, again.body.error.code]).toEqual([409, 'identity_exists']);
  });
});

describe('the callback refuses what is not its own flow', () => {
  it('no cookie, a changed cookie, an ended cookie', async () => {
    const standIn = await setUp();
    // No cookie: the redirect came to another browser.
    const a = w().browser();
    const started = await startSignIn(a);
    const back = await standIn.visit(started.body.url);
    expect(where(await callback(w().browser(), back))).toEqual(failed('oidc_expired'));
    // A changed cookie: one letter of the flow.
    const b = w().browser();
    const startedB = await startSignIn(b);
    const cookie = flowCookie(b)!;
    const [, body, mac] = cookie.split('.');
    const flow = JSON.parse(Buffer.from(body!, 'base64url').toString('utf8')) as Record<string, unknown>;
    b.cookies.set('board_oidc', `hs256.${Buffer.from(JSON.stringify({ ...flow, p: 'example', e: (flow.e as number) + 3600 })).toString('base64url')}.${mac}`);
    expect(where(await callback(b, await standIn.visit(startedB.body.url)))).toEqual(failed('oidc_failed'));
    // An ended cookie: eleven minutes later.
    const c = w().browser();
    const startedC = await startSignIn(c);
    const backC = await standIn.visit(startedC.body.url);
    w().clock.advance(11 * 60_000);
    expect(where(await callback(c, backC))).toEqual(failed('oidc_expired'));
    // None of them reached the token endpoint.
    expect(standIn.count('/token')).toBe(0);
  });

  it('another provider\'s cookie, a wrong state, a code used twice', async () => {
    const other = await newStandIn();
    const standIn = await newStandIn();
    await setUp({ providers: [standIn.provider(), other.provider('other', 'Other ID')] });
    other.now = standIn.now = () => w().clock.now;
    // The other provider's flow, brought to this provider's callback.
    const a = w().browser();
    const startedOther = await startSignIn(a, 'other');
    const backOther = new URL(await other.visit(startedOther.body.url), BASE);
    expect(where(await callback(a, `/api/signin/oidc/example/callback${backOther.search}`))).toEqual(failed('oidc_failed'));
    // A wrong state.
    const b = w().browser();
    const startedB = await startSignIn(b);
    const backB = new URL(await standIn.visit(startedB.body.url), BASE);
    backB.searchParams.set('state', 'x'.repeat(43));
    expect(where(await callback(b, `${backB.pathname}${backB.search}`))).toEqual(failed('oidc_failed'));
    expect(standIn.count('/token') + other.count('/token')).toBe(0);
    // A code used twice: the same cookie and the same answer again, refused by the hub before the provider is asked.
    await w().person('anna');
    const anna = await w().signedIn('anna');
    expect(where(await link(anna, standIn))).toEqual({ status: 302, location: '/settings/sign-ins' });
    const c = w().browser();
    const startedC = await startSignIn(c);
    const kept = flowCookie(c)!;
    const backC = await standIn.visit(startedC.body.url);
    expect(where(await callback(c, backC))).toEqual({ status: 302, location: '/' });
    const exchanges = standIn.count('/token');
    const thief = w().browser();
    thief.cookies.set('board_oidc', kept);
    expect(where(await callback(thief, backC))).toEqual(failed('oidc_failed'));
    expect(standIn.count('/token')).toBe(exchanges);
    // The same with a code of the thief's own: the flow is used.
    const forged = new URL(backC, BASE);
    forged.searchParams.set('code', 'a-code-of-the-thiefs-own');
    thief.cookies.set('board_oidc', kept);
    expect(where(await callback(thief, `${forged.pathname}${forged.search}`))).toEqual(failed('oidc_failed'));
    expect(standIn.count('/token')).toBe(exchanges);
  });

  it('error=access_denied from the provider ends as oidc_cancelled, whatever its description says', async () => {
    const standIn = await setUp();
    const browser = w().browser();
    const started = await startSignIn(browser);
    const back = await standIn.visit(started.body.url, { deny: true });
    expect(back).toContain('error_description=');
    const answer = await callback(browser, back);
    expect(where(answer)).toEqual(failed('oidc_cancelled'));
    expect(answer.location).not.toContain('script');
  });

  it('the Location is always one of the fixed paths: a hostile return_to, redirect_uri and error_description reach no answer', async () => {
    const standIn = await setUp();
    const hostile = { return_to: 'https://evil.example/steal', redirect_uri: 'https://evil.example/cb', error_description: 'https://evil.example/' };
    const anna = await person('anna');
    standIn.subject = 'subject-of-anna';
    const linkStarted = await startLink(anna);
    const answers: Answer[] = [await callback(anna, await standIn.visit(linkStarted.body.url, { extra: hostile }))];
    const browser = w().browser();
    const started = await startSignIn(browser);
    answers.push(await callback(browser, await standIn.visit(started.body.url, { extra: hostile })));
    const unknown = w().browser();
    standIn.subject = 'subject-of-nobody';
    const startedUnknown = await startSignIn(unknown);
    answers.push(await callback(unknown, await standIn.visit(startedUnknown.body.url, { extra: hostile })));
    const denied = w().browser();
    const startedDenied = await startSignIn(denied);
    answers.push(await callback(denied, await standIn.visit(startedDenied.body.url, { deny: true, extra: hostile })));
    answers.push(await callback(w().browser(), `/api/signin/oidc/example/callback?code=x&state=y&${new URLSearchParams(hostile)}`));
    expect(answers.map(where)).toEqual([{ status: 302, location: '/settings/sign-ins' }, { status: 302, location: '/' }, failed('oidc_unknown'), failed('oidc_cancelled'), failed('oidc_expired')]);
    for (const answer of answers) expect(answer.location).not.toMatch(/evil/);
  });
});

describe('by purpose', () => {
  it('an unknown identity ends as oidc_unknown, and signs nobody in', async () => {
    const standIn = await setUp();
    await w().person('anna');
    const answer = await signInWith(standIn, 'subject-of-a-stranger');
    expect(where(answer)).toEqual(failed('oidc_unknown'));
    expect((await answer.browser.api('GET', '/api/me')).status).toBe(401);
  });

  it('an identity of another account at adding ends as oidc_taken', async () => {
    const standIn = await setUp();
    expect(where(await link(await person('anna'), standIn, 'subject-shared'))).toEqual({ status: 302, location: '/settings/sign-ins' });
    expect(where(await link(await person('bert'), standIn, 'subject-shared'))).toEqual(failed('oidc_taken'));
    expect(server().identities!.store.forUser(idFor('bert'))).toEqual([]);
  });

  it('adding, when the session at the callback is another account\'s, or no session at all, adds nothing', async () => {
    const standIn = await setUp();
    const anna = await person('anna');
    const bert = await person('bert');
    const sessionName = 'board_session';
    standIn.subject = 'subject-of-anna';
    const started = await startLink(anna);
    const back = await standIn.visit(started.body.url);
    // anna's browser now carries bert's session beside anna's flow.
    anna.cookies.set(sessionName, bert.cookies.get(sessionName)!);
    expect(where(await callback(anna, back))).toEqual(failed('oidc_failed'));
    // And without any session.
    const anna2 = await w().signedIn('anna');
    const started2 = await startLink(anna2);
    const back2 = await standIn.visit(started2.body.url);
    anna2.cookies.delete(sessionName);
    expect(where(await callback(anna2, back2))).toEqual(failed('oidc_failed'));
    // A session that ended (signed out) between the start and the callback.
    const anna3 = await w().signedIn('anna');
    const started3 = await startLink(anna3);
    const back3 = await standIn.visit(started3.body.url);
    const kept = anna3.cookies.get(sessionName)!;
    await anna3.api('DELETE', '/api/session');
    anna3.cookies.set(sessionName, kept);
    expect(where(await callback(anna3, back3))).toEqual(failed('oidc_failed'));
    expect(server().identities!.store.forUser(idFor('anna'))).toEqual([]);
    expect(server().identities!.store.forUser(idFor('bert'))).toEqual([]);
  });

  it('a suspended account does not sign in; one being deleted is answered as unknown', async () => {
    const standIn = await setUp();
    expect(where(await link(await person('anna'), standIn))).toEqual({ status: 302, location: '/settings/sign-ins' });
    server().accounts.setSuspended(idFor('anna'), true);
    expect(where(await signInWith(standIn))).toEqual(failed('oidc_suspended'));
    server().accounts.setSuspended(idFor('anna'), false);
    expect(where(await signInWith(standIn))).toEqual({ status: 302, location: '/' });
    // Marked for deletion, held by another process so that this hub does not take the steps now.
    const now = new Date().toISOString();
    server()
      .db.prepare(`INSERT INTO account_deletions (user_id, handle, kind, workspace, by_whom, started_at, step, step_at, lease_owner, lease_until) VALUES ('${idFor('anna')}', 'anna', 'person', 'provisioned', 'person', ?, 'marked', ?, 'another process', ?)`)
      .run(now, now, Date.now() + 3_600_000);
    expect(where(await signInWith(standIn))).toEqual(failed('oidc_unknown'));
  });

  it('removing one mails the person; an account without a password keeps its last way in, and its empty password signs nobody in', async () => {
    const standIn = await setUp();
    const browser = await person('anna', 'anna@example.org');
    expect(where(await link(browser, standIn))).toEqual({ status: 302, location: '/settings/sign-ins' });
    let mails = await w().mailsTo('anna@example.org');
    expect(mails.map((m) => m.subject)).toEqual(['Sign-in with Example ID was added to your Example board']);
    expect(mails[0]!.text).toContain('Sign-in with Example ID was added to the Example board @anna just now.');
    const id = (await browser.api('GET', '/api/me/identities')).body.identities[0].id as string;
    // As an account without a password: its last available way in stays.
    const hash = (server().db.prepare(`SELECT password FROM users WHERE id = '${idFor('anna')}'`).get() as { password: string }).password;
    server().db.prepare(`UPDATE users SET password = '' WHERE id = '${idFor('anna')}'`).run();
    const refused = await browser.api('DELETE', `/api/me/identities/${id}`);
    expect([refused.status, refused.body.error.code]).toEqual([409, 'last_sign_in']);
    expect((await w().browser().api('POST', '/api/session', { login: 'anna', password: '' })).body.error.code).toBe('bad_credentials');
    expect((await w().browser().api('POST', '/api/session', { login: 'anna', password: 'anything at all' })).body.error.code).toBe('bad_credentials');
    // With a password again, it goes, and the person is told.
    server().db.prepare(`UPDATE users SET password = ? WHERE id = '${idFor('anna')}'`).run(hash);
    expect((await browser.api('DELETE', `/api/me/identities/${id}`)).status).toBe(200);
    expect((await browser.api('DELETE', `/api/me/identities/${id}`)).status).toBe(404);
    mails = await w().mailsTo('anna@example.org');
    expect(mails.map((m) => m.subject)).toEqual(['Sign-in with Example ID was added to your Example board', 'Sign-in with Example ID was removed from your Example board']);
    expect(where(await signInWith(standIn))).toEqual(failed('oidc_unknown'));
  });

  it('a password reset removes the identities, and the mail says so', async () => {
    const standIn = await setUp();
    const browser = await person('anna', 'anna@example.org');
    expect(where(await link(browser, standIn))).toEqual({ status: 302, location: '/settings/sign-ins' });
    const code = server().accounts.createPasswordReset(idFor('anna'));
    expect((await w().browser().api('POST', `/api/password-resets/${code}`, { password: 'a new password for anna' })).status).toBe(200);
    expect(server().identities!.store.forUser(idFor('anna'))).toEqual([]);
    const mails = await w().mailsTo('anna@example.org');
    expect(mails.at(-1)!.subject).toBe('Your Example password was set anew');
    expect(mails.at(-1)!.text).toContain('Its sign-ins with other services were removed with it');
    expect(where(await signInWith(standIn))).toEqual(failed('oidc_unknown'));
  });
});

describe('the operator\'s file', () => {
  it('off: no field in the options, and every path answers 404 oidc_off', async () => {
    await setUp({ off: true });
    const browser = await person('anna');
    expect((await w().browser().api('GET', '/api/signin/options')).body).not.toHaveProperty('providers');
    for (const [method, url, body] of [
      ['POST', '/api/signin/oidc/example', { purpose: 'signin' }],
      ['GET', '/api/signin/oidc/example/callback?code=x&state=y', undefined],
      ['GET', '/api/me/identities', undefined],
      ['POST', '/api/me/identities/example', { password: PASSWORD }],
      ['DELETE', '/api/me/identities/oi_aaaaaaaaaaaaaaaa', undefined],
    ] as const) {
      const res = await browser.api(method, url, body);
      expect([url, res.status, res.body.error?.code]).toEqual([url, 404, 'oidc_off']);
    }
  });

  it('a provider taken out of the file: its identity is listed as not available and signs nobody in', async () => {
    const standIn = await setUp();
    expect(where(await link(await person('anna'), standIn))).toEqual({ status: 302, location: '/settings/sign-ins' });
    const dataDir = w().dataDir;
    await w().close();
    const other = await newStandIn();
    world = await createMailWorld({ config: { oidc: { providers: [other.provider('other', 'Other ID')] } }, hub: { dataDir } as never });
    other.now = () => w().clock.now;
    const anna = await w().signedIn('anna');
    expect((await anna.api('GET', '/api/me/identities')).body.identities).toEqual([expect.objectContaining({ provider: 'example', name: 'example', available: false })]);
    expect((await w().browser().api('GET', '/api/signin/options')).body.providers).toEqual([{ id: 'other', name: 'Other ID' }]);
    expect((await startSignIn(w().browser())).body.error.code).toBe('unknown_provider');
    expect(where(await callback(w().browser(), '/api/signin/oidc/example/callback?code=x&state=y'))).toEqual(failed('oidc_failed'));
    // The same subject at another issuer is another identity.
    expect(where(await signInWith(other, 'subject-of-anna', w().browser(), 'other'))).toEqual(failed('oidc_unknown'));
  });
});

describe('the cookie, the limits and the proxy', () => {
  it('the flow\'s cookie: __Host-, Secure, HttpOnly, Lax and ten minutes on https; without __Host- and Secure on http; ended at the callback', async () => {
    const standIn = await setUp({ config: { publicOrigin: 'https://board.example.org' } });
    const browser = w().browser();
    const started = await startSignIn(browser);
    expect(started.headers.getSetCookie()).toEqual([expect.stringMatching(/^__Host-board_oidc=hs256\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}; Max-Age=600; Path=\/; HttpOnly; Secure; SameSite=Lax$/)]);
    expect(new URL(started.body.url).searchParams.get('redirect_uri')).toBe('https://board.example.org/api/signin/oidc/example/callback');
    const answer = await callback(browser, await standIn.visit(started.body.url));
    expect(answer.cookies.find((c) => c.startsWith('__Host-board_oidc='))).toMatch(/^__Host-board_oidc=; Max-Age=0; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
    await w().close();
    world = null;

    await setUp();
    const plain = await startSignIn(w().browser());
    expect(plain.headers.getSetCookie()).toEqual([expect.stringMatching(/^board_oidc=hs256\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}; Max-Age=600; Path=\/; HttpOnly; SameSite=Lax$/)]);
  });

  it('starting needs the board\'s Origin and takes no token; each path takes no token of the board', async () => {
    await setUp();
    const browser = await person('anna');
    for (const origin of ['http://localhost:4401', 'https://evil.example']) expect((await w().browser().api('POST', '/api/signin/oidc/example', { purpose: 'signin' }, { origin })).status).toBe(403);
    expect((await w().browser().api('POST', '/api/signin/oidc/example', { purpose: 'link' })).body.error.code).toBe('invalid_body');
    expect((await w().browser().api('POST', '/api/signin/oidc/example', { purpose: 'signin', invite: 'x' })).body.error.code).toBe('invalid_body');
    const token = w().tokenFor('anna');
    for (const [method, url] of [
      ['POST', '/api/signin/oidc/example'],
      ['GET', '/api/signin/oidc/example/callback'],
      ['GET', '/api/me/identities'],
      ['POST', '/api/me/identities/example'],
    ] as const) {
      const res = await w().browser().api(method, url, method === 'GET' ? undefined : {}, { authorization: `Bearer ${token}` });
      expect([url, res.status]).toEqual([url, 403]);
    }
    expect((await browser.api('POST', '/api/me/identities/nobody', { password: PASSWORD })).body.error.code).toBe('unknown_provider');
  });

  it('the limits: 30 starts and 30 callbacks of a valid flow per client address in 15 minutes, and 8 token exchanges at once', async () => {
    const standIn = await setUp();
    const browser = w().browser();
    for (let i = 0; i < 30; i++) expect((await startSignIn(browser)).status).toBe(200);
    const refused = await startSignIn(browser);
    expect([refused.status, refused.body.error.code, refused.headers.get('retry-after') !== null]).toEqual([429, 'too_many_attempts', true]);
    // Callbacks without a flow of the hub's own spend nothing of the address's allowance.
    const shared = w().browser();
    for (let i = 0; i < 100; i++) expect(where(await callback(shared, '/api/signin/oidc/example/callback?code=x&state=y'))).toEqual(failed('oidc_expired'));
    // Flows started elsewhere, their callbacks all from one address: the 31st is refused.
    for (let i = 0; i < 31; i++) {
      const starter = w().browser();
      const started = await startSignIn(starter);
      shared.cookies.set('board_oidc', flowCookie(starter)!);
      const answer = where(await callback(shared, await standIn.visit(started.body.url)));
      expect([i, answer]).toEqual([i, i < 30 ? failed('oidc_unknown') : failed('oidc_busy')]);
    }
    // Nine flows at the token endpoint at once, which does not answer: the ninth is refused at once.
    const flows = await Promise.all(
      Array.from({ length: 9 }, async () => {
        const b = w().browser();
        const started = await startSignIn(b);
        return { b, back: await standIn.visit(started.body.url) };
      }),
    );
    standIn.misbehave.set('/token', 'silent');
    const answers = await Promise.all(flows.map(({ b, back }) => callback(b, back)));
    expect(answers.map((a) => a.location).sort()).toEqual(['/?signin=oidc_busy', ...Array(8).fill('/?signin=oidc_unreachable')]);
  });

  it('a provider that does not answer: starting is refused with 502, and the hub goes on', async () => {
    const standIn = await setUp();
    standIn.misbehave.set(DISCOVERY_PATH, 'error');
    const res = await startSignIn(w().browser());
    expect([res.status, res.body.error.code]).toEqual([502, 'oidc_unreachable']);
    expect(w().log).toContain('oidc.unreachable provider=example reason=status');
    standIn.misbehave.delete(DISCOVERY_PATH);
    expect((await startSignIn(w().browser())).status).toBe(200);
    expect(w().log).toContain('oidc.ready provider=example');
    // Nothing of the client's secret in any line.
    expect(w().log.join('\n')).not.toContain(standIn.clientSecret);
  });

  it('behind TRUSTED_PROXIES: only through the proxy, never from elsewhere', async () => {
    const standIn = await setUp({ config: { trustedProxies: ['10.9.0.2'] } });
    const send = (method: string, url: string, socket: string, body?: unknown, cookie?: string) =>
      w().hub.shellApp.request(
        `${BASE}${url}`,
        { method, headers: { 'content-type': 'application/json', origin: w().hub.config.publicOrigin, ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) },
        { incoming: { socket: { remoteAddress: socket } } },
      );
    const elsewhere = await send('POST', '/api/signin/oidc/example', '172.30.4.2', { purpose: 'signin' });
    expect([elsewhere.status, ((await elsewhere.json()) as { error: { code: string } }).error.code]).toEqual([403, 'not_from_workspace']);
    expect((await send('GET', '/api/signin/oidc/example/callback?code=x&state=y', '172.30.4.2')).status).toBe(403);
    // A session's own paths too: anna's session cookie, sent from elsewhere than the proxy.
    await w().person('anna');
    const session = server().accounts.createSession(idFor('anna'));
    expect((await send('GET', '/api/me/identities', '172.30.4.2', undefined, `board_session=${session}`)).status).toBe(403);
    expect((await send('GET', '/api/me/identities', '10.9.0.2', undefined, `board_session=${session}`)).status).toBe(200);
    const through = await send('POST', '/api/signin/oidc/example', '10.9.0.2', { purpose: 'signin' });
    expect(through.status).toBe(200);
    const cookie = through.headers.getSetCookie()[0]!.split(';')[0]!;
    const back = await standIn.visit(((await through.json()) as { url: string }).url);
    const answer = await send('GET', back, '10.9.0.2', undefined, cookie);
    expect([answer.status, answer.headers.get('location')]).toEqual([302, '/?signin=oidc_unknown']);
  });
});
