// Apps with access from end to end, once per vendor as section 4 of the plan describes it, played
// without a browser and without a real vendor: the first call without a token and its 401, the
// resource document it names and the server document that one names; the app's identity (a metadata
// document from a stand-in with its own authority for Claude and ChatGPT, a registration with a
// secret for Gemini); the consent page's two routes with the person's session, and `back` followed
// by hand; the token endpoint; MCP calls in the vendor's generation of the protocol, with a tile read,
// a write and the write read back; a refresh by the vendor's policy; revocation; and the 401 after it.
//
// - Claude: CIMD, a public client, `offline_access` and `resource`; the legacy handshake (initialize
//   2025-06-18, notifications/initialized) and tools/list, tools/call; a refresh five minutes before
//   the access token ends, which rotates; revocation of the refresh token.
// - ChatGPT: CIMD with its document as OpenAI describes it (the plural none and private_key_jwt,
//   the singular private_key_jwt) and `client_id` alone at the token endpoint, `iss` on the answer,
//   `resource` on both requests; the modern revision
//   (server/discover, tools/call with its headers); a rotating refresh; revocation of the access token.
// - Gemini: on a server whose owner added Google's relay host with the paths of their project; the
//   root server document, registration without an auth method (a secret is issued),
//   `client_secret_post`, no `resource`, no `scope`; the legacy era without a session; refreshes
//   that keep the refresh token; revocation with HTTP Basic, as at unlinking.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MODERN_VERSION } from '../src/mcp-api.ts';
import { ACCESS_TTL_MS } from '../src/oauth-store.ts';
import { hashPassword } from '../src/secrets.ts';
import { allowOnly, galleryStandIn, testLookup, type GalleryStandIn } from './gallery-stand-in.ts';
import { boardFiles, idFor, removeTempDirs } from './helpers.ts';
import { createMcpWorld, oauthOf, pkce, WITH_GEMINI } from './mcp-world.ts';
import { BASE, type World } from './world.ts';

const PASSWORD = 'a made-up password for these tests';
const HASH = await hashPassword(PASSWORD);
const RESOURCE = `${BASE}/api/mcp`;
const FIRST = { items: [{ title: 'Milk', done: false }] };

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
  for (const kind of ['published', 'draft']) {
    const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'ann', body: { commit: 'abc1234', files: boardFiles() } });
    expect(res.status, res.text).toBe(200);
  }
  expect((await world.api('PUT', '/api/data/todo', { as: 'ann', body: FIRST })).status).toBe(200);
});
afterEach(async () => {
  await world.close();
});

/** A GET of an absolute address of the hub, as a vendor's server makes it. */
async function fetchJson(address: string): Promise<any> {
  expect(address.startsWith(BASE), address).toBe(true);
  const res = await world.hub.shellApp.request(address);
  expect(res.status, address).toBe(200);
  return res.json();
}

/** A form to the token or revocation endpoint. */
async function form(address: string, params: Record<string, string>, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const res = await world.hub.shellApp.request(address, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(params).toString() });
  const text = await res.text();
  return { status: res.status, body: text === '' ? null : JSON.parse(text) };
}

interface Answer {
  status: number;
  headers: Headers;
  body: any;
}

/** One POST to the MCP endpoint. */
async function mcp(token: string | null, message: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  const res = await world.hub.shellApp.request(RESOURCE, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token === null ? {} : { authorization: `Bearer ${token}` }), ...headers },
    body: JSON.stringify(message),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text === '' ? null : JSON.parse(text) };
}

/** A request of the legacy era, its version in the header. */
const legacy = (token: string, version: string, method: string, params?: Record<string, unknown>, id: number | null = 1) =>
  mcp(token, { jsonrpc: '2.0', ...(id === null ? {} : { id }), method, ...(params ? { params } : {}) }, { 'mcp-protocol-version': version });

/** A request of the modern revision, with its `_meta` and headers. */
const modern = (token: string, method: string, params: Record<string, unknown> = {}) =>
  mcp(
    token,
    { jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN_VERSION, 'io.modelcontextprotocol/clientCapabilities': {} } } },
    { 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': method, ...(method === 'tools/call' ? { 'mcp-name': params.name as string } : {}) },
  );

