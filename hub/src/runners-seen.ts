// When the runner of each account's workspace was last heard from, in server mode: kept, so that the board can
// say it while the workspace is stopped.

import type { DatabaseSync } from 'node:sqlite';

/** last_seen_at is written at most this often per user, apart from connects and disconnects. */
const TOUCH_INTERVAL_MS = 20_000;

export class RunnersSeen {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #touched = new Map<string, number>();
  /** Users whose runner the hub has heard from at some time: their workspace is there. */
  readonly #seen = new Set<string>();
  readonly #onFirstSeen: ((user: string) => void) | undefined;

  /** `onFirstSeen`: a user's runner was heard from for the first time ever. */
  constructor(db: DatabaseSync, now: () => number = Date.now, onFirstSeen?: (user: string) => void) {
    this.#db = db;
    this.#now = now;
    this.#onFirstSeen = onFirstSeen;
  }

  /** A deleted account's runner was never heard from, as far as memory goes. */
  forget(user: string): void {
    this.#touched.delete(user);
    this.#seen.delete(user);
  }

  /**
   * Records that the user's runner was heard from. `force` skips the throttle. Called from a stream's
   * keepalive and close, outside any request: for an account whose row is gone meanwhile (another
   * process deleted it; the foreign key would throw in a timer and end this process) it records nothing.
   */
  touch(user: string, force = false): void {
    const now = this.#now();
    if (!force && now - (this.#touched.get(user) ?? 0) < TOUCH_INTERVAL_MS) return;
    this.#touched.set(user, now);
    const first = !this.#seen.has(user) && this.lastSeen(user) === null;
    const written = this.#db
      .prepare(
        `INSERT INTO workspace_state (user_id, last_seen_at) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ?)
         ON CONFLICT (user_id) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
      )
      .run(user, new Date(now).toISOString(), user).changes;
    if (written === 0) {
      this.#touched.delete(user);
      return;
    }
    this.#seen.add(user);
    if (first) this.#onFirstSeen?.(user);
  }

  lastSeen(user: string): string | null {
    const row = this.#db.prepare('SELECT last_seen_at FROM workspace_state WHERE user_id = ?').get(user) as
      | { last_seen_at: string | null }
      | undefined;
    return row?.last_seen_at ?? null;
  }
}
