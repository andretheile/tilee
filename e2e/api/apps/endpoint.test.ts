// Where an app calls the board, POST /api/mcp: who gets there and how others are refused, the message, both
// ages of the protocol with their headers and errors, and which tools an app sees. The apps here have their
// requests sent from a server: without an Origin and without a cookie.

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { AppMaker } from '../support/app-maker.ts';
import { publish } from '../support/board.ts';
import { accessFor, createMcpWorld, EARLIER, META, VERSION } from '../support/mcp-world.ts';
import type { AppScope } from '../support/types.ts';
import { PASSWORD } from '../support/mail-world.ts';
import { closeWorlds, type Answer, type RequestInit, type World } from '../support/world.ts';

const ALL: AppScope[] = ['board:read', 'board:write', 'board:assistant'];
const TOOLS: { name: string; annotations: Record<string, unknown> }[] = JSON.parse(readFileSync(new URL('tools.json', import.meta.url), 'utf8'));
const READING = ['list_tiles', 'read_tile_data', 'read_today', 'list_routines'];

let world: World;
let token: string;

beforeEach(async () => {
  world = await createMcpWorld({ env: { APP_NAME: 'Our board' } });
  await world.addUser('ann', 'Ann', { password: PASSWORD });
  token = (await accessFor(world, 'ann', ALL)).accessToken;
});
afterEach(closeWorlds);

const PING = { jsonrpc: '2.0', id: 1, method: 'ping' };

function send(body: unknown = PING, { headers, ...init }: RequestInit = {}, method = 'POST', path = '/api/mcp'): Promise<Answer<any>> {
  return world.api(method, path, { noOrigin: true, headers: { authorization: `Bearer ${token}`, ...headers }, ...(method !== 'GET' && { body }), ...init });
}

/** As an app of an earlier version; `id` null wants no answer. */
function earlier(method: string, params?: object, { id = 1, headers = { 'mcp-protocol-version': '2025-06-18' } }: { id?: number | string | null; headers?: Record<string, string> } = {}): Promise<Answer<any>> {
  return send({ jsonrpc: '2.0', ...(id !== null && { id }), method, params }, { headers });
}

/** As an app of the present version, whose headers say what the message says. */
function present(method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}, meta: object = META): Promise<Answer<any>> {
  const named = { 'mcp-protocol-version': VERSION, 'mcp-method': method, ...(typeof params.name === 'string' && { 'mcp-name': params.name }) };
  return send({ jsonrpc: '2.0', id: 7, method, params: { ...params, _meta: meta } }, { headers: { ...named, ...headers } });
}

/** The tools of an answer as the file has them, where the values that a field may have are in order. */
const listed = ({ body }: Answer<any>) => JSON.parse(JSON.stringify(body.result), (key, value) => (key === 'enum' ? value.toSorted() : value));
const failed = ({ status, body }: Answer<any>) => [status, body.error?.code];
const names = ({ body }: Answer<any>) => body.result.tools.map((tool: { name: string }) => tool.name);

test('whoever comes without a token that works learns where to get one', async () => {
  const where = `resource_metadata="${world.origin}/.well-known/oauth-protected-resource/api/mcp", scope="board:read board:write board:assistant"`;
  const none = await world.api('POST', '/api/mcp', { noOrigin: true, body: PING });
  expect([...failed(none), none.headers.get('www-authenticate'), none.headers.get('cache-control')]).toEqual([401, 'token_required', `Bearer ${where}`, 'no-store']);
  for (const authorization of ['Bearer bma_nothing', 'Bearer garbage', 'Basic YTpi']) {
    const refused = await send(PING, { headers: { authorization } });
    expect([...failed(refused), refused.headers.get('www-authenticate')], authorization).toEqual([401, 'invalid_token', `Bearer error="invalid_token", ${where}`]);
  }
  expect(failed(await world.api('POST', '/api/mcp', { as: 'ann', body: PING }))).toEqual([401, 'token_required']);
  expect(failed(await world.api('POST', '/api/mcp', { token: 'ann', noOrigin: true, body: PING }))).toEqual([403, 'token_not_allowed']);

  const maker = new AppMaker(world);
  const other = await accessFor(world, 'ann', ALL, { name: 'Another app' });
  expect((await send(PING, { headers: { authorization: `bearer ${other.accessToken}` } })).status).toBe(200);
  await maker.revoke({ token: other.accessToken, client_id: other.client });
  expect((await send(PING, { headers: { authorization: `Bearer ${other.accessToken}` } })).status).toBe(401);
});

