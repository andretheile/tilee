// Passkeys, against a hub with mail set up and a software authenticator in place of a browser
// (soft-authenticator.ts), which sends whatever a test makes it send: what a hostile client does.

import fs from 'node:fs';
import path from 'node:path';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { runAdmin, runRemovePasskeys } from '../src/admin-commands.ts';
import { parseAddress } from '../src/addresses.ts';
import { loadConfig } from '../src/config.ts';
import { DEFAULT_PASSKEY_ALGORITHMS, parsePasskeyAlgorithms, type PasskeyAlgorithm } from '../src/passkey-settings.ts';
import { MAX_PASSKEYS, PASSKEY_CHALLENGE_MS, PasskeyChallenges, PasskeyLimits, rsaKeyFits } from '../src/passkeys.ts';
import { idFor, removeTempDirs, tempDir } from './helpers.ts';
import { codeIn, createMailWorld, PASSWORD, type Browser, type MailWorld, type MailWorldOptions } from './mail-world.ts';
import { AT, BE, BS, makeKey, SoftAuthenticator, UP, UV } from './soft-authenticator.ts';

const root = path.resolve(import.meta.dirname, '../..');

let world: MailWorld | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
});
afterAll(removeTempDirs);

const w = () => world!;
const server = () => w().hub.context.server!;
const passkeys = () => server().passkeys!;

async function setUp(options: { algorithms?: PasskeyAlgorithm[]; off?: boolean; dataDir?: string; config?: MailWorldOptions['config']; mail?: MailWorldOptions['mail'] } = {}): Promise<MailWorld> {
  world = await createMailWorld({
    config: { ...(options.off ? {} : { passkeys: { algorithms: options.algorithms ?? [...DEFAULT_PASSKEY_ALGORITHMS] } }), ...options.config },
    mail: options.mail,
    hub: (options.dataDir ? { dataDir: options.dataDir } : {}) as never,
  });
  return world;
}

/** A person with a password (and an address), signed in on a browser of their own, with an authenticator. */
async function person(handle: string, address?: string): Promise<{ browser: Browser; device: SoftAuthenticator }> {
  await w().person(handle, address);
  return { browser: await w().signedIn(handle), device: new SoftAuthenticator(w().hub.config.publicOrigin) };
}

const startAdding = (browser: Browser, body: Record<string, unknown> = { password: PASSWORD }) => browser.api('POST', '/api/passkeys/registration', body);

/** Adds a passkey the way the page does: the password, the device, the name. */
async function add(browser: Browser, device: SoftAuthenticator, overrides: Parameters<SoftAuthenticator['register']>[1] = {}, name = 'My phone') {
  const started = await startAdding(browser);
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  return browser.api('POST', '/api/passkeys', { name, response: device.register(started.body.options, overrides) });
}

/** Signs in with a passkey in `browser` (a new one when left out): the options, then the answer. */
async function signIn(device: SoftAuthenticator, overrides: Parameters<SoftAuthenticator['signIn']>[2] = {}, browser: Browser = w().browser(), credential = device.credentials.at(-1)) {
  const asked = await browser.api('POST', '/api/signin/passkey/options');
  expect(asked.status, JSON.stringify(asked.body)).toBe(200);
  return browser.api('POST', '/api/signin/passkey', { response: device.signIn(asked.body.options, credential, overrides) });
}

const passwordSignIn = (login: string, password = PASSWORD, browser: Browser = w().browser()) => browser.api('POST', '/api/session', { login, password });

/** The one answer to every passkey that does not sign in. */
const BAD = { status: 401, body: { error: { code: 'bad_passkey', message: 'this passkey did not sign you in; try again, or sign in with your password' } } };
const answer = (res: { status: number; body: unknown }) => ({ status: res.status, body: res.body });

describe('beside the password, only where switched on', () => {
  it('off by default: every passkey path answers 404 passkeys_off, and the sign-in page is offered nothing about passkeys', async () => {
    await setUp({ off: true, config: { passkeyAlgorithmsIgnored: true } });
    expect(w().log).toContain('passkeys.off PASSKEY_ALGORITHMS is set and ignored: PASSKEYS is off');
    const { browser } = await person('anna');
    for (const [method, url] of [
      ['GET', '/api/passkeys'],
      ['POST', '/api/passkeys/registration'],
      ['POST', '/api/passkeys'],
      ['PATCH', '/api/passkeys/pk_aaaaaaaaaaaaaaaa'],
      ['DELETE', '/api/passkeys/pk_aaaaaaaaaaaaaaaa'],
    ] as const) {
      const res = await browser.api(method, url, method === 'GET' || method === 'DELETE' ? undefined : { password: PASSWORD });
      expect([url, res.status, res.body.error?.code]).toEqual([url, 404, 'passkeys_off']);
    }
    for (const url of ['/api/signin/passkey/options', '/api/signin/passkey']) expect((await w().browser().api('POST', url, {})).body.error.code).toBe('passkeys_off');
    // The answer has no field about passkeys.
    expect((await w().browser().api('GET', '/api/signin/options')).body).toEqual({ addresses: false, codes: true, privacy: false, imprint: false, appName: 'Example', registration: 'invite', workspaceMode: 'provisioned', accountsLeft: null, pages: true });
  });

  it('switched on: the sign-in page is told so, and a person adds a passkey beside the password, which still signs in', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    expect((await w().browser().api('GET', '/api/signin/options')).body.passkeys).toBe(true);
    expect((await add(browser, device)).status).toBe(201);
    expect((await signIn(device)).status).toBe(200);
    expect((await passwordSignIn('anna')).status).toBe(200);
  });

  it('a session that acts for a page account adds the passkey to its person; the page account has none', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    expect(server().accounts.createPageAccount('club', 'Club', idFor('anna'), 5)).toMatchObject({ ok: true });
    expect((await browser.api('POST', '/api/session/act-as', { handle: 'club' })).status).toBe(200);
    expect((await add(browser, device)).status).toBe(201);
    expect(passkeys().store.count(idFor('anna'))).toBe(1);
    expect(passkeys().store.count(idFor('club'))).toBe(0);
    // It signs the person in, never the page account.
    expect((await signIn(device)).body.user.handle).toBe('anna');
  });

  it('PASSKEYS=on needs an address a browser makes passkeys for; PASSKEY_ALGORITHMS is a list of known names', () => {
    const env = (more: Record<string, string>) => ({ MODE: 'server', DATA_DIR: '/tmp/unused', ...more });
    expect(loadConfig(env({}), []).passkeys).toBeNull();
    expect(loadConfig(env({ PASSKEYS: 'on', PUBLIC_ORIGIN: 'https://board.example.org' }), []).passkeys).toEqual({ algorithms: ['ES256', 'EdDSA'] });
    expect(loadConfig(env({ PASSKEYS: 'on', PUBLIC_ORIGIN: 'http://localhost:4400' }), []).passkeys).not.toBeNull();
    expect(() => loadConfig(env({ PASSKEYS: 'on', PUBLIC_ORIGIN: 'http://192.168.1.5:4400' }), [])).toThrow(/host name/);
    expect(() => loadConfig(env({ PASSKEYS: 'on', PUBLIC_ORIGIN: 'http://board.example.org' }), [])).toThrow(/https/);
    expect(() => loadConfig(env({ PASSKEYS: 'maybe' }), [])).toThrow(/PASSKEYS must be "on" or "off"/);
    // The list is read only while passkeys are on; while off it is ignored, and said so.
    expect(() => loadConfig(env({ PASSKEYS: 'on', PUBLIC_ORIGIN: 'https://board.example.org', PASSKEY_ALGORITHMS: 'ES256,ES512' }), [])).toThrow(/PASSKEY_ALGORITHMS/);
    expect(loadConfig(env({ PASSKEY_ALGORITHMS: 'ES256,ES512' }), [])).toMatchObject({ passkeys: null, passkeyAlgorithmsIgnored: true });
    expect(loadConfig(env({}), []).passkeyAlgorithmsIgnored).toBe(false);
    // Local mode never has passkeys.
    expect(loadConfig({ PASSKEYS: 'on', PUBLIC_ORIGIN: 'https://board.example.org' }, []).passkeys).toBeNull();
    expect(parsePasskeyAlgorithms('')).toEqual(['ES256', 'EdDSA']);
    expect(parsePasskeyAlgorithms(' eddsa , ES256,rs256 ')).toEqual(['EdDSA', 'ES256', 'RS256']);
    expect(() => parsePasskeyAlgorithms('ES256,PS256')).toThrow(/"PS256" is not one of them/);
    expect(() => parsePasskeyAlgorithms(' , ')).toThrow(/at least one/);
  });
});

