// Accounts and sessions: who is signed in, signing in and out, invites, the
// links that set a new password, and the account's time zone. Signing in takes a
// handle, an e-mail address or a full address; the paths of mail and codes are in codes-api.ts.
//
// Sign-in cannot stall the hub or lock someone out. Every password
// hash, for signing in, accepting an invite or setting a new password, goes through one limit of 2
// at once (server.passwordChecks); a request beyond it is answered 429 at once. Before any hash, a
// sign-in passes two limits: 30 attempts in 15 minutes per client address, whatever the login, and
// 5 failures in 15 minutes per login (a handle, or an address in the form that finds its account) and address.
// There is no limit per handle from every address: it let anyone lock a known handle.

import { handleOf, idOf, toldOf } from './account-ids.ts';
import { noticesChanged } from './notice-events.ts';
import { parsePersonAddress, personAddress } from '@tilee/rules/addresses';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { handleProblemMessage, normalizeHandle, NOT_OWNER_MESSAGE, type UserRecord } from './accounts.ts';
import { parseAddress } from './addresses.ts';
import { clearSessionCookie, clientKey, sessionCookie, setSessionCookie, type Env } from './auth.ts';
import { registerCodeRoutes, termsRefusal } from './codes-api.ts';
import { effectiveWorkspaceMode, invitedMode, LOCAL_USER, serverName } from './config.ts';
import { HANDOVER_TRIES } from './handover-state.ts';
import { boardCameToHub, seedHubBoard } from './hub-board.ts';
import { workspaceStatus, type HubContext, type ServerParts } from './context.ts';
import { apiError, readBody, bodyMax } from './http.ts';
import { RateLimiter } from './limiter.ts';
import { passwordNotice } from './mail-texts.ts';
import { registerPasskeyRoutes } from './passkeys-api.ts';
import { registerIdentityRoutes } from './identities-api.ts';
import { clearConfirmCookie, clearPendingCookie, confirmCookie, pendingIdentity } from './identities.ts';
import { insertCreateJob } from './provisioning.ts';
import {
  hashPassword,
  hashSecret,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  verifyPassword,
} from './secrets.ts';
import { checkDisplayName } from './shared/names.ts';
import {
  isLanguage,
  type AccountSettingsResponse,
  type ConfirmReturn,
  type LinkInfo,
  type MeResponse,
  type StorageResponse,
  type WakeResponse,
  type WorkspacePairingResponse,
  type WorkspaceTokenCreatedResponse,
} from './shared/types.ts';
import { canonicalTimeZone } from './timezones.ts';
import { usageOf } from './usage.ts';

const MAX_ACCOUNT_BODY_BYTES = 16 * 1024;
/** Workspace tokens one account may make in 24 hours. */
const OWN_TOKENS_PER_DAY = 10;
const CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const password = z
  .string({ error: 'password is required' })
  .min(PASSWORD_MIN_LENGTH, { error: `the password must have at least ${PASSWORD_MIN_LENGTH} characters` })
  .max(PASSWORD_MAX_LENGTH, { error: `the password may have at most ${PASSWORD_MAX_LENGTH} characters` });

// `login` is a handle or, with an `@`, an address.
const signInSchema = z.object({
  login: z.string({ error: 'login is required: a handle or an e-mail address' }).max(300),
  password: z.string({ error: 'password is required' }).max(PASSWORD_MAX_LENGTH),
});

/**
 * A display name as the user typed it, made to follow the rules for names: tidied (NFC,
 * single spaces), or refused with the reason. Everywhere a name is set uses this.
 */
export const displayNameSchema = z
  .string({ error: 'name is required' })
  .max(1000, { error: 'the name is too long' })
  .transform((raw, ctx) => {
    const check = checkDisplayName(raw);
    if (check.ok) return check.name;
    ctx.addIssue({ code: 'custom', message: check.message });
    return z.NEVER;
  });

const acceptSchema = z.object({
  handle: z.string({ error: 'handle is required' }).max(200),
  name: displayNameSchema,
  // Left out only with a sign-in through a provider that waits for this invitation (identities.ts).
  password: password.optional(),
  // The language the invitation's page was in; checked below for its own code.
  language: z.unknown().optional(),
  // The acceptance of the terms of use, the hash of the text the page
  // showed (termsRefusal), looked at only where the server has them.
  terms: z.unknown().optional(),
});

const resetSchema = z.object({ password });

// The time zone, the language, or both. `ifNone`: the language only while the account has none
// (a page's guess from the browser), decided by the hub, so that it never overwrites a choice.
const meSchema = z
  .object({
    timezone: z.string({ error: 'timezone must be an IANA name such as "Europe/Berlin"' }).max(64).optional(),
    language: z.unknown().optional(),
    ifNone: z.boolean({ error: 'ifNone must be true or false' }).optional(),
  })
  .refine((body) => body.timezone !== undefined || body.language !== undefined, {
    error: 'give "timezone" (an IANA name such as "Europe/Berlin"), "language" ("en" or "de"), or both',
  })
  .refine((body) => body.ifNone === undefined || body.language !== undefined, { error: '"ifNone" goes with "language"' });

