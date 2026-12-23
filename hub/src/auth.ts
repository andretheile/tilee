// Who a request acts for, and what it may do.
//
// Local mode: every request acts for `local`; a bearer token is ignored. A state-changing request
// with an Origin other than the shell's is refused, and tools without an Origin are allowed.
//
// Server mode: a request is authenticated either by a token (Authorization: Bearer) or by the
// session cookie, never by anything else in the request. The user id always comes from the token
// or the session. A state-changing request authenticated by the cookie must carry Origin equal to
// PUBLIC_ORIGIN; a request with a token needs no Origin.
//
// There are three kinds of token. A workspace token (`bw_`) is the runner's. A connector's token
// (`bc_`) is a connector's (connectors.ts): connectorMay says which paths, and the data route which
// tiles. A run token (`br_`)
// belongs to one run, of the builder, the assistant or a routine, and
// works only while that run is running. What a run token may do, by its kind of run, is decided
// here and nowhere else: runTokenMay (rules/run-paths.ts, which the runner's socket applies too) says
// which methods and paths, runTokenMayWriteShared whether it
// may write the data of its user's own widget that is shared. What every token may do with a routine (a
// proposal, never an approval) is the routines' rule, the same for both kinds of token.
//
// An app a person let in (apps with access, MCP) never reaches these paths with a token of its own:
// on a hub with MCP on, its access token (`bma_`) and refresh token (`bmr_`) work at /api/mcp alone,
// which judges them before this check, and are refused here with 403 `token_not_allowed` on every
// other path. A hub with MCP unset knows neither them nor the apps' paths: such a token is an unknown
// token, and /api/mcp and /api/oauth/… are paths of a session, as any path it has no route for. Its
// tools call the board's routes from inside the hub, with the act of mcp-act.ts in the request's
// `env`, which nothing from outside can set: such a call is the auth kind `mcp`, for the act's user,
// with no header looked at. What it may do is decided by mcp-rights.ts alone: a listed path that an
// assistant's run may use (mcpMay), the scope the person allowed for it (mcpScopeFor), and while runs
// of the account are going (or a "Check"), only what each of those runs' kinds may do too
// (heldByRuns, 409 `held_by_run`). While a run or a "Check" of a page account the person manages is
// going, every call of the person's apps is held (managedRunGoing, 409 `held_by_run`): its agent's
// CLI is typically signed in with the same vendor account, and so carries the same app, and a page
// account's run may do nothing on its manager's board. It acts as a token does: never on a path of a
// session or of signing in.

import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { SESSION_TTL_MS, TOKEN_PREFIX } from './accounts.ts';
import { LOCAL_USER, type HubConfig } from './config.ts';
import type { HubContext, ServerParts } from './context.ts';
import { OPERATOR_TEXT_PATHS } from './operator-texts.ts';
import { addressKey, resolveClientAddress } from './proxies.ts';
import { RUN_TOKEN_PREFIX } from '@tilee/rules/agent-words';
import { CONNECTOR_TOKEN_PREFIX } from './connectors.ts';
import { hashSecret } from './secrets.ts';
import { runTokenMay, type RunTokenKind } from '@tilee/rules/run-paths';
import type { ChatMode, RunOrigin } from './shared/types.ts';
import { actOf } from './mcp-act.ts';
import type { DataWriter } from './earlier-data.ts';
import { heldByRuns, mcpMay, mcpScopeFor } from './mcp-rights.ts';
import { ACCESS_TOKEN_PREFIX, REFRESH_TOKEN_PREFIX } from './oauth-store.ts';

/** The session cookie on plain http, for local use. */
const SESSION_COOKIE = 'board_session';
/**
 * The session cookie when PUBLIC_ORIGIN is https. Browsers accept a `__Host-` cookie only when it
 * is Secure, has Path=/ and no Domain, so a site on a sibling subdomain cannot set one for this
 * host by setting it for the parent domain.
 */
const SECURE_SESSION_COOKIE = '__Host-board_session';

/** The one cookie name the hub sets and reads, given its origin. The other name is ignored. */
export function sessionCookieName(config: HubConfig): string {
  return config.publicOrigin.startsWith('https:') ? SECURE_SESSION_COOKIE : SESSION_COOKIE;
}

/**
 * How a request was authenticated: `token` is a workspace token, `run` a run token, `connector` a
 * connector's, `mcp` an internal call of an app's tool (mcp-act.ts).
 */
type AuthKind = 'local' | 'session' | 'token' | 'run' | 'connector' | 'mcp' | 'none';