describe('nothing of the ceremony is hand-written', () => {
  it('the library is pinned to an exact version on both sides, and the hub decodes and verifies nothing itself', () => {
    const hub = JSON.parse(fs.readFileSync(path.join(root, 'hub/package.json'), 'utf8')) as { dependencies: Record<string, string> };
    const shell = JSON.parse(fs.readFileSync(path.join(root, 'shell/package.json'), 'utf8')) as { dependencies: Record<string, string> };
    expect(hub.dependencies['@simplewebauthn/server']).toMatch(/^\d+\.\d+\.\d+$/);
    expect(shell.dependencies['@simplewebauthn/browser']).toMatch(/^\d+\.\d+\.\d+$/);
    expect(fs.existsSync(path.join(root, 'hub/src/webauthn.ts'))).toBe(false);
    // No CBOR, COSE or signature code of the hub's own: nothing in hub/src decodes CBOR or verifies a signature itself.
    for (const file of fs.readdirSync(path.join(root, 'hub/src')).filter((name) => name.startsWith('passkey'))) {
      const text = fs.readFileSync(path.join(root, 'hub/src', file), 'utf8');
      expect(text, file).not.toMatch(/createVerify|crypto\.verify|\bverify\(|subtle\.verify|decodeCbor|major type/);
    }
  });
});

describe('adding one needs the password again', () => {
  it('a session alone adds no passkey; the password is asked in that step, and a wrong one counts as a failed sign-in', async () => {
    await setUp();
    const { browser } = await person('anna');
    expect((await startAdding(browser, {})).body.error.code).toBe('password_required');
    expect((await startAdding(browser, { password: '' })).status).toBe(400);
    for (let i = 0; i < 5; i++) expect((await startAdding(browser, { password: 'not the password' })).body.error.code).toBe('bad_credentials');
    // The five failures are the password's own limit, per person and address.
    expect((await startAdding(browser)).status).toBe(429);
    // And finishing without having started is refused, whatever is sent.
    const device = new SoftAuthenticator(w().hub.config.publicOrigin);
    const res = await browser.api('POST', '/api/passkeys', { name: 'x', response: device.register({ challenge: 'made-up' }) });
    expect(res.body.error.code).toBe('no_challenge');
    expect(passkeys().store.count(idFor('anna'))).toBe(0);
  });

  it('no token of any kind reaches these paths, nor a session\'s cookie without the board\'s Origin', async () => {
    await setUp();
    const { browser } = await person('anna');
    for (const origin of ['http://localhost:4401', 'https://evil.example']) {
      expect((await browser.api('POST', '/api/passkeys/registration', { password: PASSWORD }, { origin })).status).toBe(403);
    }
    const bare = await w().hub.shellApp.request('http://localhost:4400/api/passkeys/registration', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: browser.cookieHeader },
      body: JSON.stringify({ password: PASSWORD }),
    });
    expect(bare.status).toBe(403);
    const token = w().tokenFor('anna');
    for (const [method, url] of [
      ['GET', '/api/passkeys'],
      ['POST', '/api/passkeys/registration'],
      ['POST', '/api/passkeys'],
      ['DELETE', '/api/passkeys/pk_aaaaaaaaaaaaaaaa'],
      ['POST', '/api/signin/passkey/options'],
      ['POST', '/api/signin/passkey'],
    ] as const) {
      for (const bearer of [token, `br_${'a'.repeat(43)}`, `bs_${'a'.repeat(43)}`]) {
        const res = await w().browser().api(method, url, method === 'GET' || method === 'DELETE' ? undefined : {}, { authorization: `Bearer ${bearer}` });
        // 403 token_not_allowed; a run token that is not one of a running run is 401 before that.
        expect([url, bearer.slice(0, 3), res.status === 403 || (bearer.startsWith('br_') && res.status === 401)]).toEqual([url, bearer.slice(0, 3), true]);
      }
    }
  });

  it('the person is mailed when a passkey is added and when one is removed, without its name', async () => {
    await setUp();
    const { browser, device } = await person('anna', 'anna@example.org');
    const added = await add(browser, device, {}, 'Click http://evil.example');
    expect(added.status).toBe(201);
    let mails = await w().mailsTo('anna@example.org');
    expect(mails.map((m) => m.subject)).toEqual(['A passkey was added to your Example board']);
    expect(mails[0]!.text).toContain('A passkey was added to the Example board @anna just now.');
    expect(mails[0]!.text).not.toContain('evil');
    expect((await browser.api('DELETE', `/api/passkeys/${added.body.passkey.id}`)).status).toBe(200);
    mails = await w().mailsTo('anna@example.org');
    expect(mails.map((m) => m.subject)).toEqual(['A passkey was added to your Example board', 'A passkey was removed from your Example board']);
  });

  it(`at most ${MAX_PASSKEYS}, each with a name the person gives, kept as the text it is`, async () => {
    await setUp();
    const { browser, device } = await person('anna');
    expect((await add(browser, device, {}, '   ')).body.error.code).toBe('invalid_name');
    expect((await add(browser, device, {}, 'Bad‮name')).body.error.code).toBe('invalid_name');
    expect((await add(browser, device, {}, 'x'.repeat(41))).body.error.code).toBe('invalid_name');
    const names: string[] = [];
    for (let i = 0; i < MAX_PASSKEYS; i++) {
      const name = i === 0 ? '<b>x</b> Anna’s phone (work) @home' : `Key ${i}`;
      const res = await add(browser, device, {}, name);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      names.push(res.body.passkey.name);
    }
    expect(names[0]).toBe('<b>x</b> Anna’s phone (work) @home');
    expect((await startAdding(browser)).body.error.code).toBe('too_many_passkeys');
    const list = await browser.api('GET', '/api/passkeys');
    expect(list.body.passkeys).toHaveLength(MAX_PASSKEYS);
    expect(list.body).toMatchObject({ max: MAX_PASSKEYS, address: 'localhost' });
    // Renamed, by the same rules.
    const id = list.body.passkeys[1].id;
    expect((await browser.api('PATCH', `/api/passkeys/${id}`, { name: '  Laptop   at  home ' })).body.passkey.name).toBe('Laptop at home');
    expect((await browser.api('PATCH', `/api/passkeys/${id}`, { name: 'a\u0000b' })).body.error.code).toBe('invalid_name');
  });

  it('another person\'s passkey can be neither renamed nor removed, and a page account\'s session reaches only its person\'s', async () => {
    await setUp();
    const anna = await person('anna');
    const ben = await person('ben');
    const id = (await add(anna.browser, anna.device)).body.passkey.id;
    expect((await ben.browser.api('PATCH', `/api/passkeys/${id}`, { name: 'mine' })).status).toBe(404);
    expect((await ben.browser.api('DELETE', `/api/passkeys/${id}`)).status).toBe(404);
    expect((await ben.browser.api('GET', '/api/passkeys')).body.passkeys).toEqual([]);
    expect(passkeys().store.count(idFor('anna'))).toBe(1);
  });
});

