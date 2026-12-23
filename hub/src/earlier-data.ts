// What a tile's data was before: the two tables of an account's data.sqlite that make a change of a
// tile's contents something that can be undone. store.ts calls this module inside its own
// transactions; nothing else writes these tables.
//
// - `earlier_data`: contents that were replaced, each with the change that replaced them: when, by
//   whom, by what kind of writer, in which run, and what it changed (rules/data-changes.ts).
// - `data_writers`: who wrote the present contents of a tile, for as long as `updated_at` is that of
//   the contents. Where it is not (another process wrote them, or an earlier version of the hub), the
//   writer is unknown.
//
// Not every write is a change of its own. The contents before a write are kept, unless
// - nothing changed; the contents then still count as written by whoever wrote them first; or
// - a script or another system replaces what a script or another system wrote: such data comes again
//   by itself, and its copies (pictures, say) would fill the store; or
// - the same person wrote just before (within BURST_GAP_MS, and BURST_MS in all), or the same run did
//   whenever that was: the first contents stay, and their summary is made anew. A write that puts
//   something back or takes over what was proposed is always a change of its own (`putBack`, `alone`).
//
// Limits: EARLIER_CONTENTS_PER_TILE per tile, EARLIER_CONTENTS_DAYS, and a budget per account; the
// oldest go first. They do not count toward the account's data limit.
//
// Names. `by_id` and `changed_by` hold what the store was given as the writer: null for whoever a
// tile that knows its people may not name, and then the run is left out too, since the hub's other
// tables say whose run it was. Such a person's writes in a row are told apart in memory alone
// (UnnamedWriters). forgetNames() takes a name, and the runs beside it, out of both tables.
//
// A column cannot be added to a table here later (store.ts, missingColumns): a new need is a new table.

import type { DatabaseSync } from 'node:sqlite';
import { dataChanges, type DataChanges } from '@tilee/rules/data-changes';
import { EARLIER_CONTENTS_DAYS, EARLIER_CONTENTS_PER_TILE, type ContentsWriterKind } from './shared/types.ts';

/** Who writes, as the request that writes signed in (auth.ts, writerOfRequest). */
export interface DataWriter {
  kind: ContentsWriterKind;
  /** The person who writes, or whose assistant or app does, where the write is recorded as theirs. Never stored from here. */
  person: string | null;
  /** The run that writes, if one does. */
  run: string | null;
  /** The tile's `dataVersion` at this moment, null when it is not known. */
  dataVersion: number | null;
  /** The write puts earlier contents back: when those were stored. It stands for itself, never joined with another. */
  putBack?: string;
  /** The write is one change of its own as well: never joined with the one before or after it. */
  alone?: true;
}

/** Whoever nothing is known of. */
export const UNKNOWN_WRITER: DataWriter = { kind: 'unknown', person: null, run: null, dataVersion: null };

/** A person's writes at most this far apart are one change. */
export const BURST_GAP_MS = 2 * 60_000;
/** And it lasts at most this long, from its first write to its last. */
export const BURST_MS = 10 * 60_000;
const KEPT_MS = EARLIER_CONTENTS_DAYS * 24 * 60 * 60_000;
/** An account's earlier contents take at most this much. */
export const EARLIER_BUDGET_BYTES = 16 * 1024 * 1024;