test('it is only at its one address, for POST and JSON, and for no other site', async () => {
  expect(failed(await send(PING, { headers: { origin: 'https://evil.example' } }))).toEqual([403, 'forbidden_origin']);
  expect((await send(PING, { headers: { origin: world.origin } })).status).toBe(200);
  expect((await send(PING, {}, 'POST', `http://127.0.0.1:${new URL(world.origin).port}/api/mcp`)).status).toBe(404);
  for (const bearer of [`Bearer ${token}`, 'Bearer bma_nothing']) {
    for (const method of ['POST', 'GET']) {
      const refused = await send(PING, { headers: { authorization: bearer } }, method, '/api/mcp/');
      expect([refused.status, refused.body.error, refused.headers.get('www-authenticate')]).toEqual([404, { code: 'not_found', message: `the MCP endpoint is ${world.origin}/api/mcp, without "/" at its end` }, null]);
    }
  }
  for (const method of ['GET', 'DELETE', 'PUT']) {
    const refused = await send(PING, {}, method);
    expect([refused.status, refused.headers.get('allow')], method).toEqual([405, 'POST']);
    expect((await world.api(method, '/api/mcp', { noOrigin: true })).status, method).toBe(401);
  }
  expect((await send(PING, { headers: { 'content-type': 'text/plain' } })).status).toBe(415);
  expect((await send(PING, { headers: { 'content-type': 'application/json; charset=utf-8' } })).status).toBe(200);
  expect((await send({ ...PING, more: 'a'.repeat(1_300_000) })).status).toBe(200);
  expect((await send({ ...PING, more: 'a'.repeat(1_400_000) })).status).toBe(413);
});

test("the tiles' address has nothing of it", async () => {
  for (const path of ['/api/mcp', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/api/mcp', '/.well-known/oauth-authorization-server']) {
    for (const method of ['GET', 'POST']) {
      const answer = await world.widget(path, { headers: { authorization: `Bearer ${token}` }, ...(method === 'POST' && { body: PING }) }, method);
      expect(answer.status, `${method} ${path}`).toBe(404);
    }
  }
});

test("an app's token opens nothing beside it", async () => {
  await publish(world, 'ann');
  for (const [method, path] of [['GET', '/api/data/todo'], ['PUT', '/api/data/todo'], ['GET', '/api/workspace/shares'], ['GET', '/api/me'], ['GET', '/api/board'], ['GET', '/api/events'], ['GET', '/api/workspace/triggers']] as const) {
    const refused = await world.api(method, path, { token, noOrigin: true, ...(method === 'PUT' && { body: {} }) });
    expect(failed(refused), `${method} ${path}`).toEqual([403, 'token_not_allowed']);
  }
});

test('a message is one of JSON-RPC', async () => {
  const wrong: [string, number][] = [
    ['{nope', -32700],
    [JSON.stringify([PING]), -32600],
    ['"ping"', -32600],
    ['{"id":1,"method":"ping"}', -32600],
    ['{"jsonrpc":"2.0","id":1}', -32600],
    ['{"jsonrpc":"2.0","id":{"x":1},"method":"ping"}', -32600],
    ['{"jsonrpc":"2.0","id":null,"method":"ping"}', -32600],
  ];
  for (const [body, code] of wrong) expect(await send(body).then(({ status, body }) => [status, body]), body).toEqual([400, { jsonrpc: '2.0', id: null, error: { code, message: expect.any(String) } }]);
  expect((await send('{"jsonrpc":"2.0","id":"a","method":"tools/list","params":[1]}')).body).toEqual({ jsonrpc: '2.0', id: 'a', error: { code: -32602, message: expect.any(String) } });
  expect((await send('{"jsonrpc":"2.0","id":"a","method":"ping"}')).body).toEqual({ jsonrpc: '2.0', id: 'a', result: {} });
});

test('an app calls 120 times a minute, and others as often beside it', async () => {
  await world.setClock('2026-07-01T10:00:00Z');
  const fresh = (await accessFor(world, 'ann', ALL, { name: 'Busy app' })).accessToken;
  const headers = { authorization: `Bearer ${fresh}` };
  for (let calls = 0; calls < 120; calls++) expect((await send(PING, { headers })).status).toBe(200);
  const over = await send(PING, { headers });
  expect([over.status, Number(over.headers.get('retry-after')) > 0]).toEqual([429, true]);
  expect((await send()).status).toBe(200);
  await world.pass(60_000);
  expect((await send(PING, { headers })).status).toBe(200);
});

test('an app of an earlier version begins with initialize, and no session is made', async () => {
  const instructions = expect.stringMatching(/^Tilee is the person's board of tiles .* read its answer with get_assistant_reply\.$/);
  const answers = async (protocolVersion: string) => {
    const answer = await earlier('initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'claude-ai', version: '1' } }, { headers: {} });
    expect([answer.status, answer.headers.get('mcp-session-id')]).toEqual([200, null]);
    expect(answer.body).toEqual({ jsonrpc: '2.0', id: 1, result: { protocolVersion: expect.any(String), capabilities: { tools: {} }, serverInfo: { name: 'tilee', title: 'Our board', version: '1.0.0' }, instructions } });
    return answer.body.result.protocolVersion;
  };
  for (const version of EARLIER) expect(await answers(version)).toBe(version);
  for (const unknown of ['2024-11-05', VERSION]) expect(await answers(unknown)).toBe(EARLIER[0]);

  const told = await earlier('notifications/initialized', undefined, { id: null });
  expect([told.status, told.text]).toEqual([202, '']);
  expect((await earlier('ping', undefined, { headers: { 'mcp-session-id': 'abc' } })).body.result).toEqual({});
  expect(failed(await earlier('resources/list'))).toEqual([200, -32601]);
  expect(failed(await earlier('server/discover'))).toEqual([200, -32601]);
  expect((await earlier('ping', {}, { headers: { 'mcp-protocol-version': '2024-01-01' } })).body.error).toMatchObject({ code: -32602, data: { supported: [VERSION, ...EARLIER], requested: '2024-01-01' } });
  expect(failed(await earlier('tools/list', {}, { headers: { 'mcp-protocol-version': VERSION } }))).toEqual([400, -32602]);
});

test('an app of the present version asks what the server is, and may keep the answer', async () => {
  const about = { resultType: 'complete', _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'tilee', title: 'Our board', version: '1.0.0' } } };
  const { instructions } = (await earlier('initialize', { protocolVersion: '2025-06-18' })).body.result;
  expect((await present('server/discover')).body).toEqual({
    jsonrpc: '2.0',
    id: 7,
    result: { supportedVersions: [VERSION], capabilities: { tools: {} }, instructions, ttlMs: 3_600_000, cacheScope: 'public', ...about },
  });
  expect(listed(await present('tools/list'))).toEqual({ tools: TOOLS, ttlMs: 300_000, cacheScope: 'private', ...about });
  for (const method of ['initialize', 'ping', 'resources/list']) expect(failed(await present(method)), method).toEqual([404, -32601]);
});

test('its headers say what the message says, and which version it is of', async () => {
  for (const [name, value] of [['mcp-protocol-version', ''], ['mcp-protocol-version', '2025-11-25'], ['mcp-method', 'tools/call'], ['mcp-method', '']] as const) {
    expect(failed(await present('tools/list', {}, { [name]: value })), `${name}: ${value}`).toEqual([400, -32020]);
  }
  await publish(world, 'ann');
  const read = { name: 'read_tile_data', arguments: { tile: 'todo' } };
  expect(failed(await present('tools/call', read, { 'mcp-name': 'list_tiles' }))).toEqual([400, -32020]);
  expect(failed(await present('tools/call', {}))).toEqual([200, -32602]);
  for (const name of ['read_tile_data', `=?base64?${Buffer.from('read_tile_data').toString('base64')}?=`]) {
    const { result } = (await present('tools/call', read, { 'mcp-name': name })).body;
    expect(result).toMatchObject({ resultType: 'complete', structuredContent: { tile: 'todo' }, _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'tilee' } } });
  }
  const later = await present('tools/list', {}, { 'mcp-protocol-version': '2027-01-01' }, { ...META, 'io.modelcontextprotocol/protocolVersion': '2027-01-01' });
  expect([later.status, later.body.error]).toEqual([400, { code: -32022, message: expect.any(String), data: { supported: [VERSION, ...EARLIER], requested: '2027-01-01' } }]);
  expect(failed(await present('tools/list', {}, {}, { 'io.modelcontextprotocol/protocolVersion': VERSION }))).toEqual([400, -32602]);
});