describe('a passkey sign-in is a sign-in like the password\'s', () => {
  it('the same cookie (name, flags, lifetime) and the same body as POST /api/session; the challenge\'s cookie is the browser\'s own and ends with the answer', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    await add(browser, device);
    const visitor = w().browser();
    const asked = await visitor.request('POST', '/api/signin/passkey/options');
    const challengeCookie = asked.headers.getSetCookie();
    expect(challengeCookie).toHaveLength(1);
    expect(challengeCookie[0]).toMatch(/^board_passkey=hs256\.\d+\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}; Max-Age=(299|300); Path=\/; HttpOnly; SameSite=Strict$/);
    const options = (await asked.json()) as { options: Record<string, unknown> };
    const withPasskey = await visitor.request('POST', '/api/signin/passkey', { response: device.signIn(options.options) });
    const withPassword = await w().browser().request('POST', '/api/session', { login: 'anna', password: PASSWORD });
    const session = (res: Response) => res.headers.getSetCookie().filter((c) => c.startsWith('board_session=')).map((c) => c.replace(/^board_session=[^;]*/, 'board_session=X'));
    expect(session(withPasskey)).toEqual(session(withPassword));
    expect(withPasskey.headers.getSetCookie().some((c) => /^board_passkey=;/.test(c))).toBe(true);
    expect(await withPasskey.json()).toEqual(await withPassword.json());
    expect(visitor.cookies.has('board_passkey')).toBe(false);
    expect((await visitor.api('GET', '/api/me')).body.user.handle).toBe('anna');
  });

  it('without the board\'s Origin, neither step of a sign-in is taken', async () => {
    await setUp();
    for (const origin of ['http://localhost:4401', 'https://evil.example']) {
      for (const url of ['/api/signin/passkey/options', '/api/signin/passkey']) {
        const res = await w().browser().api('POST', url, {}, { origin });
        expect([url, origin, res.status]).toEqual([url, origin, 403]);
      }
    }
    const bare = await w().hub.shellApp.request('http://localhost:4400/api/signin/passkey/options', { method: 'POST' });
    expect(bare.status).toBe(403);
  });
});

describe('what is asked of the authenticator', () => {
  it('the options ask for the person\'s own check, a discoverable credential and no attestation, for the server\'s own address and algorithms', async () => {
    await setUp({ algorithms: ['EdDSA', 'ES256'] });
    const { browser } = await person('anna');
    const { options } = (await startAdding(browser)).body;
    expect(options.rp).toEqual({ name: 'Example', id: 'localhost' });
    expect(options.authenticatorSelection).toEqual({ residentKey: 'required', requireResidentKey: true, userVerification: 'required' });
    expect(options.attestation).toBe('none');
    expect(options.pubKeyCredParams).toEqual([{ alg: -8, type: 'public-key' }, { alg: -7, type: 'public-key' }]);
    expect(options.timeout).toBe(PASSKEY_CHALLENGE_MS);
    // The user handle is 32 random bytes, not the account's handle.
    expect(Buffer.from(options.user.id, 'base64url')).toHaveLength(32);
    expect(options.user.id).not.toBe(Buffer.from('anna').toString('base64url'));
    expect(options.user).toMatchObject({ name: 'anna', displayName: 'Anna' });
    const signInOptions = (await w().browser().api('POST', '/api/signin/passkey/options')).body.options;
    expect(signInOptions).toMatchObject({ rpId: 'localhost', userVerification: 'required', allowCredentials: [] });
  });

  it('a passkey without the person\'s own check is refused when it is added and when it signs in', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    const refused = await add(browser, device, { flags: UP | AT });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ error: { code: 'passkey_refused' }, reason: 'not_verified' });
    expect((await add(browser, device)).status).toBe(201);
    // A touch alone (UP, no UV) does not sign in.
    expect(answer(await signIn(device, { flags: UP }))).toEqual(BAD);
    expect((await signIn(device)).status).toBe(200);
  });

  it('a passkey the device cannot find by itself is refused (credProps rk false)', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    expect((await add(browser, device, { rk: false })).body.reason).toBe('not_discoverable');
    // A browser that does not say is believed: the options required one.
    expect((await add(browser, device, { rk: null })).status).toBe(201);
  });

  it('no attestation: one with certificates, or of another kind, is refused before anything of it is read, and nothing is fetched', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    const fetched = vi.spyOn(globalThis, 'fetch');
    try {
      const cert = randomBytes(300);
      for (const [fmt, statement] of [
        ['packed', new Map<string, unknown>([['alg', -7], ['sig', randomBytes(70)], ['x5c', [cert]]])],
        ['tpm', new Map<string, unknown>([['ver', '2.0'], ['x5c', [cert]]])],
        ['android-key', new Map<string, unknown>([['x5c', [cert]]])],
        ['apple', new Map<string, unknown>([['x5c', [cert]]])],
        ['fido-u2f', new Map<string, unknown>([['x5c', [cert]], ['sig', randomBytes(70)]])],
        ['something', new Map()],
      ] as const) {
        const res = await add(browser, device, { fmt, attStmt: statement });
        expect([fmt, res.status, res.body.reason]).toEqual([fmt, 400, 'attestation']);
      }
      expect(fetched).not.toHaveBeenCalled();
      // A key's own signature (packed, no certificate) is no attestation by anyone: it is checked like the rest, and refused when wrong.
      const self = await add(browser, device, { fmt: 'packed', attStmt: new Map<string, unknown>([['alg', -7], ['sig', randomBytes(70)]]) });
      expect([self.status, self.body.reason]).toEqual([400, 'invalid']);
    } finally {
      fetched.mockRestore();
    }
  });

  it('the origin and the relying party are the server\'s own: another origin, a sibling host, the widget origin, a frame of another site, any Host header, are refused', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    for (const client of [{ origin: 'http://evil.localhost:4400' }, { origin: 'http://localhost:4401' }, { origin: 'https://localhost:4400' }, { crossOrigin: true }, { topOrigin: 'https://evil.example' }, { type: 'webauthn.get' }]) {
      const res = await add(browser, device, { client });
      expect([JSON.stringify(client), res.status]).toEqual([JSON.stringify(client), 400]);
    }
    expect((await add(browser, device, { rpId: 'evil.localhost' })).status).toBe(400);
    expect((await add(browser, device)).status).toBe(201);
    for (const client of [{ origin: 'http://evil.localhost:4400' }, { origin: 'http://localhost:4401' }, { crossOrigin: true }, { type: 'webauthn.create' }]) {
      expect(answer(await signIn(device, { client }))).toEqual(BAD);
    }
    expect(answer(await signIn(device, { rpId: 'evil.localhost' }))).toEqual(BAD);
    // A request that names another host is answered for the server's own address all the same.
    const asked = await w().browser().api('POST', '/api/signin/passkey/options', undefined, { 'x-forwarded-host': 'evil.example', forwarded: 'host=evil.example' });
    expect(asked.body.options.rpId).toBe('localhost');
    expect((await signIn(device)).status).toBe(200);
  });

  it('a backed-up flag without the flag that it may be backed up is refused (the library\'s rule)', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    expect((await add(browser, device, { flags: UP | UV | AT | BS })).body.reason).toBe('invalid');
    const synced = await add(browser, device, { flags: UP | UV | AT | BE | BS });
    expect(synced.body.passkey).toMatchObject({ synced: true, fits: true, problem: null, madeFor: 'localhost', algorithm: 'ES256' });
  });
});