export const EARLIER_SCHEMA = `
  -- A tile's earlier contents (earlier-data.ts). \`writer\`, \`by_id\` and \`other\` (1: not the owner nor
  -- what acts for them) say who wrote them; \`data_version\`, the form they have, NULL when unknown. The
  -- \`changed_…\` columns are the change that replaced them, from its first write to its last;
  -- \`put_back\`, when the contents it put back had been stored; \`summary\`, what it changed as JSON:
  -- 'null' when its writes together changed nothing, NULL when that could not be told.
  CREATE TABLE IF NOT EXISTS earlier_data (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    widget         TEXT NOT NULL,
    stored_at      TEXT NOT NULL,
    writer         TEXT NOT NULL,
    by_id          TEXT,
    other          INTEGER NOT NULL,
    data_version   INTEGER,
    changed_at     TEXT NOT NULL,
    changed_until  TEXT NOT NULL,
    changed_writer TEXT NOT NULL,
    changed_by     TEXT,
    changed_other  INTEGER NOT NULL,
    changed_run    TEXT,
    put_back       TEXT,
    size           INTEGER NOT NULL,
    summary        TEXT,
    json           TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS earlier_data_widget ON earlier_data (widget, id);
  CREATE INDEX IF NOT EXISTS earlier_data_size ON earlier_data (id, size);
  CREATE INDEX IF NOT EXISTS earlier_data_age ON earlier_data (changed_until);

  -- Who wrote a tile's present contents, true only while \`updated_at\` is that of its widget_data row.
  -- \`since\` and \`last_at\`: the first and the last write of the change they came with (\`last_at\` NULL:
  -- it takes no further write); \`change_id\`: the row of earlier_data it replaced, NULL when none was kept.
  CREATE TABLE IF NOT EXISTS data_writers (
    widget       TEXT PRIMARY KEY,
    updated_at   TEXT NOT NULL,
    writer       TEXT NOT NULL,
    by_id        TEXT,
    other        INTEGER NOT NULL,
    run          TEXT,
    data_version INTEGER,
    since        TEXT NOT NULL,
    last_at      TEXT,
    change_id    INTEGER
  ) STRICT;
`;

export const EARLIER_COLUMNS: Record<string, readonly string[]> = {
  earlier_data: [
    'id', 'widget', 'stored_at', 'writer', 'by_id', 'other', 'data_version', 'changed_at', 'changed_until',
    'changed_writer', 'changed_by', 'changed_other', 'changed_run', 'put_back', 'size', 'summary', 'json',
  ],
  data_writers: ['widget', 'updated_at', 'writer', 'by_id', 'other', 'run', 'data_version', 'since', 'last_at', 'change_id'],
};

interface PresentRow {
  updated_at: string;
  writer: ContentsWriterKind;
  by_id: string | null;
  other: number;
  run: string | null;
  data_version: number | null;
  since: string;
  last_at: string | null;
  change_id: number | null;
}

/** Earlier contents without the contents. */
export interface EarlierRecord {
  id: number;
  storedAt: string;
  writer: { kind: ContentsWriterKind; by: string | null; other: boolean };
  dataVersion: number | null;
  change: { at: string; until: string; writer: { kind: ContentsWriterKind; by: string | null; other: boolean }; putBack: string | null; changes: DataChanges | null };
}

/**
 * Who wrote last where the hub may not store who it was, per tile, in memory while the account's file
 * is open: only so that one person's writes in a row are one change.
 */
export type UnnamedWriters = Map<string, { person: string; run: string | null }>;

interface Replacing {
  widget: string;
  /** The contents there now, or undefined when the tile has none. */
  previous: { json: string; updated_at: string; by_id: string | null } | undefined;
  json: string;
  /** When the new contents are stored, by the store's rule for it. */
  updatedAt: string;
  /** The name the store records for the write. */
  by: string | null;
  writer: DataWriter;
  /** Whose tile it is. */
  owner: string;
  now: number;
  budgetBytes: number;
  unnamed: UnnamedWriters;
}

const iso = (ms: number): string => new Date(ms).toISOString();
/** Data that comes again by itself. */
const machine = (kind: ContentsWriterKind): boolean => kind === 'script' || kind === 'push';

/** What changed, as `summary` holds it; null (the column's NULL) when it cannot be told, such as for contents nested too deep. */
function summaryOf(before: string, after: string): string | null {
  try {
    return JSON.stringify(dataChanges(JSON.parse(before), JSON.parse(after)));
  } catch {
    return null;
  }
}

/** Nothing changed: what `summary` holds then. */
const NOTHING = 'null';

const sizeOf = (json: string, summary: string | null): number => Buffer.byteLength(json, 'utf8') + Buffer.byteLength(summary ?? '', 'utf8') + 200;

/**
 * Before a write of a tile's data, in its transaction: keeps the contents it replaces as the rule at
 * the top says, and records who writes. Only what a person could want back is read and compared. Returns
 * the row of the contents that the new ones replaced, or null when none is kept.
 */
