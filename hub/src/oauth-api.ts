// The hub as the authorization server of its own MCP endpoint (apps with access): the two metadata
// documents, registration, the token and revocation endpoints (registerOauthIntake, before the
// sign-in check), and the consent page's and Settings' routes (registerOauthRoutes, with a session).
// None of it exists unless MCP is on, in server mode.
//
// This file holds the contract; its routes follow in their own change. Until then both register
// nothing.

import type { Hono } from 'hono';
import type { Env } from './auth.ts';
import type { HubContext } from './context.ts';

/** The well-known documents, registration, the token and revocation endpoints. */
export function registerOauthIntake(_app: Hono<Env>, _ctx: HubContext): void {}

/** The authorization the consent page shows and decides, and the grants of Settings. */
export function registerOauthRoutes(_app: Hono<Env>, _ctx: HubContext): void {}
