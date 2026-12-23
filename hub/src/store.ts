// Data store: one SQLite file per user at {DATA_DIR}/users/<user>/data.sqlite,
// one row per widget. Uses the built-in node:sqlite module, so there is no native dependency. The
// same file holds the user's Now zone, which is data in both modes.
//
// A row also says who changed the data last: the id of the person who wrote
// it in a browser, or null for a script or an agent. The name is looked up when it is shown, so a
// new display name shows at once. A write can be based on the version it read (`base`): it then
// only happens when that is still the stored version, checked and written in one transaction.
//
// A workspace cannot fill the disk. All of a user's rows together may
// take at most `limitBytes` (DATA_LIMIT_MB, default 200 MB): a row counts the bytes of its JSON and
// ROW_BYTES for itself, so that many small rows reach the limit too. The total is kept in memory,
// counted once when the file is opened and changed with every write and delete, so a write costs the
// same however many rows there are. A write that makes a row larger and the total larger than the
// limit is refused; one that keeps it as large or makes it smaller always goes through. The data of
// a widget that is in neither snapshot is marked with when it left (`gone_since`), and deleted 7
// days later; a widget that comes back before keeps its data (keepOnly, called after every upload).
//
// Every write asks `allowed` inside its transaction, right before it writes: the right of whoever
// writes, checked at the moment it is used (data-write.ts).
//
// At most OPEN_FILES accounts' files are open at once: the one used longest ago is closed when another
// is opened, with what the store keeps of it in memory (its counts and data_version), which are taken
// anew at its next open as at a first one. Every method uses its file's handle and statements within
// one synchronous call, and none leaves the store; the one callback that runs while a handle is in use
// (`allowed`, inside a write's transaction) could open other files, so a file in a transaction is
// never the one closed.
//
// The same file keeps the board's order for a day that the routine which arranges the board sent
// (arranged.ts): one row, never in an export; an import of an archive drops it.
//
// The same file keeps what a tile's data was before its last changes, so that one can be undone, and who
// wrote what is there now (earlier-data.ts says what is kept and for how long). They do not count
// toward the limit for stored data, and keeping them never makes a write fail.
//
// The same file keeps the contents the assistant proposed for tiles, the account's own and those shared
// with it, until its person answers (proposed-data.ts). They do not count toward the limit either.
//
// The same file keeps a copy of the notes the account shows to others (shown-notes.ts), which only
// entry-shares.ts asks for. They do not count toward the limit, and are never in an export.
//
// The same file keeps the last answer of each widget's query, so that a board
// still shows something while its workspace restarts: per widget, query and parameters, the last
// answer the database gave, with when it gave it. Nothing else of a query's rows is kept anywhere.
// They are a cache: they have a budget of their own
// (ANSWERS_BUDGET_BYTES per user, the oldest dropped first, visitors' before the owner's own), they
// do not count toward the limit for stored data and never make a write of data fail, the owner's own
// sets of parameters and visitors' sets are kept apart (the ANSWERS_PER_QUERY newest of each per
// query), and they are deleted as soon as their widget, or that query with that SQL, is in neither
// snapshot (keepAnswersOnly).

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Worker } from 'node:worker_threads';
import { accountStands } from './account-stands.ts';
import { secureDelete, transaction } from './accounts.ts';
import { USER_ID_PATTERN } from './config.ts';
import {
  beforeRun,
  changesOfRun,
  changesSince,
  dropAll,
  dropEarlier,
  dropOld,
  dropTiles,
  EARLIER_BUDGET_BYTES,
  EARLIER_COLUMNS,
  EARLIER_SCHEMA,
  forgetNames,
  hasTables,
  keepBefore,
  listEarlier,
  oneEarlier,
  presentWriter,
  runStands,
  UNKNOWN_WRITER,
  type DataWriter,
  type EarlierRecord,
  type UnnamedWriters,
} from './earlier-data.ts';
import {
  closeProposed,
  dropAllProposed,
  dropOldProposed,
  dropProposedFor,
  dropProposedOf,
  hasProposed,
  keepProposed,
  listProposed,
  oneProposed,
  PROPOSED_BUDGET_BYTES,
  PROPOSED_COLUMNS,
  PROPOSED_SCHEMA,
  takenBack,
  takenOver,
  type NewProposal,
  type ProposedAnswer,
  type ProposedRecord,
} from './proposed-data.ts';
import { allCopies, dropCopies, hasCopies, keepCopies, oneCopy, SHOWN_COLUMNS, SHOWN_SCHEMA, type ShownCopy } from './shown-notes.ts';
import { Database } from './sqlite-db.ts';
import { scrubFile, type ScrubAnswer } from './sqlite-scrub.ts';
import { WIDGET_NAME_PATTERN, WIDGET_REF_PATTERN } from './shared/types.ts';

export interface StoredData {
  /** JSON text as stored. */
  json: string;
  updatedAt: string;
  /** The user id of the person who wrote it, or null for a script or an agent. */
  by: string | null;
}

/** The row of the board's order (board_arranged): its day, the orders sent that day, and the order while there is one. */
export interface StoredArranged {
  day: string;
  writes: number;
  order: { entries: string; run: string; routineId: string; routineTitle: string; at: string } | null;
}

interface Row {
  json: string;
  updated_at: string;
  by_id: string | null;
}

interface WriteOptions {
  /** Who writes: a person's user id, or null for a script or an agent. */
  by?: string | null;
  /** What writes, for the contents it replaces (earlier-data.ts); left out, it is unknown. */
  writer?: DataWriter;
  /**
   * The `updatedAt` the write is based on, null for "nothing stored yet"; left out, the write
   * replaces whatever is there.
   */
  base?: string | null;
  /**
   * Whether the writer may still write, asked inside the transaction right before the write. False
   * writes nothing.
   */
  allowed: () => boolean;
}

type WriteResult =
  | { ok: true; updatedAt: string }
  | { ok: false; reason: 'changed'; current: StoredData | null }
  | { ok: false; reason: 'refused' }
  | { ok: false; reason: 'full'; used: number; limit: number };

/** What a row costs besides its JSON: its name, its times, the row itself. */
const ROW_BYTES = 100;
/** A user's data may take this much in all unless DATA_LIMIT_MB says otherwise. */
const DEFAULT_DATA_LIMIT_BYTES = 200 * 1024 * 1024;
/** The data of a widget that is in neither snapshot is deleted this long after it left. */
const GONE_DATA_KEPT_MS = 7 * 24 * 60 * 60 * 1000;
/** At most this many last answers of one query are kept for the owner, and as many for visitors, one per set of parameters, the newest. */
export const ANSWERS_PER_QUERY = 10;
/** All of a user's kept answers take at most this much. */
const ANSWERS_BUDGET_BYTES = 16 * 1024 * 1024;

