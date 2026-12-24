// Passkeys beside the password, on a server that has them switched on: a person adds one with their
// password, signs in with it, names it and takes it away again, and a new password ends them all.

import { afterEach, describe, expect, it } from 'vitest';
import { codeIn, PASSWORD, type MailWorldOptions } from '../support/mail-world.ts';
import { createPasskeyWorld, NOT_SIGNED_IN, said, type PasskeyWorld } from '../support/passkey-world.ts';
import { heldBody } from '../support/wire.ts';
import { SoftAuthenticator } from '../support/soft-authenticator.ts';

let world: PasskeyWorld;
afterEach(() => world.close());
const start = async (options: MailWorldOptions = {}) => (world = await createPasskeyWorld(options));

const MAX = 10;
const NEW = 'a brand new password';
const passwordOf = async (login: string, password = PASSWORD) => (await world.browser().api('POST', '/api/session', { login, password })).status;
const signinOptions = async () => (await world.browser().api('GET', '/api/signin/options')).body;

const PATHS = [
  ['GET', '/api/passkeys'],
  ['POST', '/api/passkeys/registration'],
  ['POST', '/api/passkeys'],
  ['PATCH', '/api/passkeys/pk_aaaaaaaaaaaaaaaa'],
  ['DELETE', '/api/passkeys/pk_aaaaaaaaaaaaaaaa'],
  ['POST', '/api/signin/passkey/options'],
  ['POST', '/api/signin/passkey'],
] as const;

describe('only where they are switched on', () => {
  it('off, which is the default: no path of theirs, and no word of them on the sign-in page', async () => {
    await start({ env: { PASSKEYS: undefined, PASSKEY_ALGORITHMS: 'ES256,ES512' } });
    // The list is read only while they are on, so that a wrong name in it is no fault here.
    expect(world.logged('passkeys.off')).toEqual([expect.stringContaining('PASSKEY_ALGORITHMS')]);
    await world.person('anna');
    const browser = await world.signedIn('anna');
    for (const [method, path] of PATHS) {
      const { status, body } = await browser.api(method, path, method === 'GET' || method === 'DELETE' ? undefined : { password: PASSWORD });
      expect([path, status, body.error.code]).toEqual([path, 404, 'passkeys_off']);
    }
    expect(await signinOptions()).not.toHaveProperty('passkeys');
  });

  it('on: the sign-in page is told so, whether or not anybody has one, and the password still signs in', async () => {
    await start();
    const before = await signinOptions();
    expect(before.passkeys).toBe(true);
    const { browser, device } = await world.owner('anna');
    expect((await world.adds(browser, device)).status).toBe(201);
    expect(await signinOptions()).toEqual(before);
    expect((await world.signsIn(device)).status).toBe(200);
    expect(await passwordOf('anna')).toBe(200);
  });

  it.each([
    ['at an address that is no name', { PUBLIC_ORIGIN: 'http://192.168.1.5:4400' }, /host name/],
    ['without https at a name of the internet', { PUBLIC_ORIGIN: 'http://board.example.org' }, /https/],
    ['neither on nor off', { PASSKEYS: 'maybe' }, /PASSKEYS must be "on" or "off"/],
    ['with an algorithm it does not know', { PASSKEY_ALGORITHMS: 'ES256,PS256' }, /"PS256" is not one of them/],
    ['with no algorithm', { PASSKEY_ALGORITHMS: ' , ' }, /at least one/],
  ])('the server does not start %s', async (_, env, reason) => {
    await start();
    await expect(createPasskeyWorld({ env })).rejects.toThrow(reason);
  });
});

