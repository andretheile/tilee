// The administrator's takedowns, also outside the database: `{DATA_DIR}/takedowns`. A database
// restored from a backup older than a takedown brings back what was taken down: a suspended account
// is active again, a file blocked in the mirror is served again, an entry removed from the library and
// a starter, idea, project or gallery hidden are shown again. The admin CLI notes each takedown here,
// and each lifting of one, as the latest state per subject, not as a log to replay; the hub's start
// (deletions.ts, after the retired handles) takes down again what the file has down and the database
// has not. What the file has lifted is never taken down again; when the restored database still has
// it down, the start says so in the log and leaves it, for the administrator to lift again.
//
// One JSON object per line: { kind, subject, down, at } and, for a file of the mirror, the SHA-256
// of its bytes (`sha`), so that the same bytes fetched later under another path stay blocked too.
// Written whole and renamed, as the copy of the retired handles. A line that does not read is left
// out; a file that cannot be read is said in the log, left as it is, and takes nothing down.

import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { AccountStore } from './accounts.ts';
import { writeFileAtomic } from './files.ts';
import type { GalleryStore } from './galleries.ts';
import type { LibraryStore } from './library.ts';
import { GALLERY_ID_PATTERN, GALLERY_IDEA_ID_PATTERN, GALLERY_PROJECT_ID_PATTERN, galleryIdeaId, galleryProjectId, STARTER_ID_PATTERN } from './shared/types.ts';
import { blockLibraryFile } from './tile-libraries.ts';

/** The file, under the data folder. */
export const TAKEDOWNS_FILE = 'takedowns';
/**
 * The file is written to at most this size, and a larger one is not read, so that whatever the hub
 * writes it reads again. Past it, the lifted subjects go first, then the oldest taken down.
 */
export const TAKEDOWNS_MAX_BYTES = 4 * 1024 * 1024;
const SUBJECT_MAX = 4096;

/**
 * What was taken down: an account suspended (`suspend`), a file of the mirror blocked (`mirror
 * block`), an entry of the library removed or a starter, idea or project hidden (`library remove`),
 * a whole gallery hidden (`galleries hide`).
 */
export const TAKEDOWN_KINDS = ['account', 'mirror', 'library', 'gallery'] as const;
export type TakedownKind = (typeof TAKEDOWN_KINDS)[number];

export interface Takedown {
  kind: TakedownKind;
  subject: string;
  /** Taken down (true), or the takedown lifted (false). */
  down: boolean;
  /** When the administrator did it last. */
  at: string;
  /** A file of the mirror: the SHA-256 of its bytes, when known. */
  sha?: string;
}

const keyOf = (t: Pick<Takedown, 'kind' | 'subject'>): string => `${t.kind} ${t.subject}`;

function parseLine(line: string): Takedown | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const { kind, subject, down, at, sha } = raw as Record<string, unknown>;
  if (!TAKEDOWN_KINDS.includes(kind as TakedownKind) || typeof subject !== 'string' || !subject || subject.length > SUBJECT_MAX || /[\u0000-\u001f]/.test(subject)) return null;
  if (typeof down !== 'boolean' || typeof at !== 'string' || !Number.isFinite(Date.parse(at))) return null;
  if (sha !== undefined && (typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha))) return null;
  return { kind: kind as TakedownKind, subject, down, at, ...(typeof sha === 'string' ? { sha } : {}) };
}

/** What the administrator does when the file cannot be read or written. */
export const TAKEDOWNS_REMEDY = "Make it a file that the hub's user can read and write, or move it aside; the hub's next start then notes again what the database has taken down.";

/** The file's subjects by kind and subject, and how many of its lines did not read. Throws when the file cannot be read. */
export function readTakedowns(dataDir: string): { entries: Map<string, Takedown>; skipped: number } {
  const file = path.join(dataDir, TAKEDOWNS_FILE);
  const entries = new Map<string, Takedown>();
  let text: string;
  try {
    const size = fs.statSync(file).size;
    if (size > TAKEDOWNS_MAX_BYTES) throw new Error(`it is larger than ${TAKEDOWNS_MAX_BYTES} bytes`);
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { entries, skipped: 0 };
    throw error;
  }
  let skipped = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const entry = parseLine(line);
    if (entry) entries.set(keyOf(entry), entry);
    else skipped += 1;
  }
  return { entries, skipped };
}

/**
 * Writes the subjects in at most TAKEDOWNS_MAX_BYTES. Past it, the lifted ones go first, the oldest
 * first: the record never lifts anything, so a lifting left out costs only the log's line at a
 * restore. Then the oldest taken down: only a backup older than a takedown brings it back, so the
 * oldest is the one the fewest backups bring back.
 */