test('an app sees and calls the tools that the person allowed it', async () => {
  await publish(world, 'ann');
  expect(listed(await earlier('tools/list'))).toEqual({ tools: TOOLS });
  const read = await earlier('tools/call', { name: 'read_tile_data', arguments: { tile: 'todo' } });
  expect([read.status, Object.keys(read.body.result)]).toEqual([200, ['content', 'structuredContent']]);
  for (const name of ['rm_rf', undefined]) expect(failed(await earlier('tools/call', { name, arguments: {} }))).toEqual([200, -32602]);

  const only = async (...scopes: AppScope[]) => {
    const headers = { authorization: `Bearer ${(await accessFor(world, 'ann', scopes, { name: scopes.join() })).accessToken}`, 'mcp-protocol-version': '2025-06-18' };
    return (method: string, params?: object) => earlier(method, params, { headers });
  };
  const reader = await only('board:read');
  expect(names(await reader('tools/list'))).toEqual(READING);
  expect(TOOLS.filter((tool) => tool.annotations.readOnlyHint).map((tool) => tool.name)).toEqual([...READING, 'get_assistant_reply']);
  const refused = await reader('tools/call', { name: 'write_tile_data', arguments: { tile: 'todo', data: {}, base: null } });
  expect([...failed(refused), refused.headers.get('www-authenticate')]).toEqual([
    403,
    'insufficient_scope',
    `Bearer error="insufficient_scope", resource_metadata="${world.origin}/.well-known/oauth-protected-resource/api/mcp", scope="board:read board:write"`,
  ]);
  expect(failed(await reader('tools/call', { name: 'change_tile_data', arguments: { tile: 'todo', changes: [{ op: 'add', path: '', value: {} }], base: null } }))).toEqual([403, 'insufficient_scope']);
  expect(failed(await reader('tools/call', { name: 'ask_assistant', arguments: { message: 'hi' } }))).toEqual([403, 'insufficient_scope']);
  expect(names(await (await only('board:read', 'board:assistant'))('tools/list'))).toEqual([...READING, 'ask_assistant', 'get_assistant_reply']);
  expect(names(await (await only('board:read', 'board:write'))('tools/list'))).toEqual(TOOLS.map((tool) => tool.name).slice(0, -2));
});