describe('adding one', () => {
  it('needs the password again, and a wrong one is a failed sign-in', async () => {
    await start();
    const { browser, device } = await world.owner('anna');
    expect((await world.startsAdding(browser, {})).body.error.code).toBe('password_required');
    expect((await world.startsAdding(browser, { password: '' })).status).toBe(400);
    for (let i = 0; i < 5; i++) expect((await world.startsAdding(browser, { password: 'not the password' })).body.error.code).toBe('bad_credentials');
    // Five for one person from one address, as at the sign-in.
    expect((await world.startsAdding(browser)).status).toBe(429);
    // Nor does it end where it did not begin.
    expect((await browser.api('POST', '/api/passkeys', { name: 'x', response: device.register({ challenge: 'made-up' }) })).body.error.code).toBe('no_challenge');
    expect(await world.passkeysOf(browser)).toEqual([]);
  });

  it('is for a session on the page: no token, no other origin', async () => {
    await start();
    const { browser } = await world.owner('anna');
    const workspace = await world.tokenFor('anna');
    for (const [method, path] of PATHS) {
      const body = method === 'GET' || method === 'DELETE' ? undefined : { password: PASSWORD };
      for (const token of [workspace, `bs_${'a'.repeat(43)}`]) expect([path, (await world.api(method, path, { token, body })).status]).toEqual([path, 403]);
      // A token of a run that is not one is no token at all.
      expect([401, 403], path).toContain((await world.api(method, path, { token: `br_${'a'.repeat(43)}`, body })).status);
      if (method === 'GET') continue;
      for (const origin of [world.widgetOrigin, 'https://evil.example']) expect([path, (await browser.api(method, path, body, { origin })).status]).toEqual([path, 403]);
      expect([path, (await world.request(method, path, { body, noOrigin: true, headers: { cookie: browser.cookieHeader } })).status]).toEqual([path, 403]);
    }
  });

  it('asks the device for the person’s own check and a passkey it finds by itself, and for nobody’s word on the device', async () => {
    await start({ env: { PASSKEY_ALGORITHMS: ' eddsa , ES256,rs256 ' } });
    const { browser } = await world.owner('anna');
    const { options } = (await world.startsAdding(browser)).body;
    expect(options).toMatchObject({
      rp: { name: 'Example', id: 'localhost' },
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      attestation: 'none',
      // In the operator's order.
      pubKeyCredParams: [-8, -7, -257].map((alg) => ({ alg, type: 'public-key' })),
      timeout: 5 * 60_000,
      user: { name: 'anna', displayName: 'Anna' },
    });
    // The device keeps a number of its own for her, not her handle.
    expect(Buffer.from(options.user.id, 'base64url')).toHaveLength(32);
    const asked = (await world.browser().api('POST', '/api/signin/passkey/options')).body.options;
    expect(asked).toMatchObject({ rpId: 'localhost', userVerification: 'required', allowCredentials: [] });
  });

  it('tells the person by mail, and so does taking one away, without its name', async () => {
    await start();
    const { browser, device } = await world.owner('anna', 'anna@example.org');
    const { passkey } = (await world.adds(browser, device, {}, 'Click http://evil.example')).body;
    const [added] = await world.mailsTo('anna@example.org');
    expect([added!.subject, added!.text]).toEqual(['A passkey was added to your Example board', expect.stringContaining('A passkey was added to the Example board @anna just now.')]);
    expect(added!.text).not.toContain('evil');
    expect((await browser.api('DELETE', `/api/passkeys/${passkey.id}`)).status).toBe(200);
    expect((await world.mailsTo('anna@example.org')).map((mail) => mail.subject)).toEqual([added!.subject, 'A passkey was removed from your Example board']);
  });

  it('gives each a name, kept as the text it is', async () => {
    await start();
    const { browser, device } = await world.owner('anna');
    for (const bad of ['   ', 'Bad\u202ename', 'x'.repeat(41)]) expect((await world.adds(browser, device, {}, bad)).body.error.code).toBe('invalid_name');
    const { passkey } = (await world.adds(browser, device, {}, '<b>x</b> Anna’s phone (work) @home')).body;
    expect(passkey.name).toBe('<b>x</b> Anna’s phone (work) @home');
    const rename = async (name: string) => (await browser.api('PATCH', `/api/passkeys/${passkey.id}`, { name })).body;
    expect((await rename('  Laptop   at  home ')).passkey.name).toBe('Laptop at home');
    expect((await rename('a\u0000b')).error.code).toBe('invalid_name');
    expect((await world.passkeysOf(browser)).map(({ name }) => name)).toEqual(['Laptop at home']);
  });

  it(`stops at ${MAX}`, async () => {
    await start();
    const { browser, device } = await world.owner('anna');
    for (let i = 0; i < MAX; i++) expect((await world.adds(browser, device, {}, `Key ${i}`)).status).toBe(201);
    expect((await world.startsAdding(browser)).body.error.code).toBe('too_many_passkeys');
    const { body } = await browser.api('GET', '/api/passkeys');
    expect([body.passkeys.length, body.max, body.address]).toEqual([MAX, MAX, 'localhost']);
  });

  it('is each person’s own: nobody renames or removes another’s', async () => {
    await start();
    const [anna, ben] = [await world.owner('anna'), await world.owner('ben')];
    const { id } = (await world.adds(anna.browser, anna.device)).body.passkey;
    expect((await ben.browser.api('PATCH', `/api/passkeys/${id}`, { name: 'mine' })).status).toBe(404);
    expect((await ben.browser.api('DELETE', `/api/passkeys/${id}`)).status).toBe(404);
    expect(await world.passkeysOf(ben.browser)).toEqual([]);
    expect((await world.passkeysOf(anna.browser)).map(({ name }) => name)).toEqual(['My phone']);
  });

  it('while acting for a page account adds it to the person, who it signs in', async () => {
    await start();
    const { browser, device } = await world.owner('anna');
    expect((await browser.api('POST', '/api/page-accounts', { handle: 'club', name: 'Club' })).status).toBe(201);
    expect((await browser.api('POST', '/api/session/act-as', { handle: 'club' })).status).toBe(200);
    expect((await world.adds(browser, device)).status).toBe(201);
    expect((await world.signsIn(device)).body.user.handle).toBe('anna');
    await browser.api('DELETE', '/api/session/act-as');
    expect(await world.passkeysOf(browser)).toHaveLength(1);
  });
});