export function keepBefore(db: DatabaseSync, write: Replacing): number | null {
  const { widget, previous, json, updatedAt, by, writer, owner, now, unnamed } = write;
  const at = iso(now);
  const other = writer.person !== null && writer.person !== owner;
  // Who is not named is not found through their run either.
  const run = other && by === null ? null : writer.run;
  const row = db.prepare('SELECT updated_at, writer, by_id, other, run, data_version, since, last_at, change_id FROM data_writers WHERE widget = ?').get(widget) as unknown as PresentRow | undefined;
  const known = row !== undefined && previous !== undefined && row.updated_at === previous.updated_at ? row : null;
  const nobody = unnamed.get(widget);

  const alone = writer.putBack !== undefined || writer.alone === true;
  const again = ((): boolean => {
    if (!known || known.last_at === null || alone || known.writer !== writer.kind) return false;
    if (writer.run !== null) return run !== null ? known.run === run : nobody?.run === writer.run && nobody.person === writer.person;
    if (writer.kind !== 'person' || writer.person === null) return false;
    if (by !== null ? known.by_id !== by : nobody?.person !== writer.person) return false;
    const [gap, all] = [now - Date.parse(known.last_at), now - Date.parse(known.since)];
    return gap >= 0 && gap <= BURST_GAP_MS && all <= BURST_MS;
  })();

  const present = (since: string, change: number | null): number | null => {
    db.prepare(
      `INSERT INTO data_writers (widget, updated_at, writer, by_id, other, run, data_version, since, last_at, change_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (widget) DO UPDATE SET updated_at = excluded.updated_at, writer = excluded.writer, by_id = excluded.by_id, other = excluded.other, run = excluded.run,
         data_version = excluded.data_version, since = excluded.since, last_at = excluded.last_at, change_id = excluded.change_id`,
    ).run(widget, updatedAt, writer.kind, by, Number(other), run, writer.dataVersion, since, alone ? null : at, change);
    if (other && by === null && writer.person !== null) unnamed.set(widget, { person: writer.person, run: writer.run });
    else unnamed.delete(widget);
    return change;
  };

  if (!previous) return present(at, null);

  if (known && again) {
    const change = known.change_id === null ? undefined : (db.prepare('SELECT json FROM earlier_data WHERE id = ?').get(known.change_id) as { json: string } | undefined);
    if (known.change_id !== null && change) {
      const summary = summaryOf(change.json, json);
      db.prepare('UPDATE earlier_data SET summary = ?, size = ?, changed_until = ? WHERE id = ?').run(summary, sizeOf(change.json, summary), at, known.change_id);
    }
    return present(known.since, change ? known.change_id : null);
  }

  const bothMachines = known !== null && machine(known.writer) && machine(writer.kind);
  const summary = previous.json === json ? NOTHING : bothMachines ? null : summaryOf(previous.json, json);
  if (summary === NOTHING) {
    // Still what was written before; only its time is a new one.
    if (known) db.prepare('UPDATE data_writers SET updated_at = ?, data_version = ? WHERE widget = ?').run(updatedAt, writer.dataVersion ?? known.data_version, widget);
    return null;
  }
  if (bothMachines) return present(at, null);

  // A change whose writes came to nothing was kept only as long as more could follow.
  if (known && known.change_id !== null) db.prepare('DELETE FROM earlier_data WHERE id = ? AND summary = ?').run(known.change_id, NOTHING);
  const size = sizeOf(previous.json, summary);
  if (size > write.budgetBytes) return present(at, null);
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO earlier_data (widget, stored_at, writer, by_id, other, data_version, changed_at, changed_until, changed_writer, changed_by, changed_other, changed_run, put_back, size, summary, json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      widget,
      previous.updated_at,
      known?.writer ?? 'unknown',
      previous.by_id,
      known?.other ?? Number(previous.by_id !== null && previous.by_id !== owner),
      known?.data_version ?? null,
      at,
      at,
      writer.kind,
      by,
      Number(other),
      run,
      writer.putBack ?? null,
      size,
      summary,
      previous.json,
    );
  const kept = present(at, Number(lastInsertRowid));
  keepWithin(db, widget, now, write.budgetBytes);
  return kept;
}

