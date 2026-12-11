// The Now zone, in both modes: read and written with a session, the workspace
// token or a run token in server mode, and by anyone in local mode, which has one user and no login.
// Every route acts for c.get('user'). `by` comes from how the request was authenticated, never from
// the request.

import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import type { Env } from './auth.ts';
import type { HubContext } from './context.ts';
import { apiError, readBody } from './http.ts';
import {
  NOW_MAX_ENTRIES,
  NOW_REASON_MAX,
  WIDGET_NAME_PATTERN,
  WIDGET_REF_PATTERN,
  type NowBy,
  type NowResponse,
} from './shared/types.ts';

const nowSchema = z.object({
  entries: z
    .array(
      z.object(
        {
          widget: z
            .string({ error: 'widget is required' })
            .refine((w) => WIDGET_NAME_PATTERN.test(w) || WIDGET_REF_PATTERN.test(w), {
              error: 'widget must be a widget name or a shared widget such as "@alex/shopping"',
            }),
          reason: z
            .string({ error: 'reason must be a string' })
            .trim()
            .max(NOW_REASON_MAX, { error: `reason may have at most ${NOW_REASON_MAX} characters` })
            .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), { error: 'reason may not contain control characters' })
            .optional(),
          until: z.iso.datetime({
            offset: true,
            error: (issue) =>
              issue.input === undefined
                ? 'until is required: every entry ends, for example 2026-11-25T18:00:00Z'
                : 'until must be an ISO 8601 date and time with a time zone, for example 2026-11-25T18:00:00Z',
          }),
        },
        { error: 'each entry is { "widget", "reason", "until" }' },
      ),
      { error: 'entries must be a list' },
    )
    .max(NOW_MAX_ENTRIES, { error: `the Now zone has at most ${NOW_MAX_ENTRIES} entries` })
    .refine((entries) => new Set(entries.map((e) => e.widget)).size === entries.length, {
      error: 'a widget can be in the Now zone once',
    }),
});

/**
 * Who sets an entry. Local mode: the page sends its own origin with every
 * change; anything else is the agent working in the folder, which is the builder. Server mode: the
 * session is the user; a run token is the builder for a builder run, the
 * assistant, or a routine when the run is a routine's; the workspace token is the builder while a
 * builder run is going, and a script (a refresh script, or bin/board by hand) otherwise. A refresh
 * script that writes with the workspace token during a builder run counts as the builder: the hub
 * cannot tell the two apart.
 */
function actorOf(c: Context<Env>, ctx: HubContext): NowBy {
  switch (c.get('auth')) {
    case 'session':
      return 'user';
    case 'run': {
      const run = c.get('run');
      return run?.mode === 'builder' ? 'builder' : run?.origin === 'routine' ? 'routine' : 'assistant';
    }
    case 'token':
      return ctx.server?.chat.isRunning(c.get('user'), 'builder') ? 'builder' : 'script';
    default:
      return c.req.header('origin') === ctx.config.publicOrigin ? 'user' : 'builder';
  }
}

export function registerNowRoutes(app: Hono<Env>, ctx: HubContext): void {
  const { nowZone, bus } = ctx;
  const changed = (user: string) => bus.publish(user, { event: 'now', data: {} });
  app.get('/api/now', (c) => c.json({ entries: nowZone.list(c.get('user')) } satisfies NowResponse));

  app.put(
    '/api/now',
    bodyLimit({ maxSize: 16 * 1024, onError: (c) => apiError(c, 413, 'payload_too_large', 'the body may have at most 16 KB') }),
    async (c) => {
      const body = await readBody(c, nowSchema);
      if (body instanceof Response) return body;
      const user = c.get('user');
      for (const { widget } of body.entries) {
        if (WIDGET_NAME_PATTERN.test(widget) && !(await ctx.boards.widgetExists(user, widget))) {
          return apiError(c, 404, 'unknown_widget', `there is no widget "${widget}" in the workspace (widgets/${widget}/)`);
        }
      }
      const result = nowZone.replace(
        user,
        body.entries.map((e) => ({ widget: e.widget, reason: e.reason ?? '', until: e.until })),
        actorOf(c, ctx),
      );
      changed(user);
      return c.json({ entries: result } satisfies NowResponse);
    },
  );

  // `:widget` is a name or a reference `@owner/name`, which has a slash, sent as it is or encoded.
  app.delete('/api/now/*', async (c) => {
    let widget: string;
    try {
      widget = decodeURIComponent(c.req.path.slice('/api/now/'.length));
    } catch {
      widget = '';
    }
    if (!WIDGET_NAME_PATTERN.test(widget) && !WIDGET_REF_PATTERN.test(widget)) {
      return apiError(c, 400, 'invalid_widget_name', 'widget must be a widget name or a shared widget such as "@alex/shopping"');
    }
    const user = c.get('user');
    const result = nowZone.remove(user, widget);
    if (!result.removed) return apiError(c, 404, 'not_in_now', `"${widget}" is not in the Now zone`);
    changed(user);
    return c.json({ entries: result.entries } satisfies NowResponse);
  });
}
