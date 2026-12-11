// What the hub's processes share, as four kinds, each an interface with
// two implementations: in memory (memory.ts: one process, as the hub is today, with no server) and on
// the Redis server (redis.ts). The rest of the hub uses only these interfaces, never the client.
//
// - Passed on (`PassOn`): what one process learns and another must tell its streams or its runner.
// - Kept (`Kept`): what every process must see the same, each thing with its end.
// - One process only (`Duties`): what must happen once; one process holds it, and another takes it
//   over when the holder goes.
// - Each process's own, told to drop it (`DropNotices`): a process that changes what others keep a
//   copy of tells them to forget it.
//
// Keys, channels, kinds and names are the caller's words; each implementation puts them under the
// hub's prefix, apart for each kind. Every value is a string (JSON for anything else).

/** An error of the shared state that the caller answers as 503 `busy`: the server is away. */
export class SharedUnavailable extends Error {
  /** The step may have been carried out before the server went (a write sent, its answer lost). */
  readonly maybeDone: boolean;
  readonly reason: string;
  constructor(reason: string, maybeDone: boolean) {
    super(`shared state unavailable: ${reason}`);
    this.reason = reason;
    this.maybeDone = maybeDone;
  }
}

export interface Subscription {
  /** Resolves once messages arrive (on the server: once it has the subscription). */
  readonly ready: Promise<void>;
  close(): void;
}

export interface PassOnListener {
  message(text: string): void;
  /**
   * Messages may have been missed: the connection to the server was lost and is back, or the
   * subscription was made while it was away. Called once it is listening again, so that what the
   * caller loads now is not older than what it hears next (a page loads again, as after its stream).
   */
  gap?(): void;
}

export interface PassOn {
  /**
   * To every listener of `channel` in every process (this one's included), in the order the
   * server took the messages: one order for every listener, whichever processes published.
   */
  publish(channel: string, message: string): Promise<void>;
  subscribe(channel: string, listener: PassOnListener): Subscription;
}

/** A sliding window of times (the limiters' form, limiter.ts): at most `limit` in `windowMs`. */
export interface Window {
  limit: number;
  windowMs: number;
}

export interface WindowCount {
  /** A time was added. */
  added: boolean;
  /** Times in the window now. */
  count: number;
  /** While the window is full: ms until its oldest time leaves it; 0 otherwise. */
  retryAfterMs: number;
}

export interface Kept {
  /** Keeps `value` under `key` for `ttlMs`. */
  set(key: string, value: string, ttlMs: number): Promise<void>;
  /** The same, only when nothing is kept under `key`: false when something was. */
  add(key: string, value: string, ttlMs: number): Promise<boolean>;
  get(key: string): Promise<string | null>;
  /** Gets and deletes in one step: of several processes taking the same key, exactly one gets it. */
  take(key: string): Promise<string | null>;
  delete(key: string): Promise<boolean>;
  /** A new end, `ttlMs` from now, for what is kept: false when nothing is. */
  touch(key: string, ttlMs: number): Promise<boolean>;
  /** The ms left until it ends, or null when nothing is kept. */
  left(key: string): Promise<number | null>;
  /**
   * A count that ends `ttlMs` after its first step (later steps keep that end): `by` may be negative;
   * a count that comes to 0 or less is gone. Gives the count and the ms left.
   */
  increment(key: string, by: number, ttlMs: number): Promise<{ count: number; leftMs: number }>;
  /**
   * Times in a sliding window, on one clock for all processes (the server's): `take` adds one only
   * while fewer than the limit are in it (a request let through), `add` adds one in any case (a
   * failure counted), `look` only counts.
   */
  times(key: string, window: Window, op: 'take' | 'add' | 'look'): Promise<WindowCount>;
  /** Fields of a small hash, and a new end for the whole hash, `ttlMs` from now. */
  hashSet(key: string, fields: Record<string, string>, ttlMs: number): Promise<void>;
  hashGet(key: string, field: string): Promise<string | null>;
  hashAll(key: string): Promise<Record<string, string>>;
  hashDelete(key: string, field: string): Promise<boolean>;
}

