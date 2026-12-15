// A connection prepares each SQL text once and gives the same statement again, within a bound, and
// sharing a statement changes nothing for any caller: not an iteration in progress, not a setting one
// caller made, not an error, not a change of the schema, and not the close of the connection.

import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Database } from '../src/sqlite-db.ts';

describe('prepared once', () => {
  let db: Database;

  beforeEach(() => {
    db = new Database(':memory:', { statements: 4 });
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
    for (let n = 1; n <= 20; n++) {
      const rows = db.prepare(`SELECT a FROM t WHERE a IN (${Array(n).fill('?').join(', ')}) ORDER BY a`).all(...Array.from({ length: n }, (_, i) => i + 1));
      expect(rows).toHaveLength(Math.min(n, 5));
    }
    expect(db.statements).toBe(4);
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
