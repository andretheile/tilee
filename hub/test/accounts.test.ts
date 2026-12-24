// Server mode, accounts and sessions.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { serverName } from '../src/config.ts';
import { AccountStore, openHubDb, SESSION_TTL_MS } from '../src/accounts.ts';
import type { Hub } from '../src/hub.ts';
import { createHub } from './test-hub.ts';
import { cookiesFrom, idFor, removeTempDirs, serverConfig, tempDir } from './helpers.ts';

const BASE = 'http://localhost:4400';
const ORIGIN = 'http://localhost:4400';
const PASSWORD = 'correct horse battery';

let hub: Hub;
let dataDir: string;

beforeEach(async () => {
  dataDir = await tempDir('hub-server-');
  hub = createHub(serverConfig(dataDir));
});
afterEach(async () => {
  await hub.close();
});
afterAll(removeTempDirs);

const server = () => hub.context.server!;

function request(
  path: string,
  init: RequestInit & { cookie?: string; token?: string; origin?: string | null; socket?: string } = {},
) {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json');
  if (init.cookie) headers.set('cookie', init.cookie);
  if (init.token) headers.set('authorization', `Bearer ${init.token}`);
  const method = (init.method ?? 'GET').toUpperCase();
  // Browsers send Origin on every state-changing request; null leaves it out.
  if (init.origin !== null && method !== 'GET') headers.set('origin', init.origin ?? ORIGIN);
  // `socket`: the address the connection comes from, as the Node server would report it.
  const env = init.socket ? { incoming: { socket: { remoteAddress: init.socket } } } : undefined;
  return hub.shellApp.request(`${BASE}${path}`, { ...init, headers }, env);
}

const json = (value: unknown) => JSON.stringify(value);

async function signUp(handle: string, password = PASSWORD, name = 'Alice Example'): Promise<string> {
  const code = server().accounts.createInvite(null);
  const res = await request(`/api/invites/${code}/accept`, { method: 'POST', body: json({ handle, name, password }) });
  expect(res.status, await res.clone().text()).toBe(201);
  return cookiesFrom(res).cookie;
}

const signIn = (handle: string, password: string, via: { headers?: Record<string, string>; socket?: string } = {}) =>
  request('/api/session', { method: 'POST', body: json({ login: handle, password }), headers: via.headers ?? {}, socket: via.socket });

describe('without a session', () => {
  it('answers 401 not_signed_in, except for health and the account paths', async () => {
    for (const path of ['/api/me', '/api/board', '/api/events', '/api/check', '/api/data/todo', '/api/history']) {
      const res = await request(path);
      expect(res.status, path).toBe(401);
      expect(await res.json(), path).toMatchObject({ error: { code: 'not_signed_in' } });
    }
    expect((await request('/api/health')).status).toBe(200);
    expect(await (await request('/api/invites/nope')).json()).toEqual({ valid: false, handle: null, address: false });
  });

  it('serves the shell page, which shows the sign-in form', async () => {
    // 503 only because the test hub has no built shell; the point is that it is not 401.
    expect((await request('/')).status).toBe(503);
  });
});

