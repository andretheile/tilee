// The paths of passkeys. Every one answers 404 `passkeys_off` unless the administrator switched
// passkeys on (PASSKEYS=on).
//
// A person's own, with a session (`/api/passkeys`: auth.ts's access `session`, so no token of any
// kind and no page account reaches them; a session that acts for a page account acts for its person,
// as the address paths `/api/me/address` do):
//
//   GET    /api/passkeys                 the person's passkeys, with whether each still fits
//   POST   /api/passkeys/registration    { password } -> the options for the browser
//   POST   /api/passkeys                 { name, response } -> 201 { passkey }
//   PATCH  /api/passkeys/:id             { name }
//   DELETE /api/passkeys/:id
//
// Signing in, without a session (auth.ts's access `account`, as POST /api/session):
//
//   POST   /api/signin/passkey/options   -> the options, and the challenge's cookie
//   POST   /api/signin/passkey           { response } -> the session, as a password sign-in gives it
//
// The password's own path (POST /api/session) is not touched: a passkey is a second way in beside it.

import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import type { UserRecord } from './accounts.ts';
import { authEnded, clientKey, setSessionCookie, type Env } from './auth.ts';
import type { HubContext, ServerParts } from './context.ts';
import { apiError } from './http.ts';
import { MAX_PASSKEYS, PASSKEY_ID, type Passkeys, type StoredPasskey } from './passkeys.ts';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { hashSecret, PASSWORD_MAX_LENGTH, verifyPassword } from './secrets.ts';
import { checkPasskeyName } from './shared/names.ts';
import type { MeResponse, PasskeyOptionsResponse, PasskeyRefusal, PasskeysResponse } from './shared/types.ts';

/** The cookie that ties a sign-in challenge to its browser, on plain http. */
const PASSKEY_COOKIE = 'board_passkey';
/** The same when PUBLIC_ORIGIN is https: `__Host-` keeps a sibling site from setting it. */
const SECURE_PASSKEY_COOKIE = '__Host-board_passkey';

/** What a browser sends: a few kilobytes; the largest key (ML-DSA-87) and its signature fit well. */
const MAX_BODY_BYTES = 64 * 1024;

const base64url = (max: number) => z.string().max(max).regex(/^[A-Za-z0-9_-]*$/, { error: 'base64url' });

/** What a browser's side of the library sends for a new passkey; unknown fields are dropped. */
const registrationResponse = z.object({
  id: base64url(1400).min(1),
  rawId: base64url(1400).min(1),
  type: z.literal('public-key'),
  authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
  clientExtensionResults: z.object({ credProps: z.object({ rk: z.boolean().optional() }).optional() }).default({}),
  response: z.object({
    clientDataJSON: base64url(8192).min(1),
    attestationObject: base64url(16_384).min(1),
    transports: z.array(z.string().max(32)).max(10).optional(),
  }),
});

const signInResponse = z.object({
  id: base64url(1400).min(1),
  rawId: base64url(1400).min(1),
  type: z.literal('public-key'),
  authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
  clientExtensionResults: z.object({}).default({}),
  response: z.object({
    clientDataJSON: base64url(8192).min(1),
    authenticatorData: base64url(8192).min(1),
    signature: base64url(8192).min(1),
    userHandle: base64url(128).nullable().optional(),
  }),
});

const addSchema = z.object({ name: z.string().max(1000), response: registrationResponse });
const signInSchema = z.object({ response: signInResponse });
const nameSchema = z.object({ name: z.string().max(1000) });

interface PasskeyRoutesOptions {
  /** The answer of `GET /api/me` for an account, as account-api.ts makes it for a password sign-in. */
  me: (user: UserRecord, actor?: string) => MeResponse;
}