/** The limits: what is too old, more than a tile keeps, and beyond the account's budget goes, the oldest first. */
function keepWithin(db: DatabaseSync, widget: string, now: number, budgetBytes: number): void {
  dropOld(db, now);
  db.prepare('DELETE FROM earlier_data WHERE id IN (SELECT id FROM earlier_data WHERE widget = ? ORDER BY id DESC LIMIT -1 OFFSET ?)').run(widget, EARLIER_CONTENTS_PER_TILE);
  let { bytes } = db.prepare('SELECT COALESCE(SUM(size), 0) AS bytes FROM earlier_data').get() as { bytes: number };
  if (bytes <= budgetBytes) return;
  for (const row of db.prepare('SELECT id, size FROM earlier_data ORDER BY id').all() as { id: number; size: number }[]) {
    if (bytes <= budgetBytes) return;
    db.prepare('DELETE FROM earlier_data WHERE id = ?').run(row.id);
    bytes -= row.size;
  }
}

const cutoff = (now: number): string => iso(now - KEPT_MS);

/** Deletes what was replaced longer ago than it is kept. Returns how many went. */
export function dropOld(db: DatabaseSync, now: number): number {
  return Number(db.prepare('DELETE FROM earlier_data WHERE changed_until <= ?').run(cutoff(now)).changes);
}

/** A tile's data went: what it was before, and who wrote it, goes too. */
export function dropTiles(db: DatabaseSync, widgets: readonly string[]): void {
  if (widgets.length === 0) return;
  const names = JSON.stringify(widgets);
  db.prepare('DELETE FROM earlier_data WHERE widget IN (SELECT value FROM json_each(?))').run(names);
  db.prepare('DELETE FROM data_writers WHERE widget IN (SELECT value FROM json_each(?))').run(names);
}

/** Everything goes: the account's data was replaced by an archive's. */
export function dropAll(db: DatabaseSync): void {
  db.prepare('DELETE FROM earlier_data').run();
  db.prepare('DELETE FROM data_writers').run();
}

/** Deletes a tile's earlier contents, and nothing else: its data and who wrote it stay. Returns how many went. */
export function dropEarlier(db: DatabaseSync, widget: string): number {
  const { changes } = db.prepare('DELETE FROM earlier_data WHERE widget = ?').run(widget);
  db.prepare('UPDATE data_writers SET change_id = NULL WHERE widget = ?').run(widget);
  return Number(changes);
}

/**
 * `persons` become nobody in both tables, for one tile or (null) for all, with the runs that wrote for
 * them. Returns how many rows named one: earlier contents, and tiles by who wrote what is there now. A
 * file that has not got the tables yet names nobody.
 */
export function forgetNames(db: DatabaseSync, persons: readonly string[], widget: string | null): { earlier: number; present: number } {
  if (!hasTables(db)) return { earlier: 0, present: 0 };
  const names = JSON.stringify(persons);
  const among = 'IN (SELECT value FROM json_each(?2)) AND (?1 IS NULL OR widget = ?1)';
  const forget = (sql: string): number => Number(db.prepare(`${sql} ${among}`).run(widget, names).changes);
  return {
    earlier: forget('UPDATE earlier_data SET by_id = NULL WHERE by_id') + forget('UPDATE earlier_data SET changed_by = NULL, changed_run = NULL WHERE changed_by'),
    present: forget('UPDATE data_writers SET by_id = NULL, run = NULL WHERE by_id'),
  };
}

export function hasTables(db: DatabaseSync): boolean {
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('earlier_data', 'data_writers')").get() as { n: number };
  return n === 2;
}

interface EarlierRow {
  id: number;
  stored_at: string;
  writer: ContentsWriterKind;
  by_id: string | null;
  other: number;
  data_version: number | null;
  changed_at: string;
  changed_until: string;
  changed_writer: ContentsWriterKind;
  changed_by: string | null;
  changed_other: number;
  put_back: string | null;
  summary: string | null;
}

const RECORD = 'id, stored_at, writer, by_id, other, data_version, changed_at, changed_until, changed_writer, changed_by, changed_other, put_back, summary';
/** What is there to be put back: not too old, and replaced by something else than itself. */
const THERE = "changed_until > ? AND summary IS NOT 'null'";

