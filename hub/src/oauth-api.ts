// The hub as the authorization server of its own MCP endpoint (apps with access): OAuth 2.1 with the
// authorization code flow and PKCE, for apps that a person lets use their board. Hand-rolled, as
// oidc.ts is: the protocol is small, and every rule of it is here. None of it exists unless MCP is
// on, in server mode, and nothing of it is on the widget origin.
//
// The paths. Before the sign-in check (registerOauthIntake), each judged by its own credentials:
//
//   GET  /.well-known/oauth-authorization-server     the server's metadata (RFC 8414)
//   GET  /.well-known/oauth-protected-resource[/api/mcp]  the MCP endpoint's (RFC 9728), the same at both
//   POST /api/oauth/register                          registration (RFC 7591), JSON
//   POST /api/oauth/token                             the token endpoint, a form
//   POST /api/oauth/revoke                            revocation (RFC 7009), a form
//
// Any other path under /.well-known/ answers 404 JSON. With a session (registerOauthRoutes):
//
//   GET    /api/oauth/authorization?<the request>      what the consent page shows (AuthorizationView)
//   POST   /api/oauth/authorization                    the person's decision (AuthorizationDecision)
//   GET    /api/oauth/grants                           the apps the person let in (AppGrantsResponse)
//   DELETE /api/oauth/grants/:id                       the person takes an app's access away
//
// Rules of the public paths, in this order: an Origin header other than PUBLIC_ORIGIN is refused
// (403; there is no CORS, the vendors call from their servers); a Host other than PUBLIC_ORIGIN's is
// 404, so that the hub's inner address (hub:4400) has none of it; then a limit per client address
// (600 a minute, registration 30 an hour); then the method (405 for any but POST, GET for the
// documents); then the body. Those refusals are the hub's own `{ error: { code, message } }`; every answer of the protocol itself is
// RFC 6749's `{ error, error_description }`. The documents answer `Cache-Control: no-store`, as
// every answer under /api/ does; the token endpoint's answer also `Pragma: no-cache`.
//
// The documents. The issuer is PUBLIC_ORIGIN itself, without a path, and no OpenID document is
// served (the hub issues no ID token). The server's document advertises `offline_access` (Claude
// and ChatGPT look for it) and the resource's does not (the MCP spec says a resource should not);
// no OpenID scope is advertised, so that no app asks for one. Both say CIMD and the `iss` parameter.
//
// Registration. The body is at most 16 KB of JSON (415 otherwise); oauth-clients.ts reads it. An app
// without a secret (`none`) gets an id that follows from its name and return addresses, so that
// registering again makes nothing new; any other gets a random id and a secret (`bmk_…`) shown in this
// answer and never again, with `client_secret_expires_at: 0`. 201 with the metadata as it was taken;
// 400 `invalid_redirect_uri` or `invalid_client_metadata`; 429 when the hub keeps as many apps as it
// may and none can go. The whole hub takes 300 registrations a day, and only one that makes a new app
// counts: a refused body or the same public registration again takes nothing from the day's.
//
// The authorization request is read twice from scratch, for the page's look and for its decision,
// as the page sends its own query unchanged:
//
// - `client_id` once: an `mc_` id of a registered app, or the https address of the app's metadata
//   document, fetched now (oauth-clients.ts). Problems with the app (`unknown_app`,
//   `app_unreadable`) and then with `redirect_uri` (`return_address`: not one the app named, more
//   than one, left out while the app names several, or a host MCP_REDIRECT_HOSTS does not allow) are
//   shown on the page and never sent back: an address the hub cannot trust gets nothing.
// - From then on a problem goes back to the app, as a `back` address the page offers: the return
//   address with `error`, `error_description`, `state` (when it was one of at most 2,000
//   characters) and `iss`. A parameter given twice and a missing or bad `code_challenge` (43 to 128
//   base64url characters, method exactly S256) are `invalid_request`; `response_type` other than
//   `code` is `unsupported_response_type`; `resource`, when given, must be the MCP endpoint's
//   address (scheme and host in any case, one trailing slash) or it is `invalid_target`. Unknown
//   scopes are dropped; with no scope of the board left all three are asked. Read is always part of
//   it, and the page offers only what was asked. A session that acts for a page account (`page_account`) and an account with as many apps as
//   it may have (`too_many`; an app it let in already does not count, as letting it in again replaces
//   its access) go back as `access_denied`.
// - The decision: "Don't allow" goes back as `access_denied`. "Allow" names the scopes the person
//   picked (read among them, none the request did not ask: `invalid_body`) and asks for the password again (checkActorPassword, place `apps`; an
//   account without one confirms through its provider); then a code (`bmc_…`, 120 seconds, one use)
//   goes back with `state` and `iss`. A problem the look would show is refused with its code
//   (`unknown_app`, `app_unreadable`, `return_address`, `invalid_request`, `page_account`,
//   `too_many_apps`), and the page asks for the look again. Both are limited to 20 a minute per
//   account, so that no account makes the hub fetch more often.
//
// The token endpoint takes a form of at most 16 KB, each parameter at most once. An app with a
// secret authenticates with HTTP Basic (RFC 6749 2.3.1, form-encoded parts) or `client_secret` in the
// form, either one but not both; one without a secret sends its `client_id` alone. A failure is 401
// `invalid_client` (with `WWW-Authenticate: Basic` when Basic was used).
//
// - `authorization_code` needs `code` and `code_verifier`; `redirect_uri` and `resource` are checked
//   when given. A code used a second time ends the grant it made. Answer: `access_token` (`bma_…`,
//   an hour), `token_type: Bearer`, `expires_in`, `refresh_token` (`bmr_…`), `scope`.
// - `refresh_token`: an app without a secret gets a new pair, the token it sent is used; the same
//   token again within 60 seconds gets another pair, later it ends the grant. An app with a secret
//   gets a new access token and the same refresh token, whose 90 days start again.
// - Any refusal of a code or a refresh token is `invalid_grant`; a reuse is logged as
//   `oauth.reuse grant=… via=…` (the grant it ended; code or refresh_token) and nothing else of it.
//
// Revocation takes `token`, either kind, and ends its whole grant; it answers 200 for an unknown
// token, and refuses only a failed client authentication. Sent with a client, only that client's
// token ends anything.
//
// Nothing here logs a token, a code, a secret, a password or a document's body.

