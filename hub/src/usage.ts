// The allowance of a workspace: one limit for its file space and its database
// together. The runner measures both and reports them (`PUT /api/workspace/usage`); the hub keeps
// the last report and shows it. The limit is kept by the runner, not by the hub; the hub only
// refuses to start a job while the report says the workspace is over.
//
// A report is also how the hub knows that a workspace's runner has a database at all: a runner that
// never sends one has none, and its widgets' queries answer `no_database`.

import type { DatabaseSync } from 'node:sqlite';
import type { WorkspaceUsage } from './shared/types.ts';

interface Row {
  files: number;
  database: number;
  database_present: number;
  limit_bytes: number;
  over: number;
  reported_at: string;
}

export class UsageStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  /** The last report, or null before the first one. */
  get(user: string): WorkspaceUsage | null {
    const row = this.#db
      .prepare('SELECT files, database, database_present, limit_bytes, over, reported_at FROM workspace_usage WHERE user_id = ?')
      .get(user) as Row | undefined;
    if (!row) return null;
    return {
      files: row.files,
      database: row.database,
      databasePresent: row.database_present === 1,
      limit: row.limit_bytes,
      over: row.over === 1,
      reportedAt: row.reported_at,
    };
  }

  /** Keeps a report. Returns whether anything the page shows changed. */
  set(user: string, report: { files: number; database: number; databasePresent?: boolean; limit: number; over: boolean }): boolean {
    const before = this.get(user);
    const present = report.databasePresent !== false;
    this.#db
      .prepare(
        `INSERT INTO workspace_usage (user_id, files, database, database_present, limit_bytes, over, reported_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET files = excluded.files, database = excluded.database, database_present = excluded.database_present,
           limit_bytes = excluded.limit_bytes, over = excluded.over, reported_at = excluded.reported_at`,
      )
      .run(user, report.files, report.database, present ? 1 : 0, report.limit, report.over ? 1 : 0, new Date(this.#now()).toISOString());
    return (
      !before ||
      before.files !== report.files ||
      before.database !== report.database ||
      before.databasePresent !== present ||
      before.limit !== report.limit ||
      before.over !== report.over
    );
  }
}
