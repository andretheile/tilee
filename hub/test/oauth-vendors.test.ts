// The three vendors' apps as their documentation describes them, played without a browser: the
// documents they read, how they identify themselves, the consent (a session that looks at and
// decides the request, and `back` followed by hand), the token endpoint, refreshes and revocation.
// No real vendor is reached: the metadata documents of Claude and ChatGPT come from a stand-in with
// its own authority, reached under the vendors' names through the hub's test option.
//
// - Claude: CIMD, a public client; `offline_access`, `resource` on both requests; a refresh five
//   minutes before the access token ends; rotation, and a reuse after the grace ends the grant.
// - ChatGPT: CIMD, its document as OpenAI describes it (token_endpoint_auth_methods_supported
//   none and private_key_jwt, the singular private_key_jwt), and `client_id` alone at the token
//   endpoint; the resource document at the root; `iss` on success and on `access_denied`, equal to
//   the issuer character for character; `resource` on both requests; a read-only grant.
// - Gemini: on a server whose owner added Google's relay host with the paths of their project
//   (another project's address is refused); the root server document first; registration without
//   an auth method, so a secret is issued; `client_secret_post`; no `resource`, no `scope`; refreshes return the same token;
//   revocation ends the grant.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ACCESS_TTL_MS, REFRESH_GRACE_MS } from '../src/oauth-store.ts';
import { hashPassword } from '../src/secrets.ts';
import { allowOnly, galleryStandIn, testLookup, type GalleryStandIn } from './gallery-stand-in.ts';
import { idFor, removeTempDirs } from './helpers.ts';
import { createMcpWorld, oauthOf, pkce, WITH_GEMINI } from './mcp-world.ts';
import { BASE, type World } from './world.ts';

const PASSWORD = 'a made-up password for these tests';
const HASH = await hashPassword(PASSWORD);
const RESOURCE = `${BASE}/api/mcp`;

let standIn: GalleryStandIn;
let world: World;
let shift = 0;

beforeAll(async () => {
  standIn = await galleryStandIn(['claude.ai', 'chatgpt.com']);
});
afterAll(async () => {
  await standIn.close();
  await removeTempDirs();
});
beforeEach(async () => {
  shift = 0;
  world = await createMcpWorld({
    now: () => Date.now() + shift,
    clientMetadataFetch: { ca: standIn.ca, policy: allowOnly('127.0.0.1'), lookup: testLookup({ 'claude.ai': ['127.0.0.1'], 'chatgpt.com': ['127.0.0.1'] }) },
  }, WITH_GEMINI);
  world.addUser('ann');
  world.hub.context.server!.db.prepare('UPDATE users SET password = ? WHERE id = ?').run(HASH, idFor('ann'));
});
afterEach(async () => {
  await world.close();
});

/** A GET of a document, as a vendor's server makes it. */
async function document(path: string): Promise<any> {
  const res = await world.hub.shellApp.request(`${BASE}${path}`);
  expect(res.status, path).toBe(200);
  return res.json();
}

