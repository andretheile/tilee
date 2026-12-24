// Codes that prove an address: challenges, their limits and their times.
//
// A challenge lives in the hub's memory only, and a restart ends every one. It keeps the hash of its
// id (or the session it is tied to), its purpose, the address, an HMAC of the code, the counts and
// the times; never the code. The code is made from the challenge's secret part (the id in the
// browser's cookie, which is 32 bytes from the operating system's random source; for a challenge
// tied to a session, the session's id and a random part kept here) with a key derived from
// {DATA_DIR}/secret, so that sending again sends the same code without the hub keeping it.
//
// Nobody learns from a challenge whether its address has an account. The request that starts one
// does the same for every address: it checks the limits, which count every address, makes the
// challenge and answers. Whether the address has an account is looked up only afterwards, by a timer
// that runs once the answer has gone (`decide`): for `signup`, an address that has one gets "About
// your invitation" instead of a code; for `reset`, an address without one gets no mail, and takes a
// place in the queue as a mail would (mail.ts, a turn). Either way the challenge exists as usual and
// every code is wrong: it has no HMAC, and a code typed for it is compared against a dummy in the
// same time. The log says that a code was asked for, never whether a mail went with it.
//
// The limits: per client address,
// 10 challenges an hour and 30 tries at a live code in 15 minutes; per address (without its `+tag`),
// 5 mails an hour and 10 a day; per invitation, 10 mails a day and 5 different addresses in its life;
// per account, 10 mails a day for its address. Every one counts the same for every address.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AccountStore } from './accounts.ts';
import { addressHash, addressKey, addressRef, limitForm, type Address } from './addresses.ts';
import { FailureLimiter } from './limiter.ts';
import type { MailHub, SendPurpose } from './mail.ts';
import { hashSecret, randomSecret } from './secrets.ts';
import type { Language, Registration } from './shared/types.ts';

export type CodePurpose = 'signup' | 'reset' | 'address';

/** How long a code works. */
export const CODE_TTL_MS = 10 * 60_000;
/** The cookie, and how long a challenge counts as verified after the right code. */
export const CHALLENGE_TTL_MS = 60 * 60_000;
/** A verified challenge for a new password stays usable this long. */
const RESET_VERIFIED_MS = 10 * 60_000;
const MAX_WRONG = 5;
const MAX_SENDS = 3;
export const RESEND_AFTER_MS = 30_000;
export const MAX_CHALLENGES = 10_000;
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** Per client address: challenges per hour, and tries per 15 minutes. */
const CLIENT_CHALLENGES = 10;
const CLIENT_TRIES = 30;
const CLIENT_TRIES_MS = 15 * 60_000;
/** Per address: mails per hour and per 24 hours, counted whether a mail goes out or not. */
const ADDRESS_PER_HOUR = 5;
const ADDRESS_PER_DAY = 10;
/** Per invitation: code mails in 24 hours, and different addresses in its life. */
const INVITATION_PER_DAY = 10;
const INVITATION_ADDRESSES = 5;
/** Per account: code mails in 24 hours for adding or changing its address. */
const ACCOUNT_PER_DAY = 10;
/** Handle checks per challenge and minute. */
const HANDLE_CHECKS_PER_MINUTE = 60;

