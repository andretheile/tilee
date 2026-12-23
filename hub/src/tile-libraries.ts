// A tile's libraries, kept by the hub: what the stored pages of each account
// name at the two code hosts, the files the hub fetched for them, and what it serves from the tiles'
// origin (widget-server.ts, `/npm/ /gh/ /ajax/libs/`). The rules of the addresses are in
// tile-library-rules.ts.
//
// - What a tile names is read when a view of an account is stored (SnapshotStore.whenStored), again
//   when its owner's board or check finds it read from another state of the view (one stored by a
//   hub that did not keep libraries, or by another process), when a signed-in person is shown a
//   preview of the library (`shown`, kept a week after it was last shown), and in local mode from
//   the folder's pages. A name is the path of a documented form at a host (tile-library-rules.ts,
//   mirrorPath); what a kept script names in turn is kept as its parts. All of it is in the hub's
//   database, so that every process of a hub knows it; names and counts of an account go with the
//   account.
// - Only an account's own action fetches: a view stored, its board or its check, a preview it is
//   shown; and the collector's round, which tries again what failed for a while. A request for a file
//   of the mirror never fetches, whoever makes it: it is answered with what is kept, after a wait for
//   a file that is being fetched, or 404.
// - A file to fetch is claimed in the database first (`fetching`, until a time), in the same step as
//   the claim of the account's counts, so that no two processes fetch it and a page's request that
//   comes before the file waits for it. A kept file's parts are claimed in the step that keeps it,
//   before any process can serve it.
// - Fetched with the gallery's fetcher (gallery-fetch.ts) and the address guard (net-guard.ts): the
//   two hosts only (their addresses fixed in code; tests give stand-ins in code), TLS, no redirect,
//   nothing of anyone sent. Hashed and read for its parts in a worker; its bytes kept
//   under DATA_DIR/tile-libraries/<sha256>, never asked for again.
// - Bounded per file, per account (what its names reach, and what a day fetches for it), for the
//   previews an account is shown (a day's budget of their own), for the whole hub (what a day fetches,
//   and what is kept, with a reserve for small accounts), and in what waits (LIBRARY_BOUNDS).
// - A look at an account's names walks at most its file bound and one row
//   more, once a look; previews never count against the viewer; the hub's day
//   is counted apart from its accounts; an administrator blocks a file, and what only
//   suspended accounts name is neither served nor kept.
//
// With TILE_LIBRARIES=direct none of this runs: nothing is read, kept, fetched or served.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as yieldToLoop } from 'node:timers/promises';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { hasOwnPage } from '@tilee/rules/tile-kinds';
import { LOCAL_USER } from './config.ts';
import { fetchBounded, FetchFailure } from './gallery-fetch.ts';
import { PUBLIC_ONLY, systemLookup, type AddressPolicy, type Lookup } from './net-guard.ts';
import { problemOf, say, type Sentence } from './said.ts';
import { TILE_LIBRARY_TABLES } from './schema.ts';
import type { BoardView, Problem } from './shared/types.ts';
import { transaction } from './sqlite-db.ts';
import { CODE_HOSTS, looseHost, MAX_PARTS, mentionsHost, mirrorPath, pageNames, servedPaths, type CodeHost, type FetchedScan, type TileLibrariesMode } from './tile-library-rules.ts';
import { BusyError, transferOf, type HubWorkers } from './workers.ts';

const MB = 1024 * 1024;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The bounds of what the hub fetches and keeps; tests make them smaller, in code. */
export interface LibraryBounds {
  /** One file, and the time its request may take. */
  fileBytes: number;
  requestMs: number;
  /** Paths a view's pages may name together (draft and published each), and previews an account was shown. */
  viewPaths: number;
  shownPaths: number;
  /** How long a preview's names are kept after it was last shown. */
  shownMs: number;
  /**
   * What one account's own tiles may reach, its files and their bytes together (a file named by two
   * counts for both). A look at its names walks at most `accountFiles` paths and one more.
   */
  accountFiles: number;
  accountBytes: number;
  /** What may be fetched for one account's own tiles in a day (UTC). */
  dayFetches: number;
  dayBytes: number;
  /** What may be fetched for the previews one account is shown in a day, apart from its own tiles. */
  previewDayFetches: number;
  previewDayBytes: number;
  /**
   * What the previews one account was shown may reach, a quarter of its own tiles', so that what
   * previews keep counts toward a bound too. A look at its previews' names
   * walks at most `previewFiles` paths and one more.
   */
  previewFiles: number;
  previewBytes: number;
  /** What the hub may fetch in a day, everyone's together. */
  hubDayFetches: number;
  hubDayBytes: number;
  /** What the hub keeps, everyone's together. */
  hubFiles: number;
  hubBytes: number;
  /** Files claimed and waiting for their fetch in one process; fetches at once. */
  queue: number;
  atOnce: number;
  /** How long a request of the mirror waits for a file that is being fetched, and how many may wait at once. */
  waitMs: number;
  waiters: number;
  /** How long a claim holds before another process may take the file over (a process that ended). */
  claimMs: number;
  /**
   * When a file that could not be had is tried again: after a failure that may pass, after the host
   * said it has no such file (a version named before it was published), and after one that
   * will not pass.
   */
  retryShortMs: number;
  retryMissingMs: number;
  retryLongMs: number;
  /** Paths one look at a page's problems walks below the kept files it names, all of them together. */
  lookRows: number;
  /**
   * The mirror's answers being sent (widget-server.ts): at once in one process, and at once for one
   * client address; and the least rate a reader takes one at
   * from `sendGraceMs` on (bytes a second, over the last `sendGraceMs`), looked at every `sendCheckMs`,
   * or it is cut and its place freed: the same numbers as a download of one's tiles.
   */
  sendingAtOnce: number;
  sendingPerClient: number;
  sendGraceMs: number;
  sendMinRate: number;
  sendCheckMs: number;
  /** How often the collector's process looks whether an account was suspended or marked for deletion. */
  suspensionsMs: number;
}

const LIBRARY_BOUNDS: Readonly<LibraryBounds> = Object.freeze({
  fileBytes: 10 * MB,
  requestMs: 30_000,
  viewPaths: 128,
  shownPaths: 64,
  shownMs: 7 * DAY,
  accountFiles: 1_000,
  accountBytes: 64 * MB,
  dayFetches: 400,
  dayBytes: 128 * MB,
  previewDayFetches: 100,
  previewDayBytes: 32 * MB,
  previewFiles: 250,
  previewBytes: 16 * MB,
  hubDayFetches: 5_000,
  hubDayBytes: 1024 * MB,
  hubFiles: 20_000,
  hubBytes: 2048 * MB,
  queue: 2_000,
  atOnce: 4,
  waitMs: 30_000,
  waiters: 512,
  claimMs: 5 * MINUTE,
  retryShortMs: 15 * MINUTE,
  retryMissingMs: HOUR,
  retryLongMs: DAY,
  lookRows: 2_000,
  sendingAtOnce: 128,
  sendingPerClient: 8,
  sendGraceMs: 30_000,
  sendMinRate: 16 * 1024,
  sendCheckMs: 5_000,
  suspensionsMs: 10_000,
});

/**
 * The last fifth of each bound of the whole hub (what it keeps,
 * in files and bytes, and what it fetches in a day, in fetches and bytes) is open only to an account's
 * own tiles while the account holds, or used today, less than an eighth of its own bound of the same
 * kind. Previews stop where the reserve begins.
 */
export const HUB_RESERVE = 1 / 5;
export const SMALL_ACCOUNT = 1 / 8;

/** Requests of the mirror per client address in a minute (widget-server.ts): as many as a site's. */
export const MIRROR_REQUESTS_PER_MINUTE = 1200;

/**
 * Answers of the mirror being sent at once, in one process, and
 * for one client address; beyond, 503 with Retry-After. Each holds a
 * piece of its file at a time (64 KB), never the file (LIBRARY_BOUNDS, sendingAtOnce and sendingPerClient).
 */
export const MIRROR_SENDING = LIBRARY_BOUNDS.sendingAtOnce;
export const MIRROR_SENDING_PER_CLIENT = LIBRARY_BOUNDS.sendingPerClient;

/** The client name the hub gives the code hosts: nothing of the hub, its address or its people. */
const LIBRARY_CLIENT = 'Tilee-libraries/1';

/**
 * How the hub fetches. `hosts`: the two code hosts at their own addresses, public addresses only, the
 * name server's answers and the system's authorities (main.ts). Tests give their stand-in in code:
 * the hosts' base addresses, an address policy, a lookup and an authority. No setting reaches this.
 */
export type LibraryFetch = 'hosts' | { bases: Record<CodeHost, string>; policy: AddressPolicy; lookup: Lookup; ca?: string | Buffer | (string | Buffer)[] };

