// Sign-in through an identity provider, the hub's side: the providers of OIDC_FILE, the identities
// of the accounts (identity-store.ts), the flows in their browsers' cookies, and the limits. The
// protocol itself is oidc.ts's, which knows nothing of accounts.
//
// A flow keeps nothing in a table: everything it needs travels in its browser's cookie, signed with
// an HMAC-SHA256 under a key drawn from the hub's secret, as a passkey sign-in's challenge does
// (passkeys.ts). The cookie carries the provider, the state, the nonce, the PKCE verifier, the flow's
// end and its purpose with what the purpose needs. A purpose is one case of FLOW_PURPOSE, and the
// callback (identities-api.ts) answers each case on its own. Memory keeps only the SHA-256 of the
// state of each flow that reached the code exchange, until the flow's end, so that a flow is used
// once: a copy of its cookie and its answer, sent again, is refused before the provider is asked.
//
// An identity that no account has, at a sign-in where the server takes new accounts, waits in a
// second signed cookie, the pending identity, until the sign-up or the invitation's page makes its
// account (codes-api.ts, account-api.ts); the identity is inserted in the transaction that makes the
// account. An account without a password confirms that it is the person by signing in at a provider
// again: the callback marks the session as confirmed for one place of the page, in memory here, and
// sets a cookie that only this browser has; the next request for that place that asks for the
// password again passes once, when it carries that cookie (checkActorPassword).

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { parseAddress, type Address } from './addresses.ts';
import type { HubConfig } from './config.ts';
import { IdentityStore, type StoredIdentity } from './identity-store.ts';
import { ConcurrencyLimit, RateLimiter } from './limiter.ts';
import { OidcClient, type OidcRequestLimits } from './oidc.ts';
import type { OidcProvider } from './oidc-settings.ts';
import { hashSecret } from './secrets.ts';
import { CONFIRM_RETURNS, type ConfirmReturn, type IdentityInfo, type OidcProviderOption } from './shared/types.ts';

export { IDENTITY_ID, type StoredIdentity } from './identity-store.ts';

/** A flow lives ten minutes. */
export const OIDC_FLOW_MS = 10 * 60_000;

/** An invitation's code, as its link carries it. */
export const INVITE_CODE = /^[A-Za-z0-9_-]{43}$/;
const SESSION_HASH = z.string().regex(/^[0-9a-f]{64}$/);
const PERSON = z.string().min(1).max(40);

/**
 * What a flow is for, and what each purpose needs at the callback:
 * - `signin`: the identity signs its account in. An identity no account has waits for its account
 *   to be made where the server takes new ones; `invite` is the invitation whose page started the
 *   flow, when one did.
 * - `link`: the session it was started in (the hash of its id) and the person who signed in; at the
 *   callback the same session must come along, and the identity is added to that person.
 * - `confirm`: the same as `link`, and the place of the page to go back to; at the callback the
 *   identity must be one the person has, and the session is marked as confirmed.
 */
const FLOW_PURPOSE = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('signin'), invite: z.string().regex(INVITE_CODE).optional() }),
  z.strictObject({ kind: z.literal('link'), session: SESSION_HASH, person: PERSON }),
  z.strictObject({ kind: z.literal('confirm'), session: SESSION_HASH, person: PERSON, back: z.enum(Object.keys(CONFIRM_RETURNS) as [ConfirmReturn, ...ConfirmReturn[]]) }),
]);

export type FlowPurpose = z.infer<typeof FLOW_PURPOSE>;

const TOKEN = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** A flow as its cookie carries it. */
const FLOW = z.strictObject({
  v: z.literal(1),
  /** The provider's id. */
  p: z.string().min(1).max(20),
  /** The state, the nonce and the PKCE verifier: 32 random bytes each. */
  s: TOKEN,
  n: TOKEN,
  k: TOKEN,
  /** Its end, unix seconds. */
  e: z.number().int().positive(),
  u: FLOW_PURPOSE,
});

/** A flow, read from its cookie. */
export interface Flow {
  provider: string;
  state: string;
  nonce: string;
  verifier: string;
  purpose: FlowPurpose;
  /** Its start, in milliseconds: its end less a flow's life (the cookie carries the end, in whole seconds). */
  started: number;
  /** Its end, in milliseconds. */
  expires: number;
}

/** At most this many used flows are remembered at once; a new one pushes out the oldest. */
const MAX_USED_FLOWS = 10_000;

