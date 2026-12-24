// The database and the allowance of a workspace, on the hub's paths.
//
// A widget asks one of its named queries through the shell, on the path of where it is shown, and
// each path asks exactly the access check that the widget's data gets there:
//
//   POST /api/queries/:widget/:query?view=        the owner's own board (session), from the
//                                                 manifest of the view the owner sees
//   POST /api/shared/:owner/:widget/queries/:query   a widget shared with the signed-in user
//   POST /api/pages/:handle/queries/:widget/:query   a widget on a page, for this visitor (?as=)
//   POST /api/public/:token/queries/:query           a public link
//
// Body: { "params": [...] }. A visitor's query comes from the published snapshot, which is the only
// one a visitor sees. The right is asked again when the answer is there, before any row is passed
// on: a share that ended while the workspace was answering gets nothing. A
// query that the database refused tells its owner why (in the answer and among the widget's
// errors, which `bin/board check` shows); a visitor hears only that it failed.
//
// For the owner: GET /api/db, what is in the database (asked of the runner), with the allowance.
// For the runner: POST /api/workspace/db-answers/:id, the answers, and PUT /api/workspace/usage.

import { idOf } from './account-ids.ts';
import { noticesChanged } from './notice-events.ts';
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import type { Env } from './auth.ts';
import { authEnded } from './auth.ts';
import { errorScope, isProtected, workspaceStatus, type HubContext, type ServerParts } from './context.ts';
import { apiError, readBody, bodyMax } from './http.ts';
import { RateLimiter } from './limiter.ts';
import { pageVisitor } from './pages-api.ts';
import { publicTarget } from './public-api.ts';
import { ANSWER_MAX_BODY_BYTES, checkParams, sqlHash, type QueryAsker, type QueryFailure, type QueryOutcome } from './queries.ts';
import { sharedWidget, sharedWidgetNow } from './shares.ts';
import {
  BOARD_VIEWS,
  QUERY_NAME_PATTERN,
  WIDGET_NAME_PATTERN,
  type BoardView,
  type DbResponse,
  type QueryAnswer,
  type WidgetManifest,
  type WidgetQuery,
} from './shared/types.ts';
import type { PresentQuery } from './store.ts';
import { keepUsage, usageOf } from './usage.ts';
import type { WorkspaceSnapshot } from './workspace.ts';

/** A widget's query body: its parameters, nothing else. */
const QUERY_BODY_BYTES = 16 * 1024;
const queryBodySchema = z.strictObject(
  { params: z.array(z.unknown(), { error: 'params must be a list of values' }).max(64, { error: 'too many params' }).optional() },
  { error: 'expected { "params": [...] }' },
);

const usageSchema = z.strictObject(
  {
    files: z.number({ error: 'files is a number of bytes' }).int().min(0).max(Number.MAX_SAFE_INTEGER),
    database: z.number({ error: 'database is a number of bytes' }).int().min(0).max(Number.MAX_SAFE_INTEGER),
    databasePresent: z.boolean({ error: 'databasePresent is true or false' }).optional(),
    limit: z.number({ error: 'limit is a number of bytes' }).int().min(1).max(Number.MAX_SAFE_INTEGER),
    over: z.boolean({ error: 'over is true or false' }),
  },
  { error: 'expected { "files", "database", "limit", "over" } and nothing else' },
);

const ANSWER_ID = /^[0-9a-f-]{36}$/;

/** The queries of a snapshot's widgets, as the kept answers are named (store.ts). */
function snapshotQueries(snapshot: WorkspaceSnapshot | null | undefined): PresentQuery[] {
  const out: PresentQuery[] = [];
  for (const [widget, info] of Object.entries(snapshot?.widgets ?? {})) {
    for (const [query, spec] of Object.entries(info.manifest.queries ?? {})) out.push({ widget, query, sqlHash: sqlHash(spec.sql) });
  }
  return out;
}

/**
 * After a snapshot upload: the last answers of queries that are in neither snapshot any more are
 * deleted at once, and the answers in memory are forgotten, since a query may read differently now.
 */
export async function afterUploadQueries(ctx: HubContext, user: string): Promise<void> {
  const server = ctx.server;
  if (!server) return;
  const [draft, published] = await Promise.all([server.snapshots.get(user, 'draft'), server.snapshots.get(user, 'published')]);
  await ctx.store.keepAnswersOnly(user, [...snapshotQueries(draft?.snapshot), ...snapshotQueries(published?.snapshot)]);
  server.queries.forget(user);
}