/** Which bound kept a file from being fetched; `preview_day` and `preview_kept` only ever for a preview. */
type Bound = 'account' | 'day' | 'hub_day' | 'hub' | 'preview_day' | 'preview_kept';

/** For whom a file is fetched: an account's own tiles, or the previews it was shown. */
type Kind = 'own' | 'shown';

/** Why a file could not be had, as kept in `tile_library_files.reason`. */
type Reason = 'missing' | 'status' | 'too_large' | 'redirect' | 'refused' | 'unreachable';

interface FileRow {
  path: string;
  state: 'fetching' | 'kept' | 'failed' | 'blocked';
  bytes: number;
  sha256: string;
  reason: string;
  retry_at: number;
  parts_left: string;
  parts_more: number;
}

interface ReachRow {
  path: string;
  state: FileRow['state'] | null;
  bytes: number | null;
  retry_at: number | null;
  parts_left: string | null;
}

/** What one walk of an account's names found: at most its file bound and one path more. */
interface Reach {
  files: number;
  bytes: number;
  /** Paths it has not, in the order they were reached. */
  todo: string[];
  /** Kept files whose parts were left for an account with room. */
  left: string[];
  paths: string[];
  /** Whether the walk stopped at its bound: the names reach more than an account may hold. */
  cut: boolean;
  /** The rows of names and parts it read. */
  read: number;
}

/** What was fetched today, for one account (its tiles and its previews) and for everyone, and what the hub keeps. */
interface Counts {
  day: { fetches: number; bytes: number };
  shown: { fetches: number; bytes: number };
  hubDay: { fetches: number; bytes: number };
  hub: { files: number; bytes: number };
}

/** A file claimed for one account's sake, waiting for its fetch. */
interface Claimed {
  path: string;
  host: CodeHost;
  kind: Kind;
}

/** What one look at an account's names found (one walk of each kind a look). */
interface Look {
  /** The bound that holds the account's own tiles' next fetch, or null. */
  bound: Bound | null;
  /** The bound that holds its previews' next fetch, or null. */
  previewBound: Bound | null;
  /** Every path its names reach, within the walk's bound. */
  paths: string[];
}

const NO_LOOK: Look = Object.freeze({ bound: null, previewBound: null, paths: [] }) as Look;

export interface TileLibrariesOptions {
  mode: TileLibrariesMode;
  /** The hub's database (server mode), or the local file's (openLocalLibraryDb); opened at first use. */
  db: () => DatabaseSync;
  /** Whether close() closes it too: the local file's, which nothing else uses. In local mode a frame's page is the account's own. */
  ownsDb?: boolean;
  /** Where the kept files are: DATA_DIR/tile-libraries. */
  dir: string;
  workers: HubWorkers;
  /** Without it nothing is fetched (a test that does not ask for it never reaches anything). */
  fetch?: LibraryFetch;
  /** Codes, counts, paths at the hosts and accounts' ids; never a page's text. */
  log: (line: string) => void;
  /** Server mode: a stored view of an account, for the views whose names were never read (the collector). */
  storedView?: (user: string, view: BoardView) => Promise<{ digest: string; html: ReadonlyMap<string, string> } | null>;
  /**
   * Server mode: an account for which nothing is fetched now, a suspended one or one being deleted
   * (from its deletion mark on); what its names reach stays as it is.
   */
  paused?: (user: string) => boolean;
  /**
   * Server mode: SQL that holds for a row `alias` of `users` while the account is neither suspended
   * nor being deleted (accounts.ts, notSuspended). A file that only such accounts name is neither
   * served nor kept.
   */
  active?: (alias: string) => string;
  /**
   * Server mode: where the accounts' suspensions and marks of deletion stand, as a word that changes
   * whenever one is made or lifted (hub.ts reads it from the table of users and that of deletions). A
   * change starts a collector's round.
   */
  suspensions?: () => string;
  bounds?: Partial<LibraryBounds>;
  now?: () => number;
}

/**
 * A stored view's tile pages, by widget: what a frame shows (no embed's, no site's, as
 * widget-server.ts serves them).
 */
export function tilePages(loaded: { snapshot: { widgets: Record<string, { manifest: { kind?: string } }> }; html: ReadonlyMap<string, string> }): Map<string, string> {
  const pages = new Map<string, string>();
  for (const [name, html] of loaded.html) {
    if (hasOwnPage(loaded.snapshot.widgets[name]?.manifest)) pages.set(name, html);
  }
  return pages;
}

/** A kept file as the mirror serves it: where its bytes are, how many, and their hash (the ETag). Nothing of it is read yet. */
export interface MirrorFile {
  file: string;
  size: number;
  sha256: string;
}

/** Paths given to one statement at a time, as a JSON array (json_each). */
const CHUNK = 500;

const CHILDREN = 'SELECT DISTINCT path FROM tile_library_parts WHERE parent IN (SELECT value FROM json_each(?)) LIMIT ?';
const NEW_CHILDREN = 'SELECT DISTINCT path FROM tile_library_parts WHERE parent IN (SELECT value FROM json_each(?)) AND path NOT IN (SELECT value FROM json_each(?)) LIMIT ?';
const FILES_OF = 'SELECT path, state, bytes, retry_at, parts_left FROM tile_library_files WHERE path IN (SELECT value FROM json_each(?))';

/**
 * A walk along what kept files name in turn (`tile_library_parts`), breadth first from `starts`, which
 * it returns first unless `withStarts` is false: at most `limit` paths (a
 * recursive query reads every part of every file it passes, also with a LIMIT, so that a
 * tree of 1,000 kept files of 200 parts each cost half a second of the main loop at every look). Each
 * statement reads each path once (DISTINCT) and asks for as many as it may still return; when paths it
 * had already took some of those places, it asks again for the others only, so that it stops only when
 * the paths it has not had reach the bound (rows of
 * paths it had already cut an honest library's walk, whose modules all import the same helpers, and the
 * collector dropped what lay beyond). In all at most
 * MAX_PARTS rows for each path it may return. `cut`: it stopped at a bound, so the names may reach more.
 * `read`: the rows of parts it read.
 */
function walkParts(db: DatabaseSync, starts: readonly string[], limit: number, withStarts = true): { paths: string[]; cut: boolean; read: number } {
  const seen = new Set<string>(starts);
  const paths: string[] = withStarts ? [...seen].slice(0, limit) : [];
  if (paths.length >= limit) return { paths, cut: true, read: 0 };
  const children = db.prepare(CHILDREN);
  let budget = (MAX_PARTS + 1) * limit;
  let read = 0;
  let frontier = [...seen];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (let i = 0; i < frontier.length; i += CHUNK) {
      const asked = Math.min(budget, limit - paths.length);
      if (asked <= 0) return { paths, cut: true, read };
      const chunk = JSON.stringify(frontier.slice(i, i + CHUNK));
      let rows = children.all(chunk, asked) as { path: string }[];
      read += rows.length;
      if (rows.length >= asked && rows.some((r) => seen.has(r.path))) {
        // Paths it had already took places among those it asked for: once more, for the others only.
        rows = db.prepare(NEW_CHILDREN).all(chunk, JSON.stringify([...seen]), asked) as { path: string }[];
        read += rows.length;
      }
      budget -= rows.length;
      for (const { path: p } of rows) {
        if (seen.has(p)) continue;
        seen.add(p);
        paths.push(p);
        next.push(p);
        if (paths.length >= limit) return { paths, cut: true, read };
      }
      // As many new paths as it asked for and it is still short of its bound: the budget's end.
      if (rows.length >= asked) return { paths, cut: true, read };
    }
    frontier = next;
  }
  return { paths, cut: false, read };
}

/** The rows of `tile_library_files` of the given paths, by path (a path without one has none). */
function fileRows(db: DatabaseSync, paths: readonly string[]): Map<string, ReachRow> {
  const rows = new Map<string, ReachRow>();
  const of = db.prepare(FILES_OF);
  for (let i = 0; i < paths.length; i += CHUNK) {
    for (const row of of.all(JSON.stringify(paths.slice(i, i + CHUNK))) as unknown as ReachRow[]) rows.set(row.path, row);
  }
  return rows;
}

const CLAIM = `
  INSERT INTO tile_library_files (path, state, bytes, sha256, reason, at, retry_at) VALUES (?, 'fetching', 0, '', '', ?, ?)
  ON CONFLICT (path) DO UPDATE SET state = 'fetching', bytes = 0, sha256 = '', reason = '', at = excluded.at, retry_at = excluded.retry_at, parts_left = '', parts_more = 0
  WHERE tile_library_files.state NOT IN ('kept', 'blocked') AND tile_library_files.retry_at <= ?`;

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The views whose names are an account's own tiles; in local mode the folder's pages shown in a frame too. */
const OWN_VIEWS = ['draft', 'published'] as const;
const LOCAL_OWN_VIEWS = ['draft', 'published', 'shown'] as const;