/**
 * The run a run token belongs to. `mode` is the kind of run, its conversation: `builder`, or
 * `assistant` for an assistant run of the chat and for a routine's run.
 */
export interface RunInfo {
  id: string;
  mode: ChatMode;
  origin: RunOrigin;
  /** The routine of a routine's run, otherwise null. */
  routine: string | null;
}

export type Env = {
  Variables: {
    /** The user the request acts for; '' when it is not authenticated. */
    user: string;
    /**
     * The person who signed in, for a session; the same as `user` unless the session acts for a
     * page account they manage. '' otherwise.
     */
    actor: string;
    auth: AuthKind;
    /** SHA-256 of the workspace token, for requests authenticated by one. */
    tokenHash: string | undefined;
    /** The run of a run token, for requests authenticated by one. */
    run: RunInfo | undefined;
    /** The connector of a connector's token, for requests authenticated by one. */
    connector: { id: string; name: string } | undefined;
    /** The hash of the session, for requests authenticated by one: its event streams belong to it. */
    session: string | undefined;
    /**
     * Whether the way the request was authenticated still holds: the session still acts for the same
     * account, the token is still the user's, the run is still running. Asked again at the moment a
     * write happens, after a body that may have taken a while.
     */
    stillAuthorized: () => boolean;
  };
};

/** Who may use a path. */
type Access =
  /** Anyone (health). */
  | 'public'
  /** Signing in, signing out, invites and reset links: no session needed, no token allowed. */
  | 'account'
  /** A signed-in user. */
  | 'session'
  /** A signed-in user or a run token (runTokenMay decides which run); never the workspace token. */
  | 'session-or-run'
  /** A signed-in user or the user's workspace (data, check, asking for a refresh). */
  | 'session-or-token'
  /** The workspace runner only. */
  | 'token'
  /** A connector only. */
  | 'connector';

/**
 * Which sign-in a path needs. Paths are already normalised by the URL parser. Everything about
 * sharing other than /api/public, the read-only /api/workspace views and the data of a widget shared
 * with the user needs a session, so no token can ever create or change a share. `apps`: whether the
 * hub offers apps with access (MCP on).
 */