describe('invites', () => {
  it('signs a new user up and in, once', async () => {
    const code = server().accounts.createInvite(null);
    expect(await (await request(`/api/invites/${code}`)).json()).toEqual({ valid: true, handle: null, address: false });

    const res = await request(`/api/invites/${code}/accept`, {
      method: 'POST',
      body: json({ handle: 'Alice', name: '  Alice Example ', password: PASSWORD }),
    });
    expect(res.status).toBe(201);
    // No administrator, and the first visit ahead.
    expect(await res.json()).toEqual({ user: { handle: 'alice', name: 'Alice Example' }, server: serverName(hub.config), timezone: null, language: null, admin: false, onboarding: 'agent', address: null, workspaceMode: 'provisioned' });
    const { cookie } = cookiesFrom(res);
    expect(await (await request('/api/me', { cookie })).json()).toEqual({ user: { handle: 'alice', name: 'Alice Example' }, server: serverName(hub.config), timezone: null, language: null, admin: false, onboarding: 'agent', address: null, workspaceMode: 'provisioned' });

    // Used up.
    expect(await (await request(`/api/invites/${code}`)).json()).toEqual({ valid: false, handle: null, address: false });
    const again = await request(`/api/invites/${code}/accept`, { method: 'POST', body: json({ handle: 'bob', name: 'Bob', password: PASSWORD }) });
    expect(again.status).toBe(404);
    expect(await again.json()).toMatchObject({ error: { code: 'invalid_invite' } });
  });

  it('keeps a fixed handle', async () => {
    const code = server().accounts.createInvite('carol');
    expect(await (await request(`/api/invites/${code}`)).json()).toEqual({ valid: true, handle: 'carol', address: false });
    const wrong = await request(`/api/invites/${code}/accept`, { method: 'POST', body: json({ handle: 'mallory', name: 'M', password: PASSWORD }) });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ error: { code: 'handle_mismatch' } });
    const right = await request(`/api/invites/${code}/accept`, { method: 'POST', body: json({ handle: 'carol', name: 'Carol', password: PASSWORD }) });
    expect(right.status).toBe(201);
  });

  it('validates the handle, the name and the password', async () => {
    await signUp('taken');
    const code = server().accounts.createInvite(null);
    const accept = (body: unknown) => request(`/api/invites/${code}/accept`, { method: 'POST', body: json(body) });
    const cases: [unknown, number, string][] = [
      [{ handle: 'ok-handle', name: 'X', password: 'short' }, 400, 'invalid_body'],
      [{ handle: 'ok-handle', name: '   ', password: PASSWORD }, 400, 'invalid_body'],
      [{ handle: 'no spaces', name: 'X', password: PASSWORD }, 400, 'invalid_handle'],
      [{ handle: '-dash', name: 'X', password: PASSWORD }, 400, 'invalid_handle'],
      [{ handle: 'local', name: 'X', password: PASSWORD }, 400, 'reserved_handle'],
      [{ handle: 'taken', name: 'X', password: PASSWORD }, 409, 'handle_taken'],
    ];
    for (const [body, status, code] of cases) {
      const res = await accept(body);
      expect(res.status, JSON.stringify(body)).toBe(status);
      expect(await res.json()).toMatchObject({ error: { code } });
    }
    // None of these used the invite up.
    expect(await (await request(`/api/invites/${code}`)).json()).toEqual({ valid: true, handle: null, address: false });
  });

  it('expire after 7 days', () => {
    let now = Date.parse('2026-11-25T12:00:00Z');
    const accounts = new AccountStore(server().db, () => now, null, idFor);
    const code = accounts.createInvite(null);
    now += 7 * 24 * 3600_000 - 1000;
    expect(accounts.invite(code)).not.toBeNull();
    now += 2000;
    expect(accounts.invite(code)).toBeNull();
  });

  it('are stored only as hashes', async () => {
    const code = server().accounts.createInvite(null);
    const cookie = await signUp('dave');
    const token = server().accounts.createWorkspaceToken(idFor('dave'));
    const dump = JSON.stringify([
      server().db.prepare('SELECT * FROM invites').all(),
      server().db.prepare('SELECT * FROM sessions').all(),
      server().db.prepare('SELECT * FROM workspace_tokens').all(),
      server().db.prepare('SELECT * FROM users').all(),
    ]);
    for (const secret of [code, cookie.split('=')[1] ?? '', token, PASSWORD]) {
      expect(secret.length).toBeGreaterThan(8);
      expect(dump).not.toContain(secret);
    }
    expect(dump).toMatch(/scrypt\$32768\$8\$1\$/);
  });
});

