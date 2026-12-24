// Everything that lets somebody, or something, act for a person: their sessions, passkeys and other ways to
// sign in, their apps, their own workspace and connectors, and the devices that are told. A new password ends
// all of it, and so does the operator after a backup was put back.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { accessFor, callTool } from '../support/mcp-world.ts';
import { PASSWORD, type Browser } from '../support/mail-world.ts';
import { createOidcWorld, type OidcWorld } from '../support/oidc-world.ts';
import { SoftAuthenticator } from '../support/soft-authenticator.ts';
import { DAY_MS } from '../support/world.ts';

let world: OidcWorld;
beforeEach(async () => {
  world = await createOidcWorld({ env: { PASSKEYS: 'on', MCP: 'on', WORKSPACE_MODE: 'byo' } });
});
afterEach(() => world.close());

const ALL = { session: true, passkey: true, provider: true, app: true, workspace: true, connector: true, devices: 1 };
type Ways = Record<keyof typeof ALL, unknown>;

/** A person with one of each; what it answers says which of them work. */
async function person(handle: string): Promise<{ browser: Browser; ways: () => Promise<Ways> }> {
  await world.person(handle, `${handle}@example.org`);
  await world.workspace(handle, 'hub');
  const browser = await world.signedIn(handle);
  const does = async (method: string, path: string, body: Record<string, unknown>) => {
    const { status, body: made, text } = await browser.api(method, path, { password: PASSWORD, ...body });
    if (status !== 200 && status !== 201) throw new Error(`${path}: ${status} ${text}`);
    return made;
  };
  const key = new SoftAuthenticator(world.origin);
  await does('POST', '/api/passkeys', { password: undefined, name: 'Phone', response: key.register((await does('POST', '/api/passkeys/registration', {})).options) });
  await world.adds(browser, `subject-of-${handle}`);
  const { accessToken } = await accessFor(world, handle, ['board:read']);
  const workspace = (await does('POST', '/api/me/workspace/token', {})).token;
  const connector = (await does('POST', '/api/connectors', { name: 'home' })).token;
  world.db.prepare("INSERT INTO devices (id, user_id, endpoint, p256dh, auth, label, created_at) SELECT ?, id, ?, 'k', 'a', 'Phone', '2026-01-01T00:00:00.000Z' FROM users WHERE handle = ?").run(`dv_${handle}`, `https://push.example.org/${handle}`, handle);
  const works = async (method: string, path: string, token: string) => (await world.api(method, path, { token })).status === 200;
  return {
    browser,
    ways: async () => {
      const visitor = world.browser();
      const { body } = await visitor.api('POST', '/api/signin/passkey/options');
      return {
        session: (await browser.api('GET', '/api/me')).status === 200,
        passkey: (await visitor.api('POST', '/api/signin/passkey', { response: key.signIn(body.options) })).status === 200,
        provider: (await world.signsIn(`subject-of-${handle}`)).location === '/',
        app: await callTool(world, accessToken, 'list_tiles').then(() => true, () => false),
        workspace: await works('GET', '/api/check', workspace),
        connector: await works('GET', '/api/connector/tiles', connector),
        devices: (world.db.prepare('SELECT count(*) AS n FROM devices JOIN users ON users.id = user_id WHERE handle = ?').get(handle) as { n: number }).n,
      };
    },
  };
}

const NONE = { session: false, passkey: false, provider: false, app: false, workspace: false, connector: false, devices: 0 };
const NEW = 'a brand new password';
const resetLink = async (handle: string) => new URL(await world.admin('reset-password', handle)).pathname.split('/').at(-1)!;
const passwordOf = async (handle: string, password: string) => (await world.browser().api('POST', '/api/session', { login: handle, password })).status;

describe("the operator's link for a new password", () => {
  it('ends every way in of the person, and of nobody else', async () => {
    const [alice, carol] = [await person('alice'), await person('carol')];
    expect([await alice.ways(), await carol.ways()]).toEqual([ALL, ALL]);
    const code = await resetLink('alice');
    expect((await world.api('GET', `/api/password-resets/${code}`)).body).toEqual({ valid: true, handle: 'alice' });
    const visitor = world.browser();
    expect((await visitor.api('POST', `/api/password-resets/${code}`, { password: 'short' })).status).toBe(400);
    const set = await visitor.api('POST', `/api/password-resets/${code}`, { password: NEW });
    // The board of her own machine is the server's again.
    expect([set.status, set.body.user.handle, set.body.workspaceMode]).toEqual([200, 'alice', 'hub']);
    expect((await visitor.api('GET', '/api/me')).status).toBe(200);
    expect(await alice.ways()).toEqual(NONE);
    expect(await carol.ways()).toEqual(ALL);
    expect([await passwordOf('alice', PASSWORD), await passwordOf('alice', NEW)]).toEqual([401, 200]);
    // The connector is still there, for a new token.
    expect((await visitor.api('GET', '/api/connectors')).body.connectors).toEqual([expect.objectContaining({ name: 'home' })]);
  });

  it('is good once, for a day, and until there is a newer one', async () => {
    await world.person('alice');
    const valid = async (code: string) => (await world.api('GET', `/api/password-resets/${code}`)).body;
    const use = async (code: string) => {
      const { status, body } = await world.browser().api('POST', `/api/password-resets/${code}`, { password: NEW });
      return [status, body.error?.code];
    };
    const GONE = { valid: false, handle: null };
    const [first, second] = [await resetLink('alice'), await resetLink('alice')];
    expect([await valid(first), await valid(second)]).toEqual([GONE, { valid: true, handle: 'alice' }]);
    expect((await use(first))[0]).toBe(404);
    expect(await use(second)).toEqual([200, undefined]);
    expect([await valid(second), (await use(second))[0]]).toEqual([GONE, 404]);
    const third = await resetLink('alice');
    await world.pass(DAY_MS + 1000);
    expect([await valid(third), (await use(third))[0]]).toEqual([GONE, 404]);
  });

  it('there is none for somebody who is not there, and no code or password is kept as it is', async () => {
    expect((await world.tryAdmin('reset-password', 'nobody')).code).toBe(1);
    await world.person('alice');
    const [code, browser] = [await resetLink('alice'), await world.signedIn('alice')];
    const kept = JSON.stringify(['users', 'sessions', 'password_resets', 'invites'].map((table) => world.db.prepare(`SELECT * FROM ${table}`).all()));
    for (const secret of [code, browser.cookies.get('board_session')!, PASSWORD]) expect(kept).not.toContain(secret);
    expect(kept).toMatch(/scrypt\$32768\$8\$1\$/);
  });
});

describe('sign-out-everyone', () => {
  it('ends for everybody what a backup brings back and a person can make again; workspaces stay connected', async () => {
    const people = [await person('alice'), await person('bob')];
    const link = await resetLink('bob');
    const run = await world.tryAdmin('sign-out-everyone');
    expect([run.code, run.err.join('\n')]).toEqual([0, expect.stringMatching(/ended \d+ sessions.* 2 devices.* 1 link .* 2 apps .* 2 connectors/)]);
    for (const { ways } of people) expect(await ways()).toEqual({ session: false, passkey: true, provider: true, app: false, workspace: true, connector: false, devices: 0 });
    expect((await world.api('GET', `/api/password-resets/${link}`)).body.valid).toBe(false);
    expect(await passwordOf('alice', PASSWORD)).toBe(200);
  });

  it('takes no arguments', async () => {
    await world.person('alice');
    expect((await world.tryAdmin('sign-out-everyone', 'alice')).code).toBe(2);
    expect((await world.api('GET', '/api/me', { as: 'alice' })).status).toBe(200);
  });
});