function accessFor(pathname: string, apps: boolean): Access {
  if (pathname === '/api/health') return 'public';
  if (pathname.startsWith('/api/public/')) return 'public';
  // A push address is judged by its token; api.ts answers it before this check.
  if (pathname.startsWith('/api/push/')) return 'public';
  // Pages: anyone, signed in or not; what they see depends on who they are.
  if (pathname.startsWith('/api/pages/') || pathname === '/api/explore') return 'public';
  // The gallery for visitors without an account (visitors-gallery.ts); only a hub with open
  // registration has its paths.
  if (pathname.startsWith('/api/visitors/')) return 'public';
  // The address a check asks to be opened from outside.
  if (pathname.startsWith('/api/probe/')) return 'public';
  // Apps with access: the MCP endpoint and the authorization server's endpoints for apps judge their
  // own credentials (mcp-api.ts, oauth-api.ts answer them before this check).
  if (apps && (pathname === '/api/mcp' || pathname === '/api/oauth/token' || pathname === '/api/oauth/register' || pathname === '/api/oauth/revoke')) return 'public';
  // A source's publish is judged by its own token (publish-api.ts answers it before this check); no
  // session and no token of the workspace's has anything to do there.
  if (pathname === '/api/publish' || pathname.startsWith('/api/publish/')) return 'public';
  if (pathname === '/api/session' || pathname.startsWith('/api/invites/') || pathname.startsWith('/api/password-resets/')) {
    return 'account';
  }
  // Codes, registering with an address, a forgotten password, and what the sign-in page offers; the
  // operator's texts are anyone's.
  if (pathname === '/api/codes' || pathname.startsWith('/api/codes/') || pathname === '/api/signup' || pathname.startsWith('/api/signup/')) return 'account';
  if (pathname === '/api/password-reset' || pathname === '/api/signin/options') return 'account';
  // Signing in with a passkey; its paths are judged as POST /api/session is.
  if (pathname === '/api/signin/passkey' || pathname === '/api/signin/passkey/options') return 'account';
  // Signing in through an identity provider, and the provider's redirect back; judged as POST /api/session is.
  if (OIDC_SIGN_IN_PATH.test(pathname)) return 'account';
  if (OPERATOR_TEXT_PATHS.has(pathname)) return 'public';
  if (pathname.startsWith('/api/data/') || pathname === '/api/check') return 'session-or-token';
  // The data of a widget another user shares with this one: a person's, or an assistant's run in a
  // chat (runTokenMay); the workspace token never writes someone else's widget.
  if (SHARED_DATA_PATH.test(pathname)) return 'session-or-run';
  // A run reads the assistant's tables, a builder's run asks for one (runTokenMay); the person's answers
  // and everything about kept originals are a session's.
  if (pathname === '/api/db/assistant-grants') return 'session-or-token';
  if (pathname.startsWith('/api/workspace/refresh/')) return 'session-or-token';
  // A session, or a builder's run token (runTokenMay); the route refuses a workspace token.
  if (pathname === '/api/widgets/search') return 'session-or-token';
  // The library is a session's, its reading paths and the check of a copy also a builder's run token
  // (runTokenMay); library-api.ts refuses a workspace token on all of them and a run token on what is a
  // person's. The gallery's ideas and a prepared copy are a session's.
  if (pathname.startsWith('/api/library/prepared/')) return 'session';
  if (pathname === '/api/library' || pathname.startsWith('/api/library/')) return 'session-or-token';
  // The Now zone and routines; running a routine now is the user's.
  if (pathname === '/api/now' || pathname.startsWith('/api/now/')) return 'session-or-token';
  // The assistant's note: an assistant's run token writes it; the route refuses every other token.
  if (pathname === '/api/now-note') return 'session-or-token';
  // A tile's lines from its script or job: the workspace token or a connector; the route refuses a session.
  if (pathname.startsWith('/api/tile-lines/')) return 'session-or-token';
  if (/^\/api\/routines\/[^/]+\/run$/.test(pathname)) return 'session';
  if (pathname === '/api/routines' || pathname.startsWith('/api/routines/')) return 'session-or-token';
  // What must fit: a run of the assistant reads the rules and proposes one (runTokenMay); watching,
  // switching and deleting one, at /api/rules/:id, is the person's.
  if (pathname === '/api/rules') return 'session-or-run';
  // The mailbox is a session's alone: no token sets, tries or removes it, nor reads what is kept of it.
  if (pathname === '/api/mailbox' || pathname.startsWith('/api/mailbox/')) return 'session';
  if (pathname === '/api/workspace' || pathname.startsWith('/api/workspace/')) return 'token';
  if (pathname === '/api/connector' || pathname.startsWith('/api/connector/')) return 'connector';
  return 'session';
}

/** Starting a sign-in through a provider, and its callback: `/api/signin/oidc/:provider[/callback]`. */
const OIDC_SIGN_IN_PATH = /^\/api\/signin\/oidc\/[^/]+(?:\/callback)?$/;

/** The data of a widget shared with the user: `/api/shared/:owner/:widget/data`. */
const SHARED_DATA_PATH = /^\/api\/shared\/[^/]+\/[^/]+\/data$/;

/**
 * Whether a path needs no sign-in: every path outside /api/ (the shell's pages, a public link's page,
 * its files), and the API's public paths (health, public links with their data and queries, pages,
 * explore, push addresses) and account paths (signing in, invites, reset links). A path that
 * accessFor names `public` is one, so a new one (such as /api/probe/) is covered once it is named
 * there.
 */
export function needsNoSignIn(pathname: string, apps: boolean): boolean {
  if (!pathname.startsWith('/api/')) return true;
  const access = accessFor(pathname, apps);
  return access === 'public' || access === 'account';
}

/**
 * Whether a request carries a token of this board, a workspace token (`bw_`) or a run token (`br_`),
 * by its form alone: valid or not. Any other Authorization header is a service's own and not ours.
 */
function carriesBoardToken(authorization: string | undefined): boolean {
  return authorization !== undefined && BOARD_TOKEN.test(authorization);
}

/** A word of the header that starts like one of the board's tokens (`Bearer bw_…`, `Bearer br_…`). */
const BOARD_TOKEN = new RegExp(`(?:^|[\\s,;:=])(?:${TOKEN_PREFIX}|${RUN_TOKEN_PREFIX}|${CONNECTOR_TOKEN_PREFIX})\\S`);

const NO_TOKEN_HERE =
  'a path that needs no sign-in takes no token of this board (a workspace or run token); it is for people and outside services, and a run cannot hand anything to another user through it';

/**
 * A path that needs no sign-in refuses every request that carries a token of this board, valid or not,
 * with 403 `token_not_allowed`. One rule for every such path of an app, mounted before everything else
 * in it (also before the push intake, which is judged by its own token and runs before the sign-in
 * check). Another Authorization header is ignored there.
 */