// Some of these check dozens of real passwords; on a busy machine that takes longer than the default 15 s.
describe('signing in', { timeout: 90_000 }, () => {
  it('sets the session cookie HttpOnly, SameSite=Lax, on every path, for 30 days', async () => {
    await signUp('alice');
    const res = await signIn('alice', PASSWORD);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: { handle: 'alice', name: 'Alice Example' }, server: serverName(hub.config), timezone: null, language: null, admin: false, onboarding: 'agent', address: null, workspaceMode: 'provisioned' });
    const { raw } = cookiesFrom(res);
    expect(raw).toHaveLength(1);
    const attributes = raw[0]!.split(';').map((s) => s.trim());
    expect(attributes[0]).toMatch(/^board_session=[A-Za-z0-9_-]{43}$/);
    expect(attributes).toEqual(expect.arrayContaining(['HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${30 * 24 * 3600}`]));
    expect(attributes).not.toContain('Secure');
  });

  describe('when PUBLIC_ORIGIN is https', () => {
    const HTTPS = 'https://board.example';
    const onHttps = (path: string, init: RequestInit = {}) =>
      hub.shellApp.request(`http://localhost:4400${path}`, {
        ...init,
        headers: { origin: HTTPS, 'content-type': 'application/json', ...(init.headers as Record<string, string> | undefined) },
      });

    beforeEach(async () => {
      await hub.close();
      hub = createHub({ ...serverConfig(dataDir), publicOrigin: HTTPS });
    });
    /** An account without going through the page, which would need the https Origin. */
    const addAlice = () => {
      const result = server().accounts.acceptInvite(server().accounts.createInvite(null), { handle: 'alice', name: 'Alice', password: 'not used here' });
      expect(result.ok).toBe(true);
    };

    it('names the cookie __Host-board_session, Secure, with Path=/ and no Domain', async () => {
      const code = server().accounts.createInvite(null);
      const res = await onHttps(`/api/invites/${code}/accept`, { method: 'POST', body: json({ handle: 'erin', name: 'Erin', password: PASSWORD }) });
      expect(res.status).toBe(201);
      const { raw } = cookiesFrom(res);
      expect(raw).toHaveLength(1);
      const attributes = raw[0]!.split(';').map((s) => s.trim());
      expect(attributes[0]).toMatch(/^__Host-board_session=[A-Za-z0-9_-]{43}$/);
      expect(attributes).toEqual(expect.arrayContaining(['Secure', 'HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${30 * 24 * 3600}`]));
      expect(attributes.some((a) => /^domain=/i.test(a))).toBe(false);
      // Signing in gives the same name.
      const signedIn = await onHttps('/api/session', { method: 'POST', body: json({ login: 'erin', password: PASSWORD }) });
      expect(cookiesFrom(signedIn).raw[0]).toMatch(/^__Host-board_session=[A-Za-z0-9_-]{43};/);
    });

    it('ignores a plain board_session cookie, such as one a sibling subdomain set for the parent domain', async () => {
      addAlice();
      const id = server().accounts.createSession(idFor('alice'));
      const plain = await onHttps('/api/me', { headers: { cookie: `board_session=${id}` } });
      expect(plain.status).toBe(401);
      expect(await plain.json()).toMatchObject({ error: { code: 'not_signed_in' } });
      expect((await onHttps('/api/board', { headers: { cookie: `board_session=${id}` } })).status).toBe(401);
      // The same session under the right name works.
      expect((await onHttps('/api/me', { headers: { cookie: `__Host-board_session=${id}` } })).status).toBe(200);
    });

    it('signs out by clearing __Host-board_session', async () => {
      addAlice();
      const cookie = `__Host-board_session=${server().accounts.createSession(idFor('alice'))}`;
      const res = await onHttps('/api/session', { method: 'DELETE', headers: { cookie } });
      expect(res.status).toBe(200);
      const [cleared] = cookiesFrom(res).raw;
      expect(cleared).toMatch(/^__Host-board_session=;/);
      expect(cleared).toMatch(/Max-Age=0/);
      expect(cleared).toMatch(/Path=\//);
      expect(cleared).toMatch(/Secure/);
      expect((await onHttps('/api/me', { headers: { cookie } })).status).toBe(401);
    });
  });

  it('on plain http, reads board_session only', async () => {
    await signUp('alice');
    const id = server().accounts.createSession(idFor('alice'));
    expect((await request('/api/me', { cookie: `board_session=${id}` })).status).toBe(200);
    expect((await request('/api/me', { cookie: `__Host-board_session=${id}` })).status).toBe(401);
  });

  it('gives the same answer for an unknown handle and a wrong password', async () => {
    await signUp('alice');
    const unknown = await signIn('nobody', PASSWORD);
    const wrong = await signIn('alice', 'wrong password!');
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(await unknown.json()).toEqual(await wrong.json());
    expect(cookiesFrom(unknown).raw).toEqual([]);
    expect(cookiesFrom(wrong).raw).toEqual([]);
  });

  it('accepts the handle in any case and with spaces around it', async () => {
    await signUp('alice');
    expect((await signIn('  Alice ', PASSWORD)).status).toBe(200);
  });

  it('answers 429 after 5 failures in 15 minutes for the same handle and address', async () => {
    await signUp('alice');
    for (let i = 0; i < 5; i++) expect((await signIn('alice', `wrong ${i} password`)).status).toBe(401);
    const blocked = await signIn('alice', PASSWORD);
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toMatchObject({ error: { code: 'too_many_attempts' } });
    // Another handle from the same address is not affected.
    await signUp('bob');
    expect((await signIn('bob', PASSWORD)).status).toBe(200);
    // Unknown handles count too, so the limit says nothing about which handles exist.
    for (let i = 0; i < 5; i++) await signIn('ghost', `wrong ${i} password`);
    expect((await signIn('ghost', PASSWORD)).status).toBe(429);
  });

  it('counts per client address behind a trusted proxy', async () => {
    await hub.close();
    hub = createHub({ ...serverConfig(dataDir), trustedProxies: ['10.0.0.0/24'] });
    await signUp('alice');
    const viaProxy = (client: string) => ({ socket: '10.0.0.2', headers: { 'x-forwarded-for': `203.0.113.9, ${client}` } });
    for (let i = 0; i < 5; i++) await signIn('alice', `wrong ${i} password`, viaProxy('198.51.100.1'));
    expect((await signIn('alice', PASSWORD, viaProxy('198.51.100.1'))).status).toBe(429);
    expect((await signIn('alice', PASSWORD, viaProxy('198.51.100.2'))).status).toBe(200);
  });

  it('ignores X-Forwarded-For from a connection that is not a trusted proxy, such as a workspace', async () => {
    await hub.close();
    hub = createHub({ ...serverConfig(dataDir), trustedProxies: ['10.0.0.0/24'] });
    await signUp('alice');
    // A workspace calls the hub directly and makes up a new address for every attempt.
    const workspace = (claimed: string) => ({ socket: '172.20.0.5', headers: { 'x-forwarded-for': claimed } });
    for (let i = 0; i < 5; i++) expect((await signIn('alice', `wrong ${i} password`, workspace(`198.51.100.${i}`))).status).toBe(401);
    const blocked = await signIn('alice', PASSWORD, workspace('198.51.100.99'));
    expect(blocked.status).toBe(429);
    // It is counted under its own address, so others are not affected.
    expect((await signIn('alice', PASSWORD, { socket: '172.20.0.6' })).status).toBe(200);
    // Without any trusted proxy, the header is never believed.
    await hub.close();
    hub = createHub(serverConfig(dataDir));
    for (let i = 0; i < 5; i++) await signIn('alice', `wrong ${i} password`, { socket: '::ffff:192.0.2.7', headers: { 'x-forwarded-for': `198.51.100.${i}` } });
    expect((await signIn('alice', PASSWORD, { socket: '192.0.2.7' })).status).toBe(429);
  });

  it('has no limit per handle from every address, which would let anyone lock a known handle', async () => {
    await signUp('alice');
    // 30 addresses, one failure each: no single address reaches its limit of 5, and nothing adds them up.
    for (let i = 0; i < 30; i++) {
      expect((await signIn('alice', `wrong ${i} password`, { socket: `198.51.100.${i + 1}` })).status, String(i)).toBe(401);
    }
    expect((await signIn('alice', PASSWORD, { socket: '203.0.113.50' })).status).toBe(200);
  });

  it('answers 429 after 30 attempts in 15 minutes from one address, whatever the handle', async () => {
    let now = Date.parse('2026-11-25T12:00:00Z');
    const { RateLimiter } = await import('../src/limiter.ts');
    server().signInAttempts = new RateLimiter(30, 15 * 60_000, () => now);
    await signUp('alice');
    for (let i = 0; i < 30; i++) expect((await signIn(`someone${i}`, 'wrong password!', { socket: '198.51.100.9' })).status).toBe(401);
    const blocked = await signIn('alice', PASSWORD, { socket: '198.51.100.9' });
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toMatchObject({ error: { code: 'too_many_attempts' } });
    expect(blocked.headers.get('retry-after')).toBe('900');
    expect((await signIn('alice', PASSWORD, { socket: '198.51.100.10' })).status).toBe(200);
    now += 15 * 60_000 + 1;
    expect((await signIn('alice', PASSWORD, { socket: '198.51.100.9' })).status).toBe(200);
  });

  it('signs out', async () => {
    const cookie = await signUp('alice');
    const res = await request('/api/session', { method: 'DELETE', cookie });
    expect(res.status).toBe(200);
    expect(cookiesFrom(res).raw[0]).toMatch(/^board_session=;.*Max-Age=0/);
    expect((await request('/api/me', { cookie })).status).toBe(401);
    // Signing out twice, or without a session, is fine.
    expect((await request('/api/session', { method: 'DELETE' })).status).toBe(200);
  });

  it('sends the cookie again when it records a use, so the browser keeps it 30 days from then', async () => {
    const cookie = await signUp('alice');
    const fresh = await request('/api/me', { cookie });
    expect(cookiesFrom(fresh).raw).toEqual([]);
    const twoHoursAgo = new Date(Date.now() - 2 * 3600_000).toISOString();
    server().db.prepare('UPDATE sessions SET last_used_at = ?').run(twoHoursAgo);
    const renewed = await request('/api/me', { cookie });
    expect(renewed.status).toBe(200);
    expect(cookiesFrom(renewed).cookie).toBe(cookie);
    expect(cookiesFrom(renewed).raw[0]).toMatch(/Max-Age=2592000/);
    const lastUsed = server().db.prepare('SELECT last_used_at FROM sessions').get() as { last_used_at: string };
    expect(Date.parse(lastUsed.last_used_at)).toBeGreaterThan(Date.now() - 60_000);
  });

  it('keeps a session for 30 days from its last use', () => {
    let now = Date.parse('2026-11-25T12:00:00Z');
    const db = openHubDb(dataDir);
    const accounts = new AccountStore(db, () => now, null, idFor);
    const code = accounts.createInvite(null);
    accounts.acceptInvite(code, { handle: 'frank', name: 'Frank', password: 'x' });
    const id = accounts.createSession(idFor('frank'));
    now += 20 * 24 * 3600_000;
    expect(accounts.session(id)).toMatchObject({ person: { id: idFor('frank') }, renewed: true });
    now += 20 * 24 * 3600_000;
    expect(accounts.session(id)?.renewed).toBe(true);
    now += SESSION_TTL_MS + 1000;
    expect(accounts.session(id)).toBeNull();
    db.close();
  });
});

describe('the Origin rule for cookie requests', () => {
  it('requires Origin equal to PUBLIC_ORIGIN on state-changing cookie requests', async () => {
    const cookie = await signUp('alice');
    await uploadFor('alice');
    const put = (origin: string | null) => request('/api/data/todo', { method: 'PUT', cookie, origin, body: '{"a":1}' });
    expect((await put(null)).status).toBe(403);
    expect(await (await put(null)).json()).toMatchObject({ error: { code: 'forbidden_origin' } });
    expect((await put('http://evil.example')).status).toBe(403);
    expect((await put('null')).status).toBe(403);
    expect((await put(ORIGIN)).status).toBe(200);
    // Reading needs no Origin.
    expect((await request('/api/data/todo', { cookie })).status).toBe(200);
  });

  it('needs no Origin with a bearer token, and refuses a foreign one', async () => {
    await signUp('alice');
    await uploadFor('alice');
    const token = server().accounts.createWorkspaceToken(idFor('alice'));
    expect((await request('/api/data/todo', { method: 'PUT', token, origin: null, body: '{"a":2}' })).status).toBe(200);
    expect((await request('/api/data/todo', { method: 'PUT', token, origin: 'http://evil.example', body: '{}' })).status).toBe(403);
  });
});

describe('password reset links', () => {
  it('set a new password once and sign the user out everywhere', async () => {
    const oldSession = await signUp('alice');
    const code = server().accounts.createPasswordReset(idFor('alice'));
    expect(await (await request(`/api/password-resets/${code}`)).json()).toEqual({ valid: true, handle: 'alice' });

    const short = await request(`/api/password-resets/${code}`, { method: 'POST', body: json({ password: 'short' }) });
    expect(short.status).toBe(400);

    const res = await request(`/api/password-resets/${code}`, { method: 'POST', body: json({ password: 'a brand new password' }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: { handle: 'alice', name: 'Alice Example' }, server: serverName(hub.config), timezone: null, language: null, admin: false, onboarding: 'agent', address: null, workspaceMode: 'provisioned' });
    expect(cookiesFrom(res).cookie).toMatch(/^board_session=/);
    expect((await request('/api/me', { cookie: oldSession })).status).toBe(401);
    expect((await signIn('alice', PASSWORD)).status).toBe(401);
    expect((await signIn('alice', 'a brand new password')).status).toBe(200);

    const again = await request(`/api/password-resets/${code}`, { method: 'POST', body: json({ password: 'another new password' }) });
    expect(again.status).toBe(404);
    expect(await (await request(`/api/password-resets/${code}`)).json()).toEqual({ valid: false, handle: null });
  });

  it('a new link replaces the previous one', async () => {
    await signUp('alice');
    const first = server().accounts.createPasswordReset(idFor('alice'));
    server().accounts.createPasswordReset(idFor('alice'));
    expect(await (await request(`/api/password-resets/${first}`)).json()).toEqual({ valid: false, handle: null });
  });

  it('a new password ends every way into the account, whether an administrator sets it or a link does; another account keeps its own', () => {
    const { db, accounts } = server();
    // One of everything that lets somebody, or something, act for the person.
    const letIn = (user: string) => {
      const at = '2026-01-01T00:00:00.000Z';
      accounts.createSession(idFor(user));
      db.prepare("INSERT INTO devices (id, user_id, endpoint, p256dh, auth, label, created_at) VALUES (?, ?, ?, 'k', 'a', 'Phone', ?)").run(`device-${user}`, idFor(user), `https://push.example/${user}`, at);
      db.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, rp_id, origin, name, device_type, created_at) VALUES (?, ?, ?, x'00', -7, 'localhost', ?, 'Key', 'singleDevice', ?)").run(`key-${user}`, idFor(user), `credential-${user}`, ORIGIN, at);
      db.prepare("INSERT INTO account_identities (id, user_id, provider, issuer, subject, created_at) VALUES (?, ?, 'google', 'https://issuer.example', ?, ?)").run(`identity-${user}`, idFor(user), user, at);
      db.prepare("INSERT INTO connectors (id, user_id, name, hash, created_at, first_used_at) VALUES (?, ?, 'House', ?, ?, ?)").run(`connector-${user}`, idFor(user), `hash-${user}`, at, at);
      db.prepare("INSERT INTO oauth_grants (id, user_id, client_id, client_name, redirect_host, scope, rotates, created_at) VALUES (?, ?, 'c', 'App', 'app.example', 'board:read', 0, 0)").run(`grant-${user}`, idFor(user));
      db.prepare("INSERT INTO oauth_codes (hash, user_id, client_id, client_name, redirect_uri, redirect_host, challenge, scope, rotates, expires_at) VALUES (?, ?, 'c', 'App', 'https://app.example/', 'app.example', 'x', 'board:read', 0, 0)").run(`code-${user}`, idFor(user));
      db.prepare("INSERT INTO workspace_tokens (user_id, hash, created_at, own) VALUES (?, ?, ?, 1)").run(idFor(user), `token-${user}`, at);
    };
    const tables = ['sessions', 'devices', 'passkeys', 'account_identities', 'oauth_grants', 'oauth_codes', 'workspace_tokens', '(SELECT * FROM connectors WHERE hash IS NOT NULL)'];
    const waysIn = (user: string) => tables.map((table) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`).get(idFor(user)) as { n: number }).n);
    const all = (n: number) => tables.map(() => n);
    for (const handle of ['alice', 'bob', 'carol']) {
      const code = accounts.createInvite(null);
      expect(accounts.acceptInvite(code, { handle, name: handle, password: 'x' }, { workspaceMode: 'hub' }).ok).toBe(true);
      db.prepare("UPDATE users SET workspace_mode = 'byo' WHERE id = ?").run(idFor(handle));
      letIn(handle);
      expect(waysIn(handle), handle).toEqual(all(1));
    }
    const links = (user: string) => db.prepare('SELECT used_at IS NOT NULL AS used FROM password_resets WHERE user_id = ?').all(idFor(user));

    accounts.createPasswordReset(idFor('alice'));
    const set = accounts.setPassword(idFor('alice'), 'set');
    const link = accounts.createPasswordReset(idFor('bob'));
    const reset = accounts.completePasswordReset(link, 'reset');
    for (const [handle, done] of [['alice', set], ['bob', reset]] as const) {
      expect(waysIn(handle), handle).toEqual(all(0));
      expect(done, handle).toMatchObject({ user: { id: idFor(handle), workspaceMode: 'hub' }, passkeysRemoved: 1, identitiesRemoved: 1 });
      expect(done!.move, handle).toMatchObject({ from: 'byo', to: 'hub' });
      // The connector itself stays, with what the person allowed it.
      expect(db.prepare('SELECT first_used_at FROM connectors WHERE user_id = ?').all(idFor(handle)), handle).toEqual([{ first_used_at: null }]);
    }
    // A link that waited is gone with the password set for the person; the one that was used is kept as used.
    expect(links('alice')).toEqual([]);
    expect(links('bob')).toEqual([{ used: 1 }]);
    expect(waysIn('carol')).toEqual(all(1));
  });
});

describe('workspace tokens', () => {
  it('may use data, check and the workspace paths, and nothing else', async () => {
    await signUp('alice');
    const token = server().accounts.createWorkspaceToken(idFor('alice'));
    await uploadFor('alice', token);
    expect((await request('/api/data/todo', { token })).status).toBe(200);
    expect((await request('/api/data/todo', { method: 'PUT', token, body: '1' })).status).toBe(200);
    expect((await request('/api/check', { token })).status).toBe(200);
    expect((await request('/api/workspace/history', { method: 'PUT', token, body: json({ head: 'abc1234', commits: [] }) })).status).toBe(200);

    const refused: [string, RequestInit][] = [
      ['/api/board', {}],
      ['/api/events', {}],
      ['/api/me', {}],
      ['/api/history', {}],
      ['/api/history/restore', { method: 'POST', body: json({ sha: 'abc1234' }) }],
      ['/api/session', { method: 'POST', body: json({ login: 'alice', password: PASSWORD }) }],
      ['/api/session', { method: 'DELETE' }],
      ['/api/widget-errors', { method: 'POST', body: json({ widget: 'todo', message: 'x' }) }],
      ['/api/invites/whatever', {}],
    ];
    for (const [path, init] of refused) {
      const res = await request(path, { ...init, token });
      expect(res.status, path).toBe(403);
      expect(await res.json(), path).toMatchObject({ error: { code: 'token_not_allowed' } });
    }
  });

  it('acts for exactly one user', async () => {
    const aliceCookie = await signUp('alice');
    const bobCookie = await signUp('bob', PASSWORD, 'Bob');
    const aliceToken = server().accounts.createWorkspaceToken(idFor('alice'));
    await uploadFor('alice', aliceToken);
    await uploadFor('bob');

    await request('/api/data/todo', { method: 'PUT', token: aliceToken, body: json({ owner: 'alice' }) });
    expect(await (await request('/api/data/todo', { cookie: aliceCookie })).json()).toMatchObject({ data: { owner: 'alice' } });
    expect(await (await request('/api/data/todo', { cookie: bobCookie })).json()).toEqual({ data: null, updatedAt: null, by: null });
    // Nothing in the request can pick another user: a query or header naming bob changes nothing.
    await request('/api/data/todo?user=bob', { method: 'PUT', token: aliceToken, body: json({ owner: 'still alice' }), headers: { 'x-user': 'bob' } });
    expect(await (await request('/api/data/todo', { cookie: bobCookie })).json()).toEqual({ data: null, updatedAt: null, by: null });
  });

  it('stops working when it is replaced, and garbage is refused', async () => {
    await signUp('alice');
    const first = server().accounts.createWorkspaceToken(idFor('alice'));
    expect((await request('/api/check', { token: first })).status).toBe(200);
    const second = server().accounts.createWorkspaceToken(idFor('alice'));
    expect(second).toMatch(/^bw_[A-Za-z0-9_-]{43}$/);
    for (const token of [first, 'bw_nope', 'x'.repeat(46), '']) {
      const res = await request('/api/check', { headers: { authorization: `Bearer ${token}` } });
      expect(res.status, token).toBe(401);
      expect(await res.json()).toMatchObject({ error: { code: 'invalid_token' } });
    }
    expect((await request('/api/check', { token: second })).status).toBe(200);
  });

  it('a token is judged alone: a session cookie next to it adds nothing', async () => {
    const cookie = await signUp('alice');
    const token = server().accounts.createWorkspaceToken(idFor('alice'));
    expect((await request('/api/board', { token, cookie })).status).toBe(403);
  });

  it('a session cannot use the runner paths', async () => {
    const cookie = await signUp('alice');
    const res = await request('/api/workspace/snapshot/draft', { method: 'PUT', cookie, body: json({ commit: 'abc1234', files: {} }) });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: 'token_required' } });
    expect((await request('/api/workspace/triggers', { cookie })).status).toBe(403);
    expect((await request('/api/workspace/triggers')).status).toBe(401);
  });
});

describe('local mode', () => {
  it('ignores a token and needs no session', async () => {
    const local = createHub({ ...serverConfig(dataDir), mode: 'local', workspaces: { local: dataDir } });
    const res = await local.shellApp.request(`${BASE}/api/me`, { headers: { authorization: 'Bearer bw_garbage' } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: { handle: 'local', name: 'local' }, timezone: null, language: null });
    expect((await local.shellApp.request(`${BASE}/api/session`, { method: 'POST', body: '{}' })).status).toBe(404);
    expect(local.context.server).toBeNull();
    await local.close();
  });
});

/** Uploads a draft snapshot with a `todo` widget for `user`, with the given token or a new one. */
async function uploadFor(user: string, token = server().accounts.createWorkspaceToken(idFor(user))): Promise<string> {
  const res = await request('/api/workspace/snapshot/draft', {
    method: 'PUT',
    token,
    body: json({
      commit: 'abc1234',
      files: {
        'board.json': json({ version: 1, title: `${user}'s board`, pinned: [] }),
        'widgets/todo/index.html': '<p>todo</p>',
        'widgets/todo/widget.json': json({ version: 1, title: 'Todo' }),
      },
    }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  return token;
}
