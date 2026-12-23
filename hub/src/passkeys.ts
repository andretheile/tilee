// Passkeys: the credentials in hub.sqlite, the challenges in memory, and the
// two ceremonies, registering a passkey and signing in with one.
//
// Nothing of the ceremony is hand-written: the challenges, the parsing of what a browser and
// an authenticator send, and the checking of signatures are @simplewebauthn/server's (pinned in
// hub/package.json). What this file adds are the rules around it, and no cryptography:
//
// - what is asked: user verification required, a discoverable credential, no attestation;
//   the origin and the relying party are PUBLIC_ORIGIN and its host, never anything a request says.
//   A response that brings an attestation with certificates anyway is refused before the library
//   reads it, so that no stranger's certificate is ever followed (the library would fetch the lists
//   of revoked certificates they name). Only `none` and a key's own signature (`packed` without
//   certificates) are taken.
// - the algorithms: the server's list, in its order, given to the library both when it
//   asks and when it checks; RSA keys from 2048 to 4096 bits with an odd exponent of at least 3.
// - the address and the algorithm are kept with each credential; one that no longer fits is
//   listed with why, and does not sign in.
// - the user handle: 32 random bytes per account, never its handle; an answer
//   that carries another one is refused.
// - an answer that tells nothing: an unknown credential, a wrong signature, a counter that
//   went back, a credential that no longer fits and a suspended account all run the same check of a
//   signature, against the stored key or a stand-in, and get the same answer.