export function boardTokenGuard(ctx: HubContext, refuse: (c: Context, message: string) => Response): MiddlewareHandler {
  return async (c, next) => {
    if (ctx.server && needsNoSignIn(c.req.path, Boolean(ctx.config.mcp)) && carriesBoardToken(c.req.header('authorization'))) return refuse(c, NO_TOKEN_HERE);
    return next();
  };
}

/**
 * The paths a source's token opens, and nothing else. `name` is the widget or site named, as the path
 * has it (not yet checked).
 */
export function publishPath(method: string, pathname: string): { kind: 'widget' | 'data' | 'site'; name: string } | null {
  if (method !== 'PUT') return null;
  const widget = /^\/api\/publish\/widgets\/([^/]+)$/.exec(pathname);
  if (widget) return { kind: 'widget', name: widget[1]! };
  const data = /^\/api\/publish\/widgets\/([^/]+)\/data$/.exec(pathname);
  if (data) return { kind: 'data', name: data[1]! };
  const site = /^\/api\/publish\/sites\/([^/]+)$/.exec(pathname);
  if (site) return { kind: 'site', name: site[1]! };
  return null;
}

/**
 * A source's token as the publish paths take it: `Authorization: Bearer` and one word of its exact
 * form. Anything else in the header is not a source's token, and is judged as any other header: a
 * push from a service whose own header merely begins with `bs_` goes to its address.
 */
const SOURCE_TOKEN = /^Bearer\s+bs_[A-Za-z0-9_-]{43}\s*$/i;

/** Whether a request carries a source's token, by its exact form. */
function carriesSourceToken(authorization: string | undefined): boolean {
  return authorization !== undefined && SOURCE_TOKEN.test(authorization);
}

const SOURCE_TOKEN_SCOPE =
  "a source's token publishes a widget, a widget's data or a site of its own account, with PUT on /api/publish/widgets/<name>, /api/publish/widgets/<name>/data and /api/publish/sites/<name>, and does nothing else; it reads nothing";

/**
 * A request that carries a source's token (its exact form, valid or not) is refused with 403
 * `token_not_allowed` on every path and method but the three publish paths with PUT, on both of the
 * hub's origins, before anything else of the app looks at it (mounted first).
 */
export function sourceTokenGuard(refuse: (c: Context, message: string) => Response): MiddlewareHandler {
  return async (c, next) => {
    if (carriesSourceToken(c.req.header('authorization')) && publishPath(c.req.method, c.req.path) === null) return refuse(c, SOURCE_TOKEN_SCOPE);
    return next();
  };
}

/**
 * The methods and paths a connector's token may use; every other request with it is refused with 403
 * `token_not_allowed`. The data route lets it read and write only the tiles that run at that
 * connector with the person's yes to their current files (connectors-api.ts, connectorMayData).
 *
 *   GET             /api/connector/triggers              its trigger stream
 *   POST            /api/connector/triggers/:id/result   its answer to one
 *   GET             /api/connector/tiles                 the tiles it runs, with their addresses
 *   GET             /api/connector/tiles/:widget/files   their files, by the digest the person said yes to
 *   PUT             /api/connector/secrets               the names and times of its secrets, and its key
 *   GET, PUT        /api/connector/refresh-status        its scripts' last runs
 *   GET, HEAD, PUT  /api/data/:widget                    a tile it runs
 *   PUT             /api/tile-lines/:widget              a tile it runs: its lines in Today
 */
export function connectorMay(method: string, pathname: string): boolean {
  const read = method === 'GET' || method === 'HEAD';
  if (/^\/api\/data\/[^/]+$/.test(pathname)) return read || method === 'PUT';
  if (pathname === '/api/connector/triggers' || pathname === '/api/connector/tiles') return method === 'GET';
  if (/^\/api\/connector\/triggers\/[^/]+\/result$/.test(pathname)) return method === 'POST';
  if (/^\/api\/connector\/tiles\/[^/]+\/files$/.test(pathname)) return method === 'GET';
  if (pathname === '/api/connector/secrets') return method === 'PUT';
  if (pathname === '/api/connector/refresh-status') return method === 'GET' || method === 'PUT';
  if (/^\/api\/tile-lines\/[^/]+$/.test(pathname)) return method === 'PUT';
  return false;
}

