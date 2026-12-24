// The shell origin: hub API and, in production, the built shell.

import { hasOwnPage, tileReach } from '@tilee/rules/tile-kinds';
import { handleOf } from './account-ids.ts';
import { registerChannelRoutes } from './channels-api.ts';
import { shownRevision } from './given-files.ts';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { registerAccountRoutes } from './account-api.ts';
import type { Records } from './account-records.ts';
import { registerAdminRoutes } from './admin-api.ts';
import { ADMIN_STREAM } from './invitations.ts';
import { registerOnboardingRoutes } from './onboarding-api.ts';
import { registerAgentRoutes } from './agents-api.ts';
import { registerCheckRoutes } from './checks-api.ts';
import { registerAssetRoutes } from './assets-api.ts';
import { registerGivenFileRoutes } from './given-files-api.ts';
import { registerEditRoutes } from './edit-api.ts';
import { authEnded, authMiddleware, boardTokenGuard, runTokenMayWriteShared, sourceTokenGuard, writerOfRequest, type Env } from './auth.ts';
import { registerPublishIntake, registerSourceRoutes } from './publish-api.ts';
import { registerChatRoutes } from './chat-api.ts';
import { registerConnectRoutes } from './connect-api.ts';
import { registerContentsRoutes } from './contents-api.ts';
import { registerIntakeRoutes } from './intakes-api.ts';
import { registerProposedRoutes } from './proposed-api.ts';
import { registerQueryRoutes } from './db-api.ts';
import { registerNotesRoutes } from './notes-api.ts';
import { registerTablesAndKeptRoutes } from './tables-and-kept.ts';
import { registerJobRoutes } from './jobs-api.ts';
import { registerEmbedRoutes } from './embed-api.ts';
import { libraryFinder, registerLibraryRoutes } from './library-api.ts';
import { errorScope, widgetUrl, workspaceStatus, type HubContext } from './context.ts';
import { shellHostGuard } from './hosts.ts';
import { ownerFull, writeData } from './data-write.ts';
import { apiError, baseParam, bodyMax } from './http.ts';
import { NO_SNAPSHOT_MESSAGE } from './boards.ts';
import { boardNow, boardNowLines } from './now.ts';
import { registerNowRoutes } from './now-api.ts';
import { registerPageRoutes } from './pages-api.ts';
import { registerVisitorGallery } from './visitors-gallery.ts';
import { pageRouteLimit, publicGuard, publicLimiter, registerPublicRoutes } from './public-api.ts';
import { BusyError } from './workers.ts';
import { RateLimiter } from './limiter.ts';

/** Widget data a workspace writes, per account and minute. */
const WORKSPACE_DATA_WRITES_PER_MINUTE = 120;
import { registerPushIntake, registerPushRoutes } from './push-api.ts';
import { registerArrangeRoutes } from './arrange-api.ts';
import { registerFitRoutes } from './fits-api.ts';
import { registerRoutineRoutes } from './routines-api.ts';
import { registerSecretRoutes } from './secrets-api.ts';
import { registerMailboxRoutes } from './mailboxes-api.ts';
import { connectorMayData, connectorProblems, registerConnectorRoutes, tileRunInfos } from './connectors-api.ts';
import { problemOf, say } from './said.ts';
import { boardFrameHosts, dataBody, embedInfo, resolveReferences } from './shares.ts';
import { isEmptyAudience } from './sharing.ts';
import { registerSharingRoutes } from './sharing-api.ts';
import { registerOtherServerRoutes, registerServersIntake } from './other-servers-api.ts';
import { registerShownRoutes } from './shown-api.ts';
import { registerPeopleRoutes } from './people-api.ts';
import { registerAskRoutes } from './asks-api.ts';
import { byThemself, lookedToo, registerTileNewsRoutes } from './tile-news-api.ts';
import { sendPageBuild } from './page-build.ts';
import { madeForPeople, peopleInfo, whosePage } from './people.ts';
import { sessionStream } from './session-streams.ts';
import { isPageRoute, MANIFEST_PATH, serveManifest, serveShell } from './static.ts';
import {
  allPinnedWidgets,
  BOARD_VIEWS,
  cleanEventNote,
  WIDGET_NAME_PATTERN,
  type BoardResponse,
  type BoardView,
  type CheckResponse,
  type Problem,
  type RefreshStatus,
  type WidgetInfo,
} from './shared/types.ts';
import { registerUploadRoutes } from './uploads-api.ts';
import { registerWorkspaceRoutes } from './workspace-api.ts';
import { registerSiteRoutes } from './sites-api.ts';
import { registerExportRoutes } from './export-api.ts';
import { ownSiteInfo, siteProblems } from './site-server.ts';
import { tilePages } from './tile-libraries.ts';
import type { WorkspaceSnapshot } from './workspace.ts';
import { registerProjectRoutes } from './projects-api.ts';
import { registerNoticeRoutes } from './notices-api.ts';
import { registerPlaybookRoutes } from './playbooks-api.ts';
import { registerScriptRoutes } from './scripts-api.ts';
import { isHubNativeBoard } from './hub-board.ts';
import { newerVersions } from './tile-updates.ts';
import { registerOauthIntake, registerOauthRoutes } from './oauth-api.ts';
import { registerMcpIntake } from './mcp-api.ts';
import { refreshStatus } from './refresh-status.ts';

