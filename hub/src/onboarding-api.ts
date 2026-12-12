// The first visit: where the account's workspace is, which AI the person
// chose, and going on without one. A session's paths (auth.ts: a token gets 403 `token_not_allowed`);
// a session that acts for a page account sees that account's, which has none and is done.

import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Env } from './auth.ts';
import type { HubContext, ServerParts } from './context.ts';
import { apiError } from './http.ts';
import { isOnboardingAgent } from './onboarding.ts';
import { AGENT_LABELS, ONBOARDING_AGENTS, type OnboardingResponse } from './shared/types.ts';
import { isPlainObject } from './validate.ts';

const CHOICE = ONBOARDING_AGENTS.map((agent) => `"${agent}" (${AGENT_LABELS[agent]})`).join(', ');

export function registerOnboardingRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;

  app.get('/api/onboarding', (c) => c.json(server.onboarding.view(c.get('user')) satisfies OnboardingResponse));

  app.put(
    '/api/onboarding',
    bodyLimit({ maxSize: 1024, onError: (c) => apiError(c, 413, 'payload_too_large', 'the body is too large') }),
    async (c) => {
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        return apiError(c, 400, 'invalid_json', 'the body must be JSON');
      }
      const user = c.get('user');
      const keys = isPlainObject(raw) ? Object.keys(raw) : [];
      let change: 'ok' | 'done';
      if (isPlainObject(raw) && keys.length === 1 && keys[0] === 'agent') {
        // Only an agent with a guided sign-in can be chosen here; OpenCode has none.
        if (!isOnboardingAgent(raw.agent)) return apiError(c, 400, 'invalid_agent', `the AI to choose is one of ${CHOICE}`);
        change = server.onboarding.choose(user, raw.agent);
      } else if (isPlainObject(raw) && keys.length === 1 && keys[0] === 'skip' && raw.skip === true) {
        change = server.onboarding.skip(user);
      } else {
        return apiError(c, 400, 'invalid_body', 'the body is { "agent": "<name>" } or { "skip": true }');
      }
      if (change === 'done') return apiError(c, 409, 'onboarding_done', 'the first visit is over already');
      return c.json({ onboarding: server.onboarding.view(user) });
    },
  );
}
