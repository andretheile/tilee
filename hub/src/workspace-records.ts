// What the hub remembers about each user's workspace in server mode:
// when the runner was last seen, the history it reported, and the state of its refresh scripts.
// Kept in hub.sqlite, so the board can show them while the workspace is stopped.

import type { DatabaseSync } from 'node:sqlite';
import type { HistoryCommit, RefreshStatus, RemovedWidget, WidgetHistoryCommit } from './shared/types.ts';

/** last_seen_at is written at most this often per user, apart from connects and disconnects. */
const TOUCH_INTERVAL_MS = 20_000;

export interface StoredHistory {
  head: string;
  commits: HistoryCommit[];
  /** Each widget's own commits, and the widgets a reported commit removed. */
  widgets?: Record<string, WidgetHistoryCommit[]>;
  removedWidgets?: Record<string, RemovedWidget>;
}

export class WorkspaceRecords {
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

  /**
   * The history as stored, as its UTF-8 bytes, or null when there is none. Up to 8 MB of JSON: the
   * hub reads what it needs of it in a worker (history.ts), so the main loop
   * neither decodes nor parses it.
   */
  historyBytes(user: string): Uint8Array | null {
    const row = this.#db.prepare('SELECT CAST(history AS BLOB) AS history FROM workspace_state WHERE user_id = ?').get(user) as { history: Uint8Array | null } | undefined;
    return row?.history && row.history.byteLength > 0 ? row.history : null;
  }

  /** Stores the history the runner reported, as the worker made it (its JSON, in UTF-8). Returns false when nothing changed. */
  setHistory(user: string, json: Uint8Array): boolean {
    const row = this.#db.prepare('SELECT CAST(history AS BLOB) AS history FROM workspace_state WHERE user_id = ?').get(user) as { history: Uint8Array | null } | undefined;
    if (row?.history && Buffer.from(row.history.buffer, row.history.byteOffset, row.history.byteLength).equals(json)) return false;
    this.#db
      .prepare(
        `INSERT INTO workspace_state (user_id, history) VALUES (?, CAST(? AS TEXT))
         ON CONFLICT (user_id) DO UPDATE SET history = excluded.history`,
      )
      .run(user, json);
    return true;
  }

  refreshStatus(user: string): Record<string, RefreshStatus> {
    const rows = this.#db.prepare('SELECT widget, status FROM refresh_status WHERE user_id = ? ORDER BY widget').all(user) as {
      widget: string;
      status: string;
    }[];
    const out: Record<string, RefreshStatus> = {};
    for (const row of rows) {
      try {
        out[row.widget] = JSON.parse(row.status) as RefreshStatus;
      } catch {
        // Skip a damaged row; the next report replaces it.
      }
    }
    return out;
  }

  /**
   * Stores the reported statuses, widget by widget. Widgets the report leaves out keep their last
   * status: the board only shows a status for widgets whose manifest has a refresh script.
   */
  mergeRefreshStatus(user: string, statuses: Record<string, RefreshStatus>): Record<string, RefreshStatus> {
    // Only a row that changed is written, and only those are returned,
    // for the event to the account's pages.
    const statement = this.#db.prepare(
      `INSERT INTO refresh_status (user_id, widget, status) VALUES (?, ?, ?)
       ON CONFLICT (user_id, widget) DO UPDATE SET status = excluded.status WHERE status IS NOT excluded.status`,
    );
    const changed: Record<string, RefreshStatus> = {};
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      for (const [widget, status] of Object.entries(statuses)) {
        if (statement.run(user, widget, JSON.stringify(status)).changes > 0) changed[widget] = status;
      }
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
    return changed;
  }

  /** The rows of widgets that are not among `widgets` (the draft's) go. */
  keepRefreshStatus(user: string, widgets: readonly string[]): void {
    const rows = this.#db.prepare('SELECT widget FROM refresh_status WHERE user_id = ?').all(user) as { widget: string }[];
    const keep = new Set(widgets);
    const gone = rows.filter((r) => !keep.has(r.widget));
    if (gone.length === 0) return;
    const statement = this.#db.prepare('DELETE FROM refresh_status WHERE user_id = ? AND widget = ?');
    for (const row of gone) statement.run(user, row.widget);
  }
}