import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { checkActorPassword } from './account-api.ts';
import { authEnded, clientKey, type Env } from './auth.ts';
import type { HubContext } from './context.ts';
import { apiError, bodyMax, readBody, readCapped } from './http.ts';
import { RateLimiter } from './limiter.ts';
import { AUTHORIZE_PATH, MCP_PATH, type McpSettings } from './mcp-settings.ts';
import type { ClientDocuments } from './oauth-clients.ts';
import { GRANTS_PER_ACCOUNT, type OauthClient, type OauthStore, type Redeemed } from './oauth-store.ts';
import {
  APP_SCOPES,
  type AppGrantsResponse,
  type AppScope,
  type AuthorizationAnswer,
  type AuthorizationProblem,
  type AuthorizationView,
} from './shared/types.ts';

export const SERVER_METADATA_PATH = '/.well-known/oauth-authorization-server';
export const RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource';

/** A form of the token or revocation endpoint, a registration, a decision: at most this many bytes. */
const BODY_MAX_BYTES = 16 * 1024;
/** Requests to the documents, the token and the revocation endpoint per client address and minute. */
const REQUESTS_PER_MINUTE = 600;
const REGISTRATIONS_PER_HOUR = 30;
const REGISTRATIONS_PER_DAY = 300;
/** Looks at and decisions of an app's request per account and minute. */
const AUTHORIZATIONS_PER_MINUTE = 20;
/** `state` is echoed when it has at most this many characters. */
const STATE_MAX = 2_000;
/** A decision's query: the authorization request, at most this long. */
const QUERY_MAX = 8_000;
/** RFC 7636: a challenge of 43 to 128 characters; S256 gives base64url. */
const CHALLENGE = /^[A-Za-z0-9_-]{43,128}$/;
const OFFLINE_ACCESS = 'offline_access';