/** The cookie: `hs256.<the flow as JSON, base64url>.<mac>`. */
const FLOW_COOKIE = /^hs256\.([A-Za-z0-9_-]{1,2048})\.([A-Za-z0-9_-]{43})$/;

/**
 * The flows' cookies: made, and read back only when the hub made them. The format names its
 * algorithm as a passkey challenge's cookie does; the MAC is checked in constant time before a byte
 * of the flow is parsed.
 */
export class OidcFlows {
  readonly #key: Buffer;
  readonly #now: () => number;
  /** The SHA-256 of the state of each flow that reached the code exchange, with the flow's end; in the order they came. */
  readonly #used = new Map<string, number>();

  constructor(secret: Buffer, now: () => number = Date.now) {
    this.#key = createHmac('sha256', secret).update('oidc sign-in flows v1').digest();
    this.#now = now;
  }

  /** A new flow for a provider and a purpose, and its cookie. */
  start(provider: string, purpose: FlowPurpose): { flow: Flow; cookie: string } {
    const random = () => randomBytes(32).toString('base64url');
    // Whole seconds, as the cookie writes its end.
    const end = Math.floor((this.#now() + OIDC_FLOW_MS) / 1000);
    const flow: Flow = { provider, state: random(), nonce: random(), verifier: random(), purpose, started: end * 1000 - OIDC_FLOW_MS, expires: end * 1000 };
    const body = Buffer.from(JSON.stringify({ v: 1, p: provider, s: flow.state, n: flow.nonce, k: flow.verifier, e: end, u: purpose } satisfies z.infer<typeof FLOW>)).toString('base64url');
    return { flow, cookie: `hs256.${body}.${this.#mac(body)}` };
  }

  /** The flow a cookie carries when the hub made it and it has not ended; `ended` for one of the hub's that ended; null otherwise. */
  read(cookie: string | undefined): Flow | 'ended' | null {
    const match = cookie ? FLOW_COOKIE.exec(cookie) : null;
    if (!match) return null;
    const body = match[1]!;
    const expected = Buffer.from(this.#mac(body));
    const actual = Buffer.from(match[2]!);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    let parsed: z.infer<typeof FLOW>;
    try {
      parsed = FLOW.parse(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')));
    } catch {
      return null;
    }
    const expires = parsed.e * 1000;
    if (expires <= this.#now()) return 'ended';
    return { provider: parsed.p, state: parsed.s, nonce: parsed.n, verifier: parsed.k, purpose: parsed.u, started: expires - OIDC_FLOW_MS, expires };
  }

  /** Whether the flow is used here for the first time; from now on until its end, it is used. */
  use(flow: Flow): boolean {
    const now = this.#now();
    // The ended ones from the oldest on, up to the first that lives: they are in the order they
    // came, which is nearly the order of their ends; one that stays past its end only takes room.
    for (const [hash, expires] of this.#used) {
      if (expires > now) break;
      this.#used.delete(hash);
    }
    const hash = hashSecret(flow.state);
    if (this.#used.has(hash)) return false;
    if (this.#used.size >= MAX_USED_FLOWS) this.#used.delete(this.#used.keys().next().value!);
    this.#used.set(hash, flow.expires);
    return true;
  }

  #mac(body: string): string {
    return createHmac('sha256', this.#key).update(`oidc flow\n${body}`).digest('base64url');
  }
}

/** A pending identity waits this long for its account. */
const PENDING_IDENTITY_MS = 15 * 60_000;

/** An identity no account has, as its cookie carries it until the account is made. */
export interface PendingIdentity {
  provider: string;
  issuer: string;
  subject: string;
  /** The provider's address for the person, only when the provider proves it (`mailProven`) and the token said it is verified. */
  address: Address | null;
  /** The invitation whose page started the flow, or null for an open sign-up. */
  invite: string | null;
  /** Its end, in milliseconds. */
  expires: number;
}

const PENDING = z.strictObject({
  v: z.literal(1),
  p: z.string().min(1).max(20),
  i: z.string().min(1).max(2048),
  s: z.string().min(1).max(255),
  a: z.string().min(1).max(254).nullable(),
  c: z.string().regex(INVITE_CODE).nullable(),
  e: z.number().int().positive(),
});

const PENDING_COOKIE_VALUE = /^hs256\.([A-Za-z0-9_-]{1,4096})\.([A-Za-z0-9_-]{43})$/;

/**
 * The pending identities' cookies: made at the callback, and read back only when the hub made them
 * and they have not ended. A key of their own, drawn from the hub's secret apart from the flows' key,
 * so that no flow's cookie is ever taken for a pending identity or the other way round.
 */
export class PendingIdentities {
  readonly #key: Buffer;
  readonly #now: () => number;

  constructor(secret: Buffer, now: () => number = Date.now) {
    this.#key = createHmac('sha256', secret).update('oidc pending identities v1').digest();
    this.#now = now;
  }

  /** The cookie of a pending identity. */
  make(identity: Omit<PendingIdentity, 'expires'>): string {
    const end = Math.floor((this.#now() + PENDING_IDENTITY_MS) / 1000);
    const value: z.infer<typeof PENDING> = { v: 1, p: identity.provider, i: identity.issuer, s: identity.subject, a: identity.address?.display ?? null, c: identity.invite, e: end };
    const body = Buffer.from(JSON.stringify(value)).toString('base64url');
    return `hs256.${body}.${this.#mac(body)}`;
  }

  /** The pending identity a cookie carries when the hub made it and it has not ended; `ended` for one of the hub's that ended; null otherwise. */
  read(cookie: string | undefined): PendingIdentity | 'ended' | null {
    const match = cookie ? PENDING_COOKIE_VALUE.exec(cookie) : null;
    if (!match) return null;
    const body = match[1]!;
    const expected = Buffer.from(this.#mac(body));
    const actual = Buffer.from(match[2]!);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    let parsed: z.infer<typeof PENDING>;
    try {
      parsed = PENDING.parse(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')));
    } catch {
      return null;
    }
    const expires = parsed.e * 1000;
    if (expires <= this.#now()) return 'ended';
    const address = parsed.a === null ? null : parseAddress(parsed.a);
    if (parsed.a !== null && !address) return null;
    return { provider: parsed.p, issuer: parsed.i, subject: parsed.s, address, invite: parsed.c, expires };
  }

  #mac(body: string): string {
    return createHmac('sha256', this.#key).update(`oidc pending identity\n${body}`).digest('base64url');
  }
}

/** A confirmation lets one request pass within this long. */
const CONFIRMATION_MS = 5 * 60_000;
/** At most this many sessions are marked at once; a new mark pushes out the oldest. */
const MAX_CONFIRMATIONS = 10_000;

/**
 * The sessions of accounts without a password that confirmed through a provider just now, by the
 * session's hash. A mark holds the place of the page it was made for (a key of CONFIRM_RETURNS) and
 * the hash of a random value that only the browser that confirmed has, in the confirmation's cookie.
 * It lets one request pass: one of the same session, for the same place, that carries that cookie,
 * within five minutes. Only that request uses it up; any other leaves it as it is, so that whoever
 * holds a copy of the session cookie can neither take a person's confirmation nor throw it away. In
 * memory only; a restart forgets them, and the person confirms again.
 */
export class Confirmations {
  readonly #marks = new Map<string, { person: string; place: ConfirmReturn; value: string; until: number }>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** Marks the session as confirmed for one place; the value for the confirmation's cookie. */
  mark(session: string, person: string, place: ConfirmReturn): string {
    const value = randomBytes(32).toString('base64url');
    this.#marks.delete(session);
    if (this.#marks.size >= MAX_CONFIRMATIONS) this.#marks.delete(this.#marks.keys().next().value!);
    this.#marks.set(session, { person, place, value: hashSecret(value), until: this.#now() + CONFIRMATION_MS });
    return value;
  }

  /**
   * Whether the session is marked for the person and the place, the mark has not ended, and `value`
   * is the confirmation cookie's; only then the mark goes. An ended mark goes too.
   */
  take(session: string, person: string, place: ConfirmReturn, value: string | undefined): boolean {
    const found = this.#marks.get(session);
    if (!found) return false;
    if (found.until <= this.#now()) {
      this.#marks.delete(session);
      return false;
    }
    // The hashes are compared in constant time; a missing cookie is compared as an empty one.
    const presented = Buffer.from(hashSecret(value ?? ''), 'hex');
    const held = Buffer.from(found.value, 'hex');
    if (!timingSafeEqual(presented, held) || value === undefined || found.person !== person || found.place !== place) return false;
    this.#marks.delete(session);
    return true;
  }

  /** The session ended. */
  forgetSession(session: string): void {
    this.#marks.delete(session);
  }

  /** Every session of the person ended (a new password). */
  forgetPerson(person: string): void {
    for (const [session, mark] of this.#marks) if (mark.person === person) this.#marks.delete(session);
  }
}

/** The pending identity's cookie, on plain http. */
const PENDING_COOKIE = 'board_oidc_pending';
/** The same when PUBLIC_ORIGIN is https: `__Host-` keeps a sibling site from setting it. */
const SECURE_PENDING_COOKIE = '__Host-board_oidc_pending';

function pendingCookieOptions(config: Pick<HubConfig, 'publicOrigin'>) {
  const https = config.publicOrigin.startsWith('https:');
  return { name: https ? SECURE_PENDING_COOKIE : PENDING_COOKIE, options: { httpOnly: true, secure: https, sameSite: 'Lax' as const, path: '/' } };
}

/** Sets the pending identity's cookie: HttpOnly, Lax (it is set on the provider's redirect back), fifteen minutes. */
export function setPendingCookie(c: Context, config: Pick<HubConfig, 'publicOrigin'>, value: string): void {
  const { name, options } = pendingCookieOptions(config);
  setCookie(c, name, value, { ...options, maxAge: PENDING_IDENTITY_MS / 1000 });
}

export function clearPendingCookie(c: Context, config: Pick<HubConfig, 'publicOrigin'>): void {
  const { name, options } = pendingCookieOptions(config);
  deleteCookie(c, name, options);
}

/** The confirmation's cookie, on plain http. */
const CONFIRM_COOKIE = 'board_confirm';
/** The same when PUBLIC_ORIGIN is https. */
const SECURE_CONFIRM_COOKIE = '__Host-board_confirm';

function confirmCookieOptions(config: Pick<HubConfig, 'publicOrigin'>) {
  const https = config.publicOrigin.startsWith('https:');
  return { name: https ? SECURE_CONFIRM_COOKIE : CONFIRM_COOKIE, options: { httpOnly: true, secure: https, sameSite: 'Lax' as const, path: '/' } };
}

/** Sets the confirmation's cookie: HttpOnly, Lax (it is set on the provider's redirect back), as long as a mark lasts. */
export function setConfirmCookie(c: Context, config: Pick<HubConfig, 'publicOrigin'>, value: string): void {
  const { name, options } = confirmCookieOptions(config);
  setCookie(c, name, value, { ...options, maxAge: CONFIRMATION_MS / 1000 });
}

export function clearConfirmCookie(c: Context, config: Pick<HubConfig, 'publicOrigin'>): void {
  const { name, options } = confirmCookieOptions(config);
  deleteCookie(c, name, options);
}

/** The confirmation's cookie this request carries, if any. */
export function confirmCookie(c: Context, config: Pick<HubConfig, 'publicOrigin'>): string | undefined {
  return getCookie(c, confirmCookieOptions(config).name);
}

/**
 * The identity that waits in this browser for its account: null when none does (or the server has no
 * providers), `ended` when it waited too long or its provider left the file, or changed its issuer.
 */
export function pendingIdentity(c: Context, config: Pick<HubConfig, 'publicOrigin'>, identities: Identities | null): PendingIdentity | 'ended' | null {
  if (!identities) return null;
  const found = identities.pending.read(getCookie(c, pendingCookieOptions(config).name));
  if (found === null || found === 'ended') return found;
  return identities.provider(found.provider)?.issuer === found.issuer ? found : 'ended';
}

/** Flows started per client address in 15 minutes, and callbacks of a valid flow answered. */
const OIDC_TRIES = 30;
const OIDC_WINDOW_MS = 15 * 60_000;
/**
 * Token exchanges at once in the whole hub. An exchange waits for the provider and computes nothing
 * here, unlike a password's hash, so the bound only keeps a provider that does not answer from
 * holding many requests open; it is wide enough that people signing in at the same moment while the
 * provider is slow are not sent away.
 */
const OIDC_EXCHANGES = 8;

/**
 * The limits of sign-in through a provider, apart from the password's (limiter.ts); kept in memory
 * here and nowhere else.
 *
 * - `starts`: flows started without a session, per client address, bounded by refusing as the
 *   password's (a known limit: 10,000 addresses inside their window keep new ones out; with each
 *   network's share, those take at least 16 IPv6 /32s or IPv4 /16s).
 * - `callbacks`: callbacks per client address, the same way, counted only once the flow's cookie
 *   passed its checks (a request without a flow of the hub's own spends no address's allowance).
 * - `exchanges`: token exchanges at once, in the whole hub; more are refused at once.
 *
 * Adding an identity in a session asks for the password, under the password's own limits.
 */
class OidcLimits {
  readonly starts = new RateLimiter(OIDC_TRIES, OIDC_WINDOW_MS, Date.now, 10_000);
  readonly callbacks = new RateLimiter(OIDC_TRIES, OIDC_WINDOW_MS, Date.now, 10_000);
  readonly exchanges = new ConcurrencyLimit(OIDC_EXCHANGES);
  /** Handles checked with a pending identity, per client address in a minute, as a code's challenge checks them. */
  readonly handleChecks = new RateLimiter(30, 60_000, Date.now, 10_000);
}

interface IdentitiesOptions {
  db: DatabaseSync;
  providers: readonly OidcProvider[];
  /** PUBLIC_ORIGIN: the redirect address is `<it>/api/signin/oidc/<id>/callback`. */
  publicOrigin: string;
  /** The hub's secret: a flow's cookie is signed under a key drawn from it. */
  secret: Buffer;
  fetch?: typeof fetch;
  now?: () => number;
  /** Tests make the provider's timeout and byte cap smaller. */
  requestLimits?: Partial<OidcRequestLimits>;
  log?: (line: string) => void;
}

/** Sign-in through the providers of a server that has OIDC_FILE. */
export class Identities {
  readonly store: IdentityStore;
  readonly flows: OidcFlows;
  readonly pending: PendingIdentities;
  readonly confirmations: Confirmations;
  readonly limits = new OidcLimits();
  readonly #providers: ReadonlyMap<string, OidcProvider>;
  readonly #clients: ReadonlyMap<string, OidcClient>;
  readonly #publicOrigin: string;

  constructor(options: IdentitiesOptions) {
    const now = options.now ?? Date.now;
    this.store = new IdentityStore(options.db, now);
    this.flows = new OidcFlows(options.secret, now);
    this.pending = new PendingIdentities(options.secret, now);
    this.confirmations = new Confirmations(now);
    this.#publicOrigin = new URL(options.publicOrigin).origin;
    this.#providers = new Map(options.providers.map((provider) => [provider.id, provider]));
    this.#clients = new Map(options.providers.map((provider) => [provider.id, new OidcClient({ provider, fetch: options.fetch, now, limits: options.requestLimits, log: options.log })]));
  }

  /** What the sign-in page offers, in the file's order. */
  get options(): OidcProviderOption[] {
    return [...this.#providers.values()].map((provider) => ({ id: provider.id, name: provider.name }));
  }

  provider(id: string | undefined): OidcProvider | null {
    return id === undefined ? null : (this.#providers.get(id) ?? null);
  }

  client(provider: OidcProvider): OidcClient {
    return this.#clients.get(provider.id)!;
  }

  /** The address the operator registers at the provider, and the flow names. */
  redirectUri(provider: OidcProvider): string {
    return `${this.#publicOrigin}/api/signin/oidc/${provider.id}/callback`;
  }

  /** A new flow: the provider's authorization address and the cookie that carries the flow. */
  async start(provider: OidcProvider, purpose: FlowPurpose): Promise<{ url: string; cookie: string; expires: number }> {
    const { flow, cookie } = this.flows.start(provider.id, purpose);
    const url = await this.client(provider).authorizationUrl({ state: flow.state, nonce: flow.nonce, verifier: flow.verifier, redirectUri: this.redirectUri(provider), reauthenticate: purpose.kind === 'confirm' });
    return { url, cookie, expires: flow.expires };
  }

  /** Whether an identity signs in now: its provider is still in the file, with the same issuer. */
  available(identity: Pick<StoredIdentity, 'provider' | 'issuer'>): boolean {
    return this.provider(identity.provider)?.issuer === identity.issuer;
  }

  info(identity: StoredIdentity): IdentityInfo {
    return {
      id: identity.id,
      provider: identity.provider,
      // A provider taken out of the file is named by its id.
      name: this.provider(identity.provider)?.name ?? identity.provider,
      createdAt: identity.createdAt,
      lastUsedAt: identity.lastUsedAt,
      available: this.available(identity),
    };
  }

  /** The person's identities, with whether each signs in now. */
  list(person: string): IdentityInfo[] {
    return this.store.forUser(person).map((identity) => this.info(identity));
  }
}
