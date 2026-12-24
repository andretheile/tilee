// The paths of sign-in through an identity provider. Every one answers 404 `oidc_off` unless the
// administrator named a file of providers (OIDC_FILE).
//
// Signing in, without a session (auth.ts's access `account`, as POST /api/session; with
// TRUSTED_PROXIES only through the proxy, as the code paths; limited per client address):
//
//   POST   /api/signin/oidc/:provider            { purpose: "signin", invite? } -> { url }, and the flow's cookie
//   GET    /api/signin/oidc/:provider/callback   the provider's redirect -> 302 to a fixed path
//   GET    /api/signup/identity                  the sign-in that waits in this browser for its account
//
// An identity no account has, at a `signin` callback: with REGISTRATION=open and places left, it
// waits in the pending identity's cookie and the person goes to the sign-up (`/signup?with=<id>`);
// with REGISTRATION=invite only when the flow was started from a valid invitation's page, and the
// person goes back to it (`/invite/<code>?with=<id>`); otherwise a failure. The account is made by
// the paths that make one today (POST /api/signup, POST /api/invites/:code/accept), without a
// password, the identity inserted in the transaction that makes it. It is never tied to an existing
// account by its address.
//
// A person's own, with a session (auth.ts's access `session`; a session that acts for a page account
// acts for its person, as the passkeys' paths do):
//
//   GET    /api/me/identities                    the person's identities, with whether each signs in now
//   POST   /api/me/identities/:provider          { password } -> { url }, and the flow's cookie
//   DELETE /api/me/identities/:id
//   POST   /api/me/confirm/:provider             { return: <key> } -> { url }, and the flow's cookie
//
// An account without a password confirms through a provider it has where another asks for its
// password again: the provider has the person sign in again, the callback checks that the subject is
// the account's own at that provider, marks the session as confirmed for one request within five
// minutes, for the key's place only and only in this browser (identities.ts, Confirmations), and
// sends the person back to the key's place of the page (CONFIRM_RETURNS).
//
// The callback always answers with a 302 to one of the page's fixed paths: `/` after a sign-in, the
// settings after adding one or confirming, the sign-up or the invitation's page for an identity that
// waits for its account, `/?signin=<code>` for a failure, the code from OidcCallbackFailure.
// Nothing of the request (a `return_to`, the provider's `error_description`) ever reaches the answer.