export function registerPasskeyRoutes(app: Hono<Env>, ctx: HubContext, options: PasskeyRoutesOptions): void {
  const { config } = ctx;
  if (!ctx.server) return;
  const server: ServerParts = ctx.server;
  const https = config.publicOrigin.startsWith('https:');
  const cookieName = https ? SECURE_PASSKEY_COOKIE : PASSKEY_COOKIE;

  const limit = bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => apiError(c, 413, 'payload_too_large', 'the body is too large') });
  const retryAfter = (c: Context, ms: number) => c.header('Retry-After', String(Math.max(1, Math.ceil(ms / 1000))));
  const off = (c: Context) => apiError(c, 404, 'passkeys_off', 'this server offers no passkeys (PASSKEYS is off)');
  const busy = (c: Context, message: string): Response => {
    retryAfter(c, 1000);
    return apiError(c, 429, 'busy', message);
  };
  /** One answer for every sign-in that did not work, whatever the reason. */
  const badPasskey = (c: Context) => apiError(c, 401, 'bad_passkey', 'this passkey did not sign you in; try again, or sign in with your password');
  const refused = (c: Context, reason: PasskeyRefusal) => c.json({ error: { code: 'passkey_refused', message: REFUSALS[reason] }, reason }, 400);
  const tooMany = (c: Context) => apiError(c, 409, 'too_many_passkeys', `an account has at most ${MAX_PASSKEYS} passkeys; remove one first`);
  const notFound = (c: Context) => apiError(c, 404, 'not_found', 'there is no such passkey');

  const json = async (c: Context): Promise<unknown | Response> => {
    try {
      return await c.req.json();
    } catch {
      return apiError(c, 400, 'invalid_json', 'the body must be JSON');
    }
  };
  /** A body by its schema, with one fixed sentence when it is not right: nothing of the parser reaches the page. */
  const body = async <T>(c: Context, schema: z.ZodType<T>, what: string): Promise<T | Response> => {
    const raw = await json(c);
    if (raw instanceof Response) return raw;
    const parsed = schema.safeParse(raw);
    return parsed.success ? parsed.data : apiError(c, 400, 'invalid_body', what);
  };

  /** The passkeys' part of the server, or null while they are off. */
  const on = (): Passkeys | null => server.passkeys;

  // --- the person's own ---------------------------------------------------------------------------

  /** The person who signed in: also while the session acts for a page account, the passkeys are the person's. */
  const personOf = (c: Context<Env>): string => c.get('actor') || c.get('user');

  app.get('/api/passkeys', (c) => {
    const passkeys = on();
    if (!passkeys) return off(c);
    return c.json({ passkeys: passkeys.list(personOf(c)), max: MAX_PASSKEYS, address: passkeys.rpId } satisfies PasskeysResponse);
  });

  /**
   * The password again, whatever the session's age, through the limits of a sign-in: the same order
   * and limits as the address paths `/api/me/address`, and a wrong password counts as a failed
   * sign-in. Null when it is right; the answer to send otherwise.
   */
  const checkPassword = async (c: Context<Env>, person: string, password: unknown): Promise<Response | null> => {
    if (typeof password !== 'string' || password.length === 0 || password.length > PASSWORD_MAX_LENGTH) {
      return apiError(c, 400, 'password_required', 'enter your password to add a passkey');
    }
    const client = clientKey(c, config);
    if (!server.signInAttempts.take(client)) {
      retryAfter(c, server.signInAttempts.retryAfterMs(client));
      return apiError(c, 429, 'too_many_attempts', 'too many sign-in attempts from your address; try again in 15 minutes');
    }
    const key = `${person}\n${client}`;
    if (server.signInFailures.blocked(key)) {
      retryAfter(c, server.signInFailures.retryAfterMs(key));
      return apiError(c, 429, 'too_many_attempts', 'too many failed sign-ins; try again in 15 minutes');
    }
    const user = server.accounts.userWithPassword(person);
    if (!user) return apiError(c, 401, 'not_signed_in', 'sign in first');
    const checked = await server.passwordChecks.run(() => verifyPassword(password, user.password));
    if (checked.busy) return busy(c, 'other passwords are being checked right now; try again in a moment');
    if (!checked.value) {
      server.signInFailures.fail(key);
      return apiError(c, 401, 'bad_credentials', 'the password is wrong');
    }
    server.signInFailures.clear(key);
    return null;
  };

  /** The person is told by mail whenever a passkey is added or removed, when they have an address. */
  const tell = (person: string, kind: 'passkey-added' | 'passkey-removed') => {
    const address = server.accounts.address(person);
    if (address) server.mail?.queueNotice(kind, address, server.accounts.language(person) ?? 'en', { handle: person });
  };

  app.post('/api/passkeys/registration', limit, async (c) => {
    const passkeys = on();
    if (!passkeys) return off(c);
    const person = server.accounts.person(personOf(c));
    const session = c.get('session');
    if (!person || !session) return apiError(c, 401, 'not_signed_in', 'sign in first');
    const raw = await json(c);
    if (raw instanceof Response) return raw;
    if (passkeys.store.count(person.id) >= MAX_PASSKEYS) return tooMany(c);
    const wrong = await checkPassword(c, person.id, (raw as { password?: unknown } | null)?.password);
    if (wrong) return wrong;
    // The session may have ended while the password was checked.
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    const started = await passkeys.registrationOptions(person, session);
    if (!started.ok) return started.reason === 'too_many' ? tooMany(c) : busy(c, 'too many passkeys are being added right now; try again in a minute');
    return c.json({ options: started.options as unknown as Record<string, unknown> } satisfies PasskeyOptionsResponse);
  });

  app.post('/api/passkeys', limit, async (c) => {
    const passkeys = on();
    if (!passkeys) return off(c);
    const person = personOf(c);
    const session = c.get('session');
    if (!session) return apiError(c, 401, 'not_signed_in', 'sign in first');
    const sent = await body(c, addSchema, 'send { "name", "response" }, the response as the browser gave it');
    if (sent instanceof Response) return sent;
    const name = checkPasskeyName(sent.name);
    if (!name.ok) return apiError(c, 400, 'invalid_name', name.message);
    // Asked again right before the passkey is stored, after the
    // body and the check, so that one whose session ended meanwhile (a reset) stores nothing.
    const result = await passkeys.register(person, session, sent.response as RegistrationResponseJSON, name.name, c.get('stillAuthorized'));
    if (!result.ok) {
      if (result.reason === 'ended') return authEnded(ctx, c);
      if (result.reason === 'no_challenge') return apiError(c, 404, 'no_challenge', 'this passkey was not asked for in this session, or more than 5 minutes ago; start again');
      if (result.reason === 'too_many') return tooMany(c);
      return refused(c, result.reason);
    }
    tell(person, 'passkey-added');
    return c.json({ passkey: passkeys.info(result.passkey) }, 201);
  });

  const own = (c: Context<Env>, passkeys: Passkeys): StoredPasskey | null => {
    const id = c.req.param('id') ?? '';
    return PASSKEY_ID.test(id) ? passkeys.store.byId(personOf(c), id) : null;
  };

  app.patch('/api/passkeys/:id', limit, async (c) => {
    const passkeys = on();
    if (!passkeys) return off(c);
    const sent = await body(c, nameSchema, 'send { "name" }');
    if (sent instanceof Response) return sent;
    const name = checkPasskeyName(sent.name);
    if (!name.ok) return apiError(c, 400, 'invalid_name', name.message);
    const found = own(c, passkeys);
    if (!found) return notFound(c);
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    if (!passkeys.store.rename(personOf(c), found.id, name.name)) return notFound(c);
    return c.json({ passkey: passkeys.info({ ...found, name: name.name }) });
  });

  // The last passkey can always be removed, since the password remains.
  app.delete('/api/passkeys/:id', (c) => {
    const passkeys = on();
    if (!passkeys) return off(c);
    const found = own(c, passkeys);
    if (!found) return notFound(c);
    if (!c.get('stillAuthorized')()) return authEnded(ctx, c);
    if (!passkeys.store.remove(personOf(c), found.id)) return notFound(c);
    tell(personOf(c), 'passkey-removed');
    return c.json({ ok: true });
  });

  // --- signing in ---------------------------------------------------------------------------------

  /** A request that changes something without a session must carry the board's own Origin. */
  const sameOrigin = (c: Context) => c.req.header('origin') === config.publicOrigin;
  const setChallengeCookie = (c: Context, value: string, remainingMs: number) =>
    setCookie(c, cookieName, value, { httpOnly: true, secure: https, sameSite: 'Strict', path: '/', maxAge: Math.max(1, Math.floor(remainingMs / 1000)) });
  const clearChallengeCookie = (c: Context) => deleteCookie(c, cookieName, { httpOnly: true, secure: https, sameSite: 'Strict', path: '/' });

  // The challenge goes to the browser in its cookie, signed, and nothing of it is kept here;
  // so asking is not limited. A browser that carries one with
  // time left gets it again.
  app.post('/api/signin/passkey/options', async (c) => {
    const passkeys = on();
    if (!passkeys) return off(c);
    if (!sameOrigin(c)) return apiError(c, 403, 'forbidden_origin', 'a request that changes something must carry the board’s own Origin');
    const started = await passkeys.signInOptions(getCookie(c, cookieName));
    setChallengeCookie(c, started.cookie, started.remainingMs);
    return c.json({ options: started.options as unknown as Record<string, unknown>, expiresAt: new Date(started.expires).toISOString() } satisfies PasskeyOptionsResponse);
  });

  app.post('/api/signin/passkey', limit, async (c) => {
    const passkeys = on();
    if (!passkeys) return off(c);
    if (!sameOrigin(c)) return apiError(c, 403, 'forbidden_origin', 'a request that changes something must carry the board’s own Origin');
    const cookie = getCookie(c, cookieName);
    const sent = await body(c, signInSchema, 'send { "response" }, the response as the browser gave it');
    if (sent instanceof Response) return sent;
    // Per client address first, then per credential and address; counted apart from the password's.
    const client = clientKey(c, config);
    if (!passkeys.limits.tries.take(client)) {
      retryAfter(c, passkeys.limits.tries.retryAfterMs(client));
      return apiError(c, 429, 'too_many_attempts', 'too many sign-in attempts from your address; try again in 15 minutes');
    }
    // The credential id by its hash: a key of fixed size, whatever was sent.
    const key = `${hashSecret(sent.response.id)}\n${client}`;
    if (passkeys.limits.failures.blocked(key)) {
      retryAfter(c, passkeys.limits.failures.retryAfterMs(key));
      return apiError(c, 429, 'too_many_attempts', 'too many failed sign-ins; try again in 15 minutes');
    }
    const checked = await passkeys.limits.checks.run(() => passkeys.signIn(cookie, sent.response as AuthenticationResponseJSON));
    if (checked.busy) return busy(c, 'other passkeys are being checked right now; try again in a moment');
    const { user, checked: signatureChecked } = checked.value;
    if (!user) {
      // Counted only for an answer with the hub's own challenge that reached the signature.
      if (signatureChecked) passkeys.limits.failures.fail(key);
      return badPasskey(c);
    }
    passkeys.limits.failures.clear(key);
    // It signed in, so its challenge is done.
    clearChallengeCookie(c);
    let session: string;
    try {
      session = server.accounts.createSession(user.id);
    } catch {
      // An account that cannot sign in now (a suspended one) is answered as every other failure.
      return badPasskey(c);
    }
    setSessionCookie(c, config, session);
    return c.json(options.me(user));
  });
}

/** The fixed sentence of each refusal of a new passkey (never the parser's words). */
const REFUSALS: Record<PasskeyRefusal, string> = {
  not_verified: 'the device did not check that it is you (a fingerprint, a face or a PIN); a passkey here needs that every time',
  not_discoverable: 'the device made a passkey that it cannot find by itself; a passkey here must be one that signs in without a name',
  algorithm: 'the device uses a kind of signature that this server does not accept',
  key_size: 'the device made an RSA key of a size this server does not accept (2048 to 4096 bits)',
  attestation: 'the device sent an attestation that this server did not ask for',
  invalid: 'this passkey could not be added; try again',
};