const MAX_ERROR_REPORT_BYTES = 64 * 1024;
/** What `GET /api/check` says of an error a published widget's page reported. */
export const PUBLISHED_ERROR_TEXT = "its page reported an error while it ran; the widget is published by its source, whose text is not shown";

const NOT_RUN_YET: RefreshStatus = { ok: null, lastRun: null, lastSuccess: null, nextRun: null, message: '' };

const errorReportSchema = z.object({
  widget: z.string().regex(WIDGET_NAME_PATTERN),
  message: z.string().transform((s) => s.slice(0, 2000)),
  stack: z
    .string()
    .optional()
    .transform((s) => (s ?? '').slice(0, 8000)),
  view: z.enum(BOARD_VIEWS as [BoardView, ...BoardView[]]).optional(),
});

export function createShellApp(ctx: HubContext): Hono<Env> {
  const { config, boards } = ctx;
  const app = new Hono<Env>();

  // The provisioner's paths are served on the Unix socket alone
  // (provisioner-api.ts); here they do not exist, before anything else is looked at.
  // Before the API's `no-store` below, so it sends that header itself: every answer under /api/ has it.
  const noProvisioner = (c: Context) => {
    c.header('Cache-Control', 'no-store');
    return apiError(c, 404, 'not_found', `no endpoint ${c.req.method} ${c.req.path}`);
  };
  // A source's token opens its three publish paths and nothing else,
  // on every path of this app, before anything else is looked at.
  app.use('*', sourceTokenGuard((c, message) => apiError(c, 403, 'token_not_allowed', message)));
  app.all('/api/provisioner', noProvisioner);
  app.all('/api/provisioner/*', noProvisioner);

  app.use('*', shellHostGuard(config));
  // No path that needs no sign-in takes a token of this board, so that
  // a run cannot hand anything to another user through the hub. Before everything else, the push
  // intake and the limits of the public paths included.
  app.use('*', boardTokenGuard(ctx, (c, message) => apiError(c, 403, 'token_not_allowed', message)));

  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
    if (c.res.status === 429) ctx.server?.events?.tell('request.limited', { account: c.get('user') || null });
  });
  // Public links: the limit applies before anything else is looked at. One
  // table of client addresses for every public path, the page of a handle included.
  const limiter = publicLimiter();
  const guard = publicGuard(ctx, limiter);
  app.use('/api/public/*', guard);
  app.use('/p/*', guard);
  // Pages are anonymous paths too, limited the same way.
  app.use('/api/pages/*', guard);
  app.use('/api/explore', guard);
  // The probe of a check is a public path too.
  app.use('/api/probe/*', guard);
  // Push addresses: a public path judged by its token alone, before the
  // sign-in check, so that no cookie, bearer token or Origin sent with a push is looked at.
  registerPushIntake(app, ctx, guard);
  // A source's publish: judged by its own token alone, with the same guard.
  registerPublishIntake(app, ctx, guard);
  // The gallery for visitors, on a hub with open registration: before the sign-in check, so that no
  // cookie is read or set on its paths.
  registerVisitorGallery(app, ctx, guard);
  // Messages of other Tilee servers, only while SERVERS is on: judged by their signatures.
  registerServersIntake(app, ctx);
  // Apps with access, only while MCP is on: the authorization server's documents and endpoints for
  // apps, and the MCP endpoint, each judged by its own credentials, before the sign-in check.
  registerOauthIntake(app, ctx);
  registerMcpIntake(app, ctx);
  app.use('/api/*', authMiddleware(ctx, apiError));

  // Healthy while the hub answers; it says no more than that to anyone, and the commit the image was
  // built from if the build named one (REVISION), which a deployment waits for.
  const healthy = config.revision ? { ok: true, revision: config.revision } : { ok: true };
  app.get('/api/health', (c) => c.json(healthy));

  registerAccountRoutes(app, ctx);
  // Letting an app in, and the apps a person let in: a session's (apps with access).
  registerOauthRoutes(app, ctx);
  // Invitations from the page and the first visit.
  registerAdminRoutes(app, ctx);
  registerOnboardingRoutes(app, ctx);
  registerWorkspaceRoutes(app, ctx);
  // The runner's upload of the workspace's sites.
  registerSiteRoutes(app, ctx);
  // Taking one's tiles along: the person's download, and the runner's files for it.
  registerExportRoutes(app, ctx);
  // External repository projects and owner-approved updates.
  registerProjectRoutes(app, ctx);
  // Before sharing and pages: their read-only catch-alls would answer a widget's query.
  registerQueryRoutes(app, ctx);
  // The tables an assistant may write, and the kept originals.
  registerTablesAndKeptRoutes(app, ctx);
  // What the person's assistants know, for the person.
  registerNotesRoutes(app, ctx);
  registerShownRoutes(app, ctx);
  registerJobRoutes(app, ctx);
  // What a workspace (its token or a run's), a connector or an app the person let in writes is held to
  // a rate, its own widgets' data and the data of widgets others share with its user in one count,
  // taken before the body is read; a person's own writes are not.
  const workspaceDataWrites = new RateLimiter(WORKSPACE_DATA_WRITES_PER_MINUTE, 60_000, Date.now, 10_000, 'forget');
  const workspaceWriteRate = (c: Context<Env>): Response | null => {
    const writer = c.get('auth');
    if ((writer !== 'token' && writer !== 'run' && writer !== 'connector' && writer !== 'mcp') || workspaceDataWrites.take(c.get('user'))) return null;
    c.header('Retry-After', String(Math.max(1, Math.ceil(workspaceDataWrites.retryAfterMs(c.get('user')) / 1000))));
    return apiError(c, 429, 'too_many_requests', `a workspace writes widget data at most ${WORKSPACE_DATA_WRITES_PER_MINUTE} times a minute; try again in a moment`);
  };
  registerSharingRoutes(app, ctx, workspaceWriteRate);
  registerOtherServerRoutes(app, ctx);
  // What a tile's data was before, for its owner, and putting it back.
  registerContentsRoutes(app, ctx, workspaceWriteRate);
  // What the assistant proposes to put into a tile, and the person's answer.
  registerProposedRoutes(app, ctx, workspaceWriteRate);
  // A file for a tile that knows its kind: read in the workspace without AI, and proposed.
  registerIntakeRoutes(app, ctx, workspaceWriteRate);
  // A tile that knows its people.
  registerPeopleRoutes(app, ctx);
  // Questions to the people who have a tile.
  registerAskRoutes(app, ctx);
  // What others changed in a tile since the person last looked.
  registerTileNewsRoutes(app, ctx);
  registerPublicRoutes(app, ctx);
  registerPageRoutes(app, ctx);
  registerAgentRoutes(app, ctx);
  registerCheckRoutes(app, ctx);
  // Before the chat's own routes: files attached to a message.
  registerUploadRoutes(app, ctx);
  registerChatRoutes(app, ctx);
  registerChannelRoutes(app, ctx);
  registerNowRoutes(app, ctx);
  registerFitRoutes(app, ctx);
  registerRoutineRoutes(app, ctx);
  // The board that arranges itself: the summary and the order of the arranging routine's run, the person's way back.
  registerArrangeRoutes(app, ctx);
  registerAssetRoutes(app, ctx);
  registerGivenFileRoutes(app, ctx);
  registerEditRoutes(app, ctx);
  registerSecretRoutes(app, ctx);
  registerMailboxRoutes(app, ctx);
  // Connectors: the person's settings and yes, the workspace's tiles' files, the connector's own paths.
  registerConnectorRoutes(app, ctx);
  registerConnectRoutes(app, ctx);
  registerPushRoutes(app, ctx);
  // Settings' sources and the runner's way to what they publish.
  registerSourceRoutes(app, ctx);
  // Finding one's own widgets by meaning, and the library's entries beside them.
  registerEmbedRoutes(app, ctx, libraryFinder(ctx));
  // The library and the gallery.
  registerLibraryRoutes(app, ctx);
  // The notices panel: what waits, what is broken, what is new.
  registerNoticeRoutes(app, ctx);
  // The tiles' instructions for the assistant: read, and switched off and on, by their owner only.
  registerPlaybookRoutes(app, ctx);
  registerScriptRoutes(app, ctx);

  /** `?view=` in server mode: `draft` (the owner's default) or `published`. Local mode has one view. */
  const viewParam = (c: Context<Env>): BoardView | Response => {
    const view = c.req.query('view');
    if (!ctx.server || view === undefined) return 'draft';
    if ((BOARD_VIEWS as readonly string[]).includes(view)) return view as BoardView;
    return apiError(c, 400, 'invalid_view', 'view is "draft" or "published"');
  };

  app.get('/api/board', async (c) => {
    const user = c.get('user');
    const view = viewParam(c);
    if (typeof view !== 'string') return view;
    const snapshot = await boards.load(user, view);
    // The Now zone is data, shown as board.now.
    const today = await ctx.store.today(user);
    const board = { ...snapshot.board, now: boardNow(ctx, today) };
    const own = await ctx.server?.accountRecords.of(user);
    const statuses = own ? refreshStatus(own) : {};
    const kept = ctx.server && own ? ctx.server.routines.byWidget(own) : new Map();
    // The user's own tiles that know their people, and those the share dialog
    // offers the switch for, decided on the published board in either view.
    const switched = ctx.server ? ctx.server.people.switches(user) : new Map();
    const publishedWidgets = ctx.server ? ((await ctx.server.snapshots.get(user, 'published'))?.snapshot.widgets ?? {}) : {};
    // Where the tiles that run at a connector stand, by the published view.
    const atConnector = ctx.server ? await tileRunInfos(ctx.server, user) : new Map();
    // The owner's working board in a workspace: whose tiles' sources have a newer version, one lookup per kind.
    const updates = ctx.server && view === 'draft' && !isHubNativeBoard(ctx.server, user) ? newerVersions(ctx.server, snapshot.widgets) : new Map<string, { to: number | null }>();
    // Which tiles have instructions for the assistant, on the owner's working board only.
    const playbooks = ctx.server && view === 'draft' && !isHubNativeBoard(ctx.server, user) ? ctx.server.playbooks.states(user, snapshot) : new Map<string, 'on' | 'off'>();
    const widgets: Record<string, WidgetInfo> = {};
    for (const [name, widget] of Object.entries(snapshot.widgets)) {
      // A widget's pictures are part of what its frame shows.
      const info: WidgetInfo = { manifest: widget.manifest, revision: shownRevision(ctx.server?.givenFiles, user, name, widget.revision), url: widgetUrl(ctx, user, name, view) };
      // The page draws what the assistant knows and what a script printed itself: there is no document to frame.
      if (widget.manifest.kind === 'memory' || widget.manifest.kind === 'script') info.url = '';
      // An embed frames its address once the user allowed its host.
      if (widget.manifest.kind === 'embed' && widget.manifest.embed) {
        const embed = ctx.server ? embedInfo(ctx.server, user, widget.manifest) : null;
        info.embed = embed ?? { url: widget.manifest.embed.url, host: new URL(widget.manifest.embed.url).host, allowed: false };
        info.url = info.embed.allowed ? info.embed.url : '';
      }
      // A site is shown at its owner's address of this view; its own state is in the revision.
      if (widget.manifest.kind === 'site' && ctx.server) Object.assign(info, await ownSiteInfo(ctx, user, view, widget.manifest, widget.revision));
      if (ctx.server && widget.manifest.refresh) info.refresh = statuses[name] ?? NOT_RUN_YET;
      const runsAt = atConnector.get(name);
      if (runsAt) info.runsAt = runsAt;
      // The routine that keeps it current.
      const routine = kept.get(name);
      if (routine) {
        info.routine = { id: routine.id, title: routine.title, enabled: routine.enabled, approved: routine.approved, lastRun: routine.lastRun, nextRun: routine.nextRun };
        // It came due and waits for its turn behind another routine's run.
        if (routine.waitingSince) info.routine.waitingSince = routine.waitingSince;
      }
      const people = switched.has(name) ? peopleInfo(ctx, user, name, user) : undefined;
      if (people) info.people = people;
      const published = publishedWidgets[name]?.manifest;
      if (published && madeForPeople(published)) {
        const { author } = whosePage(ctx, user, name, published);
        info.peopleOffer = author ? { author } : {};
      }
      const update = updates.get(name);
      if (update) info.update = update;
      const playbook = playbooks.get(name);
      if (playbook) info.playbook = playbook;
      widgets[name] = info;
    }
    // Widgets other users share, referenced as @owner/name.
    const references = await resolveReferences(ctx, user, board);
    Object.assign(widgets, references.widgets);
    // What others changed in a tile, for the person themself; `?visit=1`: the page begins a visit.
    if (ctx.server && view === 'draft' && byThemself(c)) await ctx.server.tileNews.addTo(user, widgets, c.req.query('visit') === '1');
    const body: BoardResponse = {
      appName: config.appName,
      mode: config.mode,
      user: ctx.server ? handleOf(ctx.server.db, user) : user,
      widgetOrigin: config.widgetOrigin,
      board,
      theme: snapshot.theme,
      widgets,
      nowLines: await boardNowLines(ctx, user, today, board.pinned, (widget) => (Object.hasOwn(widgets, widget) ? (widgets[widget]!.shared?.access ?? 'edit') : null), view === 'draft'),
      nowNote: ctx.nowZone.note(today),
      problems: [
        ...snapshot.problems,
        ...references.problems,
        ...(await siteProblems(ctx, user, view, snapshot)),
        ...(await libraryProblems(ctx, user, view, snapshot)),
        ...(ctx.server ? await connectorProblems(ctx.server, user) : []),
      ],
    };
    if (Object.keys(references.ended).length > 0) body.ended = references.ended;
    if (ctx.server) {
      body.view = view;
      body.hasUnpublishedChanges = await ctx.server.snapshots.differ(user);
      body.workspace = workspaceStatus(ctx.server, user);
      body.frameHosts = await boardFrameHosts(ctx, user);
      body.pages = config.pages;
      if (ctx.server.proposals) body.galleryProposals = true;
      // A tile's lines can go to the phone while Telegram is paired or a device has notifications.
      if (own && ctx.server.channels.phoneReachable(user)) {
        // The working board says which tiles are on it: a switch of a tile that left it, or whose share ended, goes.
        const known = !snapshot.problems.some((p) => p.message === NO_SNAPSHOT_MESSAGE);
        if (view === 'draft' && known) ctx.server.lineTells.keepOnly(own, allPinnedWidgets(board.pinned).filter((w) => Object.hasOwn(widgets, w)));
        body.phone = ctx.server.lineTells.state(own);
      }
      // Today's order of the board, on the owner's own working board alone.
      const arranged = view === 'draft' && c.get('auth') === 'session' ? ctx.server.arranged.shown(user, today) : null;
      if (arranged) body.arranged = arranged;
    }
    return c.json(body);
  });

  /** Validates `:widget` and checks that it exists in the user's workspace. */
  const widgetParam = async (c: Context<Env>): Promise<string | Response> => {
    const name = c.req.param('widget') ?? '';
    if (!WIDGET_NAME_PATTERN.test(name)) {
      return apiError(c, 400, 'invalid_widget_name', 'widget names are lowercase letters, digits and hyphens, at most 40 characters');
    }
    // An app the person let in learns nothing of what the assistant knows, not even that it has a tile.
    if (!(await boards.widgetExists(c.get('user'), name)) || (c.get('auth') === 'mcp' && (await keptBack(c, name)))) {
      return apiError(c, 404, 'unknown_widget', `there is no widget "${name}" in the workspace (widgets/${name}/)`);
    }
    return name;
  };

  /**
   * Whether the tile holds nothing here and nobody but its owner ever gets it: what the assistant knows.
   * What the hub may still keep under its name, from a tile that was there before, is not given for it.
   */
  const keptBack = async (c: Context<Env>, name: string): Promise<boolean> => tileReach((await boards.load(c.get('user'), 'draft')).widgets[name]?.manifest) === 'owner';

  /** A connector reads and writes only the tiles it runs with the person's yes. */
  const connectorRight = async (c: Context<Env>, name: string): Promise<Response | null> => {
    const connector = c.get('connector');
    if (c.get('auth') !== 'connector' || !connector || !ctx.server) return null;
    if (await connectorMayData(ctx.server, c.get('user'), connector.id, name)) return null;
    return apiError(c, 403, 'not_this_connector', `the connector does not run "${name}" with the user's yes to its current files`);
  };

  app.get('/api/data/:widget', async (c) => {
    const name = await widgetParam(c);
    if (typeof name !== 'string') return name;
    const refused = await connectorRight(c, name);
    if (refused) return refused;
    if (await keptBack(c, name)) return c.json(dataBody(ctx, null, true));
    // The owner sees who changed it, editors included.
    return c.json(dataBody(ctx, await ctx.store.get(c.get('user'), name), true, { owner: c.get('user'), widget: name }));
  });

  /**
   * Whether the request may write `name` of its own user, right now:
   * its authentication still holds, and a run token may write a widget that is shared only as
   * auth.ts decides: a builder's and an assistant's in a chat may, a routine's only where the user
   * let it. An app the person let in writes a shared one only while every run of the account that
   * is going may (Rule R, mcp-rights.ts): it could be that run, through the same vendor account.
   * Asked before the body is read and again at the moment of the write. `own`: the user's records, for a
   * run and an app, whose right a routine may decide.
   */
  const ownRight = (c: Context<Env>, own: Records | null, name: string): Response | null => {
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    const user = c.get('user');
    const routineOf = (id: string | null | undefined) => (own && id ? ctx.server!.routines.get(own, id) : null);
    if (c.get('auth') === 'mcp' && ctx.server && !isEmptyAudience(ctx.server.sharing.audience(user, name))) {
      const server = ctx.server;
      const held = server.chat.runningRuns(user).find((run) => !runTokenMayWriteShared(run, routineOf(run.routine), name));
      if (held) {
        return apiError(c, 409, 'held_by_run', `"${name}" is shared, and a routine's run of this board is going that may not change it; while it runs an app may only do what that run may, so nothing was done: try again when it has ended`);
      }
    }
    if (c.get('auth') === 'run' && ctx.server && !isEmptyAudience(ctx.server.sharing.audience(user, name))) {
      const run = c.get('run');
      const routine = routineOf(run?.routine);
      if (!run || !runTokenMayWriteShared(run, routine, name)) {
        return apiError(
          c,
          403,
          'shared_widget',
          routine
            ? `"${name}" is shared, and the user has not let the routine "${routine.title}" write it; ask with "wantsWrites" (bin/board routine add --wants-write ${name})`
            : `"${name}" is shared, and the routine of this run is gone, so it may not change its data`,
        );
      }
    }
    return null;
  };

  app.put('/api/data/:widget', async (c) => {
    const tooMany = workspaceWriteRate(c);
    if (tooMany) return tooMany;
    const name = await widgetParam(c);
    if (typeof name !== 'string') return name;
    const refused = await connectorRight(c, name);
    if (refused) return refused;
    if (await keptBack(c, name)) return apiError(c, 409, 'no_contents', `"${name}" shows what the assistant knows and has no data of its own; nothing is kept for it here`);
    const base = baseParam(c);
    if (base instanceof Response) return base;
    const user = c.get('user');
    // A person in a browser is recorded as who changed it; a script or an agent is not. Local mode
    // cannot tell the two apart, so it records nobody.
    const by = c.get('auth') === 'session' ? user : null;
    const own = ctx.server && ['run', 'mcp'].includes(c.get('auth')) ? await ctx.server.accountRecords.of(user) : null;
    const written = await writeData(ctx, c, { owner: user, widget: name, by, writer: writerOfRequest(c), base, named: true, right: () => ownRight(c, own, name), full: ownerFull });
    if (written instanceof Response) return written;
    lookedToo(ctx, c, name, written.answer.updatedAt);
    // A script that changed rows says so by writing the widget's data, and the
    // widget, hearing board.onData, asks again. A write from the workspace (a script's or an agent's
    // token) therefore forgets the answers the hub keeps in memory for 10 seconds, so that the
    // widget gets the new rows. A write from the page changes no database and keeps them.
    if (c.get('auth') === 'token' || c.get('auth') === 'run' || c.get('auth') === 'connector') ctx.server?.queries.forget(user);
    return c.json(written.answer);
  });

  app.get('/api/events', (c) => {
    const user = c.get('user');
    // The stream belongs to its session: it ends when the session ends or no
    // longer acts for this account, and a person has at most 12 at once.
    const owned = sessionStream(ctx.sessionStreams, { person: c.get('actor') || user, session: c.get('session') ?? '', account: user, counted: true });
    return ctx.live.answer(c, {
      subscribe: ({ send, sendMany, close }) => {
        const release = owned.attach(close);
        // Which page the hub serves, for a page that was loaded from another build.
        sendPageBuild(config, send);
        const sessionHash = c.get('session');
        const enrichEvent = (event: import('./shared/types.ts').HubEvent): import('./shared/types.ts').HubEvent => {
          if (!ctx.server || event.event !== 'chat' || !('message' in event.data)) return event;
          const msg = event.data.message;
          if (msg.role !== 'agent' && msg.notice !== 'told') return event;
          const files = ctx.server.givenFiles.resolveRefsForChat(user, msg.text, sessionHash, ctx.server.sealer, config.widgetOrigin);
          if (files.length === 0) return event;
          return { event: 'chat', data: { ...event.data, message: { ...msg, files } } };
        };
        const deliver = (event: import('./shared/types.ts').HubEvent) => send(enrichEvent(event));
        const deliverMany = (events: readonly import('./shared/types.ts').HubEvent[]) => sendMany(events.map(enrichEvent));
        // Events the bus hands on together go out as one piece.
        const unsubscribe = ctx.bus.subscribe(user, deliver, () => close(), deliverMany);
        // A page of a session of the account wakes its workspace,
        // and nothing sleeps while one is open; a token's stream counts for neither.
        const closed = c.get('auth') === 'session' ? ctx.server?.sleep.pageOpened(user) : undefined;
        // An administrator's streams hear `invitations` too: being one is the
        // person's, also while the session acts for a page account.
        const person = c.get('actor');
        const admin = ctx.server && ctx.server.invitations.isAdmin(person) ? ctx.server.adminBus.subscribe(ADMIN_STREAM, send, () => close()) : null;
        return () => {
          unsubscribe();
          admin?.();
          release();
          closed?.();
        };
      },
      onKeepalive: owned.keepalive,
    });
  });

  // Problems and runtime errors of the draft: what the agent is working on.
  app.get('/api/check', async (c) => {
    const user = c.get('user');
    const snapshot = await boards.load(user, 'draft');
    const revisions = Object.fromEntries(Object.entries(snapshot.widgets).map(([name, w]) => [name, w.revision]));
    // Of an error a published widget's page reported, the agent learns
    // that there was one and when, never its text, which is the source's.
    const runtimeErrors = ctx.runtimeErrors.list(errorScope(user, 'draft'), revisions).map((e) => {
      const source = snapshot.widgets[e.widget]?.manifest.published?.source;
      return source ? { ...e, message: PUBLISHED_ERROR_TEXT, stack: '', source } : e;
    });
    // The agent sees which references on its board, and in its Now zone, are not shared with its user.
    const board = { ...snapshot.board, now: boardNow(ctx, await ctx.store.today(user)) };
    const problems = [
      ...snapshot.problems,
      ...(await resolveReferences(ctx, user, board)).problems,
      ...(await siteProblems(ctx, user, 'draft', snapshot)),
      ...(await libraryProblems(ctx, user, 'draft', snapshot)),
      ...(ctx.server ? await connectorProblems(ctx.server, user) : []),
      // A refresh script that failed at its last run, wherever it runs: the end of what it said.
      ...(ctx.server ? refreshProblems(refreshStatus(await ctx.server.accountRecords.of(user)), snapshot) : []),
    ];
    const body: CheckResponse = {
      ok: !problems.some((p) => p.level === 'error') && runtimeErrors.length === 0,
      problems,
      runtimeErrors,
      viewers: ctx.bus.count(user),
    };
    return c.json(body);
  });

  app.post(
    '/api/widget-errors',
    bodyMax(MAX_ERROR_REPORT_BYTES, 'error reports must be at most 64 KB'),
    async (c) => {
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        return apiError(c, 400, 'invalid_json', 'the body must be JSON');
      }
      const parsed = errorReportSchema.safeParse(raw);
      if (!parsed.success) {
        return apiError(c, 400, 'invalid_body', 'expected { "widget": "<name>", "message": "...", "stack": "..." }');
      }
      const user = c.get('user');
      const view = ctx.server ? (parsed.data.view ?? 'draft') : 'draft';
      const revision = await boards.revision(user, parsed.data.widget, view);
      const { widget, message, stack } = parsed.data;
      ctx.runtimeErrors.add(errorScope(user, view), { widget, message, stack }, revision);
      return c.json({ ok: true });
    },
  );

  app.all('/api/*', (c) => apiError(c, 404, 'not_found', `no endpoint ${c.req.method} ${c.req.path}`));

  // The web app manifest is the hub's (it names the operator's app), in dev mode too (hub.ts).
  app.get(MANIFEST_PATH, serveManifest(config));

  // In dev mode Vite serves the shell before requests reach this app. The page of a handle is a
  // public path like the page's API: the same limit, in the same table.
  if (!config.dev) {
    const limitPage = pageRouteLimit(ctx, limiter);
    app.get('*', (c, next) => (isPageRoute(c.req.path) ? limitPage(c, next) : next()));
    app.get('*', serveShell(ctx));
  }

  app.notFound((c) => apiError(c, 404, 'not_found', 'not found'));
  app.onError((error, c) => {
    // The workers had too much of this kind waiting, or the task ran past its time.
    if (error instanceof BusyError) return apiError(c, 503, 'busy', error.message);
    console.error(error);
    return apiError(c, 500, 'internal_error', 'internal error');
  });

  return app;
}

