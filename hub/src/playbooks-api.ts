// The tiles' instructions for the assistant, their playbooks, on the owner's page: read them all, and
// switch one off and on (playbooks.ts). Only the page's own session: never a run's token, a workspace
// token or a connector, and never anybody but the account's owner, who alone is given their text.

import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { Env } from './auth.ts';
import type { HubContext } from './context.ts';
import { isHubNativeBoard } from './hub-board.ts';
import { apiError, bodyMax, readBody } from './http.ts';
import { WIDGET_NAME_PATTERN, type PlaybooksResponse } from './shared/types.ts';

const switchSchema = z.discriminatedUnion(
  'on',
  [z.object({ on: z.literal(false) }), z.object({ on: z.literal(true), sha: z.string().regex(/^[0-9a-f]{64}$/, { error: 'sha is the SHA-256 of the instructions shown' }) })],
  { error: 'expected { "on": false } or { "on": true, "sha": "<the SHA-256 of the instructions shown>" }' },
);

export function registerPlaybookRoutes(app: Hono<Env>, ctx: HubContext): void {
  const server = ctx.server;
  if (!server) return;
  /** The page's session, or the answer that refuses everything else. */
  const pageOnly = (c: Context<Env>): Response | null =>
    c.get('auth') === 'session' ? null : apiError(c, 403, 'token_not_allowed', "the instructions for the assistant are the person's, on the page");

  app.get('/api/playbooks', async (c) => {
    const refused = pageOnly(c);
    if (refused) return refused;
    const user = c.get('user');
    // A board on the hub has no assistant, and so no instructions for one.
    const draft = isHubNativeBoard(server, user) ? null : (await server.snapshots.get(user, 'draft'))?.snapshot;
    const body: PlaybooksResponse = { playbooks: draft ? server.playbooks.list(user, draft) : [] };
    return c.json(body);
  });

  app.put('/api/playbooks/:widget', bodyMax(1024, 'the body is too large'), async (c) => {
    const refused = pageOnly(c);
    if (refused) return refused;
    const widget = c.req.param('widget') ?? '';
    if (!WIDGET_NAME_PATTERN.test(widget)) return apiError(c, 400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
    const body = await readBody(c, switchSchema);
    if (body instanceof Response) return body;
    const user = c.get('user');
    if (isHubNativeBoard(server, user)) return apiError(c, 404, 'no_playbook', 'a board on the hub has no assistant, and no instructions for one');
    // Off is kept at once, and from then on the assistant starts no run until the workspace has done
    // it: a sleeping workspace is woken, and one that is not reached gets it as soon as its runner is
    // back. On waits for the workspace, which is woken for it.
    if (body.on) await server.sleep.awake(user, 'setting');
    const done = body.on ? await server.playbooks.switchOn(user, widget, body.sha) : await server.playbooks.switchOff(user, widget);
    if (!done.ok) return apiError(c, done.status, done.code, done.message);
    if (!body.on && done.info.pending && done.trigger === null) void server.sleep.awake(user, 'setting');
    return c.json({ playbook: done.info, trigger: done.trigger }, done.info.pending ? 202 : 200);
  });
}
