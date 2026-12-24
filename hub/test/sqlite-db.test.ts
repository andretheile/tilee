// A connection prepares each SQL text once and gives the same statement again, within a bound, and
// sharing a statement changes nothing for any caller: not an iteration in progress, not a setting one
// caller made, not an error, not a change of the schema, and not the close of the connection. And a
// transaction happens whole or not at all, and throws what went wrong in it.

import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Database, MAX_STATEMENTS, transaction } from '../src/sqlite-db.ts';

describe('prepared once', () => {
  let db: Database;

  beforeEach(() => {
    db = new Database(':memory:');
    db.exec('CREATE TABLE t (a INTEGER PRIMARY KEY, b TEXT)');
    for (let i = 1; i <= 5; i++) db.prepare('INSERT INTO t (a, b) VALUES (?, ?)').run(i, `row ${i}`);
  });
  afterEach(() => {
    if (db.isOpen) db.close();
  });

  it('gives the statement prepared before for the same text, and is a connection like any other', () => {
    expect(db.prepare('SELECT b FROM t WHERE a = ?')).toBe(db.prepare('SELECT b FROM t WHERE a = ?'));
    expect(db.prepare('SELECT b FROM t WHERE a = ?')).not.toBe(db.prepare('SELECT a FROM t WHERE b = ?'));
    expect(db).toBeInstanceOf(DatabaseSync);
    expect(db.prepare('SELECT b FROM t WHERE a = ?').get(2)).toEqual({ b: 'row 2' });
  });

  it('keeps at most its bound of statements, however many texts are built', () => {
    const often = db.prepare('SELECT b FROM t WHERE a = ?');
    for (let n = 1; n <= MAX_STATEMENTS + 20; n++) {
      expect(db.prepare(`SELECT a FROM t WHERE a > ? AND a <> ${n + 100}`).all(3)).toEqual([{ a: 4 }, { a: 5 }]);
      // What is used in between stays.
      expect(db.prepare('SELECT b FROM t WHERE a = ?')).toBe(often);
    }
    expect(db.statements).toBe(MAX_STATEMENTS);
  });

  it('lets an iteration run to its end while the same text is prepared and run meanwhile', () => {
    const seen: number[] = [];
    for (const row of db.prepare('SELECT a FROM t ORDER BY a').iterate() as Iterable<{ a: number }>) {
      seen.push(row.a);
      expect(db.prepare('SELECT a FROM t ORDER BY a').get()).toEqual({ a: 1 });
    }
    expect(seen).toEqual([1, 2, 3, 4, 5]);
  });

  it('keeps what one caller sets on its statement from every other caller', () => {
    const big = db.prepare('SELECT a FROM t WHERE a = ?');
    big.setReadBigInts(true);
    expect(big.get(3)).toEqual({ a: 3n });
    expect(db.prepare('SELECT a FROM t WHERE a = ?').get(3)).toEqual({ a: 3 });
  });

  it('runs a statement again after it failed', () => {
    const insert = db.prepare('INSERT INTO t (a, b) VALUES (?, ?)');
    expect(() => insert.run(1, 'again')).toThrow(/UNIQUE/);
    db.prepare('INSERT INTO t (a, b) VALUES (?, ?)').run(6, 'row 6');
    expect(db.prepare('SELECT COUNT(*) AS n FROM t').get()).toEqual({ n: 6 });
  });

  it('follows a change of the schema', () => {
    expect(db.prepare('SELECT * FROM t WHERE a = 1').get()).toEqual({ a: 1, b: 'row 1' });
    db.exec("ALTER TABLE t ADD COLUMN c TEXT DEFAULT 'new'");
    expect(db.prepare('SELECT * FROM t WHERE a = 1').get()).toEqual({ a: 1, b: 'row 1', c: 'new' });
  });

  it('forgets its statements when it closes: one taken before throws, as an uncached one does', () => {
    const taken = db.prepare('SELECT b FROM t WHERE a = ?');
    db.close();
    expect(db.statements).toBe(0);
    expect(() => taken.get(1)).toThrow(/finalized|not open/);
  });
});

describe('a transaction', () => {
  let db: Database;
  const count = () => (db.prepare('SELECT COUNT(*) AS n FROM t').get() as { n: number }).n;

  beforeEach(() => {
    db = new Database(':memory:');
    db.exec('CREATE TABLE t (a INTEGER PRIMARY KEY, b TEXT)');
  });
  afterEach(() => db.close());

  it('gives what the function returns and keeps what it wrote; one that throws leaves nothing and throws the same', () => {
    expect(transaction(db, () => db.prepare('INSERT INTO t (b) VALUES (?)').run('kept').changes)).toBe(1);
    const reason = new Error('the reason');
    expect(() =>
      transaction(db, () => {
        db.prepare('INSERT INTO t (b) VALUES (?)').run('not kept');
        throw reason;
      }),
    ).toThrow(reason);
    expect(db.isTransaction).toBe(false);
    expect(count()).toBe(1);
  });

  it('says that the disk is full, not that there was no transaction left to roll back', () => {
    // As large as it is now and a few pages more: what a full disk is to SQLite, which ends the transaction itself.
    const { page_count: pages } = db.prepare('PRAGMA page_count').get() as { page_count: number };
    db.exec(`PRAGMA max_page_count = ${pages + 3}`);
    let ended = false;
    expect(() =>
      transaction(db, () => {
        const insert = db.prepare('INSERT INTO t (b) VALUES (?)');
        try {
          for (;;) insert.run('x'.repeat(1000));
        } finally {
          ended = !db.isTransaction;
        }
      }),
    ).toThrow(/database or disk is full/);
    expect(ended).toBe(true);
    // The connection goes on.
    expect(count()).toBe(0);
    transaction(db, () => db.prepare('INSERT INTO t (b) VALUES (?)').run('after'));
    expect(count()).toBe(1);
  });

  it('inside another one is refused, and the outer one goes on', () => {
    transaction(db, () => {
      db.prepare('INSERT INTO t (b) VALUES (?)').run('outer');
      expect(() => transaction(db, () => 1)).toThrow(/within a transaction/);
    });
    expect(count()).toBe(1);
  });
});
