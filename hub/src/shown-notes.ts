// The copies of the notes a person shows to others: one table of the owner's own data.sqlite, so that
// somebody can look while the owner's workspace sleeps, and so that they are gone with the account's
// file. Only entry-shares.ts reads and writes it, through store.ts; who may see a copy stands in
// hub.sqlite (entry_shares), and a copy that nobody has a right to is deleted, with its bytes.
//
// A copy is named by its entry and the hash of its words, so that two people can be shown two
// versions of one note while the newer one waits for the person's yes. It holds the words alone: not
// where a note comes from, not the name of its file, and nobody it is shown to. The copies do not count
// toward the account's data limit, they are in no archive, and an import of one deletes them.

import type { DatabaseSync } from 'node:sqlite';

export const SHOWN_SCHEMA = `
  -- Notes the account shows to others (shown-notes.ts), for the hub to read when one of them looks.
  -- \`entry\`: the id of a page (its title, kind and first words) or of a fact; \`sha\`: the hash of \`words\`;
  -- \`notes_set\`: the key of the tile or folder whose assistant noted it, NULL for the board's; \`page\`: the
  -- id of the page it is on; \`words\`: what is shown, as JSON.
  CREATE TABLE IF NOT EXISTS shown_notes (
    entry     TEXT NOT NULL,
    sha       TEXT NOT NULL,
    notes_set TEXT,
    page      TEXT NOT NULL,
    words     TEXT NOT NULL,
    PRIMARY KEY (entry, sha)
  ) STRICT;
`;

export const SHOWN_COLUMNS: Record<string, readonly string[]> = {
  shown_notes: ['entry', 'sha', 'notes_set', 'page', 'words'],
};

export interface ShownCopy {
  entry: string;
  sha: string;
  set: string | null;
  page: string;
  /** JSON text as stored: entry-shares.ts reads it, and trusts it only by its hash. */
  words: string;
}

const COPY = 'SELECT entry, sha, notes_set AS "set", page, words FROM shown_notes';

export function oneCopy(db: DatabaseSync, entry: string, sha: string): ShownCopy | null {
  return (db.prepare(`${COPY} WHERE entry = ? AND sha = ?`).get(entry, sha) as unknown as ShownCopy | undefined) ?? null;
}

export function allCopies(db: DatabaseSync): ShownCopy[] {
  return db.prepare(`${COPY} ORDER BY rowid`).all() as unknown as ShownCopy[];
}

export function keepCopies(db: DatabaseSync, copies: readonly ShownCopy[]): void {
  const insert = db.prepare('INSERT INTO shown_notes (entry, sha, notes_set, page, words) VALUES (?, ?, ?, ?, ?) ON CONFLICT (entry, sha) DO UPDATE SET notes_set = excluded.notes_set, page = excluded.page');
  for (const { entry, sha, set, page, words } of copies) insert.run(entry, sha, set, page, words);
}

/** Deletes every copy but those of `wanted` (`<entry> <sha>`). Returns how many went. */
export function dropCopies(db: DatabaseSync, wanted: readonly string[]): number {
  return Number(db.prepare("DELETE FROM shown_notes WHERE entry || ' ' || sha NOT IN (SELECT value FROM json_each(?))").run(JSON.stringify(wanted)).changes);
}

/** Whether a file has the table: one that was not opened since it came does not. */
export function hasCopies(db: DatabaseSync): boolean {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'shown_notes'").get() !== undefined;
}
