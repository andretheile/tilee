// Limits kept in memory: failures and requests per key in a sliding window, and how many password
// checks run at once.
//
// A key holds at most its limit of times (a refused attempt is not added), and a table holds at
// most `maxKeys` keys. What a full table does is chosen per table, by what it guards:
//
// - `refuse` (the tables that guard sign-in): a key's count is never dropped while any of it is
//   inside its window. A table that forgot the keys that failed longest ago once it held 10,000 would
//   let whoever made 10,000 keys of their own wipe someone's count and guess passwords without a
//   limit. While all keys are still inside their window, a key that is not in the table yet counts
//   as blocked, until the oldest one leaves its window.
//   So that one visitor cannot fill such a table and so keep everyone else out, no network takes
//   more than its share of it: a new key made from a client address (the key itself, or the
//   address passed as `from` when the key names more, such as a login and its address) is refused
//   while the address's /48 (an IPv4 /24) holds 1/64 of the table's keys, or its /32 (an IPv4 /16)
//   holds 1/16 (proxies.ts, addressNetworks). An IPv6 /48 is handed out freely and holds 65,536
//   /64s; with the shares, filling a table takes addresses in at least 16 such /32s or /16s at
//   once. The shares only refuse more, never count less, so they make no guessing cheaper.
// - `forget` (the public paths and push addresses, which guard no password):
//   a new key pushes out the key whose last request is the oldest, so that a full table never
//   refuses a visitor it has not seen. Someone with 10,000 addresses can so wipe the count of
//   another visitor, who then gets more requests than the limit; nobody gets fewer.
//
// Keys are kept in the order of their last failure, so the ones that left their window, and the
// oldest one, are always at the front and are dropped there, without a walk through the whole table.

import { addressNetworks } from './proxies.ts';

/** What a table does when it holds `maxKeys` keys that are all inside their window. */
type WhenFull = 'refuse' | 'forget';

const MAX_KEYS = 10_000;
/** The share of a refusing table's keys that one network may hold: the narrow one's, then the wide one's. */
const NETWORK_SHARES = [1 / 64, 1 / 16] as const;

export class FailureLimiter {
  readonly #failures = new Map<string, number[]>();
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #now: () => number;
  readonly #maxKeys: number;
  readonly #whenFull: WhenFull;
  /** In a table that refuses: the networks of the address each key was made from, and how many keys each network holds. */
  readonly #networksOf = new Map<string, readonly string[]>();
  readonly #held = new Map<string, number>();

  constructor(limit = 5, windowMs = 15 * 60 * 1000, now: () => number = Date.now, maxKeys = MAX_KEYS, whenFull: WhenFull = 'refuse') {
    this.#limit = limit;
    this.#windowMs = windowMs;
    this.#now = now;
    this.#maxKeys = maxKeys;
    this.#whenFull = whenFull;
  }