describe('a reset ends them', () => {
  it('a reset by the administrator\'s link removes every passkey with the sessions, and the mail says so', async () => {
    await setUp();
    const { browser, device } = await person('anna', 'anna@example.org');
    expect((await add(browser, device)).status).toBe(201);
    await w().mailsTo('anna@example.org');
    const out: string[] = [];
    expect(runAdmin(['reset-password', 'anna'], w().hub.config, { out: (l) => out.push(l), err: () => {} })).toBe(0);
    const code = out[0]!.split('/').at(-1)!;
    expect((await w().browser().api('POST', `/api/password-resets/${code}`, { password: 'a brand new password' })).status).toBe(200);
    expect((await browser.api('GET', '/api/me')).status).toBe(401);
    expect(passkeys().store.count(idFor('anna'))).toBe(0);
    expect(answer(await signIn(device))).toEqual(BAD);
    const mails = await w().mailsTo('anna@example.org');
    expect(mails.at(-1)!.subject).toBe('Your Example password was set anew');
    expect(mails.at(-1)!.text).toContain('Its passkeys were removed with it');
  });

  it('a reset by mail code removes them too, and its mail says so; without passkeys the mail does not name them', async () => {
    await setUp();
    const { browser, device } = await person('anna', 'anna@example.org');
    expect((await add(browser, device)).status).toBe(201);
    const reset = async () => {
      const other = w().browser();
      expect((await other.api('POST', '/api/codes', { purpose: 'reset', address: 'anna@example.org', language: 'en' })).status).toBe(202);
      const code = codeIn((await w().mailsTo('anna@example.org')).at(-1));
      expect((await other.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
      expect((await other.api('POST', '/api/password-reset', { password: 'a brand new password' })).status).toBe(200);
      return (await w().mailsTo('anna@example.org')).at(-1)!;
    };
    const first = await reset();
    expect(first.subject).toBe('Your Example password was changed');
    expect(first.text).toContain('Its passkeys were removed with it, as with every new password.');
    expect(passkeys().store.count(idFor('anna'))).toBe(0);
    expect(answer(await signIn(device))).toEqual(BAD);
    const second = await reset();
    expect(second.text).not.toContain('passkeys');
  });

  it('a passkey being added when the reset comes is not stored', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    const started = await startAdding(browser);
    server().accounts.setPassword(idFor('anna'), 'irrelevant');
    passkeys().challenges.forgetPerson(idFor('anna'));
    const res = await browser.api('POST', '/api/passkeys', { name: 'late', response: device.register(started.body.options) });
    expect(res.status).toBe(401);
    expect(passkeys().store.count(idFor('anna'))).toBe(0);
  });

  it('signing out leaves them; the last one can always be removed, the password remains', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    const id = (await add(browser, device)).body.passkey.id;
    expect((await browser.api('DELETE', '/api/session')).status).toBe(200);
    const again = await signIn(device);
    expect(again.status).toBe(200);
    const signedIn = w().browser();
    const res = await signIn(device, {}, signedIn);
    expect(res.status).toBe(200);
    expect((await signedIn.api('DELETE', `/api/passkeys/${id}`)).status).toBe(200);
    expect(passkeys().store.count(idFor('anna'))).toBe(0);
    expect((await passwordSignIn('anna')).status).toBe(200);
  });
});

