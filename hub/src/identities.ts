// Sign-in through an identity provider, the hub's side: the providers of OIDC_FILE, the identities
// of the accounts (identity-store.ts), the flows in their browsers' cookies, and the limits. The
// protocol itself is oidc.ts's, which knows nothing of accounts.
//
// A flow keeps nothing in memory and nothing in a table: everything it needs travels in its
// browser's cookie, signed with an HMAC-SHA256 under a key drawn from the hub's secret, as a passkey
// sign-in's challenge does (passkeys.ts). The cookie carries the provider, the state, the nonce, the
// PKCE verifier, the flow's end and its purpose with what the purpose needs. A purpose is one case of
// FLOW_PURPOSE, and the callback (identities-api.ts) answers each case on its own.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { IdentityStore, type StoredIdentity } from './identity-store.ts';
import { ConcurrencyLimit, RateLimiter } from './limiter.ts';
import { OidcClient, type OidcRequestLimits } from './oidc.ts';
import type { OidcProvider } from './oidc-settings.ts';
import type { IdentityInfo, OidcProviderOption } from './shared/types.ts';

export { IDENTITY_ID, type StoredIdentity } from './identity-store.ts';

/** A flow lives ten minutes. */
export const OIDC_FLOW_MS = 10 * 60_000;

/**
 * What a flow is for, and what each purpose needs at the callback:
 * - `signin`: nothing more; the identity signs its account in.
 * - `link`: the session it was started in (the hash of its id) and the person who signed in; at the
 *   callback the same session must come along, and the identity is added to that person.
 */
const FLOW_PURPOSE = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('signin') }),
  z.strictObject({ kind: z.literal('link'), session: z.string().regex(/^[0-9a-f]{64}$/), person: z.string().min(1).max(40) }),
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
  /** Its end, in milliseconds. */
  expires: number;
}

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

  constructor(secret: Buffer, now: () => number = Date.now) {
    this.#key = createHmac('sha256', secret).update('oidc sign-in flows v1').digest();
    this.#now = now;
  }

  /** A new flow for a provider and a purpose, and its cookie. */
  start(provider: string, purpose: FlowPurpose): { flow: Flow; cookie: string } {
    const random = () => randomBytes(32).toString('base64url');
    // Whole seconds, as the cookie writes its end.
    const end = Math.floor((this.#now() + OIDC_FLOW_MS) / 1000);
    const flow: Flow = { provider, state: random(), nonce: random(), verifier: random(), purpose, expires: end * 1000 };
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
    return { provider: parsed.p, state: parsed.s, nonce: parsed.n, verifier: parsed.k, purpose: parsed.u, expires };
  }

  #mac(body: string): string {
    return createHmac('sha256', this.#key).update(`oidc flow\n${body}`).digest('base64url');
  }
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
 *   password's (a known limit: 10,000 addresses inside their window keep new ones out).
 * - `callbacks`: callbacks per client address, the same way, counted only once the flow's cookie
 *   passed its checks (a request without a flow of the hub's own spends no address's allowance).
 * - `exchanges`: token exchanges at once, in the whole hub; more are refused at once.
 *
 * Adding an identity in a session asks for the password, under the password's own limits.
 */
export class OidcLimits {
  readonly starts = new RateLimiter(OIDC_TRIES, OIDC_WINDOW_MS, Date.now, 10_000);
  readonly callbacks = new RateLimiter(OIDC_TRIES, OIDC_WINDOW_MS, Date.now, 10_000);
  readonly exchanges = new ConcurrencyLimit(OIDC_EXCHANGES);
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
  readonly limits = new OidcLimits();
  readonly #providers: ReadonlyMap<string, OidcProvider>;
  readonly #clients: ReadonlyMap<string, OidcClient>;
  readonly #publicOrigin: string;

  constructor(options: IdentitiesOptions) {
    const now = options.now ?? Date.now;
    this.store = new IdentityStore(options.db, now);
    this.flows = new OidcFlows(options.secret, now);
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
    const url = await this.client(provider).authorizationUrl({ state: flow.state, nonce: flow.nonce, verifier: flow.verifier, redirectUri: this.redirectUri(provider) });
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
