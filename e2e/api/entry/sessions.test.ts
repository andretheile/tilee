// Signing in and out with a password: the session's cookie, how long it lasts, what stops a guesser, and
// the origin that a browser has to name.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { publish } from '../support/board.ts';
import { createLocalWorld } from '../support/local-world.ts';
import { Browser, PASSWORD } from '../support/mail-world.ts';
import { closeWorlds, createWorld, DAY_MS, type World, type WorldOptions } from '../support/world.ts';

const MONTH = 30 * 24 * 3600;
const MINUTE_MS = 60_000;

let world: World;
const start = async (options: WorldOptions = {}) => {
  world = await createWorld(options);
  await world.addUser('alice', 'Alice Example', { password: PASSWORD });
};
beforeEach(() => start());
afterEach(closeWorlds);

const answer = ({ status, body }: { status: number; body: any }) => [status, body.error?.code];
const signIn = (login: string, password = PASSWORD, from = '198.51.100.1') => world.api('POST', '/api/session', { body: { login, password }, from });
const wrong = async (login: string, from?: string) => answer(await signIn(login, 'wrong horse battery', from));
/** Its attributes, the first of them the name and the value. */
const cookieIn = ({ headers }: { headers: Headers }) => headers.getSetCookie().map((cookie) => cookie.split(/;\s*/));

it('without a session there is the page, whether the server is up, and what somebody needs to come in', async () => {
  for (const path of ['/api/me', '/api/board', '/api/events', '/api/check', '/api/data/todo', '/api/history']) {
    expect([path, ...answer(await world.api('GET', path))]).toEqual([path, 401, 'not_signed_in']);
  }
  for (const path of ['/api/health', '/api/signin/options']) expect([path, (await world.api('GET', path)).status]).toEqual([path, 200]);
});

it('a server without accounts has no sessions, and asks for no token', async () => {
  const { world: local } = await createLocalWorld();
  const { status, body } = await local.api('GET', '/api/me', { headers: { authorization: 'Bearer bw_garbage' } });
  expect([status, body]).toEqual([200, { user: { handle: 'local', name: 'local' }, timezone: null, language: null }]);
  expect((await local.api('POST', '/api/session', { body: {} })).status).toBe(404);
});

describe('the cookie', () => {
  it('is for the whole server and 30 days, and out of reach of the page', async () => {
    const signedIn = await signIn('  Alice ');
    expect([signedIn.status, signedIn.body.user]).toEqual([200, { handle: 'alice', name: 'Alice Example' }]);
    const [cookie, ...others] = cookieIn(signedIn);
    expect(others).toEqual([]);
    expect([...cookie!].sort()).toEqual(['HttpOnly', `Max-Age=${MONTH}`, 'Path=/', 'SameSite=Lax', expect.stringMatching(/^board_session=[A-Za-z0-9_-]{43}$/)]);
  });

  it('on https has a name that no other site can set, and only that name counts', async () => {
    await start({ env: { PUBLIC_ORIGIN: 'https://board.example.org' } });
    const [cookie] = cookieIn(await signIn('alice'));
    expect([...cookie!].sort()).toEqual(['HttpOnly', `Max-Age=${MONTH}`, 'Path=/', 'SameSite=Lax', 'Secure', expect.stringMatching(/^__Host-board_session=[A-Za-z0-9_-]{43}$/)]);
    const session = cookie![0]!.split('=')[1];
    const me = async (name: string) => (await world.api('GET', '/api/me', { headers: { cookie: `${name}=${session}` } })).status;
    expect([await me('board_session'), await me('__Host-board_session')]).toEqual([401, 200]);
    const out = await world.api('DELETE', '/api/session', { headers: { cookie: cookie![0]! } });
    expect([out.status, cookieIn(out)]).toEqual([200, [expect.arrayContaining(['__Host-board_session=', 'Max-Age=0', 'Path=/', 'Secure'])]]);
    expect(await me('__Host-board_session')).toBe(401);
    await start();
    const plain = cookieIn(await signIn('alice'))[0]![0]!;
    expect((await world.api('GET', '/api/me', { headers: { cookie: `__Host-${plain}` } })).status).toBe(401);
  });

  it('goes with the sign-out, which nobody has to be signed in for', async () => {
    const out = await world.api('DELETE', '/api/session', { as: 'alice' });
    expect([out.status, cookieIn(out)]).toEqual([200, [expect.arrayContaining(['board_session=', 'Max-Age=0'])]]);
    expect((await world.api('GET', '/api/me', { as: 'alice' })).status).toBe(401);
    expect((await world.api('DELETE', '/api/session')).status).toBe(200);
  });

  it('lasts for 30 days from its last use, and is sent again when a use counts', async () => {
    const browser = new Browser(world, '198.51.100.1');
    expect((await browser.api('POST', '/api/session', { login: 'alice', password: PASSWORD })).status).toBe(200);
    const cookie = browser.cookieHeader;
    expect(cookieIn(await browser.api('GET', '/api/me'))).toEqual([]);
    for (const days of [1 / 12, 20, 20, 29.9]) {
      await world.pass(days * DAY_MS);
      expect(cookieIn(await browser.api('GET', '/api/me'))).toEqual([expect.arrayContaining([cookie, `Max-Age=${MONTH}`])]);
    }
    await world.pass(30 * DAY_MS + 1000);
    expect((await browser.api('GET', '/api/me')).status).toBe(401);
  });
});

