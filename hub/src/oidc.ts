// The protocol of signing in through an identity provider: OpenID Connect's authorization code flow
// with PKCE, as a client that keeps its secret (client_secret_basic). It knows nothing of accounts:
// it fetches the provider's discovery document and keys, makes the authorization address, exchanges a
// code for an ID token and checks that token, and answers the subject the token names. Its clock and
// its `fetch` come from outside, so that tests drive both.
//
// The ID token is checked here and by nothing else (no library: hono's helpers check too little):
//
// - its signature, by a key of the provider's JWKS, with RS256, PS256, ES256 or EdDSA and no other
//   algorithm (`none` and every HS* are refused before any key is looked at); the algorithm must also
//   be one the discovery document names, and the key's type and curve must fit it. A header's `jku`,
//   `jwk`, `x5u` and `x5c` are never followed; a header with `crit` is refused.
// - `kid` is required when the JWKS has more than one signing key. The JWKS is kept an hour; an
//   unknown `kid` fetches it again at most once a minute. When a fetch again fails, the kept keys
//   stay in use, and the next use tries again a minute later at the earliest.
// - `iss` is exactly the configured issuer; `aud` holds the client id, and `azp`, when there, is the
//   client id (it must be there when `aud` has several values); `exp` is required; `exp`, `iat` and
//   `nbf` are judged with 60 s of leeway; `nonce` is the flow's; `sub` is a string of 1 to 255
//   characters; `auth_time`, when there, is a number (the callback judges it for a confirmation).
// - `email` and `email_verified` are answered beside the subject, judged as claims and nothing more:
//   the address only when it is a string that parseAddress takes, `email_verified` only when it is
//   the JSON value true (a string "true" is not). A token without them, or with them wrong, passes.
//
// Every request to the provider has a timeout and a byte cap, follows no redirect (a 3xx is a
// failure), and is sent to the addresses the operator's issuer and its discovery document name. The
// public-addresses-only guard of gallery-fetch.ts is not applied: the issuer is the operator's own
// choice, and an operator's provider may well be on a private network.
//
// A failure is an OidcError with a reason code and nothing else: no token, code, claim or answer of
// the provider is ever in its message.

