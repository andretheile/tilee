// The workspace side of server mode: snapshot uploads, history,
// refresh status and the trigger stream for the runner, plus the owner's history, restore and
// refresh requests from the shell, and each widget's own history and its restore.

import { noticesChanged, refreshProblemsChanged } from './notice-events.ts';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { authEnded, type Env } from './auth.ts';
import { isProtected, workspaceStatus, type HubContext, type ServerParts } from './context.ts';
import { answerHub, tooManyHubEdits } from './edit-api.ts';
import { HANDOVER_PENDING, handoverOf, storeUpload, hubBoardHistory, hubWidgetHistory, isHubNativeBoard, restoreHubBoard, restoreHubWidget } from './hub-board.ts';
import { apiError, readBody, bodyMax, workspaceOffline } from './http.ts';
import { forgetLinesOfFailedRefreshes } from './now-api.ts';
import { RateLimiter } from './limiter.ts';
import { UNSHOWN } from './provisioning.ts';
import { RUNNER_ARRIVING_RETRY_MS } from './runner-uploads.ts';
import { abilitiesOf } from '@tilee/rules/abilities';
import { SNAPSHOT_MAX_BYTES } from '@tilee/rules/snapshot';
import type { UploadCheck } from './snapshots.ts';
import {
  BOARD_VIEWS,
  isSecretName,
  manifestTitle,
  saidOf,
  MAX_SECRETS,
  WIDGET_NAME_PATTERN,
  type BoardView,
  type HistoryResponse,
  type HistoryCommit,
  type RefreshStatus,
  type WidgetHistoryResponse,
} from './shared/types.ts';
import { transferOf } from './workers.ts';
import { factsOf } from '@tilee/rules/taken';
import { SCRIPT_OUTPUT_MAX, shownScriptOf } from '@tilee/rules/tile-script';
import { markedTiles, refreshAtConnector } from './connectors-api.ts';
import { own, readHistory, storedHistory, storeHistory, type HistoryAnswer, type HistoryQuestion, type HistoryUpload } from './history.ts';
import { keepRefreshStatus, mergeRefreshStatus, refreshStatus } from './refresh-status.ts';

/** The history upload with every widget's own history. */
const MAX_HISTORY_BODY_BYTES = 8 * 1024 * 1024;
/** Per account and minute, counted before the body is read. */
const SNAPSHOTS_PER_MINUTE = 30;
const HISTORIES_PER_MINUTE = 10;
const REFRESH_REPORTS_PER_MINUTE = 30;
const SHA = /^[0-9a-f]{4,64}$/;
const TRIGGER_ID = /^[0-9a-f-]{36}$/;
// JSON escaping makes the body larger than the files it carries; the file limits are exact.
const MAX_SNAPSHOT_BODY_BYTES = SNAPSHOT_MAX_BYTES * 2 + 1024 * 1024;

const isoTime = z.iso.datetime({ offset: true, error: 'must be an ISO 8601 date and time with a time zone' });


/** A runner's or a connector's report of its scripts' last runs. */
export const refreshStatusSchema = z.object({
  widgets: z
    .record(
      z.string().regex(WIDGET_NAME_PATTERN, { error: 'keys must be widget names' }),
      z.object({
        ok: z.boolean().nullable().optional(),
        lastRun: isoTime.nullable().optional(),
        lastSuccess: isoTime.nullable().optional(),
        nextRun: isoTime.nullable().optional(),
        message: z.string().optional(),
        // The code of a message that is the runner's own sentence.
        messageSaid: z.unknown().optional().transform((v) => saidOf(v)),
        // What the last run printed, for a tile that shows it.
        output: z.string().optional(),
        // Declared secrets that were not set for the last run.
        missingSecrets: z
          .array(z.string().refine(isSecretName, { error: 'missingSecrets holds secret names' }))
          .max(MAX_SECRETS, { error: `missingSecrets holds at most ${MAX_SECRETS} names` })
          .optional(),
        // When the script last ended its refresh window for the day.
        windowEnded: isoTime.optional(),
        // How many runs in a row failed, and since when; an older runner does not say it.
        failing: z.object({ times: z.number().int().min(1).max(1_000_000_000), since: isoTime }).optional(),
        // The script runs again because the person entered a secret it declares.
        retrying: z.boolean().optional(),
      }),
    )
    .refine((widgets) => Object.keys(widgets).length <= 200, { error: 'at most 200 widgets' }),
});

