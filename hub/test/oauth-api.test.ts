// The hub's authorization server for apps with access (oauth-api.ts): the two documents, exactly;
// registration and its refusals; the authorization the consent page looks at and decides, with
// every problem where it belongs (shown, or sent back with `iss`); the token endpoint's errors and
// both ways of a refresh; revocation; and that none of it exists while MCP is off or on the widget
// origin. The app's side is played here by hand, with a clock the tests move.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CLIENTS_MAX, GRANTS_PER_ACCOUNT, REFRESH_GRACE_MS } from '../src/oauth-store.ts';
import { hashPassword } from '../src/secrets.ts';
import { removeTempDirs } from './helpers.ts';
import { accessFor, APP_REDIRECT, createMcpWorld, oauthOf, pkce } from './mcp-world.ts';
import { BASE, createWorld, type World } from './world.ts';

afterAll(removeTempDirs);

const PASSWORD = 'a made-up password for these tests';
const HASH = await hashPassword(PASSWORD);
const RESOURCE = `${BASE}/api/mcp`;

let shift = 0;
let world: World;

beforeEach(async () => {
  shift = 0;
  world = await createMcpWorld({ now: () => Date.now() + shift });
  addUser('ann');
  addUser('bob');
});
afterEach(async () => {
  await world.close();
});

/** An account whose password is PASSWORD. */
function addUser(handle: string): void {
  world.addUser(handle);
  world.hub.context.server!.db.prepare('UPDATE users SET password = ? WHERE id = ?').run(HASH, handle);
}

/** A form POST to the token or revocation endpoint, as an app's server sends it. */
async function form(path: string, params: Record<string, string>, headers: Record<string, string> = {}): Promise<{ status: number; body: any; headers: Headers }> {
  const res = await world.hub.shellApp.request(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(params).toString(),
  });
  const text = await res.text();
  return { status: res.status, body: text === '' ? null : JSON.parse(text), headers: res.headers };
}

/** A registration, as an app's server sends it. */
async function register(body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const res = await world.hub.shellApp.request(`${BASE}/api/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

/** An authorization request's query, as the app sends the browser to the consent page. */
function request(clientId: string, challenge: string, extra: Record<string, string> = {}): string {
  return new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: APP_REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 'st-1', ...extra }).toString();
}

const look = (as: string, query: string) => world.api('GET', `/api/oauth/authorization?${query}`, { as });
const decide = (as: string, body: Record<string, unknown>) => world.api('POST', '/api/oauth/authorization', { as, body });

/** The parameters of a `back` address. */
function paramsOf(back: string): Record<string, string> {
  return Object.fromEntries(new URL(back).searchParams);
}

/** A public app registered through the endpoint. */
async function publicApp(name = 'Test app', redirect = APP_REDIRECT): Promise<string> {
  const made = await register({ client_name: name, redirect_uris: [redirect], token_endpoint_auth_method: 'none' });
  expect(made.status).toBe(201);
  return made.body.client_id as string;
}

/** The whole consent of `as` for `clientId`, up to the code. */
async function consent(as: string, clientId: string, extra: Record<string, string> = {}, scopes?: string[]): Promise<{ code: string; verifier: string }> {
  const { verifier, challenge } = pkce();
  const query = request(clientId, challenge, extra);
  expect((await look(as, query)).body.ok).toBe(true);
  const decided = await decide(as, { query, allow: true, password: PASSWORD, ...(scopes ? { scopes } : {}) });
  expect(decided.status, decided.text).toBe(200);
  return { code: paramsOf(decided.body.back).code!, verifier };
}

describe('the documents', () => {
  it('are exactly as the plan says, with the same issuer, no-store, and 404 JSON for any other well-known path', async () => {
    const serverDoc = await world.request('GET', '/.well-known/oauth-authorization-server');
    expect(serverDoc.status).toBe(200);
    expect(serverDoc.headers.get('cache-control')).toBe('no-store');
    const server = (await serverDoc.json()) as { issuer: string };
    expect(server).toEqual({
      issuer: BASE,
      authorization_endpoint: `${BASE}/oauth/authorize`,
      token_endpoint: `${BASE}/api/oauth/token`,
      registration_endpoint: `${BASE}/api/oauth/register`,
      revocation_endpoint: `${BASE}/api/oauth/revoke`,
      scopes_supported: ['board:read', 'board:write', 'board:assistant', 'offline_access'],
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
      revocation_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
      code_challenge_methods_supported: ['S256'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/api/mcp']) {
      const res = await world.request('GET', path);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const resource = (await res.json()) as { authorization_servers: string[] };
      expect(resource).toEqual({
        resource: RESOURCE,
        authorization_servers: [BASE],
        scopes_supported: ['board:read', 'board:write', 'board:assistant'],
        bearer_methods_supported: ['header'],
        resource_name: world.hub.config.appName,
      });
      expect(resource.authorization_servers[0]).toBe(server.issuer);
    }
    for (const path of ['/.well-known/openid-configuration', '/.well-known/oauth-protected-resource/other', '/.well-known/']) {
      const res = await world.request('GET', path);
      expect(res.status, path).toBe(404);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('not_found');
    }
    expect((await world.request('POST', '/.well-known/oauth-authorization-server')).status).toBe(405);
  });

  it('refuse a foreign Origin, answer 404 on another host, and are not on the widget origin', async () => {
    const foreign = await world.request('GET', '/.well-known/oauth-authorization-server', { headers: { origin: 'https://evil.example' } });
    expect(foreign.status).toBe(403);
    for (const path of ['/api/oauth/token', '/api/oauth/register', '/api/oauth/revoke']) {
      const inner = await world.hub.shellApp.request(`http://127.0.0.1:4400${path}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: '' });
      expect(inner.status, path).toBe(404);
      const other = await form(path, {}, { origin: 'https://evil.example' });
      expect(other.status, path).toBe(403);
      // The method is judged after Origin and Host: a GET there answers as a POST would first.
      const innerGet = await world.hub.shellApp.request(`http://127.0.0.1:4400${path}`);
      expect(innerGet.status, path).toBe(404);
      const foreignGet = await world.hub.shellApp.request(`${BASE}${path}`, { headers: { origin: 'https://evil.example' } });
      expect(foreignGet.status, path).toBe(403);
      const get = await world.hub.shellApp.request(`${BASE}${path}`);
      expect([get.status, get.headers.get('allow')], path).toEqual([405, 'POST']);
    }
    for (const path of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource', '/api/oauth/token', '/api/oauth/authorization']) {
      const res = await world.hub.widgetApp.request(`http://localhost:4401${path}`);
      expect(res.status, path).not.toBe(200);
    }
  });

  it('take no board token on the public paths', async () => {
    const res = await form('/api/oauth/token', { grant_type: 'refresh_token' }, { authorization: `Bearer ${world.tokenFor('ann')}` });
    expect([res.status, res.body.error.code]).toEqual([403, 'token_not_allowed']);
  });
});