import { constants, createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { parseAddress, type Address } from './addresses.ts';
import type { OidcProvider } from './oidc-settings.ts';
import { safeEqual } from './secrets.ts';

/** The algorithms an ID token may be signed with, whatever a provider offers besides. */
export const ID_TOKEN_ALGORITHMS = ['RS256', 'PS256', 'ES256', 'EdDSA'] as const;
type IdTokenAlgorithm = (typeof ID_TOKEN_ALGORITHMS)[number];

/** `exp`, `iat` and `nbf` are judged with this much leeway, in seconds. */
export const CLOCK_LEEWAY_S = 60;
/** The discovery document is kept this long, then fetched again at its next use. */
export const DISCOVERY_KEEP_MS = 24 * 60 * 60_000;
/** A discovery document that could not be fetched again is tried again at most this often. */
export const DISCOVERY_RETRY_MS = 60_000;
/** The JWKS is kept this long. */
export const JWKS_KEEP_MS = 60 * 60_000;
/** An unknown `kid` fetches the JWKS again at most this often. */
export const JWKS_REFETCH_MS = 60_000;

export interface OidcRequestLimits {
  /** Every request to the provider ends after this long. */
  requestMs: number;
  /** An answer of more bytes than this is refused. */
  answerBytes: number;
}

export const OIDC_REQUEST_LIMITS: OidcRequestLimits = { requestMs: 10_000, answerBytes: 64 * 1024 };

/** An ID token larger than this is none. */
const MAX_ID_TOKEN_CHARS = 16 * 1024;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
/** RSA keys of fewer bits are refused. */
const MIN_RSA_BITS = 2048;

export type OidcReason =
  // a request
  | 'timeout'
  | 'network'
  | 'redirect'
  | 'too_large'
  | 'status'
  | 'not_json'
  // the discovery document, the JWKS, the token endpoint's answer
  | 'discovery'
  | 'discovery_issuer'
  | 'discovery_endpoint'
  | 'jwks'
  | 'token_answer'
  // the ID token
  | 'token_format'
  | 'alg'
  | 'crit'
  | 'kid'
  | 'key'
  | 'signature'
  | 'iss'
  | 'aud'
  | 'azp'
  | 'exp'
  | 'iat'
  | 'nbf'
  | 'nonce'
  | 'sub'
  | 'auth_time';

/**
 * The reasons that mean the provider did not answer as a provider does: they change its state to
 * unreachable. A 4xx of the token endpoint is not one of them: it is the provider's refusal of a code
 * (a made-up or used one answers 400 `invalid_grant`), `token_answer`, which anybody can cause.
 */
const UNREACHABLE: ReadonlySet<OidcReason> = new Set(['timeout', 'network', 'redirect', 'too_large', 'status', 'not_json']);

export class OidcError extends Error {
  readonly reason: OidcReason;
  constructor(reason: OidcReason) {
    super(`the identity provider's answer was refused: ${reason}`);
    this.reason = reason;
  }
}

/** What a checked ID token says of the person. */
export interface OidcSignedIn {
  subject: string;
  /** The token's `email`, when it is an address; null otherwise. */
  email: Address | null;
  /** Whether the token's `email_verified` is true itself. */
  emailVerified: boolean;
  /** The token's `auth_time`, when the provider said when the person last signed in there (unix seconds); null otherwise. */
  authTime: number | null;
}

/** What the hub takes from a discovery document. */
export interface OidcDiscovery {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
  algorithms: readonly string[];
}

interface Jwks {
  keys: Record<string, unknown>[];
  fetchedAt: number;
}

export interface OidcClientOptions {
  provider: Pick<OidcProvider, 'id' | 'issuer' | 'clientId' | 'clientSecret'>;
  fetch?: typeof fetch;
  now?: () => number;
  limits?: Partial<OidcRequestLimits>;
  log?: (line: string) => void;
}

/** PKCE's S256: the challenge of a verifier. */
export function codeChallenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

/**
 * Whether an endpoint of a discovery document is one the hub sends to: https; http on this machine
 * only when the configured issuer itself is plain http on this machine, a test's stand-in, so that
 * the document of an https issuer can never send the secret or a code over plain http. Never with
 * credentials or a fragment.
 */
function endpointFits(raw: unknown, issuer: string): raw is string {
  if (typeof raw !== 'string' || raw.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.username || url.password || url.hash || raw.includes('#')) return false;
  if (url.protocol === 'https:') return url.hostname !== '';
  return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost') && issuer.startsWith('http:');
}

/** A request to the provider. */
interface ProviderRequest {
  method: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  /** The reason of a 4xx answer, when it is the provider's refusal rather than a failure to answer. */
  refused?: OidcReason;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** application/x-www-form-urlencoded, as client_secret_basic writes the id and the secret (RFC 6749, 2.3.1). */
function formEncoded(value: string): string {
  return new URLSearchParams({ v: value }).toString().slice(2);
}

/** One provider, as a client of it. */
export class OidcClient {
  readonly #provider: OidcClientOptions['provider'];
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #limits: OidcRequestLimits;
  readonly #log: (line: string) => void;
  #discovery: { document: OidcDiscovery; fetchedAt: number } | null = null;
  #discovering: Promise<OidcDiscovery> | null = null;
  /** When the discovery document was last asked for, answered or not. */
  #discoveryAskedAt = -Infinity;
  #jwks: Jwks | null = null;
  #jwksFetching: Promise<Jwks> | null = null;
  /** When the JWKS was last asked for, answered or not: an unknown `kid` asks again a minute after. */
  #jwksAskedAt = -Infinity;
  /** Whether the provider answered its last request as a provider does; null before the first. */
  #reachable: boolean | null = null;

  constructor(options: OidcClientOptions) {
    this.#provider = options.provider;
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? Date.now;
    this.#limits = { ...OIDC_REQUEST_LIMITS, ...options.limits };
    this.#log = options.log ?? ((line) => console.error(line));
  }

  get id(): string {
    return this.#provider.id;
  }

  /** Said in the log once per change: the provider answers, or it does not. */
  #state(reachable: boolean, reason?: OidcReason): void {
    if (this.#reachable === reachable) return;
    this.#reachable = reachable;
    this.#log(reachable ? `oidc.ready provider=${this.#provider.id}` : `oidc.unreachable provider=${this.#provider.id} reason=${reason}`);
  }

  /** One request, its answer as parsed JSON; a 200 only. `refused` is the reason of a 4xx, where it is not `status`. */
  async #request(url: string, init: ProviderRequest): Promise<unknown> {
    try {
      const json = await this.#send(url, init);
      this.#state(true);
      return json;
    } catch (error) {
      if (error instanceof OidcError && UNREACHABLE.has(error.reason)) this.#state(false, error.reason);
      throw error;
    }
  }

  async #send(url: string, init: ProviderRequest): Promise<unknown> {
    const signal = AbortSignal.timeout(this.#limits.requestMs);
    let res: Response;
    try {
      res = await this.#fetch(url, { method: init.method, headers: { accept: 'application/json', ...init.headers }, body: init.body, redirect: 'manual', signal });
    } catch {
      throw new OidcError(signal.aborted ? 'timeout' : 'network');
    }
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      throw new OidcError('redirect');
    }
    let bytes: Buffer;
    try {
      bytes = await this.#readLimited(res);
    } catch (error) {
      if (error instanceof OidcError) throw error;
      throw new OidcError(signal.aborted ? 'timeout' : 'network');
    }
    if (init.refused && res.status >= 400 && res.status < 500) throw new OidcError(init.refused);
    if (res.status !== 200) throw new OidcError('status');
    try {
      return JSON.parse(bytes.toString('utf8'));
    } catch {
      throw new OidcError('not_json');
    }
  }

  /** A body of at most the byte cap, counted as it comes; one more ends it. */
  async #readLimited(res: Response): Promise<Buffer> {
    const max = this.#limits.answerBytes;
    const declared = Number(res.headers.get('content-length') ?? NaN);
    if (Number.isFinite(declared) && declared > max) {
      await res.body?.cancel().catch(() => {});
      throw new OidcError('too_large');
    }
    const reader = res.body?.getReader();
    const chunks: Buffer[] = [];
    let size = 0;
    while (reader) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => {});
        throw new OidcError('too_large');
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  }

  // --- discovery ----------------------------------------------------------------------------------

  /**
   * The provider's discovery document, fetched at first use and kept a day, then fetched again at the
   * next use, so that a provider that adds an algorithm or moves an endpoint is followed without a
   * restart. When that fetch fails, the kept document stays in use and the next use tries again a
   * minute later at the earliest; without a kept one, the next use tries again.
   */
  async discovery(): Promise<OidcDiscovery> {
    const kept = this.#discovery;
    const now = this.#now();
    if (kept && (now - kept.fetchedAt < DISCOVERY_KEEP_MS || now - this.#discoveryAskedAt < DISCOVERY_RETRY_MS)) return kept.document;
    this.#discovering ??= this.#discover()
      .catch((error: unknown) => {
        if (!kept) throw error;
        // A refused document is said here, as nothing above it sees the refusal.
        if (error instanceof OidcError && !UNREACHABLE.has(error.reason)) this.#log(`oidc.refused provider=${this.#provider.id} reason=${error.reason}`);
        return kept.document;
      })
      .finally(() => {
        this.#discovering = null;
      });
    return this.#discovering;
  }

  async #discover(): Promise<OidcDiscovery> {
    this.#discoveryAskedAt = this.#now();
    const issuer = this.#provider.issuer;
    const json = await this.#request(`${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`, { method: 'GET' });
    if (!isObject(json)) throw new OidcError('discovery');
    // Exactly the configured issuer, letter for letter: a trailing slash is another issuer.
    if (json.issuer !== issuer) throw new OidcError('discovery_issuer');
    const { authorization_endpoint: authorization, token_endpoint: token, jwks_uri: jwks, id_token_signing_alg_values_supported: algorithms } = json;
    if (!endpointFits(authorization, issuer) || !endpointFits(token, issuer) || !endpointFits(jwks, issuer)) throw new OidcError('discovery_endpoint');
    if (!Array.isArray(algorithms) || !algorithms.every((a) => typeof a === 'string')) throw new OidcError('discovery');
    const document: OidcDiscovery = { authorizationEndpoint: authorization, tokenEndpoint: token, jwksUri: jwks, algorithms: algorithms as string[] };
    this.#discovery = { document, fetchedAt: this.#now() };
    return document;
  }

  /** Runs a step of the flow; a refusal of what the provider sent is said in the log once, with its reason. */
  async #said<T>(step: () => Promise<T>): Promise<T> {
    try {
      return await step();
    } catch (error) {
      if (error instanceof OidcError && !UNREACHABLE.has(error.reason)) this.#log(`oidc.refused provider=${this.#provider.id} reason=${error.reason}`);
      throw error;
    }
  }

  // --- the flow -----------------------------------------------------------------------------------

  /**
   * The provider's authorization address for one flow. `reauthenticate` asks the provider to have
   * the person sign in again now (`prompt=login`, `max_age=0`), for a confirmation.
   */
  async authorizationUrl(flow: { state: string; nonce: string; verifier: string; redirectUri: string; reauthenticate?: boolean }): Promise<string> {
    const found = await this.#said(() => this.discovery());
    const url = new URL(found.authorizationEndpoint);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.#provider.clientId);
    url.searchParams.set('redirect_uri', flow.redirectUri);
    url.searchParams.set('scope', 'openid email');
    url.searchParams.set('state', flow.state);
    url.searchParams.set('nonce', flow.nonce);
    url.searchParams.set('code_challenge', codeChallenge(flow.verifier));
    url.searchParams.set('code_challenge_method', 'S256');
    if (flow.reauthenticate) {
      url.searchParams.set('prompt', 'login');
      url.searchParams.set('max_age', '0');
    }
    return url.href;
  }

  /** Exchanges a code at the token endpoint and checks the ID token it answers; what it says of the person. */
  async signIn(flow: { code: string; verifier: string; redirectUri: string; nonce: string }): Promise<OidcSignedIn> {
    return this.#said(() => this.#exchange(flow));
  }

  async #exchange(flow: { code: string; verifier: string; redirectUri: string; nonce: string }): Promise<OidcSignedIn> {
    const found = await this.discovery();
    const basic = Buffer.from(`${formEncoded(this.#provider.clientId)}:${formEncoded(this.#provider.clientSecret)}`, 'utf8').toString('base64');
    const json = await this.#request(found.tokenEndpoint, {
      method: 'POST',
      headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: flow.code, redirect_uri: flow.redirectUri, code_verifier: flow.verifier }).toString(),
      refused: 'token_answer',
    });
    if (!isObject(json) || typeof json.id_token !== 'string') throw new OidcError('token_answer');
    return this.#verify(json.id_token, flow.nonce);
  }

  // --- the ID token -------------------------------------------------------------------------------

  /** Checks an ID token as the head of this file says; what it says of the person. */
  async verifyIdToken(token: string, nonce: string): Promise<OidcSignedIn> {
    return this.#said(() => this.#verify(token, nonce));
  }

  async #verify(token: string, nonce: string): Promise<OidcSignedIn> {
    if (token.length > MAX_ID_TOKEN_CHARS) throw new OidcError('token_format');
    const parts = token.split('.');
    // An empty signature is let through to the algorithm's refusal: it is what `none` sends.
    if (parts.length !== 3 || !BASE64URL.test(parts[0]!) || !BASE64URL.test(parts[1]!) || !/^[A-Za-z0-9_-]*$/.test(parts[2]!)) throw new OidcError('token_format');
    const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
    const header = parseJsonPart(encodedHeader);
    const payload = parseJsonPart(encodedPayload);
    const alg = header.alg;
    // The fixed list first: `none` and HS* never reach a key, whatever the discovery document says.
    if (typeof alg !== 'string' || !(ID_TOKEN_ALGORITHMS as readonly string[]).includes(alg)) throw new OidcError('alg');
    const found = await this.discovery();
    if (!found.algorithms.includes(alg)) throw new OidcError('alg');
    if (header.crit !== undefined) throw new OidcError('crit');
    if (header.kid !== undefined && (typeof header.kid !== 'string' || header.kid.length === 0 || header.kid.length > 256)) throw new OidcError('kid');
    const key = await this.#key(alg as IdTokenAlgorithm, header.kid as string | undefined);
    if (!signatureHolds(alg as IdTokenAlgorithm, key, `${encodedHeader}.${encodedPayload}`, Buffer.from(encodedSignature, 'base64url'))) throw new OidcError('signature');
    return this.#claims(payload, nonce);
  }

  #claims(payload: Record<string, unknown>, nonce: string): OidcSignedIn {
    const clientId = this.#provider.clientId;
    if (payload.iss !== this.#provider.issuer) throw new OidcError('iss');
    const aud = typeof payload.aud === 'string' ? [payload.aud] : payload.aud;
    if (!Array.isArray(aud) || aud.length === 0 || !aud.every((a) => typeof a === 'string') || !aud.includes(clientId)) throw new OidcError('aud');
    if (aud.length > 1 && payload.azp === undefined) throw new OidcError('azp');
    if (payload.azp !== undefined && payload.azp !== clientId) throw new OidcError('azp');
    const now = this.#now() / 1000;
    if (!isTime(payload.exp) || now >= payload.exp + CLOCK_LEEWAY_S) throw new OidcError('exp');
    if (payload.iat !== undefined && (!isTime(payload.iat) || payload.iat > now + CLOCK_LEEWAY_S)) throw new OidcError('iat');
    if (payload.nbf !== undefined && (!isTime(payload.nbf) || payload.nbf > now + CLOCK_LEEWAY_S)) throw new OidcError('nbf');
    if (typeof payload.nonce !== 'string' || !safeEqual(payload.nonce, nonce)) throw new OidcError('nonce');
    const sub = payload.sub;
    if (typeof sub !== 'string' || sub.length < 1 || sub.length > 255) throw new OidcError('sub');
    if (payload.auth_time !== undefined && !isTime(payload.auth_time)) throw new OidcError('auth_time');
    return {
      subject: sub,
      email: typeof payload.email === 'string' ? parseAddress(payload.email) : null,
      emailVerified: payload.email_verified === true,
      authTime: payload.auth_time === undefined ? null : payload.auth_time,
    };
  }

  // --- the keys -----------------------------------------------------------------------------------

  /**
   * The JWKS, fetched when there is none, when it is older than an hour, or when `again` asks for it.
   * When that fetch fails, the kept keys stay in use (as the discovery document does), and an hour-old
   * JWKS is asked for again a minute later at the earliest; without kept keys, the failure is the use's.
   */
  async #keys(again: boolean): Promise<Jwks> {
    const kept = this.#jwks;
    const now = this.#now();
    if (kept && !again && (now - kept.fetchedAt < JWKS_KEEP_MS || now - this.#jwksAskedAt < JWKS_REFETCH_MS)) return kept;
    this.#jwksFetching ??= this.#fetchJwks()
      .catch((error: unknown) => {
        if (!kept) throw error;
        // A refused JWKS is said here, as nothing above it sees the refusal.
        if (error instanceof OidcError && !UNREACHABLE.has(error.reason)) this.#log(`oidc.refused provider=${this.#provider.id} reason=${error.reason}`);
        return kept;
      })
      .finally(() => {
        this.#jwksFetching = null;
      });
    return this.#jwksFetching;
  }

  async #fetchJwks(): Promise<Jwks> {
    const fetchedAt = this.#now();
    this.#jwksAskedAt = fetchedAt;
    const found = await this.discovery();
    const json = await this.#request(found.jwksUri, { method: 'GET' });
    if (!isObject(json) || !Array.isArray(json.keys)) throw new OidcError('jwks');
    // Only keys meant for signatures count; one for encryption is never a candidate.
    const keys = json.keys.filter((k): k is Record<string, unknown> => isObject(k) && (k.use === undefined || k.use === 'sig'));
    this.#jwks = { keys, fetchedAt };
    return this.#jwks;
  }

  /**
   * The key a token's header names. Without `kid`, the one signing key of the JWKS, refused when it
   * has several. An unknown `kid` fetches the JWKS again, at most once a minute.
   */
  async #key(alg: IdTokenAlgorithm, kid: string | undefined): Promise<KeyObject> {
    let jwks = await this.#keys(false);
    let picked = pick(jwks.keys, kid);
    if (picked === 'unknown' && this.#now() - this.#jwksAskedAt >= JWKS_REFETCH_MS) {
      jwks = await this.#keys(true);
      picked = pick(jwks.keys, kid);
    }
    if (picked === 'unknown' || picked === 'ambiguous') throw new OidcError('kid');
    return keyFor(alg, picked);
  }
}