  /**
   * At the limit, or, for a table that refuses, not counted yet while it is full of keys inside
   * their window or while a network of `from` (the client address that would make the key) holds its
   * share of them.
   */
  blocked(key: string, from = key): boolean {
    const list = this.#recent(key);
    if (list) return list.length >= this.#limit;
    if (this.#whenFull === 'forget') return false;
    this.#prune();
    return this.#failures.size >= this.#maxKeys || this.#crowded(from);
  }

  /**
   * How long until `key` may try again: until its oldest failure, or the table's oldest key, leaves
   * the window; a whole window when a network of `from` holds its share.
   */
  retryAfterMs(key: string, from = key): number {
    const list = this.#recent(key);
    if (!list && this.#whenFull === 'refuse' && this.#failures.size < this.#maxKeys && this.#crowded(from)) return this.#windowMs;
    const oldest = list && list.length >= this.#limit ? list[0] : this.#failures.values().next().value?.at(-1);
    return oldest === undefined ? 0 : Math.max(0, oldest + this.#windowMs - this.#now());
  }

  /** Counts a failure of `key`; a new key in a table that refuses counts under the networks of `from`. */
  fail(key: string, from = key): void {
    const list = this.#recent(key) ?? [];
    if (list.length === 0 && this.#failures.size >= this.#maxKeys) {
      this.#prune();
      // Only a table that forgets gets here with a new key while full: the oldest one makes room.
      if (this.#failures.size >= this.#maxKeys) {
        const oldest = this.#failures.keys().next().value;
        if (oldest !== undefined) this.#drop(oldest);
      }
    }
    if (list.length === 0 && this.#whenFull === 'refuse') {
      const networks = addressNetworks(from);
      if (networks) {
        this.#networksOf.set(key, networks);
        for (const network of networks) this.#held.set(network, (this.#held.get(network) ?? 0) + 1);
      }
    }
    list.push(this.#now());
    // To the end: the table stays in the order of the last failure.
    this.#failures.delete(key);
    this.#failures.set(key, list);
  }

  clear(key: string): void {
    this.#drop(key);
  }

  /** Whether it holds anything of `key` (for tests). */
  has(key: string): boolean {
    return this.#failures.has(key);
  }

  /** Takes back the newest failure of `key`. */
  unfail(key: string): void {
    const list = this.#failures.get(key);
    list?.pop();
    if (list?.length === 0) this.#drop(key);
  }

  /** How many keys it holds (for tests). */
  get size(): number {
    return this.#failures.size;
  }

  /** Drops the keys whose last failure left the window; they are at the front. */
  #prune(): void {
    const cutoff = this.#now() - this.#windowMs;
    for (const [key, list] of this.#failures) {
      if ((list.at(-1) ?? 0) > cutoff) break;
      this.#drop(key);
    }
  }

  /** Forgets `key`, and takes it off the count of the networks it was made from. */
  #drop(key: string): void {
    this.#failures.delete(key);
    const networks = this.#networksOf.get(key);
    if (!networks) return;
    this.#networksOf.delete(key);
    for (const network of networks) {
      const left = (this.#held.get(network) ?? 1) - 1;
      if (left > 0) this.#held.set(network, left);
      else this.#held.delete(network);
    }
  }

  /** Whether a network of the address `from` holds its share of the table's keys. */
  #crowded(from: string): boolean {
    const networks = addressNetworks(from);
    if (!networks) return false;
    return networks.some((network, i) => (this.#held.get(network) ?? 0) >= Math.max(1, Math.floor(this.#maxKeys * (NETWORK_SHARES[i] ?? 1))));
  }

  /** The key's failures inside the window, or null when it has none. */
  #recent(key: string): number[] | null {
    const all = this.#failures.get(key);
    if (!all) return null;
    const cutoff = this.#now() - this.#windowMs;
    if ((all[0] ?? 0) > cutoff) return all;
    const list = all.filter((t) => t > cutoff);
    if (list.length === 0) {
      this.#drop(key);
      return null;
    }
    // Same place in the table: its last failure is the same.
    this.#failures.set(key, list);
    return list;
  }
}

/**
 * Requests per key in a sliding window (120 requests per minute per client address on the public
 * paths; 30 sign-in attempts in 15 minutes per client address).
 * `take` says whether a request may go ahead and counts it if so. Refused requests are not counted,
 * so memory per key stays at `limit` entries however hard a client hammers, and no window ever
 * holds more than `limit` allowed requests.
 */
export class RateLimiter {
  readonly #limiter: FailureLimiter;

  constructor(limit: number, windowMs: number, now: () => number = Date.now, maxKeys = MAX_KEYS, whenFull: WhenFull = 'refuse') {
    this.#limiter = new FailureLimiter(limit, windowMs, now, maxKeys, whenFull);
  }

  take(key: string): boolean {
    if (this.#limiter.blocked(key)) return false;
    this.#limiter.fail(key);
    return true;
  }

  /** Whether `take` would let a request go ahead now, without counting it. */
  allows(key: string): boolean {
    return !this.#limiter.blocked(key);
  }

  retryAfterMs(key: string): number {
    return this.#limiter.retryAfterMs(key);
  }

  /** Forgets what it counted of `key` (the limits that name a deleted account). */
  forget(key: string): void {
    this.#limiter.clear(key);
  }

  /** Gives back the newest request of `key`, which the hub refused after all (a download it had no room to send). */
  giveBack(key: string): void {
    this.#limiter.unfail(key);
  }

  /** Whether it holds anything of `key` (for tests). */
  holds(key: string): boolean {
    return this.#limiter.has(key);
  }
}

/**
 * How many of something are open per key now: the streams of a public link or of a page per client
 * address, so that one client cannot take all of them. A key goes once
 * nothing of it is open.
 */
export class OpenCounts {
  readonly #open = new Map<string, number>();

  count(key: string): number {
    return this.#open.get(key) ?? 0;
  }

  /** One more open under `key`; returns how to count it closed again (once). */
  open(key: string): () => void {
    this.#open.set(key, this.count(key) + 1);
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      const left = this.count(key) - 1;
      if (left > 0) this.#open.set(key, left);
      else this.#open.delete(key);
    };
  }
}

/**
 * At most `max` tasks at once (at most 2 password checks in the whole hub).
 * A task beyond that is not queued: `run` answers `busy` at once, so a flood of sign-ins cannot fill
 * the thread pool that the file system shares with scrypt, and costs no more than a refusal.
 */
export class ConcurrencyLimit {
  readonly max: number;
  #running = 0;

  constructor(max: number) {
    this.max = max;
  }

  get running(): number {
    return this.#running;
  }

  async run<T>(task: () => Promise<T>): Promise<{ busy: false; value: T } | { busy: true }> {
    if (this.#running >= this.max) return { busy: true };
    this.#running++;
    try {
      return { busy: false, value: await task() };
    } finally {
      this.#running--;
    }
  }
}
