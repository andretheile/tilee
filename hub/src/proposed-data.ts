// New contents for a tile that the assistant made from a file, a picture, a mail or a page, or the tile's
// own reader from a file, kept until the person takes them over or says no: one table of the data.sqlite of the person who decides, also
// for a tile somebody else shares with them. store.ts calls this module inside its own transactions;
// nothing else writes the table, and proposed-api.ts is the only way to it.
//
// A row holds the whole new contents, the version of the tile they were made from, and what taking
// them over changes (rules/data-changes.ts, told in full), worked out here from both contents. Once it
// is answered the contents go, with their bytes; the row stays as long as a proposal is kept, so that
// the card under the answer can say what became of it.
//
// Limits: PROPOSED_PER_TILE that wait per tile, PROPOSED_DAYS, a budget per account, and PROPOSED_ROWS
// in all; the oldest go first. They do not count toward the account's data limit. One made by the same
// run or the same routine, or from the same source, takes the place of the one before it for that tile.
// They are in no archive, and an import of one drops them.

import type { DatabaseSync } from 'node:sqlite';
import { CONTROL_OR_INVISIBLE } from '@tilee/rules/text';
import { dataChanges, type DataChanges } from '@tilee/rules/data-changes';
import { isConversation, PROPOSED_DAYS, PROPOSED_FROM_MAX, type Conversation, type ProposedState, type Unsure } from './shared/types.ts';

/** At most this many proposals wait for one tile. */
export const PROPOSED_PER_TILE = 3;
/** The contents an account's proposals hold take at most this much. */
export const PROPOSED_BUDGET_BYTES = 8 * 1024 * 1024;
/** An account keeps at most this many rows, answered ones included. */
const PROPOSED_ROWS = 200;
const KEPT_MS = PROPOSED_DAYS * 24 * 60 * 60_000;

/** The states a row is stored with; `changed`, and what a tile that is gone means, are worked out when it is read. */
export type StoredState = Exclude<ProposedState, 'changed'>;
/** What becomes of a proposal (DataStore.answerProposed). */
export type ProposedAnswer = { taken: { at: string; earlier: number | null } } | 'no' | 'again' | 'gone' | 'back';

export const PROPOSED_SCHEMA = `
  -- Contents proposed for a tile (proposed-data.ts), for the account whose file this is to decide on.
  -- \`tile\`: its name, or @owner/name; \`base\`: the updated_at of the contents they were made from, NULL
  -- for a tile without any; \`source\`: what they came from, as the assistant said it; \`data_version\`: the
  -- form they have. \`summary\` (what they change, as JSON; NULL when it cannot be told; with the file and what was not
  -- known in it when the tile's own reader made them) stays once they are taken over, \`json\` (the
  -- contents) goes with the answer. \`taken_at\`: the updated_at of the
  -- contents that taking them over stored; \`earlier_id\`: the row of earlier_data, in the file of the
  -- tile's owner, with what was there before.
  CREATE TABLE IF NOT EXISTS proposed_data (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    tile         TEXT NOT NULL,
    made_at      TEXT NOT NULL,
    base         TEXT,
    source       TEXT NOT NULL,
    run          TEXT NOT NULL,
    routine      TEXT,
    conversation TEXT NOT NULL,
    data_version INTEGER,
    state        TEXT NOT NULL,
    taken_at     TEXT,
    earlier_id   INTEGER,
    size         INTEGER NOT NULL,
    summary      TEXT,
    json         TEXT
  ) STRICT;
  CREATE INDEX IF NOT EXISTS proposed_data_tile ON proposed_data (tile, id);
`;

export const PROPOSED_COLUMNS: Record<string, readonly string[]> = {
  proposed_data: ['id', 'tile', 'made_at', 'base', 'source', 'run', 'routine', 'conversation', 'data_version', 'state', 'taken_at', 'earlier_id', 'size', 'summary', 'json'],
};

/** A proposal without its contents. */
export interface ProposedRecord {
  id: number;
  tile: string;
  at: string;
  base: string | null;
  from: string;
  run: string;
  routine: string | null;
  conversation: Conversation;
  dataVersion: number | null;
  state: StoredState;
  taken: { at: string; earlier: number | null } | null;
  changes: DataChanges | null;
  /** One that the tile's own reader made: the file it read, as the workspace has it, and what it did not know in it. */
  read: { file: string; unsure: Unsure | null } | null;
}