import type { Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { handleOf } from './account-ids.ts';
import { checkActorPassword } from './account-api.ts';
import { personLimitMet } from './accounts.ts';
import { authEnded, clientKey, setSessionCookie, type Env } from './auth.ts';
import { fromProxyOnly } from './codes-api.ts';
import { accountLimits } from './config.ts';
import type { HubContext, ServerParts } from './context.ts';
import { apiError, bodyMax } from './http.ts';
import { IDENTITY_ID, INVITE_CODE, OIDC_FLOW_MS, pendingIdentity, setConfirmCookie, setPendingCookie, type FlowPurpose, type Identities } from './identities.ts';
import { CLOCK_LEEWAY_S, OidcError, type OidcSignedIn } from './oidc.ts';
import type { OidcProvider } from './oidc-settings.ts';
import { safeEqual } from './secrets.ts';
import { CONFIRM_RETURNS, type ConfirmReturn, type IdentitiesResponse, type OidcCallbackFailure, type OidcStartResponse, type SignupIdentityResponse } from './shared/types.ts';

/** The cookie that carries a flow, on plain http. */
const FLOW_COOKIE = 'board_oidc';
/** The same when PUBLIC_ORIGIN is https: `__Host-` keeps a sibling site from setting it. */
const SECURE_FLOW_COOKIE = '__Host-board_oidc';

/** Where the callback sends a person who added a sign-in: the settings' entry of the ways into the account. */
const IDENTITY_ADDED_PATH = CONFIRM_RETURNS['sign-ins'];

const MAX_BODY_BYTES = 16 * 1024;
/** A provider's code is short; anything longer is no code of a provider. */
const MAX_CODE_CHARS = 2048;

const startSchema = z.strictObject({ purpose: z.literal('signin'), invite: z.string().regex(INVITE_CODE).optional() });
const confirmSchema = z.strictObject({ return: z.enum(Object.keys(CONFIRM_RETURNS) as [ConfirmReturn, ...ConfirmReturn[]]) });

export function registerIdentityRoutes(app: Hono<Env>, ctx: HubContext): void {
  const { config } = ctx;
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const https = config.publicOrigin.startsWith('https:');
  const cookieName = https ? SECURE_FLOW_COOKIE : FLOW_COOKIE;

  const limit = bodyMax(MAX_BODY_BYTES, 'the body is too large');
  const retryAfter = (c: Context, ms: number) => c.header('Retry-After', String(Math.max(1, Math.ceil(ms / 1000))));
  const off = (c: Context) => apiError(c, 404, 'oidc_off', 'this server offers no sign-in through another service (OIDC_FILE is not set)');
  const unknownProvider = (c: Context) => apiError(c, 404, 'unknown_provider', 'this server offers no sign-in through this service');
  const unreachable = (c: Context) => apiError(c, 502, 'oidc_unreachable', 'the sign-in service does not answer right now; try again later, or sign in with your password');
  const notFound = (c: Context) => apiError(c, 404, 'not_found', 'there is no such sign-in');

  /** Sign-in through a provider, or null while OIDC_FILE is not set. */
  const on = (): Identities | null => server.identities;

  // With TRUSTED_PROXIES, only through the proxy, as the code paths; only where the feature is on, so
  // that a server without it answers every path 404 `oidc_off`.
  if (server.identities) {
    const fromProxy = fromProxyOnly(config);
    for (const path of ['/api/signin/oidc/*', '/api/me/identities', '/api/me/identities/*', '/api/me/confirm/*']) app.use(path, fromProxy);
  }

  // Lax: a Strict cookie does not come along with the provider's redirect back to the callback. It
  // lives as long as the flow; the flow's end is in the cookie too, signed.
  const setFlowCookie = (c: Context, value: string) => setCookie(c, cookieName, value, { httpOnly: true, secure: https, sameSite: 'Lax', path: '/', maxAge: OIDC_FLOW_MS / 1000 });
  const clearFlowCookie = (c: Context) => deleteCookie(c, cookieName, { httpOnly: true, secure: https, sameSite: 'Lax', path: '/' });

  /** Starts a flow: the cookie, and the provider's address for the page. */
  const start = async (c: Context, identities: Identities, provider: OidcProvider, purpose: FlowPurpose): Promise<Response> => {
    let started: { url: string; cookie: string };
    try {
      started = await identities.start(provider, purpose);
    } catch (error) {
      if (error instanceof OidcError) return unreachable(c);
      throw error;
    }
    setFlowCookie(c, started.cookie);
    return c.json({ url: started.url } satisfies OidcStartResponse);
  };

  /** Every failure of a callback: one of the fixed codes, to the one fixed path. */
  const failed = (c: Context, code: OidcCallbackFailure) => c.redirect(`/?signin=${code}`, 302);

  // --- signing in ---------------------------------------------------------------------------------

  app.post('/api/signin/oidc/:provider', limit, async (c) => {
    const identities = on();
    if (!identities) return off(c);
    const provider = identities.provider(c.req.param('provider'));
    if (!provider) return unknownProvider(c);
    const client = clientKey(c, config);
    if (!identities.limits.starts.take(client)) {
      retryAfter(c, identities.limits.starts.retryAfterMs(client));
      return apiError(c, 429, 'too_many_attempts', 'too many sign-in attempts from your address; try again in 15 minutes');
    }
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return apiError(c, 400, 'invalid_json', 'the body must be JSON');
    }
    const body = startSchema.safeParse(raw);
    if (!body.success) return apiError(c, 400, 'invalid_body', 'send { "purpose": "signin" }, with "invite" from an invitation\'s page');
    return start(c, identities, provider, body.data.invite === undefined ? { kind: 'signin' } : { kind: 'signin', invite: body.data.invite });
  });

  app.get('/api/signin/oidc/:provider/callback', async (c) => {
    const identities = on();
    if (!identities) return off(c);
    // The address of the page that follows carries nothing of this one's.
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
    const carried = getCookie(c, cookieName);
    // The flow ends here, whatever comes of it: its cookie goes with this answer.
    clearFlowCookie(c);
    const provider = identities.provider(c.req.param('provider'));
    if (!provider) return failed(c, 'oidc_failed');
    const flow = identities.flows.read(carried);
    if (flow === 'ended' || (flow === null && carried === undefined)) return failed(c, 'oidc_expired');
    if (flow === null || flow.provider !== provider.id) return failed(c, 'oidc_failed');
    const state = c.req.query('state');
    if (state === undefined || !safeEqual(state, flow.state)) return failed(c, 'oidc_failed');
    // Counted only for a flow of the hub's own: a request without one costs an HMAC and is answered at
    // once, so that nobody spends the allowance of an address that many people share.
    const client = clientKey(c, config);
    if (!identities.limits.callbacks.take(client)) return failed(c, 'oidc_busy');
    // The provider's own answer of a failure, with the flow's state: only its code is looked at.
    const error = c.req.query('error');
    if (error !== undefined) return failed(c, error === 'access_denied' ? 'oidc_cancelled' : 'oidc_failed');
    const code = c.req.query('code');
    if (code === undefined || code.length === 0 || code.length > MAX_CODE_CHARS) return failed(c, 'oidc_failed');
    // A flow reaches the code exchange once: the same cookie and answer again are refused here.
    if (!identities.flows.use(flow)) return failed(c, 'oidc_failed');
    const exchanged = await identities.limits.exchanges.run(async () => {
      try {
        return await identities.client(provider).signIn({ code, verifier: flow.verifier, redirectUri: identities.redirectUri(provider), nonce: flow.nonce });
      } catch (error) {
        if (error instanceof OidcError) return error;
        throw error;
      }
    });
    if (exchanged.busy) return failed(c, 'oidc_busy');
    if (exchanged.value instanceof OidcError) return failed(c, ['timeout', 'network'].includes(exchanged.value.reason) ? 'oidc_unreachable' : 'oidc_failed');
    const signedIn = exchanged.value;
    // Each purpose on its own.
    switch (flow.purpose.kind) {
      case 'signin':
        return signIn(c, identities, provider, signedIn, flow.purpose.invite ?? null);
      case 'link':
        return link(c, identities, provider, signedIn.subject, flow.purpose);
      case 'confirm':
        return confirm(c, identities, provider, signedIn, flow.started, flow.purpose);
    }
  });

  /**
   * `signin`: the identity's account signs in, refused as a password sign-in refuses it. An identity
   * no account has waits for its account where the server takes one (`unknown`).
   */
  const signIn = (c: Context, identities: Identities, provider: OidcProvider, signedIn: OidcSignedIn, invite: string | null): Response => {
    const subject = signedIn.subject;
    const identity = identities.store.byIssuerSubject(provider.issuer, subject);
    if (!identity) return unknown(c, identities, provider, signedIn, invite);
    // An account being deleted is answered as one that does not exist, as a password sign-in answers it.
    if (!identity || identity.provider !== provider.id || server.accounts.beingDeleted(identity.userId) || !server.accounts.person(identity.userId)) return failed(c, 'oidc_unknown');
    if (server.accounts.suspended(identity.userId)) return failed(c, 'oidc_suspended');
    let session: string;
    try {
      session = server.accounts.createSession(identity.userId);
    } catch {
      return failed(c, 'oidc_suspended');
    }
    identities.store.recordUse(identity.id);
    setSessionCookie(c, config, session);
    server.events?.tell('signin.done', { account: identity.userId, how: 'provider' });
    return c.redirect('/', 302);
  };

  /**
   * An identity no account has, at a sign-in: by REGISTRATION. `open`, with a place left: it waits
   * for the sign-up. `invite`, or an invitation's page in `open`: it waits for the invitation's page
   * when the flow was started there and the invitation holds. Only an address the provider proves
   * (`mailProven`, and `email_verified` true) goes with it; it is used for the new account's address
   * and for nothing else, never to find an account.
   */
  const unknown = (c: Context, identities: Identities, provider: OidcProvider, signedIn: OidcSignedIn, invite: string | null): Response => {
    if (config.registration === 'closed') return failed(c, 'oidc_closed');
    const address = provider.mailProven && signedIn.emailVerified ? signedIn.email : null;
    const waiting = (inviteCode: string | null) =>
      setPendingCookie(c, config, identities.pending.make({ provider: provider.id, issuer: provider.issuer, subject: signedIn.subject, address, invite: inviteCode }));
    if (invite !== null && server.accounts.invite(invite)) {
      waiting(invite);
      return c.redirect(`/invite/${invite}?with=${provider.id}`, 302);
    }
    if (config.registration !== 'open') return failed(c, 'oidc_unknown');
    if (personLimitMet(server.accounts.accountCountsNow(), accountLimits(config))) return failed(c, 'oidc_full');
    waiting(null);
    return c.redirect(`/signup?with=${provider.id}`, 302);
  };

  /** The session the flow was started in, still for its person: the session cookie is Lax, so it comes along with the provider's redirect. */
  const sameSession = (c: Context<Env>, purpose: { session: string; person: string }): boolean => {
    const session = c.get('session');
    return session !== undefined && safeEqual(session, purpose.session) && c.get('actor') === purpose.person && c.get('stillAuthorized')();
  };

  /** `link`: the identity is added to the person who started the flow, only in the session it was started in. */
  const link = (c: Context<Env>, identities: Identities, provider: OidcProvider, subject: string, purpose: Extract<FlowPurpose, { kind: 'link' }>): Response => {
    const person = purpose.person;
    if (!sameSession(c, purpose)) return failed(c, 'oidc_failed');
    if (server.accounts.suspended(person)) return failed(c, 'oidc_suspended');
    if (server.accounts.beingDeleted(person) || !server.accounts.person(person)) return failed(c, 'oidc_failed');
    const added = identities.store.add(person, { provider: provider.id, issuer: provider.issuer, subject });
    if (!added.ok) return failed(c, added.reason === 'identity_taken' ? 'oidc_taken' : 'oidc_exists');
    if (added.value.added) tell(person, 'identity-added', provider.name);
    return c.redirect(IDENTITY_ADDED_PATH, 302);
  };

  /**
   * `confirm`: only in the session it was started in, and only with the person's own identity at
   * this provider: whoever signs in to another account at the provider confirms nothing. A provider
   * that says when the person last signed in there (`auth_time`) must say a moment after the flow
   * began, within the clock's leeway: one that let a sign-in of an hour ago stand did not have the
   * person sign in again (`oidc_stale`). A token without `auth_time` is taken as it is, as some
   * providers send none whatever they are asked. Then the
   * session is marked for the place the key names, this browser gets the confirmation's cookie, and
   * the person goes back to that place.
   */
  const confirm = (c: Context<Env>, identities: Identities, provider: OidcProvider, signedIn: OidcSignedIn, started: number, purpose: Extract<FlowPurpose, { kind: 'confirm' }>): Response => {
    const person = purpose.person;
    if (!sameSession(c, purpose)) return failed(c, 'oidc_failed');
    if (server.accounts.suspended(person)) return failed(c, 'oidc_suspended');
    if (server.accounts.beingDeleted(person) || !server.accounts.person(person)) return failed(c, 'oidc_failed');
    const identity = identities.store.byIssuerSubject(provider.issuer, signedIn.subject);
    if (!identity || identity.userId !== person || identity.provider !== provider.id) return failed(c, 'oidc_failed');
    if (signedIn.authTime !== null && signedIn.authTime * 1000 < started - CLOCK_LEEWAY_S * 1000) return failed(c, 'oidc_stale');
    identities.store.recordUse(identity.id);
    setConfirmCookie(c, config, identities.confirmations.mark(purpose.session, person, purpose.back));
    return c.redirect(CONFIRM_RETURNS[purpose.back], 302);
  };

  // --- an identity that waits for its account -----------------------------------------------------

  app.get('/api/signup/identity', (c) => {
    const identities = on();
    if (!identities) return off(c);
    const found = pendingIdentity(c, config, identities);
    const provider = found !== null && found !== 'ended' ? identities.provider(found.provider) : null;
    if (found === null || found === 'ended' || !provider) return apiError(c, 404, 'no_identity', 'no sign-in through another service waits here: it ended after 15 minutes, or none was started');
    const code = server.codes !== null && (found.invite !== null || found.address === null);
    return c.json({ provider: { id: provider.id, name: provider.name }, address: found.address?.display ?? null, code } satisfies SignupIdentityResponse);
  });

  // --- the person's own ---------------------------------------------------------------------------

  /** The person who signed in: also while the session acts for a page account, the identities are the person's. */
  const personOf = (c: Context<Env>): string => c.get('actor') || c.get('user');

  /** The person is told by mail whenever a sign-in is added or removed, when they have an address. */
  const tell = (person: string, kind: 'identity-added' | 'identity-removed', provider: string) => {
    const address = server.accounts.address(person);
    if (address) server.mail?.queueNotice(kind, address, server.accounts.language(person) ?? 'en', { handle: handleOf(server.db, person), provider });
  };

  app.get('/api/me/identities', (c) => {
    const identities = on();
    if (!identities) return off(c);
    return c.json({ identities: identities.list(personOf(c)) } satisfies IdentitiesResponse);
  });

  // Adding asks for the password again, as adding a passkey does, under the password's limits.
  app.post('/api/me/identities/:provider', limit, async (c) => {
    const identities = on();
    if (!identities) return off(c);
    const person = server.accounts.person(personOf(c));
    const session = c.get('session');
    if (!person || !session) return apiError(c, 401, 'not_signed_in', 'sign in first');
    const provider = identities.provider(c.req.param('provider'));
    if (!provider) return unknownProvider(c);
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return apiError(c, 400, 'invalid_json', 'the body must be JSON');
    }
    if (identities.store.forUser(person.id).some((identity) => identity.provider === provider.id)) return apiError(c, 409, 'identity_exists', `this account has a sign-in with ${provider.name} already; remove it first to add another`);
    const wrong = await checkActorPassword(c, ctx, (raw as { password?: unknown } | null)?.password, 'sign-ins');
    if (wrong) return wrong;
    // The session may have ended while the password was checked.
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    return start(c, identities, provider, { kind: 'link', session, person: person.id });
  });

  // Confirming, for an account without a password: an account with one is asked for it instead.
  app.post('/api/me/confirm/:provider', limit, async (c) => {
    const identities = on();
    if (!identities) return off(c);
    const person = server.accounts.person(personOf(c));
    const session = c.get('session');
    if (!person || !session) return apiError(c, 401, 'not_signed_in', 'sign in first');
    const provider = identities.provider(c.req.param('provider'));
    if (!provider) return unknownProvider(c);
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return apiError(c, 400, 'invalid_json', 'the body must be JSON');
    }
    const body = confirmSchema.safeParse(raw);
    if (!body.success) return apiError(c, 400, 'invalid_body', `send { "return": <one of ${Object.keys(CONFIRM_RETURNS).join(', ')}> }`);
    if (server.accounts.hasPassword(person.id)) return apiError(c, 409, 'has_password', 'this account confirms with its password');
    const own = identities.store.forUser(person.id).find((identity) => identity.provider === provider.id);
    if (!own || !identities.available(own)) return apiError(c, 409, 'no_sign_in', `this account has no sign-in with ${provider.name}`);
    const client = clientKey(c, config);
    if (!identities.limits.starts.take(client)) {
      retryAfter(c, identities.limits.starts.retryAfterMs(client));
      return apiError(c, 429, 'too_many_attempts', 'too many sign-in attempts from your address; try again in 15 minutes');
    }
    return start(c, identities, provider, { kind: 'confirm', session, person: person.id, back: body.data.return });
  });

  app.delete('/api/me/identities/:id', (c) => {
    const identities = on();
    if (!identities) return off(c);
    const person = personOf(c);
    const id = c.req.param('id') ?? '';
    const own = identities.store.forUser(person);
    const found = own.find((identity) => identity.id === id);
    if (!found) return notFound(c);
    // An account without a password keeps its last way in that signs in.
    const withPassword = server.accounts.userWithPassword(person);
    if (withPassword?.password === '' && identities.available(found) && !own.some((other) => other.id !== found.id && identities.available(other))) {
      return apiError(c, 409, 'last_sign_in', 'this is the last way into this account; add another first');
    }
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    if (!identities.store.remove(person, found.id)) return notFound(c);
    tell(person, 'identity-removed', identities.info(found).name);
    return c.json({ ok: true });
  });
}
