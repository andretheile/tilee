// The Now zone, in both modes: read and written with a session, the workspace
// token or a run token in server mode, and by anyone in local mode, which has one user and no login.
// Every route acts for c.get('user'). `by` comes from how the request was authenticated, never from
// the request.

import { ASCII_CONTROL } from '@tilee/rules/text';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { tileIn } from './account-ids.ts';
import { authEnded, writerOfRequest, type Env } from './auth.ts';
import type { HubContext } from './context.ts';
import { connectorMayData } from './connectors-api.ts';
import { NO_SNAPSHOT_MESSAGE } from './boards.ts';
import { ownerFull } from './data-write.ts';
import { apiError, readBody, bodyMax } from './http.ts';
import type { ItemWriter, NotChanged } from './item-write.ts';
import { RateLimiter } from './limiter.ts';
import { boardNowLines } from './now.ts';
import { finishLine, putLineOff, unfinishLine } from './now-done.ts';
import { audienceViewers, sharedWidget } from './shares.ts';
import type { TodayTexts } from './store.ts';
import {
  manifestTitle,
  allPinnedWidgets,
  NOW_LINE_TEXT_MAX,
  NOW_MAX_ENTRIES,
  NOW_REASON_MAX,
  type RefreshStatus,
  WIDGET_NAME_PATTERN,
  WIDGET_REF_PATTERN,
  type NowBy,
  type NowDoneResponse,
  type NowLine,
  type NowNote,
  type NowRead,
  type NowResponse,
  type ShareAccess,
} from './shared/types.ts';

/** A browser's clock (or a connector's computer's) may run this far ahead of the hub's when a tile counts its 30 days. */
const LINES_CLOCK_GRACE_MS = 24 * 3600_000;
/**
 * How often a workspace's scripts and jobs may say their tiles' lines, all its tiles together. A
 * script that runs every few minutes says them once a run; one that loops is held here.
 */
export const TILE_LINES_PER_MINUTE = 30;

/** A tile's own lines (a script's) changed: its owner and everyone it is shared with hear `now`. */
function tileLinesChanged(ctx: HubContext, owner: string, widget: string): void {
  // Who has it switched on for the phone looks at its lines again.
  ctx.server?.lineTells.tileSaid(owner, widget);
  ctx.bus.publish(owner, { event: 'now', data: {} });
  for (const viewer of audienceViewers(ctx, owner, widget)) ctx.bus.publish(viewer, { event: 'now', data: {} });
}

/**
 * A refresh that failed takes away the lines its tile's script said: a line from outside data (a
 * forecast) is not left standing when the data could not be fetched again. `changed` is what a
 * report of the scripts' runs changed.
 */
export async function forgetLinesOfFailedRefreshes(ctx: HubContext, owner: string, changed: Readonly<Record<string, RefreshStatus>>): Promise<void> {
  const failed = Object.entries(changed).filter(([, status]) => status.ok === false).map(([widget]) => widget);
  if (failed.length === 0) return;
  for (const widget of await ctx.tileLines.forget(owner, failed)) tileLinesChanged(ctx, owner, widget);
}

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
            .refine((s) => !ASCII_CONTROL.test(s), { error: 'reason may not contain control characters' })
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
 * cannot tell the two apart. An app the person let in (mcp-api.ts) has the assistant's rights, and
 * counts as the assistant.
 */
