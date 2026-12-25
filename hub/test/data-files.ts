// An account's data file as a test looks into it, beside the store that may have it open.

import path from 'node:path';
import { Database } from '../src/sqlite-db.ts';

export const dataFile = (dataDir: string, account: string): string => path.join(dataDir, 'users', account, 'data.sqlite');

function lookInto<T>(file: string, look: (db: Database) => T): T {
  const db = new Database(file, { readOnly: true });
  try {
    return look(db);
  } finally {
    db.close();
  }
}

/** What is read there with this SQL. */
export function rowsIn<T>(dataDir: string, account: string, sql: string): T[] {
  return lookInto(dataFile(dataDir, account), (db) => db.prepare(sql).all()) as T[];
}

/** Every row of every table of a file, by table. */
export function everyRow(file: string): Record<string, unknown[]> {
  return lookInto(file, (db) => {
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all() as { name: string }[];
    return Object.fromEntries(tables.map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]));
  });
}

/** How many last answers of queries are kept for an account, how many of them for its own questions, and their bytes. */
export function keptAnswers(dataDir: string, account: string): { count: number; owner: number; bytes: number } {
  return rowsIn<{ count: number; owner: number; bytes: number }>(dataDir, account, "SELECT COUNT(*) AS count, COALESCE(SUM(asker = 'owner'), 0) AS owner, COALESCE(SUM(size), 0) AS bytes FROM answers")[0]!;
}

/** Reads the file, and keeps what it saw of it until the function it gives is called. */
export function readerOf(dataDir: string, account: string): () => void {
  const db = new Database(dataFile(dataDir, account), { readOnly: true });
  db.exec('BEGIN');
  db.prepare('SELECT COUNT(*) FROM tiles').get();
  return () => db.close();
}
