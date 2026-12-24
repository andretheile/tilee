// A server-mode hub with apps with access on (MCP=on, the default return hosts, PUBLIC_ORIGIN on this
// machine), for the tests of the store, the authorization server and the MCP endpoint; and an app's
// access for an account made straight through the store, without the consent page: a client, a code
// and the code's tokens, as the token endpoint would give them.

import { createHash, randomBytes } from 'node:crypto';
import { parseMcpSettings } from '../src/mcp-settings.ts';
import type { OauthStore } from '../src/oauth-store.ts';
import type { AppScope } from '../src/shared/types.ts';
import { BASE, createWorld, type World } from './world.ts';
import { idFor } from './helpers.ts';

/** Where the test apps send a person back. */
export const APP_REDIRECT = 'https://claude.ai/api/mcp/auth_callback';

/** MCP_REDIRECT_HOSTS of a server whose owner added Gemini's return addresses, those of the project `tilee-project`. */
export const WITH_GEMINI = 'claude.ai,claude.com,chatgpt.com,oauth-redirect.googleusercontent.com/r/tilee-project,oauth-redirect.googleusercontent.com/a/tilee-project';

/** createWorld with MCP on, with the default return hosts or `redirectHosts` as MCP_REDIRECT_HOSTS. */
export async function createMcpWorld(options: Parameters<typeof createWorld>[0] = {}, redirectHosts?: string): Promise<World> {
  return createWorld({ ...options, config: { ...options.config, mcp: parseMcpSettings(true, redirectHosts, BASE) } });
}

/** The store of a world made by createMcpWorld. */
export function oauthOf(world: World): OauthStore {
  const store = world.hub.context.server?.oauth;
  if (!store) throw new Error('this world has no apps with access: make it with createMcpWorld');
  return store;
}

/** A PKCE pair: a verifier and its S256 challenge. */
export function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier, 'ascii').digest('base64url') };
}

/**
 * An app's access to `handle`'s board with `scopes`: an app without a secret (rotates, the default)
 * or one with a secret (`rotates: false`), its code and the code's tokens. The account must exist.
 */
export function accessFor(
  world: World,
  handle: string,
  scopes: readonly AppScope[],
  { rotates = true, name = 'Test app' }: { rotates?: boolean; name?: string } = {},
): { accessToken: string; refreshToken: string; grant: string; client: string; secret: string | null } {
  const store = oauthOf(world);
  const registered = store.register({ name, redirectUris: [APP_REDIRECT], authMethod: rotates ? 'none' : 'client_secret_post' });
  if (registered === 'full') throw new Error('the hub has no room for another app');
  const { verifier, challenge } = pkce();
  const code = store.createCode({ client: registered.client, user: idFor(handle), redirectUri: APP_REDIRECT, redirectHost: new URL(APP_REDIRECT).host, challenge, scope: scopes.join(' ') });
  if (code === 'too_many') throw new Error(`${handle} has as many apps as allowed`);
  const redeemed = store.redeemCode(code, { client: registered.client.id, redirectUri: APP_REDIRECT, verifier });
  if (!redeemed.ok) throw new Error(`the code for ${handle} was ${redeemed.reason}`);
  const info = store.access(redeemed.issued.accessToken);
  if (!info) throw new Error(`the access token for ${handle} does not work`);
  return { accessToken: redeemed.issued.accessToken, refreshToken: redeemed.issued.refreshToken, grant: info.grant, client: registered.client.id, secret: registered.secret };
}
