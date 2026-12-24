// The MCP endpoint's transport (mcp-api.ts): who may reach it and how it is refused (Origin, Host,
// the access token, methods, media type, size, rate), the address with a "/" at its end, the two eras
// of the protocol with their headers and their errors, the scopes that filter tools/list, and that
// nothing of it exists on the widgets' origin or with MCP off.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CALLS_PER_MINUTE, decodeMcpName, INSTRUCTIONS, LEGACY_VERSIONS, MODERN_VERSION, SUPPORTED_VERSIONS } from '../src/mcp-api.ts';
import { TOOLS } from '../src/mcp-tools.ts';
import type { AppScope } from '../src/shared/types.ts';
import { idFor, removeTempDirs } from './helpers.ts';
import { accessFor, createMcpWorld, oauthOf } from './mcp-world.ts';
import { BASE, createWorld, type World } from './world.ts';

let world: World;
let token: string;

const ALL: AppScope[] = ['board:read', 'board:write', 'board:assistant'];
const RESOURCE_METADATA = `${BASE}/.well-known/oauth-protected-resource/api/mcp`;
const CHALLENGE = `Bearer resource_metadata="${RESOURCE_METADATA}", scope="board:read board:write board:assistant"`;

beforeEach(async () => {
  world = await createMcpWorld({ config: { extraHosts: ['hub:4400'] } });
  world.addUser('alice');
  token = accessFor(world, 'alice', ALL).accessToken;
});
afterEach(() => world.close());
afterAll(removeTempDirs);

interface Sent {
  status: number;
  headers: Headers;
  text: string;
  body: any;
}

/** A request to the endpoint as a vendor's server makes it: no Origin, no cookie. */
async function send(init: { method?: string; token?: string | null; headers?: Record<string, string>; body?: unknown; raw?: string; url?: string } = {}): Promise<Sent> {
  const headers: Record<string, string> = { 'content-type': 'application/json', ...init.headers };
  const bearer = init.token === undefined ? token : init.token;
  if (bearer !== null) headers.authorization = `Bearer ${bearer}`;
  const method = init.method ?? 'POST';
  const res = await world.hub.shellApp.request(init.url ?? `${BASE}/api/mcp`, {
    method,
    headers,
    ...(method === 'GET' || method === 'HEAD' ? {} : { body: init.raw ?? JSON.stringify(init.body ?? { jsonrpc: '2.0', id: 1, method: 'ping' }) }),
  });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, headers: res.headers, text, body };
}

/** A legacy request: the version in the header (or none). */
const legacy = (method: string, params?: Record<string, unknown>, options: { id?: number | null; version?: string | null; token?: string } = {}) =>
  send({
    token: options.token,
    headers: options.version === null ? {} : { 'mcp-protocol-version': options.version ?? '2025-06-18' },
    body: { jsonrpc: '2.0', ...(options.id === null ? {} : { id: options.id ?? 1 }), method, ...(params ? { params } : {}) },
  });

const META = { 'io.modelcontextprotocol/protocolVersion': MODERN_VERSION, 'io.modelcontextprotocol/clientCapabilities': {} };

/** A modern request with its three headers as they should be, unless `headers` says otherwise. */
const modern = (method: string, params: Record<string, unknown> = {}, options: { headers?: Record<string, string>; meta?: Record<string, unknown>; token?: string } = {}) => {
  const headers: Record<string, string> = { 'mcp-protocol-version': MODERN_VERSION, 'mcp-method': method };
  if (method === 'tools/call') headers['mcp-name'] = String(params.name);
  return send({ token: options.token, headers: { ...headers, ...options.headers }, body: { jsonrpc: '2.0', id: 7, method, params: { ...params, _meta: options.meta ?? META } } });
};