// `{ "sleep": true | false }` and nothing else.
const accountSchema = z.strictObject({ sleep: z.boolean({ error: 'sleep must be true or false' }) }, { error: 'the body is { "sleep": true | false }' });

const invalidLanguage = (c: Context) => apiError(c, 400, 'invalid_language', 'language must be "en" or "de"');

/**
 * The password of the person behind the session, asked again before something that cannot be undone
 * or that adds a way in (deleting an account, a workspace token, a connector, a new address, a
 * passkey, a sign-in through a provider), under the limits of a sign-in: 30 attempts in 15 minutes
 * per client address, 5 failures per person and address, two hashes at once. Every path that asks
 * for the password again asks through this. Null when it is right; otherwise the refusal to send.
 *
 * A person without a password (made through a provider) has none to give: the request passes when
 * the session confirmed through the person's provider within five minutes for `place` (the key of
 * CONFIRM_RETURNS whose page asks), in this browser, which carries the confirmation's cookie; that
 * confirmation is used up by it, and its cookie ends with this answer (identities.ts,
 * Confirmations). Otherwise, and whatever password it sends, 401 `confirmation_required`, and a
 * confirmation that waits stays.
 */
export async function checkActorPassword(c: Context<Env>, ctx: HubContext, rawPassword: unknown, place: ConfirmReturn): Promise<Response | null> {
  const server = ctx.server;
  if (!server) return apiError(c, 404, 'not_found', 'server mode only');
  const retryAfter = (ms: number) => c.header('Retry-After', String(Math.max(1, Math.ceil(ms / 1000))));
  const actorId = c.get('actor') || c.get('user');
  if (server.accounts.person(actorId) && !server.accounts.hasPassword(actorId)) {
    const session = c.get('session');
    if (session !== undefined && server.identities?.confirmations.take(session, actorId, place, confirmCookie(c, ctx.config))) {
      clearConfirmCookie(c, ctx.config);
      return null;
    }
    return apiError(c, 401, 'confirmation_required', 'this account has no password: confirm that it is you by signing in with the service you use for it, then try again');
  }
  if (typeof rawPassword !== 'string' || rawPassword.length === 0 || rawPassword.length > PASSWORD_MAX_LENGTH) {
    return apiError(c, 400, 'password_required', 'enter your current password to continue');
  }
  const client = clientKey(c, ctx.config);
  if (!server.signInAttempts.take(client)) {
    retryAfter(server.signInAttempts.retryAfterMs(client));
    return apiError(c, 429, 'too_many_attempts', 'too many sign-in attempts from your address; try again in 15 minutes');
  }
  // The same count as the sign-in's with this handle.
  const key = `${handleOf(server.db, actorId)}\n${client}`;
  if (server.signInFailures.blocked(key, client)) {
    retryAfter(server.signInFailures.retryAfterMs(key, client));
    return apiError(c, 429, 'too_many_attempts', 'too many failed sign-ins; try again in 15 minutes');
  }
  const person = server.accounts.userWithPassword(actorId);
  if (!person) return apiError(c, 401, 'not_signed_in', 'sign in first');
  const checked = await server.passwordChecks.run(() => verifyPassword(rawPassword, person.password));
  if (checked.busy) {
    retryAfter(1000);
    return apiError(c, 429, 'busy', 'other passwords are being checked right now; try again in a moment');
  }
  if (!checked.value) {
    server.signInFailures.fail(key, client);
    server.events?.tell('signin.refused', { account: actorId, how: 'password' });
    return apiError(c, 401, 'bad_credentials', 'the password is wrong');
  }
  server.signInFailures.clear(key);
  return null;
}