function actorOf(c: Context<Env>, ctx: HubContext): NowBy {
  switch (c.get('auth')) {
    case 'session':
      return 'user';
    case 'mcp':
      return 'assistant';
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

/** A tile in Today: its title, and for a shared tile its owner's name. */
export interface TodayTile {
  title: string;
  owner?: string;
}

/**
 * The lines of the tiles on the user's working board as the user sees them in Today, the hidden ones
 * marked (boardNowLines): their own tiles' and those of the shared tiles the hub shows them, with the
 * owner's name, and nothing else; the tiles on that board, own and shared, by widget; and whether
 * the board is known (`known`: a snapshot is there); and the texts it was read from. What a run
 * reads with `bin/board now`, and what the hub sends to the phone (line-tells.ts); it forgets nothing
 * but lines whose time is over.
 */
export async function todayOf(ctx: HubContext, user: string): Promise<{ texts: TodayTexts; lines: NowRead['lines']; tiles: Map<string, TodayTile>; known: boolean }> {
  const { board, widgets, problems } = await ctx.boards.load(user, 'draft');
  const shown = new Map<string, ShareAccess>(Object.keys(widgets).map((widget) => [widget, 'edit']));
  const tiles = new Map<string, TodayTile>();
  // Named in the account's language: what the phone is told, and what a run reads.
  const lang = ctx.server?.accounts.language(user) ?? 'en';
  for (const widget of allPinnedWidgets(board.pinned)) {
    const ref = tileIn(ctx.server?.db, widget);
    if (!ref) {
      const own = widgets[widget];
      if (own) tiles.set(widget, { title: manifestTitle(own.manifest, lang) });
      continue;
    }
    if (ref.owner === user) continue;
    const target = await sharedWidget(ctx, user, ref.owner, ref.name);
    if (!target) continue;
    shown.set(widget, target.access);
    tiles.set(widget, { title: manifestTitle(target.manifest, lang), owner: target.owner.name });
  }
  const texts = await ctx.store.today(user);
  const lines = (await boardNowLines(ctx, user, texts, board.pinned, (widget) => shown.get(widget) ?? null, false)).map((line) => {
    const owner = tiles.get(line.widget)?.owner;
    return owner === undefined ? line : { ...line, owner };
  });
  // Without a snapshot yet the board is empty for now, not without tiles.
  return { texts, lines, tiles, known: !problems.some((p) => p.message === NO_SNAPSHOT_MESSAGE) };
}

/**
 * The lines as a run or an app reads them: those the person sees in Today, and those they hid, a line
 * put off until tomorrow being hidden for today. What is done is not in it, nor how a line is finished,
 * which is the person's press alone.
 */
function asRead(lines: NowRead['lines']): NowRead['lines'] {
  return lines.filter((line) => line.tick !== 'made').map(({ done, tick, tomorrow, later, news, ...line }): NowLine & { owner?: string } => (later === undefined ? line : { ...line, dismissed: true }));
}

export function registerNowRoutes(app: Hono<Env>, ctx: HubContext): void {
  const { nowZone, nowLines, bus } = ctx;
  const changed = (user: string) => bus.publish(user, { event: 'now', data: {} });
  app.get('/api/now', async (c) => {
    const user = c.get('user');
    const { texts, lines } = await todayOf(ctx, user);
    return c.json({ entries: nowZone.list(texts), note: nowZone.note(texts), lines: asRead(lines) } satisfies NowRead);
  });

  // The assistant's note at the top of Today (bin/board now note, now remove-note): written by a run
  // of the assistant alone, a chat's or a routine's, or by an app the person let in, which writes it as
  // the assistant; taken away by that run, that app or the person.
  const assistantRun = (c: Context<Env>): NowNote['by'] | null => {
    if (c.get('auth') === 'mcp') return 'assistant';
    const run = c.get('run');
    if (c.get('auth') !== 'run' || !run || run.mode === 'builder') return null;
    return run.origin === 'routine' ? 'routine' : 'assistant';
  };
  app.put(
    '/api/now-note',
    bodyMax(4 * 1024, 'the body may have at most 4 KB'),
    async (c) => {
      const by = assistantRun(c);
      if (!by) return apiError(c, 403, 'assistant_only', "the note at the top of Today is the assistant's: a run of the assistant writes it (bin/board now note)");
      const body = await readBody(c, z.unknown());
      if (body instanceof Response) return body;
      const user = c.get('user');
      const note = await nowZone.setNote(user, body, by);
      if ('error' in note) return apiError(c, 400, 'invalid_note', note.error);
      changed(user);
      return c.json({ note });
    },
  );
  app.delete('/api/now-note', async (c) => {
    const auth = c.get('auth');
    const person = auth === 'session' || (!ctx.server && c.req.header('origin') === ctx.config.publicOrigin);
    if (!person && !assistantRun(c)) return apiError(c, 403, 'assistant_only', 'the note is taken away by the person, or by a run of the assistant');
    const user = c.get('user');
    if (!(await nowZone.removeNote(user))) return apiError(c, 404, 'no_note', 'there is no note in Today');
    changed(user);
    return c.json({});
  });

  app.put(
    '/api/now',
    bodyMax(16 * 1024, 'the body may have at most 16 KB'),
    async (c) => {
      const body = await readBody(c, nowSchema);
      if (body instanceof Response) return body;
      const user = c.get('user');
      for (const { widget } of body.entries) {
        if (WIDGET_NAME_PATTERN.test(widget) && !(await ctx.boards.widgetExists(user, widget))) {
          return apiError(c, 404, 'unknown_widget', `there is no widget "${widget}" in the workspace (widgets/${widget}/)`);
        }
      }
      const result = await nowZone.replace(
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
    const ref = tileIn(ctx.server?.db, widget);
    if (ref) {
      const shared = ref.owner !== user && (await sharedWidget(ctx, user, ref.owner, ref.name)) !== null;
      return shared ? widget : apiError(c, 404, 'unknown_widget', `"${widget}" is not shared with you`);
    }
    if (!WIDGET_NAME_PATTERN.test(widget)) return apiError(c, 400, 'invalid_widget_name', 'widget must be a widget name or a shared widget such as "@alex/shopping"');
    if (!(await ctx.boards.widgetExists(user, widget))) return apiError(c, 404, 'unknown_widget', `there is no widget "${widget}" in the workspace (widgets/${widget}/)`);
    return widget;
  };
  const small = bodyMax(4 * 1024, 'the body may have at most 4 KB');
  // Three lines, each with how it is done.
  const saying = bodyMax(16 * 1024, 'the body may have at most 16 KB');
  const widgetField = z.string({ error: 'widget is the tile whose lines these are' }).max(100);

  app.put('/api/now-lines', saying, async (c) => {
    const body = await readBody(c, z.object({ widget: widgetField, lines: z.unknown() }));
    if (body instanceof Response) return body;
    const widget = await lineWidget(c, body.widget);
    if (widget instanceof Response) return widget;
    const user = c.get('user');
    const result = await nowLines.set(user, widget, body.lines, LINES_CLOCK_GRACE_MS);
    if ('error' in result) return apiError(c, 400, 'invalid_lines', result.error);
    if (result.changed) {
      if (ctx.server) ctx.server.lineTells.said(await ctx.server.accountRecords.of(user), widget);
      changed(user);
    }
    return c.json({ lines: result.lines });
  });

  // A dismissal is the person's, of the page's line, of the script's and of their rule's with that text alike.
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
    const fromPage = await nowLines.dismiss(user, body.widget, body.text);
    // The script's lines are kept in the owner's file: written there only while the tile is shared with the person.
    const ref = tileIn(ctx.server?.db, body.widget);
    const owner = ref ? (ref.owner !== user && (await sharedWidget(ctx, user, ref.owner, ref.name)) !== null ? ref.owner : null) : user;
    const fromScript = owner !== null && (await ctx.tileLines.dismiss(owner, ref ? ref.name : body.widget, user, body.text));
    const own = await ctx.server?.accountRecords.of(user);
    const fromRule = own !== undefined && ctx.server!.fits.hide(own, body.widget, body.text);
    await own?.saved();
    if (!fromPage && !fromScript && !fromRule) return apiError(c, 404, 'not_in_now', `"${body.widget}" has no such line in Now`);
    changed(user);
    return c.json({});
  });

  // Finishing a line, taking that back, and putting a line off until tomorrow (now-done.ts): the
  // person's press in the page alone, never a token, a run or an app. The page names the line; what is
  // written is what the hub stored for it.
  const lineField = z.object({ widget: widgetField, text: z.string({ error: 'text is the line' }).max(NOW_LINE_TEXT_MAX * 4) });
  const pressed = async <T>(c: Context<Env>, schema: z.ZodType<T>): Promise<T | Response> => notFromPage(c) ?? (await readBody(c, schema));
  const presser = (c: Context<Env>): ItemWriter => ({ person: c.get('user'), writer: writerOfRequest(c), signedIn: () => c.get('stillAuthorized')() });
  const notChanged = async (c: Context<Env>, reason: NotChanged | 'no_line' | 'not_kept' | 'owner_full'): Promise<Response> => {
    switch (reason) {
      case 'ended':
        return authEnded(ctx, c);
      case 'no_line':
        return apiError(c, 409, 'line_changed', 'Today holds no such line any more; open the tile');
      case 'not_kept':
        return apiError(c, 404, 'line_not_kept', 'this can no longer be undone from Today');
      case 'not_shared':
        return apiError(c, 404, 'not_found', 'this widget is not shared with you');
      case 'read_only':
        return apiError(c, 403, 'read_only', 'this widget is shared with you to view, not to change');
      case 'full':
        return apiError(c, 413, 'storage_full', ownerFull(await ctx.store.usage(c.get('user'))));
      case 'owner_full':
        return apiError(c, 413, 'owner_full', "the widgets of this one's owner have reached what this server keeps for them, so this was not saved; the owner has to make room first");
      case 'too_large':
        return apiError(c, 413, 'payload_too_large', 'data must be at most 1 MB of JSON');
      case 'busy':
        return apiError(c, 409, 'tile_busy', 'others are changing this tile right now; try again in a moment');
      case 'gone':
      case 'made':
      case 'changed':
        return apiError(c, 409, 'line_changed', 'the tile no longer holds what this line is about as it was; open the tile');
    }
  };
  app.post('/api/now-lines/done', small, async (c) => {
    const body = await pressed(c, lineField);
    if (body instanceof Response) return body;
    const done = await finishLine(ctx, presser(c), body.widget, body.text);
    return done.ok ? c.json({ undo: done.undo } satisfies NowDoneResponse) : notChanged(c, done.reason);
  });
  app.post('/api/now-lines/undo', small, async (c) => {
    const body = await pressed(c, z.object({ undo: z.string({ error: 'undo is what finishing the line answered' }).max(40) }));
    if (body instanceof Response) return body;
    const undone = await unfinishLine(ctx, presser(c), body.undo);
    return undone.ok ? c.json({}) : notChanged(c, undone.reason);
  });
  app.post('/api/now-lines/later', small, async (c) => {
    const body = await pressed(c, lineField);
    if (body instanceof Response) return body;
    const user = c.get('user');
    const off = await putLineOff(ctx, user, body.widget, body.text);
    if (off === 'no_line') return notChanged(c, off);
    if (off === 'last_day') return apiError(c, 409, 'last_day', 'nothing of this line is left to show tomorrow');
    changed(user);
    return c.json(off);
  });

  // A tile's own lines from its refresh or connect script or its job (bin/board now say): the
  // workspace's runner passes them on with the workspace token, for the script's own tile alone
  // (scriptMay in runner/src/board-socket.ts), and a connector for a tile it runs. Not a page, not
  // a run of an agent (runTokenMay). The same checks as a page's lines; kept as the tile's, apart
  // from its page's, and its owner and everyone it is shared with hear of a change.
  const scriptLines = new RateLimiter(TILE_LINES_PER_MINUTE, 60_000, Date.now, 10_000, 'forget');
  app.put('/api/tile-lines/:widget', saying, async (c) => {
    const auth = c.get('auth');
    if (auth !== 'token' && auth !== 'connector' && auth !== 'local') {
      return apiError(c, 403, 'script_only', "these are the lines a tile's script or job says (bin/board now say); a page says its own through board.setNow");
    }
    const user = c.get('user');
    if (!scriptLines.take(user)) {
      c.header('Retry-After', String(Math.max(1, Math.ceil(scriptLines.retryAfterMs(user) / 1000))));
      return apiError(c, 429, 'too_many_requests', `a workspace's scripts say their tiles' lines at most ${TILE_LINES_PER_MINUTE} times a minute; try again in a moment`);
    }
    const widget = c.req.param('widget') ?? '';
    if (!WIDGET_NAME_PATTERN.test(widget)) return apiError(c, 400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
    if (!(await ctx.boards.widgetExists(user, widget))) return apiError(c, 404, 'unknown_widget', `there is no widget "${widget}" in the workspace (widgets/${widget}/)`);
    const connector = c.get('connector');
    if (auth === 'connector' && (!connector || !ctx.server || !(await connectorMayData(ctx.server, user, connector.id, widget)))) {
      return apiError(c, 403, 'not_this_connector', `the connector does not run "${widget}" with the user's yes to its current files`);
    }
    const body = await readBody(c, z.object({ lines: z.unknown() }));
    if (body instanceof Response) return body;
    const result = await ctx.tileLines.set(user, widget, body.lines, LINES_CLOCK_GRACE_MS);
    if ('error' in result) return apiError(c, 400, 'invalid_lines', result.error);
    if (result.changed) tileLinesChanged(ctx, user, widget);
    return c.json({ lines: result.lines });
  });

  // A tile's lines also on the phone (line-tells.ts): the person's own switch, per tile of their board,
  // own or shared with them; a session's alone (auth.ts: no token or run reaches it), while Telegram
  // is paired. `:widget` is a name or `@owner/name`, sent as it is or encoded.
  const phoneWidget = (c: Context<Env>): string | Response => {
    if (!ctx.server || c.get('auth') !== 'session') return apiError(c, 403, 'session_only', "only the person switches a tile's lines to the phone, on their board");
    let widget: string;
    try {
      widget = decodeURIComponent(c.req.path.slice('/api/tile-phone/'.length));
    } catch {
      widget = '';
    }
    if (!WIDGET_NAME_PATTERN.test(widget) && !WIDGET_REF_PATTERN.test(widget)) {
      return apiError(c, 400, 'invalid_widget_name', 'widget must be a widget name or a shared widget such as "@alex/shopping"');
    }
    return widget;
  };
  app.put('/api/tile-phone/*', async (c) => {
    const widget = phoneWidget(c);
    if (widget instanceof Response) return widget;
    const own = await ctx.server!.accountRecords.of(c.get('user'));
    const outcome = await ctx.server!.lineTells.on(own, widget, c.get('stillAuthorized'));
    if (outcome === 'ended') return authEnded(ctx, c);
    if (outcome === 'not_paired') return apiError(c, 409, 'not_paired', 'pair a chat with the bot or allow notifications on a device first, in Settings, Notifications');
    if (outcome === 'not_on_board') return apiError(c, 404, 'unknown_widget', `"${widget}" is not on your board`);
    await own.saved();
    return c.json({ on: true });
  });
  app.delete('/api/tile-phone/*', async (c) => {
    const widget = phoneWidget(c);
    if (widget instanceof Response) return widget;
    const own = await ctx.server!.accountRecords.of(c.get('user'));
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    ctx.server!.lineTells.off(own, widget);
    await own.saved();
    return c.json({ on: false });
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
    const result = await nowZone.remove(user, widget);
    if (!result.removed) return apiError(c, 404, 'not_in_now', `"${widget}" is not in the Now zone`);
    changed(user);
    return c.json({ entries: result.entries } satisfies NowResponse);
  });
}