/** A form to the token or revocation endpoint, as a vendor's server sends it. */
async function post(path: string, params: Record<string, string>): Promise<{ status: number; body: any }> {
  const res = await world.hub.shellApp.request(`${BASE}${path}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() });
  const text = await res.text();
  return { status: res.status, body: text === '' ? null : JSON.parse(text) };
}

/**
 * The person's part: the app sends the browser to the consent page with `params`; the page looks,
 * the person decides (with the password when allowing), and the browser goes `back`. Returns the
 * view and the parameters `back` carries, after checking that it goes to `redirect`.
 */
async function browser(authorizationEndpoint: string, params: Record<string, string>, decision: { allow: boolean; scopes?: string[] }): Promise<{ view: any; back: Record<string, string> }> {
  const address = new URL(`${authorizationEndpoint}?${new URLSearchParams(params)}`);
  expect(`${address.origin}${address.pathname}`).toBe(`${BASE}/oauth/authorize`);
  const query = address.search.slice(1);
  const view = await world.api('GET', `/api/oauth/authorization?${query}`, { as: 'ann' });
  expect(view.status).toBe(200);
  expect(view.body.ok, JSON.stringify(view.body)).toBe(true);
  const decided = await world.api('POST', '/api/oauth/authorization', { as: 'ann', body: { query, ...decision, ...(decision.allow ? { password: PASSWORD } : {}) } });
  expect(decided.status, decided.text).toBe(200);
  const back = new URL(decided.body.back);
  expect(`${back.origin}${back.pathname}`).toBe(params.redirect_uri);
  expect(back.host).toBe(view.body.returnsTo.host);
  return { view: view.body, back: Object.fromEntries(back.searchParams) };
}

describe('Claude', () => {
  it('discovers, identifies by CIMD, asks offline_access with resource, refreshes early, rotates, and a reuse ends the grant', async () => {
    const resourceDoc = await document('/.well-known/oauth-protected-resource/api/mcp');
    expect(resourceDoc.resource).toBe(RESOURCE);
    const server = await document(`/.well-known/oauth-authorization-server`);
    expect(server.issuer).toBe(resourceDoc.authorization_servers[0]);
    expect(server.client_id_metadata_document_supported).toBe(true);
    expect(server.token_endpoint_auth_methods_supported).toContain('none');
    expect(server.scopes_supported).toContain('offline_access');

    const clientId = `https://claude.ai:${standIn.port}/oauth/claude-client-metadata`;
    const redirect = 'https://claude.ai/api/mcp/auth_callback';
    standIn.answers.set('/oauth/claude-client-metadata', JSON.stringify({ client_id: clientId, client_name: 'Claude', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }));
    const { verifier, challenge } = pkce();
    const scope = resourceDoc.scopes_supported.concat('offline_access').join(' ');
    const { view, back } = await browser(
      server.authorization_endpoint,
      { response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'claude-state', scope, resource: RESOURCE },
      { allow: true, scopes: ['board:read', 'board:write', 'board:assistant'] },
    );
    expect(view.app).toEqual({ name: 'Claude', confirmedHost: `claude.ai:${standIn.port}` });
    expect(back).toEqual({ code: expect.stringMatching(/^bmc_/), state: 'claude-state', iss: server.issuer });

    const first = await post('/api/oauth/token', { grant_type: 'authorization_code', code: back.code!, code_verifier: verifier, client_id: clientId, redirect_uri: redirect, resource: RESOURCE });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'board:read board:write board:assistant offline_access' });
    expect(oauthOf(world).access(first.body.access_token)?.scopes).toEqual(['board:read', 'board:write', 'board:assistant']);

    // Five minutes before the access token ends.
    shift = ACCESS_TTL_MS - 5 * 60_000;
    const second = await post('/api/oauth/token', { grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id: clientId, resource: RESOURCE });
    expect(second.status).toBe(200);
    expect(second.body.refresh_token).not.toBe(first.body.refresh_token);
    expect(oauthOf(world).access(second.body.access_token)).not.toBeNull();

    // The first refresh token again, after the grace: reuse, and the grant is gone.
    shift += REFRESH_GRACE_MS + 60_000;
    const reuse = await post('/api/oauth/token', { grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id: clientId, resource: RESOURCE });
    expect([reuse.status, reuse.body.error]).toEqual([400, 'invalid_grant']);
    expect((await post('/api/oauth/token', { grant_type: 'refresh_token', refresh_token: second.body.refresh_token, client_id: clientId })).body.error).toBe('invalid_grant');
    expect(oauthOf(world).access(second.body.access_token)).toBeNull();
    expect(oauthOf(world).grants(idFor('ann'))).toEqual([]);
  });
});