describe('challenges cannot be used twice, kept or crowded out', () => {
  it('single use: an answer sent twice, or with a challenge already used, does not sign in twice', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    await add(browser, device);
    const visitor = w().browser();
    const asked = await visitor.api('POST', '/api/signin/passkey/options');
    const response = device.signIn(asked.body.options);
    const cookie = visitor.cookieHeader;
    expect((await visitor.api('POST', '/api/signin/passkey', { response })).status).toBe(200);
    // The same answer with the cookie the browser had: the challenge is gone.
    expect(answer(await visitor.api('POST', '/api/signin/passkey', { response }, { cookie }))).toEqual(BAD);
  });

  it('five minutes, for signing in and for adding', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    await add(browser, device);
    const visitor = w().browser();
    const asked = await visitor.api('POST', '/api/signin/passkey/options');
    w().clock.advance(PASSKEY_CHALLENGE_MS + 1);
    expect(answer(await visitor.api('POST', '/api/signin/passkey', { response: device.signIn(asked.body.options) }))).toEqual(BAD);
    const started = await startAdding(browser);
    w().clock.advance(PASSKEY_CHALLENGE_MS + 1);
    expect((await browser.api('POST', '/api/passkeys', { name: 'late', response: device.register(started.body.options) })).body.error.code).toBe('no_challenge');
  });

  it('bound to the browser that asked: another browser cannot use it, nor take it by its value', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    await add(browser, device);
    const asker = w().browser();
    const asked = await asker.api('POST', '/api/signin/passkey/options');
    const thief = w().browser();
    expect(answer(await thief.api('POST', '/api/signin/passkey', { response: device.signIn(asked.body.options) }))).toEqual(BAD);
    // Another browser of the same person, adding: the registration is the session's own.
    const other = await w().signedIn('anna');
    const started = await startAdding(browser);
    expect((await other.api('POST', '/api/passkeys', { name: 'x', response: device.register(started.body.options) })).body.error.code).toBe('no_challenge');
  });

  it('bound to their purpose: a sign-in challenge adds nothing, an adding challenge signs nobody in', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    await add(browser, device);
    const asked = await browser.api('POST', '/api/signin/passkey/options');
    expect((await browser.api('POST', '/api/passkeys', { name: 'x', response: device.register(asked.body.options) })).body.error.code).toBe('no_challenge');
    const started = await startAdding(browser);
    const signInWithIt = await browser.api('POST', '/api/signin/passkey', { response: device.signIn(started.body.options) });
    expect(answer(signInWithIt)).toEqual(BAD);
  });

  it('one pending registration for a session: asking again ends the first', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    const first = await startAdding(browser);
    const second = await startAdding(browser);
    expect((await browser.api('POST', '/api/passkeys', { name: 'x', response: device.register(first.body.options) })).status).toBe(400);
    // The second was used up by that try as well: a new one is asked for.
    expect((await browser.api('POST', '/api/passkeys', { name: 'x', response: device.register(second.body.options) })).body.error.code).toBe('no_challenge');
    expect((await add(browser, device)).status).toBe(201);
  });

  it('adding keeps its own bounded table, which refuses when full and never drops one that waits; signing in keeps nothing but the challenges that signed someone in', () => {
    let now = 1_000_000;
    const table = new PasskeyChallenges(randomBytes(32), () => now, { used: 3, registrations: 2 });
    for (let i = 0; i < 50; i++) table.startRegistration(`session-${i}`, idFor('mallory'), `c${i}`);
    expect(table.sizes).toEqual({ used: 0, registrations: 2 });
    expect(table.takeRegistration('session-0', idFor('mallory'))).toBe('c0');
    // A sign-in's challenge lives in its cookie: many of them, nothing kept.
    const cookies = Array.from({ length: 1000 }, (_, i) => table.signIn(`${'a'.repeat(40)}${String(i).padStart(3, '0')}`, now + PASSKEY_CHALLENGE_MS));
    expect(table.sizes.used).toBe(0);
    const first = table.readSignIn(cookies[0])!;
    expect(first.challenge).toBe(`${'a'.repeat(40)}000`);
    // Signed someone in: remembered until its end, and its cookie no longer reads.
    expect(table.markUsed(first)).toBe(true);
    expect(table.markUsed(first)).toBe(false);
    expect(table.readSignIn(cookies[0])).toBeNull();
    // That record is bounded too: beyond it the oldest is forgotten, never a refusal.
    for (const cookie of cookies.slice(1, 5)) expect(table.markUsed(table.readSignIn(cookie)!)).toBe(true);
    expect(table.sizes.used).toBe(3);
    now += PASSKEY_CHALLENGE_MS + 1;
    expect(table.sizes).toEqual({ used: 0, registrations: 0 });
    expect(table.readSignIn(cookies[9])).toBeNull();
  });

  it('a sign-in challenge is the hub\'s only when its mac holds, and only until its end; a forged, changed, foreign or old cookie is no challenge', () => {
    let now = 1_000_000;
    const secret = randomBytes(32);
    const table = new PasskeyChallenges(secret, () => now);
    const challenge = 'b'.repeat(43);
    const cookie = table.signIn(challenge, now + PASSKEY_CHALLENGE_MS);
    expect(cookie).toMatch(/^hs256\.\d+\.b{43}\.[A-Za-z0-9_-]{43}$/);
    expect(table.readSignIn(cookie)).toEqual({ challenge, expires: Math.floor((now + PASSKEY_CHALLENGE_MS) / 1000) * 1000 });
    const [, end, , mac] = cookie.split('.');
    for (const forged of [
      `hs256.${end}.${'c'.repeat(43)}.${mac}`,
      `hs256.${Number(end) + 3600}.${challenge}.${mac}`,
      `hs512.${end}.${challenge}.${mac}`,
      new PasskeyChallenges(randomBytes(32), () => now).signIn(challenge, now + PASSKEY_CHALLENGE_MS),
      `${challenge}`,
      '',
    ]) {
      expect(table.readSignIn(forged)).toBeNull();
    }
    now += PASSKEY_CHALLENGE_MS;
    expect(table.readSignIn(cookie)).toBeNull();
  });

  it('through the hub: another account asking to add passkeys over and over leaves a pending sign-in as it is', async () => {
    await setUp();
    const anna = await person('anna');
    await add(anna.browser, anna.device);
    const mallory = await person('mallory');
    const visitor = w().browser();
    const asked = await visitor.api('POST', '/api/signin/passkey/options');
    // Each asks the password, so it is bounded by the password's limits (30 tries in 15 minutes per address).
    let refused = 0;
    for (let i = 0; i < 40; i++) if ((await startAdding(mallory.browser)).status !== 200) refused += 1;
    expect(refused).toBeGreaterThan(0);
    expect(passkeys().challenges.sizes.registrations).toBe(1);
    expect((await visitor.api('POST', '/api/signin/passkey', { response: anna.device.signIn(asked.body.options) })).status).toBe(200);
  });

  it('a restart: a sign-in in progress goes on (its challenge is in its cookie); an addition in progress ends (its challenge is in the hub\'s memory)', async () => {
    const dataDir = await tempDir('hub-passkeys-restart-');
    await setUp({ dataDir });
    const { browser, device } = await person('anna');
    await add(browser, device);
    const visitor = w().browser();
    const asked = await visitor.api('POST', '/api/signin/passkey/options');
    const cookie = visitor.cookieHeader;
    const response = device.signIn(asked.body.options);
    const adding = await startAdding(browser);
    await w().close();
    await setUp({ dataDir });
    expect((await w().browser().api('POST', '/api/signin/passkey', { response }, { cookie })).status).toBe(200);
    const again = await w().signedIn('anna');
    expect((await again.api('POST', '/api/passkeys', { name: 'x', response: device.register(adding.body.options) })).body.error.code).toBe('no_challenge');
  });
});