/**
 * What a view's tile pages lack of their libraries, as problems on
 * their pages. The owner's board and check also read again what the view names when it was read from
 * another state of it, and fetch what is due (tile-libraries.ts). Nothing with TILE_LIBRARIES=direct.
 */
async function libraryProblems(ctx: HubContext, user: string, view: BoardView, snapshot: WorkspaceSnapshot): Promise<Problem[]> {
  if (ctx.libraries.mode === 'direct') return [];
  if (ctx.server) {
    const loaded = await ctx.server.snapshots.get(user, view);
    return loaded ? ctx.libraries.board(user, view, loaded.digest, tilePages(loaded)) : [];
  }
  const pages = new Map<string, string>();
  for (const [name, widget] of Object.entries(snapshot.widgets)) {
    if (!hasOwnPage(widget.manifest)) continue;
    const html = await ctx.boards.html(user, name, view);
    if (html !== null) pages.set(name, html);
  }
  return ctx.libraries.board(user, view, null, pages);
}

/**
 * A refresh script of the draft that failed at its last run, wherever it ran (the workspace or a
 * connector), as a warning of its widget with the end of what it said: the builder reads it with
 * bin/board check, also of a script it cannot run itself. What a script prints often quotes the
 * service it asked, so it stands there marked as text from outside, in one line and quoted as JSON,
 * so that nothing in it can end the quotation or start a line of its own.
 */
function refreshProblems(statuses: Readonly<Record<string, RefreshStatus>>, draft: WorkspaceSnapshot): Problem[] {
  const problems: Problem[] = [];
  for (const [name, status] of Object.entries(statuses)) {
    if (status.ok !== false || !draft.widgets[name]?.manifest.refresh) continue;
    problems.push(problemOf('warning', `widgets/${name}/widget.json`, say('problem.refresh_failed', { message: JSON.stringify(cleanEventNote(status.message.slice(-500)) ?? '') })));
  }
  return problems;
}
