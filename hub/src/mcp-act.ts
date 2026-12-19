// How a tool of the MCP endpoint (mcp-tools.ts) reaches the board's own routes: as an internal call
// through the shell's app, `app.fetch(request, actEnv(act))`, which goes through every check a
// request from outside goes through (the host, the token guards, the sign-in check, the route's own
// body, limits and rights). What the call acts for rides in the request's `env` under a Symbol of
// this module, which nothing that comes over the network can set: a request from outside has the
// server's own `env` (its socket) and never carries it. auth.ts reads it with actOf, as the auth kind
// `mcp`, before it looks at any header; the call carries no token, cookie or Origin of its own.
//
// Nothing is kept here: the act is the call's, and goes with it.

import type { AppScope } from './shared/types.ts';

/** What an internal call of an app acts for: whose board, which grant of which app, with which scopes. */
export interface McpAct {
  user: string;
  grant: string;
  client: string;
  scopes: readonly AppScope[];
  /** Whether the grant and the token the call came with still hold, asked again at the moment of a write. */
  still: () => boolean;
}

/** The key of the act in a call's `env`; only this module holds it. */
const ACT = Symbol('tilee.mcp-act');

/** The `env` of an internal call that acts for `act`. */
export function actEnv(act: McpAct): object {
  return { [ACT]: act };
}

/** The act of an internal call, or null for every other request. */
export function actOf(env: unknown): McpAct | null {
  if (typeof env !== 'object' || env === null || !Object.hasOwn(env, ACT)) return null;
  const act = (env as Record<symbol, unknown>)[ACT] as McpAct | undefined;
  return act && typeof act.user === 'string' && act.user !== '' && typeof act.still === 'function' ? act : null;
}