describe('who reaches the endpoint', () => {
  it('without a token: 401 with the resource document and the scopes; with a bad one the same, and invalid_token', async () => {
    const none = await send({ token: null });
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toBe(CHALLENGE);
    expect(none.headers.get('cache-control')).toBe('no-store');
    for (const bad of ['bma_nothing', 'garbage']) {
      const res = await send({ token: bad });
      expect(res.status, bad).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe(`Bearer error="invalid_token", resource_metadata="${RESOURCE_METADATA}", scope="board:read board:write board:assistant"`);
    }
    // A token whose grant ended, and one of a suspended account.
    const other = accessFor(world, 'alice', ALL);
    expect(oauthOf(world).revokeToken(other.accessToken, null)).toBe(true);
    expect((await send({ token: other.accessToken })).status).toBe(401);
    world.hub.context.server!.db.prepare('UPDATE users SET suspended_at = ? WHERE id = ?').run(new Date().toISOString(), idFor('alice'));
    expect((await send()).status).toBe(401);
  });

  it('refuses a foreign Origin, another host, every method but POST, and no JSON', async () => {
    const foreign = await send({ headers: { origin: 'https://evil.example' } });
    expect(foreign.status).toBe(403);
    expect(foreign.body.error.code).toBe('forbidden_origin');
    // The hub's own Origin is no problem.
    expect((await send({ headers: { origin: BASE } })).status).toBe(200);
    // The hub's address in the compose network has no endpoint.
    expect((await send({ url: 'http://hub:4400/api/mcp' })).status).toBe(404);
    for (const method of ['GET', 'DELETE', 'PUT']) {
      const res = await send({ method });
      expect(res.status, method).toBe(405);
      expect(res.headers.get('allow')).toBe('POST');
      expect((await send({ method, token: null })).status, method).toBe(401);
    }
    const plainText = await send({ headers: { 'content-type': 'text/plain' } });
    expect(plainText.status).toBe(415);
    expect((await send({ headers: { 'content-type': 'application/json; charset=utf-8' } })).status).toBe(200);
    expect((await send({ raw: `{"jsonrpc":"2.0","id":1,"method":"ping","x":"${'a'.repeat(1_400_000)}"}` })).status).toBe(413);
  });

  it('the address with a "/" at its end is no endpoint: 404 that names the address, with a token or without', async () => {
    for (const bearer of [token, null, 'bma_nothing']) {
      for (const method of ['POST', 'GET']) {
        const res = await send({ url: `${BASE}/api/mcp/`, token: bearer, method });
        expect(res.status, `${method} ${bearer}`).toBe(404);
        expect(res.body.error).toEqual({ code: 'not_found', message: `the MCP endpoint is ${BASE}/api/mcp, without "/" at its end` });
        expect(res.headers.get('www-authenticate')).toBeNull();
      }
    }
    // A token of the board too.
    const res = await world.api('POST', '/api/mcp/', { token: 'alice', body: {} });
    expect(res.status).toBe(404);
  });

  it('answers bad JSON, a batch and a message that is no JSON-RPC with their codes', async () => {
    const bad = await send({ raw: '{nope' });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32700, message: expect.any(String) } });
    const batch = await send({ body: [{ jsonrpc: '2.0', id: 1, method: 'ping' }] });
    expect(batch.status).toBe(400);
    expect(batch.body.error.code).toBe(-32600);
    for (const body of [{ id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 1 }, { jsonrpc: '2.0', id: { x: 1 }, method: 'ping' }, 'ping']) {
      const res = await send({ body });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe(-32600);
    }
    const params = await send({ body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: [1] } });
    expect(params.status).toBe(400);
    expect(params.body.error.code).toBe(-32602);
  });

  it('holds a grant to its calls a minute', async () => {
    for (let i = 0; i < CALLS_PER_MINUTE; i++) expect((await legacy('ping')).status).toBe(200);
    const over = await legacy('ping');
    expect(over.status).toBe(429);
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
    // Another grant has its own count.
    expect((await legacy('ping', undefined, { token: accessFor(world, 'alice', ALL).accessToken })).status).toBe(200);
  });
});