function parseJsonPart(part: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    throw new OidcError('token_format');
  }
  if (!isObject(parsed)) throw new OidcError('token_format');
  return parsed;
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function pick(keys: readonly Record<string, unknown>[], kid: string | undefined): Record<string, unknown> | 'unknown' | 'ambiguous' {
  if (kid === undefined) return keys.length === 1 ? keys[0]! : 'ambiguous';
  const found = keys.filter((k) => k.kid === kid);
  if (found.length === 0) return 'unknown';
  return found.length === 1 ? found[0]! : 'ambiguous';
}

/**
 * The public key of a JWK, when its type and curve fit the algorithm: RSA (of 2048 bits or more) for
 * RS256 and PS256, EC on P-256 for ES256, OKP on Ed25519 or Ed448 for EdDSA. Only the public members
 * are read; a key that names another algorithm is refused.
 */
function keyFor(alg: IdTokenAlgorithm, jwk: Record<string, unknown>): KeyObject {
  if (jwk.alg !== undefined && jwk.alg !== alg) throw new OidcError('key');
  const str = (name: string): string => {
    const value = jwk[name];
    if (typeof value !== 'string' || !BASE64URL.test(value)) throw new OidcError('key');
    return value;
  };
  let members: Record<string, string>;
  if (alg === 'RS256' || alg === 'PS256') {
    if (jwk.kty !== 'RSA') throw new OidcError('key');
    members = { kty: 'RSA', n: str('n'), e: str('e') };
  } else if (alg === 'ES256') {
    if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') throw new OidcError('key');
    members = { kty: 'EC', crv: 'P-256', x: str('x'), y: str('y') };
  } else {
    if (jwk.kty !== 'OKP' || (jwk.crv !== 'Ed25519' && jwk.crv !== 'Ed448')) throw new OidcError('key');
    members = { kty: 'OKP', crv: jwk.crv, x: str('x') };
  }
  let key: KeyObject;
  try {
    key = createPublicKey({ key: members, format: 'jwk' });
  } catch {
    throw new OidcError('key');
  }
  if ((alg === 'RS256' || alg === 'PS256') && (key.asymmetricKeyDetails?.modulusLength ?? 0) < MIN_RSA_BITS) throw new OidcError('key');
  return key;
}

function signatureHolds(alg: IdTokenAlgorithm, key: KeyObject, signed: string, signature: Buffer): boolean {
  const data = Buffer.from(signed, 'ascii');
  try {
    switch (alg) {
      case 'RS256':
        return verify('sha256', data, { key, padding: constants.RSA_PKCS1_PADDING }, signature);
      case 'PS256':
        return verify('sha256', data, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST }, signature);
      case 'ES256':
        // JWS writes r and s as 32 bytes each, never DER.
        return signature.length === 64 && verify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, signature);
      case 'EdDSA':
        return verify(null, data, key, signature);
    }
  } catch {
    return false;
  }
}