const CONNECTOR_TOKEN_SCOPE =
  "a connector's token reads its trigger stream and answers it, reads the tiles it runs and their files, reports its secrets' names and its scripts' runs, reads and writes the data of the tiles it runs and says their lines in Today; nothing else";

/** A run's kind for runTokenMay: its conversation, or `routine` for a routine's run. */
export type RunKind = ChatMode | 'routine';

/** The kind of `run` for runTokenMay. */
function runKind(run: RunInfo): RunKind {
  return run.routine !== null ? 'routine' : run.mode;
}

/**
 * Whether a run token may write the data of its user's own widget `widget`, which is shared with
 * someone. A builder's may: it builds the widgets that are shared. An assistant's run in a chat may:
 * it changes what its person may change, when the person asks. A routine's run may only when the user
 * allowed the routine and let it write this widget; `routine` is that routine, null when it is gone.
 * The data route and the removal of a widget's picture ask this for every write with a run token to a
 * widget with an audience. Another user's widget a run reaches only through
 * `/api/shared/:owner/:widget/data` (runTokenMay), with the person's right.
 */
export function runTokenMayWriteShared(run: RunInfo, routine: { approved: boolean; writes: readonly string[] } | null, widget: string): boolean {
  if (run.mode === 'builder' || run.routine === null) return true;
  return routine !== null && routine.approved && routine.writes.includes(widget);
}

/**
 * What writes a widget's data with this request, for the contents it replaces (earlier-data.ts): only
 * from how the request signed in, never from anything it says of itself. Local mode cannot tell a
 * person from an agent, so there it is unknown.
 */
export function writerOfRequest(c: Context<Env>): Pick<DataWriter, 'kind' | 'run'> {
  switch (c.get('auth')) {
    case 'session':
      return { kind: 'person', run: null };
    case 'run': {
      const run = c.get('run');
      return run ? { kind: runKind(run), run: run.id } : { kind: 'unknown', run: null };
    }
    case 'token':
    case 'connector':
      return { kind: 'script', run: null };
    case 'mcp':
      return { kind: 'app', run: null };
    default:
      return { kind: 'unknown', run: null };
  }
}

/** What the 403 for a request outside runTokenMay says, for the kind of run. */
const RUN_TOKEN_SCOPE: Record<RunKind, string> = {
  assistant:
    "an assistant's run token in a chat may read what the workspace may read, write the data of the user's own widgets, shared ones included, read and write the data of a widget another user shares with the user (writing only when it is shared to edit), undo the last change the user's assistant made to such data, propose new data for a widget that waits for the user's yes, read and write the Now zone and routines, read the user's rules of what must fit and propose one, send its run's build suggestion, tell the person something through the channels they chose, propose a value for a project's setting, read the summary of the board, and list and remove the files given to the person; nothing else",
  routine:
    "a routine's run token may do what an assistant's may in a chat, except that it writes the user's shared widgets only where the user let the routine write them, never reads or writes a widget another user shares (/api/shared is not for it) or proposes data for one, and never undoes a change or proposes a rule; the routine the user chose to arrange the board also sends the day's order; nothing else",
  builder:
    "a builder's run token may read what the workspace may read, write the data of the user's own widgets, shared ones included, read and write the Now zone and routines, list and remove the files given to the person, propose a value for a project's setting, ask for a refresh, read the names of secrets, search the user's own widgets and the library, read the library, check a prepared copy and offer entries under its answer; it never offers, takes or withdraws, and never reads or writes a widget another user shares; the runner's own paths and a session's are not for it",
};

const STATE_CHANGING = (method: string) => !['GET', 'HEAD', 'OPTIONS'].includes(method);

/** The runner's answer to a trigger (`POST /api/workspace/triggers/:id/result`). */
const TRIGGER_RESULT_PATH = /^\/api\/workspace\/triggers\/[^/]+\/result$/;

type ErrorFn = (c: Context, status: 401 | 403 | 409, code: string, message: string) => Response;

const APP_TOKEN_SCOPE = "an app's access works at /api/mcp only";

const APP_CALL_SCOPE =
  "an app may read and write the data of the user's own tiles and of tiles others share with the user (writing only where shared to edit), read the user's shares, read and set Today and the assistant's note, list routines and propose one; nothing else";