/**
 * How many accounts' files are open at most: three descriptors each (the file, its log, its shared
 * memory) and about 130 KB, so 256 take 768 descriptors, below the 1,024 a container's processes get
 * by default (Node raises its own limit to the hard one, but a process need not), and about 32 MB.
 */
const OPEN_FILES = 256;

/**
 * An account's write-ahead log is written back into its file after this many pages (about 400 KB;
 * SQLite's own default of 1,000 pages leaves a 4 MB log beside every file that was written), and cut
 * to LOG_KEPT_BYTES when it starts anew. A write costs about as much either way (measured).
 */
const LOG_PAGES = 100;
const LOG_KEPT_BYTES = 64 * 1024;

/** How many statements each open file keeps prepared: more than the store's own SQL texts. */
const FILE_STATEMENTS = 64;

/** Whose question a kept answer answered: the owner's own board's, or a visitor's. */
type AnswerAsker = 'owner' | 'visitor';

/** A kept last answer of a query: its JSON (columns, rows, more) and when the database gave it. */
interface KeptAnswer {
  json: string;
  asOf: string;
}

/** A query as the snapshots have it, for keepAnswersOnly. */
export interface PresentQuery {
  widget: string;
  query: string;
  sqlHash: string;
}

interface StoreOptions {
  /** How much a user's data may take in all, in bytes. */
  limitBytes?: number;
  /** How much a user's kept answers may take (tests make it smaller). */
  answersBudgetBytes?: number;
  /** How much a user's earlier contents may take (tests make it smaller). */
  earlierBudgetBytes?: number;
  /** How much the contents proposed to a user may take (tests make it smaller). */
  proposedBudgetBytes?: number;
  /** The clock for when a widget's data was left behind, and for earlier contents (tests move it). */
  now?: () => number;
  /** Where a line goes about earlier contents that could not be kept. */
  log?: (line: string) => void;
  /** How many accounts' files are open at most (tests make it smaller). */
  openFiles?: number;
}