export interface NewProposal extends Pick<ProposedRecord, 'tile' | 'base' | 'from' | 'run' | 'routine' | 'conversation' | 'dataVersion' | 'read'> {
  /** The new contents, and those they were made from; null for a tile without any. JSON text, both. */
  json: string;
  before: string | null;
}

/** The column `summary` of what a tile's own reader made; of what the assistant made it is the changes alone, or NULL. */
interface ReadSummary extends NonNullable<ProposedRecord['read']> {
  changes: DataChanges | null;
}

function readSummary(text: string | null): Pick<ProposedRecord, 'changes' | 'read'> {
  if (text === null) return { changes: null, read: null };
  const summary = JSON.parse(text) as DataChanges | ReadSummary;
  return 'file' in summary ? { changes: summary.changes, read: { file: summary.file, unsure: summary.unsure } } : { changes: summary, read: null };
}

const INVISIBLE_RUNS = new RegExp(`(?:${CONTROL_OR_INVISIBLE.source}|[\\s\\u061c\\u2066-\\u2069\\ufeff\\p{Cs}])+`, 'gu');

/** What a proposal came from as it is kept: one line without characters that do not show, cut to PROPOSED_FROM_MAX; '' when nothing is left. */
export function sourceLine(text: string): string {
  const line = [...text.slice(0, 1000).replace(INVISIBLE_RUNS, ' ').trim()];
  return line.length <= PROPOSED_FROM_MAX ? line.join('') : `${line.slice(0, PROPOSED_FROM_MAX - 1).join('').trimEnd()}…`;
}

/** What taking `after` over changes: `same` when nothing, null when it cannot be told, such as for contents nested too deep. */
export function proposedChanges(before: string | null, after: unknown): DataChanges | null | 'same' {
  try {
    return dataChanges(before === null ? null : (JSON.parse(before) as unknown), after, { full: true }) ?? 'same';
  } catch {
    return null;
  }
}

const iso = (ms: number): string => new Date(ms).toISOString();
const cutoff = (now: number): string => iso(now - KEPT_MS);
/** An open one's contents go; what it changes is told only of one that was taken over. */
const CLOSE = 'UPDATE proposed_data SET state = ?, json = NULL, summary = NULL, size = 0 WHERE';