function recordOf(row: EarlierRow): EarlierRecord {
  return {
    id: row.id,
    storedAt: row.stored_at,
    writer: writerIn(row),
    dataVersion: row.data_version,
    change: {
      at: row.changed_at,
      until: row.changed_until,
      writer: { kind: row.changed_writer, by: row.changed_by, other: row.changed_other === 1 },
      putBack: row.put_back,
      changes: row.summary === null ? null : (JSON.parse(row.summary) as DataChanges),
    },
  };
}

/** A tile's earlier contents, the newest first, without the contents. */
export function listEarlier(db: DatabaseSync, widget: string, now: number): EarlierRecord[] {
  return (db.prepare(`SELECT ${RECORD} FROM earlier_data WHERE widget = ? AND ${THERE} ORDER BY id DESC`).all(widget, cutoff(now)) as unknown as EarlierRow[]).map(recordOf);
}

/** One of a tile's earlier contents, with the contents; null when it is gone. */
export function oneEarlier(db: DatabaseSync, widget: string, id: number, now: number): (EarlierRecord & { json: string }) | null {
  const row = db.prepare(`SELECT ${RECORD}, json FROM earlier_data WHERE id = ? AND widget = ? AND ${THERE}`).get(id, widget, cutoff(now)) as unknown as (EarlierRow & { json: string }) | undefined;
  return row ? { ...recordOf(row), json: row.json } : null;
}

/** One change of a tile since a time: who made it (as the store has them), and what it did; null when that cannot be told. */
export interface ChangeSince {
  by: string | null;
  changes: DataChanges | null;
}

/**
 * What was changed in a tile since `since` by the writers `counts` admits, the first first, read from the
 * summaries alone. A change that began before `since` and went on after it has no `changes`: its summary
 * holds what was there already. `gone`: a change that counts is no longer kept, or may not be, so the
 * list is not all of it.
 */
export function changesSince(db: DatabaseSync, widget: string, since: string, now: number, counts: (writer: EarlierRecord['writer']) => boolean): { changes: ChangeSince[]; gone: boolean } {
  // Most tiles were not written at all since then, and a board asks for all of its tiles at once.
  if (!db.prepare('SELECT 1 FROM widget_data WHERE widget = ? AND updated_at > ?').get(widget, since)) return { changes: [], gone: false };
  // Also what came to nothing: it is no news, but it says that nothing before it is missing.
  const rows = db.prepare(`SELECT ${RECORD} FROM earlier_data WHERE widget = ? AND changed_until > ? ORDER BY id`).all(widget, since) as unknown as EarlierRow[];
  const changes = rows
    .filter((row) => row.summary !== NOTHING)
    .map(recordOf)
    .filter((kept) => counts(kept.change.writer))
    .map(({ change }): ChangeSince => ({ by: change.writer.by, changes: change.at > since ? change.changes : null }));
  return { changes, gone: missesSome(db, widget, since, now, rows, counts) };
}

function missesSome(db: DatabaseSync, widget: string, since: string, now: number, rows: readonly EarlierRow[], counts: (writer: EarlierRecord['writer']) => boolean): boolean {
  // What is there now was written since by somebody who counts, and what it replaced was not kept: the
  // first contents of a tile, contents too large to keep, or the person deleted them.
  const present = db
    .prepare(
      `SELECT w.writer, w.by_id, w.other FROM data_writers w JOIN widget_data d ON d.widget = w.widget AND d.updated_at = w.updated_at
       WHERE w.widget = ? AND COALESCE(w.last_at, w.since) > ? AND NOT EXISTS (SELECT 1 FROM earlier_data e WHERE e.id = w.change_id)`,
    )
    .get(widget, since) as Pick<EarlierRow, 'writer' | 'by_id' | 'other'> | undefined;
  if (present && counts(writerIn(present))) return true;
  const [first] = rows;
  // The oldest go first: while one from before `since` is kept, or the first since then replaced contents
  // from before it, none between them is missing.
  if (!first || first.stored_at <= since || db.prepare('SELECT 1 FROM earlier_data WHERE widget = ? AND changed_until <= ? LIMIT 1').get(widget, since)) return false;
  return counts(writerIn(first)) || rows.length >= EARLIER_CONTENTS_PER_TILE || since <= cutoff(now);
}