describe('a guesser', () => {
  it('hears the same of a wrong password as of somebody who is not there', async () => {
    const [known, unknown] = [await signIn('alice', 'wrong horse battery'), await signIn('nobody')];
    expect([known.status, cookieIn(known)]).toEqual([401, []]);
    expect([unknown.status, unknown.text, cookieIn(unknown)]).toEqual([401, known.text, []]);
  });

  it('has five tries in 15 minutes for one person from one address, whether there is such a person or not', async () => {
    await world.addUser('bob', 'Bob', { password: PASSWORD });
    for (const login of ['alice', 'ghost']) {
      for (let i = 0; i < 5; i++) expect(await wrong(login)).toEqual([401, 'bad_credentials']);
      expect(answer(await signIn(login))).toEqual([429, 'too_many_attempts']);
    }
    // For somebody else, and from elsewhere.
    expect((await signIn('bob')).status).toBe(200);
    expect((await signIn('alice', PASSWORD, '198.51.100.2')).status).toBe(200);
  });

  it('has 30 tries in 15 minutes from one address, whoever they are for', async () => {
    await world.setClock('2026-11-25T12:00:00Z');
    for (let i = 0; i < 30; i++) expect(await wrong(`someone${i}`)).toEqual([401, 'bad_credentials']);
    const blocked = await signIn('alice');
    expect([...answer(blocked), blocked.headers.get('retry-after')]).toEqual([429, 'too_many_attempts', '900']);
    expect((await signIn('alice', PASSWORD, '198.51.100.2')).status).toBe(200);
    await world.pass(15 * MINUTE_MS + 1);
    expect((await signIn('alice')).status).toBe(200);
  });

  it('cannot shut somebody out by trying from many addresses', async () => {
    for (let i = 0; i < 30; i++) expect(await wrong('alice', `192.0.2.${i + 1}`)).toEqual([401, 'bad_credentials']);
    expect((await signIn('alice')).status).toBe(200);
  });

  it('is known by the address that the proxy saw, and never by one of their own word', async () => {
    // What somebody writes before the proxy's own entry counts for nothing.
    for (let i = 0; i < 5; i++) await wrong('alice', `203.0.113.${i}, 198.51.100.1`);
    expect((await signIn('alice')).status).toBe(429);
    // A caller past the proxy, such as a workspace, is not believed at all: here every one is.
    await world.restart(undefined, { TRUSTED_PROXIES: '10.9.0.2' });
    for (let i = 0; i < 5; i++) expect(await wrong('alice', `198.51.100.${i}`)).toEqual([401, 'bad_credentials']);
    expect((await signIn('alice', PASSWORD, '198.51.100.99')).status).toBe(429);
  });
});

it('a browser names the page as its origin with everything that changes something; a program with a token need not, but may name no other', async () => {
  await publish(world, 'alice');
  const put = async (init: { as?: string; token?: string }, origin: string | null) => {
    const res = await world.api('PUT', '/api/data/todo', { ...init, body: { a: 1 }, ...(origin === null ? { noOrigin: true } : { headers: { origin } }) });
    return answer(res);
  };
  for (const origin of [null, 'http://evil.example', 'null']) expect([origin, ...(await put({ as: 'alice' }, origin))]).toEqual([origin, 403, 'forbidden_origin']);
  expect(await put({ as: 'alice' }, world.origin)).toEqual([200, undefined]);
  expect((await world.api('GET', '/api/data/todo', { as: 'alice' })).status).toBe(200);
  expect(await put({ token: 'alice' }, null)).toEqual([200, undefined]);
  expect((await put({ token: 'alice' }, 'http://evil.example'))[0]).toBe(403);
});