/** One walk of an account's names: what they reach, within `limit` paths. */
function walk(db: DatabaseSync, user: string, views: readonly string[], limit: number, now: number): Reach {
  let files = 0;
  let bytes = 0;
  const todo: string[] = [];
  const left: string[] = [];
  const names = db.prepare(`SELECT path FROM tile_library_names WHERE user_id = ? AND view IN (${views.map((v) => `'${v}'`).join(', ')}) LIMIT ?`).all(user, limit) as { path: string }[];
  const { paths, cut, read } = walkParts(db, names.map((n) => n.path), limit);
  const rows = fileRows(db, paths);
  for (const p of paths) {
    const r = rows.get(p) ?? { path: p, state: null, bytes: null, retry_at: null, parts_left: null };
    if (r.state === 'kept') {
      files++;
      bytes += r.bytes ?? 0;
      if (r.parts_left) left.push(r.path);
    } else if (r.state === 'fetching' && (r.retry_at ?? 0) > now) files++;
    else if (r.state === 'blocked' || (r.state === 'failed' && (r.retry_at ?? 0) > now)) continue;
    else todo.push(r.path);
  }
  return { files, bytes, todo, left, paths, cut, read: names.length + read };
}

/**
 * The file of a local hub (which has no hub database): the same tables, with a table of users that
 * holds the local one, at the file's own version 2. A file at another version is refused, and left
 * as it is.
 */
export function openLocalLibraryDb(dataDir: string): DatabaseSync {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'tile-libraries.sqlite'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  if (version === 0) {
    transaction(db, () => {
      db.exec(`CREATE TABLE users (id TEXT PRIMARY KEY) STRICT; ${TILE_LIBRARY_TABLES}`);
      db.exec('PRAGMA user_version = 2');
    });
  } else if (version !== 2) {
    db.close();
    throw new Error(
      `tile-libraries.sqlite in ${dataDir} is at version ${version}, which this hub does not read. It holds only copies of tile libraries, which are fetched again: remove it.`,
    );
  }
  db.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)').run(LOCAL_USER);
  return db;
}

/** When a failed file is tried again: soon, after an hour (a file the host has not), or after a day. */
type Retry = 'short' | 'missing' | 'long';

/** Why a fetch failed, as kept, and when it is tried again. */
function reasonOf(error: unknown): { reason: Reason; retry: Retry; code: string } {
  if (error instanceof BusyError) return { reason: 'unreachable', retry: 'short', code: 'busy' };
  if (!(error instanceof FetchFailure)) return { reason: 'unreachable', retry: 'short', code: (error as Error)?.name ?? 'Error' };
  const code = error.code === 'status' ? `status_${error.status ?? 0}` : error.code;
  switch (error.code) {
    case 'status': {
      const status = error.status ?? 0;
      if (status === 404 || status === 410) return { reason: 'missing', retry: 'missing', code };
      if (status === 429 || status >= 500) return { reason: 'unreachable', retry: 'short', code };
      return { reason: 'status', retry: 'long', code };
    }
    case 'too_large':
      return { reason: 'too_large', retry: 'long', code };
    case 'redirect':
      return { reason: 'redirect', retry: 'long', code };
    case 'not_public':
    case 'tls':
    case 'address':
    case 'encoding':
      return { reason: 'refused', retry: 'long', code };
    default:
      // lookup, connect, timeout, aborted.
      return { reason: 'unreachable', retry: 'short', code };
  }
}

/** Removes a kept file's bytes when no kept row has them any more (two paths may hold the same bytes). */
function dropBytes(db: DatabaseSync, dir: string, sha256: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(sha256)) return false;
  if (db.prepare("SELECT 1 FROM tile_library_files WHERE sha256 = ? AND state = 'kept'").get(sha256)) return false;
  fs.rmSync(path.join(dir, sha256), { force: true });
  return true;
}

/**
 * `hub admin mirror block <path>`: the file is taken down. Its
 * bytes go from the disk at once, it is never served, claimed or fetched while it is blocked, what it
 * named in turn is no longer followed, and a tile that names it is told. The blocked row keeps the
 * bytes' hash, and the hub keeps those bytes under no path (so that the
 * same file cannot come back under another form of the path): every other path kept with them is blocked
 * too (`also`), and one fetched later with them is not kept but blocked (TileLibraries). Works on the
 * hub's database from any process; the running hub answers 404 from its next request. `knownSha`: the
 * bytes' hash the record of takedowns kept (takedowns.ts), for a database restored without the row.
 */
export function blockLibraryFile(db: DatabaseSync, dir: string, requestPath: string, now: number, knownSha?: string): { was: string | null; bytesRemoved: boolean; also: string[] } {
  if (!mirrorPath(requestPath).ok) throw new Error(`"${requestPath}" is no path of a code host's file that the hub serves (/npm/<package>@<version>/..., /gh/<user>/<repo>@<version>/..., /ajax/libs/<library>/<version>/...)`);
  const before = db.prepare('SELECT state, sha256 FROM tile_library_files WHERE path = ?').get(requestPath) as { state: string; sha256: string } | undefined;
  const sha = (before?.state === 'kept' || before?.state === 'blocked') && /^[0-9a-f]{64}$/.test(before.sha256) ? before.sha256 : knownSha && /^[0-9a-f]{64}$/.test(knownSha) ? knownSha : '';
  const also = transaction(db, () => {
    db.prepare(
      "INSERT INTO tile_library_files (path, state, bytes, sha256, reason, at, retry_at) VALUES (?, 'blocked', 0, ?, 'blocked', ?, 0) ON CONFLICT (path) DO UPDATE SET state = 'blocked', bytes = 0, sha256 = excluded.sha256, reason = 'blocked', at = excluded.at, retry_at = 0, parts_left = '', parts_more = 0",
    ).run(requestPath, sha, now);
    const others = sha
      ? (
          db
            .prepare("UPDATE tile_library_files SET state = 'blocked', bytes = 0, reason = 'blocked', at = ?, retry_at = 0, parts_left = '', parts_more = 0 WHERE sha256 = ? AND state = 'kept' RETURNING path")
            .all(now, sha) as { path: string }[]
        ).map((r) => r.path)
      : [];
    const parts = db.prepare('DELETE FROM tile_library_parts WHERE parent = ?');
    for (const p of [requestPath, ...others]) parts.run(p);
    return others.sort();
  });
  const bytesRemoved = sha && before?.state === 'kept' ? dropBytes(db, dir, sha) : false;
  return { was: before?.state ?? null, bytesRemoved, also };
}

/**
 * `hub admin mirror unblock <path>`: the file may be fetched again for whoever names it, and so may
 * every path blocked for having its bytes. The paths unblocked; none when it was not blocked.
 */
export function unblockLibraryFile(db: DatabaseSync, requestPath: string): string[] {
  const row = db.prepare("SELECT sha256 FROM tile_library_files WHERE path = ? AND state = 'blocked'").get(requestPath) as { sha256: string } | undefined;
  if (!row) return [];
  const gone = db
    .prepare("DELETE FROM tile_library_files WHERE state = 'blocked' AND (path = ? OR (? <> '' AND sha256 = ?)) RETURNING path")
    .all(requestPath, row.sha256, row.sha256) as { path: string }[];
  return gone.map((r) => r.path).sort();
}

/** `hub admin mirror list`: the hub's totals against its bounds, and who holds and fetches the most. */
export interface LibraryReport {
  kept: { files: number; bytes: number };
  today: { fetches: number; bytes: number };
  bounds: Pick<
    LibraryBounds,
    'hubFiles' | 'hubBytes' | 'hubDayFetches' | 'hubDayBytes' | 'accountFiles' | 'accountBytes' | 'dayFetches' | 'dayBytes' | 'previewFiles' | 'previewBytes' | 'previewDayFetches' | 'previewDayBytes'
  >;
  /** What an account's own tiles reach and what its previews reach, ordered by both together. */
  holders: { user: string; files: number; bytes: number; cut: boolean; preview: { files: number; bytes: number; cut: boolean } }[];
  fetchers: { user: string; fetches: number; bytes: number; shownFetches: number; shownBytes: number }[];
  blocked: string[];
}