/** The statuses of a report, of the widgets `takes`, as the hub keeps them. */
export function refreshStatuses(widgets: z.infer<typeof refreshStatusSchema>['widgets'], takes: (name: string) => boolean): Record<string, RefreshStatus> {
  const statuses: Record<string, RefreshStatus> = {};
  for (const [name, s] of Object.entries(widgets)) {
    if (!takes(name)) continue;
    statuses[name] = {
      ok: s.ok ?? null,
      lastRun: s.lastRun ?? null,
      lastSuccess: s.lastSuccess ?? null,
      nextRun: s.nextRun ?? null,
      // The end of the error output is the useful part.
      message: (s.message ?? '').slice(-500),
    };
    // Its code only with the whole message.
    if (s.messageSaid && (s.message ?? '').length <= 500) statuses[name]!.messageSaid = s.messageSaid;
    if (s.output) statuses[name]!.output = s.output.slice(-SCRIPT_OUTPUT_MAX);
    if (s.missingSecrets && s.missingSecrets.length > 0) statuses[name]!.missingSecrets = [...new Set(s.missingSecrets)];
    if (s.windowEnded) statuses[name]!.windowEnded = new Date(s.windowEnded).toISOString();
    if (s.failing && s.ok === false) statuses[name]!.failing = s.failing;
    if (s.retrying) statuses[name]!.retrying = true;
  }
  return statuses;
}

/** The answer to a trigger, from the workspace's runner or a connector. */
export const triggerResultSchema = z.object({
  ok: z.boolean({ error: 'ok must be true or false' }),
  // A runner is not trusted, and its message reaches the hub's log and the page: control and unshown
  // characters become spaces, as in a provisioner's message, each kept as long as it was so that the
  // length still says whether the message came whole.
  message: z
    .string()
    .optional()
    .transform((s) => (s ?? '').slice(0, 2000).replace(UNSHOWN, (c) => ' '.repeat(c.length))),
  // The message's code; one that is not a code is left out.
  messageSaid: z.unknown().optional().transform((v) => saidOf(v)),
  // The name a take chose; the hub reads it of a take only.
  widget: z.unknown().optional().transform((v) => (typeof v === 'string' ? v : null)),
  // A tile's facts before an update; the hub reads them of that check only, and only facts.
  tile: z.unknown().optional().transform((v) => factsOf(v)),
  // The script of a tile; the hub reads it of `script-read` only, and passes it on.
  script: z.unknown().optional().transform((v) => shownScriptOf(v)),
});

const restoreSchema = z.object({ sha: z.string({ error: 'sha is required' }).regex(SHA, { error: 'sha must be a commit sha' }) });