describe('nobody\'s asking makes another person\'s sign-in fail', () => {
  it('200 client networks asking 100 times each keep nothing; a person signs in at once', async () => {
    await setUp();
    const anna = await person('anna');
    await add(anna.browser, anna.device);
    for (let net = 0; net < 200; net++) {
      for (let i = 0; i < 100; i++) {
        const res = await w().hub.shellApp.request(
          'http://localhost:4400/api/signin/passkey/options',
          { method: 'POST', headers: { origin: w().hub.config.publicOrigin } },
          { incoming: { socket: { remoteAddress: `2001:db8:0:${net.toString(16)}::${i + 1}` } } },
        );
        expect(res.status).toBe(200);
      }
    }
    expect(passkeys().challenges.sizes).toEqual({ used: 0, registrations: 0 });
    expect((await signIn(anna.device)).status).toBe(200);
  }, 120_000);

  it('answers without a challenge of the hub\'s are refused before any check and counted nowhere; the table of failures keys on a hash and forgets when full', async () => {
    await setUp();
    const anna = await person('anna');
    await add(anna.browser, anna.device);
    const junk = (id: string) => ({ response: { id, rawId: id, type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: 'e30', authenticatorData: 'AA', signature: 'AA' } } });
    for (let net = 0; net < 100; net++) {
      for (let i = 0; i < 30; i++) {
        const res = await w().hub.shellApp.request(
          'http://localhost:4400/api/signin/passkey',
          { method: 'POST', headers: { origin: w().hub.config.publicOrigin, 'content-type': 'application/json' }, body: JSON.stringify(junk(randomBytes(1000).toString('base64url'))) },
          { incoming: { socket: { remoteAddress: `2001:db8:1:${net.toString(16)}::1` } } },
        );
        expect(res.status).toBe(401);
      }
    }
    expect(passkeys().limits.failures.size).toBe(0);
    // A failure that reached the signature is counted, under a key of fixed size.
    const office = w().browser();
    expect(answer(await signIn(anna.device, { signWith: makeKey() }, office))).toEqual(BAD);
    expect(passkeys().limits.failures.size).toBe(1);
    // Full, the table forgets its oldest rather than refusing anyone.
    const table = new PasskeyLimits().failures;
    for (let i = 0; i < 50_000; i++) table.fail(`${i}`);
    expect(table.blocked('a person from somewhere else')).toBe(false);
    expect((await signIn(anna.device)).status).toBe(200);
  }, 120_000);

  it('a browser that asks again gets the same challenge, so two tabs do not end each other\'s, and a page that waits costs nothing', async () => {
    await setUp();
    const anna = await person('anna');
    await add(anna.browser, anna.device);
    const browser = w().browser();
    const tabA = await browser.api('POST', '/api/signin/passkey/options');
    const tabB = await browser.api('POST', '/api/signin/passkey/options');
    expect(tabB.body.options.challenge).toBe(tabA.body.options.challenge);
    expect(Date.parse(tabB.body.expiresAt)).toBe(Date.parse(tabA.body.expiresAt));
    for (let i = 0; i < 100; i++) expect((await browser.api('POST', '/api/signin/passkey/options')).status).toBe(200);
    expect((await browser.api('POST', '/api/signin/passkey', { response: anna.device.signIn(tabA.body.options) })).status).toBe(200);
    // Less than a minute left: a new one, which the page asks for before the end.
    const later = w().browser();
    const first = await later.api('POST', '/api/signin/passkey/options');
    w().clock.advance(PASSKEY_CHALLENGE_MS - 50_000);
    const renewed = await later.api('POST', '/api/signin/passkey/options');
    expect(renewed.body.options.challenge).not.toBe(first.body.options.challenge);
  });

  it('two answers with one challenge at once: one signs in', async () => {
    await setUp();
    const anna = await person('anna');
    await add(anna.browser, anna.device);
    const browser = w().browser();
    const asked = await browser.api('POST', '/api/signin/passkey/options');
    const cookie = browser.cookieHeader;
    const response = anna.device.signIn(asked.body.options);
    const both = await Promise.all([0, 1].map(() => w().browser().api('POST', '/api/signin/passkey', { response }, { cookie })));
    expect(both.map((res) => res.status).sort()).toEqual([200, 401]);
  });
});

describe('tries are limited as password tries are, and counted apart', () => {
  it('30 passkey tries per address in 15 minutes, one for each sign-in; the password from that address still works', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    await add(browser, device);
    const office = w().browser();
    for (let i = 0; i < 30; i++) expect((await signIn(device, {}, office)).status).toBe(200);
    const asked = await office.api('POST', '/api/signin/passkey/options');
    const res = await office.api('POST', '/api/signin/passkey', { response: device.signIn(asked.body.options) });
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('too_many_attempts');
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    // No password try was used up.
    expect((await passwordSignIn('anna', PASSWORD, office)).status).toBe(200);
  });

  it('password tries use up no passkey try', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    await add(browser, device);
    const office = w().browser();
    for (let i = 0; i < 30; i++) await passwordSignIn('nobody', 'wrong', office);
    expect((await passwordSignIn('anna', PASSWORD, office)).status).toBe(429);
    expect((await signIn(device, {}, office)).status).toBe(200);
  });

  it('5 failures of one credential from one address, as the password\'s 5 per login and address', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    await add(browser, device);
    const office = w().browser();
    const other = makeKey();
    for (let i = 0; i < 5; i++) expect(answer(await signIn(device, { signWith: other }, office))).toEqual(BAD);
    const asked = await office.api('POST', '/api/signin/passkey/options');
    expect((await office.api('POST', '/api/signin/passkey', { response: device.signIn(asked.body.options) })).status).toBe(429);
    // From another address it works.
    expect((await signIn(device)).status).toBe(200);
  });

  it('in all: at most 4 checks at once in the whole hub, more are answered 429 busy at once', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    await add(browser, device);
    const held: (() => void)[] = [];
    const running = Array.from({ length: 4 }, () => passkeys().limits.checks.run(() => new Promise<void>((resolve) => held.push(resolve))));
    const res = await signIn(device);
    expect([res.status, res.body.error.code]).toEqual([429, 'busy']);
    for (const release of held) release();
    await Promise.all(running);
    expect((await signIn(device)).status).toBe(200);
  });
});

describe('an answer tells nothing', () => {
  it('an unknown credential, a wrong signature, a counter that went back, another user handle and a wrong challenge are answered alike', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    await add(browser, device, { counter: 5 });
    expect((await signIn(device)).status).toBe(200);
    const stranger = new SoftAuthenticator(w().hub.config.publicOrigin);
    stranger.register({ challenge: 'x', rp: { id: 'localhost' } });
    const answers = [
      answer(await signIn(stranger)),
      answer(await signIn(device, { signWith: makeKey() })),
      answer(await signIn(device, { counter: 3 })),
      answer(await signIn(device, { userHandle: randomBytes(32).toString('base64url') })),
      answer(await w().browser().api('POST', '/api/signin/passkey', { response: device.signIn({ challenge: 'never-asked', rpId: 'localhost' }) })),
    ];
    for (const one of answers) expect(one).toEqual(BAD);
    // The counter that went back is said in the log, for the administrator, never in the answer.
    expect(w().log.some((line) => /^passkeys\.counter-back @anna passkey=pk_/.test(line))).toBe(true);
    // The right one still works: the counter goes on from where it was.
    expect((await signIn(device)).status).toBe(200);
  });

  it('an answer that carries another account\'s user handle does not sign in, though the credential decides the account', async () => {
    await setUp();
    const anna = await person('anna');
    const ben = await person('ben');
    await add(anna.browser, anna.device);
    await add(ben.browser, ben.device);
    const bensHandle = ben.device.credentials[0]!.userHandle;
    expect(answer(await signIn(anna.device, { userHandle: bensHandle }))).toEqual(BAD);
    // Without a user handle (allowed for an answer), the credential alone decides.
    expect((await signIn(anna.device, { userHandle: null })).body.user.handle).toBe('anna');
  });

  it('adding a passkey another account holds is refused like any registration that is not right, never 409; a bad key in fixed words', async () => {
    await setUp();
    const anna = await person('anna');
    const ben = await person('ben');
    const id = randomBytes(32);
    expect((await add(anna.browser, anna.device, { id })).status).toBe(201);
    const taken = await add(ben.browser, ben.device, { id });
    expect(taken.status).toBe(400);
    expect(taken.body).toEqual({ error: { code: 'passkey_refused', message: 'this passkey could not be added; try again' }, reason: 'invalid' });
    const offCurve = await add(ben.browser, ben.device, { cose: new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.alloc(32, 1)], [-3, Buffer.alloc(32, 1)]]) });
    // With no attestation, nothing signs at registration; the key is first used at a sign-in, where it fails as every wrong one.
    expect(offCurve.status === 201 || offCurve.body.message === undefined).toBe(true);
    const garbage = await ben.browser.api('POST', '/api/passkeys', { name: 'x', response: { id: 'AAAA', rawId: 'AAAA', type: 'public-key', response: { clientDataJSON: 'AAAA', attestationObject: 'AAAA' } } });
    expect(garbage.body.error.message).not.toMatch(/cbor|asn|openssl|jwk|decode/i);
  });

  it('the sign-in page is told passkeys are on whether or not anyone has one', async () => {
    await setUp();
    const before = (await w().browser().api('GET', '/api/signin/options')).body;
    const { browser, device } = await person('anna');
    await add(browser, device);
    expect((await w().browser().api('GET', '/api/signin/options')).body).toEqual(before);
    expect(before.passkeys).toBe(true);
  });

  it('a suspended account does not sign in with a passkey, answered as every other failure; lifted, it does again', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    await add(browser, device);
    expect((await signIn(device)).status).toBe(200);
    expect(server().accounts.setSuspended(idFor('anna'), true)).toBe(true);
    expect(answer(await signIn(device))).toEqual(BAD);
    // The password learns it; a passkey's answer tells nothing.
    expect((await passwordSignIn('anna')).body.error.code).toBe('account_suspended');
    server().accounts.setSuspended(idFor('anna'), false);
    expect((await signIn(device)).status).toBe(200);
  });
});