function writeTakedowns(dataDir: string, entries: ReadonlyMap<string, Takedown>): void {
  const lines = [...entries.values()].map((t) => ({ key: keyOf(t), t, line: `${JSON.stringify(t)}\n` }));
  lines.sort((a, b) => Number(b.t.down) - Number(a.t.down) || Date.parse(b.t.at) - Date.parse(a.t.at));
  const kept: typeof lines = [];
  let bytes = 0;
  for (const l of lines) {
    bytes += Buffer.byteLength(l.line);
    if (bytes > TAKEDOWNS_MAX_BYTES) break;
    kept.push(l);
  }
  kept.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  writeFileAtomic(path.join(dataDir, TAKEDOWNS_FILE), kept.map((l) => l.line).join(''), { mode: 0o600 });
}

/**
 * The admin CLI notes what it took down or lifted, as each subject's latest state. Throws when the
 * file cannot be read or written: a lifting is noted before it is made, and not made then.
 */
export function noteTakedowns(dataDir: string, changes: readonly Takedown[]): void {
  if (changes.length === 0) return;
  const { entries } = readTakedowns(dataDir);
  for (const change of changes) entries.set(keyOf(change), change);
  writeTakedowns(dataDir, entries);
}

/**
 * Takes subjects out of the record: a deleted account's handle is kept nowhere (an account a restored
 * database brings back is deleted again, by its retired handle). Throws when the file cannot be read
 * or written.
 */
export function forgetTakedowns(dataDir: string, subjects: readonly Pick<Takedown, 'kind' | 'subject'>[]): void {
  const { entries } = readTakedowns(dataDir);
  let changed = false;
  for (const subject of subjects) changed = entries.delete(keyOf(subject)) || changed;
  if (changed) writeTakedowns(dataDir, entries);
}

/** The paths that `mirror unblock <path>` lifts: the path and those blocked for having its bytes (unblockLibraryFile). */
export function mirrorUnblocks(db: DatabaseSync, requestPath: string): string[] {
  const rows = db
    .prepare(
      `SELECT path FROM tile_library_files WHERE state = 'blocked' AND (path = ?1 OR sha256 = (SELECT sha256 FROM tile_library_files WHERE path = ?1 AND state = 'blocked' AND sha256 <> ''))`,
    )
    .all(requestPath) as { path: string }[];
  return rows.map((r) => r.path).sort();
}

/** A blocked file's SHA-256 as the database has it, for the record. */
export function mirrorSha(db: DatabaseSync, requestPath: string): string | undefined {
  const row = db.prepare("SELECT sha256 FROM tile_library_files WHERE path = ? AND state = 'blocked'").get(requestPath) as { sha256: string } | undefined;
  return row && /^[0-9a-f]{64}$/.test(row.sha256) ? row.sha256 : undefined;
}

/** What the database has taken down now, by key, with when. */
function takenDownNow(db: DatabaseSync): Map<string, Takedown> {
  const found = new Map<string, Takedown>();
  const add = (t: Takedown) => found.set(keyOf(t), t);
  const iso = (at: string | number) => (typeof at === 'number' ? new Date(at).toISOString() : at);
  for (const r of db.prepare('SELECT id, suspended_at FROM users WHERE suspended_at IS NOT NULL').all() as { id: string; suspended_at: string }[]) {
    add({ kind: 'account', subject: r.id, down: true, at: r.suspended_at });
  }
  for (const r of db.prepare("SELECT path, sha256, at FROM tile_library_files WHERE state = 'blocked'").all() as { path: string; sha256: string; at: number }[]) {
    add({ kind: 'mirror', subject: r.path, down: true, at: iso(r.at), ...(/^[0-9a-f]{64}$/.test(r.sha256) ? { sha: r.sha256 } : {}) });
  }
  for (const r of db.prepare('SELECT id, removed_at FROM library_entries WHERE removed_at IS NOT NULL').all() as { id: string; removed_at: string }[]) {
    add({ kind: 'library', subject: r.id, down: true, at: r.removed_at });
  }
  for (const r of db.prepare('SELECT name, hidden_at FROM library_starters WHERE hidden_at IS NOT NULL').all() as { name: string; hidden_at: string }[]) {
    add({ kind: 'library', subject: `st_${r.name}`, down: true, at: r.hidden_at });
  }
  for (const r of db.prepare('SELECT gallery, name, hidden_at FROM gallery_marks WHERE hidden_at IS NOT NULL').all() as { gallery: string; name: string; hidden_at: string }[]) {
    add(r.name === '' ? { kind: 'gallery', subject: r.gallery, down: true, at: r.hidden_at } : { kind: 'library', subject: galleryIdeaId(r.gallery, r.name), down: true, at: r.hidden_at });
  }
  for (const r of db.prepare('SELECT gallery, name, hidden_at FROM gallery_project_marks').all() as { gallery: string; name: string; hidden_at: string }[]) {
    add({ kind: 'library', subject: galleryProjectId(r.gallery, r.name), down: true, at: r.hidden_at });
  }
  return found;
}

