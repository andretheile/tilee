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
// here and nowhere else: runTokenMay says which methods and paths, runTokenMayWriteShared whether it
// may write the data of its user's own widget that is shared. What every token may do with a routine (a
// proposal, never an approval) is the routines' rule, the same for both kinds of token.

import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { SESSION_TTL_MS, TOKEN_PREFIX } from './accounts.ts';
import { LOCAL_USER, type HubConfig } from './config.ts';
import type { HubContext } from './context.ts';
import { OPERATOR_TEXT_PATHS } from './operator-texts.ts';
import { addressKey, resolveClientAddress } from './proxies.ts';
import { RUN_TOKEN_PREFIX } from './chat.ts';
import { CONNECTOR_TOKEN_PREFIX } from './connectors.ts';
import { hashSecret } from './secrets.ts';
import type { ChatMode, RunOrigin } from './shared/types.ts';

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

/** How a request was authenticated: `token` is a workspace token, `run` a run token, `connector` a connector's. */
type AuthKind = 'local' | 'session' | 'token' | 'run' | 'connector' | 'none';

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
 * with the user needs a session, so no token can ever create or change a share.
 */
function accessFor(pathname: string): Access {
  if (pathname === '/api/health') return 'public';
  if (pathname.startsWith('/api/public/')) return 'public';
  // A push address is judged by its token; api.ts answers it before this check.
  if (pathname.startsWith('/api/push/')) return 'public';
  // Pages: anyone, signed in or not; what they see depends on who they are.
  if (pathname.startsWith('/api/pages/') || pathname === '/api/explore') return 'public';
  // The address a check asks to be opened from outside.
  if (pathname.startsWith('/api/probe/')) return 'public';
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
export function needsNoSignIn(pathname: string): boolean {
  if (!pathname.startsWith('/api/')) return true;
  const access = accessFor(pathname);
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
    if (ctx.server && needsNoSignIn(c.req.path) && carriesBoardToken(c.req.header('authorization'))) return refuse(c, NO_TOKEN_HERE);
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
 * The methods and paths a run token may use, by the kind of run; every other request with it is
 * refused with 403 `token_not_allowed`, the paths that need no sign-in included (boardTokenGuard
 * refuses those before anything else). A path listed
 * here still needs `accessFor` to let a token in, so a path that is a session's stays one until it is
 * opened there.
 *
 * `kind` is the run's conversation, or `routine` for a routine's run, which may what an assistant's
 * run may except the data of a widget another user shares.
 *
 * Every run (builder, assistant, routine):
 *   GET, HEAD, PUT  /api/data/:widget          its user's own widgets; a shared one see runTokenMayWriteShared
 *   GET, HEAD       /api/check
 *   GET, HEAD       /api/workspace/shares
 *   GET, HEAD       /api/workspace/shared-with-me
 *   GET, HEAD, PUT  /api/now
 *   DELETE          /api/now/:widget            a name, or a reference @owner/name
 *   GET, HEAD, POST /api/routines               what a token creates is a proposal
 *   PATCH, DELETE   /api/routines/:id
 *   POST            /api/workspace/runs/:run/next   its own run's next steps (chat-api.ts)
 *   POST            /api/workspace/projects/:name/settings/proposals   a value it proposes for a project's
 *                                               setting (projects-api.ts refuses a routine's and a check's)
 * An assistant or routine run only:
 *   PUT, DELETE     /api/now-note                         the assistant's note at the top of Today
 *   POST            /api/workspace/runs/:run/suggestion   its own run (chat-api.ts)
 *   POST            /api/workspace/runs/:run/tell         its own run, to the person's channels
 *   GET, HEAD       /api/workspace/arrange                the summary of the person's board
 *   PUT             /api/workspace/runs/:run/arrange      its own run, the day's order of the board
 *                                                         (arrange-api.ts refuses all but the arranging routine's)
 * An assistant's run in a chat only (no routine's):
 *   GET, HEAD, PUT  /api/shared/:owner/:widget/data       a widget another user shares with its
 *                                                         user; writing needs the share's `edit`
 * A builder run only:
 *   POST            /api/workspace/refresh/:widget
 *   GET, HEAD       /api/workspace/secrets      the names, never values
 *   POST            /api/library/check          the check of a prepared copy
 *   GET, HEAD       /api/library, /api/library/:id   the widget library
 *   POST            /api/workspace/runs/:run/offers  its own run's offer cards
 *   POST            /api/workspace/jobs/requests      asks the user to start a job
 *   POST            /api/widgets/search         the user's own widgets and the library's entries that fit a request
 *
 * Never, for any run: the runner's own paths (snapshots, history, refresh status, agents, agent
 * access, the trigger stream and its answers, sign-in and connect steps, run events, the report of
 * the secrets), and nothing that needs a session: no run sets or deletes a secret, starts a connect
 * script, or makes or reads a push address.
 */
export function runTokenMay(kind: RunKind, method: string, pathname: string): boolean {
  const read = method === 'GET' || method === 'HEAD';
  const mode: ChatMode = kind === 'routine' ? 'assistant' : kind;
  if (/^\/api\/data\/[^/]+$/.test(pathname)) return read || method === 'PUT';
  if (pathname === '/api/check' || pathname === '/api/workspace/shares' || pathname === '/api/workspace/shared-with-me') return read;
  // Every run reads the assistant's tables; only a builder's run asks for one.
  if (pathname === '/api/db/assistant-grants') return read || (mode === 'builder' && method === 'POST');
  if (pathname === '/api/now') return read || method === 'PUT';
  if (pathname.startsWith('/api/now/')) return method === 'DELETE';
  if (pathname === '/api/now-note') return mode === 'assistant' && (method === 'PUT' || method === 'DELETE');
  if (pathname === '/api/routines') return read || method === 'POST';
  if (/^\/api\/routines\/[^/]+$/.test(pathname)) return method === 'PATCH' || method === 'DELETE';
  if (/^\/api\/workspace\/runs\/[^/]+\/suggestion$/.test(pathname)) return mode === 'assistant' && method === 'POST';
  // What any run suggests the person would say next (a routine's is answered with why nobody can press it).
  if (/^\/api\/workspace\/runs\/[^/]+\/next$/.test(pathname)) return method === 'POST';
  // A value proposed for a project's setting; the route says why a routine's run may not.
  if (/^\/api\/workspace\/projects\/[^/]+\/settings\/proposals$/.test(pathname)) return method === 'POST';
  // What an assistant's run sends to the person's channels on purpose.
  if (/^\/api\/workspace\/runs\/[^/]+\/tell$/.test(pathname)) return mode === 'assistant' && method === 'POST';
  // The board that arranges itself: the summary for a run of the assistant, the order for the arranging
  // routine's run (the route refuses every other).
  if (pathname === '/api/workspace/arrange') return mode === 'assistant' && read;
  if (/^\/api\/workspace\/runs\/[^/]+\/arrange$/.test(pathname)) return mode === 'assistant' && method === 'PUT';
  // What was given to the person, listed and removed by a run (`bin/board file list` and `remove`);
  // giving is the runner's own (its socket, the workspace token).
  if (pathname === '/api/workspace/files') return read;
  if (/^\/api\/workspace\/files\/[^/]+$/.test(pathname)) return method === 'DELETE';
  if (SHARED_DATA_PATH.test(pathname)) return kind === 'assistant' && (read || method === 'PUT');
  if (mode !== 'builder') return false;
  if (/^\/api\/workspace\/refresh\/[^/]+$/.test(pathname)) return method === 'POST';
  if (pathname === '/api/workspace/secrets') return read;
  if (pathname === '/api/library/check') return method === 'POST';
  if (pathname === '/api/library' || /^\/api\/library\/[^/]+$/.test(pathname)) return read;
  if (/^\/api\/workspace\/runs\/[^/]+\/offers$/.test(pathname)) return method === 'POST';
  // A builder asks the user to start a job; that starts nothing.
  if (pathname === '/api/workspace/jobs/requests') return method === 'POST';
  if (pathname === '/api/widgets/search') return method === 'POST';
  return false;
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

/** What the 403 for a request outside runTokenMay says, for the kind of run. */
const RUN_TOKEN_SCOPE: Record<RunKind, string> = {
  assistant:
    "an assistant's run token in a chat may read what the workspace may read, write the data of the user's own widgets, shared ones included, read and write the data of a widget another user shares with the user (writing only when it is shared to edit), read and write the Now zone and routines, send its run's build suggestion, tell the person something through the channels they chose, propose a value for a project's setting, read the summary of the board, and list and remove the files given to the person; nothing else",
  routine:
    "a routine's run token may do what an assistant's may in a chat, except that it writes the user's shared widgets only where the user let the routine write them, and never reads or writes a widget another user shares (/api/shared is not for it); the routine the user chose to arrange the board also sends the day's order; nothing else",
  builder:
    "a builder's run token may read what the workspace may read, write the data of the user's own widgets, shared ones included, read and write the Now zone and routines, list and remove the files given to the person, propose a value for a project's setting, ask for a refresh, read the names of secrets, search the user's own widgets and the library, read the library, check a prepared copy and offer entries under its answer; it never offers, takes or withdraws, and never reads or writes a widget another user shares; the runner's own paths and a session's are not for it",
};

const STATE_CHANGING = (method: string) => !['GET', 'HEAD', 'OPTIONS'].includes(method);

/** The runner's answer to a trigger (`POST /api/workspace/triggers/:id/result`). */
const TRIGGER_RESULT_PATH = /^\/api\/workspace\/triggers\/[^/]+\/result$/;

type ErrorFn = (c: Context, status: 401 | 403, code: string, message: string) => Response;

export function authMiddleware(ctx: HubContext, apiError: ErrorFn): MiddlewareHandler<Env> {
  const { config } = ctx;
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
    // On a path that needs no sign-in, a token of this board never gets here (boardTokenGuard), and
    // any other Authorization header is a service's own: ignored.
    const authorization = needsNoSignIn(c.req.path) ? undefined : c.req.header('authorization');
    if (authorization !== undefined) {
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

    const access = accessFor(c.req.path);
    if (auth === 'run' && (!runInfo || !runTokenMay(runKind(runInfo), c.req.method, c.req.path))) {
      return apiError(c, 403, 'token_not_allowed', RUN_TOKEN_SCOPE[runInfo ? runKind(runInfo) : 'assistant']);
    }
    switch (access) {
      case 'public':
        break;
      case 'account':
        if (auth === 'token' || auth === 'run' || auth === 'connector') return tokenRefused(c, apiError);
        break;
      case 'session':
        if (auth === 'token' || auth === 'run' || auth === 'connector') return tokenRefused(c, apiError);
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
        if (auth !== 'token' && auth !== 'run') return apiError(c, 401, 'token_required', 'send the workspace token: Authorization: Bearer bw_...');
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