export function authMiddleware(ctx: HubContext, apiError: ErrorFn): MiddlewareHandler<Env> {
  const { config } = ctx;
  const apps = Boolean(config.mcp);
  return async (c, next) => {
    const origin = c.req.header('origin');
    const changing = STATE_CHANGING(c.req.method);
    // Both modes: a browser on another origin may never change anything.
    if (changing && origin !== undefined && origin !== config.publicOrigin) {
      return apiError(c, 403, 'forbidden_origin', `requests from ${origin} are not allowed`);
    }

    if (!ctx.server) {
      c.set('user', LOCAL_USER);
      c.set('actor', LOCAL_USER);
      c.set('auth', 'local');
      c.set('stillAuthorized', () => true);
      return next();
    }
    const server = ctx.server;

    let user = '';
    let actor = '';
    let auth: AuthKind = 'none';
    let runInfo: RunInfo | undefined;
    let still: () => boolean = () => false;
    // An app's internal call (mcp-act.ts) is judged by its act alone: no header or cookie is looked at.
    const act = actOf(c.env);
    // On a path that needs no sign-in, a token of this board never gets here (boardTokenGuard), and
    // any other Authorization header is a service's own: ignored.
    const authorization = act || needsNoSignIn(c.req.path, apps) ? undefined : c.req.header('authorization');
    if (act) {
      user = act.user;
      // Nothing acts for a suspended account.
      if (server.accounts.suspended(user)) return apiError(c, 401, 'invalid_token', APP_ACCESS_ENDED);
      auth = 'mcp';
      still = act.still;
    } else if (authorization !== undefined) {
      // A request that carries a token is judged by the token alone; a cookie next to it is ignored.
      const match = /^Bearer\s+(\S+)\s*$/i.exec(authorization);
      const token = match?.[1] ?? '';
      if (token.startsWith(RUN_TOKEN_PREFIX)) {
        // Valid while its run is running; the run says whose it is. A check's two run tokens are valid
        // while the check is going, with the rights of their kind.
        const run = server.chat.runToken(token);
        const checkRun = run ? null : server.checks.runToken(token);
        if (run) runInfo = { id: run.run, mode: run.mode, origin: run.origin, routine: run.routine };
        else if (checkRun) runInfo = { id: checkRun.run, mode: checkRun.mode, origin: 'chat', routine: null };
        else return apiError(c, 401, 'invalid_token', 'the run token is not valid: its run has ended');
        user = run?.user ?? checkRun?.user ?? '';
        // Nothing acts for a suspended account.
        if (server.accounts.suspended(user)) return apiError(c, 401, 'invalid_token', 'the run token is not valid: its run has ended');
        auth = 'run';
        c.set('run', runInfo);
        const owner = user;
        still = () => (server.chat.runToken(token)?.user ?? server.checks.runToken(token)?.user) === owner;
      } else if (apps && (token.startsWith(ACCESS_TOKEN_PREFIX) || token.startsWith(REFRESH_TOKEN_PREFIX))) {
        // An app's token, valid or not, is for the MCP endpoint and nothing else.
        return apiError(c, 403, 'token_not_allowed', APP_TOKEN_SCOPE);
      } else if (token.startsWith(CONNECTOR_TOKEN_PREFIX)) {
        const found = server.connectors.lookup(token);
        if (!found) return apiError(c, 401, 'invalid_token', 'the connector token is not valid (it may have been replaced, ended by a new password, or its connector removed)');
        if (!connectorMay(c.req.method, c.req.path)) return apiError(c, 403, 'token_not_allowed', CONNECTOR_TOKEN_SCOPE);
        user = found.user;
        auth = 'connector';
        const tokenHash = hashSecret(token);
        c.set('tokenHash', tokenHash);
        c.set('connector', { id: found.id, name: found.name });
        if (found.firstUse && server.connectors.noteFirstUse(found.id, tokenHash)) server.pairing.connectorFirstUse(found.user, found.name);
        const id = found.id;
        still = () => server.connectors.holds(id, tokenHash);
      } else {
        // While an account that is being deleted waits for its `logout` triggers, its runner may answer
        // them and nothing else.
        const leaving = (): { user: string; firstUse: boolean } | null => {
          if (!match || c.req.method !== 'POST' || !TRIGGER_RESULT_PATH.test(c.req.path)) return null;
          const user = server.accounts.leavingTokenUser(token);
          return user ? { user, firstUse: false } : null;
        };
        const found = match ? (server.accounts.tokenLookup(token) ?? leaving()) : null;
        if (!found) return apiError(c, 401, 'invalid_token', 'the workspace token is not valid (it may have been replaced or revoked)');
        const tokenUser = found.user;
        user = tokenUser;
        auth = 'token';
        c.set('tokenHash', hashSecret(token));
        server.records.touch(user);
        // The first use of a token the person made is told to the person, once, by whichever request
        // noted it.
        if (found.firstUse && server.accounts.noteFirstUse(tokenUser, hashSecret(token))) server.pairing.firstUse(tokenUser);
        still = () => server.accounts.tokenUser(token) === tokenUser;
      }
    } else {
      const sessionId = getCookie(c, sessionCookieName(config));
      const session = sessionId ? server.accounts.session(sessionId) : null;
      if (session && sessionId) {
        actor = session.user.id;
        // Every request of a session that acts for a page account behaves as if that account were signed
        // in; the store checks on every request that the user still manages it.
        user = session.actingAs?.id ?? session.user.id;
        auth = 'session';
        if (session.renewed) setSessionCookie(c, config, sessionId);
        const hash = hashSecret(sessionId);
        const account = user;
        c.set('session', hash);
        still = () => server.accounts.sessionActs(hash)?.account === account;
      }
    }

    if (changing && auth === 'session' && origin === undefined) {
      return apiError(c, 403, 'forbidden_origin', 'a signed-in request that changes something must carry an Origin header');
    }

    const access = accessFor(c.req.path, apps);
    if (auth === 'run' && (!runInfo || !runTokenMay(runKind(runInfo), c.req.method, c.req.path))) {
      return apiError(c, 403, 'token_not_allowed', RUN_TOKEN_SCOPE[runInfo ? runKind(runInfo) : 'assistant']);
    }
    if (act) {
      if (!mcpMay(c.req.method, c.req.path)) return apiError(c, 403, 'token_not_allowed', APP_CALL_SCOPE);
      const scope = mcpScopeFor(c.req.method, c.req.path);
      if (!act.scopes.includes(scope)) return apiError(c, 403, 'insufficient_scope', `the person did not let this app ${scope === 'board:read' ? 'read' : 'change'} their board (${scope})`);
      // Rule R: while a page account the person manages is working, nothing.
      if (managedRunGoing(server, user)) return apiError(c, 409, 'held_by_run', MANAGED_RUN_HELD);
      // While runs of the account are going, or a "Check", what every one of them may.
      const kinds: RunTokenKind[] = server.chat.runningRuns(user).map((run) => (run.routine !== null ? 'routine' : run.mode));
      if (server.checks.going(user)) kinds.push('builder', 'assistant');
      const held = heldByRuns(kinds, c.req.method, c.req.path);
      if (held) return apiError(c, 409, 'held_by_run', heldByRunMessage(held));
    }
    switch (access) {
      case 'public':
        break;
      case 'account':
        if (auth === 'token' || auth === 'run' || auth === 'connector' || auth === 'mcp') return tokenRefused(c, apiError);
        break;
      case 'session':
        if (auth === 'token' || auth === 'run' || auth === 'connector' || auth === 'mcp') return tokenRefused(c, apiError);
        if (auth !== 'session') return notSignedIn(c, apiError);
        break;
      case 'session-or-token':
        if (auth === 'none') return notSignedIn(c, apiError);
        break;
      case 'session-or-run':
        if (auth === 'token' || auth === 'connector') return tokenRefused(c, apiError);
        if (auth === 'none') return notSignedIn(c, apiError);
        break;
      case 'token':
        if (auth === 'session' || auth === 'connector') return apiError(c, 403, 'token_required', 'this path is for the workspace runner, which uses its token');
        // An app's call gets here only for the two read-only views mcpMay names.
        if (auth !== 'token' && auth !== 'run' && auth !== 'mcp') return apiError(c, 401, 'token_required', 'send the workspace token: Authorization: Bearer bw_...');
        break;
      case 'connector':
        if (auth !== 'connector') {
          return auth === 'none'
            ? apiError(c, 401, 'token_required', 'send the connector token: Authorization: Bearer bc_...')
            : apiError(c, 403, 'token_required', 'this path is for a connector, which uses its token');
        }
        break;
    }

    c.set('user', user);
    c.set('actor', auth === 'session' ? actor : '');
    c.set('auth', auth);
    c.set('stillAuthorized', still);
    return next();
  };
}

