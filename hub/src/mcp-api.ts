// The hub's MCP endpoint, POST /api/mcp, for the apps a person let in (apps with access): stateless,
// JSON only, for the current revision of the protocol and the three before it. It exists only while
// MCP is on, in server mode.
//
// This file holds the contract; the endpoint follows in its own change. Until then it registers
// nothing.

import type { Hono } from 'hono';
import type { Env } from './auth.ts';
import type { HubContext } from './context.ts';

/** POST /api/mcp, before the sign-in check: it is judged by an app's access token alone. */
export function registerMcpIntake(_app: Hono<Env>, _ctx: HubContext): void {}
