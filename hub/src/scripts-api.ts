// The person's own scripts on the page, without an AI (rules/tile-script.ts):
//
//   POST /api/scripts            { script }: a new tile of it on the board: 202 { trigger }
//   GET  /api/scripts/:widget    the script of a tile as it is now, to change it: { script, base }
//   PUT  /api/scripts/:widget    { script, base }: this one in its place, while it is still `base`: 202 { trigger }
//
// A script is in the person's workspace and nowhere else. The hub checks what the page sent, hands it on
// and keeps nothing of it, neither in its database nor in a log. The runner writes it and answers with
// the tile's name, which the page hears as the `trigger` event of the id given here; what the script
// printed comes with the status of its runs, as every refresh script's does (workspace-api.ts).
//
// Only the person writes one, on the page: no token of a run, a workspace or an app. A script runs with
// what the board's other scripts have, so whoever may not have the builder change their board
// (builder-switch.ts) writes none either.

import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { readTileScript, SCRIPT_CODE_MAX, SCRIPT_TITLE_MAX, type ScriptFault, type ShownScript, type TileScript } from '@tilee/rules/tile-script';
import type { Env } from './auth.ts';
import { workspaceStatus, type HubContext } from './context.ts';
import { apiError, bodyMax, readBody, workspaceOffline } from './http.ts';
import { RateLimiter } from './limiter.ts';
import { WIDGET_NAME_PATTERN, type ScriptWrittenResponse } from './shared/types.ts';

const writeSchema = z.strictObject({ script: z.unknown() }, { error: 'expected { "script" } and nothing else' });
const changeSchema = z.strictObject(
  { script: z.unknown(), base: z.string().regex(/^[0-9a-f]{64}$/, { error: 'base is the one that came with the script' }) },
  { error: 'expected { "script", "base" } and nothing else' },
);

/** What is wrong with a script, for a developer; the page has its own sentence for each code. */
const FAULTS: Record<ScriptFault, string> = {
  title: `title has 1 to ${SCRIPT_TITLE_MAX} characters`,
  language: 'language is "python", "javascript" or "shell"',
  code: 'code is the text of the script',
  code_long: `code has at most ${SCRIPT_CODE_MAX} characters`,
  every: 'every is a number followed by m, h or d, such as "1h"',
  secrets: 'secrets are names of secrets: capital letters, digits and underscores',
};

/** Asked for or written so many times a minute by one account. */
const PER_MINUTE = 30;

export function registerScriptRoutes(app: Hono<Env>, ctx: HubContext): void {
  const server = ctx.server;
  if (!server) return;
  const limiter = new RateLimiter(PER_MINUTE, 60_000, Date.now, 10_000, 'forget');
  // JSON writes some characters of a script as six.
  const body = bodyMax(SCRIPT_CODE_MAX * 6 + 8 * 1024, 'the script is too long');

  /** The answer that refuses the request, or null once the person's workspace is there and knows scripts. */
  const refusedFor = async (c: Context<Env>): Promise<Response | null> => {
    if (c.get('auth') !== 'session') return apiError(c, 403, 'token_not_allowed', 'only the person, on the page, writes scripts');
    if (!server.accounts.hasBuilder(c.get('actor') || c.get('user'))) return apiError(c, 403, 'builder_off', 'an administrator of this server switched changes of the board by scripts and the builder off for this account');
    const user = c.get('user');
    if (!limiter.take(user)) {
      c.header('Retry-After', String(Math.max(1, Math.ceil(limiter.retryAfterMs(user) / 1000))));
      return apiError(c, 429, 'too_many_requests', 'asked often just now; try again in a minute');
    }
    await server.sleep.awake(user, 'edit');
    if (!workspaceStatus(server, user).online) return workspaceOffline(c, 'your workspace is offline; scripts are kept and run there');
    return server.triggers.knows(user, 'scripts') ? null : apiError(c, 409, 'runner_before_scripts', 'your workspace runs a version from before scripts of your own; it needs an update');
  };

  const scriptIn = (c: Context<Env>, sent: unknown): TileScript | Response => {
    const read = readTileScript(sent);
    return 'script' in read ? read.script : apiError(c, 400, `script_${read.fault}`, FAULTS[read.fault]);
  };

  const invalidName = (c: Context<Env>) => apiError(c, 400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');

  const written = (c: Context<Env>, trigger: { id: string } | null): Response => (trigger ? c.json({ trigger: trigger.id } satisfies ScriptWrittenResponse, 202) : workspaceOffline(c));

  app.post('/api/scripts', body, async (c) => {
    const refused = await refusedFor(c);
    if (refused) return refused;
    const sent = await readBody(c, writeSchema);
    if (sent instanceof Response) return sent;
    const script = scriptIn(c, sent.script);
    if (script instanceof Response) return script;
    const user = c.get('user');
    return written(c, server.triggers.send(user, { type: 'script-write', script, avoid: await ctx.store.widgetsWithData(user) }));
  });

  app.put('/api/scripts/:widget', body, async (c) => {
    const widget = c.req.param('widget');
    if (!WIDGET_NAME_PATTERN.test(widget)) return invalidName(c);
    const refused = await refusedFor(c);
    if (refused) return refused;
    const sent = await readBody(c, changeSchema);
    if (sent instanceof Response) return sent;
    const script = scriptIn(c, sent.script);
    if (script instanceof Response) return script;
    return written(c, server.triggers.send(c.get('user'), { type: 'script-write', script, widget, base: sent.base }));
  });

  app.get('/api/scripts/:widget', async (c) => {
    const widget = c.req.param('widget');
    if (!WIDGET_NAME_PATTERN.test(widget)) return invalidName(c);
    const refused = await refusedFor(c);
    if (refused) return refused;
    const user = c.get('user');
    const sent = server.triggers.send(user, { type: 'script-read', widget });
    const answer = sent && (await server.triggers.settled(user, sent.id));
    if (!answer || answer.timedOut) return workspaceOffline(c);
    c.header('Cache-Control', 'no-store');
    if (answer.outcome.ok && answer.script) return c.json(answer.script satisfies ShownScript);
    const { message, messageSaid } = answer.outcome;
    return c.json({ error: { code: 'refused', message, ...(messageSaid ? { messageSaid } : {}) } }, 422);
  });
}