/**
 * The answer for a request whose authentication ended while it was on its way (stillAuthorized is
 * false at the moment it is used): the run ended, the token was replaced, the session ended or no
 * longer acts for that account.
 */
export function authEnded(ctx: HubContext, c: Context<Env>): Response {
  switch (c.get('auth')) {
    case 'run':
      return c.json({ error: { code: 'invalid_token', message: 'the run token is not valid: its run has ended' } }, 401);
    case 'token':
      return c.json({ error: { code: 'invalid_token', message: 'the workspace token is not valid (it may have been replaced or revoked)' } }, 401);
    case 'connector':
      return c.json({ error: { code: 'invalid_token', message: 'the connector token is not valid (it may have been replaced, ended by a new password, or its connector removed)' } }, 401);
    case 'mcp':
      return c.json({ error: { code: 'invalid_token', message: APP_ACCESS_ENDED } }, 401);
    default: {
      // Still signed in, but no longer for this account (a manager removed from a page account).
      const hash = c.get('session');
      if (hash && ctx.server?.accounts.sessionActs(hash)) {
        return c.json({ error: { code: 'not_acting', message: 'you no longer act for this account; nothing was changed' } }, 403);
      }
      return c.json({ error: { code: 'not_signed_in', message: 'sign in first: the session has ended' } }, 401);
    }
  }
}

