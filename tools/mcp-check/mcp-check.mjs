#!/usr/bin/env node
// Apps with access checked from end to end against a real hub process, without a browser and
// without a real vendor: what an app's server and a person's browser would send, in the order they
// send it. Starts its own hub in server mode with MCP=on, on free ports of this machine and a
// data folder of its own, which it removes at the end; no other hub, file or setting is touched.
//
//   node tools/mcp-check/mcp-check.mjs        (from anywhere; the Node the hub needs)
//
// The steps of the plan's verification (section 7, item 6), one line each (`ok` or `FAIL`):
//
//  1. the hub starts (MODE=server MCP=on PUBLIC_ORIGIN=http://localhost:<port>, MCP_REDIRECT_HOSTS
//     the default and Google's relay host with the path of one project, as an owner adds it for
//     Gemini), with an environment of its own: nothing of the caller's environment but PATH and HOME
//     reaches it;
//  2. an invite (hub:admin invite), its acceptance with a password, and a sign-in (the session cookie);
//  3. a workspace token (hub:admin workspace-token), and a board of one tile, published and draft,
//     with some data;
//  4. POST /api/mcp without a token answers 401 and names the resource document;
//  5. both documents, their issuer and endpoints;
//  6. registration of an app without a secret, returning to Claude's address;
//  7. the consent page's look at the request with the session, the person's decision (allow, the
//     password, the board's Origin) whose `back` carries code, state and iss, and the token endpoint
//     with the code and its verifier;
//  8. MCP, legacy: initialize and tools/list;
//  9. MCP, modern: server/discover, and tools/call of list_tiles, read_tile_data, write_tile_data on
//     the base just read, read_tile_data again, read_today;
// 10. two refreshes, each rotating; after the grace of 60 seconds (this check waits for it) the first
//     refresh token again is refused and ends the grant, the newest refresh and access tokens are
//     dead, and the hub logs `oauth.reuse grant=…`;
// 11. a fresh grant, its revocation, POST /api/mcp with its access token answering 401, and Settings
//     listing no app;
// 12. Gemini: a registration returning to another project on Google's relay host is refused, one
//     returning to the listed project gets a secret; the consent, the token endpoint with
//     client_secret_post, a refresh that keeps the refresh token, its revocation and 401 after it.
//
// Exit code 0 when every step holds; 1 at the first that does not, after the hub's last lines of
// output; 2 when the hub does not start.

import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const NODE_FLAGS = ['--disable-warning=ExperimentalWarning'];
const MODERN = '2026-07-28';
const LEGACY = '2025-06-18';
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
/** Gemini's return address: Google's relay host, with the path of the project the owner listed. */
const GEMINI_REDIRECT = 'https://oauth-redirect.googleusercontent.com/r/mcp-check-project';
const REDIRECT_HOSTS = 'claude.ai,claude.com,chatgpt.com,oauth-redirect.googleusercontent.com/r/mcp-check-project';
const PASSWORD = 'a password made up for this check';
const HANDLE = 'checker';
/** The store's grace for a rotating refresh token (oauth-store.ts, REFRESH_GRACE_MS), and a margin. */
const GRACE_MS = 60_000 + 2_000;

/** A free TCP port of this machine. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

class Mismatch extends Error {}

let step = 0;
/** One step: its line, and the first mismatch ends the check. */
async function run(title, body) {
  step += 1;
  try {
    const said = await body();
    console.log(`ok   ${String(step).padStart(2)} ${title}${said ? `: ${said}` : ''}`);
  } catch (error) {
    console.log(`FAIL ${String(step).padStart(2)} ${title}: ${error instanceof Mismatch ? error.message : error?.stack ?? error}`);
    throw new Mismatch('stopped');
  }
}