describe('with MCP off', () => {
  it('no path of the authorization server answers', async () => {
    const off = await createWorld();
    try {
      off.addUser('ann');
      for (const path of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource']) {
        const res = await off.request('GET', path);
        expect(res.headers.get('content-type') ?? '', path).not.toContain('application/json');
      }
      for (const path of ['/api/oauth/token', '/api/oauth/register', '/api/oauth/revoke']) {
        expect((await off.request('POST', path, { body: {} })).status, path).toBe(401);
        expect((await off.request('POST', path, { as: 'ann', body: {} })).status, path).toBe(404);
      }
      expect((await off.api('GET', '/api/oauth/authorization?client_id=x', { as: 'ann' })).status).toBe(404);
      expect((await off.api('POST', '/api/oauth/authorization', { as: 'ann', body: { query: '', allow: false } })).status).toBe(404);
      expect((await off.api('GET', '/api/oauth/grants', { as: 'ann' })).status).toBe(404);
      expect((await off.api('DELETE', '/api/oauth/grants/mg_x', { as: 'ann' })).status).toBe(404);
    } finally {
      await off.close();
    }
  });
});

describe('registration', () => {
  it('refuses what RFC 7591 and this server do not take, and logs a refused host by its host', async () => {
    const refusals: [unknown, string][] = [
      ['not json', 'invalid_client_metadata'],
      [[], 'invalid_client_metadata'],
      [{}, 'invalid_redirect_uri'],
      [{ redirect_uris: [] }, 'invalid_redirect_uri'],
      [{ redirect_uris: Array.from({ length: 6 }, (_, i) => `https://claude.ai/cb${i}`) }, 'invalid_redirect_uri'],
      [{ redirect_uris: ['http://claude.ai/cb'] }, 'invalid_redirect_uri'],
      [{ redirect_uris: ['https://claude.ai/cb#x'] }, 'invalid_redirect_uri'],
      [{ redirect_uris: ['https://user@claude.ai/cb'] }, 'invalid_redirect_uri'],
      [{ redirect_uris: ['https://claude.ai:8443/cb'] }, 'invalid_redirect_uri'],
      [{ redirect_uris: ['http://localhost:3000/cb'] }, 'invalid_redirect_uri'],
      [{ redirect_uris: ['not an address'] }, 'invalid_redirect_uri'],
      [{ redirect_uris: [42] }, 'invalid_redirect_uri'],
      [{ redirect_uris: ['https://grok.example/callback'] }, 'invalid_redirect_uri'],
      [{ redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'private_key_jwt' }, 'invalid_client_metadata'],
      [{ redirect_uris: [APP_REDIRECT], grant_types: ['implicit'] }, 'invalid_client_metadata'],
      [{ redirect_uris: [APP_REDIRECT], grant_types: 'authorization_code' }, 'invalid_client_metadata'],
      [{ redirect_uris: [APP_REDIRECT], response_types: ['token'] }, 'invalid_client_metadata'],
    ];
    for (const [body, error] of refusals) {
      const res = await register(body);
      expect([res.status, res.body.error], JSON.stringify(body)).toEqual([400, error]);
      expect(typeof res.body.error_description).toBe('string');
    }
    expect(world.log).toContain('oauth.redirect-host-refused host=grok.example');
    expect(world.log).toContain('oauth.redirect-host-refused host=claude.ai:8443');
    expect((await register({ redirect_uris: [APP_REDIRECT] }, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await register(JSON.stringify({ redirect_uris: [APP_REDIRECT], client_name: 'x'.repeat(17 * 1024) }))).status).toBe(413);
    expect((await world.request('GET', '/api/oauth/register')).status).toBe(405);
  });

  it('gives the same public registration the same id, and a secret once to one with a secret', async () => {
    const first = await register({ client_name: 'Claude', redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none', logo_uri: 'https://evil.example/logo.png' });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ client_name: 'Claude', redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none', response_types: ['code'], grant_types: ['authorization_code', 'refresh_token'] });
    expect(first.body.client_id).toMatch(/^mc_[A-Za-z0-9_-]{22}$/);
    expect(first.body.client_secret).toBeUndefined();
    expect(first.body.logo_uri).toBeUndefined();
    const again = await register({ client_name: 'Claude', redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none' });
    expect(again.body.client_id).toBe(first.body.client_id);

    const secret = await register({ client_name: 'Gemini', redirect_uris: ['https://oauth-redirect.googleusercontent.com/r/p'] });
    expect(secret.status).toBe(201);
    expect(secret.body.token_endpoint_auth_method).toBe('client_secret_basic');
    expect(secret.body.client_secret).toMatch(/^bmk_/);
    expect(secret.body.client_secret_expires_at).toBe(0);
    const other = await register({ client_name: 'Gemini', redirect_uris: ['https://oauth-redirect.googleusercontent.com/r/p'] });
    expect(other.body.client_id).not.toBe(secret.body.client_id);
    expect(other.body.client_secret).not.toBe(secret.body.client_secret);
    // A name without one is the return address's host; a long or broken one is one line of 80.
    const unnamed = await register({ redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none' });
    expect(unnamed.body.client_name).toBe('claude.ai');
    const long = await register({ client_name: `A\nB\u202e${'c'.repeat(200)}`, redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none' });
    expect(long.body.client_name).toBe(`A B${'c'.repeat(77)}`);
    expect(world.log.join('\n')).not.toContain(secret.body.client_secret);
  });

  it('drops grant and response types it does not know, and answers what it took (RFC 7591 3.2.1)', async () => {
    const grants = await register({ client_name: 'Grants', redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token', 'x'] });
    expect(grants.status).toBe(201);
    expect(grants.body.grant_types).toEqual(['authorization_code', 'refresh_token']);
    const responses = await register({ client_name: 'Responses', redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none', response_types: ['code', 'token'] });
    expect(responses.status).toBe(201);
    expect(responses.body.response_types).toEqual(['code']);
    const onlyCode = await register({ client_name: 'Only code', redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'urn:ietf:params:oauth:grant-type:device_code'] });
    expect([onlyCode.status, onlyCode.body.grant_types]).toEqual([201, ['authorization_code']]);
  });

  it('takes at most 30 an hour from one address', async () => {
    for (let i = 0; i < 30; i++) expect((await register({ client_name: `App ${i}`, redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none' })).status).toBe(201);
    const refused = await register({ client_name: 'One more', redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none' });
    expect(refused.status).toBe(429);
  });

  it('takes at most 300 a day in the whole hub, whatever the addresses', async () => {
    const from = async (address: string, name: string) =>
      world.hub.shellApp.request(
        `${BASE}/api/oauth/register`,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: name, redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none' }) },
        { incoming: { socket: { remoteAddress: address } } },
      );
    for (let a = 0; a < 10; a++) for (let i = 0; i < 30; i++) expect((await from(`203.0.113.${a + 1}`, `App ${a}-${i}`)).status).toBe(201);
    const refused = await from('203.0.113.99', 'One more');
    expect(refused.status).toBe(429);
    expect(((await refused.json()) as { error: { message: string } }).error.message).toMatch(/300 new apps a day/);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('takes from the day\'s 300 only a registration that makes a new app', async () => {
    const from = (address: string, init: { type?: string; body: unknown }) =>
      world.hub.shellApp.request(
        `${BASE}/api/oauth/register`,
        { method: 'POST', headers: { 'content-type': init.type ?? 'application/json' }, body: typeof init.body === 'string' ? init.body : JSON.stringify(init.body) },
        { incoming: { socket: { remoteAddress: address } } },
      );
    const same = { client_name: 'Claude', redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none' };
    // Ten addresses, 30 each: a third the wrong type, a third refused bodies, a third the same public registration.
    for (let a = 0; a < 10; a++) {
      for (let i = 0; i < 30; i++) {
        const address = `198.51.100.${a + 1}`;
        const status = (await from(address, i % 3 === 0 ? { type: 'text/plain', body: same } : i % 3 === 1 ? { body: { redirect_uris: ['https://evil.example/cb'] } } : { body: same })).status;
        expect(status).toBe(i % 3 === 0 ? 415 : i % 3 === 1 ? 400 : 201);
      }
    }
    const fresh = await from('198.51.100.99', { body: { client_name: 'New app', redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none' } });
    expect(fresh.status).toBe(201);
  });

  it('at 1,000 apps drops one that no grant names, and with every one in use answers 429', async () => {
    const db = world.hub.context.server!.db;
    const now = Date.now();
    const insertClient = db.prepare("INSERT INTO oauth_clients (id, kind, name, redirect_uris, auth_method, secret_hash, metadata_hash, fetched_at, created_at, last_used_at) VALUES (?, 'registered', ?, ?, 'none', NULL, NULL, NULL, ?, ?)");
    const insertGrant = db.prepare("INSERT INTO oauth_grants (id, user_id, client_id, client_name, redirect_host, scope, rotates, created_at, last_used_at) VALUES (?, 'ann', ?, ?, 'claude.ai', 'board:read', 1, ?, NULL)");
    db.exec('BEGIN');
    for (let i = 0; i < CLIENTS_MAX; i++) {
      insertClient.run(`mc_filler${i}`, `Filler ${i}`, JSON.stringify([APP_REDIRECT]), now, now - i);
      insertGrant.run(`mg_filler${i}`, `mc_filler${i}`, `Filler ${i}`, now);
    }
    db.exec('COMMIT');
    const full = await register({ client_name: 'No room', redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none' });
    expect([full.status, full.body.error.code]).toEqual([429, 'too_many_apps']);
    expect((await register({ client_name: 'No room', redirect_uris: [APP_REDIRECT] })).status).toBe(429);
    // One whose grant ended can go: the newcomer takes its place.
    db.prepare("DELETE FROM oauth_grants WHERE id = 'mg_filler7'").run();
    const made = await register({ client_name: 'Room', redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none' });
    expect(made.status).toBe(201);
    expect(oauthOf(world).client('mc_filler7')).toBeNull();
    expect(oauthOf(world).client(made.body.client_id)).not.toBeNull();
    expect((db.prepare('SELECT COUNT(*) AS n FROM oauth_clients').get() as { n: number }).n).toBe(CLIENTS_MAX);
  });
});

describe('the authorization the page looks at and decides', () => {
  it('shows problems with the app and its return address, and never sends them back', async () => {
    const client = await publicApp();
    const { challenge } = pkce();
    const shown: [string, string][] = [
      [new URLSearchParams({ response_type: 'code', redirect_uri: APP_REDIRECT, code_challenge: challenge, code_challenge_method: 'S256' }).toString(), 'unknown_app'],
      [request('mc_AAAAAAAAAAAAAAAAAAAAAA', challenge), 'unknown_app'],
      [request('http://app.example/client.json', challenge), 'unknown_app'],
      [request('https://app.example/', challenge), 'unknown_app'],
      [request('https://app.example/a/../client.json', challenge), 'unknown_app'],
      [`${request(client, challenge)}&client_id=${client}`, 'unknown_app'],
      [request(client, challenge, { redirect_uri: 'https://claude.ai/api/mcp/other' }), 'return_address'],
      [`${request(client, challenge)}&redirect_uri=${encodeURIComponent(APP_REDIRECT)}`, 'return_address'],
      // A problem of the request with an untrusted return address is still shown, not sent there.
      [request(client, challenge, { redirect_uri: 'https://evil.example/cb', response_type: 'token' }), 'return_address'],
    ];
    for (const [query, problem] of shown) {
      const res = await look('ann', query);
      expect(res.status, query).toBe(200);
      expect(res.body, query).toMatchObject({ ok: false, problem, back: null });
      const decided = await decide('ann', { query, allow: false });
      expect([decided.status, decided.body.error?.code], query).toEqual([400, problem]);
    }
    // A host that is no longer allowed: shown, and logged.
    const store = oauthOf(world);
    const made = store.register({ name: 'Elsewhere', redirectUris: ['https://evil.example/cb'], authMethod: 'none' });
    if (made === 'full') throw new Error('full');
    const elsewhere = await look('ann', request(made.client.id, challenge, { redirect_uri: 'https://evil.example/cb' }));
    expect(elsewhere.body).toMatchObject({ ok: false, problem: 'return_address', back: null });
    expect(world.log).toContain('oauth.redirect-host-refused host=evil.example');
  });

  it('sends problems of the request back with state and iss, and reads scopes and resource as said', async () => {
    const client = await publicApp();
    const { challenge } = pkce();
    const sentBack: [Record<string, string>, string, string | undefined][] = [
      [{ response_type: 'token' }, 'unsupported_response_type', 'st-1'],
      [{ code_challenge: 'short' }, 'invalid_request', 'st-1'],
      [{ code_challenge_method: 'plain' }, 'invalid_request', 'st-1'],
      [{ resource: 'https://other.example/api/mcp' }, 'invalid_target', 'st-1'],
      [{ resource: `${BASE}/api/mcp?x=1` }, 'invalid_target', 'st-1'],
      [{ state: 's'.repeat(2001) }, 'invalid_request', undefined],
    ];
    for (const [extra, error, state] of sentBack) {
      const res = await look('ann', request(client, challenge, extra));
      expect(res.body, JSON.stringify(extra)).toMatchObject({ ok: false, problem: 'request' });
      const back = paramsOf(res.body.back);
      expect(back, JSON.stringify(extra)).toMatchObject({ error, iss: BASE });
      expect(back.state).toBe(state);
      expect(res.body.back.startsWith(`${APP_REDIRECT}?`)).toBe(true);
      // Deciding it: "Allow" is refused, "Don't allow" goes back as access_denied.
      const allowed = await decide('bob', { query: request(client, challenge, extra), allow: true, password: PASSWORD });
      expect([allowed.status, allowed.body.error.code]).toEqual([400, 'invalid_request']);
      const denied = await decide('bob', { query: request(client, challenge, extra), allow: false });
      expect(paramsOf(denied.body.back)).toMatchObject({ error: 'access_denied', iss: BASE });
    }
    const twice = await look('ann', `${request(client, challenge)}&code_challenge_method=S256`);
    expect(paramsOf(twice.body.back)).toMatchObject({ error: 'invalid_request', state: 'st-1', iss: BASE });
    const missingMethod = new URLSearchParams(request(client, challenge));
    missingMethod.delete('code_challenge_method');
    expect(paramsOf((await look('ann', missingMethod.toString())).body.back).error).toBe('invalid_request');

    // The resource in another case, with one trailing slash; no redirect_uri for an app with one.
    const ok = await look('ann', request(client, challenge, { resource: 'HTTP://LOCALHOST:4400/api/mcp/', scope: 'openid board:write offline_access' }));
    expect(ok.body).toEqual({ ok: true, app: { name: 'Test app', confirmedHost: null }, returnsTo: { host: 'claude.ai', loopback: false }, asked: ['board:read', 'board:write'] });
    const noRedirect = new URLSearchParams(request(client, challenge, { scope: 'profile' }));
    noRedirect.delete('redirect_uri');
    expect((await look('ann', noRedirect.toString())).body).toMatchObject({ ok: true, asked: ['board:read', 'board:write', 'board:assistant'] });
  });

  it('decides: the password, its limits, the scopes, Don\'t allow, and a code with state and iss', async () => {
    const client = await publicApp();
    const { challenge } = pkce();
    const query = request(client, challenge, { scope: 'board:read board:write' });
    expect((await decide('ann', { query, allow: true })).body.error.code).toBe('password_required');
    expect((await decide('ann', { query, allow: true, password: PASSWORD, scopes: ['board:write'] })).status).toBe(400);
    expect((await decide('ann', { query, allow: true, password: PASSWORD, extra: 1 })).status).toBe(400);
    const wrong = await decide('ann', { query, allow: true, password: 'wrong' });
    expect([wrong.status, wrong.body.error.code]).toEqual([401, 'bad_credentials']);
    const denied = await decide('ann', { query, allow: false });
    expect(denied.status).toBe(200);
    expect(paramsOf(denied.body.back)).toEqual({ error: 'access_denied', error_description: expect.any(String), state: 'st-1', iss: BASE });
    // A right the app did not ask for is not the person's to give.
    const beyond = await decide('ann', { query, allow: true, password: PASSWORD, scopes: ['board:read', 'board:assistant'] });
    expect([beyond.status, beyond.body.error.code]).toEqual([400, 'invalid_body']);
    expect((world.hub.context.server!.db.prepare("SELECT COUNT(*) AS n FROM oauth_codes WHERE user_id = 'ann'").get() as { n: number }).n).toBe(0);
    const allowed = await decide('ann', { query: `?${query}`, allow: true, password: PASSWORD, scopes: ['board:read'] });
    expect(allowed.status).toBe(200);
    const back = new URL(allowed.body.back);
    expect(`${back.origin}${back.pathname}`).toBe(APP_REDIRECT);
    expect(back.host).toBe('claude.ai');
    expect(Object.fromEntries(back.searchParams)).toEqual({ code: expect.stringMatching(/^bmc_/), state: 'st-1', iss: BASE });
    expect(world.log.join('\n')).not.toContain(back.searchParams.get('code'));
    // Five wrong passwords, then the sixth try is held.
    for (let i = 0; i < 4; i++) expect((await decide('bob', { query, allow: true, password: 'wrong' })).status).toBe(401);
    expect((await decide('bob', { query, allow: true, password: 'wrong' })).status).toBe(401);
    expect((await decide('bob', { query, allow: true, password: PASSWORD })).status).toBe(429);
  });

  it('gives within the rights asked, and all three are offered when the request named none of the board\'s', async () => {
    const client = await publicApp();
    const named = request(client, pkce().challenge, { scope: 'board:write offline_access' });
    expect((await look('ann', named)).body.asked).toEqual(['board:read', 'board:write']);
    const more = await decide('ann', { query: named, allow: true, password: PASSWORD, scopes: ['board:read', 'board:write', 'board:assistant'] });
    expect([more.status, more.body.error.code]).toEqual([400, 'invalid_body']);
    const { code, verifier } = await consent('ann', client, { scope: 'board:write offline_access' }, ['board:read', 'board:write']);
    const redeemed = await form('/api/oauth/token', { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client });
    expect(redeemed.body.scope).toBe('board:read board:write offline_access');
    // Without a scope of the board all three are asked, and so all three may be given.
    const all = await consent('bob', client, { scope: 'openid' }, ['board:read', 'board:write', 'board:assistant']);
    const redeemedAll = await form('/api/oauth/token', { grant_type: 'authorization_code', code: all.code, code_verifier: all.verifier, client_id: client });
    expect(redeemedAll.body.scope).toBe('board:read board:write board:assistant');
  });

  it('refuses a decision without the board\'s Origin, as every signed-in change is', async () => {
    const client = await publicApp();
    const query = request(client, pkce().challenge);
    const without = await world.api('POST', '/api/oauth/authorization', { as: 'ann', body: { query, allow: true, password: PASSWORD }, noOrigin: true });
    expect([without.status, without.body.error.code]).toEqual([403, 'forbidden_origin']);
    const foreign = await world.api('POST', '/api/oauth/authorization', { as: 'ann', body: { query, allow: true, password: PASSWORD }, headers: { origin: 'https://evil.example' } });
    expect([foreign.status, foreign.body.error.code]).toEqual([403, 'forbidden_origin']);
    const denied = await world.api('POST', '/api/oauth/authorization', { as: 'ann', body: { query, allow: false }, noOrigin: true });
    expect(denied.status).toBe(403);
    expect((world.hub.context.server!.db.prepare("SELECT COUNT(*) AS n FROM oauth_codes WHERE user_id = 'ann'").get() as { n: number }).n).toBe(0);
  });

  it('asks an account without a password to confirm through its provider, whatever password it sends', async () => {
    world.addUser('cleo');
    world.hub.context.server!.db.prepare("UPDATE users SET password = '' WHERE id = ?").run('cleo');
    const client = await publicApp();
    const query = request(client, pkce().challenge);
    expect((await look('cleo', query)).body.ok).toBe(true);
    for (const password of [undefined, PASSWORD, 'anything']) {
      const refused = await decide('cleo', { query, allow: true, ...(password === undefined ? {} : { password }) });
      expect([refused.status, refused.body.error.code]).toEqual([401, 'confirmation_required']);
    }
    // Saying no needs no confirmation.
    expect(paramsOf((await decide('cleo', { query, allow: false })).body.back).error).toBe('access_denied');
    expect((world.hub.context.server!.db.prepare("SELECT COUNT(*) AS n FROM oauth_codes WHERE user_id = 'cleo'").get() as { n: number }).n).toBe(0);
  });

  it('refuses a page account\'s session and an account with ten apps, and limits looks per account', async () => {
    const client = await publicApp();
    const { challenge } = pkce();
    const query = request(client, challenge);
    const server = world.hub.context.server!;
    expect(server.accounts.createPageAccount('annclub', 'Ann Club', 'ann', 5).ok).toBe(true);
    expect((await world.api('POST', '/api/session/act-as', { as: 'ann', body: { handle: 'annclub' } })).status).toBe(200);
    const acting = await look('ann', query);
    expect(acting.body).toMatchObject({ ok: false, problem: 'page_account' });
    expect(paramsOf(acting.body.back)).toMatchObject({ error: 'access_denied', state: 'st-1', iss: BASE });
    expect((await decide('ann', { query, allow: true, password: PASSWORD })).body.error.code).toBe('page_account');
    expect(paramsOf((await decide('ann', { query, allow: false })).body.back).error).toBe('access_denied');
    expect((await world.api('DELETE', '/api/session/act-as', { as: 'ann' })).status).toBe(200);

    for (let i = 0; i < GRANTS_PER_ACCOUNT; i++) accessFor(world, 'bob', ['board:read'], { name: `App ${i}` });
    expect((await look('bob', query)).body).toMatchObject({ ok: false, problem: 'too_many' });
    const full = await decide('bob', { query, allow: true, password: PASSWORD });
    expect([full.status, full.body.error.code]).toEqual([409, 'too_many_apps']);

    addUser('cleo');
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await look('cleo', query)).status;
    expect(last).toBe(429);
  });

  it('lets the same app in again at the limit: its new access replaces the earlier one in Settings', async () => {
    const client = await publicApp('Claude');
    const tokens: string[] = [];
    const letIn = async () => {
      const { code, verifier } = await consent('bob', client);
      const redeemed = await form('/api/oauth/token', { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client });
      expect(redeemed.status).toBe(200);
      tokens.push(redeemed.body.access_token as string);
    };
    await letIn();
    for (let i = 1; i < GRANTS_PER_ACCOUNT; i++) accessFor(world, 'bob', ['board:read'], { name: `App ${i}` });
    await letIn();
    await letIn();
    const listed = (await world.api('GET', '/api/oauth/grants', { as: 'bob' })).body.grants as { app: string }[];
    expect(listed).toHaveLength(GRANTS_PER_ACCOUNT);
    expect(listed.filter((g) => g.app === 'Claude')).toHaveLength(1);
    expect(tokens.map((t) => oauthOf(world).access(t) !== null)).toEqual([false, false, true]);
    // Another app is still one too many.
    const other = await publicApp('Other');
    expect((await look('bob', request(other, pkce().challenge))).body).toMatchObject({ ok: false, problem: 'too_many' });
  });

  it('lists the grants with the address, and removes one', async () => {
    const client = await publicApp('Listed');
    const { code, verifier } = await consent('ann', client, { scope: 'board:read board:write' });
    expect((await form('/api/oauth/token', { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client })).status).toBe(200);
    const listed = await world.api('GET', '/api/oauth/grants', { as: 'ann' });
    expect(listed.body).toEqual({
      address: RESOURCE,
      grants: [{ id: expect.stringMatching(/^mg_/), app: 'Listed', returnsTo: 'claude.ai', scopes: ['board:read', 'board:write'], createdAt: expect.any(String), lastUsedAt: null }],
    });
    expect((await world.api('GET', '/api/oauth/grants', { as: 'bob' })).body.grants).toEqual([]);
    const id = listed.body.grants[0].id as string;
    expect((await world.api('DELETE', `/api/oauth/grants/${id}`, { as: 'bob' })).status).toBe(404);
    const removed = await world.api('DELETE', `/api/oauth/grants/${id}`, { as: 'ann' });
    expect([removed.status, removed.body]).toEqual([200, { ok: true }]);
    expect((await world.api('GET', '/api/oauth/grants', { as: 'ann' })).body.grants).toEqual([]);
    expect((await world.api('GET', '/api/oauth/grants')).status).toBe(401);
  });
});

describe('the token endpoint', () => {
  it('answers every error as RFC 6749 says', async () => {
    const client = await publicApp();
    const secretApp = await register({ client_name: 'Secret', redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'client_secret_post' });
    const { code, verifier } = await consent('ann', client);
    const base = { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client };
    expect((await world.request('GET', '/api/oauth/token')).status).toBe(405);
    const json = await world.request('POST', '/api/oauth/token', { body: base });
    expect(json.status).toBe(415);
    expect((await form('/api/oauth/token', { ...base, pad: 'x'.repeat(17 * 1024) })).status).toBe(413);
    const cases: [Record<string, string>, Record<string, string>, number, string][] = [
      [{ client_id: client }, {}, 400, 'invalid_request'],
      [{ ...base, grant_type: 'password' }, {}, 400, 'unsupported_grant_type'],
      [{ ...base, client_id: 'mc_AAAAAAAAAAAAAAAAAAAAAA' }, {}, 401, 'invalid_client'],
      [{ grant_type: 'authorization_code', code, code_verifier: verifier }, {}, 401, 'invalid_client'],
      [{ ...base, client_secret: 'bmk_x' }, {}, 401, 'invalid_client'],
      [{ ...base, code: '' }, {}, 400, 'invalid_request'],
      [{ ...base, code_verifier: pkce().verifier }, {}, 400, 'invalid_grant'],
      [{ ...base, redirect_uri: 'https://claude.ai/other' }, {}, 400, 'invalid_grant'],
      [{ ...base, resource: 'https://other.example/api/mcp' }, {}, 400, 'invalid_target'],
      [{ grant_type: 'refresh_token', client_id: client }, {}, 400, 'invalid_request'],
      [{ grant_type: 'refresh_token', client_id: client, refresh_token: 'bmr_nothing' }, {}, 400, 'invalid_grant'],
      [{ grant_type: 'refresh_token', client_id: secretApp.body.client_id, refresh_token: 'bmr_nothing' }, {}, 401, 'invalid_client'],
      [{ grant_type: 'refresh_token', client_id: secretApp.body.client_id, client_secret: 'bmk_wrong', refresh_token: 'bmr_x' }, {}, 401, 'invalid_client'],
      [{ grant_type: 'refresh_token', client_secret: secretApp.body.client_secret, refresh_token: 'bmr_x' }, { authorization: `Basic ${Buffer.from(`${secretApp.body.client_id}:${secretApp.body.client_secret}`).toString('base64')}` }, 400, 'invalid_request'],
    ];
    for (const [params, headers, status, error] of cases) {
      const res = await form('/api/oauth/token', params, headers);
      expect([res.status, res.body.error], JSON.stringify(params)).toEqual([status, error]);
    }
    const twice = await world.hub.shellApp.request(`${BASE}/api/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `${new URLSearchParams(base)}&code=again` });
    expect(((await twice.json()) as { error: string }).error).toBe('invalid_request');
    const basicWrong = await form('/api/oauth/token', { grant_type: 'refresh_token', refresh_token: 'bmr_x' }, { authorization: `Basic ${Buffer.from(`${secretApp.body.client_id}:wrong`).toString('base64')}` });
    expect([basicWrong.status, basicWrong.body.error]).toEqual([401, 'invalid_client']);
    expect(basicWrong.headers.get('www-authenticate')).toMatch(/^Basic /);
    // After all those refusals the code still works, once.
    const issued = await form('/api/oauth/token', { ...base, redirect_uri: APP_REDIRECT, resource: RESOURCE });
    expect(issued.status).toBe(200);
    expect(issued.headers.get('cache-control')).toBe('no-store');
    expect(issued.headers.get('pragma')).toBe('no-cache');
    expect(issued.body).toEqual({ access_token: expect.stringMatching(/^bma_/), token_type: 'Bearer', expires_in: 3600, refresh_token: expect.stringMatching(/^bmr_/), scope: 'board:read board:write board:assistant' });
    // A second use ends the grant it made, and is logged without the code.
    const grant = oauthOf(world).access(issued.body.access_token)!.grant;
    const again = await form('/api/oauth/token', base);
    expect([again.status, again.body.error]).toEqual([400, 'invalid_grant']);
    expect(oauthOf(world).access(issued.body.access_token)).toBeNull();
    expect(world.log).toContain(`oauth.reuse grant=${grant} via=code`);
    const all = world.log.join('\n');
    for (const secret of [code, verifier, issued.body.access_token, issued.body.refresh_token, secretApp.body.client_secret]) expect(all).not.toContain(secret);
  });

  it('takes a secret by Basic, with form-encoded parts, or in the form', async () => {
    const app = await register({ client_name: 'Secret', redirect_uris: [APP_REDIRECT] });
    const { client_id: id, client_secret: secret } = app.body as { client_id: string; client_secret: string };
    const first = await consent('ann', id);
    const basic = `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64')}`;
    const byBasic = await form('/api/oauth/token', { grant_type: 'authorization_code', code: first.code, code_verifier: first.verifier }, { authorization: basic });
    expect(byBasic.status).toBe(200);
    const second = await consent('ann', id);
    const byPost = await form('/api/oauth/token', { grant_type: 'authorization_code', code: second.code, code_verifier: second.verifier, client_id: id, client_secret: secret });
    expect(byPost.status).toBe(200);
  });

  it('rotates a public app\'s refresh token with a grace of 60 seconds, and ends the grant at a later reuse', async () => {
    const client = await publicApp();
    const { code, verifier } = await consent('ann', client, { scope: 'board:read offline_access' });
    const first = await form('/api/oauth/token', { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client });
    expect(first.body.scope).toBe('board:read offline_access');
    const refresh = (token: string) => form('/api/oauth/token', { grant_type: 'refresh_token', refresh_token: token, client_id: client });
    const second = await refresh(first.body.refresh_token);
    expect(second.status).toBe(200);
    expect(second.body.refresh_token).not.toBe(first.body.refresh_token);
    const retry = await refresh(first.body.refresh_token);
    expect(retry.status).toBe(200);
    expect(retry.body.refresh_token).not.toBe(second.body.refresh_token);
    shift += REFRESH_GRACE_MS + 1_000;
    const grant = oauthOf(world).grants('ann')[0]!.id;
    const reuse = await refresh(first.body.refresh_token);
    expect([reuse.status, reuse.body.error]).toEqual([400, 'invalid_grant']);
    expect(world.log).toContain(`oauth.reuse grant=${grant} via=refresh_token`);
    expect((await refresh(second.body.refresh_token)).body.error).toBe('invalid_grant');
    expect(oauthOf(world).grants('ann')).toEqual([]);
  });

  it('keeps an app\'s refresh token when it has a secret', async () => {
    const app = await register({ client_name: 'Secret', redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'client_secret_post' });
    const { client_id: id, client_secret: secret } = app.body as { client_id: string; client_secret: string };
    const { code, verifier } = await consent('ann', id);
    const first = await form('/api/oauth/token', { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: id, client_secret: secret });
    for (let i = 0; i < 3; i++) {
      shift += 10 * 60_000;
      const next = await form('/api/oauth/token', { grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id: id, client_secret: secret });
      expect(next.status).toBe(200);
      expect(next.body.refresh_token).toBe(first.body.refresh_token);
      expect(next.body.access_token).not.toBe(first.body.access_token);
    }
  });
});

describe('revocation', () => {
  it('ends the whole grant by either token, answers 200 for an unknown one, and refuses only a failed client authentication', async () => {
    const client = await publicApp();
    const other = await publicApp('Other');
    const revoke = (params: Record<string, string>, headers: Record<string, string> = {}) => form('/api/oauth/revoke', params, headers);
    expect((await revoke({ token: 'bmr_unknown', client_id: client })).status).toBe(200);
    expect((await revoke({ client_id: client })).body.error).toBe('invalid_request');
    expect((await revoke({ token: 'x', client_id: 'mc_AAAAAAAAAAAAAAAAAAAAAA' })).status).toBe(401);
    expect((await world.request('GET', '/api/oauth/revoke')).status).toBe(405);

    const { code, verifier } = await consent('ann', client);
    const issued = (await form('/api/oauth/token', { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client })).body;
    // Another app's revocation ends nothing.
    expect((await revoke({ token: issued.refresh_token, client_id: other })).status).toBe(200);
    expect(oauthOf(world).access(issued.access_token)).not.toBeNull();
    const done = await revoke({ token: issued.refresh_token, client_id: client, token_type_hint: 'refresh_token' });
    expect(done.status).toBe(200);
    expect(oauthOf(world).access(issued.access_token)).toBeNull();

    const secretApp = await register({ client_name: 'Secret', redirect_uris: [APP_REDIRECT] });
    const wrong = await revoke({ token: 'x' }, { authorization: `Basic ${Buffer.from(`${secretApp.body.client_id}:wrong`).toString('base64')}` });
    expect(wrong.status).toBe(401);
    const second = await consent('ann', client);
    const access = (await form('/api/oauth/token', { grant_type: 'authorization_code', code: second.code, code_verifier: second.verifier, client_id: client })).body.access_token;
    expect((await revoke({ token: access, client_id: client })).status).toBe(200);
    expect(oauthOf(world).grants('ann')).toEqual([]);
  });
});