/** What a row of `json` counts toward the limit. */
export function rowBytes(json: string): number {
  return Buffer.byteLength(json, 'utf8') + ROW_BYTES;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS widget_data (
    widget     TEXT PRIMARY KEY,
    json       TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    by_id      TEXT,
    size       INTEGER,
    gone_since TEXT
  ) STRICT;

  -- The last answer of a widget's query, per set of parameters and whose question it was.
  -- \`sql_hash\` names the query's text, so that an answer of a changed query is
  -- never served.
  CREATE TABLE IF NOT EXISTS query_answers (
    widget   TEXT NOT NULL,
    query    TEXT NOT NULL,
    asker    TEXT NOT NULL,
    key      TEXT NOT NULL,
    sql_hash TEXT NOT NULL,
    answer   TEXT NOT NULL,
    as_of    TEXT NOT NULL,
    size     INTEGER NOT NULL,
    PRIMARY KEY (widget, query, asker, key)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS query_answers_age ON query_answers (asker, as_of);

  -- The Now zone: one row, the entries as JSON. No row means the user never had Now data.
  CREATE TABLE IF NOT EXISTS now_zone (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    entries    TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;

  -- Now: the lines each tile on the user's board said (board.setNow), as JSON, by its name or @owner/name.
  -- A tile without lines has no row.
  CREATE TABLE IF NOT EXISTS now_lines (
    widget     TEXT PRIMARY KEY,
    lines      TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;

  -- Now: the lines the user's own tiles say from a script or a job (bin/board now say), as JSON, by
  -- the tile's name: the tile's, shown to its owner and to everyone it is shared with. A tile without
  -- such lines has no row.
  CREATE TABLE IF NOT EXISTS tile_lines (
    widget     TEXT PRIMARY KEY,
    lines      TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;

  -- The board's order for one day, which the routine that arranges the board sent (arranged.ts): one
  -- row, for \`day\` (a date in the account's time zone); \`writes\`, how many orders were sent that day;
  -- the order itself (\`entries\`, the entries' keys as JSON), the run, the routine and its title then,
  -- and when, all NULL while that day has no order (none was sent, or it was dropped).
  CREATE TABLE IF NOT EXISTS board_arranged (
    id            INTEGER PRIMARY KEY CHECK (id = 1),
    day           TEXT NOT NULL,
    writes        INTEGER NOT NULL,
    entries       TEXT,
    run           TEXT,
    routine_id    TEXT,
    routine_title TEXT,
    at            TEXT
  ) STRICT;
${EARLIER_SCHEMA}${PROPOSED_SCHEMA}${SHOWN_SCHEMA}`;

/** The columns of each table of SCHEMA. */
const COLUMNS: Record<string, readonly string[]> = {
  widget_data: ['widget', 'json', 'updated_at', 'by_id', 'size', 'gone_since'],
  query_answers: ['widget', 'query', 'asker', 'key', 'sql_hash', 'answer', 'as_of', 'size'],
  now_zone: ['id', 'entries', 'updated_at'],
  now_lines: ['widget', 'lines', 'updated_at'],
  tile_lines: ['widget', 'lines', 'updated_at'],
  board_arranged: ['id', 'day', 'writes', 'entries', 'run', 'routine_id', 'routine_title', 'at'],
  ...EARLIER_COLUMNS,
  ...PROPOSED_COLUMNS,
  ...SHOWN_COLUMNS,
};

/** What a file's tables lack of SCHEMA's columns, such as "widget_data without by_id, size"; null when nothing. */
function missingColumns(db: DatabaseSync): string | null {
  const lacking: string[] = [];
  for (const [table, wanted] of Object.entries(COLUMNS)) {
    const columns = new Set((db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as { name: string }[]).map((c) => c.name));
    // A table that is not there yet is made by SCHEMA.
    if (columns.size === 0) continue;
    const missing = wanted.filter((name) => !columns.has(name));
    if (missing.length > 0) lacking.push(`${table} without ${missing.join(', ')}`);
  }
  return lacking.length > 0 ? lacking.join('; ') : null;
}

export class DataStore {
  readonly #dataDir: string;
  /** The open files, the one used longest ago first. */
  readonly #databases = new Map<string, DatabaseSync>();
  readonly #openFiles: number;
  /** Bytes each open user's rows take, counted once at open and kept up to date. */
  readonly #used = new Map<string, number>();
  /** Bytes each open user's kept answers take. */
  readonly #answerBytes = new Map<string, number>();
  /**
   * SQLite's data_version of each open user's file when its counts were taken: another process (the
   * admin CLI's import of an archive) changes it, and the counts are taken anew.
   */
  readonly #versions = new Map<string, number>();
  readonly #limit: number;
  readonly #answersBudget: number;
  readonly #earlierBudget: number;
  readonly #proposedBudget: number;
  readonly #log: (line: string) => void;
  /** Per open file: who wrote last in a tile that may not name them (earlier-data.ts). */
  readonly #unnamed = new Map<string, UnnamedWriters>();
  /** The threads that scrub a file now, ended when the store closes. */
  readonly #scrubbing = new Set<Worker>();
  readonly #now: () => number;
  /** Closed for good: a sweep that is going stops. */
  #closed = false;

  constructor(dataDir: string, options: StoreOptions = {}) {
    this.#dataDir = dataDir;
    this.#limit = options.limitBytes ?? DEFAULT_DATA_LIMIT_BYTES;
    this.#answersBudget = options.answersBudgetBytes ?? ANSWERS_BUDGET_BYTES;
    this.#earlierBudget = options.earlierBudgetBytes ?? EARLIER_BUDGET_BYTES;
    this.#proposedBudget = options.proposedBudgetBytes ?? PROPOSED_BUDGET_BYTES;
    this.#log = options.log ?? ((line) => console.error(line));
    this.#now = options.now ?? Date.now;
    this.#openFiles = options.openFiles ?? OPEN_FILES;
  }

  /** How many accounts' files are open now (tests). */
  get openFiles(): number {
    return this.#databases.size;
  }

  /** Whether the user's file is open now (tests). */
  isOpen(user: string): boolean {
    return this.#databases.has(user);
  }

  /** How much of the limit the user's data takes. */
  usage(user: string): { used: number; limit: number } {
    this.#fresh(user, this.#db(user));
    return { used: this.#used.get(user) ?? 0, limit: this.#limit };
  }

  /** Where a user's database lives. */
  pathFor(user: string): string {
    assertUser(user);
    return path.join(this.#dataDir, 'users', user, 'data.sqlite');
  }

  get(user: string, widget: string): StoredData | null {
    assertWidget(widget);
    const row = this.#db(user)
      .prepare('SELECT json, updated_at, by_id FROM widget_data WHERE widget = ?')
      .get(widget) as Row | undefined;
    return row ? { json: row.json, updatedAt: row.updated_at, by: row.by_id } : null;
  }

  /**
   * The widgets the user has data of, also data left behind by a widget that is gone (kept 7 days):
   * a copy taken from the library never gets such a name.
   */
  widgetsWithData(user: string): string[] {
    return (this.#db(user).prepare('SELECT widget FROM widget_data ORDER BY widget').all() as { widget: string }[]).map((r) => r.widget).slice(0, 1000);
  }

  /**
   * Replaces a widget's data, for the hub's own use and tests: no right to check, nobody recorded.
   * `json` must already be valid JSON text. Returns the new `updatedAt`.
   */
  set(user: string, widget: string, json: string): string {
    const result = this.write(user, widget, json, { allowed: () => true });
    if (!result.ok) throw new Error(`the data of ${widget} was not written: ${result.reason}`);
    return result.updatedAt;
  }

  /**
   * Writes a widget's data, with who wrote it, and only when `base` (if given) is still the stored
   * version; otherwise nothing changes and the current data comes back. The returned time is
   * strictly later than the previous one for this widget, so clients can order updates by it, and a
   * base names exactly one version.
   */
  write(user: string, widget: string, json: string, options: WriteOptions): WriteResult {
    return this.#write(user, widget, json, options, true);
  }

  /** `keep`: whether the contents it replaces are kept; without, only the data is written. */
  #write(user: string, widget: string, json: string, options: WriteOptions, keep: boolean): WriteResult {
    assertWidget(widget);
    const db = this.#db(user);
    db.exec('BEGIN IMMEDIATE');
    try {
      this.#fresh(user, db);
      const previous = db.prepare('SELECT json, updated_at, by_id, size FROM widget_data WHERE widget = ?').get(widget) as (Row & { size: number }) | undefined;
      if (!options.allowed()) {
        db.exec('COMMIT');
        return { ok: false, reason: 'refused' };
      }
      if (options.base !== undefined && options.base !== (previous?.updated_at ?? null)) {
        db.exec('COMMIT');
        return { ok: false, reason: 'changed', current: previous ? { json: previous.json, updatedAt: previous.updated_at, by: previous.by_id } : null };
      }
      const size = rowBytes(json);
      const before = previous?.size ?? 0;
      const used = this.#used.get(user) ?? 0;
      if (size > before && used - before + size > this.#limit) {
        db.exec('COMMIT');
        return { ok: false, reason: 'full', used, limit: this.#limit };
      }
      let time = Date.now();
      if (previous) {
        const last = Date.parse(previous.updated_at);
        if (Number.isFinite(last) && time <= last) time = last + 1;
      }
      const updatedAt = new Date(time).toISOString();
      if (keep) {
        db.exec('SAVEPOINT earlier');
        try {
          keepBefore(db, {
            widget,
            previous,
            json,
            updatedAt,
            by: options.by ?? null,
            writer: options.writer ?? UNKNOWN_WRITER,
            owner: user,
            now: this.#now(),
            budgetBytes: this.#earlierBudget,
            unnamed: this.#unnamedOf(user),
          });
          db.exec('RELEASE earlier');
        } catch (error) {
          // The data itself is written all the same: who wrote it is then unknown. The error's text could
          // quote the contents, so only its kind is said.
          this.#log(`data.earlier-not-kept @${user} ${widget}: ${(error as { errstr?: string }).errstr ?? (error as Error).name}`);
          this.#unnamedOf(user).delete(widget);
          // Some errors of the file (a full disk) end the whole transaction.
          if (!db.isTransaction) return this.#write(user, widget, json, options, false);
          db.exec('ROLLBACK TO earlier');
          db.exec('RELEASE earlier');
        }
      }
      // A widget that is written is there: whatever said it was gone is over.
      db.prepare(
        `INSERT INTO widget_data (widget, json, updated_at, by_id, size, gone_since) VALUES (?, ?, ?, ?, ?, NULL)
         ON CONFLICT (widget) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at, by_id = excluded.by_id,
           size = excluded.size, gone_since = NULL`,
      ).run(widget, json, updatedAt, options.by ?? null, size);
      db.exec('COMMIT');
      this.#used.set(user, used - before + size);
      return { ok: true, updatedAt };
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  #unnamedOf(user: string): UnnamedWriters {
    let writers = this.#unnamed.get(user);
    if (!writers) this.#unnamed.set(user, (writers = new Map()));
    return writers;
  }

  // --- earlier contents (earlier-data.ts) ---------------------------------------------------------

  /** What a widget's data was before its last changes, the newest first: when, by whom and what changed, never the contents. */
  earlier(user: string, widget: string): EarlierRecord[] {
    assertWidget(widget);
    return listEarlier(this.#db(user), widget, this.#now());
  }

  /** One of them with its contents (JSON text), to be put back; null when it is gone. */
  earlierContents(user: string, widget: string, id: number): (EarlierRecord & { json: string }) | null {
    assertWidget(widget);
    return oneEarlier(this.#db(user), widget, id, this.#now());
  }

  /** What the writers `counts` admits changed in the widget's data since a time (changesSince, earlier-data.ts). */
  changesSince(user: string, widget: string, since: string, counts: (writer: EarlierRecord['writer']) => boolean): ReturnType<typeof changesSince> {
    assertWidget(widget);
    return changesSince(this.#db(user), widget, since, this.#now(), counts);
  }

  /** What undoing a run's change of the widget's data would put back (beforeRun, earlier-data.ts). */
  beforeRun(user: string, widget: string, run: string, by: string | null): ReturnType<typeof beforeRun> {
    assertWidget(widget);
    return beforeRun(this.#db(user), widget, run, by, this.#now());
  }

  /** What a run changed in the widget's data (changesOfRun, earlier-data.ts); null when nothing is kept of it. */
  changesOfRun(user: string, widget: string, run: string, by: string | null): ReturnType<typeof changesOfRun> {
    assertWidget(widget);
    return changesOfRun(this.#db(user), widget, run, by, this.#now());
  }

  /** How a run's change of the widget's data stands: still to be undone, put back, or no longer kept. */
  runStands(user: string, widget: string, run: string, by: string | null): ReturnType<typeof runStands> {
    assertWidget(widget);
    return runStands(this.#db(user), widget, run, by, this.#now());
  }

  /** Who wrote what the widget's data is now; null when that is not known. */
  presentWriter(user: string, widget: string): ReturnType<typeof presentWriter> {
    assertWidget(widget);
    return presentWriter(this.#db(user), widget);
  }

  /** Deletes a widget's earlier contents, their bytes included; its data stays. Returns how many went. */
  dropEarlier(user: string, widget: string): number {
    assertWidget(widget);
    const db = this.#db(user);
    const gone = transaction(db, () => dropEarlier(db, widget));
    if (gone > 0) this.#emptyLog(db);
    return gone;
  }

  // --- proposed contents (proposed-data.ts) -------------------------------------------------------

  /** Keeps contents proposed to the user for one of their tiles, or one shared with them. */
  propose(user: string, made: NewProposal): { id: number; replaced: number } {
    const db = this.#db(user);
    return transaction(db, () => keepProposed(db, made, this.#now(), this.#proposedBudget));
  }

  /** What was proposed to the user, the newest first, without the contents. */
  proposed(user: string): ProposedRecord[] {
    return listProposed(this.#db(user), this.#now());
  }

  /** One of them, with its contents (JSON text) while it waits; null when it is not kept. */
  proposedContents(user: string, id: number): (ProposedRecord & { json: string | null }) | null {
    return oneProposed(this.#db(user), id, this.#now());
  }

  /** The user took it over (`taken`: what the write stored, and the row of what was there before). Its contents go, their bytes included. */
  proposedTaken(user: string, id: number, taken: { at: string; earlier: number | null }): void {
    const db = this.#db(user);
    if (takenOver(db, id, taken)) this.#emptyLog(db);
  }

  /** What was there before one that was taken over is there again. */
  proposedBack(user: string, id: number): void {
    takenBack(this.#db(user), id);
  }

  /** One that waits is answered without being taken over, or its tile is gone: its contents go, their bytes included. False when it no longer waited. */
  proposedClosed(user: string, id: number, state: ProposedAnswer | 'gone'): boolean {
    const db = this.#db(user);
    const closed = closeProposed(db, id, state);
    if (closed) this.#emptyLog(db);
    return closed;
  }

  // --- notes shown to others (shown-notes.ts) -----------------------------------------------------

  /** One copy of what the user shows, in the words of this hash; null when there is none. */
  shownCopy(user: string, entry: string, sha: string): ShownCopy | null {
    return oneCopy(this.#db(user), entry, sha);
  }

  /** Every copy of what the user shows. */
  shownCopies(user: string): ShownCopy[] {
    return allCopies(this.#db(user));
  }

  /** Keeps `copies` beside those there are, and deletes every one that is not in `wanted` (`<entry> <sha>`), its bytes included. */
  setShownCopies(user: string, copies: readonly ShownCopy[], wanted: readonly string[]): void {
    const db = this.#db(user);
    const gone = transaction(db, () => {
      keepCopies(db, copies);
      return dropCopies(db, wanted);
    });
    if (gone > 0) this.#emptyLog(db);
  }

  /** Accounts whose file holds a copy of anything: one file at a time, the loop let run between them. */
  async withShownCopies(): Promise<string[]> {
    const names = await fs.promises.readdir(path.join(this.#dataDir, 'users')).catch(() => [] as string[]);
    const found: string[] = [];
    for (const user of names) {
      if (this.#closed) break;
      if (USER_ID_PATTERN.test(user) && this.#inFile(user, (db) => (hasCopies(db) && db.prepare('SELECT 1 FROM shown_notes LIMIT 1').get() ? 1 : 0)) > 0) found.push(user);
      await new Promise((resolve) => setImmediate(resolve));
    }
    return found;
  }

  /**
   * Deletes what is older than earlier contents and proposed ones are kept, in every account's file, also
   * of accounts nobody writes to any more: one file at a time, the loop let run between them. Returns how
   * many went.
   */
  async sweepEarlier(): Promise<number> {
    const names = await fs.promises.readdir(path.join(this.#dataDir, 'users')).catch(() => [] as string[]);
    let gone = 0;
    for (const user of names) {
      if (this.#closed) break;
      if (USER_ID_PATTERN.test(user)) gone += this.#inFile(user, (db) => (hasTables(db) ? dropOld(db, this.#now()) : 0) + (hasProposed(db) ? dropOldProposed(db, this.#now()) : 0));
      await new Promise((resolve) => setImmediate(resolve));
    }
    return gone;
  }

  /**
   * The last writer of `widget`'s data becomes nobody where it is one of
   * `persons`, whose yes to the tile just ended, and so do they among its earlier contents; the data
   * and its version stay as they are. Returns whether it was one of them.
   */
  forgetWriters(user: string, widget: string, persons: readonly string[]): boolean {
    assertWidget(widget);
    if (persons.length === 0) return false;
    const db = this.#db(user);
    this.#unnamed.get(user)?.delete(widget);
    const changed = transaction(db, () => ({
      last: db.prepare('UPDATE widget_data SET by_id = NULL WHERE widget = ? AND by_id IN (SELECT value FROM json_each(?))').run(widget, JSON.stringify(persons)).changes > 0,
      named: forgetNames(db, persons, widget),
    }));
    // The log still holds the rows as they were.
    if (changed.last || changed.named.earlier + changed.named.present > 0) this.#emptyLog(db);
    return changed.last;
  }

  /** The file's log written back and emptied, unless another connection holds it: tried once, without waiting. */
  #emptyLog(db: DatabaseSync): void {
    try {
      db.exec('PRAGMA busy_timeout = 0');
      db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    } catch {
      // Held: the log is written back and cut later, as after any write.
    } finally {
      db.exec('PRAGMA busy_timeout = 2000');
    }
  }

  /**
   * The widgets of the user's two snapshots, after an upload: the data
   * of every other widget is marked as left behind, from now; the data of one that is back loses
   * the mark; and data left behind more than 7 days ago is deleted. Returns the widgets whose data
   * was deleted.
   *
   * Only rows without a mark are looked at to mark them, and only the named widgets to clear one, so
   * the cost does not grow with the rows that were left behind.
   */
  keepOnly(user: string, present: Iterable<string>): string[] {
    const db = this.#db(user);
    const names = JSON.stringify([...new Set(present)].filter((name) => WIDGET_NAME_PATTERN.test(name)));
    const now = new Date(this.#now()).toISOString();
    const cutoff = new Date(this.#now() - GONE_DATA_KEPT_MS).toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE widget_data SET gone_since = ? WHERE gone_since IS NULL AND widget NOT IN (SELECT value FROM json_each(?))').run(now, names);
      db.prepare('UPDATE widget_data SET gone_since = NULL WHERE widget IN (SELECT value FROM json_each(?)) AND gone_since IS NOT NULL').run(names);
      const gone = db.prepare('SELECT widget, size FROM widget_data WHERE gone_since IS NOT NULL AND gone_since <= ?').all(cutoff) as { widget: string; size: number }[];
      db.prepare('DELETE FROM widget_data WHERE gone_since IS NOT NULL AND gone_since <= ?').run(cutoff);
      dropTiles(db, gone.map((row) => row.widget));
      dropProposedFor(db, gone.map((row) => row.widget));
      dropOld(db, this.#now());
      dropOldProposed(db, this.#now());
      // An own tile's lines in Now go at once with the tile: they are said again by its code alone.
      // Those of other people's tiles (`@owner/name`) go when the board is read (NowLines.list).
      db.prepare("DELETE FROM now_lines WHERE widget NOT LIKE '@%' AND widget NOT IN (SELECT value FROM json_each(?))").run(names);
      db.prepare('DELETE FROM tile_lines WHERE widget NOT IN (SELECT value FROM json_each(?))').run(names);
      db.exec('COMMIT');
      const freed = gone.reduce((sum, row) => sum + (row.size ?? 0), 0);
      if (freed > 0) this.#used.set(user, Math.max(0, (this.#used.get(user) ?? 0) - freed));
      return gone.map((row) => row.widget);
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  /**
   * Keeps `json` as the last answer of `widget`'s query `query` for the parameters `key`, asked by
   * `asker`. Of one query, only the ANSWERS_PER_QUERY newest sets of parameters of the owner and as
   * many of visitors stay. When the user's kept answers would take more than their budget, the oldest
   * go first, visitors' before the owner's own; an answer larger than the whole budget is not kept
   * (false). Nothing here counts toward the limit for stored data.
   */
  keepAnswer(user: string, widget: string, query: string, key: string, sqlHash: string, json: string, asOf: string, asker: AnswerAsker = 'owner'): boolean {
    assertWidget(widget);
    const db = this.#db(user);
    const size = rowBytes(json);
    if (size > this.#answersBudget) return false;
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous = db.prepare('SELECT size FROM query_answers WHERE widget = ? AND query = ? AND asker = ? AND key = ?').get(widget, query, asker, key) as { size: number } | undefined;
      let bytes = (this.#answerBytes.get(user) ?? 0) - (previous?.size ?? 0) + size;
      db.prepare(
        `INSERT INTO query_answers (widget, query, asker, key, sql_hash, answer, as_of, size) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (widget, query, asker, key) DO UPDATE SET sql_hash = excluded.sql_hash, answer = excluded.answer, as_of = excluded.as_of, size = excluded.size`,
      ).run(widget, query, asker, key, sqlHash, json, asOf, size);
      const older = db
        .prepare('SELECT key, size FROM query_answers WHERE widget = ? AND query = ? AND asker = ? ORDER BY as_of DESC, key LIMIT -1 OFFSET ?')
        .all(widget, query, asker, ANSWERS_PER_QUERY) as { key: string; size: number }[];
      for (const row of older) {
        db.prepare('DELETE FROM query_answers WHERE widget = ? AND query = ? AND asker = ? AND key = ?').run(widget, query, asker, row.key);
        bytes -= row.size;
      }
      // Over the budget: the oldest go, visitors' first, never the one just kept.
      for (const kind of ['visitor', 'owner'] as const) {
        if (bytes <= this.#answersBudget) break;
        const rows = db
          .prepare('SELECT widget, query, key, size FROM query_answers WHERE asker = ? ORDER BY as_of, rowid')
          .all(kind) as { widget: string; query: string; key: string; size: number }[];
        for (const row of rows) {
          if (bytes <= this.#answersBudget) break;
          if (kind === asker && row.widget === widget && row.query === query && row.key === key) continue;
          db.prepare('DELETE FROM query_answers WHERE widget = ? AND query = ? AND asker = ? AND key = ?').run(row.widget, row.query, kind, row.key);
          bytes -= row.size;
        }
      }
      db.exec('COMMIT');
      this.#answerBytes.set(user, Math.max(0, bytes));
      return true;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  /**
   * The newest last answer kept for these parameters of this query, while its SQL is still
   * `sqlHash`, whoever asked it; null when there is none.
   */
  lastAnswer(user: string, widget: string, query: string, key: string, sqlHash: string): KeptAnswer | null {
    assertWidget(widget);
    const row = this.#db(user)
      .prepare('SELECT answer, as_of FROM query_answers WHERE widget = ? AND query = ? AND key = ? AND sql_hash = ? ORDER BY as_of DESC LIMIT 1')
      .get(widget, query, key, sqlHash) as { answer: string; as_of: string } | undefined;
    return row ? { json: row.answer, asOf: row.as_of } : null;
  }

  /**
   * After an upload: the kept answers of every query that is in neither snapshot, with the SQL it
   * has there, are deleted at once (they are kept as long as the widget is in a
   * snapshot). Returns how many were deleted.
   */
  keepAnswersOnly(user: string, present: readonly PresentQuery[]): number {
    const db = this.#db(user);
    const keep = JSON.stringify(present.map((q) => `${q.widget}\n${q.query}\n${q.sqlHash}`));
    db.exec('BEGIN IMMEDIATE');
    try {
      const gone = db
        .prepare("SELECT widget, query, asker, key, size FROM query_answers WHERE widget || char(10) || query || char(10) || sql_hash NOT IN (SELECT value FROM json_each(?))")
        .all(keep) as { widget: string; query: string; asker: string; key: string; size: number }[];
      for (const row of gone) db.prepare('DELETE FROM query_answers WHERE widget = ? AND query = ? AND asker = ? AND key = ?').run(row.widget, row.query, row.asker, row.key);
      db.exec('COMMIT');
      const freed = gone.reduce((sum, row) => sum + row.size, 0);
      if (freed > 0) this.#answerBytes.set(user, Math.max(0, (this.#answerBytes.get(user) ?? 0) - freed));
      return gone.length;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  /** How many last answers are kept for the user, and their bytes, in all and for the owner's own questions (tests and the account's view). */
  answerUsage(user: string): { count: number; bytes: number; owner: number } {
    const row = this.#db(user)
      .prepare("SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS bytes, COALESCE(SUM(asker = 'owner'), 0) AS owner FROM query_answers")
      .get() as { count: number; bytes: number; owner: number };
    return { count: row.count, bytes: row.bytes, owner: row.owner };
  }

  /** The user's Now entries as stored (JSON text), or null when the user never had Now data. */
  getNow(user: string): string | null {
    const row = this.#db(user).prepare('SELECT entries FROM now_zone WHERE id = 1').get() as { entries: string } | undefined;
    return row?.entries ?? null;
  }

  /** Replaces the Now entries. */
  setNow(user: string, entries: string): void {
    const now = new Date().toISOString();
    this.#db(user)
      .prepare(
        `INSERT INTO now_zone (id, entries, updated_at) VALUES (1, ?, ?)
         ON CONFLICT (id) DO UPDATE SET entries = excluded.entries, updated_at = excluded.updated_at`,
      )
      .run(entries, now);
  }

  /** Every tile's lines in Now as stored (JSON text), by widget. */
  getNowLines(user: string): Map<string, string> {
    const rows = this.#db(user).prepare('SELECT widget, lines FROM now_lines').all() as { widget: string; lines: string }[];
    return new Map(rows.map((row) => [row.widget, row.lines]));
  }

  /** Replaces a tile's lines in Now; null takes them away. */
  setNowLines(user: string, widget: string, lines: string | null): void {
    if (!WIDGET_REF_PATTERN.test(widget)) assertWidget(widget);
    const db = this.#db(user);
    if (lines === null) {
      db.prepare('DELETE FROM now_lines WHERE widget = ?').run(widget);
      return;
    }
    db.prepare(
      `INSERT INTO now_lines (widget, lines, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (widget) DO UPDATE SET lines = excluded.lines, updated_at = excluded.updated_at`,
    ).run(widget, lines, new Date(this.#now()).toISOString());
  }

  /** The lines the user's own tiles say from a script (JSON text), by widget. */
  getTileLines(user: string): Map<string, string> {
    const rows = this.#db(user).prepare('SELECT widget, lines FROM tile_lines').all() as { widget: string; lines: string }[];
    return new Map(rows.map((row) => [row.widget, row.lines]));
  }

  /** Replaces the lines a tile of the user says from a script; null takes them away. */
  setTileLines(user: string, widget: string, lines: string | null): void {
    assertWidget(widget);
    const db = this.#db(user);
    if (lines === null) {
      db.prepare('DELETE FROM tile_lines WHERE widget = ?').run(widget);
      return;
    }
    db.prepare(
      `INSERT INTO tile_lines (widget, lines, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (widget) DO UPDATE SET lines = excluded.lines, updated_at = excluded.updated_at`,
    ).run(widget, lines, new Date(this.#now()).toISOString());
  }

  /**
   * A widget's stored data reduced to its key `setup`, as `{ setup }`, when that is an object (setupDone
   * in shared/setup.ts reads which steps are done from it), read in SQLite so that the rest of the data
   * is never loaded; null otherwise.
   */
  setupMarks(user: string, widget: string): unknown {
    assertWidget(widget);
    const row = this.#db(user)
      .prepare("SELECT json_extract(json, '$.setup') AS setup FROM widget_data WHERE widget = ? AND json_valid(json) AND json_type(json, '$.setup') = 'object'")
      .get(widget) as { setup: string } | undefined;
    if (!row) return null;
    try {
      return { setup: JSON.parse(row.setup) as unknown };
    } catch {
      return null;
    }
  }

  /** The board's order for a day as stored (arranged.ts reads it), or null when there is no row. */
  getArranged(user: string): StoredArranged | null {
    const row = this.#db(user).prepare('SELECT day, writes, entries, run, routine_id, routine_title, at FROM board_arranged WHERE id = 1').get() as
      | { day: string; writes: number; entries: string | null; run: string | null; routine_id: string | null; routine_title: string | null; at: string | null }
      | undefined;
    if (!row) return null;
    const order =
      row.entries !== null && row.run !== null && row.routine_id !== null && row.routine_title !== null && row.at !== null
        ? { entries: row.entries, run: row.run, routineId: row.routine_id, routineTitle: row.routine_title, at: row.at }
        : null;
    return { day: row.day, writes: row.writes, order };
  }

  /** Replaces the row of the board's order: a day, its count of writes, and its order or none; null deletes the row. */
  setArranged(user: string, value: StoredArranged | null): void {
    if (value === null) {
      this.#db(user).prepare('DELETE FROM board_arranged').run();
      return;
    }
    const o = value.order;
    this.#db(user)
      .prepare(
        `INSERT INTO board_arranged (id, day, writes, entries, run, routine_id, routine_title, at) VALUES (1, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET day = excluded.day, writes = excluded.writes, entries = excluded.entries, run = excluded.run,
           routine_id = excluded.routine_id, routine_title = excluded.routine_title, at = excluded.at`,
      )
      .run(value.day, value.writes, o?.entries ?? null, o?.run ?? null, o?.routineId ?? null, o?.routineTitle ?? null, o?.at ?? null);
  }

  /** Whether the user has any stored widget data or Now zone entries. */
  hasUserData(user: string): boolean {
    const file = this.pathFor(user);
    if (!fs.existsSync(file) && !this.#databases.has(user)) return false;
    const db = this.#db(user);
    return Boolean(db.prepare('SELECT 1 FROM widget_data LIMIT 1').get() || db.prepare('SELECT 1 FROM now_zone LIMIT 1').get());
  }

  /**
   * Exports all stored widget data and the Now zone of one user.
   * Query answer caches are transient and omitted. Does not create a database file if none exists.
   */
  exportUserData(user: string): {
    widgets: { widget: string; json: string; updatedAt: string; bySelf: boolean; goneSince: string | null }[];
    nowZone: { entries: string; updatedAt: string } | null;
  } {
    const file = this.pathFor(user);
    if (!fs.existsSync(file) && !this.#databases.has(user)) return { widgets: [], nowZone: null };
    const db = this.#db(user);
    const widgetRows = db
      .prepare('SELECT widget, json, updated_at, by_id, gone_since FROM widget_data ORDER BY widget')
      .all() as { widget: string; json: string; updated_at: string; by_id: string | null; gone_since: string | null }[];
    const nowRow = db.prepare('SELECT entries, updated_at FROM now_zone WHERE id = 1').get() as
      | { entries: string; updated_at: string }
      | undefined;
    return {
      widgets: widgetRows.map((row) => ({
        widget: row.widget,
        json: row.json,
        updatedAt: row.updated_at,
        bySelf: row.by_id === user,
        goneSince: row.gone_since,
      })),
      nowZone: nowRow ? { entries: nowRow.entries, updatedAt: nowRow.updated_at } : null,
    };
  }

  /** The data limit of every account, in bytes as rows count them. */
  get limitBytes(): number {
    return this.#limit;
  }

  /**
   * Replaces a user's stored widget data and Now zone with an archive's, in one transaction, and only
   * within the data limit: nothing changes when it would pass it.
   * Rows written since `keepSince` (by the imported workspace's own runner, which starts before the
   * hub's rows are imported) are kept over the archive's.
   */
  importUserData(
    user: string,
    data: {
      widgets: readonly { widget: string; json: string; updatedAt: string; bySelf: boolean; goneSince: string | null }[];
      nowZone: { entries: string; updatedAt: string } | null;
    },
    keepSince: string | null = null,
  ): { kept: string[] } {
    for (const item of data.widgets) assertWidget(item.widget);
    const db = this.#db(user);
    db.exec('BEGIN IMMEDIATE');
    try {
      const kept = keepSince
        ? (db.prepare('SELECT widget FROM widget_data WHERE updated_at >= ? ORDER BY widget').all(keepSince) as { widget: string }[]).map((r) => r.widget)
        : [];
      const keep = new Set(kept);
      let total = keepSince ? (db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM widget_data WHERE updated_at >= ?').get(keepSince) as { n: number }).n : 0;
      for (const item of data.widgets) if (!keep.has(item.widget)) total += rowBytes(item.json);
      if (total > this.#limit) throw new Error(`the stored widget data (${total} bytes) exceeds this server's data limit (${this.#limit} bytes)`);
      if (keepSince) db.prepare('DELETE FROM widget_data WHERE updated_at < ?').run(keepSince);
      else db.prepare('DELETE FROM widget_data').run();
      db.prepare('DELETE FROM query_answers').run();
      // What the replaced data was before goes with it, and an archive holds none.
      dropAll(db);
      // What was proposed was made from the data that is replaced.
      dropAllProposed(db);
      // The notes it showed are those of the replaced workspace.
      dropCopies(db, []);
      this.#unnamed.delete(user);
      const insertWidget = db.prepare('INSERT INTO widget_data (widget, json, updated_at, by_id, size, gone_since) VALUES (?, ?, ?, ?, ?, ?)');
      for (const item of data.widgets) {
        if (keep.has(item.widget)) continue;
        insertWidget.run(item.widget, item.json, item.updatedAt, item.bySelf ? user : null, rowBytes(item.json), item.goneSince);
      }
      // A day's order of the board is the replaced board's: it goes, and an archive holds none.
      db.prepare('DELETE FROM board_arranged').run();
      const nowRow = db.prepare('SELECT updated_at FROM now_zone WHERE id = 1').get() as { updated_at: string } | undefined;
      if (!(keepSince && nowRow && nowRow.updated_at >= keepSince)) {
        db.prepare('DELETE FROM now_zone').run();
        if (data.nowZone) db.prepare('INSERT INTO now_zone (id, entries, updated_at) VALUES (1, ?, ?)').run(data.nowZone.entries, data.nowZone.updatedAt);
      }
      db.exec('COMMIT');
      this.#count(user, db);
      return { kept };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  /**
   * A deleted account's file is closed and deleted, with what this store
   * keeps of it in memory. A later call for it would make a new, empty file; the deletion removes the
   * account's folder after this, and forgets it again at its last step.
   */
  forgetAccount(user: string): void {
    assertUser(user);
    // The file is deleted next: nothing of it is written back.
    this.#close(user, false);
    const file = this.pathFor(user);
    for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(`${file}${suffix}`, { force: true });
  }

  /**
   * For a deleted account: other accounts' data that names `person` as its last writer, or among its
   * earlier contents, names nobody instead; the data and its versions stay. What an assistant proposed
   * for a tile of `person` goes. Done in pieces, one account's file at a time with the
   * loop let run between them, so that no deletion holds the hub. `owners` first (those whose tiles
   * the person could write, found before the person's rows went), then, with `everywhere`, every
   * other account's file that exists (a share that ended earlier left the name where the person wrote
   * then). Only files that exist are opened (one that is not open here is opened for this alone). A
   * file it changed is scrubbed (#scrub), so that its bytes hold the name no more; `held` are those
   * another connection held back, which the deletion tries again. Returns how many rows changed and
   * how long the longest piece held the loop.
   */
  async forgetWriter(
    person: string,
    owners: readonly string[],
    everywhere: boolean,
  ): Promise<{ changed: number; longestMs: number; held: string[]; large: { user: string; bytes: number }[] }> {
    assertUser(person);
    let changed = 0;
    let longestMs = 0;
    const held: string[] = [];
    // Files too large to be written anew (their log emptied only).
    const large: { user: string; bytes: number }[] = [];
    const done = new Set<string>([person]);
    const piece = async (user: string): Promise<void> => {
      if (done.has(user) || !USER_ID_PATTERN.test(user)) return;
      done.add(user);
      const started = performance.now();
      const rows = this.#forgetWriterOf(person, user);
      longestMs = Math.max(longestMs, performance.now() - started);
      changed += rows;
      if (rows > 0) {
        const answer = await this.scrub(user);
        if (answer === 'busy') held.push(user);
        else if (answer.startsWith('large: ')) large.push({ user, bytes: Number(answer.slice('large: '.length)) });
      }
      await new Promise((resolve) => setImmediate(resolve));
    };
    for (const owner of owners) await piece(owner);
    if (everywhere) {
      let names: string[] = [];
      try {
        names = await fs.promises.readdir(path.join(this.#dataDir, 'users'));
      } catch {
        names = [];
      }
      for (const user of names) await piece(user);
    }
    return { changed, longestMs, held, large };
  }

  #forgetWriterOf(person: string, user: string): number {
    this.#unnamed.delete(user);
    return this.#inFile(user, (db) =>
      // The rows' earlier bytes are overwritten, not only freed.
      secureDelete(db, () => {
        const last = Number(db.prepare('UPDATE widget_data SET by_id = NULL WHERE by_id = ?').run(person).changes);
        const named = forgetNames(db, [person], null);
        // Both tables name the writer of the same contents.
        return Math.max(last, named.present) + named.earlier + dropProposedOf(db, person);
      }),
    );
  }

  /** Runs `fn` on the user's file if it exists, on a connection of its own when the file is not open here; 0 when it cannot. */
  #inFile(user: string, fn: (db: DatabaseSync) => number): number {
    if (!fs.existsSync(this.pathFor(user))) return 0;
    const open = this.#databases.get(user);
    let db: DatabaseSync | null = open ?? null;
    try {
      if (!db) {
        db = new DatabaseSync(this.pathFor(user));
        db.exec('PRAGMA busy_timeout = 2000; PRAGMA secure_delete = ON;');
      }
      return fn(db);
    } catch {
      // A file another step removed meanwhile, one that is not a database, or one whose widget_data
      // has no `by_id` (which #db refuses to open): nothing of the person in it.
      return 0;
    } finally {
      if (!open) db?.close();
    }
  }

  /**
   * The account's data file written anew
   * without its freed space and its log emptied, in a thread of its own (sqlite-scrub.ts), never for an
   * account that does not stand. `busy` while another connection holds it; the deletion tries again.
   */
  async scrub(user: string): Promise<ScrubAnswer> {
    assertUser(user);
    if (!accountStands(this.#dataDir, user)) return 'gone';
    return scrubFile(this.pathFor(user), this.#scrubbing);
  }

  close(): void {
    this.#closed = true;
    for (const worker of this.#scrubbing) void worker.terminate();
    this.#scrubbing.clear();
    for (const user of [...this.#databases.keys()]) this.#close(user);
  }

  /**
   * Closes the user's file, if it is open, and forgets what this store keeps of it. Its log is written
   * back and emptied first (`emptyLog`) unless another connection reads the file: tried once, without
   * waiting, as the log is cut at its next start anyway.
   */
  #close(user: string, emptyLog = true): void {
    const db = this.#databases.get(user);
    if (db) {
      try {
        if (emptyLog) {
          db.exec('PRAGMA busy_timeout = 0');
          db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
        }
      } catch {
        // Held by another connection, or already closed.
      }
      try {
        db.close();
      } catch {
        // Already closed.
      }
    }
    this.#databases.delete(user);
    this.#used.delete(user);
    this.#answerBytes.delete(user);
    this.#versions.delete(user);
    this.#unnamed.delete(user);
  }

  /**
   * While more than #openFiles are open: the file used longest ago is closed, but never `opened` (the
   * one just opened) nor one in a transaction.
   */
  #closeOldest(opened: string): void {
    for (const [user, db] of this.#databases) {
      if (this.#databases.size <= this.#openFiles) return;
      if (user !== opened && !db.isTransaction) this.#close(user);
    }
  }

  #db(user: string): DatabaseSync {
    const open = this.#databases.get(user);
    if (open) {
      // Used last now.
      this.#databases.delete(user);
      this.#databases.set(user, open);
      return open;
    }
    // An account that is deleted or being deleted gets no file: what is read is empty, what is
    // written goes nowhere (an empty database in memory, kept by nobody). Otherwise a read would make
    // the file, and a late request would bring the folder back.
    if (!accountStands(this.#dataDir, user)) {
      const gone = new DatabaseSync(':memory:');
      gone.exec(SCHEMA);
      return gone;
    }
    const file = this.pathFor(user);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new Database(file, { statements: FILE_STATEMENTS });
    // A file whose tables lack what this store writes is not opened, and nothing of it is changed.
    let missing: string | null;
    try {
      db.exec('PRAGMA busy_timeout = 2000;');
      missing = missingColumns(db);
    } catch (error) {
      db.close();
      throw error;
    }
    if (missing) {
      db.close();
      throw new Error(`users/${user}/data.sqlite has another form than this hub writes (${missing}); it was not opened, and nothing in it was changed`);
    }
    // What a write frees is overwritten, so that a deletion's change leaves nothing of the name in a
    // file too large to be written anew. The log is written back every LOG_PAGES pages and then cut to
    // LOG_KEPT_BYTES, so that an account's file and its log take little more than its rows.
    db.exec(`PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON; PRAGMA wal_autocheckpoint = ${LOG_PAGES}; PRAGMA journal_size_limit = ${LOG_KEPT_BYTES};`);
    db.exec(SCHEMA);
    // The two indexes of `size` are for #count, at every opening of the file: `size` lies behind the
    // contents in its row, so a sum over the tables reads the whole file.
    db.exec(`
      CREATE INDEX IF NOT EXISTS widget_data_gone ON widget_data (gone_since) WHERE gone_since IS NOT NULL;
      CREATE INDEX IF NOT EXISTS widget_data_present ON widget_data (widget) WHERE gone_since IS NULL;
      CREATE INDEX IF NOT EXISTS widget_data_size ON widget_data (size);
      CREATE INDEX IF NOT EXISTS query_answers_size ON query_answers (asker, size);
    `);
    this.#count(user, db);
    this.#databases.set(user, db);
    this.#closeOldest(user);
    return db;
  }

  #count(user: string, db: DatabaseSync): void {
    // The kept answers of queries have a budget of their own.
    this.#used.set(user, (db.prepare('SELECT COALESCE(SUM(size), 0) AS used FROM widget_data').get() as { used: number }).used);
    this.#answerBytes.set(user, (db.prepare('SELECT COALESCE(SUM(size), 0) AS used FROM query_answers').get() as { used: number }).used);
    this.#versions.set(user, (db.prepare('PRAGMA data_version').get() as { data_version: number }).data_version);
  }

  /** The counts taken anew when another process changed the file since. */
  #fresh(user: string, db: DatabaseSync): void {
    const version = (db.prepare('PRAGMA data_version').get() as { data_version: number }).data_version;
    if (version !== this.#versions.get(user)) this.#count(user, db);
  }
}

function assertUser(user: string): void {
  if (!USER_ID_PATTERN.test(user)) throw new Error(`invalid user id: ${JSON.stringify(user)}`);
}

function assertWidget(widget: string): void {
  if (!WIDGET_NAME_PATTERN.test(widget)) throw new Error(`invalid widget name: ${JSON.stringify(widget)}`);
}
