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
import { sharedWidget } from './shares.ts';
import {
  NOW_LINE_TEXT_MAX,
  NOW_MAX_ENTRIES,
  NOW_REASON_MAX,
  parseWidgetRef,
  WIDGET_NAME_PATTERN,
  WIDGET_REF_PATTERN,
  type NowBy,
  type NowResponse,
} from './shared/types.ts';

/** A browser's clock may run this far ahead of the hub's when a tile counts its 30 days. */
const LINES_CLOCK_GRACE_MS = 24 * 3600_000;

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
  const { nowZone, nowLines, bus } = ctx;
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

  // A tile's own lines (board.setNow), passed on by the page that shows the tile: from the person's
  // own tiles and from those other people share with them, kept for the person alone (the owner of a
  // shared tile learns nothing of them); only from the page (a session, or the page's origin in local
  // mode). Nothing changes, and nobody is told, when the lines are the ones the hub has.
  const notFromPage = (c: Context<Env>): Response | null => {
    const auth = c.get('auth');
    if (auth === 'session' || (!ctx.server && c.req.header('origin') === ctx.config.publicOrigin)) return null;
    return apiError(c, 403, 'page_only', "a tile's lines in Now come from the tile itself, through board.setNow in the page");
  };
  const lineWidget = async (c: Context<Env>, widget: string): Promise<string | Response> => {
    const refused = notFromPage(c);
    if (refused) return refused;
    const user = c.get('user');
    const ref = parseWidgetRef(widget);
    if (ref) {
      const shared = ref.owner !== user && (await sharedWidget(ctx, user, ref.owner, ref.name)) !== null;
      return shared ? widget : apiError(c, 404, 'unknown_widget', `"${widget}" is not shared with you`);
    }
    if (!WIDGET_NAME_PATTERN.test(widget)) return apiError(c, 400, 'invalid_widget_name', 'widget must be a widget name or a shared widget such as "@alex/shopping"');
    if (!(await ctx.boards.widgetExists(user, widget))) return apiError(c, 404, 'unknown_widget', `there is no widget "${widget}" in the workspace (widgets/${widget}/)`);
    return widget;
  };
  const small = bodyLimit({ maxSize: 4 * 1024, onError: (c) => apiError(c, 413, 'payload_too_large', 'the body may have at most 4 KB') });
  const widgetField = z.string({ error: 'widget is the tile whose lines these are' }).max(100);

  app.put('/api/now-lines', small, async (c) => {
    const body = await readBody(c, z.object({ widget: widgetField, lines: z.unknown() }));
    if (body instanceof Response) return body;
    const widget = await lineWidget(c, body.widget);
    if (widget instanceof Response) return widget;
    const user = c.get('user');
    const result = nowLines.set(user, widget, body.lines, LINES_CLOCK_GRACE_MS);
    if ('error' in result) return apiError(c, 400, 'invalid_lines', result.error);
    if (result.changed) changed(user);
    return c.json({ lines: result.lines });
  });

  app.post('/api/now-lines/dismiss', small, async (c) => {
    const refused = notFromPage(c);
    if (refused) return refused;
    const body = await readBody(c, z.object({ widget: widgetField, text: z.string({ error: 'text is the line to dismiss' }).max(NOW_LINE_TEXT_MAX * 4) }));
    if (body instanceof Response) return body;
    const user = c.get('user');
    // A line of a tile no longer shared can be dismissed too: the person's own record.
    if (!WIDGET_NAME_PATTERN.test(body.widget) && !WIDGET_REF_PATTERN.test(body.widget)) {
      return apiError(c, 400, 'invalid_widget_name', 'widget must be a widget name or a shared widget such as "@alex/shopping"');
    }
    if (!nowLines.dismiss(user, body.widget, body.text)) return apiError(c, 404, 'not_in_now', `"${body.widget}" has no such line in Now`);
    changed(user);
    return c.json({});
  });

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