import { createHmac, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  SettingsService,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { cose, decodeAttestationObject, decodeClientDataJSON, decodeCredentialPublicKey, generateChallenge, isoBase64URL, parseAuthenticatorData } from '@simplewebauthn/server/helpers';
import type { AccountStore, UserRecord } from './accounts.ts';
import { ConcurrencyLimit, FailureLimiter, RateLimiter } from './limiter.ts';
import { PASSKEY_ALGORITHMS, POST_QUANTUM, type PasskeyAlgorithm } from './passkey-settings.ts';
import { MAX_PASSKEYS, passkeyInfo, passkeyProblem, PasskeyStore, TRANSPORTS, type StoredPasskey } from './passkey-store.ts';
import type { PasskeyInfo, PasskeyRefusal } from './shared/types.ts';

export { MAX_PASSKEYS, PASSKEY_ID, type StoredPasskey } from './passkey-store.ts';

/** A challenge lives five minutes. */
export const PASSKEY_CHALLENGE_MS = 5 * 60_000;
/** The additions waiting, at most this many (a full table refuses, it never pushes one out). */
const MAX_REGISTRATIONS = 10_000;
/** The sign-in challenges that signed someone in, remembered until their end; the oldest forgotten first beyond this. */
const MAX_USED_CHALLENGES = 100_000;
/** WebAuthn: a credential id has at most 1023 bytes. */
const MAX_CREDENTIAL_ID_BYTES = 1023;
/** A public key as stored: an ML-DSA-87 key (2,592 bytes) and its COSE frame fit; anything larger is no key we take. */
const MAX_PUBLIC_KEY_BYTES = 4096;
/** An RSA key's modulus and exponent in a COSE key (RFC 8230); the library's names for them share their numbers with the curves' and do not type apart. */
const RSA_MODULUS = -1;
const RSA_EXPONENT = -2;
/** RSA from 2048 to 4096 bits. */
const RSA_BITS = { min: 2048, max: 4096 } as const;

/**
 * The key a sign-in is checked against when its credential is unknown, so that an unknown
 * credential costs the same check of a signature as a known one with a wrong signature. An ES256
 * public key (COSE) whose private key was thrown away when it was made; nothing it checks can pass.
 */
const STAND_IN_KEY = isoBase64URL.toBuffer('pQECAyYgASFYIJSiOPBaCQkugv1LN7YaaUF3gWoXu9C1fHC1MV-CCnt7IlggJv48FkJsJSwh-k4JywJ3Z1_71S8ZEWbmG6JHKSAyo7A');

// --- the challenges ---------------------------------------------------------------------------------

/** A sign-in challenge as its browser's cookie carries it: `hs256.<end, unix seconds>.<challenge>.<mac>`. */
const SIGN_IN_COOKIE = /^hs256\.(\d{1,12})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/;
/** A browser that asks again while its challenge has more than this left gets the same one. */
const PASSKEY_CHALLENGE_REUSE_MS = 60_000;

interface Waiting {
  challenge: string;
  expires: number;
}

/** A sign-in challenge the hub made, read from its cookie. */
interface SignInChallenge {
  challenge: string;
  /** Its end, in milliseconds. */
  expires: number;
}

/**
 * The challenges of ceremonies in progress, kept in memory here and nowhere else.
 *
 * Signing in keeps nothing per ask, so that many clients asking cannot fill a table of waiting
 * challenges and have every person's passkey sign-in refused. The challenge, which the library
 * made, travels in its browser's cookie with its end and an HMAC-SHA256 over both under a key drawn
 * from the hub's secret, written `hs256.<end>.<challenge>.
 * <mac>`, the format naming its algorithm as a stored password names scrypt. At an answer the hub
 * checks the mac and the end, then the assertion. A challenge is remembered only once it signed
 * someone in, until its end, so that the same answer cannot sign in twice: that record grows with
 * sign-ins that worked, nothing else (at most 100,000, the oldest forgotten first).
 *
 * Adding keeps the session's challenge with its person, one for a session, at most 10,000, a full
 * table refusing a new one and never dropping one that waits; only a person who typed their password
 * gets one.
 */
export class PasskeyChallenges {
  readonly #key: Buffer;
  readonly #used = new Map<string, number>();
  readonly #registrations = new Map<string, Waiting & { person: string }>();
  readonly #now: () => number;
  readonly #max: { used: number; registrations: number };

  constructor(secret: Buffer, now: () => number = Date.now, max: { used?: number; registrations?: number } = {}) {
    this.#key = createHmac('sha256', secret).update('passkey sign-in challenges v1').digest();
    this.#now = now;
    this.#max = { used: max.used ?? MAX_USED_CHALLENGES, registrations: max.registrations ?? MAX_REGISTRATIONS };
  }

  /** What is kept (for tests and the load report): the sign-in challenges that signed someone in, and the additions waiting. */
  get sizes(): { used: number; registrations: number } {
    this.#sweep();
    return { used: this.#used.size, registrations: this.#registrations.size };
  }

  /** The cookie of a sign-in challenge the library made, ending at `expires` (milliseconds). */
  signIn(challenge: string, expires: number): string {
    const end = Math.floor(expires / 1000);
    return `hs256.${end}.${challenge}.${this.#mac(end, challenge)}`;
  }

  /** The challenge a cookie carries, when the hub made it, it has not ended, and it has not signed anyone in yet. */
  readSignIn(cookie: string | undefined): SignInChallenge | null {
    const match = cookie ? SIGN_IN_COOKIE.exec(cookie) : null;
    if (!match) return null;
    const end = Number(match[1]);
    const challenge = match[2]!;
    const expected = Buffer.from(this.#mac(end, challenge));
    const actual = Buffer.from(match[3]!);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    const expires = end * 1000;
    if (expires <= this.#now() || this.#used.has(challenge)) return null;
    return { challenge, expires };
  }

  /**
   * A sign-in worked with this challenge: remembered until its end. False when it had already been
   * (two answers with one challenge at once: only the first signs in).
   */
  markUsed(found: SignInChallenge): boolean {
    this.#sweep();
    if (this.#used.has(found.challenge)) return false;
    if (this.#used.size >= this.#max.used) {
      const oldest = this.#used.keys().next().value;
      if (oldest !== undefined) this.#used.delete(oldest);
    }
    this.#used.set(found.challenge, found.expires);
    return true;
  }

  /** A registration's challenge for a session; it replaces the session's earlier one. False while the table is full. */
  startRegistration(session: string, person: string, challenge: string): boolean {
    this.#registrations.delete(session);
    this.#sweep();
    if (this.#registrations.size >= this.#max.registrations) return false;
    this.#registrations.set(session, { challenge, person, expires: this.#now() + PASSKEY_CHALLENGE_MS });
    return true;
  }

  /** The session's registration challenge, used up; null when there is none, it ran out, or it was another person's. */
  takeRegistration(session: string, person: string): string | null {
    const found = this.#registrations.get(session);
    this.#registrations.delete(session);
    return found && found.person === person && found.expires > this.#now() ? found.challenge : null;
  }

  /** A reset: every registration of the person that waits ends with their sessions. */
  forgetPerson(person: string): void {
    for (const [session, waiting] of this.#registrations) if (waiting.person === person) this.#registrations.delete(session);
  }

  #mac(end: number, challenge: string): string {
    return createHmac('sha256', this.#key).update(`passkey sign-in\n${end}\n${challenge}`).digest('base64url');
  }

  /** Drops what ran out. Additions all live as long, so the oldest are at the front; a used challenge is looked at from the front until one has time left. */
  #sweep(): void {
    const now = this.#now();
    for (const [key, waiting] of this.#registrations) {
      if (waiting.expires > now) break;
      this.#registrations.delete(key);
    }
    for (const [challenge, expires] of this.#used) {
      if (expires > now) break;
      this.#used.delete(challenge);
    }
  }
}

// --- the ceremonies ------------------------------------------------------------------------------

interface PasskeysOptions {
  db: DatabaseSync;
  accounts: AccountStore;
  appName: string;
  /** PUBLIC_ORIGIN: the origin every ceremony must come from; its host is the relying party. */
  publicOrigin: string;
  /** The server's list, in order of preference. */
  algorithms: readonly PasskeyAlgorithm[];
  now?: () => number;
  log?: (line: string) => void;
  /** The hub's secret: a sign-in challenge's cookie is signed under a key drawn from it. */
  secret: Buffer;
  /** Tests make the tables smaller. */
  challenges?: PasskeyChallenges;
}

type RegisterResult = { ok: true; passkey: StoredPasskey } | { ok: false; reason: 'no_challenge' | 'too_many' | 'ended' | PasskeyRefusal };

/** Passkey tries per client address, counted apart from the password's (30 in 15 minutes). */
const PASSKEY_TRIES = 30;
const PASSKEY_WINDOW_MS = 15 * 60_000;
/** In all: checks of a passkey at once in the whole hub, as the password's 2; more are answered 429 `busy` at once. */
const PASSKEY_CHECKS = 4;

/**
 * The limits of passkey sign-ins, apart from the password's (limiter.ts); kept in memory here and
 * nowhere else.
 *
 * - `tries`: per client address, as the password's, bounded by refusing as theirs is (a
 *   known limit: 10,000 addresses inside their window keep new ones out; with each network's share,
 *   those take at least 16 IPv6 /32s or IPv4 /16s).
 * - `failures`: per credential and address, counted only for an answer that carried the hub's own
 *   challenge and reached the check of a signature, keyed by the hash of the credential id (so that
 *   answers without a challenge cannot fill it, and a long id sent takes no more room). A passkey
 *   cannot be guessed, so when full this table forgets its oldest rather than refusing anyone.
 * - `checks`: at once, in the whole hub.
 *
 * Asking for a challenge is not limited: it keeps nothing (PasskeyChallenges).
 */
export class PasskeyLimits {
  /** Sign-in tries per client address. */
  readonly tries = new RateLimiter(PASSKEY_TRIES, PASSKEY_WINDOW_MS, Date.now, 10_000);
  /** Failed checks per credential (its hash) and client address, as the password's per login and address (5 in 15 minutes). */
  readonly failures = new FailureLimiter(5, PASSKEY_WINDOW_MS, Date.now, 50_000, 'forget');
  /** Checks at once, in the whole hub. */
  readonly checks = new ConcurrencyLimit(PASSKEY_CHECKS);
}

/** What a sign-in came to: the account, or null; and whether its answer reached the check of a signature with a challenge of the hub's (only then is a failure counted). */
interface SignInResult {
  user: UserRecord | null;
  checked: boolean;
}

/** The passkeys of a server that has them switched on. */
export class Passkeys {
  readonly store: PasskeyStore;
  readonly challenges: PasskeyChallenges;
  readonly limits = new PasskeyLimits();
  /** The relying party: PUBLIC_ORIGIN's host. */
  readonly rpId: string;
  readonly origin: string;
  /** The COSE numbers of the server's list, in its order. */
  readonly algorithms: readonly number[];
  readonly #accounts: AccountStore;
  readonly #appName: string;
  readonly #log: (line: string) => void;
  readonly #now: () => number;

  constructor(options: PasskeysOptions) {
    const now = options.now ?? Date.now;
    this.store = new PasskeyStore(options.db, now);
    this.challenges = options.challenges ?? new PasskeyChallenges(options.secret, now);
    this.#now = now;
    this.origin = new URL(options.publicOrigin).origin;
    this.rpId = new URL(options.publicOrigin).hostname;
    this.algorithms = options.algorithms.map((name) => PASSKEY_ALGORITHMS[name]);
    this.#accounts = options.accounts;
    this.#appName = options.appName;
    this.#log = options.log ?? ((line) => console.error(line));
    // An algorithm that holds against quantum computers needs a Node that verifies it.
    const pq = options.algorithms.filter((name) => POST_QUANTUM.includes(name));
    if (pq.length > 0 && !SettingsService.runtimeSupportsPQC()) {
      throw new Error(`PASSKEY_ALGORITHMS names ${pq.join(', ')}, which this hub's Node cannot verify; take ${pq.length === 1 ? 'it' : 'them'} out of the list`);
    }
  }

  /**
   * At start: a hub that starts under another address than the last time it ran with passkeys
   * on says so in its log (and every start, as long as passkeys of another address are kept), and
   * returns what the administrator is to be mailed, once for each change of the address.
   */
  started(): { changedFrom: string; passkeys: number; accounts: number } | null {
    const last = this.store.lastAddress();
    const other = this.store.otherAddresses(this.rpId);
    const changedFrom = last !== null && last !== this.rpId ? last : null;
    if (changedFrom) this.#log(`passkeys.address-changed from=${changedFrom} to=${this.rpId}`);
    for (const group of other) this.#log(`passkeys.other-address address=${group.rpId} passkeys=${group.passkeys} accounts=${group.accounts}: they do not sign in under ${this.rpId}`);
    this.store.setLastAddress(this.rpId);
    if (!changedFrom || other.length === 0) return null;
    const totals = this.store.otherTotals(this.rpId);
    return { changedFrom, ...totals };
  }

  /** The person's passkeys, with whether each still fits. */
  list(person: string): PasskeyInfo[] {
    return this.store.forUser(person).map((passkey) => passkeyInfo(passkey, this.rpId, this.algorithms));
  }

  info(passkey: StoredPasskey): PasskeyInfo {
    return passkeyInfo(passkey, this.rpId, this.algorithms);
  }

  // --- adding -------------------------------------------------------------------------------------

  /** The options for the browser, and the session's challenge; the route checked the password first. */
  async registrationOptions(person: UserRecord, session: string): Promise<{ ok: true; options: PublicKeyCredentialCreationOptionsJSON } | { ok: false; reason: 'too_many' | 'busy' }> {
    const own = this.store.forUser(person.id);
    if (own.length >= MAX_PASSKEYS) return { ok: false, reason: 'too_many' };
    const options = await generateRegistrationOptions({
      rpName: this.#appName,
      rpID: this.rpId,
      userID: isoBase64URL.toBuffer(this.store.userHandle(person.id)),
      userName: person.handle,
      userDisplayName: person.name,
      timeout: PASSKEY_CHALLENGE_MS,
      attestationType: 'none',
      // The same device twice is refused by the browser itself.
      excludeCredentials: own.filter((passkey) => passkey.rpId === this.rpId).map((passkey) => ({ id: passkey.credentialId, transports: passkey.transports })),
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      supportedAlgorithmIDs: [...this.algorithms],
    });
    if (!this.challenges.startRegistration(session, person.id, options.challenge)) return { ok: false, reason: 'busy' };
    return { ok: true, options };
  }

  /** Checks what the browser sent against the session's challenge and stores the passkey. */
  async register(person: string, session: string, response: RegistrationResponseJSON, name: string, still: () => boolean = () => true): Promise<RegisterResult> {
    const challenge = this.challenges.takeRegistration(session, person);
    if (!challenge) return { ok: false, reason: 'no_challenge' };
    if (this.store.count(person) >= MAX_PASSKEYS) return { ok: false, reason: 'too_many' };
    const refused = this.#beforeRegistration(response);
    if (refused) return { ok: false, reason: refused };
    let verified;
    try {
      verified = await verifyRegistrationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: this.origin,
        expectedRPID: this.rpId,
        requireUserPresence: true,
        requireUserVerification: true,
        supportedAlgorithmIDs: [...this.algorithms],
      });
    } catch {
      return { ok: false, reason: 'invalid' };
    }
    if (!verified.verified) return { ok: false, reason: 'invalid' };
    const info = verified.registrationInfo;
    // A credential the device finds by itself. A browser that says it made one that is not is refused.
    if (response.clientExtensionResults?.credProps?.rk === false) return { ok: false, reason: 'not_discoverable' };
    const credentialId = info.credential.id;
    if (isoBase64URL.toBuffer(credentialId).length > MAX_CREDENTIAL_ID_BYTES || info.credential.publicKey.length > MAX_PUBLIC_KEY_BYTES) return { ok: false, reason: 'invalid' };
    const key = decodeCredentialPublicKey(info.credential.publicKey);
    const algorithm = key.get(cose.COSEKEYS.alg);
    if (typeof algorithm !== 'number' || !this.algorithms.includes(algorithm)) return { ok: false, reason: 'algorithm' };
    if (algorithm === PASSKEY_ALGORITHMS.RS256 && !rsaKeyFits((key as Map<number, unknown>).get(RSA_MODULUS), (key as Map<number, unknown>).get(RSA_EXPONENT))) return { ok: false, reason: 'key_size' };
    if (!still()) return { ok: false, reason: 'ended' };
    const stored = this.store.insert({
      userId: person,
      credentialId,
      publicKey: info.credential.publicKey,
      algorithm,
      counter: info.credential.counter,
      rpId: this.rpId,
      origin: this.origin,
      name,
      transports: (response.response.transports ?? []).filter((t) => TRANSPORTS.has(t)),
      deviceType: info.credentialDeviceType,
      backedUp: info.credentialBackedUp,
    });
    // A credential that is stored already, for this account or another, is refused like any registration that is not right.
    if (stored === 'taken') return { ok: false, reason: 'invalid' };
    if (stored === 'too_many') return { ok: false, reason: 'too_many' };
    return { ok: true, passkey: stored };
  }

  /**
   * Read before the library checks the response: no attestation with certificates, nothing
   * from a frame of another site, user verification done, a key of the server's list. Each with a
   * reason the page can say; the library checks all of it again with the rest.
   */
  #beforeRegistration(response: RegistrationResponseJSON): PasskeyRefusal | null {
    try {
      const client = decodeClientDataJSON(response.response.clientDataJSON);
      if (client.crossOrigin === true || client.topOrigin !== undefined) return 'invalid';
      const attestation = decodeAttestationObject(isoBase64URL.toBuffer(response.response.attestationObject));
      const fmt = attestation.get('fmt');
      const statement = attestation.get('attStmt');
      if (fmt !== 'none' && !(fmt === 'packed' && statement instanceof Map && !statement.has('x5c'))) return 'attestation';
      const data = parseAuthenticatorData(attestation.get('authData'));
      if (!data.flags.uv) return 'not_verified';
      if (!data.credentialPublicKey) return 'invalid';
      const algorithm = decodeCredentialPublicKey(data.credentialPublicKey).get(cose.COSEKEYS.alg);
      if (typeof algorithm !== 'number' || !this.algorithms.includes(algorithm)) return 'algorithm';
      return null;
    } catch {
      return 'invalid';
    }
  }

  // --- signing in ---------------------------------------------------------------------------------

  /**
   * The options for a sign-in, with the cookie that carries their challenge. A browser whose cookie
   * holds a challenge with more than a minute left gets that one again, so that two tabs of one browser
   * do not end each other's and a page that waits asks again for nothing; otherwise the library
   * makes a new one, which lives five minutes.
   */
  async signInOptions(carried?: string): Promise<{ options: PublicKeyCredentialRequestOptionsJSON; cookie: string; expires: number; remainingMs: number }> {
    const now = this.#now();
    const kept = this.challenges.readSignIn(carried);
    const reuse = kept !== null && kept.expires - now > PASSKEY_CHALLENGE_REUSE_MS;
    const challenge = reuse ? kept.challenge : isoBase64URL.fromBuffer(await generateChallenge());
    // Whole seconds, as the cookie writes its end.
    const expires = reuse ? kept.expires : Math.floor((now + PASSKEY_CHALLENGE_MS) / 1000) * 1000;
    // Discoverable credentials only: no list of credentials, so nothing names an account.
    const options = await generateAuthenticationOptions({
      rpID: this.rpId,
      challenge: isoBase64URL.toBuffer(challenge),
      timeout: expires - now,
      userVerification: 'required',
      allowCredentials: [],
    });
    return { options, cookie: reuse ? carried! : this.challenges.signIn(challenge, expires), expires, remainingMs: expires - now };
  }

  /**
   * Checks a sign-in against the challenge its browser's cookie carries. An answer without a challenge
   * of the hub's own making (a cookie whose mac or end does not hold, or whose challenge signed someone
   * in already) is refused before any check. With one, every way to fail costs one check of a
   * signature, and is said only as `user: null`.
   */
  async signIn(cookie: string | undefined, response: AuthenticationResponseJSON): Promise<SignInResult> {
    const carried = this.challenges.readSignIn(cookie);
    if (!carried) return { user: null, checked: false };
    const stored = this.store.byCredentialId(response.id);
    const owner = stored ? this.#accounts.person(stored.userId) : null;
    const fits = stored !== null && owner !== null && passkeyProblem(stored, this.rpId, this.algorithms) === null;
    let result: Awaited<ReturnType<typeof verifyAuthenticationResponse>> | null = null;
    try {
      const client = decodeClientDataJSON(response.response.clientDataJSON);
      if (client.crossOrigin === true || client.topOrigin !== undefined) throw new Error('a frame of another site');
      result = await verifyAuthenticationResponse({
        response,
        expectedChallenge: carried.challenge,
        expectedOrigin: this.origin,
        expectedRPID: this.rpId,
        // The counter is compared below, after the signature: a counter that went back costs the same check.
        credential: fits && stored ? { id: stored.credentialId, publicKey: stored.publicKey, counter: 0 } : { id: response.id, publicKey: STAND_IN_KEY, counter: 0 },
        requireUserVerification: true,
      });
    } catch {
      result = null;
    }
    // The library answered (verified or not): the signature was looked at.
    const checked = result !== null;
    if (!result?.verified || !fits || !stored || !owner) return { user: null, checked };
    const counter = result.authenticationInfo.newCounter;
    if ((counter > 0 || stored.counter > 0) && counter <= stored.counter) {
      // A copy of the authenticator may be in use: said in the log, never in the answer.
      this.#log(`passkeys.counter-back @${stored.userId} passkey=${stored.id} stored=${stored.counter} sent=${counter}`);
      return { user: null, checked };
    }
    // A user handle, when the answer has one, is the account's own.
    const handle = response.response.userHandle;
    if (handle !== undefined && handle !== null && handle !== '' && handle !== this.store.storedUserHandle(stored.userId)) return { user: null, checked };
    // Suspension ends passkey sign-in, answered as every other failure; the account store is the one
    // place that says an account may not sign in.
    if (this.#accounts.suspended(stored.userId)) return { user: null, checked };
    // A challenge signs in once; of two answers at once, the first (this check and its mark are one step).
    if (!this.challenges.markUsed(carried)) return { user: null, checked };
    this.store.recordUse(stored.id, counter, result.authenticationInfo.credentialBackedUp);
    return { user: owner, checked };
  }
}

/**
 * An RSA key of 2048 to 4096 bits, counted without leading zero bytes (so that a 512-bit modulus
 * padded to 256 bytes does not pass), and an odd public exponent of at least 3.
 */
export function rsaKeyFits(modulus: unknown, exponent: unknown): boolean {
  if (!(modulus instanceof Uint8Array) || !(exponent instanceof Uint8Array)) return false;
  let start = 0;
  while (start < modulus.length && modulus[start] === 0) start++;
  const significant = modulus.length - start;
  if (significant === 0) return false;
  const bits = (significant - 1) * 8 + (32 - Math.clz32(modulus[start]!));
  if (bits < RSA_BITS.min || bits > RSA_BITS.max) return false;
  if (exponent.length === 0 || exponent.length > 8) return false;
  let e = 0n;
  for (const byte of exponent) e = (e << 8n) | BigInt(byte);
  return e >= 3n && e % 2n === 1n;
}