/** The authorization server's metadata (RFC 8414), exactly. */
export function serverMetadata(settings: McpSettings): Record<string, unknown> {
  const issuer = settings.issuer;
  return {
    issuer,
    authorization_endpoint: `${issuer}${AUTHORIZE_PATH}`,
    token_endpoint: `${issuer}/api/oauth/token`,
    registration_endpoint: `${issuer}/api/oauth/register`,
    revocation_endpoint: `${issuer}/api/oauth/revoke`,
    scopes_supported: [...APP_SCOPES, OFFLINE_ACCESS],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
    revocation_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
    code_challenge_methods_supported: ['S256'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

/** The MCP endpoint's metadata (RFC 9728), exactly. */
export function resourceMetadata(settings: McpSettings, appName: string): Record<string, unknown> {
  return {
    resource: settings.resource,
    authorization_servers: [settings.issuer],
    scopes_supported: [...APP_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: appName,
  };
}

/** Whether `value` names the MCP endpoint: scheme and host in any case, one trailing slash. */
export function resourceFits(settings: McpSettings, value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.search !== '' || url.hash !== '' || value.includes('#') || url.username !== '' || url.password !== '') return false;
  const path = url.pathname.length > 1 && url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname;
  return `${url.origin}${path}` === settings.resource;
}

/** `uri` with `params` added to its query, the rest of it as the app wrote it. */
function withParams(uri: string, params: [string, string][]): string {
  const query = new URLSearchParams(params).toString();
  return uri.includes('?') ? `${uri}${uri.endsWith('?') || uri.endsWith('&') ? '' : '&'}${query}` : `${uri}?${query}`;
}

/** RFC 6749's error answer. */
function oauthError(c: Context, status: 400 | 401, error: string, description: string): Response {
  return c.json({ error, error_description: description }, status);
}

function tooMany(c: Context, limiter: RateLimiter, key: string, message: string): Response {
  c.header('Retry-After', String(Math.max(1, Math.ceil(limiter.retryAfterMs(key) / 1000))));
  return apiError(c, 429, 'too_many_requests', message);
}

/** Origin, Host and the limit of a public path; null when it may go on. */
function intakeRefusal(c: Context<Env>, ctx: HubContext, limiter: RateLimiter, message = 'too many requests from your address; try again in a minute'): Response | null {
  const origin = c.req.header('origin');
  if (origin !== undefined && origin !== ctx.config.publicOrigin) return apiError(c, 403, 'forbidden_origin', `requests from ${origin.slice(0, 200)} are not allowed`);
  const host = (c.req.header('host') ?? new URL(c.req.url).host).toLowerCase();
  if (host !== new URL(ctx.config.publicOrigin).host) return apiError(c, 404, 'not_found', `no endpoint ${c.req.method} ${c.req.path}`);
  const key = clientKey(c, ctx.config);
  return limiter.take(key) ? null : tooMany(c, limiter, key, message);
}

/** The form of the token or revocation endpoint, each parameter once; or the refusal to send. */
async function readForm(c: Context<Env>): Promise<Map<string, string> | Response> {
  const type = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') return apiError(c, 415, 'unsupported_media_type', 'send the parameters as application/x-www-form-urlencoded');
  const text = await readCapped(c.req.raw, BODY_MAX_BYTES);
  if (text === null) return apiError(c, 413, 'payload_too_large', `the body may have at most ${BODY_MAX_BYTES} bytes`);
  const form = new Map<string, string>();
  for (const [name, value] of new URLSearchParams(text)) {
    if (form.has(name)) return oauthError(c, 400, 'invalid_request', `${name.slice(0, 40)} is given more than once`);
    form.set(name, value);
  }
  return form;
}

/** A part of HTTP Basic's credentials, form-encoded (RFC 6749 2.3.1); null when it is not. */
function formDecoded(part: string): string | null {
  try {
    return decodeURIComponent(part.replace(/\+/g, ' '));
  } catch {
    return null;
  }
}

/**
 * The app that sends a form, authenticated: Basic or `client_secret` for one with a secret, its
 * `client_id` alone for one without. Null when the form names no app and `required` is false.
 */
function authenticate(c: Context<Env>, store: OauthStore, form: Map<string, string>, required: boolean): OauthClient | null | Response {
  const header = c.req.header('authorization');
  let id = form.get('client_id');
  let secret = form.get('client_secret');
  let basic = false;
  const refused = (description: string) => {
    if (basic) c.header('WWW-Authenticate', 'Basic realm="apps"');
    return oauthError(c, 401, 'invalid_client', description);
  };
  if (header !== undefined) {
    basic = true;
    const match = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header);
    const decoded = match ? Buffer.from(match[1]!, 'base64').toString('utf8') : '';
    const colon = decoded.indexOf(':');
    const basicId = colon > 0 ? formDecoded(decoded.slice(0, colon)) : null;
    const basicSecret = colon > 0 ? formDecoded(decoded.slice(colon + 1)) : null;
    if (basicId === null || basicSecret === null) return refused('the Authorization header is HTTP Basic with the client id and its secret');
    if (secret !== undefined) return oauthError(c, 400, 'invalid_request', 'authenticate in one way: HTTP Basic or client_secret, not both');
    if (id !== undefined && id !== basicId) return refused('client_id is not the client of the Authorization header');
    id = basicId;
    secret = basicSecret;
  }
  if (id === undefined || id === '') return required ? refused('name the app: client_id') : null;
  const client = store.client(id);
  if (!client) return refused('no app is known by this client_id');
  if (client.authMethod === 'none') {
    if (secret !== undefined && secret !== '') return refused('this app has no secret');
  } else if (secret === undefined || secret === '' || !store.clientSecretFits(client.id, secret)) {
    return refused("the app's secret is missing or wrong");
  }
  return client;
}

/** The scopes asked: the board's of them, read always among them, all three when none is left. */
function askedScopes(scope: string | null): { asked: AppScope[]; offline: boolean } {
  const words = (scope ?? '').split(' ').filter((w) => w !== '');
  const named = APP_SCOPES.filter((s) => words.includes(s));
  const asked = named.length === 0 ? [...APP_SCOPES] : APP_SCOPES.filter((s) => s === 'board:read' || named.includes(s));
  return { asked, offline: words.includes(OFFLINE_ACCESS) };
}

/** An authorization request as read for the page. */
type Checked =
  | { ok: true; client: OauthClient; returnTo: { uri: string; host: string; loopback: boolean }; challenge: string; state: string | null; asked: AppScope[]; offline: boolean; deny: string }
  | { ok: false; problem: AuthorizationProblem; message: string; back: string | null; deny: string | null };

const decisionSchema = z.strictObject(
  {
    query: z.string({ error: 'query is the authorization request as the page has it' }).max(QUERY_MAX, { error: `query has at most ${QUERY_MAX} characters` }),
    allow: z.boolean({ error: 'allow is true or false' }),
    scopes: z.array(z.enum(APP_SCOPES), { error: `scopes lists some of ${APP_SCOPES.join(', ')}` }).max(APP_SCOPES.length).optional(),
    password: z.string().optional(),
  },
  { error: 'the body is { "query", "allow", "scopes"?, "password"? }' },
);

/** The well-known documents, registration, the token and revocation endpoints. */
export function registerOauthIntake(app: Hono<Env>, ctx: HubContext): void {
  const settings = ctx.config.mcp;
  const server = ctx.server;
  if (!server || !settings || !server.oauth || !server.oauthClients) return;
  const store = server.oauth;
  const documents = server.oauthClients;
  const requests = new RateLimiter(REQUESTS_PER_MINUTE, 60_000, Date.now, 10_000, 'forget');
  const registrations = new RateLimiter(REGISTRATIONS_PER_HOUR, 3_600_000, Date.now, 10_000, 'forget');
  const registrationsToday = new RateLimiter(REGISTRATIONS_PER_DAY, 86_400_000, Date.now, 1, 'forget');
  const serverDocument = serverMetadata(settings);
  const resourceDocument = resourceMetadata(settings, ctx.config.appName);

  const onlyPost = (c: Context<Env>) => {
    c.header('Allow', 'POST');
    return apiError(c, 405, 'method_not_allowed', `${c.req.path} takes POST`);
  };

  app.all('/.well-known/*', (c) => {
    c.header('Cache-Control', 'no-store');
    const refused = intakeRefusal(c, ctx, requests);
    if (refused) return refused;
    const path = c.req.path;
    const document = path === SERVER_METADATA_PATH ? serverDocument : path === RESOURCE_METADATA_PATH || path === `${RESOURCE_METADATA_PATH}${MCP_PATH}` ? resourceDocument : null;
    if (!document) return apiError(c, 404, 'not_found', `no document ${path.slice(0, 200)}`);
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      c.header('Allow', 'GET');
      return apiError(c, 405, 'method_not_allowed', `${path} is read with GET`);
    }
    return c.json(document);
  });

  app.all('/api/oauth/register', async (c) => {
    const refused = intakeRefusal(c, ctx, registrations, `at most ${REGISTRATIONS_PER_HOUR} registrations an hour from one address; try again later`);
    if (refused) return refused;
    if (c.req.method !== 'POST') return onlyPost(c);
    const type = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (type !== 'application/json') return apiError(c, 415, 'unsupported_media_type', 'send the client metadata as application/json');
    const text = await readCapped(c.req.raw, BODY_MAX_BYTES);
    if (text === null) return apiError(c, 413, 'payload_too_large', `the body may have at most ${BODY_MAX_BYTES} bytes`);
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return oauthError(c, 400, 'invalid_client_metadata', 'the body must be JSON');
    }
    const read = documents.registration(raw);
    if (!read.ok) return oauthError(c, 400, read.error, read.description);
    const { registration } = read;
    // Only a registration that makes a new app takes from the day's.
    const made = store.register({ name: registration.name, redirectUris: registration.redirectUris, authMethod: registration.authMethod }, () => registrationsToday.take('hub'));
    if (made === 'limited') return tooMany(c, registrationsToday, 'hub', `this server takes at most ${REGISTRATIONS_PER_DAY} new apps a day; try again later`);
    if (made === 'full') return apiError(c, 429, 'too_many_apps', 'this server keeps as many apps as it may; try again later');
    return c.json(
      {
        client_id: made.client.id,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: made.client.name,
        redirect_uris: made.client.redirectUris,
        grant_types: registration.grantTypes,
        response_types: ['code'],
        token_endpoint_auth_method: made.client.authMethod,
        ...(made.secret !== null ? { client_secret: made.secret, client_secret_expires_at: 0 } : {}),
      },
      201,
    );
  });

  app.all('/api/oauth/token', async (c) => {
    const refused = intakeRefusal(c, ctx, requests);
    if (refused) return refused;
    if (c.req.method !== 'POST') return onlyPost(c);
    const form = await readForm(c);
    if (form instanceof Response) return form;
    const client = authenticate(c, store, form, true);
    if (client instanceof Response) return client;
    if (!client) return oauthError(c, 401, 'invalid_client', 'name the app: client_id');
    const resource = form.get('resource');
    const grantType = form.get('grant_type');
    if (grantType === undefined) return oauthError(c, 400, 'invalid_request', 'grant_type is authorization_code or refresh_token');
    if (grantType !== 'authorization_code' && grantType !== 'refresh_token') return oauthError(c, 400, 'unsupported_grant_type', 'grant_type is authorization_code or refresh_token');
    if (resource !== undefined && !resourceFits(settings, resource)) return oauthError(c, 400, 'invalid_target', `this server's tokens are for ${settings.resource} only`);
    let result: Redeemed;
    if (grantType === 'authorization_code') {
      const code = form.get('code');
      const verifier = form.get('code_verifier');
      if (!code || !verifier) return oauthError(c, 400, 'invalid_request', 'an authorization_code grant needs code and code_verifier');
      result = store.redeemCode(code, { client: client.id, redirectUri: form.get('redirect_uri') ?? null, verifier });
    } else {
      const token = form.get('refresh_token');
      if (!token) return oauthError(c, 400, 'invalid_request', 'a refresh_token grant needs refresh_token');
      result = store.refresh(token, client.id);
    }
    if (!result.ok) {
      if (result.reason === 'reused') documents.log(`oauth.reuse grant=${result.grant} via=${grantType === 'authorization_code' ? 'code' : 'refresh_token'}`);
      return oauthError(
        c,
        400,
        'invalid_grant',
        result.reason === 'reused'
          ? 'this was used before: the access it gave has ended; sign in again'
          : grantType === 'authorization_code'
            ? 'the code is not valid (unknown, expired, for another app or return address, or the code_verifier does not fit)'
            : 'the refresh token is not valid (unknown, expired, ended, or for another app); sign in again',
      );
    }
    const { issued } = result;
    c.header('Pragma', 'no-cache');
    return c.json({ access_token: issued.accessToken, token_type: 'Bearer', expires_in: issued.expiresIn, refresh_token: issued.refreshToken, scope: issued.scope });
  });

  app.all('/api/oauth/revoke', async (c) => {
    const refused = intakeRefusal(c, ctx, requests);
    if (refused) return refused;
    if (c.req.method !== 'POST') return onlyPost(c);
    const form = await readForm(c);
    if (form instanceof Response) return form;
    const client = authenticate(c, store, form, false);
    if (client instanceof Response) return client;
    const token = form.get('token');
    if (!token) return oauthError(c, 400, 'invalid_request', 'name the token to revoke: token');
    store.revokeToken(token, client?.id ?? null);
    return c.body(null, 200);
  });
}