describe('ChatGPT', () => {
  it('reads the root resource document, gets iss on denial and on success, sends resource on both requests, and holds a read-only grant', async () => {
    const root = await document('/.well-known/oauth-protected-resource');
    expect(root).toEqual(await document('/.well-known/oauth-protected-resource/api/mcp'));
    const server = await document('/.well-known/oauth-authorization-server');
    // ChatGPT compares the issuer with the authorization server it was named, character for character.
    expect(server.issuer === root.authorization_servers[0]).toBe(true);
    expect(server.authorization_response_iss_parameter_supported).toBe(true);
    expect(server.scopes_supported.filter((s: string) => ['openid', 'profile', 'email'].includes(s))).toEqual([]);

    const clientId = `https://chatgpt.com:${standIn.port}/oauth/client.json`;
    const redirect = 'https://chatgpt.com/connector_platform_oauth_redirect';
    standIn.answers.set('/oauth/client.json', JSON.stringify({ client_id: clientId, client_name: 'ChatGPT', redirect_uris: [redirect], token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'], token_endpoint_auth_method: 'private_key_jwt' }));
    const request = (challenge: string, state: string) => ({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirect,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
      scope: root.scopes_supported.join(' '),
      resource: RESOURCE,
    });

    const denied = await browser(server.authorization_endpoint, request(pkce().challenge, 'deny-state'), { allow: false });
    expect(denied.back).toMatchObject({ error: 'access_denied', state: 'deny-state', iss: server.issuer });

    // A request it got wrong comes back with iss too.
    const wrong = await world.api('GET', `/api/oauth/authorization?${new URLSearchParams({ ...request(pkce().challenge, 'bad-state'), response_type: 'token' })}`, { as: 'ann' });
    expect(Object.fromEntries(new URL(wrong.body.back).searchParams)).toMatchObject({ error: 'unsupported_response_type', state: 'bad-state', iss: server.issuer });

    const { verifier, challenge } = pkce();
    const allowed = await browser(server.authorization_endpoint, request(challenge, 'ok-state'), { allow: true, scopes: ['board:read'] });
    expect(allowed.view.app.confirmedHost).toBe(`chatgpt.com:${standIn.port}`);
    expect(allowed.back).toEqual({ code: expect.any(String), state: 'ok-state', iss: server.issuer });
    const wrongResource = await post('/api/oauth/token', { grant_type: 'authorization_code', code: allowed.back.code!, code_verifier: verifier, client_id: clientId, redirect_uri: redirect, resource: 'https://chatgpt.com/api/mcp' });
    expect(wrongResource.body.error).toBe('invalid_target');
    const issued = await post('/api/oauth/token', { grant_type: 'authorization_code', code: allowed.back.code!, code_verifier: verifier, client_id: clientId, redirect_uri: redirect, resource: RESOURCE });
    expect(issued.status).toBe(200);
    expect(issued.body.scope).toBe('board:read');
    expect(oauthOf(world).access(issued.body.access_token)?.scopes).toEqual(['board:read']);
  });
});

describe('Gemini', () => {
  it('finds the root server document first, registers for a secret, uses client_secret_post without resource or scope, keeps its refresh token, and revokes', async () => {
    // The first discovery address that answers is the one it takes: the OpenID one does not.
    const server = await document('/.well-known/oauth-authorization-server');
    expect((await world.hub.shellApp.request(`${BASE}/.well-known/openid-configuration`)).status).toBe(404);
    expect(server).toMatchObject({ response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'] });
    expect(server.revocation_endpoint).toBe(`${BASE}/api/oauth/revoke`);

    // The server's owner added Google's relay host with the paths of their own project: another
    // project's return address on the same host is refused, and the log names its path.
    const foreign = await world.hub.shellApp.request(server.registration_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Gemini', redirect_uris: ['https://oauth-redirect.googleusercontent.com/r/someone-elses-project'] }),
    });
    expect([foreign.status, ((await foreign.json()) as { error: string }).error]).toEqual([400, 'invalid_redirect_uri']);
    expect(world.log).toContain('oauth.redirect-host-refused host=oauth-redirect.googleusercontent.com path=/r/someone-elses-project');

    const redirect = 'https://oauth-redirect.googleusercontent.com/r/tilee-project';
    const registered = await world.hub.shellApp.request(server.registration_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Gemini', redirect_uris: [redirect, 'https://oauth-redirect.googleusercontent.com/a/tilee-project'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }),
    });
    expect(registered.status).toBe(201);
    const client = (await registered.json()) as { client_id: string; client_secret: string; token_endpoint_auth_method: string };
    expect(client.token_endpoint_auth_method).toBe('client_secret_basic');
    expect(client.client_secret).toMatch(/^bmk_/);

    const { verifier, challenge } = pkce();
    const { view, back } = await browser(
      server.authorization_endpoint,
      { response_type: 'code', client_id: client.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'g-state' },
      { allow: true, scopes: ['board:read', 'board:write', 'board:assistant'] },
    );
    expect(view).toMatchObject({ app: { name: 'Gemini', confirmedHost: null }, returnsTo: { host: 'oauth-redirect.googleusercontent.com', loopback: false }, asked: ['board:read', 'board:write', 'board:assistant'] });
    expect(back).toMatchObject({ state: 'g-state', iss: server.issuer });

    const secret = { client_id: client.client_id, client_secret: client.client_secret };
    const first = await post('/api/oauth/token', { grant_type: 'authorization_code', code: back.code!, code_verifier: verifier, redirect_uri: redirect, ...secret });
    expect(first.status).toBe(200);
    expect(first.body.scope).toBe('board:read board:write board:assistant');
    for (let i = 0; i < 3; i++) {
      shift += ACCESS_TTL_MS + 60_000;
      const next = await post('/api/oauth/token', { grant_type: 'refresh_token', refresh_token: first.body.refresh_token, ...secret });
      expect(next.status).toBe(200);
      expect(next.body.refresh_token).toBe(first.body.refresh_token);
      expect(oauthOf(world).access(next.body.access_token)).not.toBeNull();
    }

    // Unlinking: the app revokes, and its refresh token is done.
    expect((await post(server.revocation_endpoint.slice(BASE.length), { token: first.body.refresh_token, token_type_hint: 'refresh_token', ...secret })).status).toBe(200);
    expect((await post('/api/oauth/token', { grant_type: 'refresh_token', refresh_token: first.body.refresh_token, ...secret })).body.error).toBe('invalid_grant');
    expect(oauthOf(world).grants(idFor('ann'))).toEqual([]);
  });
});