export interface Challenge {
  /** The hash of the challenge's id, or `session:` and the hash of the session it is tied to. */
  readonly key: string;
  readonly purpose: CodePurpose;
  readonly address: Address;
  /** The language of the page that asked for it: its mails are in it. */
  readonly language: Language;
  /** `signup`: the invitation's code, used when the account is made. */
  readonly invite: string | null;
  /** `signup`: the invitation's id, by which withdrawing it ends this challenge. */
  readonly inviteId: string | null;
  /**
   * `address`: the person who asked, signed in. `reset`: the account the address belongs to, once
   * that was looked up, or null when it belongs to none.
   */
  person: string | null;
  /** Kept for a challenge tied to a session: with the session's id it makes the code. */
  readonly nonce: string | null;
  /** The HMAC of the code; null when every code is wrong (no code was made, or it ran out). */
  codeMac: Buffer | null;
  /** Whether the address was looked up and the first mail queued (after the answer). */
  decided: boolean;
  /** `signup`: whether the address belongs to an account (so the mail said so instead of a code). */
  taken: boolean;
  /** `signup`: the account it belongs to is suspended: no mail at all, a turn. */
  silent?: boolean;
  readonly createdAt: number;
  readonly expiresAt: number;
  sends: number;
  lastSendAt: number;
  wrong: number;
  state: 'sent' | 'verified' | 'ended';
  /** Why the code ended: its 10 minutes, or 5 wrong tries. */
  endedBy: 'time' | 'tries' | null;
  verifiedAt: number | null;
  /** When the challenge is forgotten: 60 minutes after it began, or after it was verified (10 for a reset). */
  until: number;
  readonly ref: string;
  /** What the limits per address count it under: an HMAC of its form without the `+tag`. */
  readonly limitHash: string;
  /** When its handle checks of the last minute were made. */
  handleChecks: number[];
}

/** What `GET /api/codes/current` shows of a challenge. */
interface ChallengeView {
  purpose: CodePurpose;
  address: string;
  state: 'sent' | 'verified';
  expiresAt: string;
  resendAt: string | null;
  sendsLeft: number;
  handle: string | null;
}

/** Which limit refused a code mail: the address's, the invitation's or the account's. */
export type CodeLimit = 'address' | 'invitation' | 'account';
type StartRefusal = { reason: 'too_many_attempts'; retryAfterMs: number } | { reason: 'too_many_codes'; limit: CodeLimit } | { reason: 'mail_unavailable' } | { reason: 'busy' };
export type ResendResult =
  | { ok: true }
  | { ok: false; reason: 'already_verified' | 'code_expired' | 'mail_unavailable' | 'invalid_invite' | 'registration_closed' }
  | { ok: false; reason: 'too_soon'; retryAfterMs: number }
  | { ok: false; reason: 'too_many_codes'; limit: CodeLimit | 'sends' };
export type VerifyResult =
  | { ok: true }
  | { ok: false; reason: 'too_many_attempts'; retryAfterMs: number }
  | { ok: false; reason: 'already_verified' }
  | { ok: false; reason: 'code_expired'; endedBy: 'time' | 'tries' }
  | { ok: false; reason: 'wrong_code'; triesLeft: number };

interface CodeHubOptions {
  /** {DATA_DIR}/secret: the keys of the codes and of the references are derived from it. */
  secret: Buffer;
  accounts: AccountStore;
  mail: MailHub;
  log: (line: string) => void;
  /** REGISTRATION, which sending a registration's code again checks as asking for it did. */
  registration?: () => Registration;
  now?: () => number;
  /** Runs the lookup after the answer (tests may run it at once). */
  later?: (task: () => void) => void;
}

/** 8 digits, spaces and `-` taken out of what was typed; anything else stays and is simply wrong. */
function normalizeCode(typed: string): string {
  return typed.replace(/[\s-]/g, '');
}

/**
 * What MAIL_PER_HOUR counts a send as: a new password has at most half of the hour, and so do open
 * sign-ups together.
 */
const sendPurpose = (purpose: CodePurpose, open = false): SendPurpose => (purpose === 'reset' ? 'reset' : open ? 'open' : 'other');

/** An open sign-up's challenge: for `signup`, without an invitation. */
const isOpen = (challenge: Pick<Challenge, 'purpose' | 'invite'>): boolean => challenge.purpose === 'signup' && challenge.invite === null;