/** The authorization the consent page shows and decides, and the grants of Settings. */
export function registerOauthRoutes(app: Hono<Env>, ctx: HubContext): void {
  const settings = ctx.config.mcp;
  const parts = ctx.server;
  if (!parts || !settings || !parts.oauth || !parts.oauthClients) return;
  const store: OauthStore = parts.oauth;
  const documents: ClientDocuments = parts.oauthClients;
  const looks = new RateLimiter(AUTHORIZATIONS_PER_MINUTE, 60_000, Date.now, 10_000, 'forget');

  const looksRefusal = (c: Context<Env>): Response | null => {
    const user = c.get('user');
    return looks.take(user) ? null : tooMany(c, looks, user, `at most ${AUTHORIZATIONS_PER_MINUTE} looks at an app's request a minute; try again in a minute`);
  };

  /** An authorization request, read from scratch. */
  const check = async (c: Context<Env>, query: string): Promise<Checked> => {
    const params = new URLSearchParams(query);
    const shown = (problem: AuthorizationProblem, message: string): Checked => ({ ok: false, problem, message, back: null, deny: null });
    const clientIds = params.getAll('client_id');
    if (clientIds.length !== 1 || clientIds[0] === '') return shown('unknown_app', 'the request names no app (client_id), or more than one');
    const resolved = await documents.resolve(clientIds[0]!);
    if (!resolved.ok) return shown(resolved.problem, resolved.detail);
    const client = resolved.client;
    const redirects = params.getAll('redirect_uri');
    if (redirects.length > 1) return shown('return_address', 'the request names more than one return address');
    const returnTo = documents.returnAddress(client, redirects[0] ?? null);
    if (!returnTo.ok) return shown('return_address', returnTo.detail);
    // From here the return address can be trusted: problems go back to the app.
    const states = params.getAll('state');
    const state = states.length === 1 && states[0]!.length <= STATE_MAX ? states[0]! : null;
    const backWith = (error: string, description: string) =>
      withParams(returnTo.uri, [['error', error], ['error_description', description], ...(state !== null ? [['state', state] as [string, string]] : []), ['iss', settings.issuer]]);
    const deny = backWith('access_denied', 'the person did not allow this app');
    const sentBack = (problem: AuthorizationProblem, error: string, description: string): Checked => ({ ok: false, problem, message: description, back: backWith(error, description), deny });
    if (states.length > 1) return sentBack('request', 'invalid_request', 'state is given more than once');
    if (states.length === 1 && state === null) return sentBack('request', 'invalid_request', `state has at most ${STATE_MAX} characters`);
    for (const name of ['response_type', 'code_challenge', 'code_challenge_method', 'scope', 'resource']) {
      if (params.getAll(name).length > 1) return sentBack('request', 'invalid_request', `${name} is given more than once`);
    }
    const responseType = params.get('response_type');
    if (responseType === null) return sentBack('request', 'invalid_request', 'response_type is code');
    if (responseType !== 'code') return sentBack('request', 'unsupported_response_type', 'this server knows response_type code only');
    const challenge = params.get('code_challenge');
    if (challenge === null || !CHALLENGE.test(challenge)) return sentBack('request', 'invalid_request', 'code_challenge (PKCE) is required: 43 to 128 base64url characters');
    if (params.get('code_challenge_method') !== 'S256') return sentBack('request', 'invalid_request', 'code_challenge_method is S256');
    const resource = params.get('resource');
    if (resource !== null && !resourceFits(settings, resource)) return sentBack('request', 'invalid_target', `this server's tokens are for ${settings.resource} only`);
    const { asked, offline } = askedScopes(params.get('scope'));
    if (c.get('user') !== c.get('actor')) return sentBack('page_account', 'access_denied', 'an app is let in for a person\'s own account: stop acting for the page account first');
    if (store.grantCount(c.get('user'), client.id) >= GRANTS_PER_ACCOUNT) return sentBack('too_many', 'access_denied', `an account may let in at most ${GRANTS_PER_ACCOUNT} apps: take one away in Settings first`);
    return { ok: true, client, returnTo: { uri: returnTo.uri, host: returnTo.host, loopback: returnTo.loopback }, challenge, state, asked, offline, deny };
  };

  app.get('/api/oauth/authorization', async (c) => {
    const limited = looksRefusal(c);
    if (limited) return limited;
    const checked = await check(c, new URL(c.req.url).search.replace(/^\?/, ''));
    const view: AuthorizationView = checked.ok
      ? {
          ok: true,
          app: { name: checked.client.name, confirmedHost: checked.client.kind === 'metadata' ? new URL(checked.client.id).host : null },
          returnsTo: { host: checked.returnTo.host, loopback: checked.returnTo.loopback },
          asked: checked.asked,
        }
      : { ok: false, problem: checked.problem, message: checked.message, back: checked.back };
    return c.json(view);
  });

  app.post('/api/oauth/authorization', bodyMax(BODY_MAX_BYTES), async (c) => {
    const limited = looksRefusal(c);
    if (limited) return limited;
    const body = await readBody(c, decisionSchema);
    if (body instanceof Response) return body;
    const checked = await check(c, body.query.replace(/^\?/, ''));
    if (!checked.ok) {
      if (checked.deny === null) return apiError(c, 400, checked.problem, checked.message);
      if (!body.allow) return c.json({ back: checked.deny } satisfies AuthorizationAnswer);
      if (checked.problem === 'page_account') return apiError(c, 403, 'page_account', checked.message);
      if (checked.problem === 'too_many') return apiError(c, 409, 'too_many_apps', checked.message);
      return apiError(c, 400, 'invalid_request', checked.message);
    }
    if (!body.allow) return c.json({ back: checked.deny } satisfies AuthorizationAnswer);
    const scopes = body.scopes ?? checked.asked;
    if (!scopes.includes('board:read')) return apiError(c, 400, 'invalid_body', 'scopes: reading the board (board:read) is part of every app\'s access');
    if (!scopes.every((s) => checked.asked.includes(s))) return apiError(c, 400, 'invalid_body', `scopes: the app asked for ${checked.asked.join(' ')} only`);
    const wrong = await checkActorPassword(c, ctx, body.password, 'apps');
    if (wrong) return wrong;
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    const scope = [...APP_SCOPES.filter((s) => scopes.includes(s)), ...(checked.offline ? [OFFLINE_ACCESS] : [])].join(' ');
    const code = store.createCode({ client: checked.client, user: c.get('user'), redirectUri: checked.returnTo.uri, redirectHost: checked.returnTo.host, challenge: checked.challenge, scope });
    if (code === 'too_many') return apiError(c, 409, 'too_many_apps', `an account may let in at most ${GRANTS_PER_ACCOUNT} apps: take one away in Settings first`);
    const back = withParams(checked.returnTo.uri, [['code', code], ...(checked.state !== null ? [['state', checked.state] as [string, string]] : []), ['iss', settings.issuer]]);
    return c.json({ back } satisfies AuthorizationAnswer);
  });

  app.get('/api/oauth/grants', (c) => {
    const grants = store.grants(c.get('user')).map((g) => ({
      id: g.id,
      app: g.clientName,
      returnsTo: g.redirectHost,
      scopes: g.scopes,
      createdAt: new Date(g.createdAt).toISOString(),
      lastUsedAt: g.lastUsedAt === null ? null : new Date(g.lastUsedAt).toISOString(),
    }));
    return c.json({ address: settings.resource, grants } satisfies AppGrantsResponse);
  });

  app.delete('/api/oauth/grants/:id', (c) => {
    if (!store.removeGrant(c.get('user'), c.req.param('id'))) return apiError(c, 404, 'not_found', 'this app has no access to your board (any more)');
    return c.json({ ok: true });
  });
}