describe('signing in with one', () => {
  it('gives the same session and the same answer as the password', async () => {
    await start();
    const { browser, device } = await world.owner('anna');
    await world.adds(browser, device);
    const visitor = world.browser();
    const asked = await visitor.api('POST', '/api/signin/passkey/options');
    // The challenge is this browser's own, until it is answered.
    expect(asked.headers.getSetCookie()).toEqual([expect.stringMatching(/^board_passkey=[\w.-]+; Max-Age=(299|300); Path=\/; HttpOnly; SameSite=Strict$/)]);
    const byPasskey = await visitor.api('POST', '/api/signin/passkey', { response: device.signIn(asked.body.options) });
    const byPassword = await world.browser().api('POST', '/api/session', { login: 'anna', password: PASSWORD });
    const session = ({ headers }: { headers: Headers }) => headers.getSetCookie().filter((cookie) => cookie.startsWith('board_session=')).map((cookie) => cookie.replace(/=[^;]*/, '='));
    expect(session(byPasskey)).toHaveLength(1);
    expect(session(byPasskey)).toEqual(session(byPassword));
    expect(said(byPasskey)).toEqual(said(byPassword));
    expect(visitor.cookies.has('board_passkey')).toBe(false);
    expect((await visitor.api('GET', '/api/me')).body.user.handle).toBe('anna');
  });

  it('works after signing out; the last one can be taken away, for the password remains', async () => {
    await start();
    const { browser, device } = await world.owner('anna');
    const { id } = (await world.adds(browser, device)).body.passkey;
    expect((await browser.api('DELETE', '/api/session')).status).toBe(200);
    const again = world.browser();
    expect((await world.signsIn(device, {}, { browser: again })).status).toBe(200);
    expect((await again.api('DELETE', `/api/passkeys/${id}`)).status).toBe(200);
    expect(said(await world.signsIn(device))).toEqual(NOT_SIGNED_IN);
    expect(await passwordOf('anna')).toBe(200);
  });

  it('is not for a suspended account, and the answer does not say why; the password’s does', async () => {
    await start();
    const { browser, device } = await world.owner('anna');
    await world.adds(browser, device);
    await world.admin('suspend', 'anna');
    expect(said(await world.signsIn(device))).toEqual(NOT_SIGNED_IN);
    expect((await world.browser().api('POST', '/api/session', { login: 'anna', password: PASSWORD })).body.error.code).toBe('account_suspended');
    await world.admin('unsuspend', 'anna');
    expect((await world.signsIn(device)).status).toBe(200);
  });
});