function expect(condition, message) {
  if (!condition) throw new Mismatch(message);
}

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier, 'ascii').digest('base64url') };
};

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-check-'));
  const port = await freePort();
  const widgetPort = await freePort();
  const origin = `http://localhost:${port}`;
  const env = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? os.homedir(), MODE: 'server', MCP: 'on', MCP_REDIRECT_HOSTS: REDIRECT_HOSTS, DATA_DIR: dataDir, PORT: String(port), WIDGET_PORT: String(widgetPort), PUBLIC_ORIGIN: origin };
  const output = [];
  const hub = spawn(process.execPath, [...NODE_FLAGS, path.join(ROOT, 'hub/src/main.ts')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [hub.stdout, hub.stderr]) stream.on('data', (chunk) => output.push(...String(chunk).split('\n').filter(Boolean)));
  let exited = false;
  hub.on('exit', () => {
    exited = true;
  });

  const stop = async () => {
    if (!exited) {
      const gone = new Promise((resolve) => hub.once('exit', resolve));
      hub.kill('SIGTERM');
      await Promise.race([gone, new Promise((resolve) => setTimeout(resolve, 5_000))]);
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  };

  /** A command of hub:admin on the check's data folder; its standard output. */
  const admin = (...args) => {
    const done = spawnSync(process.execPath, [...NODE_FLAGS, path.join(ROOT, 'hub/src/admin.ts'), ...args], { cwd: ROOT, env, encoding: 'utf8' });
    expect(done.status === 0, `hub:admin ${args[0]} exited ${done.status}: ${done.stderr.trim()}`);
    return done.stdout.trim();
  };

  let cookie = '';
  /** A request; `browser` adds the session cookie and the board's Origin, as the page sends them. */
  const call = async (method, pathOrUrl, { json, form, headers = {}, browser = false, token } = {}) => {
    const sent = { ...headers };
    if (json !== undefined) sent['content-type'] = 'application/json';
    if (form !== undefined) sent['content-type'] = 'application/x-www-form-urlencoded';
    if (browser) {
      if (cookie) sent.cookie = cookie;
      if (method !== 'GET') sent.origin = origin;
    }
    if (token) sent.authorization = `Bearer ${token}`;
    const res = await fetch(pathOrUrl.startsWith('http') ? pathOrUrl : `${origin}${pathOrUrl}`, {
      method,
      headers: sent,
      body: json !== undefined ? JSON.stringify(json) : form !== undefined ? new URLSearchParams(form).toString() : undefined,
      redirect: 'manual',
    });
    const text = await res.text();
    let body = text;
    try {
      body = text === '' ? null : JSON.parse(text);
    } catch {}
    return { status: res.status, headers: res.headers, body, text };
  };
  const mcp = (token, message, headers) => call('POST', '/api/mcp', { json: message, headers, token });
  const legacy = (token, method, params) => mcp(token, { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }, { 'mcp-protocol-version': LEGACY });
  const modern = (token, method, params = {}) =>
    mcp(
      token,
      { jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientCapabilities': {} } } },
      { 'mcp-protocol-version': MODERN, 'mcp-method': method, ...(method === 'tools/call' ? { 'mcp-name': params.name } : {}) },
    );
  /** A tool's result in the modern revision, or the mismatch. */
  const tool = async (token, name, args = {}) => {
    const res = await modern(token, 'tools/call', { name, arguments: args });
    expect(res.status === 200 && res.body?.result, `${name} answered ${res.status} ${res.text.slice(0, 300)}`);
    expect(res.body.result.isError === undefined, `${name} is an error: ${res.body.result.content?.[0]?.text?.slice(0, 300)}`);
    return res.body.result.structuredContent;
  };

  let resourceDoc;
  let serverDoc;
  let clientId;
  /** The whole consent for the registered app, up to the tokens. */
  const grant = async () => {
    const { verifier, challenge } = pkce();
    const state = randomBytes(8).toString('hex');
    const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state, scope: 'board:read board:write offline_access', resource: resourceDoc.resource }).toString();
    const look = await call('GET', `/api/oauth/authorization?${query}`, { browser: true });
    expect(look.status === 200 && look.body?.ok === true, `the look answered ${look.status} ${look.text.slice(0, 300)}`);
    const decided = await call('POST', '/api/oauth/authorization', { browser: true, json: { query, allow: true, scopes: ['board:read', 'board:write'], password: PASSWORD } });
    expect(decided.status === 200 && typeof decided.body?.back === 'string', `the decision answered ${decided.status} ${decided.text.slice(0, 300)}`);
    const back = new URL(decided.body.back);
    expect(`${back.origin}${back.pathname}` === REDIRECT, `back goes to ${back.origin}${back.pathname}`);
    const code = back.searchParams.get('code');
    expect(code?.startsWith('bmc_') && back.searchParams.get('state') === state && back.searchParams.get('iss') === serverDoc.issuer, `back carries ${[...back.searchParams.keys()].join(', ')}`);
    const tokens = await call('POST', serverDoc.token_endpoint, { form: { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: REDIRECT, resource: resourceDoc.resource } });
    expect(tokens.status === 200 && tokens.body?.access_token?.startsWith('bma_') && tokens.body?.refresh_token?.startsWith('bmr_'), `the token endpoint answered ${tokens.status} ${tokens.text.slice(0, 300)}`);
    return { look: look.body, tokens: tokens.body };
  };

  try {
    try {
      await run('the hub starts in server mode with MCP=on', async () => {
        for (let i = 0; i < 150 && !exited; i++) {
          const up = await fetch(`${origin}/.well-known/oauth-authorization-server`).then((r) => r.status, () => 0);
          if (up === 200) return origin;
          await new Promise((r) => setTimeout(r, 200));
        }
        throw new Mismatch(exited ? 'the hub exited' : 'the hub did not answer within 30 seconds');
      });
    } catch {
      for (const line of output.slice(-20)) console.log(`     hub: ${line}`);
      return 2;
    }

    await run('an invite, its acceptance and a sign-in', async () => {
      const link = admin('invite').split('\n').find((l) => l.includes('/invite/'));
      expect(link, 'hub:admin invite printed no link');
      const code = new URL(link).pathname.split('/').pop();
      const accepted = await call('POST', `/api/invites/${code}/accept`, { browser: true, json: { handle: HANDLE, name: 'Check Example', password: PASSWORD, language: 'en' } });
      expect(accepted.status === 201 || accepted.status === 200, `the acceptance answered ${accepted.status} ${accepted.text.slice(0, 300)}`);
      const signedIn = await call('POST', '/api/session', { browser: true, json: { login: HANDLE, password: PASSWORD } });
      expect(signedIn.status === 200, `the sign-in answered ${signedIn.status} ${signedIn.text.slice(0, 300)}`);
      cookie = signedIn.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
      expect(cookie !== '', 'the sign-in set no cookie');
      return HANDLE;
    });

    await run('a workspace token and a board of one tile with data', async () => {
      const token = admin('workspace-token', HANDLE).split('\n').find((l) => /^\S+$/.test(l) && l.length > 20);
      expect(token, 'hub:admin workspace-token printed no token');
      const files = {
        'board.json': JSON.stringify({ version: 1, title: 'Check', pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 3 }] }),
        'widgets/todo/index.html': '<!doctype html><script>\n/* Data: { "items": [{ "title": string, "done": boolean }] } */\n</script><p>todo</p>',
        'widgets/todo/widget.json': JSON.stringify({ version: 1, title: 'Todo', description: 'What to do' }),
      };
      for (const kind of ['published', 'draft']) {
        const put = await call('PUT', `/api/workspace/snapshot/${kind}`, { token, json: { commit: 'abc1234', files } });
        expect(put.status === 200, `the ${kind} snapshot answered ${put.status} ${put.text.slice(0, 300)}`);
      }
      const data = await call('PUT', '/api/data/todo', { browser: true, json: { items: [{ title: 'Milk', done: false }] } });
      expect(data.status === 200, `the data answered ${data.status} ${data.text.slice(0, 300)}`);
      return 'todo';
    });

    let resourceMetadata;
    await run('POST /api/mcp without a token answers 401 with the resource document', async () => {
      const res = await legacy(null, 'initialize', { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: 'mcp-check', version: '1' } });
      expect(res.status === 401, `answered ${res.status}`);
      const header = res.headers.get('www-authenticate') ?? '';
      resourceMetadata = /resource_metadata="([^"]+)"/.exec(header)?.[1];
      expect(resourceMetadata === `${origin}/.well-known/oauth-protected-resource/api/mcp`, `WWW-Authenticate is ${header}`);
      return resourceMetadata;
    });

    await run('both documents, the issuer and the endpoints', async () => {
      const resource = await call('GET', resourceMetadata);
      expect(resource.status === 200 && resource.body?.resource === `${origin}/api/mcp`, `the resource document: ${resource.status} ${resource.text.slice(0, 300)}`);
      resourceDoc = resource.body;
      const issuer = resourceDoc.authorization_servers?.[0];
      expect(issuer === origin, `authorization_servers is ${JSON.stringify(resourceDoc.authorization_servers)}`);
      const server = await call('GET', `${issuer}/.well-known/oauth-authorization-server`);
      expect(server.status === 200 && server.body?.issuer === issuer, `the server document: ${server.status} ${server.text.slice(0, 300)}`);
      serverDoc = server.body;
      for (const [name, at] of [['authorization_endpoint', '/oauth/authorize'], ['token_endpoint', '/api/oauth/token'], ['registration_endpoint', '/api/oauth/register'], ['revocation_endpoint', '/api/oauth/revoke']]) {
        expect(serverDoc[name] === `${origin}${at}`, `${name} is ${serverDoc[name]}`);
      }
      return issuer;
    });

    await run('registration of an app without a secret', async () => {
      const made = await call('POST', serverDoc.registration_endpoint, { json: { client_name: 'mcp-check', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] } });
      expect(made.status === 201 && made.body?.client_id?.startsWith('mc_') && made.body.client_secret === undefined, `answered ${made.status} ${made.text.slice(0, 300)}`);
      clientId = made.body.client_id;
      return clientId;
    });

    let first;
    await run('the consent page\'s look, the decision, and the token endpoint', async () => {
      first = await grant();
      expect(first.look.app?.name === 'mcp-check' && first.look.returnsTo?.host === 'claude.ai', `the look showed ${JSON.stringify(first.look)}`);
      expect(first.tokens.scope === 'board:read board:write offline_access', `scope is ${first.tokens.scope}`);
      return first.tokens.scope;
    });

    await run('MCP: legacy initialize and tools/list', async () => {
      const init = await legacy(first.tokens.access_token, 'initialize', { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: 'mcp-check', version: '1' } });
      expect(init.status === 200 && init.body?.result?.protocolVersion === LEGACY, `initialize answered ${init.status} ${init.text.slice(0, 300)}`);
      const list = await legacy(first.tokens.access_token, 'tools/list');
      const names = list.body?.result?.tools?.map((t) => t.name) ?? [];
      expect(names.includes('read_tile_data') && names.includes('write_tile_data') && !names.includes('ask_assistant'), `tools/list gave ${names.join(', ')}`);
      return `${names.length} tools`;
    });

    await run('MCP: modern server/discover, list_tiles, read, write on its base, read again, read_today', async () => {
      const token = first.tokens.access_token;
      const discover = await modern(token, 'server/discover');
      expect(discover.status === 200 && discover.body?.result?.resultType === 'complete' && discover.body.result.supportedVersions?.includes(MODERN), `server/discover answered ${discover.status} ${discover.text.slice(0, 300)}`);
      const tiles = await tool(token, 'list_tiles');
      expect(tiles.tiles?.some((t) => t.tile === 'todo'), `list_tiles gave ${JSON.stringify(tiles).slice(0, 300)}`);
      const read = await tool(token, 'read_tile_data', { tile: 'todo' });
      expect(read.data?.items?.[0]?.title === 'Milk', `read_tile_data gave ${JSON.stringify(read).slice(0, 300)}`);
      const next = { items: [...read.data.items, { title: 'Bread', done: false }] };
      const written = await tool(token, 'write_tile_data', { tile: 'todo', data: next, base: read.updated_at });
      const again = await tool(token, 'read_tile_data', { tile: 'todo' });
      expect(JSON.stringify(again.data) === JSON.stringify(next) && again.updated_at === written.updated_at, `read back ${JSON.stringify(again).slice(0, 300)}`);
      const today = await tool(token, 'read_today');
      expect(Array.isArray(today.entries), `read_today gave ${JSON.stringify(today).slice(0, 300)}`);
      return 'written and read back';
    });

    await run('two refreshes rotate; the first refresh token again after the grace ends the grant', async () => {
      const refresh = (token) => call('POST', serverDoc.token_endpoint, { form: { grant_type: 'refresh_token', refresh_token: token, client_id: clientId, resource: resourceDoc.resource } });
      const second = await refresh(first.tokens.refresh_token);
      expect(second.status === 200 && second.body.refresh_token !== first.tokens.refresh_token, `the first refresh answered ${second.status} ${second.text.slice(0, 300)}`);
      const third = await refresh(second.body.refresh_token);
      expect(third.status === 200 && third.body.refresh_token !== second.body.refresh_token, `the second refresh answered ${third.status} ${third.text.slice(0, 300)}`);
      expect((await legacy(third.body.access_token, 'ping')).status === 200, 'the newest access token does not work');
      console.log(`     (waiting ${GRACE_MS / 1000} seconds for the grace of a rotating refresh token)`);
      await new Promise((r) => setTimeout(r, GRACE_MS));
      const reuse = await refresh(first.tokens.refresh_token);
      expect(reuse.status === 400 && reuse.body?.error === 'invalid_grant', `the reuse answered ${reuse.status} ${reuse.text.slice(0, 300)}`);
      const after = await refresh(third.body.refresh_token);
      expect(after.status === 400 && after.body?.error === 'invalid_grant', `the newest refresh token after the reuse answered ${after.status}`);
      expect((await legacy(third.body.access_token, 'ping')).status === 401, 'the newest access token still works after the reuse');
      const log = output.find((l) => l.includes('oauth.reuse'));
      expect(log && /oauth\.reuse grant=mg_\S+ via=refresh_token/.test(log), `the hub logged ${log ?? 'no reuse'}`);
      return 'the grant ended';
    });

    await run('a fresh grant, its revocation, and 401 after it', async () => {
      const fresh = await grant();
      expect((await legacy(fresh.tokens.access_token, 'ping')).status === 200, 'the fresh access token does not work');
      const revoked = await call('POST', serverDoc.revocation_endpoint, { form: { token: fresh.tokens.refresh_token, token_type_hint: 'refresh_token', client_id: clientId } });
      expect(revoked.status === 200, `the revocation answered ${revoked.status} ${revoked.text.slice(0, 300)}`);
      const after = await legacy(fresh.tokens.access_token, 'ping');
      expect(after.status === 401 && /error="invalid_token"/.test(after.headers.get('www-authenticate') ?? ''), `after the revocation /api/mcp answered ${after.status}`);
      const grants = await call('GET', '/api/oauth/grants', { browser: true });
      expect(grants.status === 200 && grants.body?.grants?.length === 0, `Settings lists ${JSON.stringify(grants.body).slice(0, 300)}`);
      return '401';
    });

    await run('Gemini: its own project only, a secret, client_secret_post, a refresh that keeps its token, revocation', async () => {
      const foreign = await call('POST', serverDoc.registration_endpoint, { json: { client_name: 'Gemini', redirect_uris: ['https://oauth-redirect.googleusercontent.com/r/someone-elses-project'] } });
      expect(foreign.status === 400 && foreign.body?.error === 'invalid_redirect_uri', `another project's return address answered ${foreign.status} ${foreign.text.slice(0, 300)}`);
      const made = await call('POST', serverDoc.registration_endpoint, { json: { client_name: 'Gemini', redirect_uris: [GEMINI_REDIRECT], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] } });
      expect(made.status === 201 && made.body?.client_secret?.startsWith('bmk_'), `the registration answered ${made.status} ${made.text.slice(0, 300)}`);
      const secret = { client_id: made.body.client_id, client_secret: made.body.client_secret };
      const { verifier, challenge } = pkce();
      const query = new URLSearchParams({ response_type: 'code', client_id: secret.client_id, redirect_uri: GEMINI_REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 'g-state' }).toString();
      const look = await call('GET', `/api/oauth/authorization?${query}`, { browser: true });
      expect(look.status === 200 && look.body?.ok === true && look.body.returnsTo?.host === 'oauth-redirect.googleusercontent.com', `the look answered ${look.status} ${look.text.slice(0, 300)}`);
      const decided = await call('POST', '/api/oauth/authorization', { browser: true, json: { query, allow: true, scopes: ['board:read'], password: PASSWORD } });
      expect(decided.status === 200 && typeof decided.body?.back === 'string', `the decision answered ${decided.status} ${decided.text.slice(0, 300)}`);
      const back = new URL(decided.body.back);
      expect(`${back.origin}${back.pathname}` === GEMINI_REDIRECT && back.searchParams.get('state') === 'g-state', `back goes to ${back.origin}${back.pathname}`);
      const tokens = await call('POST', serverDoc.token_endpoint, { form: { grant_type: 'authorization_code', code: back.searchParams.get('code'), code_verifier: verifier, redirect_uri: GEMINI_REDIRECT, ...secret } });
      expect(tokens.status === 200 && tokens.body?.access_token?.startsWith('bma_'), `the token endpoint answered ${tokens.status} ${tokens.text.slice(0, 300)}`);
      const next = await call('POST', serverDoc.token_endpoint, { form: { grant_type: 'refresh_token', refresh_token: tokens.body.refresh_token, ...secret } });
      expect(next.status === 200 && next.body.refresh_token === tokens.body.refresh_token, `the refresh answered ${next.status} ${next.text.slice(0, 300)}`);
      expect((await legacy(next.body.access_token, 'ping')).status === 200, 'the refreshed access token does not work');
      const revoked = await call('POST', serverDoc.revocation_endpoint, { form: { token: tokens.body.refresh_token, token_type_hint: 'refresh_token', ...secret } });
      expect(revoked.status === 200, `the revocation answered ${revoked.status} ${revoked.text.slice(0, 300)}`);
      expect((await legacy(next.body.access_token, 'ping')).status === 401, 'the access token still works after the revocation');
      return 'revoked';
    });
    console.log('every step holds');
    return 0;
  } catch (error) {
    if (!(error instanceof Mismatch)) console.log(error?.stack ?? error);
    for (const line of output.slice(-20)) console.log(`     hub: ${line}`);
    return 1;
  } finally {
    await stop();
  }
}

process.exitCode = await main();
