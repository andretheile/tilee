// The paths of mail and codes: codes without a session, registering
// with an address, a forgotten password, what the sign-in page offers, an address for an account
// that has none (or a new one), and the operator's texts: the privacy notice, the imprint and
// the terms of use, whose acceptance making an account takes.
//
// The paths without a session belong to the kind `account` (auth.ts): no session needed,
// no token of the board taken. Besides, a request that changes something must carry
// Origin equal to PUBLIC_ORIGIN (403 `forbidden_origin`), also without a session, and with
// TRUSTED_PROXIES set they take requests only from a trusted proxy's connection (403
// `not_from_workspace`), so that no workspace can send mail through them. The paths of an address for an
// existing account take the same rule about the proxy.
//
// Nothing a path answers says whether an address has an account, before the right code: codes.ts.

import { handleOf } from './account-ids.ts';
import { noticesChanged } from './notice-events.ts';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { checkActorPassword } from './account-api.ts';
import { handleProblemMessage, normalizeHandle, peopleLeft, personLimitMet, type UserRecord } from './accounts.ts';
import { maskAddress, parseAddress, type Address } from './addresses.ts';
import { clearPendingCookie, pendingIdentity, type PendingIdentity } from './identities.ts';
import { clientKey, sessionCookie, setSessionCookie, type Env } from './auth.ts';
import { peerAddress } from './caller.ts';
import { CHALLENGE_TTL_MS, sessionSecret, type Challenge, type CodeHub, type ResendResult, type VerifyResult } from './codes.ts';
import { accountLimits, accountsLeftShown, effectiveMaxSignupsPerDay, effectiveWorkspaceMode, invitedMode, type HubConfig } from './config.ts';
import { workspaceStatus, type HubContext, type ServerParts } from './context.ts';
import { boardCameToHub, seedHubBoard } from './hub-board.ts';
import { apiError, bodyMax } from './http.ts';
import { passwordNotice } from './mail-texts.ts';
import { OPERATOR_TEXT_SPECS } from './operator-texts.ts';
import { isTrustedProxy } from './proxies.ts';
import { insertCreateJob } from './provisioning.ts';
import { hashPassword, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from './secrets.ts';
import { checkDisplayName } from './shared/names.ts';
import {
  isLanguage,
  type AddressStarted,
  type CodeCurrent,
  type CodeResent,
  type CodeStarted,
  type CodeVerified,
  type HandleCheck,
  type Language,
  type MeResponse,
  type OperatorTextResponse,
  type SigninOptions,
} from './shared/types.ts';
import { canonicalTimeZone } from './timezones.ts';

/** The cookie that ties a challenge to its browser, on plain http. */
const CODE_COOKIE = 'board_code';
/** The same when PUBLIC_ORIGIN is https: `__Host-` keeps a sibling site from setting it. */
const SECURE_CODE_COOKIE = '__Host-board_code';

const MAX_BODY_BYTES = 16 * 1024;
const INVITE_CODE = /^[A-Za-z0-9_-]{43}$/;
const STATE_CHANGING = (method: string) => !['GET', 'HEAD', 'OPTIONS'].includes(method);

interface CodeRoutesOptions {
  /** The answer of `GET /api/me` for an account, as account-api.ts makes it. */
  me: (user: UserRecord, actor?: string) => MeResponse;
}

/** The form of the hash `GET /api/terms` gives with the text: the SHA-256 of the file's bytes, in lowercase hex. */
const TERMS_HASH = /^[0-9a-f]{64}$/;

/**
 * On a server with terms of use, an account is made in the page,
 * and the board's "Accept" accepts, only with `"terms"`, the hash that `GET /api/terms` gave with the
 * text the page showed. Anything else, `true` too, is refused with 400 `terms_required`, whatever the
 * page did; the hash of another text than the hub's now with 409 `terms_changed`, and nothing is kept:
 * the hub never records as accepted a text the person may not have seen. Without terms the field is
 * not looked at.
 */
export function termsRefusal(c: Context, server: Pick<ServerParts, 'texts'>, given: unknown): Response | null {
  const terms = server.texts.terms;
  if (terms === null) return null;
  if (typeof given !== 'string' || !TERMS_HASH.test(given)) {
    return apiError(c, 400, 'terms_required', 'this server has terms of use: they are accepted with "terms", the hash GET /api/terms gives with their text');
  }
  if (given !== terms.hash) return apiError(c, 409, 'terms_changed', 'the terms of use changed after the page loaded them: nothing was kept; load them again (GET /api/terms) and accept those');
  return null;
}

/**
 * The rule of the paths without a session that a workspace must never reach: a request that changes
 * something carries the board's own Origin (403 `forbidden_origin`), and with TRUSTED_PROXIES set the
 * request comes through a trusted proxy's connection (403 `not_from_workspace`).
 */
export function fromProxyOnly(config: HubConfig): MiddlewareHandler<Env> {
  return async (c, next) => {
    if (STATE_CHANGING(c.req.method) && c.req.header('origin') !== config.publicOrigin) {
      return apiError(c, 403, 'forbidden_origin', 'a request that changes something must carry the board’s own Origin');
    }
    if (config.trustedProxies.length > 0) {
      const socket = peerAddress(c) ?? '';
      if (!isTrustedProxy(config.trustedProxies, socket)) {
        return apiError(c, 403, 'not_from_workspace', 'this path takes requests through the board’s proxy only, never from a workspace');
      }
    }
    return next();
  };
}

export function registerCodeRoutes(app: Hono<Env>, ctx: HubContext, options: CodeRoutesOptions): void {
  const { config } = ctx;
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const https = config.publicOrigin.startsWith('https:');
  const cookieName = https ? SECURE_CODE_COOKIE : CODE_COOKIE;

  // --- what every page without a session may ask -----------------------------------------------

  app.get('/api/signin/options', (c) =>
    c.json({
      addresses: server.accounts.hasAddresses(),
      codes: server.codes !== null,
      privacy: server.texts.privacy !== null,
      imprint: server.texts.imprint !== null,
      appName: config.appName,
      registration: config.registration,
      workspaceMode: effectiveWorkspaceMode(config),
      // What a new person would meet now, by the counts that MAX_ACCOUNTS
      // and MAX_PEOPLE are checked against; null on a server of invited people or with the setting off.
      accountsLeft: accountsLeftShown(config) ? peopleLeft(server.accounts.accountCountsNow(), accountLimits(config)) : null,
      // The server's switch, never whether anyone has a passkey.
      ...(server.passkeys ? { passkeys: true as const } : {}),
      // What the help may say of this server, each left out while off.
      ...(server.channels.telegramSetUp ? { telegram: true as const } : {}),
      // The server's switch, never whether anyone allowed notifications on a device.
      ...(server.devices ? { devices: true as const } : {}),
      ...(config.pages ? { pages: true as const } : {}),
      // The server's switch, never whether anyone connected a mailbox.
      ...(server.mailboxes ? { mailboxes: true as const } : {}),
      // The server's switch for apps with access (MCP), never whether anyone let one in.
      ...(config.mcp ? { apps: true as const } : {}),
      ...(server.proposals ? { galleryProposals: true as const } : {}),
      ...(server.others ? { otherServers: true as const } : {}),
      ...(server.events ? { events: true as const } : {}),
      // Left out on a server without terms.
      ...(server.texts.terms ? { terms: true as const } : {}),
      // The providers of OIDC_FILE, left out while there is none.
      ...(server.identities ? { providers: server.identities.options } : {}),
    } satisfies SigninOptions),
  );

  // The operator's texts are anyone's (auth.ts): as their files have them, or 404 without one.
  for (const spec of OPERATOR_TEXT_SPECS) {
    app.get(`/api/${spec.id}`, (c) => {
      const found = server.texts[spec.id];
      if (!found) return apiError(c, 404, `no_${spec.id}`, `this server has no ${spec.name} (${spec.setting})`);
      // The terms with the hash an acceptance sends back.
      return c.json((spec.id === 'terms' ? { text: found.text, hash: found.hash } : { text: found.text }) satisfies OperatorTextResponse);
    });
  }

  // --- the rules of these paths ------------------------------------------------------------------

  const fromProxy = fromProxyOnly(config);
  for (const path of ['/api/codes', '/api/codes/*', '/api/signup', '/api/signup/*', '/api/password-reset', '/api/me/address', '/api/me/address/*']) app.use(path, fromProxy);

  const limit = bodyMax(MAX_BODY_BYTES, 'the body is too large');
  const retryAfter = (c: Context, ms: number) => c.header('Retry-After', String(Math.max(1, Math.ceil(ms / 1000))));
  const codesOff = (c: Context) => apiError(c, 409, 'codes_off', 'this server sends no mail, so no code can be sent (mail is not set up)');
  // One refusal for either limit; its message names the one met.
  const accountsFull = (c: Context, met: 'MAX_ACCOUNTS' | 'MAX_PEOPLE') =>
    apiError(c, 409, 'accounts_full', met === 'MAX_PEOPLE' ? 'this server has reached its maximum number of people (MAX_PEOPLE)' : 'this server has reached its maximum number of accounts (MAX_ACCOUNTS)');
  const noChallenge = (c: Context) => apiError(c, 404, 'no_challenge', 'there is no code for this page: it ended, it was asked for in another browser, or more than an hour ago');
  const busy = (c: Context): Response => {
    retryAfter(c, 1000);
    return apiError(c, 429, 'busy', 'other passwords are being checked right now; try again in a moment');
  };

  const setCodeCookie = (c: Context, id: string, ms = CHALLENGE_TTL_MS) =>
    setCookie(c, cookieName, id, { httpOnly: true, secure: https, sameSite: 'Strict', path: '/', maxAge: Math.max(1, Math.floor(ms / 1000)) });
  const clearCodeCookie = (c: Context) => deleteCookie(c, cookieName, { httpOnly: true, secure: https, sameSite: 'Strict', path: '/' });
  const browserId = (c: Context): string | undefined => getCookie(c, cookieName);

  const json = async (c: Context): Promise<Record<string, unknown> | Response> => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return apiError(c, 400, 'invalid_json', 'the body must be JSON');
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return apiError(c, 400, 'invalid_body', 'the body must be a JSON object');
    return raw as Record<string, unknown>;
  };
  const languageOf = (value: unknown): Language | null | undefined => (value === undefined ? undefined : isLanguage(value) ? value : null);
  const invalidAddress = (c: Context) => apiError(c, 400, 'invalid_address', 'that is not an e-mail address');
  /** 429 `too_many_codes`, with the limit that refused it: the address's, the invitation's, the account's or the challenge's sends. */
  const tooManyCodes = (c: Context, limit: string): Response =>
    c.json({ error: { code: 'too_many_codes', message: 'as many codes went out as may for now; use the newest mail, or wait' }, limit }, 429);
  const startRefused = (c: Context, refusal: NonNullable<ReturnType<CodeHub['startRefusal']>>): Response => {
    switch (refusal.reason) {
      case 'too_many_attempts':
        retryAfter(c, refusal.retryAfterMs);
        return apiError(c, 429, 'too_many_attempts', 'too many codes were asked for from your address; try again in an hour');
      case 'too_many_codes':
        return tooManyCodes(c, refusal.limit);
      case 'mail_unavailable':
        return apiError(c, 503, 'mail_unavailable', 'no e-mail can be sent right now; try again in a few minutes');
      case 'busy':
        return apiError(c, 503, 'busy', 'too many codes are waiting to be typed right now; try again in a few minutes');
    }
  };
  const resendAnswer = (c: Context, challenge: Challenge, result: ResendResult, codes: CodeHub): Response => {
    if (result.ok) {
      const view = codes.view(challenge);
      return c.json({ resendAt: view.resendAt, sendsLeft: view.sendsLeft } satisfies CodeResent, 202);
    }
    switch (result.reason) {
      case 'already_verified':
        return apiError(c, 409, 'already_verified', 'this address is confirmed already');
      case 'code_expired':
        return apiError(c, 410, 'code_expired', 'the code no longer works; ask for a new one');
      case 'invalid_invite':
        return apiError(c, 404, 'invalid_invite', 'this invite is not valid: it may have been used, withdrawn or have expired');
      case 'registration_closed':
        return apiError(c, 409, 'registration_closed', 'invitations are switched off on this server: no new account can be made now');
      case 'too_soon':
        retryAfter(c, result.retryAfterMs);
        return apiError(c, 429, 'too_soon', 'wait a moment before the code is sent again');
      case 'too_many_codes':
        return tooManyCodes(c, result.limit);
      case 'mail_unavailable':
        return apiError(c, 503, 'mail_unavailable', 'no e-mail can be sent right now; try again in a few minutes');
    }
  };
  /** The answer to a code that was not right, or null when it was. */
  const verifyRefused = (c: Context, result: VerifyResult): Response | null => {
    if (result.ok) return null;
    switch (result.reason) {
      case 'too_many_attempts':
        retryAfter(c, result.retryAfterMs);
        return apiError(c, 429, 'too_many_attempts', 'too many codes were typed from your address; try again in 15 minutes');
      case 'already_verified':
        return apiError(c, 409, 'already_verified', 'this code was used already');
      case 'code_expired':
        return c.json({ error: { code: 'code_expired', message: result.endedBy === 'tries' ? 'the code was typed wrong too often; ask for a new one' : 'the code has expired; ask for a new one' }, reason: result.endedBy }, 410);
      case 'wrong_code':
        return c.json({ error: { code: 'wrong_code', message: 'that code is not right' }, triesLeft: result.triesLeft }, 400);
    }
  };
  const codeOf = async (c: Context): Promise<string | Response> => {
    const body = await json(c);
    if (body instanceof Response) return body;
    if (typeof body.code !== 'string' || body.code.length > 64) return apiError(c, 400, 'invalid_body', 'send { "code": "<the 8 digits from the e-mail>" }');
    return body.code;
  };

  // --- codes without a session ------------------------------------------------------

  app.post('/api/codes', limit, async (c) => {
    const codes = server.codes;
    if (!codes) return codesOff(c);
    const body = await json(c);
    if (body instanceof Response) return body;
    const purpose = body.purpose;
    if (purpose !== 'signup' && purpose !== 'reset') return apiError(c, 400, 'invalid_purpose', 'purpose is "signup" or "reset"');
    const address = parseAddress(body.address);
    if (!address) return invalidAddress(c);
    let invite: string | null = null;
    if (purpose === 'signup') {
      const rawInvite = typeof body.invite === 'string' && body.invite !== '' ? body.invite : null;
      if (rawInvite !== null) {
        invite = INVITE_CODE.test(rawInvite) ? rawInvite : null;
        if (!invite || !server.accounts.invite(invite)) return apiError(c, 404, 'invalid_invite', 'this invite is not valid: it may have been used, withdrawn or have expired');
        if (config.registration === 'closed') return apiError(c, 409, 'registration_closed', 'invitations are switched off on this server: no new account can be made now');
      } else if (config.registration === 'open') {
        // The kept counts: as current as a count, since any write makes them be taken again.
        const met = personLimitMet(server.accounts.accountCountsNow(), accountLimits(config));
        if (met) return accountsFull(c, met);
      } else if (config.registration === 'closed') {
        return apiError(c, 409, 'registration_closed', 'registration is switched off on this server: no new account can be made now');
      } else {
        return apiError(c, 404, 'invalid_invite', 'this invite is not valid: it may have been used, withdrawn or have expired');
      }
    }
    const language = languageOf(body.language);
    if (language === null) return apiError(c, 400, 'invalid_language', 'language must be "en" or "de"');
    const client = clientKey(c, config);
    const open = purpose === 'signup' && invite === null;
    const refused = codes.startRefusal(client, address, purpose, { invite, open });
    if (refused) return startRefused(c, refused);
    // An open sign-up's code is held to the day's limits,
    // kept in the database: MAX_SIGNUPS_PER_DAY from everyone, a few per client address, and no second
    // code to one address within 10 minutes. The same for every address, whether it has an account.
    if (open) {
      const held = codes.openSignupRefusal(client, address, effectiveMaxSignupsPerDay(config));
      if (held) {
        retryAfter(c, held.retryAfterMs);
        if (held.limit === 'day') return apiError(c, 429, 'too_many_signups', 'as many people signed up today as this server takes in a day; try again tomorrow');
        if (held.limit === 'client') return apiError(c, 429, 'too_many_attempts', 'too many sign-ups were asked for from your address today; try again tomorrow');
        return tooManyCodes(c, 'address');
      }
    }
    // Ends a challenge this browser holds, and starts the new one.
    const earlier = codes.byBrowser(browserId(c));
    if (earlier) codes.end(earlier);
    const { id, challenge } = codes.startBrowser({ purpose, address, language: language ?? 'en', invite, client });
    if (open) codes.countOpenSignup(client, address);
    setCodeCookie(c, id);
    const view = codes.view(challenge);
    return c.json({ purpose, address: view.address, expiresAt: view.expiresAt, resendAt: view.resendAt, sendsLeft: view.sendsLeft } satisfies CodeStarted, 202);
  });

  /** The challenge this browser holds, with its id; null (and the cookie cleared) when there is none. */
  const current = (c: Context): { challenge: Challenge; id: string } | null => {
    const id = browserId(c);
    const challenge = server.codes?.byBrowser(id) ?? null;
    if (!challenge || !id) {
      if (id !== undefined) clearCodeCookie(c);
      return null;
    }
    return { challenge, id };
  };

  app.get('/api/codes/current', (c) => {
    const found = current(c);
    if (!found || !server.codes) return noChallenge(c);
    return c.json(server.codes.view(found.challenge) satisfies CodeCurrent);
  });

  app.post('/api/codes/current/resend', (c) => {
    const found = current(c);
    if (!found || !server.codes) return noChallenge(c);
    return resendAnswer(c, found.challenge, server.codes.resend(found.challenge, found.id), server.codes);
  });

  app.post('/api/codes/current/verify', limit, async (c) => {
    const code = await codeOf(c);
    if (code instanceof Response) return code;
    const found = current(c);
    const codes = server.codes;
    if (!found || !codes) return noChallenge(c);
    const result = codes.verify(found.challenge, code, clientKey(c, config), found.id);
    const refused = verifyRefused(c, result);
    if (refused) return refused;
    // Verified for 60 minutes from now (10 for a new password): the cookie lasts as long.
    setCodeCookie(c, found.id, codes.verifiedFor(found.challenge));
    const view = codes.view(found.challenge);
    return c.json({ purpose: view.purpose, address: view.address, handle: view.handle } satisfies CodeVerified);
  });

  app.delete('/api/codes/current', (c) => {
    const found = current(c);
    if (found) server.codes?.end(found.challenge);
    clearCodeCookie(c);
    return c.json({ ok: true });
  });

  // --- registering with an address ------------------------------------------

  /** The browser's verified challenge of `purpose`, or null. */
  const verified = (c: Context, purpose: 'signup' | 'reset'): Challenge | null => {
    const found = current(c);
    return found && found.challenge.purpose === purpose && found.challenge.state === 'verified' ? found.challenge : null;
  };

  /** The identity that waits in this browser for its account (identities.ts), or null. */
  const waiting = (c: Context): PendingIdentity | 'ended' | null => pendingIdentity(c, config, server.identities);
  const identityEnded = (c: Context) => apiError(c, 410, 'identity_expired', 'the sign-in through another service waited more than 15 minutes for its account: start again');

  app.get('/api/signup/handle', (c) => {
    const challenge = verified(c, 'signup');
    const pending = challenge ? null : waiting(c);
    if (!challenge && (pending === null || pending === 'ended')) return noChallenge(c);
    // With a code's challenge, its own count; with an identity that waits, a count per client address.
    const allowed = challenge ? server.codes!.takeHandleCheck(challenge) : server.identities!.limits.handleChecks.take(clientKey(c, config));
    if (!allowed) {
      retryAfter(c, 60_000);
      return apiError(c, 429, 'too_many_checks', 'too many handles were checked in a minute; wait a moment');
    }
    const invite = challenge ? challenge.invite : (pending as PendingIdentity).invite;
    const handle = normalizeHandle((c.req.query('handle') ?? '').slice(0, 200));
    const problem = server.accounts.handleProblem(handle, { exceptInvite: invite });
    // A handle that only a provisioner's inventory takes is "taken" here like any other; the machine is the operator's.
    return c.json({ handle, available: problem === null, problem, message: problem ? handleProblemMessage(handle, problem) : null } satisfies HandleCheck);
  });

  // Makes an account with the address the browser's code proved, and a password; or, with no password
  // and an identity that waits in this browser (identities.ts), with that sign-in through a provider
  // instead of a password: then the address is the provider's where the provider proves it, and no
  // code is needed for an open sign-up; otherwise the code's, which must be there as today.
  app.post('/api/signup', limit, async (c) => {
    const found = verified(c, 'signup');
    const pending = waiting(c);
    if (!found && pending === null) return noChallenge(c);
    const body = await json(c);
    if (body instanceof Response) return body;
    const withIdentity = pending !== null && body.password === undefined;
    if (withIdentity && pending === 'ended') return identityEnded(c);
    const identity = withIdentity ? (pending as PendingIdentity) : null;
    const provider = identity ? server.identities!.provider(identity.provider)! : null;
    // The address the provider proved, for an open sign-up only; an invitation proves it by its code.
    const provenAddress = identity && identity.invite === null ? identity.address : null;
    const challenge = provenAddress ? null : found;
    if (!provenAddress && !challenge) return noChallenge(c);
    if (identity && challenge && challenge.invite !== identity.invite) {
      return apiError(c, 409, 'identity_mismatch', `the sign-in with ${provider!.name} was started for ${identity.invite ? 'an invitation' : 'an open sign-up'}, and the code for ${challenge.invite ? 'an invitation' : 'an open sign-up'}: start again`);
    }
    const invite = identity ? identity.invite : challenge!.invite;
    const address: Address = provenAddress ?? challenge!.address;
    const handle = normalizeHandle(typeof body.handle === 'string' ? body.handle.slice(0, 200) : '');
    const problem = server.accounts.handleProblem(handle, { exceptInvite: invite });
    if (problem === 'invalid' || problem === 'reserved') {
      return apiError(c, 400, problem === 'invalid' ? 'invalid_handle' : 'reserved_handle', handleProblemMessage(handle, problem));
    }
    const name = typeof body.name === 'string' && body.name.length <= 1000 ? checkDisplayName(body.name) : null;
    if (!name || !name.ok) return apiError(c, 400, 'invalid_name', name && !name.ok ? name.message : 'name is required');
    const password = body.password;
    if (!identity && (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH)) {
      return apiError(c, 400, 'invalid_password', `the password must have ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters`);
    }
    let timezone: string | null = null;
    if (body.timezone !== undefined && body.timezone !== null) {
      timezone = typeof body.timezone === 'string' && body.timezone.length <= 64 ? canonicalTimeZone(body.timezone) : null;
      if (!timezone) return apiError(c, 400, 'invalid_timezone', 'timezone must be an IANA name such as "Europe/Berlin"');
    }
    const language = body.language === null ? undefined : languageOf(body.language);
    if (language === null) return apiError(c, 400, 'invalid_language', 'language must be "en" or "de"');
    // On a server with terms of use, no account without their acceptance;
    // the last of the body's checks, for an invitation and an open sign-up alike.
    const noTerms = termsRefusal(c, server, body.terms);
    if (noTerms) return noTerms;
    const terms = server.texts.terms?.hash ?? null;
    // An identity that some account has by now (its own, made with this cookie, or another's) makes none;
    // the transaction below decides again.
    if (identity && server.identities!.store.byIssuerSubject(identity.issuer, identity.subject)) {
      return apiError(c, 409, 'identity_taken', `this sign-in with ${provider!.name} belongs to another account already: sign in with it`);
    }
    const chosenLang = language ?? challenge?.language ?? 'en';
    /** The new account's password: its hash, or none with a sign-in through a provider. */
    const passwordHash = async (): Promise<string | Response> => {
      if (identity) return '';
      const hashed = await server.passwordChecks.run(() => hashPassword(password as string));
      return hashed.busy ? busy(c) : hashed.value;
    };
    const withIt = identity ? { identity: { provider: identity.provider, issuer: identity.issuer, subject: identity.subject } } : {};
    const addressTaken = () =>
      apiError(c, 409, 'address_taken', provider ? `this address belongs to another account already: sign in to it with its password, and add sign-in with ${provider.name} in Settings` : 'this address belongs to another account already: sign in with it instead');
    const identityTaken = () => apiError(c, 409, 'identity_taken', `this sign-in with ${provider!.name} belongs to another account already: sign in with it`);
    /** The account is made: the code and the identity that waited end, and the session begins. */
    const made = (user: UserRecord): Response => {
      if (challenge) {
        server.codes?.end(challenge);
        clearCodeCookie(c);
      }
      if (identity) clearPendingCookie(c, config);
      setSessionCookie(c, config, server.accounts.createSession(user.id));
      server.events?.tell('account.made', { account: user.id, how: invite ? 'invitation' : 'open' });
      return c.json(options.me(user), 201);
    };

    // Open registration: no invite required when REGISTRATION=open. The new
    // account is always a board on the hub: nothing is queued on the server for it.
    if (!invite) {
      if (config.registration !== 'open') return apiError(c, 409, 'registration_closed', 'registration is switched off on this server: no new account can be made now');
      if (problem === 'taken') return apiError(c, 409, 'handle_taken', handleProblemMessage(handle, 'taken'));
      const limits = accountLimits(config);
      const met = personLimitMet(server.accounts.accountCountsNow(), limits);
      if (met) return accountsFull(c, met);
      // Without a code, the day's limits of an open sign-up are held here, where a code would have
      // been asked for, and counted once the account is made.
      const client = clientKey(c, config);
      if (provenAddress) {
        const held = server.codes?.openSignupRefusal(client, address, effectiveMaxSignupsPerDay(config));
        if (held) {
          retryAfter(c, held.retryAfterMs);
          if (held.limit === 'day') return apiError(c, 429, 'too_many_signups', 'as many people signed up today as this server takes in a day; try again tomorrow');
          if (held.limit === 'client') return apiError(c, 429, 'too_many_attempts', 'too many sign-ups were asked for from your address today; try again tomorrow');
          return tooManyCodes(c, 'address');
        }
      }
      const hashed = await passwordHash();
      if (hashed instanceof Response) return hashed;
      const result = server.accounts.createOpenAccount(
        { handle, name: name.name, password: hashed, language: chosenLang, timezone },
        { registration: config.registration, ...limits, address, terms, ...withIt },
      );
      if (!result.ok) {
        switch (result.reason) {
          case 'registration_closed':
            return apiError(c, 409, 'registration_closed', 'registration is switched off on this server: no new account can be made now');
          case 'accounts_full':
            return accountsFull(c, personLimitMet(server.accounts.accountCounts(), limits) ?? 'MAX_ACCOUNTS');
          case 'address_taken':
            return addressTaken();
          case 'identity_taken':
            return identityTaken();
          case 'taken':
            return apiError(c, 409, 'handle_taken', handleProblemMessage(handle, 'taken'));
          default:
            return apiError(c, 400, 'invalid_handle', handleProblemMessage(handle, result.reason));
        }
      }
      if (provenAddress) server.codes?.countOpenSignup(client, address);
      // seedHubBoard never throws; a first board that cannot be made
      // costs the person nothing, and the account and its session stay.
      await seedHubBoard(ctx, result.user.id, chosenLang);
      return made(result.user);
    }

    if (!server.accounts.invite(invite)) return apiError(c, 404, 'invalid_invite', 'this invite is not valid: it may have been used, withdrawn or have expired');
    if (config.registration === 'closed') return apiError(c, 409, 'registration_closed', 'invitations are switched off on this server: no new account can be made now');
    const fixed = server.accounts.invite(invite)!.handle;
    if (fixed !== null && fixed !== handle) return apiError(c, 400, 'handle_mismatch', 'this invite is for another handle');
    if (problem === 'taken') return apiError(c, 409, 'handle_taken', handleProblemMessage(handle, 'taken'));
    // With WORKSPACE_MODE=byo an invitation makes a board on the hub, which uses no place.
    const mode = invitedMode(config);
    if (mode === 'provisioned' && server.accounts.places(config.maxWorkspaces).used + 1 > config.maxWorkspaces) {
      return apiError(c, 409, 'no_places_left', 'this server has no place left for a new workspace (MAX_WORKSPACES); ask the person who sent you the invitation');
    }
    const hashed = await passwordHash();
    if (hashed instanceof Response) return hashed;
    // One transaction: the person with the password (or the identity), the address as confirmed, the
    // onboarding record, the invitation and its place used up, and the workspace's create job.
    const provisioning = server.provisioning;
    const result = server.accounts.acceptInvite(
      invite,
      { handle, name: name.name, password: hashed, language: chosenLang, timezone },
      { total: config.maxWorkspaces, registration: config.registration, onboarding: true, queue: provisioning ? insertCreateJob : undefined, address, workspaceMode: mode, terms, ...withIt },
    );
    if (!result.ok) {
      switch (result.reason) {
        case 'invalid_invite':
          return apiError(c, 404, 'invalid_invite', 'this invite is not valid: it may have been used, withdrawn or have expired');
        case 'registration_closed':
          return apiError(c, 409, 'registration_closed', 'invitations are switched off on this server: no new account can be made now');
        case 'no_places_left':
          return apiError(c, 409, 'no_places_left', 'this server has no place left for a new workspace (MAX_WORKSPACES)');
        case 'handle_mismatch':
          return apiError(c, 400, 'handle_mismatch', 'this invite is for another handle');
        case 'address_taken':
          return addressTaken();
        case 'identity_taken':
          return identityTaken();
        case 'taken':
          return apiError(c, 409, 'handle_taken', handleProblemMessage(handle, 'taken'));
        default:
          return apiError(c, 400, 'invalid_handle', handleProblemMessage(handle, result.reason));
      }
    }
    server.invitations.changed();
    if (mode === 'hub') await seedHubBoard(ctx, result.user.id, chosenLang);
    else provisioning?.queued(result.user.id);
    return made(result.user);
  });

  // --- a forgotten password ---------------------------------------------------------

  app.post('/api/password-reset', limit, async (c) => {
    const challenge = verified(c, 'reset');
    if (!challenge || !challenge.person) return noChallenge(c);
    const body = await json(c);
    if (body instanceof Response) return body;
    const password = body.password;
    if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
      return apiError(c, 400, 'invalid_password', `the password must have ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters`);
    }
    // The account whose confirmed address it still is; one that changed its address meanwhile is not.
    const person = challenge.person;
    if (server.accounts.userByAddress(challenge.address.lookup) !== person) return noChallenge(c);
    const hashed = await server.passwordChecks.run(() => hashPassword(password));
    if (hashed.busy) return busy(c);
    // A suspended account gets no code by mail, so it never gets here;
    // and were it to, it would get no session.
    if (server.accounts.suspended(person)) return noChallenge(c);
    const set = server.accounts.setPassword(person, hashed.value);
    if (!set) return noChallenge(c);
    const user = set.user;
    // The own token ended, the board is the hub's again.
    if (set.move) await boardCameToHub(ctx, user.id, set.move);
    server.codes?.end(challenge);
    clearCodeCookie(c);
    // Every session of the person ended; so do their open event streams.
    ctx.sessionStreams.recheck(user.id);
    // The workspace token the person made ended with the new password.
    if (!server.accounts.workspaceTokenInfo(user.id).hasToken) {
      server.triggers.disconnect(user.id);
      ctx.bus.publish(user.id, { event: 'workspace', data: workspaceStatus(server, user.id) });
    }
    setSessionCookie(c, config, server.accounts.createSession(user.id));
    server.events?.tell('signin.done', { account: user.id, how: 'code' });
    // The passkeys and the identities ended with the sessions, and the mail says so.
    server.passkeys?.challenges.forgetPerson(user.id);
    server.identities?.confirmations.forgetPerson(user.id);
    const address = server.accounts.address(user.id);
    const notice = passwordNotice('code', { passkeys: set.passkeysRemoved, identities: set.identitiesRemoved });
    if (address && notice) server.mail?.queueNotice(notice, address, server.accounts.language(user.id) ?? challenge.language, { handle: user.handle });
    return c.json(options.me(user));
  });

  // --- an address for an existing account -------------------------------------------

  /** The session's id, and the person who signed in. */
  const signedIn = (c: Context<Env>): { sessionId: string; person: string } | null => {
    const sessionId = sessionCookie(c, config);
    const person = c.get('actor');
    return sessionId && person ? { sessionId, person } : null;
  };

  app.post('/api/me/address', limit, async (c) => {
    const codes = server.codes;
    if (!codes) return codesOff(c);
    const who = signedIn(c);
    if (!who) return apiError(c, 401, 'not_signed_in', 'sign in first');
    const body = await json(c);
    if (body instanceof Response) return body;
    const address = parseAddress(body.address);
    if (!address) return invalidAddress(c);
    const language = languageOf(body.language);
    if (language === null) return apiError(c, 400, 'invalid_language', 'language must be "en" or "de"');
    // The password again, under the limits of a sign-in; a wrong one counts as a failed sign-in.
    const wrong = await checkActorPassword(c, ctx, body.password, 'address');
    if (wrong) return wrong;
    const client = clientKey(c, config);
    if (server.accounts.address(who.person)?.lookup === address.lookup) return apiError(c, 409, 'same_address', 'this is your address already');
    const refused = codes.startRefusal(client, address, 'address', { person: who.person });
    if (refused) return startRefused(c, refused);
    const challenge = codes.startSession({ sessionId: who.sessionId, person: who.person, address, language: language ?? server.accounts.language(who.person) ?? 'en', client });
    const view = codes.view(challenge);
    return c.json({ address: view.address, expiresAt: view.expiresAt, resendAt: view.resendAt, sendsLeft: view.sendsLeft } satisfies AddressStarted, 202);
  });

  /** This session's challenge and its secret part, or null. */
  const sessionChallenge = (c: Context<Env>): { challenge: Challenge; secret: string; person: string } | null => {
    const who = signedIn(c);
    const challenge = who ? (server.codes?.bySession(who.sessionId) ?? null) : null;
    if (!who || !challenge || !challenge.nonce || challenge.person !== who.person) return null;
    return { challenge, secret: sessionSecret(who.sessionId, challenge.nonce), person: who.person };
  };

  app.post('/api/me/address/resend', (c) => {
    const found = sessionChallenge(c);
    if (!found || !server.codes) return noChallenge(c);
    return resendAnswer(c, found.challenge, server.codes.resend(found.challenge, found.secret), server.codes);
  });

  app.post('/api/me/address/verify', limit, async (c) => {
    const code = await codeOf(c);
    if (code instanceof Response) return code;
    const found = sessionChallenge(c);
    const codes = server.codes;
    if (!found || !codes) return noChallenge(c);
    const refused = verifyRefused(c, codes.verify(found.challenge, code, clientKey(c, config), found.secret));
    if (refused) return refused;
    codes.end(found.challenge);
    const address: Address = found.challenge.address;
    const stored = server.accounts.setAddress(found.person, address);
    if (!stored.ok) {
      if (stored.reason === 'address_taken') return apiError(c, 409, 'address_taken', 'this address belongs to another account');
      return apiError(c, 403, 'not_a_person', 'only a person has an address');
    }
    // The nudge to add an address goes.
    noticesChanged(ctx.bus, found.person);
    // The earlier address hears of the change, with the new one hidden.
    const previous = stored.previous;
    if (previous && previous.lookup !== address.lookup) {
      server.mail?.queueNotice('address-changed', previous, server.accounts.language(found.person) ?? found.challenge.language, { handle: handleOf(server.db, found.person), masked: maskAddress(address.display) });
    }
    return c.json({ address: address.display });
  });
}