export function registerWorkspaceRoutes(app: Hono<Env>, ctx: HubContext): void {
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const { bus, boards } = ctx;
  // A runner may be a stranger's software. Per account, at most 30
  // snapshots, 10 histories and 30 refresh reports a minute (the plan's numbers for the first two),
  // each counted before its body is read; at most 2 of its uploads on their way at once, within the
  // hub's room for them (runner-uploads.ts); and UPLOADS_LIMIT_MB for what they keep.
  const snapshotLimiter = new RateLimiter(SNAPSHOTS_PER_MINUTE, 60_000, Date.now, 10_000, 'forget');
  const historyLimiter = new RateLimiter(HISTORIES_PER_MINUTE, 60_000, Date.now, 10_000, 'forget');
  const refreshLimiter = new RateLimiter(REFRESH_REPORTS_PER_MINUTE, 60_000, Date.now, 10_000, 'forget');
  const tooMany = (c: Context, ms: number, what: string) => {
    c.header('Retry-After', String(Math.max(1, Math.ceil(ms / 1000))));
    return apiError(c, 429, 'too_many_requests', `too many ${what} uploads for this workspace; try again in a moment`);
  };
  const uploads = server.runnerUploads;
  /** A place for the body about to be read, or the 503 that refuses it. */
  const arrive = (c: Context<Env>, most: number): (() => void) | Response => {
    const declared = Number(c.req.header('content-length'));
    const reserve = Number.isInteger(declared) && declared >= 0 ? Math.min(declared, most) : most;
    const release = uploads.arrive(c.get('user'), reserve);
    if (release) return release;
    c.header('Retry-After', String(Math.ceil(RUNNER_ARRIVING_RETRY_MS / 1000)));
    return apiError(c, 503, 'busy', 'the hub takes in as many uploads as it can at once; send it again in a moment');
  };
  const uploadsFull = (c: Context, message: string) => apiError(c, 413, 'workspace_uploads_full', message);

  // --- snapshots -----------------------------------------------------

  // The board the hub holds, for the account's workspace to take over,
  // answered only while the mark says that it is to be handed over; `{ "handover": null }` otherwise
  // (an empty folder then starts from the template). Limited as the uploads are.
  app.get('/api/workspace/handover', async (c) => {
    const user = c.get('user');
    if (!server.hubBoards.handovers.take(user)) return tooMany(c, server.hubBoards.handovers.retryAfterMs(user), 'hand-over');
    const id = server.accounts.boardHandover(user);
    const board = id ? await handoverOf(ctx, user, id) : null;
    return c.json({ handover: id && board ? { id, files: board.files, left: board.left, fromOthers: board.fromOthers } : null });
  });

  app.put('/api/workspace/snapshot/:kind', bodyMax(MAX_SNAPSHOT_BODY_BYTES), async (c) => {
    const kind = c.req.param('kind') as BoardView;
    if (!BOARD_VIEWS.includes(kind)) return apiError(c, 404, 'unknown_snapshot', 'the snapshot kind is "draft" or "published"');
    const user = c.get('user');
    if (!snapshotLimiter.take(user)) return tooMany(c, snapshotLimiter.retryAfterMs(user), 'snapshot');
    // While the board the hub holds waits to be handed over, the
    // workspace's uploads are refused until one names the hand-over it holds; nothing is lost.
    // Refused before its body is read; storeUpload looks again right before the write.
    const handover = server.accounts.boardHandover(user);
    if (handover !== null && c.req.header('x-board-handover') !== handover) return apiError(c, HANDOVER_PENDING.status, HANDOVER_PENDING.code, HANDOVER_PENDING.message);
    const release = arrive(c, MAX_SNAPSHOT_BODY_BYTES);
    if (release instanceof Response) return release;
    let checked: UploadCheck;
    try {
      // The body is read, checked and validated in a worker (snapshots.ts,
      // checkSnapshotUpload), with the answers the route gave when it did this on the main loop.
      const body = new Uint8Array(await c.req.arrayBuffer());
      checked = await ctx.workers.run<UploadCheck>('snapshot', { body, view: kind }, transferOf(body));
    } finally {
      release();
    }
    if (!checked.ok) return apiError(c, checked.status, checked.code, checked.message);
    // In the account's queue, its token's
    // right and the hand-over looked at again right before the write.
    const stored = await storeUpload(ctx, user, kind, checked.upload, c.req.header('x-board-handover'), c.get('stillAuthorized'));
    if (!stored.ok) {
      if (stored.ended) return authEnded(ctx, c);
      if (stored.code === 'workspace_uploads_full') return uploadsFull(c, stored.message);
      // Each file the upload did not hold as handed over, with why.
      if (stored.notHeld) return c.json({ error: { code: stored.code, message: stored.message, notHeld: stored.notHeld } }, stored.status);
      return apiError(c, stored.status, stored.code, stored.message);
    }
    return c.json({ ok: true });
  });

  // --- history ----------------------------------------------------------------

  // Up to 8 MB of history is read, checked and made into what is stored in a
  // worker (history.ts), and what a route needs of it is read there too.
  const read = async (user: string, question: HistoryQuestion): Promise<HistoryAnswer> => {
    const bytes = await storedHistory(ctx.config.dataDir, user);
    return bytes ? ctx.workers.run<HistoryAnswer>('history', { read: bytes, question }, transferOf(bytes)) : readHistory(null, question);
  };
  const boardHistory = async (user: string) => (await read(user, { part: 'board' })) as Extract<HistoryAnswer, { part: 'board' }>;
  const widgetHistory = async (user: string, widget: string) => (await read(user, { part: 'widget', widget })) as Extract<HistoryAnswer, { part: 'widget' }>;

  app.put('/api/workspace/history', bodyMax(MAX_HISTORY_BODY_BYTES), async (c) => {
    const user = c.get('user');
    if (!historyLimiter.take(user)) return tooMany(c, historyLimiter.retryAfterMs(user), 'history');
    const release = arrive(c, MAX_HISTORY_BODY_BYTES);
    if (release instanceof Response) return release;
    let checked: HistoryUpload;
    try {
      const body = new Uint8Array(await c.req.arrayBuffer());
      checked = await ctx.workers.run<HistoryUpload>('history', { upload: body }, transferOf(body));
    } finally {
      release();
    }
    if (!checked.ok) return apiError(c, checked.status, checked.code, checked.message);
    const full = await uploads.refusal(user, { kind: 'history' }, checked.stored.byteLength);
    if (full) return uploadsFull(c, full);
    if (await storeHistory(ctx.config.dataDir, user, checked.stored)) bus.publish(user, { event: 'history', data: {} });
    return c.json({ ok: true });
  });

  app.get('/api/history', async (c) => {
    const user = c.get('user');
    // A board on the hub shows its own kept states, nothing else.
    if (isHubNativeBoard(server, user)) return c.json(await hubBoardHistory(ctx, user));
    const history = await boardHistory(user);
    const body: HistoryResponse = {
      head: history.head,
      commits: history.commits,
      workspace: workspaceStatus(server, user),
      removedWidgets: history.removedWidgets,
    };
    return c.json(body);
  });

  // --- a widget's own history: the owner's session only ----------------------------

  app.get('/api/widgets/:name/history', async (c) => {
    const name = c.req.param('name') ?? '';
    if (!WIDGET_NAME_PATTERN.test(name)) return invalidWidgetName(c);
    const user = c.get('user');
    if (isHubNativeBoard(server, user)) {
      const history = await hubWidgetHistory(ctx, user, name);
      return history ? c.json(history) : unknownWidget(c, name);
    }
    const { commits, removed } = await widgetHistory(user, name);
    if (!commits || commits.length === 0) return unknownWidget(c, name);
    const draft = removed ? null : await boards.load(user, 'draft');
    const manifest = own(draft?.widgets, name)?.manifest ?? (removed ? null : own((await boards.load(user, 'published')).widgets, name)?.manifest);
    const body: WidgetHistoryResponse = {
      widget: name,
      // A tile there by its title in the account's language; a removed one by the title the workspace's history read in git.
      title: (manifest ? manifestTitle(manifest, server.accounts.language(user) ?? 'en') : null) ?? removed?.title ?? name,
      onBoard: !removed,
      dataVersion: removed ? null : (manifest?.dataVersion ?? commits[0]?.dataVersion ?? null),
      commits,
    };
    return c.json(body);
  });

  app.post('/api/widgets/:name/history/restore', bodyMax(16 * 1024), async (c) => {
    const name = c.req.param('name') ?? '';
    if (!WIDGET_NAME_PATTERN.test(name)) return invalidWidgetName(c);
    const body = await readBody(c, restoreSchema);
    if (body instanceof Response) return body;
    const user = c.get('user');
    if (isHubNativeBoard(server, user)) {
      const limited = tooManyHubEdits(c, ctx, user);
      if (limited) return limited;
      const answered = answerHub(c, ctx, await restoreHubWidget(ctx, user, name, body.sha, c.get('stillAuthorized')));
      if (answered) return answered;
    }
    const { commits } = await widgetHistory(user, name);
    if (!commits || commits.length === 0) return unknownWidget(c, name);
    // One of that widget's commits: the full sha, or 7 or more characters of exactly one.
    const commit = oneOf(commits, body.sha);
    if (!commit) return apiError(c, 404, 'unknown_commit', `the history of widget "${name}" has no commit ${body.sha}`);
    // A sleeping workspace is woken, and the restore waits for it.
    await server.sleep.awake(user, 'restore');
    const trigger = server.triggers.send(user, { type: 'restore', sha: commit.sha, widget: name });
    if (!trigger) return workspaceOffline(c);
    return c.json({ trigger: trigger.id }, 202);
  });

  app.post('/api/history/restore', bodyMax(16 * 1024), async (c) => {
    const body = await readBody(c, restoreSchema);
    if (body instanceof Response) return body;
    const user = c.get('user');
    if (isHubNativeBoard(server, user)) {
      const limited = tooManyHubEdits(c, ctx, user);
      if (limited) return limited;
      const answered = answerHub(c, ctx, await restoreHubBoard(ctx, user, body.sha, c.get('stillAuthorized')));
      if (answered) return answered;
    }
    const { commits } = await boardHistory(user);
    const commit = oneOf(commits, body.sha);
    if (!commit) return apiError(c, 404, 'unknown_commit', `the history has no commit ${body.sha}`);
    await server.sleep.awake(user, 'restore');
    const trigger = server.triggers.send(user, { type: 'restore', sha: commit.sha });
    if (!trigger) return workspaceOffline(c);
    return c.json({ trigger: trigger.id }, 202);
  });

  // --- refresh ----------------------------------------------------------------

  // A report keeps a row only for a widget of the account's
  // draft (at most 200, as a board has), rows of widgets that left go, and only what changed is sent
  // to the account's pages. 30 reports a minute, counted before the body is read.
  app.put('/api/workspace/refresh-status', bodyMax(4 * 1024 * 1024), async (c) => {
    const user = c.get('user');
    if (!refreshLimiter.take(user)) return tooMany(c, refreshLimiter.retryAfterMs(user), 'refresh status');
    const body = await readBody(c, refreshStatusSchema);
    if (body instanceof Response) return body;
    const draft = new Set((await server.snapshots.get(user, 'draft'))?.snapshot.widgetDirs ?? []);
    // A tile that runs at a connector has its status from there, never from the workspace.
    const atConnector = await markedTiles(server, user);
    const statuses = refreshStatuses(body.widgets, (name) => draft.has(name) && !atConnector.has(name));
    const records = await server.accountRecords.of(user);
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    keepRefreshStatus(records, [...draft]);
    const before = refreshStatus(records);
    const changed = mergeRefreshStatus(records, statuses);
    await records.saved();
    if (Object.keys(changed).length > 0) bus.publish(user, { event: 'refresh', data: { widgets: changed } });
    await forgetLinesOfFailedRefreshes(ctx, user, changed);
    // Only a tile whose refresh turns into a problem, or out of one, changes the notices; not every run.
    if (refreshProblemsChanged(before, changed)) noticesChanged(bus, user);
    // The account's time zone, in which the refresh windows are: a change reaches the runner here.
    return c.json({ ok: true, timezone: server.routines.timezone(user), language: server.accounts.language(user) ?? 'en' });
  });

  // What the hub kept of the runner's last report, for a runner that starts
  // again (it may have slept): a script runs at its start only when its time has passed. With the
  // account's time zone, in which the refresh windows are.
  // The account's language beside it, which scripts and jobs get as BOARD_LANGUAGE (English for an
  // account that never chose one).
  app.get('/api/workspace/refresh-status', async (c) => c.json({ widgets: refreshStatus(await server.accountRecords.of(c.get('user'))), timezone: server.routines.timezone(c.get('user')), language: server.accounts.language(c.get('user')) ?? 'en' }));

  // The page, the workspace token, and a builder run's token (`bin/board refresh`).
  // With `?wait=1` the answer comes once the script has finished, with its result, so
  // that the builder can test a script without ever holding a value: 200 { trigger, ok, message },
  // or 504 refresh_timeout when the workspace did not answer in time.
  app.post('/api/workspace/refresh/:widget', async (c) => {
    const name = c.req.param('widget') ?? '';
    if (!WIDGET_NAME_PATTERN.test(name)) {
      return apiError(c, 400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
    }
    const user = c.get('user');
    if (!(await boards.widgetExists(user, name))) {
      return apiError(c, 404, 'unknown_widget', `there is no widget "${name}" in the workspace (widgets/${name}/)`);
    }
    // A tile that runs at a connector runs there or nowhere, never in the workspace.
    const atConnector = await refreshAtConnector(c, ctx, user, name);
    if (atConnector) return atConnector;
    const draft = await boards.load(user, 'draft');
    if (!draft.widgets[name]?.manifest.refresh) {
      return apiError(c, 409, 'no_refresh_script', `widgets/${name}/widget.json has no refresh script`);
    }
    // The page's refresh wakes a sleeping workspace and waits for it; a
    // runner's own token comes from a workspace that is awake.
    if (c.get('auth') === 'session') await server.sleep.awake(user, 'refresh');
    const trigger = server.triggers.send(user, { type: 'refresh', widget: name });
    if (!trigger) return workspaceOffline(c);
    const settled = c.req.query('wait') === '1' ? server.triggers.settled(user, trigger.id) : null;
    if (!settled) return c.json({ trigger: trigger.id }, 202);
    const { outcome, timedOut } = await settled;
    if (timedOut) return apiError(c, 504, 'refresh_timeout', 'the workspace did not answer within the time limit; look at bin/board check and the tile');
    return c.json({ trigger: trigger.id, ok: outcome.ok, message: outcome.message });
  });

  // --- the runner's connection ------------------------------------------------

  app.get('/api/workspace/triggers', async (c) => {
    const user = c.get('user');
    const own = await server.accountRecords.of(user);
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    return ctx.live.answer(c, {
      subscribe: ({ send, close }) => {
        server.runnersSeen.touch(user, true);
        const disconnect = server.triggers.connect(user, { send: (trigger) => send({ event: 'trigger', data: trigger }), close: () => close(), knows: abilitiesOf(c.req.header('x-board-knows')) });
        // A workspace a provisioner made is ready when its runner connects.
        server.provisioning?.runnerConnected(user);
        // The person's tables for the assistant, at every connection, the empty list too.
        server.tablesAndKept.connected(own);
        // The values of the projects' settings, at every connection.
        server.projectSettings.connected(own);
        // The admin CLI revokes or replaces tokens from another process; the stream ends once the
        // token it was opened with is no longer the user's. It also marks a
        // workspace as running with separate users, or takes the mark away:
        // an open page follows that without a reload. A change is looked for against what the page was
        // last told (untold), also by the runner's report: compared with what this stream saw at its
        // start, a report that told the page "protected" and a mark taken away before the next look
        // would show no change, and the page would never hear that the mark went.
        const tokenHash = c.get('tokenHash') ?? '';
        const atConnect = isProtected(server, own);
        const check = setInterval(() => {
          // Also while its account, being deleted, waits for its `logout` answers.
          if (!server.accounts.holdsToken(user, tokenHash, true)) close();
          if (!server.secretReports.untold(own, atConnect)) return;
          bus.publish(user, { event: 'secrets', data: {} });
          bus.publish(user, { event: 'agents', data: {} });
        }, server.tokenCheckMs);
        check.unref();
        return () => {
          clearInterval(check);
          server.runnersSeen.touch(user, true);
          disconnect();
        };
      },
      onKeepalive: () => server.runnersSeen.touch(user),
    });
  });

  app.post('/api/workspace/triggers/:id/result', bodyMax(64 * 1024), async (c) => {
    const id = c.req.param('id') ?? '';
    const body = await readBody(c, triggerResultSchema);
    if (body instanceof Response) return body;
    // A code goes with the message only when the message came whole.
    if (!TRIGGER_ID.test(id) || !server.triggers.answer(c.get('user'), id, body.ok, body.message, body.message.length < 2000 ? body.messageSaid : null, body)) {
      return apiError(c, 404, 'unknown_trigger', 'no trigger with this id is waiting for an answer (it may have timed out)');
    }
    return c.json({ ok: true });
  });
}


/** The commit `sha` names: the full sha, or a prefix of at least 7 characters that names exactly one commit. */
function oneOf<T extends Pick<HistoryCommit, 'sha'>>(commits: readonly T[], sha: string): T | undefined {
  const matches = commits.filter((commit) => commit.sha === sha || (sha.length >= 7 && commit.sha.startsWith(sha)));
  return matches.find((m) => m.sha === sha) ?? (matches.length === 1 ? matches[0] : undefined);
}

function invalidWidgetName(c: Context): Response {
  return apiError(c, 400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
}

function unknownWidget(c: Context, name: string): Response {
  return apiError(c, 404, 'unknown_widget', `the workspace has reported no history of a widget "${name}" (widgets/${name}/)`);
}