export class CodeHub {
  readonly #options: CodeHubOptions;
  readonly #now: () => number;
  readonly #later: (task: () => void) => void;
  readonly #codeKey: Buffer;
  readonly #macKey: Buffer;
  readonly #refKey: Buffer;
  /** A dummy HMAC to compare against when a challenge has none. */
  readonly #dummy: Buffer;
  readonly #challenges = new Map<string, Challenge>();
  readonly #clientChallenges: FailureLimiter;
  readonly #clientTries: FailureLimiter;
  readonly #addressHour: FailureLimiter;
  readonly #addressDay: FailureLimiter;
  readonly #invitationDay: FailureLimiter;
  readonly #accountDay: FailureLimiter;
  /** Per invitation (the hash of its code): the addresses (their limit hashes) it sent codes to. */
  readonly #invitationAddresses = new Map<string, Set<string>>();
  #prunedAt = 0;
  /** When the day's limit of open sign-ups was last logged: at most once an hour. */
  #dayLimitLoggedAt = -Infinity;
  #closed = false;
  readonly #timers = new Set<NodeJS.Timeout>();

  constructor(options: CodeHubOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#later =
      options.later ??
      ((task) => {
        const timer = setTimeout(() => {
          this.#timers.delete(timer);
          task();
        }, 0);
        this.#timers.add(timer);
      });
    this.#codeKey = createHmac('sha256', options.secret).update('address codes v1').digest();
    this.#macKey = createHmac('sha256', options.secret).update('address code checks v1').digest();
    this.#refKey = addressKey(options.secret);
    this.#dummy = createHmac('sha256', this.#macKey).update(randomBytes(16)).digest();
    // Bounded by refusing, never by forgetting (limiter.ts): someone with many addresses could
    // otherwise wipe the count of an address and send it more mails than the limit.
    this.#clientChallenges = new FailureLimiter(CLIENT_CHALLENGES, HOUR_MS, this.#now, 10_000);
    this.#clientTries = new FailureLimiter(CLIENT_TRIES, CLIENT_TRIES_MS, this.#now, 10_000);
    this.#addressHour = new FailureLimiter(ADDRESS_PER_HOUR, HOUR_MS, this.#now, 50_000);
    this.#addressDay = new FailureLimiter(ADDRESS_PER_DAY, DAY_MS, this.#now, 50_000);
    this.#invitationDay = new FailureLimiter(INVITATION_PER_DAY, DAY_MS, this.#now, 10_000);
    this.#accountDay = new FailureLimiter(ACCOUNT_PER_DAY, DAY_MS, this.#now, 10_000);
  }