const writerIn = (row: Pick<EarlierRow, 'writer' | 'by_id' | 'other'>): EarlierRecord['writer'] => ({ kind: row.writer, by: row.by_id, other: row.other === 1 });

/** The kept changes of a tile by one run, the first first; with `by`, only those recorded as that person's. */
const RUN_CHANGES = "widget = ?1 AND changed_run = ?2 AND (?3 IS NULL OR changed_by = ?3) AND changed_until > ?4 AND summary IS NOT 'null' ORDER BY id";

/**
 * What `run` changed in a tile, as its answer says it: null when nothing is kept of a change by it, and
 * `changes` null when it cannot be told in one, as when somebody else's change stands between two of its.
 */
export function changesOfRun(db: DatabaseSync, widget: string, run: string, by: string | null, now: number): { changes: DataChanges | null } | null {
  const rows = db.prepare(`SELECT summary FROM earlier_data WHERE ${RUN_CHANGES}`).all(widget, run, by, cutoff(now)) as { summary: string | null }[];
  const [only] = rows;
  if (!only) return null;
  return { changes: rows.length === 1 && only.summary !== null ? (JSON.parse(only.summary) as DataChanges) : null };
}

/**
 * How `run`'s change of a tile stands: `kept` while what was there before is, `back` while exactly that
 * was put back and nothing changed since, `gone` when nothing is kept of it.
 */
export function runStands(db: DatabaseSync, widget: string, run: string, by: string | null, now: number): 'kept' | 'back' | 'gone' {
  const first = db.prepare(`SELECT id, stored_at FROM earlier_data WHERE ${RUN_CHANGES}`).get(widget, run, by, cutoff(now)) as { id: number; stored_at: string } | undefined;
  if (!first) return 'gone';
  const back = db
    .prepare(
      `SELECT 1 FROM data_writers w JOIN widget_data d ON d.widget = w.widget AND d.updated_at = w.updated_at JOIN earlier_data e ON e.id = w.change_id
       WHERE w.widget = ? AND e.id > ? AND e.put_back = ?`,
    )
    .get(widget, first.id, first.stored_at);
  return back ? 'back' : 'kept';
}

/** Who wrote what a tile holds now, in which run, and the row of the contents it replaced; null when it is not known. */
export function presentWriter(db: DatabaseSync, widget: string): { writer: EarlierRecord['writer']; run: string | null; change: number | null } | null {
  const row = db
    .prepare('SELECT w.writer, w.by_id, w.other, w.run, w.change_id FROM data_writers w JOIN widget_data d ON d.widget = w.widget AND d.updated_at = w.updated_at WHERE w.widget = ?')
    .get(widget) as { writer: ContentsWriterKind; by_id: string | null; other: number; run: string | null; change_id: number | null } | undefined;
  return row ? { writer: { kind: row.writer, by: row.by_id, other: row.other === 1 }, run: row.run, change: row.change_id } : null;
}

/**
 * What undoing `run`'s change of a tile would put back: the contents before it and the version they
 * replace; `changed` when somebody else changed the tile after its first write, so that putting them
 * back would take that away too; `none` when nothing is kept of a change by it. With `by`, only a run
 * whose writes are recorded as that person's.
 */
export function beforeRun(db: DatabaseSync, widget: string, run: string, by: string | null, now: number): { id: number; base: string } | 'changed' | 'none' {
  const changes = db.prepare(`SELECT id FROM earlier_data WHERE ${RUN_CHANGES}`).all(widget, run, by, cutoff(now)) as { id: number }[];
  const [change] = changes;
  if (!change) return 'none';
  const last = db
    .prepare('SELECT w.updated_at AS base FROM data_writers w JOIN widget_data d ON d.widget = w.widget AND d.updated_at = w.updated_at WHERE w.widget = ? AND w.run = ? AND w.change_id = ?')
    .get(widget, run, change.id) as { base: string } | undefined;
  return last && changes.length === 1 ? { id: change.id, base: last.base } : 'changed';
}