/** The query `name` of a manifest as the snapshot has it, or null. */
function queryOf(manifest: WidgetManifest | undefined, name: string): WidgetQuery | null {
  if (!manifest || !QUERY_NAME_PATTERN.test(name)) return null;
  return manifest.queries && Object.hasOwn(manifest.queries, name) ? (manifest.queries[name] ?? null) : null;
}

const unknownQuery = (c: Context, name: string) => apiError(c, 404, 'unknown_query', `this widget has no query "${name.slice(0, 40)}" in its widget.json`);

/** What a visitor is told of a failure: a query the database refused says only that it failed. */
function forVisitor(failure: QueryFailure): QueryFailure {
  if (failure.code === 'sql_error') return { ok: false, status: 502, code: 'query_failed', message: "this widget's query failed; its owner can see why" };
  // How the owner's workspace is set up is the owner's business.
  if (failure.code === 'no_database') return { ...failure, message: "this widget's workspace has no database for widgets" };
  return failure;
}

function answerJson(c: Context, answer: QueryAnswer): Response {
  return c.json(answer satisfies QueryAnswer);
}

/**
 * A runner reports its usage at its start,
 * every 10 minutes while it changes, and at once when `over` or `databasePresent` changes, so a few a
 * minute at most; beyond this many a minute it is answered 429 with Retry-After.
 */
export const USAGE_REPORTS_PER_MINUTE = 30;

