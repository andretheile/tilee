// The hub's own connection to a SQLite file: what a statement takes and gives, that one text is prepared
// again and again without one caller's use of it showing in another's, and that a transaction happens
// whole or not at all and throws what went wrong in it.

import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Database, transaction } from '../src/sqlite-db.ts';
import { removeTempDirs, tempDir } from './helpers.ts';

let db: Database;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec('CREATE TABLE t (a INTEGER PRIMARY KEY, b TEXT)');
});
afterEach(() => db.close());
afterAll(removeTempDirs);

describe('a statement', () => {
  beforeEach(() => {
    for (let i = 1; i <= 5; i++) db.prepare('INSERT INTO t (a, b) VALUES (?, ?)').run(i, `row ${i}`);
  });

  it('gives the first row, every row, and what it changed', () => {
    expect(db.prepare('SELECT a, b FROM t WHERE a > ? ORDER BY a').get(3)).toEqual({ a: 4, b: 'row 4' });
    expect(db.prepare('SELECT a, b FROM t WHERE a > ? ORDER BY a').all(3)).toEqual([{ a: 4, b: 'row 4' }, { a: 5, b: 'row 5' }]);
    expect(db.prepare('SELECT a FROM t WHERE a = ?').get(9)).toBeUndefined();
    expect(db.prepare('SELECT a FROM t WHERE a = ?').all(9)).toEqual([]);
    expect(db.prepare('DELETE FROM t WHERE a > ?').run(3)).toMatchObject({ changes: 2 });
    expect(db.prepare('INSERT INTO t (b) VALUES (?)').run('new')).toEqual({ changes: 1, lastInsertRowid: 4 });
    expect(db.prepare('UPDATE t SET b = ? WHERE a = ? RETURNING b').get('other', 4)).toEqual({ b: 'other' });
  });

  it('takes and gives every kind of value as it is', () => {
    const values = [null, 0, -7, Number.MAX_SAFE_INTEGER, 1.5, 2 ** 60, '', 'a \0 b, ä, 🧩', new Uint8Array([0, 255, 7]), new Uint8Array()];
    const row = db.prepare(`SELECT ${values.map((_, i) => `?${i + 1} AS v${i}, typeof(?${i + 1}) AS t${i}`).join(', ')}`).get(...values)!;
    expect(values.map((_, i) => row[`v${i}`])).toEqual(values);
    expect(values.map((_, i) => row[`t${i}`])).toEqual(['null', 'integer', 'integer', 'integer', 'real', 'real', 'text', 'text', 'blob', 'blob']);
  });

  it('refuses a value it cannot keep, and fewer or more values than it has places for', () => {
    const insert = db.prepare('INSERT INTO t (a, b) VALUES (?, ?)');
    for (const values of [[6, undefined], [6, true], [6, {}], [6n, 'x'], [6], [6, 'x', 'y']]) expect(() => insert.run(...(values as never[]))).toThrow();
    expect(db.prepare('SELECT COUNT(*) AS n FROM t').get()).toEqual({ n: 5 });
  });

  it('runs again after it failed, and says with a code what failed', () => {
    const insert = db.prepare('INSERT INTO t (a, b) VALUES (?, ?)');
    expect(() => insert.run(1, 'again')).toThrow(expect.objectContaining({ code: 'ConstraintViolation', message: 'UNIQUE constraint failed: t.a' }));
    insert.run(6, 'row 6');
    expect(db.prepare('SELECT COUNT(*) AS n FROM t').get()).toEqual({ n: 6 });
    expect(() => db.prepare('SELEC 1').get()).toThrow(/syntax error/);
  });

  it('follows a change of the schema', () => {
    const asked = db.prepare('SELECT * FROM t WHERE a = 1');
    expect(asked.get()).toEqual({ a: 1, b: 'row 1' });
    db.exec("ALTER TABLE t ADD COLUMN c TEXT DEFAULT 'new'");
    expect(asked.get()).toEqual({ a: 1, b: 'row 1', c: 'new' });
  });
});

describe('a connection', () => {
  it('that only reads makes no file and changes none', async () => {
    const file = path.join(await tempDir('sqlite-db-'), 'some.sqlite');
    expect(() => new Database(file, { readOnly: true })).toThrow(/unable to open/);
    const writer = new Database(file);
    writer.exec('CREATE TABLE t (a INTEGER)');
    const reader = new Database(file, { readOnly: true });
    expect(() => reader.exec('INSERT INTO t VALUES (1)')).toThrow(/readonly/);
    writer.prepare('INSERT INTO t VALUES (?)').run(1);
    expect(reader.prepare('SELECT a FROM t').all()).toEqual([{ a: 1 }]);
    reader.close();
    writer.close();
  });

  it('that is closed throws, also for a statement taken before', () => {
    const closed = new Database(':memory:');
    const taken = closed.prepare('SELECT 1');
    closed.close();
    expect(() => taken.get()).toThrow('the database is closed');
    expect(() => closed.exec('SELECT 1')).toThrow('the database is closed');
    expect(() => closed.close()).toThrow('the database is closed');
  });
});

describe('a transaction', () => {
  const count = () => (db.prepare('SELECT COUNT(*) AS n FROM t').get() as { n: number }).n;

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