/** A tool's result, checked to be one and not an error. */
function result(answer: Answer): any {
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  expect(answer.body.result, JSON.stringify(answer.body)).toBeDefined();
  expect(answer.body.result.isError, JSON.stringify(answer.body.result)).toBeUndefined();
  return answer.body.result.structuredContent;
}

/**
 * Discovery as the MCP spec has it: the first call without a token answers 401, whose header names
 * the resource document; that names the authorization server, whose document is at its root.
 */
async function discover(): Promise<{ resource: any; server: any }> {
  const first = await mcp(null, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'vendor', version: '1' } } });
  expect(first.status).toBe(401);
  const challenge = first.headers.get('www-authenticate') ?? '';
  expect(challenge).toBe(`Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource/api/mcp", scope="board:read board:write board:assistant"`);
  const resource = await fetchJson(/resource_metadata="([^"]+)"/.exec(challenge)![1]!);
  expect(resource.resource).toBe(RESOURCE);
  const server = await fetchJson(`${resource.authorization_servers[0]}/.well-known/oauth-authorization-server`);
  expect(server.issuer).toBe(resource.authorization_servers[0]);
  return { resource, server };
}

/** The person's part, from the consent page's address the app made to `back`, followed by hand. */
async function consent(authorizationEndpoint: string, params: Record<string, string>, scopes: string[]): Promise<{ view: any; back: Record<string, string> }> {
  const address = new URL(`${authorizationEndpoint}?${new URLSearchParams(params)}`);
  expect(`${address.origin}${address.pathname}`).toBe(`${BASE}/oauth/authorize`);
  const query = address.search.slice(1);
  const view = await world.api('GET', `/api/oauth/authorization?${query}`, { as: 'ann' });
  expect(view.body.ok, JSON.stringify(view.body)).toBe(true);
  const decided = await world.api('POST', '/api/oauth/authorization', { as: 'ann', body: { query, allow: true, scopes, password: PASSWORD } });
  expect(decided.status, decided.text).toBe(200);
  const back = new URL(decided.body.back);
  expect(`${back.origin}${back.pathname}`).toBe(params.redirect_uri);
  return { view: view.body, back: Object.fromEntries(back.searchParams) };
}

/** The tile read, the write on its base, and the write read back, through `call`. */
async function readWriteRead(call: (name: string, args: Record<string, unknown>) => Promise<Answer>): Promise<void> {
  const tiles = result(await call('list_tiles', {}));
  expect(tiles.tiles.map((t: { tile: string }) => t.tile)).toContain('todo');
  const read = result(await call('read_tile_data', { tile: 'todo' }));
  expect(read).toMatchObject({ tile: 'todo', data: FIRST });
  const next = { items: [...FIRST.items, { title: 'Bread', done: false }] };
  const written = result(await call('write_tile_data', { tile: 'todo', data: next, base: read.updated_at }));
  expect(written.tile).toBe('todo');
  const again = result(await call('read_tile_data', { tile: 'todo' }));
  expect(again).toMatchObject({ data: next, updated_at: written.updated_at });
  // The person's board has it too.
  expect((await world.api('GET', '/api/data/todo', { as: 'ann' })).body.data).toEqual(next);
}

