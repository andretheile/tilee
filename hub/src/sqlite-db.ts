// The hub's connections to its SQLite files, and what runs on one as a whole: `transaction` and
// `secureDelete`.
//
// `Database` is a connection whose `prepare` gives the statement it prepared before for the same SQL
// text, so that the hub's many lookups (a session, a person's row, a share's audience: several each
// request) are compiled once and not at every call. Preparing a short lookup takes several times as long
// as running it.
//
// A statement is shared by everyone who prepares its text, which is safe because a statement keeps no
// state between two calls: each `run`, `get` and `all` binds its own parameters and resets the
// statement before it returns, also after an error. Three things would make sharing unsafe, and each is
// handled here:
//
// - A statement being stepped by `iterate()` is reset by any other call on it, which would start the
//   iteration anew. A statement that is iterated leaves the cache first: whoever prepares its text
//   afterwards gets a statement of their own.
// - What a `set…` method sets (`setReadBigInts`, `setReturnArrays`, the named parameters' rules) stays
//   with the statement and would change it for every other caller. Such a statement leaves the cache
//   before the setting, and a `prepare` with options is never cached.
// - A statement dies with its connection. The cache belongs to the connection and is emptied when it
//   closes; a statement taken before throws after the close, as an uncached one does.
//
// The cache is bounded (MAX_STATEMENTS, or what the connection is given): SQL built with a varying
// number of placeholders gives new texts, and the statement used longest ago is let go. A statement let
// go is finalized when nothing holds it any more.

import { DatabaseSync, StatementSync, type DatabaseSyncOptions, type PrepareOptions } from 'node:sqlite';

/** How many statements a connection keeps by default: more than the hub's SQL texts that run often. */
const MAX_STATEMENTS = 1000;

/** The methods after which a statement is no longer the same for every caller. */
const OWN_AFTER = Object.getOwnPropertyNames(StatementSync.prototype).filter((name) => name === 'iterate' || name.startsWith('set'));

export class Database extends DatabaseSync {
  readonly #statements = new Map<string, StatementSync>();
  readonly #max: number;

  constructor(location: string, options: DatabaseSyncOptions & { statements?: number } = {}) {
    const { statements, ...rest } = options;
    super(location, rest);
    this.#max = statements ?? MAX_STATEMENTS;
  }

  /** How many statements are kept now (tests). */
  get statements(): number {
    return this.#statements.size;
  }

  override prepare(sql: string, options?: PrepareOptions): StatementSync {
    if (options !== undefined) return super.prepare(sql, options);
    const kept = this.#statements.get(sql);
    if (kept) {
      // Used last now.
      this.#statements.delete(sql);
      this.#statements.set(sql, kept);
      return kept;
    }
    const statement = super.prepare(sql);
    for (const name of OWN_AFTER) {
      const method = (statement as unknown as Record<string, (...args: unknown[]) => unknown>)[name]!;
      Object.defineProperty(statement, name, {
        value: (...args: unknown[]) => {
          if (this.#statements.get(sql) === statement) this.#statements.delete(sql);
          return method.apply(statement, args);
        },
      });
    }
    this.#statements.set(sql, statement);
    if (this.#statements.size > this.#max) this.#statements.delete(this.#statements.keys().next().value!);
    return statement;
  }

  override close(): void {
    this.#statements.clear();
    super.close();
  }
}

/**
 * Runs `fn` in an IMMEDIATE transaction: it begins as a writer, so that nothing another process writes
 * (the admin CLI opens the same file) comes between what `fn` reads and what it writes, and nothing of
 * it stays when `fn` throws. `fn` is synchronous, as everything between two statements of the hub must be.
 *
 * What is thrown is what went wrong. A full disk and some other errors of the file end the transaction by
 * themselves, and rolling back once more would throw that there is none, in the place of the real reason.
 */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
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
export function secureDelete<T>(db: DatabaseSync, fn: () => T): T {
  const before = (db.prepare('PRAGMA secure_delete').get() as { secure_delete: number }).secure_delete;
  db.exec('PRAGMA secure_delete = ON');
  try {
    return fn();
  } finally {
    db.exec(`PRAGMA secure_delete = ${before === 1 ? 'ON' : before === 2 ? 'FAST' : 'OFF'}`);
  }
}
