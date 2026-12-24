// A server on which people let an AI app of their own use their board (MCP=on), such an app's access as
// the app and the person make it, and what the app then asks for.

import { createHash, randomBytes } from 'node:crypto';
import { PASSWORD } from './mail-world.ts';
import type { AppScope } from './types.ts';
import { createWorld, type World, type WorldOptions } from './world.ts';

/** Where the test apps send a person back. */
export const APP_REDIRECT = 'https://claude.ai/api/mcp/auth_callback';

/** With the default addresses that apps may send a person back to, or these (MCP_REDIRECT_HOSTS). */
export function createMcpWorld({ env, ...options }: WorldOptions = {}, redirectHosts?: string): Promise<World> {
  return createWorld({ ...options, env: { MCP: 'on', MCP_REDIRECT_HOSTS: redirectHosts, ...env } });
}

/** A PKCE pair: a verifier and its S256 challenge. */
export function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier, 'ascii').digest('base64url') };
}

export interface AppAccess {
  accessToken: string;
  refreshToken: string;
  grant: string;
  client: string;
  secret: string | null;
}

/**
 * An app registers, and `handle`, whose password is PASSWORD, lets it use the board with these rights.
 * An app without a secret (the default) gets a new pair of tokens at every refresh.
 */
export async function accessFor(world: World, handle: string, scopes: readonly AppScope[], { secret = false, name = 'Test app' } = {}): Promise<AppAccess> {
  const registered = done(
    await world.api('POST', '/api/oauth/register', { noOrigin: true, body: { client_name: name, redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: secret ? 'client_secret_post' : 'none' } }),
  );
  const { verifier, challenge } = pkce();
  const asks = new URLSearchParams({ response_type: 'code', client_id: registered.client_id, redirect_uri: APP_REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', scope: [...scopes, 'offline_access'].join(' ') });
  const { back } = done(await world.api('POST', '/api/oauth/authorization', { as: handle, body: { query: String(asks), allow: true, scopes, password: PASSWORD } }));
  const redeems = new URLSearchParams({ grant_type: 'authorization_code', code: new URL(back).searchParams.get('code')!, code_verifier: verifier, client_id: registered.client_id, redirect_uri: APP_REDIRECT });
  if (secret) redeems.set('client_secret', registered.client_secret);
  const tokens = done(await world.api('POST', '/api/oauth/token', { noOrigin: true, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: String(redeems) }));
  const { grants } = done(await world.api('GET', '/api/oauth/grants', { as: handle }));
  return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token, grant: grants.at(-1).id, client: registered.client_id, secret: registered.client_secret ?? null };
}

function done({ status, body, text }: { status: number; body: any; text: string }): any {
  if (status !== 200 && status !== 201) throw new Error(`${status}: ${text}`);
  return body;
}

const PROTOCOL = '2026-07-28';

/** The app calls a tool of the server. */
export async function callTool(world: World, accessToken: string, name: string, args: Record<string, unknown> = {}): Promise<{ isError?: true; structuredContent: any }> {
  const answer = await world.api('POST', '/api/mcp', {
    noOrigin: true,
    headers: { authorization: `Bearer ${accessToken}`, 'mcp-protocol-version': PROTOCOL, 'mcp-method': 'tools/call', 'mcp-name': name },
    body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, _meta: { 'io.modelcontextprotocol/protocolVersion': PROTOCOL, 'io.modelcontextprotocol/clientCapabilities': {} } } },
  });
  return done(answer).result;
}