describe('the legacy era', () => {
  it('initialize answers each version it speaks with that version, any other with the newest', async () => {
    for (const version of LEGACY_VERSIONS) {
      const res = await legacy('initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'claude-ai', version: '1' } }, { version: null });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        jsonrpc: '2.0',
        id: 1,
        result: { protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: 'tilee', title: world.hub.config.appName, version: '1.0.0' }, instructions: INSTRUCTIONS },
      });
      // No session is made.
      expect(res.headers.get('mcp-session-id')).toBeNull();
    }
    expect((await legacy('initialize', { protocolVersion: '2024-11-05', capabilities: {} }, { version: null })).body.result.protocolVersion).toBe('2025-11-25');
    expect((await legacy('initialize', { protocolVersion: MODERN_VERSION, capabilities: {} }, { version: null })).body.result.protocolVersion).toBe('2025-11-25');
  });

  it('a notification answers 202 with no body, ping {}, an unknown method -32601', async () => {
    const note = await legacy('notifications/initialized', undefined, { id: null });
    expect(note.status).toBe(202);
    expect(note.text).toBe('');
    expect((await legacy('ping', undefined, { version: null })).body).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
    const unknown = await legacy('resources/list');
    expect(unknown.status).toBe(200);
    expect(unknown.body.error.code).toBe(-32601);
    // A session id that is sent is ignored.
    expect((await send({ headers: { 'mcp-session-id': 'abc' } })).status).toBe(200);
  });

  it('refuses a header version it does not speak, and the modern one without _meta', async () => {
    const unknown = await legacy('ping', undefined, { version: '2024-01-01' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe(-32602);
    const modernHeader = await legacy('tools/list', undefined, { version: MODERN_VERSION });
    expect(modernHeader.status).toBe(400);
    expect(modernHeader.body.error.code).toBe(-32602);
  });

  it('tools/list and tools/call answer without the modern fields; an unknown tool is -32602', async () => {
    const list = await legacy('tools/list');
    expect(list.body.result).toEqual({ tools: expect.any(Array) });
    const call = await legacy('tools/call', { name: 'read_today', arguments: {} });
    expect(call.status).toBe(200);
    expect(call.body.result).not.toHaveProperty('resultType');
    expect(call.body.result.structuredContent).toMatchObject({ entries: [], note: null });
    const unknown = await legacy('tools/call', { name: 'rm_rf', arguments: {} });
    expect(unknown.status).toBe(200);
    expect(unknown.body.error.code).toBe(-32602);
  });
});

describe('the modern era', () => {
  it('server/discover says the version, the tools, the instructions, and may be kept an hour', async () => {
    const res = await modern('server/discover');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      jsonrpc: '2.0',
      id: 7,
      result: {
        supportedVersions: [MODERN_VERSION],
        capabilities: { tools: {} },
        instructions: INSTRUCTIONS,
        ttlMs: 3_600_000,
        cacheScope: 'public',
        resultType: 'complete',
        _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'tilee', title: world.hub.config.appName, version: '1.0.0' } },
      },
    });
  });

  it('tools/list may be kept five minutes by this client; tools/call is complete', async () => {
    const list = await modern('tools/list');
    expect(list.body.result).toMatchObject({ ttlMs: 300_000, cacheScope: 'private', resultType: 'complete' });
    expect(list.body.result.tools.map((t: { name: string }) => t.name)).toEqual(TOOLS.map((t) => t.name));
    const call = await modern('tools/call', { name: 'list_routines', arguments: {} });
    expect(call.status).toBe(200);
    expect(call.body.result).toMatchObject({ resultType: 'complete', structuredContent: { routines: [] }, _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'tilee' } } });
    // Mcp-Name in its encoded form.
    const encoded = await modern('tools/call', { name: 'read_today', arguments: {} }, { headers: { 'mcp-name': `=?base64?${Buffer.from('read_today').toString('base64')}?=` } });
    expect(encoded.status).toBe(200);
    expect(encoded.body.result.isError).toBeUndefined();
    expect(decodeMcpName('=?base64?w6R4?=')).toBe('äx');
  });

  it('needs its headers, and says which versions it speaks', async () => {
    for (const headers of [
      { 'mcp-protocol-version': '' },
      { 'mcp-protocol-version': '2025-11-25' },
      { 'mcp-method': 'tools/call' },
      { 'mcp-method': '' },
    ] as Record<string, string>[]) {
      const res = await modern('tools/list', {}, { headers });
      expect(res.status, JSON.stringify(headers)).toBe(400);
      expect(res.body.error.code).toBe(-32020);
    }
    const name = await modern('tools/call', { name: 'read_today', arguments: {} }, { headers: { 'mcp-name': 'list_tiles' } });
    expect(name.status).toBe(400);
    expect(name.body.error.code).toBe(-32020);
    const version = await modern('tools/list', {}, { headers: { 'mcp-protocol-version': '2027-01-01' }, meta: { ...META, 'io.modelcontextprotocol/protocolVersion': '2027-01-01' } });
    expect(version.status).toBe(400);
    expect(version.body.error).toMatchObject({ code: -32022, data: { supported: SUPPORTED_VERSIONS, requested: '2027-01-01' } });
    expect(SUPPORTED_VERSIONS).toEqual(['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26']);
    const capabilities = await modern('tools/list', {}, { meta: { 'io.modelcontextprotocol/protocolVersion': MODERN_VERSION } });
    expect(capabilities.status).toBe(400);
    expect(capabilities.body.error.code).toBe(-32602);
    const unknown = await modern('initialize');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe(-32601);
  });
});