export function libraryReport(db: DatabaseSync, now: number, top = 10, bounds: Readonly<LibraryBounds> = LIBRARY_BOUNDS): LibraryReport {
  const day = dayOf(now);
  const kept = db.prepare("SELECT COUNT(*) AS files, COALESCE(SUM(bytes), 0) AS bytes FROM tile_library_files WHERE state = 'kept'").get() as { files: number; bytes: number };
  const today = (db.prepare('SELECT fetches, bytes FROM tile_library_hub_days WHERE day = ?').get(day) as { fetches: number; bytes: number } | undefined) ?? { fetches: 0, bytes: 0 };
  const users = db.prepare('SELECT DISTINCT user_id AS id FROM tile_library_names').all() as { id: string }[];
  const holders = users
    .map(({ id }) => {
      const reach = walk(db, id, OWN_VIEWS, bounds.accountFiles + 1, now);
      const preview = walk(db, id, ['shown'], bounds.previewFiles + 1, now);
      return { user: id, files: reach.files, bytes: reach.bytes, cut: reach.cut, preview: { files: preview.files, bytes: preview.bytes, cut: preview.cut } };
    })
    .filter((h) => h.files + h.preview.files > 0)
    .sort((a, b) => b.bytes + b.preview.bytes - (a.bytes + a.preview.bytes) || b.files + b.preview.files - (a.files + a.preview.files) || a.user.localeCompare(b.user))
    .slice(0, top);
  const fetchers = (
    db
      .prepare(
        'SELECT user_id AS user, fetches, bytes, shown_fetches AS shownFetches, shown_bytes AS shownBytes FROM tile_library_days WHERE day = ? ORDER BY fetches + shown_fetches DESC, bytes + shown_bytes DESC, user_id LIMIT ?',
      )
      .all(day, top) as unknown as LibraryReport['fetchers']
  ).map((f) => ({ ...f }));
  const blocked = (db.prepare("SELECT path FROM tile_library_files WHERE state = 'blocked' ORDER BY path").all() as { path: string }[]).map((r) => r.path);
  const { hubFiles, hubBytes, hubDayFetches, hubDayBytes, accountFiles, accountBytes, dayFetches, dayBytes, previewFiles, previewBytes, previewDayFetches, previewDayBytes } = bounds;
  return {
    kept: { ...kept },
    today: { ...today },
    bounds: { hubFiles, hubBytes, hubDayFetches, hubDayBytes, accountFiles, accountBytes, dayFetches, dayBytes, previewFiles, previewBytes, previewDayFetches, previewDayBytes },
    holders,
    fetchers,
    blocked,
  };
}

/** The libraries of tiles: their names, their files, their fetches and the mirror's answers. */
export class TileLibraries {
  readonly mode: TileLibrariesMode;
  readonly bounds: Readonly<LibraryBounds>;
  readonly #open: () => DatabaseSync;
  readonly #ownsDb: boolean;
  #opened: DatabaseSync | null = null;
  readonly #dir: string;
  readonly #workers: HubWorkers;
  readonly #fetch: { bases: Record<CodeHost, string>; policy: AddressPolicy; lookup: Lookup; ca?: string | Buffer | (string | Buffer)[] } | null;
  readonly #log: (line: string) => void;
  readonly #storedView: TileLibrariesOptions['storedView'];
  readonly #suspensions: (() => string) | null;
  /** The collector's round under way: one at a time. */
  #round: Promise<{ files: number; bytes: number }> | null = null;
  readonly #paused: (user: string) => boolean;
  readonly #active: (alias: string) => string;
  readonly #now: () => number;
  readonly #closing = new AbortController();
  /** Claimed files waiting for their fetch, by account, taken in turns. */
  readonly #queue = new Map<string, Claimed[]>();
  #queued = 0;
  #running = 0;
  /** The files this process fetches now, let go when it closes. */
  readonly #fetching = new Set<string>();
  /** Requests of the mirror waiting for a file, by its path. */
  readonly #waiters = new Map<string, Set<() => void>>();
  #waiting = 0;
  #poll: NodeJS.Timeout | null = null;
  readonly #timers: NodeJS.Timeout[] = [];
  /** When a bound was last logged, per account and bound: once an hour. */
  readonly #logged = new Map<string, number>();
  readonly #idle = new Set<() => void>();
  /** Tests: the rows of names and parts the walks of this process read. */
  walked = 0;
  #fileQuery: StatementSync | null = null;

  constructor(options: TileLibrariesOptions) {
    this.mode = options.mode;
    this.bounds = Object.freeze({ ...LIBRARY_BOUNDS, ...options.bounds });
    this.#open = options.db;
    this.#ownsDb = options.ownsDb ?? false;
    this.#dir = options.dir;
    this.#workers = options.workers;
    this.#log = options.log;
    this.#storedView = options.storedView;
    this.#suspensions = options.suspensions ?? null;
    this.#paused = options.paused ?? (() => false);
    this.#active = options.active ?? (() => '1');
    this.#now = options.now ?? Date.now;
    const fetch = options.fetch;
    this.#fetch =
      options.mode === 'direct' || fetch === undefined
        ? null
        : fetch === 'hosts'
          ? { bases: { ...CODE_HOSTS }, policy: PUBLIC_ONLY, lookup: systemLookup() }
          : { bases: { ...fetch.bases }, policy: fetch.policy, lookup: fetch.lookup, ...(fetch.ca ? { ca: fetch.ca } : {}) };
  }

  get #db(): DatabaseSync {
    return (this.#opened ??= this.#open());
  }