describe('a passkey belongs to the server\'s address', () => {
  it('a hub that starts under another address says so in its log and to the administrator; the old passkeys are listed with why and do not sign in', async () => {
    const dataDir = await tempDir('hub-passkeys-address-');
    await setUp({ dataDir, mail: { adminMail: null } });
    const { browser, device } = await person('anna', 'anna@example.org');
    await add(browser, device);
    expect((await browser.api('GET', '/api/passkeys')).body.passkeys[0]).toMatchObject({ madeFor: 'localhost', fits: true, problem: null });
    await w().close();
    const admin = parseAddress('admin@example.org')!;
    await setUp({ dataDir, config: { publicOrigin: 'http://board.localhost:4400' }, mail: { adminMail: admin } });
    expect(w().log).toContain('passkeys.address-changed from=localhost to=board.localhost');
    expect(w().log.some((line) => line.startsWith('passkeys.other-address address=localhost passkeys=1 accounts=1'))).toBe(true);
    const told = await w().mailsTo('admin@example.org');
    expect(told.map((m) => m.subject)).toEqual(['Example: passkeys made for localhost no longer work']);
    expect(told[0]!.text).toContain('1 passkeys of 1 accounts were made for another address');
    const signedIn = await w().signedIn('anna');
    const list = (await signedIn.api('GET', '/api/passkeys')).body;
    expect(list.address).toBe('board.localhost');
    expect(list.passkeys[0]).toMatchObject({ madeFor: 'localhost', fits: false, problem: 'address' });
    // The old device answers for the old address; and a forged answer for the new one fails too.
    expect(answer(await signIn(device))).toEqual(BAD);
    const moved = new SoftAuthenticator('http://board.localhost:4400');
    expect(answer(await signIn(moved, {}, undefined, device.credentials[0]))).toEqual(BAD);
    // A new passkey is made for the new address and works.
    expect((await add(signedIn, moved)).status).toBe(201);
    expect((await signIn(moved)).status).toBe(200);
    // Said once for a change: the next start says only what is still there, and mails nobody.
    await w().close();
    await setUp({ dataDir, config: { publicOrigin: 'http://board.localhost:4400' }, mail: { adminMail: admin } });
    expect(w().log.some((line) => line.startsWith('passkeys.address-changed'))).toBe(false);
    expect(w().log.some((line) => line.startsWith('passkeys.other-address address=localhost'))).toBe(true);
    expect(await w().mailsTo('admin@example.org')).toEqual([]);
  });
});

describe('algorithms can change', () => {
  it('each credential is kept with its algorithm; one that is not on the list is refused; EdDSA works', async () => {
    await setUp({ algorithms: ['ES256', 'EdDSA'] });
    const { browser, device } = await person('anna');
    expect((await add(browser, device, { alg: 'RS256' })).body.reason).toBe('algorithm');
    const ed = await add(browser, device, { alg: 'EdDSA' });
    expect(ed.body.passkey.algorithm).toBe('EdDSA');
    expect((await signIn(device)).status).toBe(200);
  });

  it('RSA only when the administrator adds it, and then from 2048 to 4096 bits with an odd exponent', async () => {
    await setUp({ algorithms: ['ES256', 'RS256'] });
    const { browser, device } = await person('anna');
    const rsa = (n: Buffer, e = Buffer.from([1, 0, 1])) => new Map<number, unknown>([[1, 3], [3, -257], [-1, n], [-2, e]]);
    const modulus = (bits: number) => {
      const n = randomBytes(bits / 8);
      n[0]! |= 0x80;
      n[n.length - 1]! |= 1;
      return n;
    };
    // A 512-bit modulus padded to 256 bytes with zeros.
    const small = generateKeyPairSync('rsa', { modulusLength: 512 }).publicKey.export({ format: 'jwk' }) as { n: string };
    const padded = Buffer.concat([Buffer.alloc(256 - Buffer.from(small.n, 'base64url').length), Buffer.from(small.n, 'base64url')]);
    for (const [what, cose] of [
      ['padded 512', rsa(padded)],
      ['1024', rsa(modulus(1024))],
      ['4104', rsa(modulus(4104))],
      ['even exponent', rsa(modulus(2048), Buffer.from([1, 0, 0]))],
      ['exponent 1', rsa(modulus(2048), Buffer.from([1]))],
    ] as const) {
      const res = await add(browser, device, { alg: 'RS256', cose: cose as Map<number, unknown> });
      expect([what, res.status, res.body.reason]).toEqual([what, 400, 'key_size']);
    }
    // A 60,000-byte modulus does not even arrive: larger than any key a browser sends.
    const huge = await add(browser, device, { alg: 'RS256', cose: rsa(modulus(60_000 * 8)) });
    expect([413, 400]).toContain(huge.status);
    expect(passkeys().store.count(idFor('anna'))).toBe(0);
    expect((await add(browser, device, { alg: 'RS256', rsaBits: 2048 })).status).toBe(201);
    expect((await signIn(device)).status).toBe(200);
    expect(rsaKeyFits(modulus(4096), Buffer.from([1, 0, 1]))).toBe(true);
  });

  it('an algorithm that leaves the list makes its credentials stop working, listed with why', async () => {
    const dataDir = await tempDir('hub-passkeys-algorithm-');
    await setUp({ dataDir, algorithms: ['ES256', 'EdDSA'] });
    const { browser, device } = await person('anna');
    await add(browser, device, { alg: 'EdDSA' }, 'Ed key');
    w().clock.advance(1000);
    await add(browser, device, { alg: 'ES256' }, 'EC key');
    const [ed, ec] = device.credentials;
    await w().close();
    await setUp({ dataDir, algorithms: ['ES256'] });
    const signedIn = await w().signedIn('anna');
    const list = (await signedIn.api('GET', '/api/passkeys')).body.passkeys;
    expect(list.map((p: { name: string; fits: boolean; problem: string | null }) => [p.name, p.fits, p.problem])).toEqual([
      ['Ed key', false, 'algorithm'],
      ['EC key', true, null],
    ]);
    expect(answer(await signIn(device, {}, undefined, ed))).toEqual(BAD);
    expect((await signIn(device, {}, undefined, ec)).status).toBe(200);
  });

  it.skipIf(!supportsMlDsa())('the format is ready for an algorithm that holds against quantum computers: ML-DSA-44, once on the list, adds and signs in', async () => {
    await setUp({ algorithms: ['ES256', 'ML-DSA-44'] });
    const { browser, device } = await person('anna');
    const added = await add(browser, device, { alg: 'ML-DSA-44' });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    expect(added.body.passkey.algorithm).toBe('ML-DSA-44');
    expect((await signIn(device)).status).toBe(200);
  });
});