describe('a new password ends them', () => {
  const linkFor = async (handle: string) => new URL(await world.admin('reset-password', handle)).pathname.split('/').at(-1)!;
  const useLink = async (code: string) => (await world.browser().api('POST', `/api/password-resets/${code}`, { password: NEW })).status;

  it('by the administrator’s link: all of them with the sessions, and the mail says so', async () => {
    await start();
    const { browser, device } = await world.owner('anna', 'anna@example.org');
    await world.adds(browser, device);
    expect(await useLink(await linkFor('anna'))).toBe(200);
    expect((await browser.api('GET', '/api/me')).status).toBe(401);
    expect(said(await world.signsIn(device))).toEqual(NOT_SIGNED_IN);
    const mail = (await world.mailsTo('anna@example.org')).at(-1)!;
    expect([mail.subject, mail.text]).toEqual(['Your Example password was set anew', expect.stringContaining('Its passkeys were removed with it')]);
  });

  it('by a code sent by mail: the same, and without passkeys the mail does not name them', async () => {
    await start();
    const { browser, device } = await world.owner('anna', 'anna@example.org');
    await world.adds(browser, device);
    const reset = async () => {
      const visitor = world.browser();
      await visitor.api('POST', '/api/codes', { purpose: 'reset', address: 'anna@example.org', language: 'en' });
      const code = codeIn((await world.mailsTo('anna@example.org')).at(-1));
      expect((await visitor.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
      expect((await visitor.api('POST', '/api/password-reset', { password: NEW })).status).toBe(200);
      return (await world.mailsTo('anna@example.org')).at(-1)!;
    };
    const first = await reset();
    expect([first.subject, first.text]).toEqual(['Your Example password was changed', expect.stringContaining('Its passkeys were removed with it, as with every new password.')]);
    expect(said(await world.signsIn(device))).toEqual(NOT_SIGNED_IN);
    expect((await reset()).text).not.toContain('passkeys');
  });

  it('also one that is being added, even when the request for it was already on its way', async () => {
    await start();
    const { browser, device } = await world.owner('anna');
    const [code, asked] = [await linkFor('anna'), (await world.startsAdding(browser)).body.options];
    const response = device.register(asked);
    const held = heldBody(JSON.stringify({ name: 'late', response }));
    const pending = world.request('POST', '/api/passkeys', { raw: held.body, headers: { 'content-type': 'application/json', cookie: browser.cookieHeader } });
    // The server has the request's head and the beginning of its body before the password changes.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await useLink(code)).toBe(200);
    held.end();
    // Its session is over, and so is what it asked for.
    expect([401, 404]).toContain((await pending).status);
    expect((await browser.api('POST', '/api/passkeys', { name: 'late', response })).status).toBe(401);
    const again = world.browser();
    await again.api('POST', '/api/session', { login: 'anna', password: NEW });
    expect(await world.passkeysOf(again)).toEqual([]);
  });
});

describe('the administrator', () => {
  it('lists an account’s passkeys, and removes one or all, of which the person hears by mail', async () => {
    await start();
    const { browser, device } = await world.owner('anna', 'anna@example.org');
    const { id } = (await world.adds(browser, device, {}, 'Phone')).body.passkey;
    await world.pass(1000);
    await world.adds(browser, device, {}, 'Laptop');
    const [head, ...lines] = (await world.admin('passkeys', 'anna')).split('\n');
    expect(head).toMatch(/^ID\s+NAME\s+MADE\s+LAST USED\s+FOR\s+ALGORITHM\s+SYNCED\s+SIGNS IN$/);
    expect(lines.map((line) => line.split(/\s{2,}/)[1])).toEqual(['Phone', 'Laptop']);
    expect(lines[0]).toMatch(/localhost\s+ES256\s+no\s+yes$/);
    expect(await world.admin('passkeys')).toBe('anna  2 passkeys  last used never');

    const removed = async (...args: string[]) => {
      const { code, err } = await world.tryAdmin('remove-passkeys', ...args);
      return [code, err.join('\n')];
    };
    const told = expect.stringMatching(/sessions stay[^]*reset-password anna[^]*Told a•••@example\.org by mail\./);
    expect(await removed('anna', id)).toEqual([0, told]);
    expect((await world.passkeysOf(browser)).map(({ name }) => name)).toEqual(['Laptop']);
    expect(await removed('anna')).toEqual([0, told]);
    // Her sessions stay, as the command said.
    expect(await world.passkeysOf(browser)).toEqual([]);
    expect(said(await world.signsIn(device))).toEqual(NOT_SIGNED_IN);
    expect((await world.mailsTo('anna@example.org')).slice(-2).map((mail) => mail.subject)).toEqual(['A passkey was removed from your Example board', 'The passkeys of your Example board were removed']);
    expect((await removed('anna', 'nonsense'))[0]).toBe(2);
    expect((await removed('nobody'))[0]).toBe(1);
  });
});

describe('a server that moves to another address', () => {
  it('names the passkeys that no longer work, tells the administrator once, and takes new ones', async () => {
    await start();
    const { browser, device } = await world.owner('anna');
    await world.adds(browser, device);
    expect((await world.passkeysOf(browser))[0]).toMatchObject({ madeFor: 'localhost', fits: true, problem: null });
    await world.close();

    const moved = { dataDir: world.dataDir, env: { PUBLIC_ORIGIN: 'http://board.localhost:4400', ADMIN_MAIL: 'admin@example.org' } };
    await start(moved);
    expect(world.logged('passkeys.address-changed')).toEqual([expect.stringMatching(/from=localhost to=board\.localhost/)]);
    expect(world.logged('passkeys.other-address')).toEqual([expect.stringMatching(/address=localhost passkeys=1 accounts=1/)]);
    const [told, ...more] = await world.mailsTo('admin@example.org');
    expect([told!.subject, told!.text, more]).toEqual(['Example: passkeys made for localhost no longer work', expect.stringContaining('1 passkeys of 1 accounts were made for another address'), []]);

    const again = await world.signedIn('anna');
    expect((await again.api('GET', '/api/passkeys')).body).toMatchObject({ address: 'board.localhost', passkeys: [{ madeFor: 'localhost', fits: false, problem: 'address' }] });
    // Neither as the device answers, nor when it is made to answer for the new address.
    expect(said(await world.signsIn(device))).toEqual(NOT_SIGNED_IN);
    const other = new SoftAuthenticator(world.origin);
    expect(said(await world.signsIn(other, {}, { credential: device.credentials[0] }))).toEqual(NOT_SIGNED_IN);
    expect((await world.adds(again, other)).status).toBe(201);
    expect((await world.signsIn(other)).status).toBe(200);
    await world.close();

    await start({ ...moved });
    expect([world.logged('passkeys.address-changed').length, world.logged('passkeys.other-address').length]).toEqual([0, 1]);
    expect(await world.mailsTo('admin@example.org')).toEqual([]);
  });
});