/** What an app's call is told when its access ended while it was on its way, or never held. */
const APP_ACCESS_ENDED = "the app's access has ended (the person removed it, or a new password ended it)";

/** The 409 of Rule R while a page account the person manages is working. */
export const MANAGED_RUN_HELD =
  'a run or a "Check" of a page account you manage is going, and while it works your apps pause; nothing was done: try again when it has ended';

/**
 * Whether a run or a "Check" of a page account that `user` manages is going (Rule R: every call of
 * `user`'s apps is held then). One query for the accounts, then one for each of them.
 */
export function managedRunGoing(server: ServerParts, user: string): boolean {
  return server.accounts.managedBy(user).some((account) => server.checks.going(account.id) !== null || server.chat.runningRuns(account.id).length > 0);
}

/** The 409 of Rule R: a run of the board's own agents is going, and may not do this. */
function heldByRunMessage(kind: RunTokenKind): string {
  const run = kind === 'builder' ? "a builder's run" : kind === 'routine' ? "a routine's run" : "an assistant's run";
  return `${run} of this board is going, and while it runs an app may only do what that run may; nothing was done: try again when it has ended`;
}

function notSignedIn(c: Context, apiError: ErrorFn): Response {
  return apiError(c, 401, 'not_signed_in', 'sign in first');
}

function tokenRefused(c: Context, apiError: ErrorFn): Response {
  return apiError(c, 403, 'token_not_allowed', 'a workspace token may only use the data, check and workspace paths');
}

/** `__Host-board_session` (Secure) on https, `board_session` on http; never a Domain. */
export function setSessionCookie(c: Context, config: HubConfig, sessionId: string): void {
  setCookie(c, sessionCookieName(config), sessionId, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    secure: config.publicOrigin.startsWith('https:'),
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

export function clearSessionCookie(c: Context, config: HubConfig): void {
  deleteCookie(c, sessionCookieName(config), {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    secure: config.publicOrigin.startsWith('https:'),
  });
}

/**
 * Who a request's session cookie signs in, outside the API middleware (the shell's own pages):
 * the account it acts for and the person, or null. A page account never signs in.
 */
export function sessionUser(ctx: HubContext, c: Context): { user: string; actor: string } | null {
  const id = getCookie(c, sessionCookieName(ctx.config));
  const session = id && ctx.server ? ctx.server.accounts.session(id) : null;
  return session ? { user: session.actingAs?.id ?? session.user.id, actor: session.user.id } : null;
}

/** The session id the request sent under the name that fits the hub's origin, if any. */
export function sessionCookie(c: Context, config: HubConfig): string | undefined {
  return getCookie(c, sessionCookieName(config));
}

/**
 * The client's address: the connection's own address, or, for a connection from one of TRUSTED_PROXIES,
 * the address in CLIENT_ADDRESS_HEADER when it holds one, and otherwise the client that proxy names in
 * X-Forwarded-For. A workspace that calls the hub directly can send either header, and both are ignored.
 * The full address, as logs keep it.
 */
function clientAddress(c: Context, config: HubConfig): string {
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  const header = config.clientAddressHeader ? c.req.header(config.clientAddressHeader) : undefined;
  return resolveClientAddress(config.trustedProxies, env?.incoming?.socket?.remoteAddress, c.req.header('x-forwarded-for'), header);
}

/**
 * What every limit keyed by client address counts a request under: its address, an IPv6 client by
 * its /64 (proxies.ts, addressKey).
 */
export function clientKey(c: Context, config: HubConfig): string {
  return addressKey(clientAddress(c, config));
}