/** How the administrator lifts one, for the log. */
function liftCommand(t: Takedown): string {
  switch (t.kind) {
    case 'account':
      return `unsuspend ${t.subject}`;
    case 'mirror':
      return `mirror unblock ${t.subject}`;
    case 'library':
      return `library restore ${t.subject}`;
    case 'gallery':
      return `galleries show ${t.subject}`;
  }
}

export interface TakedownParts {
  dataDir: string;
  db: DatabaseSync;
  accounts: Pick<AccountStore, 'user' | 'setSuspended'>;
  library: Pick<LibraryStore, 'remove' | 'entry'>;
  galleries: Pick<GalleryStore, 'hide' | 'hideProject'>;
  now: () => number;
  log(line: string): void;
}

/**
 * Takes one down again; false when the database has no such subject. An account only when it was
 * made before it was suspended (one made after is a new account of the handle). A file of the mirror,
 * an idea, a project and a gallery are taken down also when the database does not have them, since
 * the hub would fetch them again: the mark is kept by its path or name.
 */
function takeDownAgain(t: Takedown, parts: TakedownParts): boolean {
  switch (t.kind) {
    case 'account': {
      const user = parts.accounts.user(t.subject);
      if (!user || Date.parse(user.createdAt) > Date.parse(t.at)) return false;
      parts.accounts.setSuspended(t.subject, true);
      return true;
    }
    case 'mirror':
      blockLibraryFile(parts.db, path.join(parts.dataDir, 'tile-libraries'), t.subject, parts.now(), t.sha);
      return true;
    case 'gallery':
      if (!GALLERY_ID_PATTERN.test(t.subject)) return false;
      parts.galleries.hide(t.subject, '');
      return true;
    case 'library': {
      const project = GALLERY_PROJECT_ID_PATTERN.exec(t.subject);
      if (project) {
        parts.galleries.hideProject(project[1]!, project[2]!);
        return true;
      }
      const idea = GALLERY_IDEA_ID_PATTERN.exec(t.subject);
      if (idea) {
        parts.galleries.hide(idea[1]!, idea[2]!);
        return true;
      }
      // An entry or a starter the database (or this build) does not have: nothing to remove.
      if (!STARTER_ID_PATTERN.test(t.subject) && !parts.library.entry(t.subject)) return false;
      return parts.library.remove(t.subject);
    }
  }
}

/**
 * At the hub's start: takes down again what the file has down and the database has not (a restored
 * backup brought it back), says in the log what the file has lifted and the database has down, and
 * notes in the file what the database has down that the file does not name (a takedown made before
 * the file was kept, or whose noting failed). Idempotent; a fault is logged and stops nothing.
 */
export function applyTakedowns(parts: TakedownParts): void {
  const { log } = parts;
  const file = path.join(parts.dataDir, TAKEDOWNS_FILE);
  let read: ReturnType<typeof readTakedowns>;
  try {
    read = readTakedowns(parts.dataDir);
  } catch (error) {
    // Left as it is: written again, it would lose what it holds.
    log(`takedown.file-failed: ${file} cannot be read (${(error as Error).message}); nothing is taken down again, and the file is left as it is. ${TAKEDOWNS_REMEDY}`);
    return;
  }
  const { entries, skipped } = read;
  if (skipped > 0) log(`takedown.file-lines-skipped: ${skipped} ${skipped === 1 ? 'line' : 'lines'} of ${TAKEDOWNS_FILE} did not read and ${skipped === 1 ? 'is' : 'are'} left out`);
  const down = takenDownNow(parts.db);
  let changed = skipped > 0;
  for (const entry of entries.values()) {
    const key = keyOf(entry);
    if (!entry.down) {
      if (down.has(key)) log(`takedown.lifted-but-down ${entry.kind} ${entry.subject}: the administrator lifted it on ${entry.at.slice(0, 10)}, and the restored database has it taken down; lift it again with ${liftCommand(entry)}`);
      continue;
    }
    if (down.has(key)) continue;
    try {
      if (takeDownAgain(entry, parts)) log(`takedown.restored ${entry.kind} ${entry.subject}: the administrator took it down on ${entry.at.slice(0, 10)}, and the restored database had it back; it is taken down again`);
    } catch (error) {
      log(`takedown.failed ${entry.kind} ${entry.subject}: ${(error as Error).message}`);
    }
  }
  for (const [key, now] of down) {
    if (entries.has(key)) continue;
    entries.set(key, now);
    changed = true;
  }
  if (!changed) return;
  try {
    writeTakedowns(parts.dataDir, entries);
  } catch (error) {
    log(`takedown.file-failed: ${file} cannot be written (${(error as Error).message}). ${TAKEDOWNS_REMEDY}`);
  }
}