/** Keeps a proposal and returns its id, and how many that waited it took the place of. */
export function keepProposed(db: DatabaseSync, made: NewProposal, changes: DataChanges | null, now: number, budgetBytes: number): { id: number; replaced: number } {
  dropOldProposed(db, now);
  const { changes: replaced } = db
    .prepare(`${CLOSE} tile = ? AND state = 'open' AND (run = ? OR source = ? OR (routine IS NOT NULL AND routine = ?))`)
    .run('replaced', made.tile, made.run, made.from, made.routine);
  const summary = made.read ? JSON.stringify({ changes, ...made.read } satisfies ReadSummary) : changes && JSON.stringify(changes);
  const size = Buffer.byteLength(made.json, 'utf8') + Buffer.byteLength(summary ?? '', 'utf8') + 200;
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO proposed_data (tile, made_at, base, source, run, routine, conversation, data_version, state, size, summary, json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`,
    )
    .run(made.tile, iso(now), made.base, made.from, made.run, made.routine, made.conversation, made.dataVersion, size, summary, made.json);
  const id = Number(lastInsertRowid);
  db.prepare(`${CLOSE} id IN (SELECT id FROM proposed_data WHERE tile = ? AND state = 'open' ORDER BY id DESC LIMIT -1 OFFSET ?)`).run('gone', made.tile, PROPOSED_PER_TILE);
  let { bytes } = db.prepare('SELECT COALESCE(SUM(size), 0) AS bytes FROM proposed_data').get() as { bytes: number };
  for (const row of bytes <= budgetBytes ? [] : (db.prepare("SELECT id, size FROM proposed_data WHERE state = 'open' AND id <> ? ORDER BY id").all(id) as { id: number; size: number }[])) {
    if (bytes <= budgetBytes) break;
    db.prepare(`${CLOSE} id = ?`).run('gone', row.id);
    bytes -= row.size;
  }
  db.prepare('DELETE FROM proposed_data WHERE id IN (SELECT id FROM proposed_data ORDER BY id DESC LIMIT -1 OFFSET ?)').run(PROPOSED_ROWS);
  return { id, replaced: Number(replaced) };
}

interface ProposedRow {
  id: number;
  tile: string;
  made_at: string;
  base: string | null;
  source: string;
  run: string;
  routine: string | null;
  conversation: string;
  data_version: number | null;
  state: StoredState;
  taken_at: string | null;
  earlier_id: number | null;
  summary: string | null;
}

const RECORD = 'id, tile, made_at, base, source, run, routine, conversation, data_version, state, taken_at, earlier_id, summary';

const recordOf = (row: ProposedRow): ProposedRecord => ({
  id: row.id,
  tile: row.tile,
  at: row.made_at,
  base: row.base,
  from: row.source,
  run: row.run,
  routine: row.routine,
  conversation: isConversation(row.conversation) ? row.conversation : 'assistant',
  dataVersion: row.data_version,
  state: row.state,
  taken: row.taken_at === null ? null : { at: row.taken_at, earlier: row.earlier_id },
  ...readSummary(row.summary),
});

/** Every proposal that is kept, the newest first, without the contents. */
export function listProposed(db: DatabaseSync, now: number): ProposedRecord[] {
  return (db.prepare(`SELECT ${RECORD} FROM proposed_data WHERE made_at > ? ORDER BY id DESC`).all(cutoff(now)) as unknown as ProposedRow[]).map(recordOf);
}

/** One of them, with its contents (JSON text) while it waits; null when it is not kept. */
export function oneProposed(db: DatabaseSync, id: number, now: number): (ProposedRecord & { json: string | null }) | null {
  const row = db.prepare(`SELECT ${RECORD}, json FROM proposed_data WHERE id = ? AND made_at > ?`).get(id, cutoff(now)) as unknown as (ProposedRow & { json: string | null }) | undefined;
  return row ? { ...recordOf(row), json: row.json } : null;
}

/** The person took it over: what it changed stays told, its contents go. False when it no longer waited. */
export function takenOver(db: DatabaseSync, id: number, taken: { at: string; earlier: number | null }): boolean {
  return db.prepare("UPDATE proposed_data SET state = 'taken', json = NULL, size = 0, taken_at = ?, earlier_id = ? WHERE id = ? AND state = 'open'").run(taken.at, taken.earlier, id).changes > 0;
}

/** What was there before one that was taken over is there again. */
export function takenBack(db: DatabaseSync, id: number): boolean {
  return db.prepare("UPDATE proposed_data SET state = 'back' WHERE id = ? AND state = 'taken'").run(id).changes > 0;
}

/** One that waits is answered without being taken over, or its tile is no longer the person's to change (`gone`). False when it no longer waited. */
export function closeProposed(db: DatabaseSync, id: number, state: 'no' | 'again' | 'gone'): boolean {
  return db.prepare(`${CLOSE} id = ? AND state = 'open'`).run(state, id).changes > 0;
}

/** Deletes what is older than a proposal is kept. Returns how many went. */
export function dropOldProposed(db: DatabaseSync, now: number): number {
  return Number(db.prepare('DELETE FROM proposed_data WHERE made_at <= ?').run(cutoff(now)).changes);
}

/** The person's own tiles went, with their data: so does what was proposed for them. */
export function dropProposedFor(db: DatabaseSync, tiles: readonly string[]): void {
  if (tiles.length > 0) db.prepare('DELETE FROM proposed_data WHERE tile IN (SELECT value FROM json_each(?))').run(JSON.stringify(tiles));
}

/** What was proposed for the tiles of the account `handle`, which is deleted, goes from another account's file. */
export function dropProposedOf(db: DatabaseSync, handle: string): number {
  return hasProposed(db) ? Number(db.prepare("DELETE FROM proposed_data WHERE substr(tile, 1, length(?1)) = ?1").run(`@${handle}/`).changes) : 0;
}

export function dropAllProposed(db: DatabaseSync): void {
  db.prepare('DELETE FROM proposed_data').run();
}

/** Whether a file has the table: one that was not opened since it came does not. */
export function hasProposed(db: DatabaseSync): boolean {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'proposed_data'").get() !== undefined;
}