  /** The reference a log line names an address by. */
  ref(address: Address): string {
    return addressRef(this.#refKey, address);
  }

  /** How many challenges are held now (for tests). */
  get size(): number {
    this.#prune(true);
    return this.#challenges.size;
  }

  #limitHash(address: Address): string {
    return addressHash(this.#refKey, limitForm(address));
  }

  /**
   * Whether one more code mail may go to `limitHash` for `invite` or `person`; null when it may.
   * `client` asks for a new challenge: a mail address not counted yet counts toward the share of its
   * networks (limiter.ts), so that made-up mail addresses cannot fill the tables.
   */
  #mailLimit(limitHash: string, owner: { invite?: string | null; person?: string | null }, client?: string): CodeLimit | null {
    if (this.#addressHour.blocked(limitHash, client) || this.#addressDay.blocked(limitHash, client)) return 'address';
    if (owner.invite) {
      const key = hashSecret(owner.invite);
      if (this.#invitationDay.blocked(key)) return 'invitation';
      const seen = this.#invitationAddresses.get(key);
      if (seen && !seen.has(limitHash) && seen.size >= INVITATION_ADDRESSES) return 'invitation';
    }
    if (owner.person && this.#accountDay.blocked(owner.person)) return 'account';
    return null;
  }

  /**
   * Why a new challenge for `address` from `client` cannot start now, or null. The same for every
   * address: nothing here looks at accounts.
   */
  startRefusal(client: string, address: Address, purpose: CodePurpose, owner: { invite?: string | null; person?: string | null; open?: boolean } = {}): StartRefusal | null {
    if (this.#clientChallenges.blocked(client)) return { reason: 'too_many_attempts', retryAfterMs: this.#clientChallenges.retryAfterMs(client) };
    const limit = this.#mailLimit(this.#limitHash(address), owner, client);
    if (limit) return { reason: 'too_many_codes', limit };
    if (!this.#options.mail.available(sendPurpose(purpose, owner.open))) return { reason: 'mail_unavailable' };
    this.#prune(true);
    if (this.#challenges.size >= MAX_CHALLENGES) return { reason: 'busy' };
    return null;
  }

  /**
   * What the open sign-ups of the last day (kept in the database) hold
   * against one more from `client` to `address`, or null. Counted by HMACs only, never an address.
   */
  openSignupRefusal(client: string, address: Address, limits: { perDay: number; perClient: number; againAfterMs: number }): { limit: 'day' | 'client' | 'address'; retryAfterMs: number } | null {
    const refused = this.#options.accounts.openSignupRefusal(addressHash(this.#refKey, `client\n${client}`), this.#limitHash(address), limits, this.#now());
    // The day's limit closes open sign-up for everyone;
    // the operator sees it in the log, once an hour while it holds.
    if (refused?.limit === 'day' && this.#now() - this.#dayLimitLoggedAt >= 60 * 60_000) {
      this.#dayLimitLoggedAt = this.#now();
      this.#options.log(`codes.signups-full MAX_SIGNUPS_PER_DAY=${limits.perDay} reached: open sign-up is refused for everyone for ${Math.ceil(refused.retryAfterMs / 60_000)} minutes`);
    }
    return refused;
  }

  /** Counts one open sign-up's code request. */
  countOpenSignup(client: string, address: Address): void {
    this.#options.accounts.countOpenSignup(addressHash(this.#refKey, `client\n${client}`), this.#limitHash(address), this.#now());
  }

  /**
   * Starts a challenge tied to a browser (`signup`, `reset`); the caller has checked startRefusal and
   * ended the browser's earlier one. Returns its id, for the cookie.
   */
  startBrowser(options: { purpose: 'signup' | 'reset'; address: Address; language: Language; invite: string | null; client: string }): { id: string; challenge: Challenge } {
    const id = randomSecret();
    const inviteId = options.invite ? (this.#options.accounts.invite(options.invite)?.id ?? null) : null;
    const challenge = this.#start(hashSecret(id), { ...options, inviteId, person: null, nonce: null });
    this.#later(() => this.decide(challenge, id));
    return { id, challenge };
  }

  /** Starts a challenge tied to a session (`address`), ending the session's earlier one. */
  startSession(options: { sessionId: string; person: string; address: Address; language: Language; client: string }): Challenge {
    const key = sessionKey(hashSecret(options.sessionId));
    this.#challenges.delete(key);
    const nonce = randomSecret();
    const challenge = this.#start(key, { purpose: 'address', address: options.address, language: options.language, invite: null, inviteId: null, person: options.person, nonce, client: options.client });
    this.#later(() => this.decide(challenge, sessionSecret(options.sessionId, nonce)));
    return challenge;
  }

  #start(
    key: string,
    options: { purpose: CodePurpose; address: Address; language: Language; invite: string | null; inviteId: string | null; person: string | null; nonce: string | null; client: string },
  ): Challenge {
    const now = this.#now();
    this.#clientChallenges.fail(options.client);
    const challenge: Challenge = {
      key,
      purpose: options.purpose,
      address: options.address,
      language: options.language,
      invite: options.invite,
      inviteId: options.inviteId,
      person: options.person,
      nonce: options.nonce,
      codeMac: null,
      decided: false,
      taken: false,
      createdAt: now,
      expiresAt: now + CODE_TTL_MS,
      sends: 1,
      lastSendAt: now,
      wrong: 0,
      state: 'sent',
      endedBy: null,
      verifiedAt: null,
      until: now + CHALLENGE_TTL_MS,
      ref: addressRef(this.#refKey, options.address),
      limitHash: this.#limitHash(options.address),
      handleChecks: [],
    };
    this.#countSend(challenge, options.client);
    this.#challenges.set(key, challenge);
    return challenge;
  }

  /**
   * One send of a code mail asked for: counted for the address, the invitation or the account, and
   * toward MAIL_PER_HOUR, mail or no mail.
   */
  #countSend(challenge: Challenge, client?: string): void {
    this.#addressHour.fail(challenge.limitHash, client);
    this.#addressDay.fail(challenge.limitHash, client);
    if (challenge.invite) {
      const key = hashSecret(challenge.invite);
      this.#invitationDay.fail(key);
      const seen = this.#invitationAddresses.get(key) ?? new Set<string>();
      seen.add(challenge.limitHash);
      this.#invitationAddresses.set(key, seen);
    }
    if (challenge.purpose === 'address' && challenge.person) this.#accountDay.fail(challenge.person);
    this.#options.mail.count(sendPurpose(challenge.purpose, isOpen(challenge)));
  }

  /**
   * Looks the address up and queues the first mail, or for a new password to an address without an
   * account its turn (after the answer has gone; at the latest when a code is typed). `secret` is the
   * challenge's secret part: the id from the cookie, or the session's id with the nonce.
   */
  decide(challenge: Challenge, secret: string): void {
    if (this.#closed || challenge.decided || this.#challenges.get(challenge.key) !== challenge) return;
    challenge.decided = true;
    const { accounts } = this.#options;
    const found = challenge.purpose === 'address' ? null : accounts.userByAddress(challenge.address.lookup);
    // A suspended account's address gets no mail; for a new password it
    // is as if it had no account, and a sign-up with it is told nothing (it takes a
    // place in the queue as a mail would).
    const silent = found !== null && accounts.suspended(found);
    const owner = silent ? null : found;
    if (challenge.purpose === 'signup' && found) {
      // The address has a board: it is told so, and no code is made.
      challenge.taken = true;
      challenge.silent = silent;
    } else if (challenge.purpose === 'reset' && !owner) {
      // No board has this address: no mail goes out, and every code is wrong.
    } else {
      if (challenge.purpose === 'reset') challenge.person = owner;
      challenge.codeMac = this.#mac(this.#code(secret));
    }
    this.#queue(challenge, secret);
    this.#options.log(`codes.started ${challenge.purpose} ref=${challenge.ref}`);
  }

  /** The challenge's mail: its code, the notice instead of one, or a turn without a mail. */
  #queue(challenge: Challenge, secret: string): void {
    const { mail } = this.#options;
    if (challenge.taken && challenge.silent) mail.queueTurn(challenge.address);
    else if (challenge.taken) mail.queueInstead(challenge.address, challenge.language, challenge.invite === null);
    else if (challenge.codeMac) mail.queueCode(challenge.address, challenge.language, challenge.purpose, this.#code(secret));
    else mail.queueTurn(challenge.address);
  }

  /** The code of a challenge's secret part: 8 digits. */
  #code(secret: string): string {
    const digest = createHmac('sha256', this.#codeKey).update(`code\n${secret}`).digest();
    return (digest.readBigUInt64BE(0) % 100_000_000n).toString().padStart(8, '0');
  }

  #mac(code: string): Buffer {
    return createHmac('sha256', this.#macKey).update(code).digest();
  }

  /** The challenge of a browser's cookie, or null. */
  byBrowser(id: string | undefined): Challenge | null {
    if (!id || id.length > 128) return null;
    return this.#live(hashSecret(id));
  }

  /** The challenge tied to a session, or null. */
  bySession(sessionId: string): Challenge | null {
    return this.#live(sessionKey(hashSecret(sessionId)));
  }

  #live(key: string): Challenge | null {
    this.#prune(false);
    const challenge = this.#challenges.get(key);
    if (!challenge) return null;
    if (this.#now() >= challenge.until) {
      this.#challenges.delete(key);
      return null;
    }
    this.#expire(challenge);
    return challenge;
  }

  /** A code that is 10 minutes old is gone. */
  #expire(challenge: Challenge): void {
    if (challenge.state === 'sent' && this.#now() >= challenge.expiresAt) this.#endCode(challenge, 'time');
  }

  #endCode(challenge: Challenge, by: 'time' | 'tries'): void {
    challenge.state = 'ended';
    challenge.endedBy = by;
    challenge.codeMac = null;
    this.#options.log(`codes.expired ${challenge.purpose} ref=${challenge.ref} by=${by}`);
  }

  view(challenge: Challenge): ChallengeView {
    // An open sign-up's code is not sent again (no second mail within 10 minutes).
    const sendsLeft = isOpen(challenge) ? 0 : Math.max(0, MAX_SENDS - challenge.sends);
    let handle: string | null = null;
    if (challenge.state === 'verified') {
      handle = challenge.purpose === 'signup' ? (challenge.invite ? (this.#options.accounts.invite(challenge.invite)?.handle ?? null) : null) : challenge.person && (this.#options.accounts.user(challenge.person)?.handle ?? null);
    }
    return {
      purpose: challenge.purpose,
      address: challenge.address.display,
      state: challenge.state === 'verified' ? 'verified' : 'sent',
      expiresAt: new Date(challenge.expiresAt).toISOString(),
      resendAt: challenge.state === 'sent' && sendsLeft > 0 ? new Date(challenge.lastSendAt + RESEND_AFTER_MS).toISOString() : null,
      sendsLeft,
      handle,
    };
  }

  /**
   * Sends the same mail again (at most 3 sends, at least 30 seconds apart), counted as every send is.
   * A registration's code is sent again only while its invitation is open and REGISTRATION allows it.
   */
  resend(challenge: Challenge, secret: string): ResendResult {
    if (challenge.state === 'verified') return { ok: false, reason: 'already_verified' };
    if (challenge.state === 'ended') return { ok: false, reason: 'code_expired' };
    if (challenge.purpose === 'signup') {
      const reg = this.#options.registration?.();
      if (reg === 'closed') return { ok: false, reason: 'registration_closed' };
      if (challenge.invite) {
        if (!this.#options.accounts.invite(challenge.invite)) return { ok: false, reason: 'invalid_invite' };
      } else if (reg !== 'open') {
        return { ok: false, reason: 'registration_closed' };
      }
    }
    if (challenge.sends >= MAX_SENDS || isOpen(challenge)) return { ok: false, reason: 'too_many_codes', limit: 'sends' };
    const wait = challenge.lastSendAt + RESEND_AFTER_MS - this.#now();
    if (wait > 0) return { ok: false, reason: 'too_soon', retryAfterMs: wait };
    const limit = this.#mailLimit(challenge.limitHash, { invite: challenge.invite, person: challenge.purpose === 'address' ? challenge.person : null });
    if (limit) return { ok: false, reason: 'too_many_codes', limit };
    if (!this.#options.mail.available(sendPurpose(challenge.purpose, isOpen(challenge)))) return { ok: false, reason: 'mail_unavailable' };
    this.decide(challenge, secret);
    challenge.sends += 1;
    challenge.lastSendAt = this.#now();
    this.#countSend(challenge);
    // The same mail as the first: the same code, the same notice instead of one, or the same turn.
    this.#queue(challenge, secret);
    this.#options.log(`codes.resent ${challenge.purpose} ref=${challenge.ref}`);
    return { ok: true };
  }

  /**
   * Checks a typed code, in the same time whether the challenge has a code or not. A try is counted
   * against the client address only when it reaches a code that is still alive. 5 wrong tries end
   * the code; the right one makes the challenge verified for 60 minutes (10 for a new password).
   */
  verify(challenge: Challenge, typed: string, client: string, secret: string): VerifyResult {
    if (challenge.state === 'verified') return { ok: false, reason: 'already_verified' };
    if (challenge.state === 'ended') return { ok: false, reason: 'code_expired', endedBy: challenge.endedBy ?? 'time' };
    if (this.#clientTries.blocked(client)) return { ok: false, reason: 'too_many_attempts', retryAfterMs: this.#clientTries.retryAfterMs(client) };
    this.#clientTries.fail(client);
    this.decide(challenge, secret);
    const mac = this.#mac(normalizeCode(typed).slice(0, 64));
    const expected = challenge.codeMac ?? this.#dummy;
    const right = timingSafeEqual(mac, expected) && challenge.codeMac !== null;
    if (right) {
      const now = this.#now();
      challenge.state = 'verified';
      challenge.verifiedAt = now;
      challenge.codeMac = null;
      challenge.until = now + (challenge.purpose === 'reset' ? RESET_VERIFIED_MS : CHALLENGE_TTL_MS);
      this.#options.log(`codes.verified ${challenge.purpose} ref=${challenge.ref}`);
      return { ok: true };
    }
    challenge.wrong += 1;
    const triesLeft = Math.max(0, MAX_WRONG - challenge.wrong);
    this.#options.log(`codes.wrong ${challenge.purpose} ref=${challenge.ref} left=${triesLeft}`);
    if (triesLeft === 0) this.#endCode(challenge, 'tries');
    return { ok: false, reason: 'wrong_code', triesLeft };
  }

  /** How long the verified challenge stays usable from now, for its cookie. */
  verifiedFor(challenge: Challenge): number {
    return Math.max(0, challenge.until - this.#now());
  }

  /** Whether a handle check may go now (60 a minute per challenge); counts it. */
  takeHandleCheck(challenge: Challenge): boolean {
    const cutoff = this.#now() - 60_000;
    challenge.handleChecks = challenge.handleChecks.filter((at) => at > cutoff);
    if (challenge.handleChecks.length >= HANDLE_CHECKS_PER_MINUTE) return false;
    challenge.handleChecks.push(this.#now());
    return true;
  }

  /** Withdrawing an invitation ends its challenges. */
  endInvitation(inviteId: string): number {
    let ended = 0;
    for (const [key, challenge] of this.#challenges) {
      if (challenge.inviteId === inviteId) {
        this.#challenges.delete(key);
        ended += 1;
      }
    }
    return ended;
  }

  /**
   * A deleted person's challenges end (a new address it was proving, a
   * new password it asked for), and its day's count is forgotten.
   */
  forgetPerson(person: string): number {
    let ended = 0;
    for (const [key, challenge] of this.#challenges) {
      if (challenge.person === person) {
        this.#challenges.delete(key);
        ended += 1;
      }
    }
    this.#accountDay.clear(person);
    return ended;
  }

  /** The hub stops: nothing is looked up or sent any more, and every challenge ends. */
  close(): void {
    this.#closed = true;
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers.clear();
    this.#challenges.clear();
  }

  /** Ends a challenge: it is forgotten at once. */
  end(challenge: Challenge): void {
    if (this.#challenges.get(challenge.key) === challenge) this.#challenges.delete(challenge.key);
  }

  /** Forgets the challenges whose hour is over: at most once a second unless `now`. */
  #prune(force: boolean): void {
    const now = this.#now();
    if (!force && now - this.#prunedAt < 1000) return;
    this.#prunedAt = now;
    for (const [key, challenge] of this.#challenges) if (now >= challenge.until) this.#challenges.delete(key);
  }
}

function sessionKey(sessionHash: string): string {
  return `session:${sessionHash}`;
}

/** The secret part of a challenge tied to a session: the session's id and the challenge's nonce. */
export function sessionSecret(sessionId: string, nonce: string): string {
  return `${nonce}\n${sessionId}`;
}
