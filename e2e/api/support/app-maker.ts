// The maker of an AI app: its server registers the app and gets its tokens, and it sends people to the board to
// be let in. What the person does there is here too, as the page does it for them.

import { expect } from 'vitest';
import { PASSWORD } from './mail-world.ts';
import { APP_REDIRECT, pkce } from './mcp-world.ts';
import type { Answer, World } from './world.ts';

export interface Issued {
  access_token: string;
  refresh_token: string;
  scope: string;
}

const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

export class AppMaker {
  readonly #world: World;

  constructor(world: World) {
    this.#world = world;
  }

  // --- the app's server ----------------------------------------------------------------------

  document(path: string): Promise<Answer<any>> {
    return this.#world.api('GET', path);
  }

  register(body: unknown, headers: Record<string, string> = {}, from?: string): Promise<Answer<any>> {
    return this.#world.api('POST', '/api/oauth/register', { body, headers, from, noOrigin: true });
  }

  /** An app without a secret; its id. */
  async publicApp(name = 'Test app', redirect = APP_REDIRECT): Promise<string> {
    const made = await this.register({ client_name: name, redirect_uris: [redirect], token_endpoint_auth_method: 'none' });
    expect(made.status, made.text).toBe(201);
    return made.body.client_id;
  }

  /** An app with a secret, which it sends in the form. */
  async secretApp(name = 'Secret app'): Promise<{ client_id: string; client_secret: string }> {
    const { status, body } = await this.register({ client_name: name, redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'client_secret_post' });
    expect(status).toBe(201);
    return { client_id: body.client_id, client_secret: body.client_secret };
  }

  /** A form, as the app's server sends it. */
  form(path: string, params: Record<string, string> | string, headers: Record<string, string> = {}): Promise<Answer<any>> {
    const body = typeof params === 'string' ? params : String(new URLSearchParams(params));
    return this.#world.api('POST', path, { noOrigin: true, headers: { ...FORM, ...headers }, body });
  }

  token(params: Record<string, string> | string, headers?: Record<string, string>): Promise<Answer<any>> {
    return this.form('/api/oauth/token', params, headers);
  }

  refresh(token: string, client: string | Record<string, string>): Promise<Answer<any>> {
    return this.token({ grant_type: 'refresh_token', refresh_token: token, ...(typeof client === 'string' ? { client_id: client } : client) });
  }

  revoke(params: Record<string, string>, headers?: Record<string, string>): Promise<Answer<any>> {
    return this.form('/api/oauth/revoke', params, headers);
  }

  /** Whether a token opens the board. */
  async opens(accessToken: string): Promise<boolean> {
    const { status, text } = await this.#world.api('POST', '/api/mcp', {
      noOrigin: true,
      headers: { authorization: `Bearer ${accessToken}` },
      body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    });
    if (status !== 200 && status !== 401) throw new Error(`${status}: ${text}`);
    return status === 200;
  }

  // --- the person ----------------------------------------------------------------------------

  look(as: string, query: string): Promise<Answer<any>> {
    return this.#world.api('GET', `/api/oauth/authorization?${query}`, { as });
  }

  decide(as: string, body: Record<string, unknown>): Promise<Answer<any>> {
    return this.#world.api('POST', '/api/oauth/authorization', { as, body });
  }

  /** The person looks at what an app asks for, and allows it. The code that the app gets, and what goes with it. */
  async letIn(as: string, clientId: string, extra: Record<string, string> = {}, scopes?: string[]): Promise<{ code: string; code_verifier: string }> {
    const { verifier, challenge } = pkce();
    const query = request(clientId, challenge, extra);
    expect((await this.look(as, query)).body).toMatchObject({ ok: true });
    const decided = await this.decide(as, { query, allow: true, password: PASSWORD, ...(scopes && { scopes }) });
    expect(decided.status, decided.text).toBe(200);
    return { code: paramsOf(decided.body.back).code!, code_verifier: verifier };
  }

  /** The whole way, up to the app's tokens. */
  async access(as: string, client: string | Record<string, string>, extra?: Record<string, string>, scopes?: string[]): Promise<Issued> {
    const app = typeof client === 'string' ? { client_id: client } : client;
    const redeemed = await this.token({ grant_type: 'authorization_code', ...(await this.letIn(as, app.client_id!, extra, scopes)), ...app });
    expect(redeemed.status, redeemed.text).toBe(200);
    return redeemed.body;
  }

  /** What the person's settings list. */
  async grants(as: string): Promise<{ id: string; app: string; scopes: string[] }[]> {
    return (await this.#world.api('GET', '/api/oauth/grants', { as })).body.grants;
  }
}

/** What an app asks for, as the address has it with which it sends the person's browser to the board. */
export function request(clientId: string, challenge = pkce().challenge, extra: Record<string, string> = {}): string {
  return String(new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: APP_REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 'st-1', ...extra }));
}

/** What an address says with which the person goes back to the app. */
export function paramsOf(back: string): Record<string, string> {
  return Object.fromEntries(new URL(back).searchParams);
}