/** After revocation the token is refused, saying it was one. */
async function refused(token: string): Promise<void> {
  const after = await mcp(token, { jsonrpc: '2.0', id: 9, method: 'ping' }, { 'mcp-protocol-version': '2025-06-18' });
  expect(after.status).toBe(401);
  expect(after.headers.get('www-authenticate')).toMatch(/^Bearer error="invalid_token", resource_metadata="/);
  expect(oauthOf(world).grants(idFor('ann'))).toEqual([]);
}

describe('Claude', () => {
  it('CIMD, consent, tokens, the legacy handshake with a read and a write, an early rotating refresh, revocation, 401', async () => {
    const { resource, server } = await discover();
    expect(server.client_id_metadata_document_supported).toBe(true);
    expect(server.scopes_supported).toContain('offline_access');

    const clientId = `https://claude.ai:${standIn.port}/oauth/claude-client-metadata`;
    const redirect = 'https://claude.ai/api/mcp/auth_callback';
    standIn.answers.set('/oauth/claude-client-metadata', JSON.stringify({ client_id: clientId, client_name: 'Claude', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }));
    const { verifier, challenge } = pkce();
    const { view, back } = await consent(
      server.authorization_endpoint,
      { response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'claude-state', scope: [...resource.scopes_supported, 'offline_access'].join(' '), resource: RESOURCE },
      ['board:read', 'board:write', 'board:assistant'],
    );
    expect(view.app).toEqual({ name: 'Claude', confirmedHost: `claude.ai:${standIn.port}` });
    expect(back).toEqual({ code: expect.stringMatching(/^bmc_/), state: 'claude-state', iss: server.issuer });

    const tokens = await form(server.token_endpoint, { grant_type: 'authorization_code', code: back.code!, code_verifier: verifier, client_id: clientId, redirect_uri: redirect, resource: RESOURCE });
    expect(tokens.status).toBe(200);
    const access = tokens.body.access_token as string;

    const init = await legacy(access, '2025-06-18', 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-ai', version: '0.1.0' } });
    expect(init.status).toBe(200);
    expect(init.body.result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
    expect(init.headers.get('mcp-session-id')).toBeNull();
    expect((await legacy(access, '2025-06-18', 'notifications/initialized', undefined, null)).status).toBe(202);
    const list = await legacy(access, '2025-06-18', 'tools/list');
    expect(list.body.result.tools.map((t: { name: string }) => t.name)).toEqual(expect.arrayContaining(['list_tiles', 'read_tile_data', 'write_tile_data', 'ask_assistant']));
    expect(list.body.result.ttlMs).toBeUndefined();
    await readWriteRead((name, args) => legacy(access, '2025-06-18', 'tools/call', { name, arguments: args }));

    // Five minutes before the access token ends: a new pair, and the new access token works.
    shift = ACCESS_TTL_MS - 5 * 60_000;
    const refreshed = await form(server.token_endpoint, { grant_type: 'refresh_token', refresh_token: tokens.body.refresh_token, client_id: clientId, resource: RESOURCE });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.refresh_token).not.toBe(tokens.body.refresh_token);
    expect(result(await legacy(refreshed.body.access_token, '2025-06-18', 'tools/call', { name: 'read_tile_data', arguments: { tile: 'todo' } })).data.items).toHaveLength(2);

    expect((await form(server.revocation_endpoint, { token: refreshed.body.refresh_token, token_type_hint: 'refresh_token', client_id: clientId })).status).toBe(200);
    await refused(refreshed.body.access_token);
  });
});

describe('ChatGPT', () => {
  it('CIMD, iss and resource, the modern revision with a read and a write, a rotating refresh, revocation of the access token, 401', async () => {
    const { resource, server } = await discover();
    expect(await fetchJson(`${BASE}/.well-known/oauth-protected-resource`)).toEqual(resource);
    expect(server.authorization_response_iss_parameter_supported).toBe(true);

    const clientId = `https://chatgpt.com:${standIn.port}/oauth/client.json`;
    const redirect = 'https://chatgpt.com/connector_platform_oauth_redirect';
    standIn.answers.set('/oauth/client.json', JSON.stringify({ client_id: clientId, client_name: 'ChatGPT', redirect_uris: [redirect], token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'], token_endpoint_auth_method: 'private_key_jwt' }));
    const { verifier, challenge } = pkce();
    const { back } = await consent(
      server.authorization_endpoint,
      { response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'gpt-state', scope: resource.scopes_supported.join(' '), resource: RESOURCE },
      ['board:read', 'board:write'],
    );
    expect(back.iss === server.issuer).toBe(true);
    const tokens = await form(server.token_endpoint, { grant_type: 'authorization_code', code: back.code!, code_verifier: verifier, client_id: clientId, redirect_uri: redirect, resource: RESOURCE });
    expect([tokens.status, tokens.body.scope]).toEqual([200, 'board:read board:write']);
    const access = tokens.body.access_token as string;

    const discovered = await modern(access, 'server/discover');
    expect(discovered.status).toBe(200);
    expect(discovered.body.result).toMatchObject({ resultType: 'complete', supportedVersions: [MODERN_VERSION], capabilities: { tools: {} } });
    const list = await modern(access, 'tools/list');
    expect(list.body.result).toMatchObject({ resultType: 'complete', cacheScope: 'private' });
    // Without the assistant's right, its tools are not listed.
    expect(list.body.result.tools.map((t: { name: string }) => t.name)).not.toContain('ask_assistant');
    await readWriteRead((name, args) => modern(access, 'tools/call', { name, arguments: args }));

    shift = ACCESS_TTL_MS + 60_000;
    expect((await modern(access, 'tools/call', { name: 'list_tiles', arguments: {} })).status).toBe(401);
    const refreshed = await form(server.token_endpoint, { grant_type: 'refresh_token', refresh_token: tokens.body.refresh_token, client_id: clientId, resource: RESOURCE });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.refresh_token).not.toBe(tokens.body.refresh_token);
    const fresh = refreshed.body.access_token as string;
    expect(result(await modern(fresh, 'tools/call', { name: 'read_today', arguments: {} }))).toMatchObject({ entries: [] });

    expect((await form(server.revocation_endpoint, { token: fresh, client_id: clientId })).status).toBe(200);
    await refused(fresh);
    expect((await form(server.token_endpoint, { grant_type: 'refresh_token', refresh_token: refreshed.body.refresh_token, client_id: clientId })).body.error).toBe('invalid_grant');
  });
});

describe('Gemini', () => {
  it('registration with a secret, client_secret_post without resource or scope, the legacy era with a read and a write, a refresh that keeps its token, revocation, 401', async () => {
    const { server } = await discover();
    expect(server).toMatchObject({ response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'] });

    const redirect = 'https://oauth-redirect.googleusercontent.com/r/tilee-project';
    const registered = await world.hub.shellApp.request(server.registration_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Gemini', redirect_uris: [redirect, 'https://oauth-redirect.googleusercontent.com/a/tilee-project'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }),
    });
    expect(registered.status).toBe(201);
    const client = (await registered.json()) as { client_id: string; client_secret: string };
    expect(client.client_secret).toMatch(/^bmk_/);
    const secret = { client_id: client.client_id, client_secret: client.client_secret };

    const { verifier, challenge } = pkce();
    const { view, back } = await consent(
      server.authorization_endpoint,
      { response_type: 'code', client_id: client.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'g-state' },
      ['board:read', 'board:write', 'board:assistant'],
    );
    expect(view).toMatchObject({ app: { name: 'Gemini', confirmedHost: null }, returnsTo: { host: 'oauth-redirect.googleusercontent.com' } });
    const tokens = await form(server.token_endpoint, { grant_type: 'authorization_code', code: back.code!, code_verifier: verifier, redirect_uri: redirect, ...secret });
    expect([tokens.status, tokens.body.scope]).toEqual([200, 'board:read board:write board:assistant']);
    const access = tokens.body.access_token as string;

    expect((await legacy(access, '2025-11-25', 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'gemini', version: '1' } })).body.result.protocolVersion).toBe('2025-11-25');
    await readWriteRead((name, args) => legacy(access, '2025-11-25', 'tools/call', { name, arguments: args }));

    let latest = access;
    for (let i = 0; i < 2; i++) {
      shift += ACCESS_TTL_MS + 60_000;
      const next = await form(server.token_endpoint, { grant_type: 'refresh_token', refresh_token: tokens.body.refresh_token, ...secret });
      expect(next.status).toBe(200);
      expect(next.body.refresh_token).toBe(tokens.body.refresh_token);
      latest = next.body.access_token as string;
      expect(result(await legacy(latest, '2025-11-25', 'tools/call', { name: 'read_tile_data', arguments: { tile: 'todo' } })).data.items).toHaveLength(2);
    }

    const basic = `Basic ${Buffer.from(`${encodeURIComponent(client.client_id)}:${encodeURIComponent(client.client_secret)}`).toString('base64')}`;
    expect((await form(server.revocation_endpoint, { token: tokens.body.refresh_token, token_type_hint: 'refresh_token' }, { authorization: basic })).status).toBe(200);
    await refused(latest);
  });
});