describe('scopes', () => {
  it('a read-only grant lists the read tools alone, and a write tool answers 403 insufficient_scope', async () => {
    const reader = accessFor(world, 'alice', ['board:read']).accessToken;
    const list = await modern('tools/list', {}, { token: reader });
    expect(list.body.result.tools.map((t: { name: string }) => t.name)).toEqual(['list_tiles', 'read_tile_data', 'read_today', 'list_routines']);
    for (const tool of list.body.result.tools) expect(tool.annotations.readOnlyHint, tool.name).toBe(true);
    const write = await modern('tools/call', { name: 'write_tile_data', arguments: { tile: 'todo', data: {}, base: null } }, { token: reader });
    expect(write.status).toBe(403);
    expect(write.body.error.code).toBe('insufficient_scope');
    expect(write.headers.get('www-authenticate')).toBe(`Bearer error="insufficient_scope", resource_metadata="${RESOURCE_METADATA}", scope="board:read board:write"`);
    const ask = await legacy('tools/call', { name: 'ask_assistant', arguments: { message: 'hi' } }, { token: reader });
    expect(ask.status).toBe(403);
    // The assistant alone: its two tools.
    const asker = accessFor(world, 'alice', ['board:assistant']).accessToken;
    expect((await legacy('tools/list', undefined, { token: asker })).body.result.tools.map((t: { name: string }) => t.name)).toEqual(['ask_assistant', 'get_assistant_reply']);
  });

  it('every tool has a title and all four hints', async () => {
    const tools = (await legacy('tools/list')).body.result.tools as { name: string; title: string; description: string; inputSchema: Record<string, unknown>; annotations: Record<string, unknown> }[];
    expect(tools).toHaveLength(12);
    for (const tool of tools) {
      expect(tool.title, tool.name).toMatch(/^\S/);
      expect(tool.annotations.title).toBe(tool.title);
      for (const hint of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) expect(typeof tool.annotations[hint], `${tool.name} ${hint}`).toBe('boolean');
      expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
      expect(tool.description.length).toBeGreaterThan(20);
    }
  });
});

describe('where the endpoint is not', () => {
  it('the widgets\' origin has nothing of it', async () => {
    for (const path of ['/api/mcp', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/api/mcp', '/.well-known/oauth-authorization-server']) {
      for (const method of ['GET', 'POST']) {
        const res = await world.hub.widgetApp.request(`http://localhost:4401${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          ...(method === 'POST' ? { body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) } : {}),
        });
        expect(res.status, `${method} ${path}`).toBe(404);
      }
    }
  });

  it('with MCP off, no endpoint answers: the path is a session\'s, as any path without a route', async () => {
    const off = await createWorld();
    try {
      off.addUser('alice');
      const res = await off.hub.shellApp.request(`${BASE}/api/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) });
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBeNull();
    } finally {
      await off.close();
    }
  });
});
