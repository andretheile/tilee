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
// - `forget` (the public paths and push addresses, which guard no password):
//   a new key pushes out the key whose last request is the oldest, so that a full table never
//   refuses a visitor it has not seen. Someone with 10,000 addresses can so wipe the count of
//   another visitor, who then gets more requests than the limit; nobody gets fewer.
//
// Keys are kept in the order of their last failure, so the ones that left their window, and the
// oldest one, are always at the front and are dropped there, without a walk through the whole table.

/** What a table does when it holds `maxKeys` keys that are all inside their window. */
type WhenFull = 'refuse' | 'forget';

const MAX_KEYS = 10_000;

export class FailureLimiter {
  readonly #failures = new Map<string, number[]>();
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #now: () => number;
  readonly #maxKeys: number;
  readonly #whenFull: WhenFull;

  constructor(limit = 5, windowMs = 15 * 60 * 1000, now: () => number = Date.now, maxKeys = MAX_KEYS, whenFull: WhenFull = 'refuse') {
    this.#limit = limit;
    this.#windowMs = windowMs;
    this.#now = now;
    this.#maxKeys = maxKeys;
    this.#whenFull = whenFull;
  }

  /** At the limit, or, for a table that refuses, not counted yet while it is full of keys inside their window. */
  blocked(key: string): boolean {
    const list = this.#recent(key);
    if (list) return list.length >= this.#limit;
    if (this.#whenFull === 'forget') return false;
    this.#prune();
    return this.#failures.size >= this.#maxKeys;
  }

  /** How long until `key` may try again: until its oldest failure, or the table's oldest key, leaves the window. */
  retryAfterMs(key: string): number {
    const list = this.#recent(key);
    const oldest = list && list.length >= this.#limit ? list[0] : this.#failures.values().next().value?.at(-1);
    return oldest === undefined ? 0 : Math.max(0, oldest + this.#windowMs - this.#now());
  }

  fail(key: string): void {
    const list = this.#recent(key) ?? [];
    if (list.length === 0 && this.#failures.size >= this.#maxKeys) {
      this.#prune();
      // Only a table that forgets gets here with a new key while full: the oldest one makes room.
      if (this.#failures.size >= this.#maxKeys) {
        const oldest = this.#failures.keys().next().value;
        if (oldest !== undefined) this.#failures.delete(oldest);
      }
    }
    list.push(this.#now());
    // To the end: the table stays in the order of the last failure.
    this.#failures.delete(key);
    this.#failures.set(key, list);
  }

  clear(key: string): void {
    this.#failures.delete(key);
  }

  /** Whether it holds anything of `key` (for tests). */
  has(key: string): boolean {
    return this.#failures.has(key);
  }

  /** Takes back the newest failure of `key`. */
  unfail(key: string): void {
    const list = this.#failures.get(key);
    list?.pop();
    if (list?.length === 0) this.#failures.delete(key);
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
      this.#failures.delete(key);
    }
  }

  /** The key's failures inside the window, or null when it has none. */
  #recent(key: string): number[] | null {
    const all = this.#failures.get(key);
    if (!all) return null;
    const cutoff = this.#now() - this.#windowMs;
    if ((all[0] ?? 0) > cutoff) return all;
    const list = all.filter((t) => t > cutoff);
    if (list.length === 0) {
      this.#failures.delete(key);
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