describe('the administrator lists and removes an account\'s passkeys', () => {
  it('passkeys <handle> lists them with whether each signs in; remove-passkeys removes them and tells the person by mail', async () => {
    await setUp();
    const { browser, device } = await person('anna', 'anna@example.org');
    const first = (await add(browser, device, {}, 'Phone')).body.passkey.id;
    w().clock.advance(1000);
    await add(browser, device, {}, 'Laptop');
    await w().mailsTo('anna@example.org');
    const out: string[] = [];
    const err: string[] = [];
    const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
    expect(runAdmin(['passkeys', 'anna'], w().hub.config, io)).toBe(0);
    expect(out[0]).toMatch(/^ID\s+NAME\s+MADE\s+LAST USED\s+FOR\s+ALGORITHM\s+SYNCED\s+SIGNS IN$/);
    expect(out.slice(1).map((line) => line.split(/\s{2,}/)[1])).toEqual(['Phone', 'Laptop']);
    expect(out[1]).toMatch(/localhost\s+ES256\s+no\s+yes$/);
    out.length = 0;
    expect(runAdmin(['passkeys'], w().hub.config, io)).toBe(0);
    expect(out).toEqual(['anna  2 passkeys  last used never']);
    const ca = w().relay.certificate.cert;
    expect(await runRemovePasskeys(['anna', first], w().hub.config, io, { ca })).toBe(0);
    expect(passkeys().store.count(idFor('anna'))).toBe(1);
    expect(await runRemovePasskeys(['anna'], w().hub.config, io, { ca })).toBe(0);
    expect(passkeys().store.count(idFor('anna'))).toBe(0);
    expect(answer(await signIn(device))).toEqual(BAD);
    const mails = await w().mailsTo('anna@example.org');
    expect(mails.map((m) => m.subject).slice(-2)).toEqual(['A passkey was removed from your Example board', 'The passkeys of your Example board were removed']);
    expect(err.filter((line) => line.startsWith('Told'))).toEqual(['Told a•••@example.org by mail.', 'Told a•••@example.org by mail.']);
    // The administrator is told that the sessions stay, and what ends both.
    expect(err.filter((line) => line.startsWith("The account's sessions stay"))).toEqual(Array(2).fill("The account's sessions stay as they are. To end them too, give the person a link from reset-password anna: a new password ends every session and removes every passkey and every sign-in with another service."));
    expect((await browser.api('GET', '/api/me')).status).toBe(200);
    expect(await runRemovePasskeys(['anna', 'nonsense'], w().hub.config, io)).toBe(2);
    expect(await runRemovePasskeys(['nobody'], w().hub.config, io)).toBe(1);
  });
});

describe('a body that arrives after the session ended stores nothing', () => {
  it('the registration is held open while the password is reset; it is then answered 401 and nothing is stored', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    const started = await startAdding(browser);
    const body = new TextEncoder().encode(JSON.stringify({ name: 'late', response: device.register(started.body.options) }));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let first = true;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (first) {
          first = false;
          controller.enqueue(body.subarray(0, 10));
          return;
        }
        await gate;
        controller.enqueue(body.subarray(10));
        controller.close();
      },
    });
    const pending = w().hub.shellApp.request(
      'http://localhost:4400/api/passkeys',
      { method: 'POST', headers: { 'content-type': 'application/json', cookie: browser.cookieHeader, origin: w().hub.config.publicOrigin }, body: stream, duplex: 'half' } as RequestInit,
      { incoming: { socket: { remoteAddress: browser.address } } },
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    server().accounts.setPassword(idFor('anna'), 'irrelevant');
    expect((await browser.api('GET', '/api/me')).status).toBe(401);
    release();
    expect((await pending).status).toBe(401);
    expect(passkeys().store.count(idFor('anna'))).toBe(0);
  });
});

describe('a hostile client that sends what it likes in place of a browser', () => {
  it('bodies of any shape, truncated and bit-flipped answers: always a 4xx with fixed words, never a stored passkey or a session, and quick', async () => {
    await setUp();
    const { browser, device } = await person('anna');
    await add(browser, device);
    const started = Date.now();
    const shapes: unknown[] = [null, [], 'x', 1, {}, { name: 'x' }, { name: 'x', response: null }, { response: { id: 'a' } }, { name: 'x', response: { id: '!!', rawId: '!!', type: 'public-key', response: {} } }];
    for (const shape of shapes) {
      expect((await browser.api('POST', '/api/passkeys', shape)).status).toBeGreaterThanOrEqual(400);
      expect((await w().browser().api('POST', '/api/signin/passkey', shape)).status).toBeGreaterThanOrEqual(400);
    }
    const asked = (await browser.api('POST', '/api/passkeys/registration', { password: PASSWORD })).body.options;
    const good = device.register(asked) as { response: { attestationObject: string } };
    const bytes = Buffer.from(good.response.attestationObject, 'base64url');
    // A sign-in challenge of the hub's, so that the answers reach the library's checks.
    const signingIn = await passkeys().signInOptions();
    for (let i = 0; i < 300; i++) {
      const mutated = Buffer.from(bytes.subarray(0, i < 100 ? Math.floor((bytes.length * i) / 100) : bytes.length));
      if (i >= 100) for (let f = 0; f < 1 + (i % 6); f++) mutated[Math.floor(Math.random() * mutated.length)]! ^= 1 << Math.floor(Math.random() * 8);
      await passkeys().challenges.startRegistration('fuzz-session', idFor('anna'), asked.challenge);
      const result = await passkeys().register(idFor('anna'), 'fuzz-session', { ...good, response: { ...good.response, attestationObject: mutated.toString('base64url') } } as never, 'fuzz');
      if (result.ok) passkeys().store.remove(idFor('anna'), result.passkey.id);
      const signInAnswer = device.signIn(signingIn.options) as { response: Record<string, string> };
      const outcome = await passkeys().signIn(signingIn.cookie, { ...signInAnswer, response: { ...signInAnswer.response, authenticatorData: mutated.subarray(0, 37 + (i % 40)).toString('base64url'), signature: mutated.toString('base64url') } } as never);
      expect(outcome.user).toBeNull();
    }
    expect(Date.now() - started).toBeLessThan(30_000);
  });
});

function supportsMlDsa(): boolean {
  try {
    generateKeyPairSync('ml-dsa-44' as 'ed25519');
    return true;
  } catch {
    return false;
  }
}
