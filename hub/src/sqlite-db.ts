// The hub's connections to its SQLite files, and what runs on one as a whole: `transaction` and
// `secureDelete`. The SQLite is the one of the Rust parts (crates/node/src/sqlite.rs), as two of them in one
// process undo each other's locks on a file that both have open. The connection keeps its statements
// prepared by their text, so the hub's many lookups (a session, a person's row, a share's audience:
// several each request) are compiled once.

import { native, type NativeSqlite, type SqlValue } from './native.ts';

export interface Statement {
  run(...values: SqlValue[]): { changes: number; lastInsertRowid: number };
  /** The first row. */
  get(...values: SqlValue[]): Record<string, SqlValue> | undefined;
  all(...values: SqlValue[]): Record<string, SqlValue>[];
}

export class Database {
  readonly #sqlite: NativeSqlite;

  /** Makes the file when there is none, unless it is only to be read. */
  constructor(file: string | NativeSqlite, options: { readOnly?: boolean } = {}) {
    this.#sqlite = typeof file === 'string' ? new native.Sqlite(file, options.readOnly ?? false) : file;
  }

  /**
   * What hub.sqlite says to a question of crates/storage/src/directory, asked at `now`: at once, and
   * within the transaction that is going on. Only on the connection of openHubDb (accounts.ts).
   */
  ask<T>(question: object | string, now: number): T {
    return JSON.parse(this.#sqlite.ask(now, JSON.stringify(question))) as T;
  }

  /** A statement's text is read when it runs: one that is wrong throws then. It needs a value for each `?`. */
  prepare(sql: string): Statement {
    return {
      run: (...values) => this.#sqlite.run(sql, values),
      get: (...values) => this.#sqlite.get(sql, values),
      all: (...values) => this.#sqlite.all(sql, values),
    };
  }

  /** Runs one or more statements that take no values. */
  exec(sql: string): void {
    this.#sqlite.exec(sql);
  }

  get isTransaction(): boolean {
    return this.#sqlite.inTransaction;
  }

  /** Whatever is asked afterwards throws. */
  close(): void {
    this.#sqlite.close();
  }
}

/** What came of something that hub.sqlite may refuse, with why and whatever else the refusal says. */
export type Asked<T, Refused extends { reason: string }> = { ok: true; value: T } | ({ ok: false } & Refused);

/** Such an answer as crates/storage/src/directory gives it. */
export function outcomeOf<T, Refused extends { reason: string }>(answer: { Ok: T } | { Err: Refused }): Asked<T, Refused> {
  return 'Ok' in answer ? { ok: true, value: answer.Ok } : { ok: false, ...answer.Err };
}

/**
 * Runs `fn` in an IMMEDIATE transaction: it begins as a writer, so that nothing another process writes
 * (the admin CLI opens the same file) comes between what `fn` reads and what it writes, and nothing of
 * it stays when `fn` throws. `fn` is synchronous, as everything between two statements of the hub must be.
 *
 * What is thrown is what went wrong. A full disk and some other errors of the file end the transaction by
 * themselves, and rolling back once more would throw that there is none, in the place of the real reason.
 */
export function transaction<T>(db: Database, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

/**
 * What `fn` deletes is overwritten with zeros, also where a whole page is freed (the hub's own
 * connection has `secure_delete` at FAST otherwise, which leaves freed pages as they were). For the
 * writes of a deletion; the setting is the connection's, and `fn` runs synchronously, so nothing else of
 * the hub writes meanwhile.
 */
export function secureDelete<T>(db: Database, fn: () => T): T {
  const before = (db.prepare('PRAGMA secure_delete').get() as { secure_delete: number }).secure_delete;
  db.exec('PRAGMA secure_delete = ON');
  try {
    return fn();
  } finally {
    db.exec(`PRAGMA secure_delete = ${before === 1 ? 'ON' : before === 2 ? 'FAST' : 'OFF'}`);
  }
}