/** Why a lease ended. */
export type LostReason =
  /** Its end passed (on this process's clocks) without a renewal: the server was away, or the process slept through it. */
  | 'expired'
  /** A renewal found the lock not the holder's any more: it ended on the server (it restarted, or the process slept). */
  | 'gone'
  /** The duty was stopped (a clean stop of the process). */
  | 'stopped';

/** The lease is no longer held: whatever the caller was about to do for its duty, it must not do. */
export class LeaseLost extends Error {
  readonly reason: LostReason;
  constructor(name: string, reason: LostReason) {
    super(`the duty ${name} is no longer held (${reason})`);
    this.reason = reason;
  }
}

export interface Lease {
  readonly name: string;
  /** This process's name as holder. */
  readonly owner: string;
  /**
   * The fencing token: greater than every token any holder of this duty got before, in any process,
   * also across a restart of the server. Work whose effect lies elsewhere (the database) carries it,
   * and a write with a token lower than the one already stored there is refused: so a process that
   * slept through its lease's end and wakes in the middle of its work cannot undo its successor's.
   */
  readonly token: number;
  /**
   * Held now, by this process's own clocks: false from the moment its end has passed without a
   * renewal, even before any timer has run (a process that slept through its end sees false at
   * once when it wakes), and after it was lost or stopped.
   */
  held(): boolean;
  /** The token when held; throws `LeaseLost` otherwise. Call it right before every step that acts on the duty. */
  check(): number;
  /** Aborted when the lease is lost: for work that can stop half-way. */
  readonly signal: AbortSignal;
}

export interface DutyEvents {
  /** This process holds the duty now; it starts what the duty does. */
  acquired(lease: Lease): void;
  /** It no longer does; it stops at once. Another process may hold it already. */
  lost(lease: Lease, reason: LostReason): void;
}

export interface DutyOptions {
  /** The lock's end on the server; renewed every third of it. 10 seconds unless set. */
  ttlMs?: number;
  /** How often a process that does not hold it tries to take it; 1 second unless set. */
  tryEveryMs?: number;
}

export interface Duty {
  readonly name: string;
  /** The lease while this process holds it, or null. */
  readonly lease: Lease | null;
  /** Stops taking part: a held lease is lost (`stopped`) and given up, so another process takes it at once. */
  stop(): Promise<void>;
}

export interface DutyHolder {
  owner: string;
  token: number;
  leftMs: number;
}

export interface Duties {
  /** Takes part in holding `name`: at most one process holds it at any moment. */
  hold(name: string, events: DutyEvents, options?: DutyOptions): Duty;
  /** Who holds it now, as the server sees it (for the load report). */
  holder(name: string): Promise<DutyHolder | null>;
}

export interface DropListener {
  /** Another process changed `id`: forget the copy of it. */
  drop(id: string): void;
  /** Notices may have been missed (the server was away): forget every copy of this kind. */
  dropAll(): void;
}

export interface DropNotices {
  /** Tells every other process to forget its copy of `id` of `kind`; not this one, which changed it. */
  tell(kind: string, id: string): Promise<void>;
  listen(kind: string, listener: DropListener): Subscription;
}

export type SharedMode = 'memory' | 'redis';

export interface SharedHealth {
  /** What needs the shared state can be served. Always true in memory. */
  ok: boolean;
  mode: SharedMode;
  /** `memory`, or the client's: `connecting`, `ready`, `down`, `closed`. */
  state: string;
  since: number;
  /** Why not: a code, never a password or a key. */
  reason: string | null;
}

export interface SharedState {
  readonly mode: SharedMode;
  /** This process's name among the hub's processes (a random word, new at every start). */
  readonly processId: string;
  readonly passOn: PassOn;
  readonly kept: Kept;
  readonly duties: Duties;
  readonly drops: DropNotices;
  health(): SharedHealth;
  onHealth(listener: (health: SharedHealth) => void): () => void;
  close(): Promise<void>;
}
