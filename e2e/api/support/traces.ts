// What a server's disk still says of somebody: the rows of its databases, the names and contents of its
// files, and the bytes that a deleted row leaves where no query finds it.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { idFor } from './numbers.ts';
import type { World } from './world.ts';

/** What says that something is of the account with this handle: the handle and the account's number. */
export const both = (handle: string): string[] => [handle, idFor(handle)];

export function holds(value: unknown, words: readonly string[]): boolean {
  if (typeof value === 'string') return words.some((word) => value.includes(word));
  if (value instanceof Uint8Array) return words.some((word) => Buffer.from(value).includes(word));
  return false;
}

export const tablesOf = (db: DatabaseSync): string[] =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map(({ name }) => name);

export function eachRow(db: DatabaseSync, look: (table: string, row: Record<string, unknown>) => void): void {
  for (const table of tablesOf(db)) for (const row of db.prepare(`SELECT * FROM "${table}"`).all()) look(table, row);
}

/**
 * What no deletion clears: files of a gallery's ideas are what the product ships and galleries publish, and
 * a password's hash is random letters. A short handle may stand in either by chance.
 */
const BY_CHANCE = new Set(['gallery_ideas.files', 'users.password']);

/** The columns of a database in which one of the words stands, as `table.column`. */
export function columnsWith(db: DatabaseSync, words: readonly string[]): string[] {
  const found = new Set<string>();
  eachRow(db, (table, row) => {
    for (const [column, value] of Object.entries(row)) if (holds(value, words)) found.add(`${table}.${column}`);
  });
  return [...found].filter((place) => !BY_CHANCE.has(place)).sort();
}

/** The files and folders of the server's data that are called by one of the words or hold it, an account's database by its rows. */
export function filesWith({ dataDir }: World, words: readonly string[]): string[] {
  const found = new Set<string>();
  for (const entry of fs.readdirSync(dataDir, { withFileTypes: true, recursive: true })) {
    const full = path.join(entry.parentPath, entry.name);
    const at = path.relative(dataDir, full);
    if (holds(entry.name, words)) found.add(at);
    if (!entry.isFile() || /\.sqlite(-wal|-shm)$/.test(entry.name) || at === 'hub.sqlite') continue;
    if (!entry.name.endsWith('.sqlite')) {
      if (holds(fs.readFileSync(full), words)) found.add(at);
      continue;
    }
    const db = new DatabaseSync(full, { readOnly: true });
    try {
      for (const column of columnsWith(db, words)) found.add(`${at} ${column}`);
    } finally {
      db.close();
    }
  }
  return [...found].sort();
}

/** Everywhere on the disk where a row or a file names the account. */
export const tracesOf = (world: World, handle: string): string[] => [...columnsWith(world.db, both(handle)), ...filesWith(world, both(handle))];

const DATABASE = ['', '-wal', '-shm'];
/** The files of the server's database, and those of one account's. */
export const SERVERS = DATABASE.map((suffix) => `hub.sqlite${suffix}`);
export const accountsFiles = (handle: string): string[] => DATABASE.map((suffix) => path.join('users', idFor(handle), `data.sqlite${suffix}`));

/** Which of the words the bytes of these files hold, in any case: also those of rows that are gone. Without files, those of every database. */
export function bytesWith({ dataDir }: World, words: readonly string[], files?: readonly string[]): string[] {
  const looked = files ?? [...SERVERS, ...fs.readdirSync(path.join(dataDir, 'users')).flatMap((user) => DATABASE.map((suffix) => path.join('users', user, `data.sqlite${suffix}`)))];
  return looked.flatMap((name) => {
    const file = path.join(dataDir, name);
    if (!fs.existsSync(file)) return [];
    const text = fs.readFileSync(file).toString('latin1').toLowerCase();
    return words.filter((word) => text.includes(word.toLowerCase())).map((word) => `${name}: ${word}`);
  });
}