export function registerAccountRoutes(app: Hono<Env>, ctx: HubContext): void {
  const { config } = ctx;

  /** The account the session acts for, and the person behind it while that is a page account. */
  const me = (user: UserRecord, actor: string = user.id): MeResponse => {
    const person = actor !== user.id ? ctx.server?.accounts.user(actor) : null;
    // The language is the person's who signed in, also while the session acts
    // for a page account, as being an administrator is.
    const body: MeResponse = {
      user: toldOf(user),
      timezone: ctx.server?.accounts.timezone(user.id) ?? null,
      language: ctx.server?.accounts.language(actor || user.id) ?? null,
    };
    if (person) {
      body.kind = user.kind;
      body.actor = toldOf(person);
    }
    if (ctx.server) {
      // Being an administrator belongs to the person who signed in, also while
      // the session acts for a page account. The first visit is the account's own.
      body.admin = ctx.server.invitations.isAdmin(actor);
      body.onboarding = ctx.server.onboarding.state(user.id);
      // The address of the person who signed in, as typed; a page account has none.
      body.address = ctx.server.accounts.address(actor || user.id)?.display ?? null;
      body.server = serverName(config);
      if (ctx.server.others) body.otherServers = true;
      // The person who signed in confirms through a provider instead of a password.
      if (!ctx.server.accounts.hasPassword(actor || user.id)) body.noPassword = true;
      // The builder is the person's who signed in, also while the session acts for a page account.
      if (!ctx.server.accounts.hasBuilder(actor || user.id)) body.noBuilder = true;
      // How this account's workspace runs (`hub`, `provisioned`, or `byo`).
      body.workspaceMode = user.workspaceMode;
      // Whether the person who signed in is to be told of the terms; theirs,
      // never a page account's, also while the session acts for one.
      const terms = ctx.server.texts.terms;
      if (terms) {
        const kept = ctx.server.accounts.termsAccepted(actor || user.id);
        if (kept?.hash !== terms.hash) body.terms = kept ? 'changed' : 'new';
      }
    }
    return body;
  };

  app.get('/api/me', (c) => {
    if (!ctx.server) return c.json({ user: { handle: LOCAL_USER, name: LOCAL_USER }, timezone: null, language: null } satisfies MeResponse);
    const user = ctx.server.accounts.user(c.get('user'));
    if (!user) return apiError(c, 401, 'not_signed_in', 'sign in first');
    return c.json(me(user, c.get('actor')));
  });

  // How much of the limit the account's widget data takes, and the
  // runner's last report of the workspace's file space and database.
  app.get('/api/me/storage', async (c) => {
    const user = c.get('user');
    const own = await ctx.server?.accountRecords.of(user);
    return c.json({ ...(await ctx.store.usage(user)), workspace: own ? usageOf(own) : null } satisfies StorageResponse);
  });

  if (!ctx.server) return;
  const server: ServerParts = ctx.server;

  // The user's time zone, for the schedules of routines. The shell sets it
  // from the browser on first sign-in, and the user changes it in the settings. The language
  // is the person's: the shell saves the browser's the first time it learns it (with `ifNone`, so
  // that a language set meanwhile stays; the answer says the one the account has), and the
  // person changes it in the settings. Both are checked before either is written.
  app.put('/api/me', bodyMax(1024, 'the body is too large'), async (c) => {
    const body = await readBody(c, meSchema);
    if (body instanceof Response) return body;
    const language = body.language === undefined ? undefined : isLanguage(body.language) ? body.language : null;
    if (language === null) return invalidLanguage(c);
    const timezone = body.timezone === undefined ? undefined : canonicalTimeZone(body.timezone);
    if (body.timezone !== undefined && !timezone) {
      return apiError(c, 400, 'invalid_timezone', `"${body.timezone.slice(0, 64)}" is not a time zone; use an IANA name such as "Europe/Berlin"`);
    }
    const id = c.get('user');
    const user = server.accounts.user(id);
    if (!user) return apiError(c, 401, 'not_signed_in', 'sign in first');
    if (timezone && server.accounts.setTimezone(id, timezone)) {
      const own = await server.accountRecords.of(id);
      server.routines.timezoneChanged(own);
      server.fits.changed(id);
      await own.saved();
    }
    if (language) server.accounts.setLanguage(c.get('actor') || id, language, body.ifNone === true);
    return c.json(me(user, c.get('actor')));
  });
  // The account switches sleeping off (or on again) for its own
  // workspace; on a server without sleeping the choice is kept and changes nothing.
  app.patch('/api/account', bodyMax(1024, 'the body is too large'), async (c) => {
    const body = await readBody(c, accountSchema);
    if (body instanceof Response) return body;
    const id = c.get('user');
    if (!server.accounts.user(id)) return apiError(c, 401, 'not_signed_in', 'sign in first');
    server.sleep.setAllowed(id, body.sleep);
    return c.json({ sleep: body.sleep, workspace: workspaceStatus(server, id) } satisfies AccountSettingsResponse);
  });

  // "Try again" after a wake that failed; answered at once, the page
  // hears the rest as `workspace` events.
  app.post('/api/wake', (c) => {
    const id = c.get('user');
    server.sleep.retry(id);
    return c.json({ workspace: workspaceStatus(server, id) } satisfies WakeResponse, 202);
  });

  const limit = bodyMax(MAX_ACCOUNT_BODY_BYTES, 'the body is too large');

  const signIn = (c: Context<Env>, user: UserRecord, status: 200 | 201 = 200): Response => {
    setSessionCookie(c, config, server.accounts.createSession(user.id));
    return c.json(me(user), status);
  };

  const retryAfter = (c: Context, ms: number) => c.header('Retry-After', String(Math.max(1, Math.ceil(ms / 1000))));
  const suspended = (c: Context) => apiError(c, 403, 'account_suspended', 'this account is suspended by the administrator of this server');
  /** A new password ended the workspace token the person made; its runner goes now. */
  const passwordSet = (user: string) => {
    if (server.accounts.workspaceTokenInfo(user).hasToken) return;
    server.triggers.disconnect(user);
    ctx.bus.publish(user, { event: 'workspace', data: workspaceStatus(server, user) });
  };
  /** Two password checks are running: refused at once, never queued. */
  const busy = (c: Context): Response => {
    retryAfter(c, 1000);
    return apiError(c, 429, 'busy', 'other passwords are being checked right now; try again in a moment');
  };

  app.post('/api/session', limit, async (c) => {
    const body = await readBody(c, signInSchema);
    if (body instanceof Response) return body;
    const login = body.login.trim();
    // Per address first, whatever the login, then per login and
    // address; both before any password is checked, and before any account is looked up. An IPv6
    // address counts by its /64.
    const address = clientKey(c, config);
    if (!server.signInAttempts.take(address)) {
      retryAfter(c, server.signInAttempts.retryAfterMs(address));
      return apiError(c, 429, 'too_many_attempts', 'too many sign-in attempts from your address; try again in 15 minutes');
    }
    // The failures count per login and client address, a login under the form by which an account
    // is looked up: an address under the form that finds its account, so that every spelling of one
    // address is one count whether it has an account or not; a handle under its normal form; never
    // under the account, so that an address and a handle of one account are counted apart and no
    // count shows whether they belong together. A new pair counts toward the share of the client
    // address's networks (limiter.ts), so that made-up logins cannot fill the table.
    // A person of this server is named by their full address too (`anna@tilee.example`), which looks like
    // an e-mail address and is counted as one.
    const own = serverName(config);
    const person = parsePersonAddress(login, own);
    const here = person?.server === null ? person.handle : null;
    const full = here !== null && login.lastIndexOf('@') > 0 ? personAddress(here, own) : null;
    const lookup = parseAddress(full ?? login)?.lookup ?? null;
    const key = `${lookup ?? full ?? here ?? login.toLowerCase()}\n${address}`;
    if (server.signInFailures.blocked(key, address)) {
      retryAfter(c, server.signInFailures.retryAfterMs(key, address));
      return apiError(c, 429, 'too_many_attempts', 'too many failed sign-ins; try again in 15 minutes');
    }
    // An address finds the account whose confirmed address it is, before the person whose full address it is.
    const named = (lookup && server.accounts.userByAddress(lookup)) ?? (here === null ? null : idOf(server.db, here));
    // An account being deleted is answered as one that does not exist, and so is one without a
    // password (`''`), which signs in only through an identity provider.
    const found = named && !server.accounts.beingDeleted(named) ? server.accounts.userWithPassword(named) : null;
    const user = found && found.password !== '' ? found : null;
    // An unknown login costs the same time and gives the same answer as a wrong password.
    const checked = await server.passwordChecks.run(async () => verifyPassword(body.password, user?.password ?? (await server.accounts.unknownUserHash())));
    if (checked.busy) return busy(c);
    if (!user || !checked.value) {
      server.signInFailures.fail(key, address);
      server.events?.tell('signin.refused', { account: user?.id ?? null, how: 'password' });
      return apiError(c, 401, 'bad_credentials', 'the login or the password is wrong');
    }
    // A success forgets this login's failures from this address.
    server.signInFailures.clear(key);
    // A suspended account does not sign in; only the right password
    // learns that it is suspended.
    if (server.accounts.suspended(user.id)) return suspended(c);
    server.events?.tell('signin.done', { account: user.id, how: 'password' });
    return signIn(c, user);
  });

  app.delete('/api/session', (c) => {
    const id = sessionCookie(c, config);
    if (id) {
      server.accounts.deleteSession(id);
      server.identities?.confirmations.forgetSession(hashSecret(id));
    }
    clearSessionCookie(c, config);
    if (server.identities) clearConfirmCookie(c, config);
    // The streams of this session end at once; a page whose session
    // is gone gets 401 when it reconnects and shows the sign-in page. The person's other sessions,
    // on other devices, are not signed out, so their streams go on.
    if (c.get('auth') === 'session') ctx.sessionStreams.recheck(c.get('actor'));
    return c.json({ ok: true });
  });

  // --- invites -----------------------------------------------------------------------------

  const inviteCode = (c: Context<Env>): string => {
    const code = c.req.param('code') ?? '';
    return CODE_PATTERN.test(code) ? code : '';
  };

  app.get('/api/invites/:code', (c) => {
    const code = inviteCode(c);
    const invite = code ? server.accounts.invite(code) : null;
    // While mail is set up, registering asks for an address and its code.
    const body: LinkInfo = invite ? { valid: true, handle: invite.handle, address: config.mail !== null } : { valid: false, handle: null, address: config.mail !== null };
    return c.json(body);
  });

  // A withdrawn invitation is answered as an unknown one, accepting needs
  // REGISTRATION=invite, and a place, which the invitation held unless MAX_WORKSPACES was lowered
  // since. The account gets its onboarding record with it.
  const invalidInvite = (c: Context) => apiError(c, 404, 'invalid_invite', 'this invite is not valid: it may have been used, withdrawn or have expired');
  const closed = (c: Context) => apiError(c, 409, 'registration_closed', 'invitations are switched off on this server: no new account can be made now');
  const noPlace = (c: Context) =>
    apiError(c, 409, 'no_places_left', 'this server has no place left for a new workspace (MAX_WORKSPACES); ask the person who sent you the invitation');
  const full = () => server.accounts.places(config.maxWorkspaces).used + 1 > config.maxWorkspaces;

  app.post('/api/invites/:code/accept', limit, async (c) => {
    const code = inviteCode(c);
    if (!code || !server.accounts.invite(code)) return invalidInvite(c);
    if (config.registration === 'closed') return closed(c);
    // While mail is set up, a new account gives and proves an address first
    // (POST /api/codes, then POST /api/signup).
    if (config.mail) return apiError(c, 409, 'address_required', 'this server registers with an e-mail address and its code: POST /api/codes with purpose "signup"');
    const body = await readBody(c, acceptSchema);
    if (body instanceof Response) return body;
    // Without a password, the sign-in through a provider that waits for this invitation in this browser.
    const pending = body.password === undefined ? pendingIdentity(c, config, server.identities) : null;
    if (body.password === undefined && pending === null) return apiError(c, 400, 'invalid_body', 'password: password is required');
    if (pending === 'ended') return apiError(c, 410, 'identity_expired', 'the sign-in through another service waited more than 15 minutes for its account: start again');
    if (pending && pending.invite !== code) return apiError(c, 409, 'identity_mismatch', 'the sign-in through another service was started for another invitation: start again from this one');
    if (body.language !== undefined && body.language !== null && !isLanguage(body.language)) return invalidLanguage(c);
    const language = isLanguage(body.language) ? body.language : null;
    const handle = normalizeHandle(body.handle);
    const problem = server.accounts.handleProblem(handle);
    if (problem === 'invalid' || problem === 'reserved') {
      return apiError(c, 400, problem === 'invalid' ? 'invalid_handle' : 'reserved_handle', handleProblemMessage(handle, problem));
    }
    // On a server with terms of use, no account without their acceptance;
    // the last of the body's checks, before what depends on the server's state.
    const noTerms = termsRefusal(c, server, body.terms);
    if (noTerms) return noTerms;
    // With WORKSPACE_MODE=byo an invitation makes a board on the hub.
    const mode = invitedMode(config);
    // Before the password is hashed; the transaction below decides.
    if (mode === 'provisioned' && full()) return noPlace(c);
    let passwordHash = '';
    if (body.password !== undefined) {
      const plain = body.password;
      const hashed = await server.passwordChecks.run(() => hashPassword(plain));
      if (hashed.busy) return busy(c);
      passwordHash = hashed.value;
    }
    // With a provisioner, the account's create job is queued in the
    // transaction that makes the account; the identity, without a password, in it too.
    const provisioning = server.provisioning;
    const result = server.accounts.acceptInvite(
      code,
      { handle, name: body.name, password: passwordHash, language },
      {
        total: config.maxWorkspaces,
        registration: config.registration,
        onboarding: true,
        queue: provisioning ? insertCreateJob : undefined,
        workspaceMode: mode,
        terms: server.texts.terms?.hash ?? null,
        ...(pending ? { identity: { provider: pending.provider, issuer: pending.issuer, subject: pending.subject } } : {}),
      },
    );
    if (result.ok) {
      server.invitations.changed();
      if (pending) clearPendingCookie(c, config);
      if (mode === 'hub') await seedHubBoard(ctx, result.user.id, language ?? 'en');
      else provisioning?.queued(result.user.id);
      server.events?.tell('account.made', { account: result.user.id, how: 'invitation' });
      return signIn(c, result.user, 201);
    }
    switch (result.reason) {
      case 'invalid_invite':
        return invalidInvite(c);
      case 'registration_closed':
        return closed(c);
      case 'no_places_left':
        return noPlace(c);
      case 'handle_mismatch':
        return apiError(c, 400, 'handle_mismatch', 'this invite is for another handle');
      case 'taken':
        return apiError(c, 409, 'handle_taken', handleProblemMessage(handle, 'taken'));
      case 'address_taken':
        return apiError(c, 409, 'address_taken', 'this address belongs to another account already');
      case 'identity_taken':
        return apiError(c, 409, 'identity_taken', 'this sign-in through another service belongs to another account already: sign in with it');
      default:
        return apiError(c, 400, 'invalid_handle', handleProblemMessage(handle, result.reason));
    }
  });

  // --- the terms of use, accepted from the board ----------------

  // The person who signed in accepts the text the page showed them, `{ "terms": <its hash> }`,
  // which must be the one the server has now (termsRefusal): the acceptance is theirs, also while
  // the session acts for a page account, and is kept as one given when an account is made (when,
  // and the text's hash). A session's only (auth.ts). A body that is not JSON is as one without the
  // hash.
  app.post('/api/me/terms', bodyMax(1024, 'the body is too large'), async (c) => {
    const terms = server.texts.terms;
    if (!terms) return apiError(c, 404, 'no_terms', 'this server has no terms of use (TERMS_FILE)');
    const body: unknown = await c.req.json().catch(() => null);
    const refused = termsRefusal(c, server, body !== null && typeof body === 'object' ? (body as { terms?: unknown }).terms : undefined);
    if (refused) return refused;
    const user = server.accounts.user(c.get('user'));
    const person = c.get('actor') || user?.id;
    const before = person ? server.accounts.termsAccepted(person) : null;
    if (!user || !person || !server.accounts.acceptTerms(person, terms.hash)) return apiError(c, 401, 'not_signed_in', 'sign in first');
    // The administrators' list shows who has not accepted: it changed, unless the person had accepted this text already.
    if (before?.hash !== terms.hash) {
      server.invitations.changed();
      noticesChanged(ctx.bus, person);
    }
    return c.json(me(user, c.get('actor')));
  });

  // --- password reset links (`reset-password` in the admin CLI) -----------------------------

  app.get('/api/password-resets/:code', (c) => {
    const code = inviteCode(c);
    const reset = code ? server.accounts.passwordReset(code) : null;
    const body: LinkInfo = reset ? { valid: true, handle: handleOf(server.db, reset.userId) } : { valid: false, handle: null };
    return c.json(body);
  });

  app.post('/api/password-resets/:code', limit, async (c) => {
    const code = inviteCode(c);
    if (!code || !server.accounts.passwordReset(code)) {
      return apiError(c, 404, 'invalid_reset', 'this link is not valid: it may have been used or have expired');
    }
    const body = await readBody(c, resetSchema);
    if (body instanceof Response) return body;
    if (server.accounts.suspended(server.accounts.passwordReset(code)?.userId ?? '')) return suspended(c);
    const hashed = await server.passwordChecks.run(() => hashPassword(body.password));
    if (hashed.busy) return busy(c);
    const reset = server.accounts.completePasswordReset(code, hashed.value);
    if (!reset) return apiError(c, 404, 'invalid_reset', 'this link is not valid: it may have been used or have expired');
    const user = reset.user;
    // Every session of the user ended with the reset; so do their open event streams, also those
    // that acted for a page account.
    ctx.sessionStreams.recheck(user.id);
    passwordSet(user.id);
    // The own token ended, the board is the hub's again.
    if (reset.move) await boardCameToHub(ctx, user.id, reset.move);
    // The passkeys and the identities ended with them, and a passkey being added in one of
    // those sessions ends too; the person's address hears of it.
    signInWaysEnded(server, user, { passkeys: reset.passkeysRemoved, identities: reset.identitiesRemoved });
    if (server.accounts.suspended(user.id)) return suspended(c);
    server.events?.tell('signin.done', { account: user.id, how: 'code' });
    return signIn(c, user);
  });

  // --- a workspace of one's own, and a managed one on request ---------
  //
  // The four paths are a person's own: refused while the session acts for
  // a page account, and they exist only where WORKSPACE_MODE is byo or hybrid.
  // Every token they make asks for the password, the first one too, and clears the administrator's
  // separate-users mark and the stored report of secrets. An account whose workspace the server made
  // (`provisioned`) gets 409 for making, replacing and removing a token.

  const verifyActorPassword = (c: Context<Env>, rawPassword: unknown, place: ConfirmReturn): Promise<Response | null> => checkActorPassword(c, ctx, rawPassword, place);

  const optionalJson = async (c: Context): Promise<Record<string, unknown>> => {
    const text = await c.req.text();
    if (!text.trim()) return {};
    try {
      const parsed = JSON.parse(text);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };

  /** The signed-in person's own account, or the answer that refuses the request. */
  const ownAccount = (c: Context<Env>): UserRecord | Response => {
    if (effectiveWorkspaceMode(config) === 'provisioned') {
      return apiError(c, 404, 'not_offered', 'this server makes the workspaces itself (WORKSPACE_MODE=provisioned): there is no workspace of your own to connect here');
    }
    const user = server.accounts.user(c.get('user'));
    if (!user) return apiError(c, 401, 'not_signed_in', 'sign in first');
    if (c.get('actor') !== user.id || user.kind !== 'person') {
      return apiError(c, 403, 'acting_for_another', 'a workspace of your own is for your own account only: stop acting for the page account first');
    }
    return user;
  };
  const managed = (c: Context) =>
    apiError(c, 409, 'managed_workspace', 'this account\'s workspace is made and run by the server: there is no token of your own to make, replace or remove');
  /** At most this many tokens a day for an account, so that its person's mailbox is not filled with mails about a token's first use. */
  const tokensMade = new RateLimiter(OWN_TOKENS_PER_DAY, 24 * 60 * 60_000, Date.now, 10_000);

  /** What a new token or its removal changes for the page: the workspace, its secrets and its agents. */
  const workspaceChanged = (user: string) => {
    ctx.bus.publish(user, { event: 'workspace', data: workspaceStatus(server, user) });
    ctx.bus.publish(user, { event: 'secrets', data: {} });
    ctx.bus.publish(user, { event: 'agents', data: {} });
  };

  app.get('/api/me/workspace', async (c) => {
    const user = ownAccount(c);
    if (user instanceof Response) return user;
    const token = server.accounts.workspaceTokenInfo(user.id);
    const serverMode = effectiveWorkspaceMode(config);
    const managedAvailable = server.provisioning !== null && serverMode === 'hybrid';
    const managedSlotsLeft = managedAvailable ? server.accounts.places(config.maxWorkspaces).left : 0;
    const status = workspaceStatus(server, user.id);
    const mark = server.accounts.boardHandover(user.id);
    const tries = mark ? await server.hubBoards.handover.tries(user.id, mark) : null;
    const left = await server.hubBoards.handover.left(user.id);
    const body: WorkspacePairingResponse = {
      mode: user.workspaceMode,
      serverMode,
      hasToken: token.hasToken,
      ownToken: token.own,
      tokenCreatedAt: token.createdAt,
      online: status.online,
      lastSeen: status.lastSeen,
      managedSlotsLeft,
      managedAvailable,
      request: server.accounts.managedRequest(user.id),
      handover: mark !== null,
      handoverNotHeld: tries?.notHeld ?? [],
      handoverTriesLeft: tries ? Math.max(0, HANDOVER_TRIES - tries.tries) : 0,
      handoverLeft: left ? { at: left.at, until: left.until, by: left.by, files: left.files.map((f) => ({ path: f.path, reason: f.reason })) } : null,
    };
    return c.json(body);
  });

  // What the workspace did not take of the board the hub handed over, while it is
  // kept (30 days), as a file to download: each file's path, why, and its text.
  // In every WORKSPACE_MODE, and for a page account to its managers: the board names it to whoever sees it.
  app.get('/api/me/workspace/left', async (c) => {
    const user = c.get('user');
    if (!user || c.get('auth') !== 'session') return apiError(c, 401, 'not_signed_in', 'sign in first');
    const left = await server.hubBoards.handover.left(user);
    if (!left) return apiError(c, 404, 'not_found', 'nothing of a hand-over is kept for this account');
    c.header('Content-Disposition', `attachment; filename="board-not-taken-${left.at.slice(0, 10)}.json"`);
    c.header('Cache-Control', 'no-store');
    return c.json({ handover: left.id, at: left.at, until: left.until, by: left.by, files: left.files });
  });

  app.post('/api/me/workspace/token', limit, async (c) => {
    const user = ownAccount(c);
    if (user instanceof Response) return user;
    if (user.workspaceMode === 'provisioned') return managed(c);
    const body = await optionalJson(c);
    const refused = await verifyActorPassword(c, body.password, 'workspace');
    if (refused) return refused;
    if (!tokensMade.take(user.id)) {
      retryAfter(c, tokensMade.retryAfterMs(user.id));
      return apiError(c, 429, 'too_many_tokens', `at most ${OWN_TOKENS_PER_DAY} workspace tokens a day are made for one account; try again tomorrow`);
    }
    const own = await server.accountRecords.of(user.id);
    const token = server.accounts.createWorkspaceToken(user.id, { own: true });
    // The runner connected with the earlier token goes at once; whatever it reported goes with it.
    server.triggers.disconnect(user.id);
    server.secretReports.replaced(own);
    // From the hub, the board is marked for the workspace to take over.
    if (user.workspaceMode === 'hub') server.accounts.moveWorkspace(user.id, 'byo');
    const info = server.accounts.workspaceTokenInfo(user.id);
    workspaceChanged(user.id);
    const response: WorkspaceTokenCreatedResponse = {
      token,
      hubUrl: config.publicOrigin,
      createdAt: info.createdAt ?? new Date().toISOString(),
      mode: 'byo',
    };
    return c.json(response, 201);
  });

  app.delete('/api/me/workspace/token', limit, async (c) => {
    const user = ownAccount(c);
    if (user instanceof Response) return user;
    if (user.workspaceMode === 'provisioned') return managed(c);
    const body = await optionalJson(c);
    const refused = await verifyActorPassword(c, body.password, 'workspace');
    if (refused) return refused;
    const own = await server.accountRecords.of(user.id);
    server.accounts.revokeWorkspaceToken(user.id);
    server.triggers.disconnect(user.id);
    server.secretReports.replaced(own);
    // The hub goes on from the published view, never the draft.
    const move = user.workspaceMode === 'byo' ? server.accounts.moveWorkspace(user.id, 'hub') : null;
    if (move) await boardCameToHub(ctx, user.id, move);
    workspaceChanged(user.id);
    return c.json({ ok: true, mode: 'hub' });
  });

  // --- deleting one's account ------------------------------------------
  //
  // Only the person, with their password and their handle typed again, from a session of
  // their own (a token is refused by auth.ts, a page of another origin too); never while the session
  // acts for a page account, never for an administrator. The page accounts whose last manager
  // the person is go with them, only when the request names exactly those. The mark is the
  // answer's step; everything after it happens without the person (deletions.ts).

  /** The handles a request names, checked: at most a few more than anyone can manage. */
  const namedHandles = (value: unknown): string[] | null => {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > 100 || !value.every((v) => typeof v === 'string' && v.length <= 64)) return null;
    return value.map((v: string) => normalizeHandle(v));
  };

  app.delete('/api/me', limit, async (c) => {
    const actor = c.get('actor');
    const user = server.accounts.person(actor);
    if (!user) return apiError(c, 401, 'not_signed_in', 'sign in first');
    if (c.get('user') !== actor) return apiError(c, 409, 'acting_as_page', 'you are acting for a page account: stop acting for it first, then delete your own account');
    const body = await optionalJson(c);
    const pageAccounts = namedHandles(body.pageAccounts);
    if (pageAccounts === null) return apiError(c, 400, 'invalid_body', 'pageAccounts must be a list of handles');
    if (typeof body.handle !== 'string' || normalizeHandle(body.handle) !== user.handle) return apiError(c, 400, 'handle_mismatch', 'type your own handle to delete your account');
    if (config.admins.includes(user.handle)) {
      return apiError(c, 409, 'administrator', 'an administrator of this server is not deleted from the page: whoever runs the server takes the handle out of ADMINS first, or uses the admin CLI');
    }
    const refused = await verifyActorPassword(c, body.password, 'account');
    if (refused) return refused;
    const result = server.deletions.begin(actor, { by: 'person', pageAccounts });
    if (!result.ok) {
      if (result.reason === 'last_manager') {
        return c.json(
          {
            error: { code: 'last_manager', message: 'you are the last manager of page accounts, which are deleted with your account: name them to go on' },
            pageAccounts: result.pageAccounts,
          },
          409,
        );
      }
      // Marked a moment ago by another request, or gone: nothing more to do from here.
      if (result.reason === 'deleting') return apiError(c, 409, 'deleting', 'this account is being deleted already');
      return apiError(c, 401, 'not_signed_in', 'sign in first');
    }
    clearSessionCookie(c, config);
    return c.json({ deleted: true }, 202);
  });

  // A person who is a page account's only manager deletes that page account alone, where page
  // accounts are made, with their password and its handle typed again. Only its owner: a manager who
  // is not gets `not_owner`, before anything else is asked.
  app.delete('/api/page-accounts/:handle', limit, async (c) => {
    const actor = c.get('actor');
    const account = server.accounts.byHandle(normalizeHandle(c.req.param('handle') ?? ''));
    if (!server.accounts.person(actor)) return apiError(c, 401, 'not_signed_in', 'sign in first');
    if (!account || !server.accounts.manages(actor, account.id) || server.accounts.beingDeleted(account.id)) return apiError(c, 404, 'unknown_page_account', 'you manage no page account with this handle');
    if (c.get('user') !== actor) return apiError(c, 409, 'acting_as_page', 'you are acting for a page account: stop acting for it first, then delete the page account');
    if (server.accounts.ownerOf(account.id) !== actor) return apiError(c, 403, 'not_owner', NOT_OWNER_MESSAGE);
    if (!server.accounts.lastManagerOf(actor).some((page) => page.id === account.id)) {
      return apiError(c, 409, 'other_managers', 'this page account has other managers: it is deleted only by its last manager; remove yourself from its managers instead');
    }
    const body = await optionalJson(c);
    if (typeof body.handle !== 'string' || normalizeHandle(body.handle) !== account.handle) return apiError(c, 400, 'handle_mismatch', 'type the page account’s handle to delete it');
    const refused = await verifyActorPassword(c, body.password, 'page-accounts');
    if (refused) return refused;
    const result = server.deletions.begin(account.id, { by: 'person', pageAccounts: [] });
    if (!result.ok) return apiError(c, 409, 'deleting', 'this page account is being deleted already');
    return c.json({ deleted: true }, 202);
  });

  app.post('/api/me/workspace/request-managed', (c) => {
    const user = ownAccount(c);
    if (user instanceof Response) return user;
    const provisioning = server.provisioning;
    if (!provisioning || effectiveWorkspaceMode(config) !== 'hybrid') {
      return apiError(c, 409, 'managed_unavailable', 'this server makes no workspaces; you can run one on your own computer instead');
    }
    const result = provisioning.request(user.id, config.maxWorkspaces);
    if (!result.ok) {
      if (result.reason === 'no_places_left') {
        return apiError(c, 409, 'no_places_left', 'every place for a workspace on this server is taken; you can run one on your own computer instead');
      }
      if (result.reason === 'not_hub') {
        return apiError(c, 409, 'already_has_workspace', 'this account has a workspace already: disconnect your own workspace first');
      }
      return apiError(c, 401, 'not_signed_in', 'sign in first');
    }
    server.invitations.changed();
    ctx.bus.publish(user.id, { event: 'workspace', data: workspaceStatus(server, user.id) });
    return c.json({ ok: true, mode: 'provisioned' }, 202);
  });

  // Mail and codes, registering with an address, a forgotten password, an address for an existing
  // account and the privacy notice.
  registerCodeRoutes(app, ctx, { me });
  // Passkeys: a passkey sign-in answers as a password sign-in does.
  registerPasskeyRoutes(app, ctx, { me });
  // Sign-in through an identity provider, a further way in beside the password.
  registerIdentityRoutes(app, ctx);
}

/**
 * After a password reset by the administrator's link, which removes the passkeys and the identities:
 * a registration that waits in one of the ended sessions ends, and when something was removed the
 * person's address hears of it (a reset by a mail code says it in its own mail, codes-api.ts).
 */
function signInWaysEnded(server: ServerParts, user: UserRecord, removed: { passkeys: number; identities: number }): void {
  server.passkeys?.challenges.forgetPerson(user.id);
  server.identities?.confirmations.forgetPerson(user.id);
  const notice = passwordNotice('link', removed);
  const address = server.accounts.address(user.id);
  if (address && notice) server.mail?.queueNotice(notice, address, server.accounts.language(user.id) ?? 'en', { handle: user.handle });
}