  /** In local mode a frame's page is the account's own, and previews have no budget of their own. */
  get #ownViews(): readonly string[] {
    return this.#ownsDb ? LOCAL_OWN_VIEWS : OWN_VIEWS;
  }

  /** A view of an account was stored (SnapshotStore.whenStored): what its pages name, and what is due fetched. */
  stored(user: string, view: BoardView, digest: string, pages: ReadonlyMap<string, string>): void {
    if (this.mode === 'direct') return;
    this.#safely(() => {
      this.#record(user, view, digest, pages);
      this.#look(user);
    });
  }

  /**
   * The owner's board or check of a view: its names read again when they were read from another state
   * of it (`digest`: the stored snapshot's; in local mode one made of the pages), and what is due
   * fetched. Then the problems its pages have with their libraries. The account's names are
   * walked once for both.
   */
  board(user: string, view: BoardView, digest: string | null, pages: ReadonlyMap<string, string>): Problem[] {
    if (this.mode === 'direct') return [];
    // A local hub whose pages name no host has nothing to keep: its file is not even made.
    if (this.#ownsDb && !this.#opened && ![...pages.values()].some(mentionsHost)) return [];
    let look: Look | null = null;
    this.#safely(() => {
      const recorded = this.#db.prepare('SELECT digest FROM tile_library_views WHERE user_id = ? AND view = ?').get(user, view) as { digest: string } | undefined;
      const state = digest ?? `paths:${[...new Set([...pages.values()].flatMap((html) => servedPaths(pageNames(html))))].sort().join(' ')}`;
      if (recorded?.digest !== state) this.#record(user, view, state, pages);
      look = this.#look(user);
    });
    return this.problems(user, pages, look);
  }

  /**
   * A page shown to a signed-in person as a preview of the library, or a local hub's page: its names,
   * kept a week. A preview's fetches count for the previews of that person, never for their own
   * tiles. `held`: something the page names is not had and is not
   * fetched now for a bound (the preview says so: widget-server.ts).
   */
  shown(user: string, html: string): { held: boolean } {
    if (this.mode === 'direct') return { held: false };
    const paths = servedPaths(pageNames(html)).slice(0, this.bounds.shownPaths);
    if (paths.length === 0) return { held: false };
    let held = false;
    this.#safely(() => {
      const now = this.#now();
      transaction(this.#db, () => {
        const add = this.#db.prepare(
          "INSERT INTO tile_library_names (user_id, view, path, named_at) VALUES (?, 'shown', ?, ?) ON CONFLICT (user_id, view, path) DO UPDATE SET named_at = excluded.named_at",
        );
        for (const p of paths) add.run(user, p, now);
        this.#db
          .prepare(
            "DELETE FROM tile_library_names WHERE user_id = ? AND view = 'shown' AND path NOT IN (SELECT path FROM tile_library_names WHERE user_id = ? AND view = 'shown' ORDER BY named_at DESC, path LIMIT ?)",
          )
          .run(user, user, this.bounds.shownPaths);
      });
      const look = this.#look(user);
      const bound = this.#ownsDb ? look.bound : look.previewBound;
      if (!bound) return;
      held = paths.some((p) => {
        const row = this.#file(p);
        return !row || row.state === 'failed' || (row.state === 'fetching' && row.retry_at <= now);
      });
    });
    return { held };
  }

  /**
   * A file of the mirror: what is kept at `requestPath`, after a wait for one that is being
   * fetched; null when there is none or it is blocked; `busy` when too many requests wait
   * already. One row read: who names it is not asked at a request (a walk
   * up the parts at each request would let one account make another's library file answer 404, and
   * cost 15 ms of the main loop for a chain's last file); what only suspended accounts or
   * accounts being deleted name goes at the collector's round, which their mark starts. Never fetches,
   * and reads nothing of the file (widget-server.ts answers 304 or streams it).
   */
  async answer(requestPath: string): Promise<MirrorFile | 'busy' | null> {
    if (this.mode === 'direct' || this.#closing.signal.aborted) return null;
    if (!mirrorPath(requestPath).ok) return null;
    let row = this.#file(requestPath);
    if (row?.state === 'fetching' && row.retry_at > this.#now()) {
      if (this.#waiting >= this.bounds.waiters) return 'busy';
      await this.#waitFor(requestPath);
      row = this.#file(requestPath);
    }
    if (row?.state !== 'kept' || !/^[0-9a-f]{64}$/.test(row.sha256)) return null;
    return { file: path.join(this.#dir, row.sha256), size: row.bytes, sha256: row.sha256 };
  }

  /**
   * The problems the pages have with their libraries, each on its page's file; none
   * when they cannot be read. `look`: the account's look of the same request, whose bound it uses.
   */
  problems(user: string, pages: ReadonlyMap<string, string>, look: Look | null = null): Problem[] {
    if (this.mode === 'direct') return [];
    try {
      return this.#problems(user, pages, look);
    } catch (error) {
      this.#log(`library.error ${(error as Error)?.name ?? 'Error'}`);
      return [];
    }
  }

  #problems(user: string, pages: ReadonlyMap<string, string>, look: Look | null): Problem[] {
    const out: Problem[] = [];
    // The look's bound, null too, is the request's: the names are walked again only without a look.
    let bound: Bound | null | undefined = look ? look.bound : undefined;
    const boundNow = (): Bound | null => {
      if (bound === undefined) bound = this.#fetch ? this.#boundNow(user) : null;
      return bound;
    };
    const budget = { rows: this.bounds.lookRows };
    for (const [name, html] of pages) {
      const file = `widgets/${name}/index.html`;
      const mine: Problem[] = [];
      for (const named of pageNames(html).addresses) {
        if (named.path === '') continue;
        const address = named.address;
        if (named.fault) {
          mine.push(problemOf(named.fault === 'kind' ? 'warning' : 'error', file, say('problem.library_not_served', { address, reason: say(`library.fault.${named.fault}`) })));
          continue;
        }
        const row = this.#file(named.path);
        if (row?.state === 'blocked') {
          mine.push(problemOf('error', file, say('problem.library_blocked', { address })));
        } else if (row?.state === 'failed') {
          mine.push(problemOf(row.reason === 'unreachable' ? 'warning' : 'error', file, say('problem.library_not_had', { address, reason: this.#reasonSentence(row.reason) })));
        } else if (row?.state === 'kept') {
          if (row.parts_more) mine.push(problemOf('warning', file, say('problem.library_parts_cut', { address, n: MAX_PARTS })));
          const left = row.parts_left ? row.parts_left.split('\n')[0]! : null;
          if (left && boundNow()) mine.push(problemOf('warning', file, say('problem.library_part_not_fetched', { part: left, address, reason: this.#boundSentence(bound!) })));
          for (const part of this.#lostParts(named.path, budget)) {
            if (part.state === 'blocked') {
              mine.push(problemOf('error', file, say('problem.library_part_blocked', { part: part.path, address })));
            } else if (part.state === 'failed') {
              const row = this.#file(part.path);
              mine.push(problemOf(row?.reason === 'unreachable' ? 'warning' : 'error', file, say('problem.library_part_not_had', { part: part.path, address, reason: this.#reasonSentence(row?.reason ?? 'unreachable') })));
            } else if (boundNow()) {
              mine.push(problemOf('warning', file, say('problem.library_part_not_fetched', { part: part.path, address, reason: this.#boundSentence(bound!) })));
            }
          }
        } else if (!row || row.retry_at <= this.#now()) {
          if (boundNow()) mine.push(problemOf('warning', file, say('problem.library_not_fetched', { address, reason: this.#boundSentence(bound!) })));
        }
      }
      const loose = looseHost(html);
      if (loose) mine.push(problemOf('warning', file, say('problem.library_loose', { host: loose })));
      out.push(...mine.slice(0, 10));
    }
    return out;
  }

  /**
   * Starts the collector's rounds (at the hub's start, hub.ts): the first after a minute, then every
   * hour, and one as soon as an account was suspended or marked for deletion, which this process sees
   * within `suspensionsMs` whichever process marked it (the
   * mirror does not ask who names a file, so what only such accounts name goes at this round).
   */
  start(signal: AbortSignal, timing: { firstMs?: number; everyMs?: number } = {}): void {
    if (this.mode === 'direct') return;
    const go = () => {
      if (!signal.aborted && !this.#closing.signal.aborted) void this.collect().catch((error: unknown) => this.#log(`library.collect-failed ${(error as Error)?.name ?? 'Error'}`));
    };
    let marks: string | null = null;
    const look = () => {
      if (!this.#suspensions) return;
      let now: string;
      try {
        now = this.#suspensions();
      } catch {
        return;
      }
      // The first look only learns where things stand; a change after it starts a round.
      if (marks !== null && now !== marks) go();
      marks = now;
    };
    const timers = [setTimeout(go, timing.firstMs ?? MINUTE), setInterval(go, timing.everyMs ?? HOUR)];
    if (this.#suspensions) timers.push(setInterval(look, this.bounds.suspensionsMs));
    look();
    for (const timer of timers) timer.unref?.();
    this.#timers.push(...timers);
    signal.addEventListener('abort', () => timers.forEach((t) => clearTimeout(t)), { once: true });
  }

  /**
   * One round of the collector, after the one under way if there is one: previews' names older than a
   * week go, and counts of days before yesterday; views whose names were never read are read; every
   * account that is neither suspended nor being deleted is looked at (what failed for a while is tried
   * again), one at a time with the main loop's turn after each;
   * then a file that none of their names reaches goes, a few at a time: one that the names of a
   * suspended account or one being deleted reach at once if it was kept or tried before the round began,
   * any other an hour after it was kept or tried; and bytes that
   * no kept file is, an hour old. A blocked file stays blocked.
   */
  async collect(): Promise<{ files: number; bytes: number }> {
    if (this.mode === 'direct') return { files: 0, bytes: 0 };
    while (this.#round) await this.#round.catch(() => {});
    const round = this.#collect();
    this.#round = round;
    try {
      return await round;
    } finally {
      if (this.#round === round) this.#round = null;
    }
  }

  async #collect(): Promise<{ files: number; bytes: number }> {
    const now = this.#now();
    const db = this.#db;
    db.prepare("DELETE FROM tile_library_names WHERE view = 'shown' AND named_at < ?").run(now - this.bounds.shownMs);
    db.prepare('DELETE FROM tile_library_days WHERE day < ?').run(dayOf(now - DAY));
    db.prepare('DELETE FROM tile_library_hub_days WHERE day < ?').run(dayOf(now - DAY));
    // Views whose names were never read (stored by a hub without libraries, or while it was
    // `direct`): read once.
    if (this.#storedView) {
      for (const view of ['draft', 'published'] as const) {
        const users = db.prepare('SELECT id FROM users WHERE id NOT IN (SELECT user_id FROM tile_library_views WHERE view = ?) LIMIT 500').all(view) as { id: string }[];
        for (const { id } of users) {
          if (this.#closing.signal.aborted) break;
          const loaded = await this.#storedView(id, view).catch(() => null);
          this.#safely(() => this.#record(id, view, loaded?.digest ?? '', loaded?.html ?? new Map()));
          await yieldToLoop();
        }
      }
    }
    // Every account with names that may be served: looked at, and what its names reach is kept.
    const reached = new Set<string>();
    let whole = true;
    let after = '';
    const nextUsers = db.prepare(`SELECT DISTINCT n.user_id AS id FROM tile_library_names n JOIN users u ON u.id = n.user_id WHERE n.user_id > ? AND ${this.#active('u')} ORDER BY n.user_id LIMIT 100`);
    for (;;) {
      if (this.#closing.signal.aborted) return { files: 0, bytes: 0 };
      const users = nextUsers.all(after) as { id: string }[];
      if (users.length === 0) break;
      for (const { id } of users) {
        if (this.#closing.signal.aborted) return { files: 0, bytes: 0 };
        try {
          for (const p of this.#look(id).paths) reached.add(p);
        } catch (error) {
          // Nothing it reaches is known this round: nothing is removed.
          whole = false;
          this.#log(`library.error ${(error as Error)?.name ?? 'Error'}`);
        }
        after = id;
        await yieldToLoop();
      }
    }
    // What the names of the accounts that may not be served (suspended, being deleted) reach and no
    // other's does: it goes now, whatever its age.
    const departed = new Set<string>();
    if (whole && this.#active('u') !== '1') {
      let from = '';
      const nextInactive = db.prepare(`SELECT DISTINCT n.user_id AS id FROM tile_library_names n JOIN users u ON u.id = n.user_id WHERE n.user_id > ? AND NOT ${this.#active('u')} ORDER BY n.user_id LIMIT 100`);
      for (;;) {
        if (this.#closing.signal.aborted) return { files: 0, bytes: 0 };
        const users = nextInactive.all(from) as { id: string }[];
        if (users.length === 0) break;
        for (const { id } of users) {
          this.#safely(() => {
            for (const kind of ['own', 'shown'] as const) for (const p of this.#walk(id, kind, now).paths) if (!reached.has(p)) departed.add(p);
          });
          from = id;
          await yieldToLoop();
        }
      }
    }
    let dropped = 0;
    if (whole) {
      // The files no name reaches, 10 at a time in a step of their own (their parts go with them, 50
      // each at most); one a name of an account that may be served names directly stays.
      const page = db.prepare("SELECT path, at FROM tile_library_files WHERE path > ? AND state <> 'blocked' AND NOT (state = 'fetching' AND retry_at > ?) ORDER BY path LIMIT 200");
      const drop = db.prepare(
        `DELETE FROM tile_library_files WHERE path = ? AND state <> 'blocked' AND at < ? AND NOT (state = 'fetching' AND retry_at > ?)
           AND NOT EXISTS (SELECT 1 FROM tile_library_names n JOIN users u ON u.id = n.user_id WHERE n.path = tile_library_files.path AND ${this.#active('u')})`,
      );
      let from = '';
      for (;;) {
        if (this.#closing.signal.aborted) break;
        const rows = page.all(from, now) as { path: string; at: number }[];
        if (rows.length === 0) break;
        from = rows.at(-1)!.path;
        // An hour old, or reached only by accounts that may not be served and kept or tried before this
        // round began (one kept meanwhile, for an account looked at meanwhile, waits for its hour).
        const gone = rows.filter((r) => !reached.has(r.path) && (r.at < now - HOUR || (departed.has(r.path) && r.at < now))).map((r) => ({ path: r.path, before: departed.has(r.path) ? now : now - HOUR }));
        for (let i = 0; i < gone.length; i += 10) {
          dropped += transaction(db, () => gone.slice(i, i + 10).reduce((n, g) => n + Number(drop.run(g.path, g.before, now).changes), 0));
          await yieldToLoop();
        }
        await yieldToLoop();
      }
    }
    // Bytes that no kept file is, an hour old: each looked up by its hash, the loop's turn every 100.
    let removed = 0;
    const kept = db.prepare("SELECT 1 FROM tile_library_files WHERE sha256 = ? AND state = 'kept'");
    const entries = await fsp.readdir(this.#dir).catch(() => [] as string[]);
    for (const [i, entry] of entries.entries()) {
      if (this.#closing.signal.aborted) break;
      if (i % 100 === 99) await yieldToLoop();
      if (kept.get(entry)) continue;
      const file = path.join(this.#dir, entry);
      const stat = await fsp.lstat(file).catch(() => null);
      if (!stat?.isFile() || stat.mtimeMs > now - HOUR) continue;
      // Kept again since (another process): it stays.
      if (kept.get(entry)) continue;
      await fsp.rm(file, { force: true });
      removed += stat.size;
    }
    if (dropped > 0 || removed > 0) this.#log(`library.collected files=${dropped} bytes=${removed}`);
    return { files: dropped, bytes: removed };
  }

  /** Resolves once nothing is fetched or waits to be (tests). */
  settled(): Promise<void> {
    if (this.#running === 0 && this.#queued === 0) return Promise.resolve();
    return new Promise((resolve) => this.#idle.add(resolve));
  }

  /**
   * The memory step of an account's deletion: what this process holds for a deleted account. Its waiting
   * fetches are let go (the claims too, for whoever else names the file); a fetch already under way ends
   * and is kept for nobody in particular. Its names, views and days went with its row (ON DELETE
   * CASCADE); the files only it named go at the collector's next round.
   */
  forget(user: string): void {
    const list = this.#queue.get(user);
    if (list) {
      this.#queue.delete(user);
      this.#queued -= list.length;
      this.#release(list.map((item) => item.path));
    }
    for (const key of [...this.#logged.keys()]) if (key.startsWith(`${user} `)) this.#logged.delete(key);
    if (this.#running === 0 && this.#queued === 0) {
      for (const resolve of [...this.#idle]) resolve();
      this.#idle.clear();
    }
  }

  /** Claims of this process let go: the files are fetched by whoever claims them next. */
  #release(paths: readonly string[]): void {
    if (paths.length === 0 || !this.#opened) return;
    try {
      const free = this.#opened.prepare("DELETE FROM tile_library_files WHERE path = ? AND state = 'fetching'");
      for (const p of paths) free.run(p);
    } catch {
      // The database closed first.
    }
    for (const p of paths) this.#wake(p);
  }

  close(): void {
    this.#closing.abort();
    for (const timer of this.#timers.splice(0)) clearTimeout(timer);
    if (this.#poll) clearInterval(this.#poll);
    this.#poll = null;
    for (const set of [...this.#waiters.values()]) for (const wake of [...set]) wake();
    // What was claimed and not fetched is let go, for another process.
    const left = [...[...this.#queue.values()].flat().map((item) => item.path), ...this.#fetching];
    this.#queue.clear();
    this.#queued = 0;
    this.#release(left);
    for (const resolve of [...this.#idle]) resolve();
    this.#idle.clear();
    if (this.#ownsDb && this.#opened) {
      try {
        this.#opened.close();
      } catch {
        // Closed already.
      }
    }
  }

  /** What an account's view names, in place of what it named. */
  #record(user: string, view: BoardView, digest: string, pages: ReadonlyMap<string, string>): void {
    const paths = new Set<string>();
    for (const html of pages.values()) {
      for (const p of servedPaths(pageNames(html))) if (paths.size < this.bounds.viewPaths) paths.add(p);
    }
    const now = this.#now();
    transaction(this.#db, () => {
      // An account that went meanwhile: nothing to keep.
      if (!this.#db.prepare('SELECT 1 FROM users WHERE id = ?').get(user)) return;
      this.#db.prepare('DELETE FROM tile_library_names WHERE user_id = ? AND view = ?').run(user, view);
      const add = this.#db.prepare('INSERT INTO tile_library_names (user_id, view, path, named_at) VALUES (?, ?, ?, ?)');
      for (const p of paths) add.run(user, view, p, now);
      this.#db
        .prepare('INSERT INTO tile_library_views (user_id, view, digest) VALUES (?, ?, ?) ON CONFLICT (user_id, view) DO UPDATE SET digest = excluded.digest')
        .run(user, view, digest);
    });
  }

  /**
   * One look at an account's names (one walk of its own tiles' names and one of its
   * previews', each at most its file bound and one path more): what is due is claimed and queued, unless
   * the account is suspended or being deleted, and the bounds that hold its next fetches are told.
   */
  #look(user: string): Look {
    if (this.#paused(user)) return NO_LOOK;
    const own = transaction(this.#db, () => this.#claim(user, 'own'));
    const shown = this.#ownsDb ? null : transaction(this.#db, () => this.#claim(user, 'shown'));
    this.#enqueue(user, [...own.claimed, ...(shown?.claimed ?? [])]);
    return { bound: own.bound, previewBound: shown?.bound ?? null, paths: shown ? [...own.paths, ...shown.paths] : own.paths };
  }

  #walk(user: string, kind: Kind, now: number): Reach {
    const reach = walk(this.#db, user, kind === 'own' ? this.#ownViews : ['shown'], (kind === 'own' ? this.bounds.accountFiles : this.bounds.previewFiles) + 1, now);
    this.walked += reach.read;
    return reach;
  }

  /**
   * What an account's names of one kind reach and the hub has not, claimed within the bounds (inside a
   * transaction); parts a kept file left for an account with room are taken into its parts first.
   */
  #claim(user: string, kind: Kind): { claimed: Claimed[]; bound: Bound | null; paths: string[] } {
    const now = this.#now();
    const b = this.bounds;
    let reach = this.#walk(user, kind, now);
    if (!this.#fetch || this.#paused(user)) return { claimed: [], bound: null, paths: reach.paths };
    const counts = this.#counts(user, now);
    // What its names reach and it has not yet takes its room first.
    let room = this.#roomOf(kind, reach, counts) - reach.todo.length;
    if (reach.left.length > 0 && room > 0) {
      for (const parent of reach.left) {
        if (room <= 0) break;
        room -= this.#takeParts(parent, [], room);
      }
      reach = this.#walk(user, kind, now);
    }
    const claimed: Claimed[] = [];
    let bound = this.#boundOf(kind, reach, counts);
    const take = this.#db.prepare(CLAIM);
    const held = { files: reach.files, bytes: reach.bytes };
    for (const p of reach.todo) {
      if (bound || this.#queued + claimed.length >= b.queue) break;
      const mirrored = mirrorPath(p);
      if (!mirrored.ok) continue;
      if (Number(take.run(p, now, now + b.claimMs, now).changes) === 0) continue;
      claimed.push({ path: p, host: mirrored.host, kind });
      held.files++;
      (kind === 'own' ? counts.day : counts.shown).fetches++;
      counts.hubDay.fetches++;
      counts.hub.files++;
      bound = this.#boundOf(kind, held, counts);
    }
    if (claimed.length > 0) {
      const column = kind === 'own' ? 'fetches' : 'shown_fetches';
      this.#db
        .prepare(`INSERT INTO tile_library_days (user_id, day, ${column}) VALUES (?, ?, ?) ON CONFLICT (user_id, day) DO UPDATE SET ${column} = ${column} + excluded.${column}`)
        .run(user, dayOf(now), claimed.length);
      this.#db.prepare('INSERT INTO tile_library_hub_days (day, fetches) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET fetches = fetches + excluded.fetches').run(dayOf(now), claimed.length);
    }
    // The walk stopped at the bound: what it did not reach is the account's bound, or its previews'.
    if (!bound && reach.cut) bound = kind === 'own' ? 'account' : 'preview_kept';
    if (bound) this.#logBound(user, bound, now);
    return { claimed, bound, paths: reach.paths };
  }

  /** How many more files an account may have fetched for one kind: what its bound leaves (parts it may take). */
  #roomOf(kind: Kind, held: { files: number }, counts: Counts): number {
    const b = this.bounds;
    return kind === 'own' ? Math.min(b.accountFiles - held.files, b.dayFetches - counts.day.fetches) : Math.min(b.previewFiles - held.files, b.previewDayFetches - counts.shown.fetches);
  }

  /**
   * A kept file's parts, at most `room` of them, the rest left on its row for an account with
   * room (an account's bound bounds the parts its fetches record).
   * `found` is what a scan found now; with none, what was left before.
   */
  #takeParts(parent: string, found: readonly string[], room: number): number {
    const row = this.#db.prepare('SELECT parts_left FROM tile_library_files WHERE path = ?').get(parent) as { parts_left: string } | undefined;
    const all = [...new Set([...found, ...(row?.parts_left ? row.parts_left.split('\n') : [])])];
    const take = all.slice(0, Math.max(0, room));
    const part = this.#db.prepare('INSERT OR IGNORE INTO tile_library_parts (parent, path) VALUES (?, ?)');
    for (const p of take) part.run(parent, p);
    this.#db.prepare('UPDATE tile_library_files SET parts_left = ? WHERE path = ?').run(all.slice(take.length).join('\n'), parent);
    return take.length;
  }

  #counts(user: string, now: number): Counts {
    const day = dayOf(now);
    const mine = this.#db.prepare('SELECT fetches, bytes, shown_fetches, shown_bytes FROM tile_library_days WHERE user_id = ? AND day = ?').get(user, day) as
      | { fetches: number; bytes: number; shown_fetches: number; shown_bytes: number }
      | undefined;
    const hubDay = this.#db.prepare('SELECT fetches, bytes FROM tile_library_hub_days WHERE day = ?').get(day) as { fetches: number; bytes: number } | undefined;
    const hub = this.#db
      .prepare("SELECT COUNT(*) AS files, COALESCE(SUM(bytes), 0) AS bytes FROM tile_library_files WHERE state = 'kept' OR (state = 'fetching' AND retry_at > ?)")
      .get(now) as { files: number; bytes: number };
    return {
      day: { fetches: mine?.fetches ?? 0, bytes: mine?.bytes ?? 0 },
      shown: { fetches: mine?.shown_fetches ?? 0, bytes: mine?.shown_bytes ?? 0 },
      hubDay: { fetches: hubDay?.fetches ?? 0, bytes: hubDay?.bytes ?? 0 },
      hub: { ...hub },
    };
  }

  /**
   * The bound that holds the next fetch of one kind (a preview's never the account's own),
   * with the hub's reserve: the last fifth of each of the hub's bounds is open only to an
   * account's own tiles while it holds or used less than an eighth of its own bound of that kind.
   */
  #boundOf(kind: Kind, held: { files: number; bytes: number }, c: Counts): Bound | null {
    const b = this.bounds;
    if (kind === 'own') {
      if (held.files >= b.accountFiles || held.bytes >= b.accountBytes) return 'account';
      if (c.day.fetches >= b.dayFetches || c.day.bytes >= b.dayBytes) return 'day';
    } else {
      // What the previews keep, a quarter of the account's own, and their day.
      if (held.files >= b.previewFiles || held.bytes >= b.previewBytes) return 'preview_kept';
      if (c.shown.fetches >= b.previewDayFetches || c.shown.bytes >= b.previewDayBytes) return 'preview_day';
    }
    const open = (hub: number, bound: number, mine: number, own: number): boolean => hub < bound * (1 - HUB_RESERVE) || (kind === 'own' && hub < bound && mine < own * SMALL_ACCOUNT);
    if (!open(c.hubDay.fetches, b.hubDayFetches, c.day.fetches, b.dayFetches) || !open(c.hubDay.bytes, b.hubDayBytes, c.day.bytes, b.dayBytes)) return 'hub_day';
    if (!open(c.hub.files, b.hubFiles, held.files, b.accountFiles) || !open(c.hub.bytes, b.hubBytes, held.bytes, b.accountBytes)) return 'hub';
    return null;
  }

  /** The bound that holds an account's own tiles' next fetch now, or null (a look of its own: problems without a look). */
  #boundNow(user: string): Bound | null {
    const now = this.#now();
    const reach = this.#walk(user, 'own', now);
    return this.#boundOf('own', reach, this.#counts(user, now)) ?? (reach.cut ? 'account' : null);
  }

  #logBound(user: string, bound: Bound, now: number): void {
    const key = `${user} ${bound}`;
    if ((this.#logged.get(key) ?? -Infinity) > now - HOUR) return;
    this.#logged.set(key, now);
    if (this.#logged.size > 10_000) this.#logged.delete(this.#logged.keys().next().value as string);
    this.#log(`library.bound ${bound} account=@${user}`);
  }

  #enqueue(user: string, claimed: readonly Claimed[]): void {
    if (claimed.length === 0) return;
    const list = this.#queue.get(user) ?? [];
    list.push(...claimed);
    this.#queue.set(user, list);
    this.#queued += claimed.length;
    this.#pump();
  }

  /** Fetches what was claimed, at most `atOnce` at a time, the accounts in turns. */
  #pump(): void {
    while (this.#running < this.bounds.atOnce && this.#queued > 0 && !this.#closing.signal.aborted) {
      const [user, list] = this.#queue.entries().next().value as [string, Claimed[]];
      const item = list.shift()!;
      this.#queue.delete(user);
      if (list.length > 0) this.#queue.set(user, list);
      this.#queued--;
      this.#running++;
      void this.#fetchOne(user, item)
        .catch((error: unknown) => this.#log(`library.error ${(error as Error)?.name ?? 'Error'}`))
        .finally(() => {
          this.#running--;
          this.#pump();
          if (this.#running === 0 && this.#queued === 0) {
            for (const resolve of [...this.#idle]) resolve();
            this.#idle.clear();
          }
        });
    }
  }

  async #fetchOne(user: string, item: Claimed): Promise<void> {
    this.#fetching.add(item.path);
    try {
      await this.#fetchClaimed(user, item);
    } finally {
      this.#fetching.delete(item.path);
    }
  }

  async #fetchClaimed(user: string, item: Claimed): Promise<void> {
    const fetch = this.#fetch!;
    const b = this.bounds;
    const now = this.#now();
    // An account suspended or being deleted since the claim: the claim is let go, for whoever else names the file.
    if (this.#paused(user)) {
      this.#release([item.path]);
      return;
    }
    // Bytes counted since the claim (other fetches that ended meanwhile) may have met a bound: the claim is let go.
    // Only the bounds of bytes are looked at again: the fetches and files counted this one at its claim.
    const counts = this.#counts(user, now);
    const bytesOnly: Counts = { day: { fetches: 0, bytes: counts.day.bytes }, shown: { fetches: 0, bytes: counts.shown.bytes }, hubDay: { fetches: 0, bytes: counts.hubDay.bytes }, hub: { files: 0, bytes: counts.hub.bytes } };
    const bound = this.#boundOf(item.kind, { files: 0, bytes: this.#walk(user, item.kind, now).bytes }, bytesOnly);
    if (bound) {
      this.#db.prepare("DELETE FROM tile_library_files WHERE path = ? AND state = 'fetching'").run(item.path);
      this.#logBound(user, bound, now);
      this.#wake(item.path);
      return;
    }
    this.#db.prepare("UPDATE tile_library_files SET retry_at = ? WHERE path = ? AND state = 'fetching'").run(now + b.requestMs + MINUTE, item.path);
    let bytes: Uint8Array;
    try {
      bytes = await fetchBounded(new URL(`${fetch.bases[item.host]}${item.path}`), {
        policy: fetch.policy,
        lookup: fetch.lookup,
        timeoutMs: this.bounds.requestMs,
        maxBytes: this.bounds.fileBytes,
        signal: this.#closing.signal,
        client: LIBRARY_CLIENT,
        accept: '*/*',
        what: 'the code host',
        ...(fetch.ca ? { ca: fetch.ca } : {}),
      });
    } catch (error) {
      this.#failed(item.path, error);
      return;
    }
    if (this.#closing.signal.aborted) return;
    const size = bytes.byteLength;
    await fsp.mkdir(this.#dir, { recursive: true });
    const temporary = path.join(this.#dir, `.fetched-${randomBytes(8).toString('hex')}`);
    await fsp.writeFile(temporary, bytes);
    let scan: FetchedScan;
    try {
      scan = await this.#workers.run<FetchedScan>('library', { bytes, path: item.path, host: item.host }, transferOf(bytes));
    } catch (error) {
      await fsp.rm(temporary, { force: true });
      this.#failed(item.path, error);
      return;
    }
    await fsp.rename(temporary, path.join(this.#dir, scan.sha256));
    if (this.#closing.signal.aborted) return;
    const at = this.#now();
    // Kept, its parts named and claimed, in one step: no process serves it before its parts are claimed.
    // A file an administrator blocked meanwhile stays blocked, and its bytes go.
    const kept = transaction(this.#db, () => {
      // Bytes an administrator blocked under another path are not kept under this one either.
      if (this.#db.prepare("SELECT 1 FROM tile_library_files WHERE state = 'blocked' AND sha256 = ?").get(scan.sha256)) {
        this.#db
          .prepare(
            "INSERT INTO tile_library_files (path, state, bytes, sha256, reason, at, retry_at) VALUES (?, 'blocked', 0, ?, 'blocked', ?, 0) ON CONFLICT (path) DO UPDATE SET state = 'blocked', bytes = 0, sha256 = excluded.sha256, reason = 'blocked', at = excluded.at, retry_at = 0, parts_left = '', parts_more = 0",
          )
          .run(item.path, scan.sha256, at);
        this.#log(`library.blocked-bytes ${item.path}`);
        return null;
      }
      const changed = Number(
        this.#db
          .prepare(
            "INSERT INTO tile_library_files (path, state, bytes, sha256, reason, at, retry_at, parts_left, parts_more) VALUES (?, 'kept', ?, ?, '', ?, 0, '', ?) ON CONFLICT (path) DO UPDATE SET state = 'kept', bytes = excluded.bytes, sha256 = excluded.sha256, reason = '', at = excluded.at, retry_at = 0, parts_left = '', parts_more = excluded.parts_more WHERE tile_library_files.state <> 'blocked'",
          )
          .run(item.path, size, scan.sha256, at, scan.more ? 1 : 0).changes,
      );
      if (changed === 0) return null;
      // An account deleted meanwhile counts nothing, and its names claim nothing more; the hub's day counts the bytes.
      const column = item.kind === 'own' ? 'bytes' : 'shown_bytes';
      this.#db
        .prepare(`INSERT INTO tile_library_days (user_id, day, ${column}) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ?) ON CONFLICT (user_id, day) DO UPDATE SET ${column} = ${column} + excluded.${column}`)
        .run(user, dayOf(at), size, user);
      this.#db.prepare('INSERT INTO tile_library_hub_days (day, bytes) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET bytes = bytes + excluded.bytes').run(dayOf(at), size);
      // Its parts, as many as the account it was fetched for has room for.
      const counts = this.#counts(user, at);
      const reach = this.#walk(user, item.kind, at);
      this.#takeParts(item.path, scan.parts, this.#paused(user) ? 0 : this.#roomOf(item.kind, reach, counts) - reach.todo.length);
      return this.#claim(user, item.kind).claimed;
    });
    if (kept === null) {
      dropBytes(this.#db, this.#dir, scan.sha256);
      this.#wake(item.path);
      return;
    }
    this.#log(`library.kept ${item.host} bytes=${size} parts=${scan.parts.length}${scan.more ? '+' : ''} ${item.path}`);
    this.#wake(item.path);
    this.#enqueue(user, kept);
  }

  #failed(p: string, error: unknown): void {
    if (this.#closing.signal.aborted) return;
    const { reason, retry, code } = reasonOf(error);
    const now = this.#now();
    const after = retry === 'short' ? this.bounds.retryShortMs : retry === 'missing' ? this.bounds.retryMissingMs : this.bounds.retryLongMs;
    this.#db
      .prepare(
        "INSERT INTO tile_library_files (path, state, bytes, sha256, reason, at, retry_at) VALUES (?, 'failed', 0, '', ?, ?, ?) ON CONFLICT (path) DO UPDATE SET state = 'failed', bytes = 0, sha256 = '', reason = excluded.reason, at = excluded.at, retry_at = excluded.retry_at, parts_left = '', parts_more = 0 WHERE tile_library_files.state <> 'blocked'",
      )
      .run(p, reason, now, now + after);
    this.#log(`library.failed ${code.replace(/[^A-Za-z0-9_]/g, '').slice(0, 40)} ${p}`);
    this.#wake(p);
  }

  #file(p: string): FileRow | null {
    this.#fileQuery ??= this.#db.prepare('SELECT path, state, bytes, sha256, reason, retry_at, parts_left, parts_more FROM tile_library_files WHERE path = ?');
    return (this.#fileQuery.get(p) as FileRow | undefined) ?? null;
  }

  /**
   * The parts below a kept file that the hub does not have: failed, blocked, or not fetched (bounds).
   * At most three; every page's look together walks at most `budget.rows` paths.
   */
  #lostParts(root: string, budget: { rows: number }): { path: string; state: 'failed' | 'blocked' | 'none' }[] {
    if (budget.rows <= 0) return [];
    const now = this.#now();
    const out: { path: string; state: 'failed' | 'blocked' | 'none' }[] = [];
    const { paths, read } = walkParts(this.#db, [root], budget.rows, false);
    budget.rows -= read;
    this.walked += read;
    const rows = fileRows(this.#db, paths);
    for (const p of paths) {
      const r = rows.get(p);
      if (r?.state === 'kept' || (r?.state === 'fetching' && (r.retry_at ?? 0) > now)) continue;
      out.push({ path: p, state: r?.state === 'failed' ? 'failed' : r?.state === 'blocked' ? 'blocked' : 'none' });
      if (out.length >= 3) break;
    }
    return out;
  }

  #reasonSentence(reason: string): Sentence {
    switch (reason) {
      case 'missing':
        return say('library.reason.missing');
      case 'too_large':
        return say('library.reason.too_large', { n: Math.round(this.bounds.fileBytes / MB) });
      case 'redirect':
        return say('library.reason.redirect');
      case 'refused':
        return say('library.reason.refused');
      case 'status':
        return say('library.reason.status');
      default:
        return say('library.reason.unreachable');
    }
  }

  #boundSentence(bound: Bound): Sentence {
    if (bound === 'account') return say('library.bound.account', { n: Math.round(this.bounds.accountBytes / MB) });
    // A preview's bound is never a board's: its own tiles' stand for it, should one come.
    if (bound === 'preview_day') return say('library.bound.day');
    if (bound === 'preview_kept') return say('library.bound.account', { n: Math.round(this.bounds.accountBytes / MB) });
    return say(`library.bound.${bound}`);
  }

  #waitFor(p: string): Promise<void> {
    return new Promise((resolve) => {
      let set = this.#waiters.get(p);
      if (!set) this.#waiters.set(p, (set = new Set()));
      const waiters = set;
      this.#waiting++;
      const done = (): void => {
        if (!waiters.delete(done)) return;
        this.#waiting--;
        clearTimeout(timer);
        if (waiters.size === 0 && this.#waiters.get(p) === waiters) this.#waiters.delete(p);
        if (this.#waiting === 0 && this.#poll) {
          clearInterval(this.#poll);
          this.#poll = null;
        }
        resolve();
      };
      const timer = setTimeout(done, this.bounds.waitMs);
      timer.unref?.();
      waiters.add(done);
      // Another process may be the one that fetches it: its end is read from the database.
      this.#poll ??= setInterval(() => this.#lookWaiting(), 500);
      this.#poll.unref?.();
    });
  }

  #lookWaiting(): void {
    const now = this.#now();
    for (const p of [...this.#waiters.keys()]) {
      const row = this.#file(p);
      if (row?.state !== 'fetching' || row.retry_at <= now) this.#wake(p);
    }
  }

  #wake(p: string): void {
    const set = this.#waiters.get(p);
    if (!set) return;
    for (const done of [...set]) done();
  }

  /** Work that may meet a database that is closing or an account that went: logged, never thrown at its caller. */
  #safely(work: () => void): void {
    try {
      work();
    } catch (error) {
      this.#log(`library.error ${(error as Error)?.name ?? 'Error'} ${String((error as { code?: unknown })?.code ?? '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 40)}`.trim());
    }
  }
}