export function registerQueryRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const queryLimit = bodyMax(QUERY_BODY_BYTES, 'a query takes at most 16 KB of parameters');

  /** The body of a query's request; an empty body is no parameters. */
  const paramsOf = async (c: Context<Env>): Promise<unknown[] | Response> => {
    const text = await c.req.text();
    if (!text.trim()) return [];
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return apiError(c, 400, 'invalid_json', 'the body must be JSON');
    }
    const parsed = queryBodySchema.safeParse(raw);
    if (!parsed.success) return apiError(c, 400, 'invalid_params', parsed.error.issues[0]?.message ?? 'expected { "params": [...] }');
    return parsed.data.params ?? [];
  };

  /**
   * Checks the parameters, asks, and gives the answer only while `still()` says the asker may still
   * see the widget. `report` hears a query the database refused, for its owner's errors.
   */
  const ask = async (
    c: Context<Env>,
    target: { owner: string; widget: string; query: string; spec: WidgetQuery; asker: QueryAsker; scope: string },
    raw: unknown[],
    still: () => Response | null,
    report: (message: string) => void,
  ): Promise<Response> => {
    const params = checkParams(target.spec.params, raw);
    if (!params.ok) return apiError(c, 400, 'invalid_params', params.message);
    const { scope, ...request } = target;
    const outcome: QueryOutcome = await server.queries.ask({ ...request, params: params.params });
    // A right is checked when it is used: after the answer came. A
    // visitor's reads the owner's published snapshot, held for it (read again if it fell out of the
    // cache meanwhile).
    const release = target.asker === 'owner' ? () => {} : await server.snapshots.hold(target.owner, 'published');
    let refused: Response | null;
    try {
      refused = still();
    } finally {
      release();
    }
    if (refused) return refused;
    if (outcome.ok) {
      // A query that works again leaves no error of its own behind.
      if (!outcome.kept) ctx.runtimeErrors.dropPrefixed(scope, target.widget, queryErrorPrefix(target.query));
      return answerJson(c, outcome.answer);
    }
    if (outcome.code === 'sql_error') report(outcome.message);
    const shown = target.asker === 'owner' ? outcome : forVisitor(outcome);
    if (shown.status === 429) c.header('Retry-After', '5');
    return apiError(c, shown.status, shown.code, shown.message);
  };

  const queryErrorPrefix = (query: string) => `Query “${query}” failed`;

  // --- the owner's own board ---------------------------------------------------------------

  app.post('/api/queries/:widget/:query', queryLimit, async (c) => {
    const user = c.get('user');
    const widget = c.req.param('widget') ?? '';
    const name = c.req.param('query') ?? '';
    const viewParam = c.req.query('view') ?? 'draft';
    if (!(BOARD_VIEWS as readonly string[]).includes(viewParam)) return apiError(c, 400, 'invalid_view', 'view is "draft" or "published"');
    const view = viewParam as BoardView;
    if (!WIDGET_NAME_PATTERN.test(widget)) return apiError(c, 400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
    const snapshot = await ctx.boards.load(user, view);
    const info = snapshot.widgets[widget];
    const spec = queryOf(info?.manifest, name);
    if (!spec || !info) return unknownQuery(c, name);
    const raw = await paramsOf(c);
    if (raw instanceof Response) return raw;
    return ask(
      c,
      { owner: user, widget, query: name, spec, asker: 'owner', scope: errorScope(user, view) },
      raw,
      () => (c.get('stillAuthorized')() ? null : authEnded(ctx, c)),
      // Where its author finds it: the widget's errors in this view, which bin/board check shows for the draft.
      (message) => ctx.runtimeErrors.add(errorScope(user, view), { widget, message: `${queryErrorPrefix(name)}: ${message}` }, info.revision),
    );
  });

  /** A visitor's query of `owner`'s widget, from the published snapshot. Reported to the owner's published view. */
  const visitorQuery = async (owner: string, widget: string, name: string) => {
    // Read from disk if it is not in the hub's memory.
    const info = (await server.snapshots.get(owner, 'published'))?.snapshot.widgets[widget];
    const spec = queryOf(info?.manifest, name);
    const report = (message: string) =>
      ctx.runtimeErrors.add(errorScope(owner, 'published'), { widget, message: `${queryErrorPrefix(name)} for someone looking at it: ${message}` }, info?.revision ?? null);
    return { spec, report };
  };

  // --- a widget shared with the signed-in user -----------------------------------

  // Registered before the read-only catch-all of /api/shared (sharing-api.ts): a query reads.
  app.post('/api/shared/:owner/:widget/queries/:query', queryLimit, async (c) => {
    const viewer = c.get('user');
    const owner = idOf(server.db, c.req.param('owner') ?? '');
    const widget = c.req.param('widget') ?? '';
    const name = c.req.param('query') ?? '';
    const target = await sharedWidget(ctx, viewer, owner, widget);
    if (!target) return apiError(c, 404, 'not_found', 'this widget is not shared with you');
    const { spec, report } = await visitorQuery(target.ownerId, target.name, name);
    if (!spec) return unknownQuery(c, name);
    const raw = await paramsOf(c);
    if (raw instanceof Response) return raw;
    return ask(c, { owner: target.ownerId, widget: target.name, query: name, spec, asker: 'shared', scope: errorScope(target.ownerId, 'published') }, raw, () => {
      if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
      return sharedWidgetNow(ctx, viewer, owner, widget) ? null : apiError(c, 404, 'not_found', 'this widget is not shared with you');
    }, report);
  });

  // --- a page ------------------------------------------------------------------

  // Registered before the read-only catch-all of /api/pages (pages-api.ts).
  app.post('/api/pages/:handle/queries/:widget/:query', queryLimit, async (c) => {
    const owner = idOf(server.db, c.req.param('handle') ?? '');
    const who = pageVisitor(server, c.get('auth') === 'session' ? c.get('user') : '', owner, c.req.query('as'));
    const noPage = () => apiError(c, 404, 'not_found', 'there is no page here');
    if (!who || !server.pages.isOn(owner)) return noPage();
    const widget = c.req.param('widget') ?? '';
    const name = c.req.param('query') ?? '';
    const target = await sharedWidget(ctx, who.visitor, owner, widget);
    if (!target) return noPage();
    const { spec, report } = await visitorQuery(owner, target.name, name);
    if (!spec) return unknownQuery(c, name);
    const raw = await paramsOf(c);
    if (raw instanceof Response) return raw;
    // A page is for strangers, as a public link is, whoever looks at it.
    return ask(c, { owner, widget: target.name, query: name, spec, asker: 'stranger', scope: errorScope(owner, 'published') }, raw, () =>
      server.pages.isOn(owner) && sharedWidgetNow(ctx, who.visitor, owner, widget) ? null : noPage(), report);
  });

  // --- a public link -----------------------------------------------------------

  app.post('/api/public/:token/queries/:query', queryLimit, async (c) => {
    const token = c.req.param('token') ?? '';
    const gone = () => apiError(c, 404, 'not_found', 'this link does not work: it may have been revoked');
    const target = await publicTarget(server, token);
    if (!target) return gone();
    const { owner, tile: widget, hash } = target.link;
    const name = c.req.param('query') ?? '';
    const { spec, report } = await visitorQuery(owner, widget, name);
    if (!spec) return unknownQuery(c, name);
    const raw = await paramsOf(c);
    if (raw instanceof Response) return raw;
    return ask(c, { owner, widget, query: name, spec, asker: 'stranger', scope: errorScope(owner, 'published') }, raw, () => {
      const now = server.sharing.publicLink(token);
      const shown = server.snapshots.current(owner, 'published')?.snapshot.widgets[widget];
      return now && now.hash === hash && now.owner === owner && now.tile === widget && shown ? null : gone();
    }, report);
  });

  // --- what is in the database, for its owner ----------------------------------------------

  app.get('/api/db', async (c) => {
    const user = c.get('user');
    const usage = usageOf(await server.accountRecords.of(user));
    const body: DbResponse = { available: false, reason: null, tables: null, bytes: null, usage, asOf: null };
    const available = await server.queries.available(user);
    // A board kept on the hub has no database yet (`present: false`).
    if (!available.ok) return c.json({ ...body, reason: available.reason, ...(available.reason === 'no_workspace' ? { present: false } : {}) } satisfies DbResponse);
    // A sleeping workspace is woken, and the look waits for it.
    await server.sleep.awake(user, 'database');
    if (!workspaceStatus(server, user).online) return c.json({ ...body, available: true, reason: 'workspace_offline' } satisfies DbResponse);
    const info = await server.queries.info(user);
    if (!info.ok) {
      if (info.status === 429) return apiError(c, 429, info.code, info.message);
      return c.json({ ...body, available: true, reason: info.code === 'workspace_offline' ? 'workspace_offline' : 'unavailable' } satisfies DbResponse);
    }
    return c.json({
      available: true,
      present: info.present,
      reason: null,
      tables: info.tables,
      bytes: info.present ? info.bytes : null,
      usage,
      asOf: info.asOf,
    } satisfies DbResponse);
  });

  // --- the runner's side --------------------------------------------------------------------

  /** Only the runner, with the workspace token; never a run token (auth.ts lets none of them here). */
  const runnerOnly = (c: Context<Env>): Response | null =>
    c.get('auth') === 'token' ? null : apiError(c, 403, 'token_not_allowed', 'only the workspace runner answers queries and reports usage');

  app.post(
    '/api/workspace/db-answers/:id',
    bodyLimit({
      maxSize: ANSWER_MAX_BODY_BYTES,
      onError: (c) => {
        // The widget hears at once that the answer was too large, instead of waiting.
        const id = c.req.param('id') ?? '';
        if (ANSWER_ID.test(id) && c.get('auth') === 'token') server.queries.tooLarge(c.get('user'), id);
        return apiError(c, 413, 'too_large', `an answer has at most ${ANSWER_MAX_BODY_BYTES} bytes; send { "error": { "code": "too_large" } } instead`);
      },
    }),
    async (c) => {
      const refused = runnerOnly(c);
      if (refused) return refused;
      const id = c.req.param('id') ?? '';
      if (!ANSWER_ID.test(id)) return apiError(c, 404, 'unknown_query', 'no question with this id is waiting for an answer');
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        raw = undefined;
      }
      const result = server.queries.answer(c.get('user'), id, raw);
      if (!result.ok) return apiError(c, result.status, result.code, result.message);
      return c.json({ ok: true });
    },
  );

  const usageLimiter = new RateLimiter(USAGE_REPORTS_PER_MINUTE, 60_000, Date.now, 10_000, 'forget');
  app.put('/api/workspace/usage', bodyMax(4096, 'a usage report is small'), async (c) => {
    const refused = runnerOnly(c);
    if (refused) return refused;
    if (!usageLimiter.take(c.get('user'))) {
      c.header('Retry-After', String(Math.max(1, Math.ceil(usageLimiter.retryAfterMs(c.get('user')) / 1000))));
      return apiError(c, 429, 'too_many_requests', 'too many usage reports for this workspace; try again in a moment');
    }
    const body = await readBody(c, usageSchema);
    if (body instanceof Response) return body;
    const user = c.get('user');
    const own = await server.accountRecords.of(user);
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    const before = usageOf(own);
    const report = { ...body, databasePresent: body.databasePresent !== false, reportedAt: new Date().toISOString() };
    if (keepUsage(own, report)) {
      // Over the allowance is a notice while it lasts; one put away shows again when it is over again.
      if ((before?.over ?? false) !== body.over) {
        if (!body.over) server.notices.forget(user, 'storage-over');
        noticesChanged(ctx.bus, user);
      }
      // Once the database appears (or is dropped), drop any cached empty query answers.
      if (before?.databasePresent !== report.databasePresent) server.queries.forget(user);
      ctx.bus.publish(user, { event: 'storage', data: {} });
      // Whether a job may start depends on it.
      ctx.bus.publish(user, { event: 'jobs', data: {} });
    }
    await own.saved();
    return c.json({ ok: true, protected: isProtected(server, own) });
  });
}
