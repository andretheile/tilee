// Snapshots in server mode. The runner, or the hub itself for a board
// it edits, uploads the files the hub serves; the hub keeps two views per user,
// `draft` and `published`.
//
// On disk:
//
// - A view is a folder, `{DATA_DIR}/users/<user>/snapshots/<view>/`, with the files as uploaded (the
//   layout of a workspace, which loadWorkspace reads) and `.snapshot.json`: the commit, the
//   runner's problems, and each file's SHA-256 and size. An upload writes a new folder and swaps it
//   in whole by a rename.
// - Each file of a view is, once shared, a hard link to `{DATA_DIR}/snapshots/blobs/<2 hex>/<sha256>`,
//   the store: equal files of all views and accounts are one file on disk. A view's files are its own
//   names in its own folder; only a write of that view, and the collector's sharing in the account's
//   turn, replace them. The store's name is only how the collector finds an equal file.
// - Nothing that a view uses is ever collected. The collector removes a name in the store that no
//   view links any more (its link count is 1), and nothing else. Racing a sharing that links the same
//   file, either the link finds the name gone and the view keeps its own copy, or only the store's
//   name goes and the view keeps the data. This holds between processes too (the admin CLI).
// - An upload does nothing to the store. A file the account has already, in either view, is linked
//   from that view's file after comparing its bytes; any other file is written as the account's own
//   copy, and the folder is marked (`.unshared`). The collector's next run, in the hub, shares a
//   marked folder's files with the store: an equal copy there is taken, none there makes the view's
//   the store's, a store copy that is not what its name says is replaced by the view's. So nothing in
//   an upload's time depends on what another account has.
// - A read from disk checks every file against its recorded SHA-256 (in a worker). A file
//   that differs, or is missing, is left out as a problem of the board and named in the log; the next
//   upload of that view brings it back.
// - Every write of a view writes its record. A folder without one, or with a record that cannot be
//   read, is not read in its place: the view is served without its files, as a problem of the board
//   (`.snapshot.json`), named in the log, and the folder is left as it is until the next upload.
//
// In memory: a cache of loaded snapshots bounded by what they hold (SNAPSHOT_CACHE_MB), and the widget
// pages shared between entries by their hash. What an account's snapshots keep on disk counts toward
// UPLOADS_LIMIT_MB, each view by its own files' sizes (runner-uploads.ts).

import { oneLine } from '@tilee/rules/text';
import { createHash } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { AccountGone, accountStands, assertAccountStands } from './account-stands.ts';
import { isAccountId, NOBODY } from './account-ids.ts';
import { isInside, isNotFound, readInside, realRoot, swapDir } from './files.ts';
import { problemOf, say } from './said.ts';
import { randomSecret } from './secrets.ts';
import { BOARD_MAX_WIDGETS, BOARD_VIEWS, type BoardView, type Problem } from './shared/types.ts';
import { isPlainObject } from './validate.ts';
import { PLAYBOOK_LIMITS } from '@tilee/rules/playbook';
import { isSnapshotPath, playbookOf, SNAPSHOT_MAX_BYTES, SNAPSHOT_MAX_FILE_BYTES } from '@tilee/rules/snapshot';
import { emptySnapshot, loadWorkspaceFrom, memoryReader, type WorkspaceReader, type WorkspaceSnapshot } from './workspace.ts';

const SNAPSHOT_MAX_WIDGETS = BOARD_MAX_WIDGETS;
/** SNAPSHOT_CACHE_MB's default: what the loaded snapshots may hold in memory. */
const DEFAULT_SNAPSHOT_CACHE_BYTES = 128 * 1024 * 1024;
/** The collector runs this long after the hub started, and then every hour. */
const SNAPSHOT_COLLECT_FIRST_MS = 60 * 1000;
const SNAPSHOT_COLLECT_EVERY_MS = 60 * 60 * 1000;
/** What an interrupted write left is removed once it is this old: a younger one may be a write still running. */
const SNAPSHOT_LEFTOVER_MS = 10 * 60 * 1000;
/** Problems the runner may report with an upload, and their lengths. */
const SNAPSHOT_MAX_PROBLEMS = 50;
const UPLOADED_FILE_MAX = 200;
const UPLOADED_MESSAGE_MAX = 500;

const BLOB_HASH_PATTERN = /^[0-9a-f]{64}$/;
const HEX_PREFIX_PATTERN = /^[0-9a-f]{2}$/;
/** A view's record of its files: the commit, the runner's problems, each file's SHA-256 and size. */
export const SNAPSHOT_RECORD = '.snapshot.json';
/** In a view whose upload wrote files the account did not have: the collector shares them. */
const UNSHARED_FILE = '.unshared';
/** A widget's files in the order #load gives them back. */
const WIDGET_FILES = ['index.html', 'widget.json'] as const;
/** What a cache entry costs besides what its snapshot holds; a file's recorded hash and size besides. */
const ENTRY_BYTES = 1024;
const FILE_ENTRY_BYTES = 128;
/** Errors of a file system that keeps no hard link here: the view then keeps its own copy. */
const NO_LINK_CODES = new Set(['EPERM', 'EXDEV', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK', 'ENOSYS']);
/** The collector gives the main loop back after this many names. */
const COLLECT_SLICE = 128;

type ProblemsCheck = { ok: true; problems: Problem[] } | { ok: false; message: string };

/**
 * `problems` of an upload: at most 50 of `{ level, file, message }`, with `level` "error" or
 * "warning". Paths and messages are cut to a sensible length and lose control characters, since
 * they are shown to the owner and the agent as they are.
 */
function checkUploadedProblems(value: unknown): ProblemsCheck {
  if (value === undefined || value === null) return { ok: true, problems: [] };
  if (!Array.isArray(value)) return { ok: false, message: 'problems must be an array of { "level", "file", "message" }' };
  if (value.length > SNAPSHOT_MAX_PROBLEMS) return { ok: false, message: `problems may have at most ${SNAPSHOT_MAX_PROBLEMS} entries` };
  const problems: Problem[] = [];
  for (const [index, item] of value.entries()) {
    const entry = item as { level?: unknown; file?: unknown; message?: unknown } | null;
    if (
      !entry ||
      typeof entry !== 'object' ||
      (entry.level !== 'error' && entry.level !== 'warning') ||
      typeof entry.file !== 'string' ||
      typeof entry.message !== 'string'
    ) {
      return { ok: false, message: `problems[${index}] must be { "level": "error" or "warning", "file": "...", "message": "..." }` };
    }
    const message = oneLine(entry.message, UPLOADED_MESSAGE_MAX);
    if (!message) return { ok: false, message: `problems[${index}].message must not be empty` };
    problems.push({ level: entry.level, file: oneLine(entry.file, UPLOADED_FILE_MAX) || '.', message });
  }
  return { ok: true, problems };
}

/** SHA-256 of a file's text as UTF-8 stores it: its name in the store. */
export function blobHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Classifies an upload path: one of a snapshot's files (isSnapshotPath), and in a draft the tiles'
 * playbooks, `playbooks/<name>.md`. Returns the widget name, '' for the two board files, or null for
 * anything else.
 */
function snapshotPathWidget(rel: string, view: BoardView): string | null {
  if (rel === 'board.json' || rel === 'theme.json') return '';
  if (view === 'draft' && playbookOf(rel) !== null) return playbookOf(rel);
  return isSnapshotPath(rel) ? rel.split('/')[1]! : null;
}

type FilesCheck = { ok: true } | { ok: false; status: 400 | 413; code: string; message: string };

/** The refusal of a path that is none of a snapshot's (snapshotPathWidget). */
function invalidPath(rel: string, view: BoardView): FilesCheck & { ok: false } {
  return {
    ok: false,
    status: 400,
    code: 'invalid_path',
    message: `"${rel.slice(0, 200)}" may not be uploaded: allowed are board.json, theme.json, widgets/<name>/index.html and widgets/<name>/widget.json${view === 'draft' ? ', and playbooks/<name>.md' : ' (a playbook only in a draft)'}`,
  };
}

/** The refusal of a snapshot with more tiles than a board may have; `count` says how many it has. */
function tooManyWidgets(count: string): FilesCheck & { ok: false } {
  return { ok: false, status: 413, code: 'too_many_widgets', message: `the snapshot has ${count} widgets; at most ${SNAPSHOT_MAX_WIDGETS} are allowed` };
}

/**
 * Paths and limits of an upload of `view`. A playbook goes only into a draft, at most
 * PLAYBOOK_LIMITS.bytes, and counts as its tile: a published view never holds one.
 */
export function checkSnapshotFiles(files: Readonly<Record<string, string>>, view: BoardView): FilesCheck {
  const widgets = new Set<string>();
  let total = 0;
  for (const [rel, text] of Object.entries(files)) {
    const widget = snapshotPathWidget(rel, view);
    if (widget === null) return invalidPath(rel, view);
    if (widget) widgets.add(widget);
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > SNAPSHOT_MAX_FILE_BYTES) {
      return { ok: false, status: 413, code: 'file_too_large', message: `${rel} is ${bytes} bytes; a file may have at most 1 MB` };
    }
    if (playbookOf(rel) !== null && bytes > PLAYBOOK_LIMITS.bytes) {
      return { ok: false, status: 413, code: 'file_too_large', message: `${rel} is ${bytes} bytes; a playbook may have at most ${PLAYBOOK_LIMITS.bytes}` };
    }
    total += bytes;
  }
  if (widgets.size > SNAPSHOT_MAX_WIDGETS) {
    return tooManyWidgets(String(widgets.size));
  }
  if (total > SNAPSHOT_MAX_BYTES) {
    return { ok: false, status: 413, code: 'snapshot_too_large', message: `the snapshot has ${total} bytes; at most 8 MB are allowed` };
  }
  return { ok: true };
}

/**
 * Identifies a snapshot's board; equal digests mean equal files. The playbooks are left out: only a
 * draft has them, so they are never what makes it differ from what is published.
 */
function snapshotDigest(files: Readonly<Record<string, string>>): string {
  const hash = createHash('sha256');
  for (const rel of Object.keys(files).sort()) {
    if (playbookOf(rel) !== null) continue;
    hash.update(`${rel}\u0000${Buffer.byteLength(files[rel] ?? '', 'utf8')}\u0000`);
    hash.update(files[rel] ?? '', 'utf8');
  }
  return hash.digest('hex');
}

/** A stored file as `.snapshot.json` records it. */
export interface StoredFile {
  sha256: string;
  bytes: number;
}

export interface LoadedSnapshot {
  snapshot: WorkspaceSnapshot;
  /** Every widget document in the snapshot, also of widgets with a broken manifest. */
  html: ReadonlyMap<string, string>;
  commit: string | null;
  digest: string;
  uploadedAt: string | null;
  /** Each stored file's SHA-256 and size, by its path. */
  files?: ReadonlyMap<string, StoredFile>;
  /**
   * Files whose bytes on disk were not what was stored, or were missing: left out. `.snapshot.json`
   * when the view has no record of its files that reads (`unrecorded` says what was found).
   */
  damaged?: readonly string[];
  /** What the view's folder holds instead of a record of its files; the view is then served without them. */
  unrecorded?: string;
  /** What the snapshot holds in memory, for the cache's bound: its parsed form as JSON, in characters. */
  heldBytes?: number;
  /** The files' texts, only when a read asked for them (readFiles, for a board the hub edits). */
  texts?: Record<string, string>;
}

const SHA = /^[0-9a-f]{4,64}$/;

/** Lone surrogates as U+FFFD, as UTF-8 stores them (String.prototype.toWellFormed, ES2024). */
const wellFormed = (text: string): string => (text as unknown as { toWellFormed(): string }).toWellFormed();

/** An upload read, checked and validated, before it is stored. */
export interface CheckedUpload {
  commit: string | null;
  /** The files as they are stored: path and text, in the order of the body. */
  files: [string, string][];
  /** Each stored file's SHA-256 and size (made in the worker, from the files as they are stored). */
  stored?: [string, StoredFile][];
  problems: Problem[];
  /** What the loader reads of a folder holding exactly these files, the runner's problems added. */
  snapshot: WorkspaceSnapshot;
  digest: string;
  /** What `snapshot` holds in memory, for the cache's bound (made in the worker). */
  heldBytes?: number;
  /**
   * The files of a hand-over this upload does not hold as they were
   * handed over, each with the workspace's reason; empty for every other upload.
   */
  notTaken: { path: string; reason: string }[];
}

export type UploadCheck = { ok: true; upload: CheckedUpload } | { ok: false; status: 400 | 413; code: string; message: string };

/**
 * The body of `PUT /api/workspace/snapshot/:kind`: read as JSON, its paths,
 * limits and problems checked, and its files validated as the folder the hub stores them in would
 * be read, before anything is stored. Its time grows with the upload, so the hub runs it in a
 * worker (worker.ts); every answer is the one the route gave when it did this itself.
 */
export async function checkSnapshotUpload(body: Uint8Array, view: BoardView): Promise<UploadCheck> {
  let raw: unknown;
  try {
    // As Request.json() reads a body: UTF-8, a byte order mark dropped.
    raw = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return { ok: false, status: 400, code: 'invalid_json', message: 'the body must be JSON' };
  }
  if (!isPlainObject(raw) || !isPlainObject(raw.files)) {
    return { ok: false, status: 400, code: 'invalid_body', message: 'expected { "commit": "<sha>", "files": { "<path>": "<text>" } }' };
  }
  const commit = raw.commit === undefined || raw.commit === null || raw.commit === '' ? null : raw.commit;
  if (commit !== null && (typeof commit !== 'string' || !SHA.test(commit))) {
    return { ok: false, status: 400, code: 'invalid_body', message: 'commit must be a commit sha' };
  }
  const files: Record<string, string> = {};
  // The path and the count of tiles are checked as each file is taken, before the work of taking it:
  // a body of very many names is refused at its first name that is none of a snapshot's, or at the
  // first tile past the limit, so this loop runs at most as often as a snapshot may have files, and
  // not as often as the body has names. checkSnapshotFiles then checks the sizes. The loop goes over
  // the names alone, as a list of each name with its text would be made for all of them first.
  const widgets = new Set<string>();
  for (const rel of Object.keys(raw.files)) {
    const text: unknown = raw.files[rel];
    if (typeof text !== 'string') return { ok: false, status: 400, code: 'invalid_body', message: `files["${rel.slice(0, 200)}"] must be a string` };
    const widget = snapshotPathWidget(rel, view);
    if (widget === null) return invalidPath(rel, view);
    if (widget) widgets.add(widget);
    if (widgets.size > SNAPSHOT_MAX_WIDGETS) return tooManyWidgets(`more than ${SNAPSHOT_MAX_WIDGETS}`);
    // As the file reads back once stored: UTF-8 has no lone surrogates.
    Object.defineProperty(files, rel, { value: wellFormed(text), enumerable: true, writable: true, configurable: true });
  }
  const check = checkSnapshotFiles(files, view);
  if (!check.ok) return check;
  const uploaded = checkUploadedProblems(raw.problems);
  if (!uploaded.ok) return { ok: false, status: 400, code: 'invalid_body', message: uploaded.message };
  const notTaken = checkNotTaken(raw.notTaken);
  if (!notTaken.ok) return { ok: false, status: 400, code: 'invalid_body', message: notTaken.message };
  const snapshot = await loadWorkspaceFrom(memoryReader(files));
  snapshot.problems.push(...uploaded.problems);
  const stored = storedFiles(files, snapshot.widgetDirs);
  return {
    ok: true,
    upload: {
      commit,
      files: Object.entries(stored),
      stored: Object.entries(stored).map(([rel, text]) => [rel, { sha256: blobHash(text), bytes: Buffer.byteLength(text, 'utf8') }]),
      problems: uploaded.problems,
      snapshot,
      digest: snapshotDigest(stored),
      heldBytes: JSON.stringify(snapshot).length,
      notTaken: notTaken.list,
    },
  };
}

/**
 * `notTaken` of an upload: at most 500 of `{ path, reason }`, the path one of a
 * snapshot's, the reason one line of at most 300 characters; shown to the person as text.
 */
function checkNotTaken(value: unknown): { ok: true; list: { path: string; reason: string }[] } | { ok: false; message: string } {
  if (value === undefined || value === null) return { ok: true, list: [] };
  if (!Array.isArray(value) || value.length > 500) return { ok: false, message: 'notTaken must be a list of at most 500 { "path", "reason" }' };
  const list: { path: string; reason: string }[] = [];
  for (const [i, item] of value.entries()) {
    const entry = item as { path?: unknown; reason?: unknown } | null;
    if (!entry || typeof entry.path !== 'string' || snapshotPathWidget(entry.path, 'published') === null || typeof entry.reason !== 'string') {
      return { ok: false, message: `notTaken[${i}] must be { "path": a snapshot's path, "reason": "..." }` };
    }
    const reason = oneLine(entry.reason, 300) || 'not taken';
    list.push({ path: entry.path, reason });
  }
  return { ok: true, list };
}

/** The files a stored snapshot is made of, as #load reads them back: the board's two and those of its widget folders, their playbooks too. */
function storedFiles(files: Readonly<Record<string, string>>, dirs: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rel of ['board.json', 'theme.json', ...dirs.flatMap((name) => [...WIDGET_FILES.map((leaf) => `widgets/${name}/${leaf}`), `playbooks/${name}.md`])]) {
    if (Object.hasOwn(files, rel)) out[rel] = files[rel]!;
  }
  return out;
}

/** `.snapshot.json` as a view records it: the commit, the runner's problems, each file's hash and size. */
function recordText(upload: CheckedUpload, files: ReadonlyMap<string, StoredFile>, uploadedAt: string): string {
  const recorded: Record<string, StoredFile> = {};
  for (const [rel, file] of files) Object.defineProperty(recorded, rel, { value: { sha256: file.sha256, bytes: file.bytes }, enumerable: true });
  return JSON.stringify({ commit: upload.commit, uploadedAt, problems: upload.problems, files: recorded });
}

/**
 * What a view of `upload` keeps on disk: its files and its `.snapshot.json` (what counts toward
 * UPLOADS_LIMIT_MB: the files and their record). The time in the record always has 24 characters.
 */
export function storedBytes(upload: CheckedUpload): number {
  const files = new Map<string, StoredFile>(upload.stored ?? upload.files.map(([rel, text]) => [rel, { sha256: blobHash(text), bytes: Buffer.byteLength(text, 'utf8') }]));
  let total = 0;
  for (const file of files.values()) total += file.bytes;
  return total + Buffer.byteLength(recordText(upload, files, new Date(0).toISOString()), 'utf8');
}

/** What the loader is asked: a view's folder, and whether the files' texts come back too. */
export interface SnapshotLoad {
  dir: string;
  texts?: boolean;
}

interface SnapshotStoreOptions {
  /** Reads and validates a stored snapshot; the hub runs it in a worker. In-process by default. */
  load?: (target: SnapshotLoad) => Promise<LoadedSnapshot | null>;
  /** SNAPSHOT_CACHE_MB, in bytes: what the loaded snapshots may hold in memory (default 128 MB). */
  maxCacheBytes?: number;
  log?: (line: string) => void;
}

interface PutOptions {
  /**
   * Files whose text the caller knows to be that of view `view` as it is on disk now (an edit
   * of a board on the hub knows which files it left as they were): each gets a second
   * name of that view's file, after a look at its size alone, and is neither written nor read again.
   */
  linkFrom?: { view: BoardView; paths: ReadonlySet<string> };
  /**
   * Called once the new folder and its record are on the disk, right before the swap makes the new
   * state visible (the hub's record of where a taken tile's page came from);
   * never when writing fails. When it throws, nothing is swapped in.
   */
  beforeSwap?: () => void;
}

interface SnapshotCacheStats {
  cachedSnapshots: number;
  /** All the cache holds: the shared pages and the snapshots. */
  cachedBytes: number;
  /** The widget pages, each once however many snapshots have it. */
  blobBytes: number;
  /** The snapshots themselves, each entry with its cost. */
  metaBytes: number;
  /** How many different pages are held. */
  uniqueBlobs: number;
  maxCacheBytes: number;
  evictions: number;
}

interface SnapshotCollectResult {
  /** Names in the store that were looked at. */
  files: number;
  /** Those that no view linked any more, removed, and their bytes. */
  removed: number;
  removedBytes: number;
  /** Leftovers of interrupted writes removed (in accounts' folders and in the store). */
  leftovers: number;
  /** Files of views shared with the store (an upload leaves files new to the account unshared). */
  shared: number;
  /** Why the store and the views cannot share files here (a file system without hard links), or null. */
  noLinks: string | null;
}

interface SharedPage {
  text: string;
  bytes: number;
  refs: number;
}

interface CacheEntry {
  value: LoadedSnapshot | null;
  /** The hashes of the shared pages this entry holds. */
  pages: string[];
  /** What the entry costs besides its pages. */
  cost: number;
}

const keyOf = (user: string, view: BoardView): string => `${user}/${view}`;
const otherView = (view: BoardView): BoardView => (view === 'draft' ? 'published' : 'draft');

/** Ensures every directory in `dirs` exists and is a real directory (never a symlink). */
async function ensureRealDirs(dirs: readonly string[]): Promise<void> {
  for (const dir of dirs) {
    try {
      const stat = await fs.lstat(dir);
      if (!stat.isDirectory()) throw new Error(`${dir} is not a directory (links are not followed)`);
    } catch (error) {
      if (!isNotFound(error)) throw error;
      await fs.mkdir(dir, { recursive: false }).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'EEXIST') throw e;
      });
      const stat = await fs.lstat(dir);
      if (!stat.isDirectory()) throw new Error(`${dir} is not a directory (links are not followed)`);
    }
  }
}

/** Path of a file in the store: `<blobsDir>/<first two hex>/<sha256>`. */
export function blobFilePath(blobsDir: string, hash: string): string {
  if (!BLOB_HASH_PATTERN.test(hash)) throw new Error(`invalid blob hash: ${hash.slice(0, 64)}`);
  return path.join(blobsDir, hash.slice(0, 2), hash);
}

/** Whether a regular file holds exactly `bytes`: read whole, never through a link. */
async function compareFile(file: string, bytes: Buffer): Promise<'same' | 'different' | 'missing'> {
  let stat: fsSync.Stats;
  try {
    stat = await fs.lstat(file);
  } catch (error) {
    if (isNotFound(error)) return 'missing';
    throw error;
  }
  if (!stat.isFile() || stat.size !== bytes.length) return 'different';
  try {
    return (await fs.readFile(file)).equals(bytes) ? 'same' : 'different';
  } catch (error) {
    if (isNotFound(error)) return 'missing';
    throw error;
  }
}

/** Creates `file` with `text` and waits until it is on the disk. */
async function writeSynced(file: string, text: string): Promise<void> {
  const handle = await fs.open(file, 'wx', 0o644);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function readdirOrEmpty(dir: string): Promise<string[]> {
  try {
    return await fs.readdir(dir);
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }
}

async function isRealDir(dir: string): Promise<boolean> {
  try {
    return (await fs.lstat(dir)).isDirectory();
  } catch {
    return false;
  }
}

const errorCode = (error: unknown): string => (error as NodeJS.ErrnoException | null)?.code ?? '';

/** A hard link, or false where this file system keeps none (the caller then keeps a copy). */
async function linkOrFalse(existing: string, name: string): Promise<boolean> {
  try {
    await fs.link(existing, name);
    return true;
  } catch (error) {
    if (NO_LINK_CODES.has(errorCode(error))) return false;
    throw error;
  }
}

/** The files `.snapshot.json` records, or null when it records none or anything is off. */
function parseRecorded(value: unknown): Map<string, StoredFile> | null {
  if (!isPlainObject(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > 2 + 3 * SNAPSHOT_MAX_WIDGETS) return null;
  const files = new Map<string, StoredFile>();
  for (const [rel, item] of entries) {
    // A draft's record names its playbooks too.
    if (snapshotPathWidget(rel, 'draft') === null || !isPlainObject(item)) return null;
    const { sha256, bytes } = item;
    if (typeof sha256 !== 'string' || !BLOB_HASH_PATTERN.test(sha256)) return null;
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > SNAPSHOT_MAX_FILE_BYTES) return null;
    files.set(rel, { sha256, bytes });
  }
  return files;
}

export class SnapshotStore {
  readonly #dataDir: string;
  readonly #blobsDir: string;
  readonly #cache = new Map<string, CacheEntry>();
  readonly #pages = new Map<string, SharedPage>();
  /** Keys held in memory for a check at the moment of a write (hold), with how many hold each. */
  readonly #pins = new Map<string, number>();
  readonly #queues = new Map<string, Promise<unknown>>();
  readonly #loadStored: (target: SnapshotLoad) => Promise<LoadedSnapshot | null>;
  readonly #maxCacheBytes: number;
  readonly #log: (line: string) => void;
  readonly #storedListeners: ((user: string, view: BoardView, current: LoadedSnapshot) => void)[] = [];
  #pageBytes = 0;
  #entryBytes = 0;
  #evictions = 0;
  /** Why no hard link could be made between the store and a view, once seen (logged once). */
  #noLinks: string | null = null;
  #linksChecked = false;

  constructor(dataDir: string, options: SnapshotStoreOptions = {}) {
    this.#dataDir = dataDir;
    this.#blobsDir = path.join(dataDir, 'snapshots', 'blobs');
    this.#loadStored = options.load ?? ((target) => loadSnapshotDir(target.dir, { texts: target.texts }));
    this.#maxCacheBytes = Math.max(64 * 1024, options.maxCacheBytes ?? DEFAULT_SNAPSHOT_CACHE_BYTES);
    this.#log = options.log ?? ((line) => console.error(line));
  }

  /**
   * Hears every view that was stored, by any way (an upload, a patch, a board the hub edits), once
   * it is on disk and in the cache: the tile libraries (tile-libraries.ts) read what its pages name. A listener never
   * makes a store fail.
   */
  whenStored(listener: (user: string, view: BoardView, current: LoadedSnapshot) => void): void {
    this.#storedListeners.push(listener);
  }

  /** `{DATA_DIR}/users/<user>/snapshots` */
  baseDir(user: string): string {
    if (!isAccountId(user)) throw new Error(`invalid user id: ${JSON.stringify(user)}`);
    return path.join(this.#dataDir, 'users', user, 'snapshots');
  }

  /** A view's folder, `{DATA_DIR}/users/<user>/snapshots/<view>`. */
  dir(user: string, view: BoardView): string {
    return path.join(this.baseDir(user), view);
  }

  /** What the cache holds now. */
  stats(): SnapshotCacheStats {
    return {
      cachedSnapshots: this.#cache.size,
      cachedBytes: this.#pageBytes + this.#entryBytes,
      blobBytes: this.#pageBytes,
      metaBytes: this.#entryBytes,
      uniqueBlobs: this.#pages.size,
      maxCacheBytes: this.#maxCacheBytes,
      evictions: this.#evictions,
    };
  }

  /**
   * The snapshot as the hub holds it this moment, without waiting: null when none was uploaded,
   * undefined when it is not in memory (get() reads it, hold() reads it and keeps it). For a check
   * that must not wait, such as the one at the moment of a write.
   */
  current(user: string, view: BoardView): LoadedSnapshot | null | undefined {
    const key = keyOf(user, view);
    const entry = this.#cache.get(key);
    if (!entry) return undefined;
    this.#touch(key, entry);
    return entry.value;
  }

  /** The current snapshot, or null when none was uploaded yet. */
  get(user: string, view: BoardView): Promise<LoadedSnapshot | null> {
    const key = keyOf(user, view);
    const hit = this.#cache.get(key);
    if (hit) {
      this.#touch(key, hit);
      return Promise.resolve(hit.value);
    }
    return this.#serial(user, () => this.#cachedOrLoaded(user, view));
  }

  /**
   * Reads the snapshot into memory if it is not there (from disk, as get()), and keeps it there
   * until the returned function is called: for a check at the moment of a write, so that a snapshot
   * that fell out of the cache while a body arrived is read again rather than taken for none. Call the function as soon as the write is done.
   */
  async hold(user: string, view: BoardView): Promise<() => void> {
    const key = keyOf(user, view);
    this.#pins.set(key, (this.#pins.get(key) ?? 0) + 1);
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      const left = (this.#pins.get(key) ?? 1) - 1;
      if (left > 0) this.#pins.set(key, left);
      else this.#pins.delete(key);
      this.#evict(null);
    };
    try {
      await this.get(user, view);
    } catch (error) {
      release();
      throw error;
    }
    return release;
  }

  /**
   * Replaces a snapshot with an upload that checkSnapshotUpload read, checked and validated; the
   * problems the runner reported join the view's own. A new folder, swapped in whole;
   * a file the account has already is linked from its own copy (`linkFrom`'s after a look at its
   * size, any other after comparing its bytes), every other file is written as the account's own
   * copy. Touches nothing of the store.
   */
  put(user: string, view: BoardView, upload: CheckedUpload, options: PutOptions = {}): Promise<{ previous: LoadedSnapshot | null; current: LoadedSnapshot }> {
    return this.#serial(user, async () => {
      const key = keyOf(user, view);
      const previous = await this.#cachedOrLoaded(user, view);
      const other = await this.#cachedOrLoaded(user, otherView(view));
      const known = new Map<string, StoredFile>(upload.stored ?? []);
      const files = new Map<string, StoredFile>();
      for (const [rel, text] of upload.files) {
        files.set(rel, known.get(rel) ?? { sha256: blobHash(text), bytes: Buffer.byteLength(text, 'utf8') });
      }
      // What the account has already, in either view: its own files, by their hash.
      const own = new Map<string, string>();
      for (const [loaded, dir] of [
        [other, this.dir(user, otherView(view))],
        [previous, this.dir(user, view)],
      ] as const) {
        for (const [rel, file] of loaded?.files ?? []) own.set(file.sha256, path.join(dir, ...rel.split('/')));
      }
      const uploadedAt = new Date().toISOString();
      const linkFrom = options.linkFrom ? { dir: this.dir(user, options.linkFrom.view), paths: options.linkFrom.paths } : null;
      await this.#write(user, view, upload, files, uploadedAt, own, linkFrom, options.beforeSwap);

      const texts = new Map(upload.files);
      const html = new Map<string, string>();
      for (const name of upload.snapshot.widgetDirs) {
        const text = texts.get(`widgets/${name}/index.html`);
        if (text !== undefined) html.set(name, text);
      }
      const current = this.#storeInCache(key, {
        snapshot: upload.snapshot,
        html,
        commit: upload.commit,
        digest: upload.digest,
        uploadedAt,
        files,
        heldBytes: upload.heldBytes,
      })!;
      for (const listener of this.#storedListeners) {
        try {
          listener(user, view, current);
        } catch (error) {
          this.#log(`snapshot.listener-failed ${(error as Error)?.name ?? 'Error'}`);
        }
      }
      return { previous, current };
    });
  }

  /**
   * An edit of a board on the hub, which knows the files it wrote and removed.
   * It is a `put` whose every other file is linked from the view as it is (no data written, none read
   * again): a new folder, its record synced, swapped in whole. So a change is never half on disk, a
   * view's file is never written in place, and a failed patch leaves disk and memory as they were.
   */
  patch(
    user: string,
    view: BoardView,
    upload: CheckedUpload,
    changes: { write: readonly string[]; remove: readonly string[] },
    options: Pick<PutOptions, 'beforeSwap'> = {},
  ): Promise<{ previous: LoadedSnapshot | null; current: LoadedSnapshot }> {
    const written = new Set(changes.write);
    const paths = new Set(upload.files.map(([rel]) => rel).filter((rel) => !written.has(rel)));
    return this.put(user, view, upload, { linkFrom: { view, paths }, beforeSwap: options.beforeSwap });
  }

  /**
   * Every file of a view as it is stored, read from disk and checked: for a board the
   * hub edits itself and the files a workspace first takes. A file that was damaged on
   * disk is left out.
   */
  async readFiles(user: string, view: BoardView): Promise<Record<string, string>> {
    return (await this.readChecked(user, view)).files;
  }

  /**
   * The same, with what was left out: each damaged or missing file's path and the SHA-256 it should
   * have, so that a board the hub edits can bring it back from a copy that checks out. A view without
   * a record of its files gives none of them, and `.snapshot.json` without a SHA-256.
   */
  readChecked(user: string, view: BoardView): Promise<{ files: Record<string, string>; damaged: { path: string; sha256: string | null }[] }> {
    return this.#serial(user, async () => {
      await this.#recover(user, view, true);
      const loaded = await this.#load(user, view, true);
      const damaged = (loaded?.damaged ?? []).map((rel) => ({ path: rel, sha256: loaded?.files?.get(rel)?.sha256 ?? null }));
      return { files: loaded?.texts ?? {}, damaged };
    });
  }

  /** The size of a view's record (`.snapshot.json`), 0 without one: UPLOADS_LIMIT_MB counts it with the view's files. */
  async recordBytes(user: string, view: BoardView): Promise<number> {
    const stat = await fs.lstat(path.join(this.dir(user, view), SNAPSHOT_RECORD)).catch(() => null);
    return stat?.isFile() ? stat.size : 0;
  }

  /** The store's copy of a file, when it is what its name says; null otherwise. */
  async storedCopy(sha256: string): Promise<string | null> {
    if (!BLOB_HASH_PATTERN.test(sha256)) return null;
    const blob = blobFilePath(this.#blobsDir, sha256);
    for (const dir of [path.join(this.#dataDir, 'snapshots'), this.#blobsDir, path.dirname(blob)]) {
      const stat = await fs.lstat(dir).catch(() => null);
      if (!stat?.isDirectory()) return null;
    }
    const stat = await fs.lstat(blob).catch(() => null);
    if (!stat?.isFile() || stat.size > SNAPSHOT_MAX_FILE_BYTES) return null;
    const bytes = await fs.readFile(blob).catch(() => null);
    return bytes && sha256Of(bytes) === sha256 ? bytes.toString('utf8') : null;
  }

  /** True when the draft and the published snapshot differ. */
  async differ(user: string): Promise<boolean> {
    const [draft, published] = await Promise.all([this.get(user, 'draft'), this.get(user, 'published')]);
    if (!draft && !published) return false;
    return draft?.digest !== published?.digest;
  }

  /**
   * The collector: removes from the store every file that no view links any more,
   * and what interrupted writes left once it is older than SNAPSHOT_LEFTOVER_MS. It never removes a
   * file a view uses, so it is safe beside uploads, in this process and in another one. With `share`
   * (the hub's own run, in each account's turn) it first shares the files of every view an upload
   * marked. It gives the main loop back between small slices, and stops when `signal`
   * is aborted.
   */
  async collect(options: { signal?: AbortSignal; share?: boolean } = {}): Promise<SnapshotCollectResult> {
    const result: SnapshotCollectResult = { files: 0, removed: 0, removedBytes: 0, leftovers: 0, shared: 0, noLinks: null };
    // Never through a link: the store's folders are real ones, or there is nothing to collect.
    for (const dir of [path.join(this.#dataDir, 'snapshots'), this.#blobsDir]) {
      const stat = await fs.lstat(dir).catch(() => null);
      if (stat && !stat.isDirectory()) throw new Error(`${dir} is not a directory (links are not followed)`);
    }
    if (!this.#linksChecked) {
      this.#linksChecked = true;
      await this.#checkLinks();
    }
    const usersDir = path.join(this.#dataDir, 'users');
    for (const user of await readdirOrEmpty(usersDir)) {
      if (options.signal?.aborted) return result;
      if (!isAccountId(user)) continue;
      for (const view of BOARD_VIEWS) result.leftovers += await this.#serial(user, () => this.#recover(user, view, false));
      // Shared before the store's names are looked at, so that a copy a view will take is still named.
      // Both views of a marked account: a view whose files were linked from the marked one has copies too.
      if (options.share && BOARD_VIEWS.some((view) => fsSync.existsSync(path.join(this.dir(user, view), UNSHARED_FILE)))) {
        for (const view of BOARD_VIEWS) result.shared += await this.#serial(user, () => this.#shareView(user, view));
      }
    }
    let seen = 0;
    for (const prefix of await readdirOrEmpty(this.#blobsDir)) {
      if (!HEX_PREFIX_PATTERN.test(prefix)) continue;
      const dir = path.join(this.#blobsDir, prefix);
      if (!(await isRealDir(dir))) continue;
      for (const name of await readdirOrEmpty(dir)) {
        if (options.signal?.aborted) return result;
        if (++seen % COLLECT_SLICE === 0) await new Promise((resolve) => setImmediate(resolve));
        if (BLOB_HASH_PATTERN.test(name)) {
          result.files++;
          const freed = await this.#dropFromStore(name);
          if (freed !== null) {
            result.removed++;
            result.removedBytes += freed;
          }
        } else if (name.startsWith('.tmp-') && (await this.#removeIfOld(path.join(dir, name), false))) {
          result.leftovers++;
        }
      }
    }
    result.noLinks = this.#noLinks;
    return result;
  }

  /**
   * Runs the collector by itself: `firstMs` after it is called, then every `everyMs`,
   * until `signal` is aborted. The hub calls it at its start and aborts `signal` when it closes.
   */
  async collectEvery(signal: AbortSignal, timing: { firstMs?: number; everyMs?: number } = {}): Promise<void> {
    let wait = timing.firstMs ?? SNAPSHOT_COLLECT_FIRST_MS;
    while (!signal.aborted) {
      try {
        await sleep(wait, undefined, { signal, ref: false });
      } catch {
        return;
      }
      wait = timing.everyMs ?? SNAPSHOT_COLLECT_EVERY_MS;
      try {
        const done = await this.collect({ signal, share: true });
        if (done.removed > 0 || done.leftovers > 0 || done.shared > 0) {
          this.#log(`snapshots.collected removed=${done.removed} bytes=${done.removedBytes} leftovers=${done.leftovers} shared=${done.shared} store=${done.files - done.removed}`);
        }
      } catch (error) {
        this.#log(`snapshots.collect-failed: ${errorCode(error) || (error as Error).name}`);
      }
    }
  }

  #touch(key: string, entry: CacheEntry): void {
    this.#cache.delete(key);
    this.#cache.set(key, entry);
  }

  async #cachedOrLoaded(user: string, view: BoardView): Promise<LoadedSnapshot | null> {
    if (user === NOBODY) return null;
    const key = keyOf(user, view);
    const hit = this.#cache.get(key);
    if (hit) {
      this.#touch(key, hit);
      return hit.value;
    }
    await this.#recover(user, view, true);
    return this.#storeInCache(key, await this.#load(user, view, false));
  }

  #entryOf(loaded: LoadedSnapshot | null): CacheEntry {
    if (loaded === null) return { value: null, pages: [], cost: ENTRY_BYTES };
    const html = new Map<string, string>();
    const pages = new Set<string>();
    for (const [widget, text] of loaded.html) {
      // Hash and size from the record the worker made: the same work whether another snapshot holds the page or not.
      const recorded = loaded.files?.get(`widgets/${widget}/index.html`);
      const sha256 = recorded?.sha256 ?? blobHash(text);
      const bytes = recorded?.bytes ?? Buffer.byteLength(text, 'utf8');
      let page = this.#pages.get(sha256);
      if (!page) {
        page = { text, bytes, refs: 0 };
        this.#pages.set(sha256, page);
        this.#pageBytes += page.bytes;
      }
      if (!pages.has(sha256)) {
        pages.add(sha256);
        page.refs += 1;
      }
      html.set(widget, page.text);
    }
    const held = loaded.heldBytes ?? JSON.stringify(loaded.snapshot).length;
    const { texts: _texts, ...kept } = loaded;
    return {
      value: { ...kept, html },
      pages: [...pages],
      cost: ENTRY_BYTES + held + FILE_ENTRY_BYTES * (loaded.files?.size ?? 0),
    };
  }

  #release(entry: CacheEntry): void {
    this.#entryBytes -= entry.cost;
    for (const sha256 of entry.pages) {
      const page = this.#pages.get(sha256);
      if (!page) continue;
      page.refs -= 1;
      if (page.refs <= 0) {
        this.#pages.delete(sha256);
        this.#pageBytes -= page.bytes;
      }
    }
  }

  #storeInCache(key: string, loaded: LoadedSnapshot | null): LoadedSnapshot | null {
    // The new entry first, so that a page it shares with the one it replaces is kept, not freed and made again.
    const next = this.#entryOf(loaded);
    const previous = this.#cache.get(key);
    if (previous) {
      this.#cache.delete(key);
      this.#release(previous);
    }
    this.#cache.set(key, next);
    this.#entryBytes += next.cost;
    this.#evict(key);
    return next.value;
  }

  /**
   * What the cache holds of a deleted account's views goes (its folder is
   * the deletion's to remove; collect() then frees the files only it used).
   */
  forget(user: string): void {
    for (const view of ['draft', 'published'] as const) {
      const key = keyOf(user, view);
      const entry = this.#cache.get(key);
      if (entry) {
        this.#cache.delete(key);
        this.#release(entry);
      }
      this.#pins.delete(key);
    }
  }

  /** The least recently used entries go until the cache is within its bound; never `keep`, never one held. */
  #evict(keep: string | null): void {
    for (const [key, entry] of this.#cache) {
      if (this.#pageBytes + this.#entryBytes <= this.#maxCacheBytes) return;
      if (key === keep || this.#pins.has(key)) continue;
      this.#cache.delete(key);
      this.#release(entry);
      this.#evictions += 1;
    }
  }

  /** One account's reads and writes one after another: the views share their files. */
  #serial<T>(user: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.#queues.get(user) ?? Promise.resolve();
    const next = previous.then(fn, fn);
    const settled = next.then(
      () => {},
      () => {},
    );
    this.#queues.set(user, settled);
    void settled.then(() => {
      if (this.#queues.get(user) === settled) this.#queues.delete(user);
    });
    return next;
  }

  /** Refuses to write through a link: every directory on the way must be a real directory. */
  async #ensureUserDirs(user: string): Promise<string> {
    const usersDir = path.join(this.#dataDir, 'users');
    const base = this.baseDir(user);
    // No folder for an account that is deleted or being deleted.
    assertAccountStands(this.#dataDir, user);
    await ensureRealDirs([usersDir, path.join(usersDir, user), base]);
    return base;
  }

  /**
   * Writes the upload into a new folder, every file of it, each shared with the store, and swaps
   * the folder in whole. The old folder goes after the swap.
   */
  async #write(
    user: string,
    view: BoardView,
    upload: CheckedUpload,
    files: ReadonlyMap<string, StoredFile>,
    uploadedAt: string,
    own: ReadonlyMap<string, string>,
    linkFrom: { dir: string; paths: ReadonlySet<string> } | null,
    beforeSwap?: () => void,
  ): Promise<void> {
    const base = await this.#ensureUserDirs(user);
    let unshared = false;
    // A fresh directory that only this call writes to: nothing in it can be a link.
    const incoming = await fs.mkdtemp(path.join(base, `.incoming-${view}-`));
    try {
      const firstOf = new Map<string, string>();
      for (const [rel, text] of upload.files) {
        const target = path.join(incoming, ...rel.split('/'));
        await fs.mkdir(path.dirname(target), { recursive: true });
        const { sha256 } = files.get(rel)!;
        const first = firstOf.get(sha256);
        // The same file twice in one upload: one file, two names.
        if (first !== undefined && (await linkOrFalse(first, target))) continue;
        // A file the caller left as it was in the view it names: that file again.
        const { bytes: size } = files.get(rel)!;
        if (linkFrom?.paths.has(rel) && (await this.#linkSame(path.join(linkFrom.dir, ...rel.split('/')), target, size))) {
          firstOf.set(sha256, target);
          continue;
        }
        const bytes = Buffer.from(text, 'utf8');
        // A file the account has already: linked from its own copy, when that is still what it was.
        const mine = own.get(sha256);
        if (mine === undefined || !(await this.#linkOwn(mine, target, bytes))) {
          // 'wx' creates the file and fails if anything exists at that path, link or not.
          await fs.writeFile(target, bytes, { flag: 'wx', mode: 0o644 });
          unshared = true;
        }
        firstOf.set(sha256, target);
      }
      // For the collector: this folder holds copies that the store may have too.
      if (unshared) await fs.writeFile(path.join(incoming, UNSHARED_FILE), '', { flag: 'wx', mode: 0o644 });
      // On the disk before the swap, so that a file a power cut damaged is found by its hash.
      await writeSynced(path.join(incoming, SNAPSHOT_RECORD), recordText(upload, files, uploadedAt));
      // Everything is written: what must hold before the new state is seen (PutOptions.beforeSwap).
      beforeSwap?.();
    } catch (error) {
      await fs.rm(incoming, { recursive: true, force: true });
      throw error;
    }

    // Checked again in the step that swaps, so that nothing of a deleted account is put in place.
    if (!accountStands(this.#dataDir, user)) {
      await fs.rm(path.join(this.#dataDir, 'users', user), { recursive: true, force: true });
      throw new AccountGone(user);
    }
    // Swap the directories. Both renames run in the same synchronous step, and requests are
    // answered from memory until the new snapshot is loaded, so the gap is never visible.
    try {
      await swapDir(incoming, path.join(base, view), path.join(base, `.old-${view}-${randomSecret().slice(0, 10)}`));
    } catch (error) {
      await fs.rm(incoming, { recursive: true, force: true });
      throw error;
    }
  }

  /**
   * Links the account's own copy of a file into a new folder, when it holds exactly `bytes`; false
   * when it does not (damaged, gone) or no link can be made, and the caller writes the file. Its work
   * depends on the account's own files alone.
   */
  async #linkOwn(mine: string, target: string, bytes: Buffer): Promise<boolean> {
    if ((await compareFile(mine, bytes)) !== 'same') return false;
    try {
      await fs.link(mine, target);
      return true;
    } catch (error) {
      if (isNotFound(error)) return false;
      if (NO_LINK_CODES.has(errorCode(error))) {
        this.#refused(error);
        return false;
      }
      throw error;
    }
  }

  /**
   * Whether a file of the accounts' folders can have a second name in the store: tried
   * once, at the first sharing run after a start, with a file of its own. Said in the log when not.
   */
  async #checkLinks(): Promise<void> {
    const usersDir = path.join(this.#dataDir, 'users');
    if (!fsSync.existsSync(usersDir)) return;
    const probe = path.join(usersDir, `.link-check-${randomSecret().slice(0, 12)}`);
    const name = path.join(this.#blobsDir, `.tmp-check-${randomSecret().slice(0, 12)}`);
    try {
      await ensureRealDirs([path.join(this.#dataDir, 'snapshots'), this.#blobsDir]);
      await fs.writeFile(probe, '', { flag: 'wx', mode: 0o644 });
      await fs.link(probe, name);
    } catch (error) {
      if (NO_LINK_CODES.has(errorCode(error))) this.#refused(error);
      else throw error;
    } finally {
      await fs.rm(probe, { force: true });
      await fs.rm(name, { force: true });
    }
  }

  /** `#linkOwn` for a file the caller knows to be the same: a regular file of that size, linked unread. */
  async #linkSame(mine: string, target: string, size: number): Promise<boolean> {
    const stat = await fs.lstat(mine).catch(() => null);
    if (!stat?.isFile() || stat.size !== size) return false;
    try {
      await fs.link(mine, target);
      return true;
    } catch (error) {
      if (isNotFound(error)) return false;
      if (NO_LINK_CODES.has(errorCode(error))) {
        this.#refused(error);
        return false;
      }
      throw error;
    }
  }

  /** A file system that makes no hard link here: said once in the log; every view keeps copies. */
  #refused(error: unknown): void {
    if (this.#noLinks) return;
    this.#noLinks = errorCode(error) || 'refused';
    this.#log(`snapshots.no-links ${this.#noLinks}: this file system makes no hard link between the boards' folders and the store, so every board keeps its own copies and nothing is shared`);
  }

  /** A view's file replaced by a link to the store's equal copy. False when the store's name is gone or no link can be made. */
  async #takeStoreCopy(file: string, blob: string): Promise<boolean> {
    const tmp = path.join(path.dirname(file), `.link-${randomSecret().slice(0, 12)}`);
    try {
      await fs.link(blob, tmp);
    } catch (error) {
      // The collector took the name meanwhile: the view keeps its own copy, which becomes the store's.
      if (isNotFound(error)) await this.#linkInto(file, blob);
      else if (NO_LINK_CODES.has(errorCode(error))) this.#refused(error);
      else throw error;
      return false;
    }
    await fs.rename(tmp, file);
    return true;
  }

  /** A view's file becomes the store's under its hash; false when the name is there or no link can be made. */
  async #linkInto(file: string, blob: string): Promise<boolean> {
    try {
      await fs.link(file, blob);
      return true;
    } catch (error) {
      if (errorCode(error) === 'EEXIST' || isNotFound(error)) return false;
      if (NO_LINK_CODES.has(errorCode(error))) {
        this.#refused(error);
        return false;
      }
      throw error;
    }
  }

  /**
   * The collector's sharing, in the account's turn, for a view an upload marked: each
   * of its files that is what `.snapshot.json` says and not the store's copy takes the store's equal
   * copy; with none in the store it becomes the store's; a store copy that is not what its name says
   * is replaced by it. Then the mark goes. Returns how many files it shared.
   */
  async #shareView(user: string, view: BoardView): Promise<number> {
    const dir = this.dir(user, view);
    const recorded = await readRecorded(dir);
    const prefixes = new Set<string>();
    let shared = 0;
    for (const [rel, { sha256, bytes }] of recorded ?? []) {
      if (this.#noLinks) break;
      const file = path.join(dir, ...rel.split('/'));
      const blob = blobFilePath(this.#blobsDir, sha256);
      if (!prefixes.has(sha256.slice(0, 2))) {
        await ensureRealDirs([path.join(this.#dataDir, 'snapshots'), this.#blobsDir, path.dirname(blob)]);
        prefixes.add(sha256.slice(0, 2));
      }
      const mine = await fs.lstat(file).catch(() => null);
      if (!mine?.isFile() || mine.size !== bytes) continue;
      const found = await fs.lstat(blob).catch(() => null);
      if (found && found.ino === mine.ino && found.dev === mine.dev) continue;
      const text = await fs.readFile(file);
      if (sha256Of(text) !== sha256) continue;
      const there = found ? await compareFile(blob, text) : 'missing';
      if (there === 'same') {
        if (await this.#takeStoreCopy(file, blob)) shared++;
      } else if (there === 'missing') {
        if (await this.#linkInto(file, blob)) shared++;
      } else {
        // The store's copy is not what its name says (damaged, or put there by hand): the view's takes its name.
        const tmp = path.join(path.dirname(blob), `.tmp-${randomSecret().slice(0, 12)}`);
        try {
          await fs.link(file, tmp);
        } catch (error) {
          if (NO_LINK_CODES.has(errorCode(error))) {
            this.#refused(error);
            continue;
          }
          throw error;
        }
        await fs.rename(tmp, blob);
        this.#log(`snapshots.store-repaired ${sha256.slice(0, 12)}: the store's copy was not what its name says, and a board's checked copy replaced it`);
        shared++;
      }
    }
    await fs.rm(path.join(dir, UNSHARED_FILE), { force: true });
    return shared;
  }

  /** Removes the store's name of a file that no view links any more. Returns its bytes, or null. */
  async #dropFromStore(sha256: string): Promise<number | null> {
    const blob = blobFilePath(this.#blobsDir, sha256);
    let stat: fsSync.Stats;
    try {
      stat = await fs.lstat(blob);
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
    // A view's link counts: only the store's own name is left when the count is 1.
    if (!stat.isFile() || stat.nlink !== 1) return null;
    try {
      await fs.unlink(blob);
      return stat.size;
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async #removeIfOld(file: string, recursive: boolean): Promise<boolean> {
    try {
      const stat = await fs.lstat(file);
      if (Date.now() - stat.mtimeMs < SNAPSHOT_LEFTOVER_MS) return false;
      await fs.rm(file, { recursive, force: true });
      return true;
    } catch (error) {
      if (isNotFound(error)) return false;
      throw error;
    }
  }

  /**
   * Cleans up after a write that a crash interrupted. A view whose folder is missing while the one
   * it replaced is still there gets that one back (`renameBack`, before a read); a new folder that
   * was never swapped in, and an old one left beside its successor, go once they are older than
   * SNAPSHOT_LEFTOVER_MS (a younger one may be a write still running, in another process). Returns
   * how many it removed.
   */
  async #recover(user: string, view: BoardView, renameBack: boolean): Promise<number> {
    let base: string;
    let entries: string[];
    try {
      base = this.baseDir(user);
      entries = await fs.readdir(base);
    } catch {
      return 0; // No snapshot directory yet.
    }
    const target = path.join(base, view);
    const olds = entries.filter((e) => e.startsWith(`.old-${view}-`));
    if (renameBack && olds.length > 0 && !fsSync.existsSync(target)) {
      fsSync.renameSync(path.join(base, olds.pop()!), target);
    }
    let removed = 0;
    for (const entry of entries) {
      if (!entry.startsWith(`.incoming-${view}-`) && !olds.includes(entry)) continue;
      if (olds.includes(entry) && !fsSync.existsSync(target)) continue;
      if (await this.#removeIfOld(path.join(base, entry), true)) removed++;
    }
    return removed;
  }

  async #load(user: string, view: BoardView, texts: boolean): Promise<LoadedSnapshot | null> {
    const loaded = await this.#loadStored({ dir: this.dir(user, view), ...(texts ? { texts: true } : {}) });
    if (loaded?.unrecorded) {
      this.#log(`snapshots.damaged @${user} ${view}: ${loaded.unrecorded}; the folder is not read, and the view is served without its files until the next upload`);
    } else if (loaded?.damaged?.length) {
      const named = loaded.damaged.slice(0, 5).join(', ') + (loaded.damaged.length > 5 ? ` and ${loaded.damaged.length - 5} more` : '');
      this.#log(`snapshots.damaged @${user} ${view}: ${loaded.damaged.length} stored file(s) not what was uploaded or missing (${named}); served without them until the next upload`);
    }
    return loaded;
  }
}

/** A view's `.snapshot.json` files; null when it records none. */
async function readRecorded(dir: string): Promise<Map<string, StoredFile> | null> {
  try {
    const file = path.join(dir, SNAPSHOT_RECORD);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > SNAPSHOT_MAX_BYTES) return null;
    const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
    return isPlainObject(parsed) ? parseRecorded(parsed.files) : null;
  } catch {
    return null;
  }
}

/** A regular file below `root` as bytes, never through a link that leads outside; null when it cannot be read. */
async function readBytesInside(root: string, rel: string, maxBytes: number): Promise<Buffer | null> {
  const full = path.resolve(root, rel);
  if (!isInside(root, full)) return null;
  try {
    const real = await fs.realpath(full);
    if (!isInside(root, real)) return null;
    const stat = await fs.stat(real);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    return await fs.readFile(real);
  } catch {
    return null;
  }
}

/** The recorded files as a folder holding them would be read: a damaged one is a missing one. */
function recordedReader(rels: Iterable<string>, texts: Readonly<Record<string, string>>): WorkspaceReader {
  const names = new Set<string>();
  for (const rel of rels) {
    const parts = rel.split('/');
    if (parts.length === 3 && parts[0] === 'widgets' && parts[1]) names.add(parts[1]);
  }
  const reader = memoryReader(texts);
  return {
    widgetEntries: async () => [...names].map((name) => ({ name, isDirectory: true })),
    read: (rel) => reader.read(rel),
  };
}

interface StoredMeta {
  commit: string | null;
  uploadedAt: string | null;
  problems: Problem[];
  /** Each file's SHA-256 and size; or what the folder holds instead of a record of them. */
  files: Map<string, StoredFile> | string;
}

async function readMeta(root: string): Promise<StoredMeta> {
  const meta: StoredMeta = { commit: null, uploadedAt: null, problems: [], files: '' };
  const file = await readInside(root, SNAPSHOT_RECORD);
  if (!file.ok) {
    meta.files = file.reason === 'missing' ? `there is no ${SNAPSHOT_RECORD}` : `${SNAPSHOT_RECORD} cannot be read (${file.message})`;
    return meta;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(file.text);
  } catch {
    meta.files = `${SNAPSHOT_RECORD} is not JSON`;
    return meta;
  }
  if (!isPlainObject(parsed)) {
    meta.files = `${SNAPSHOT_RECORD} is not a JSON object`;
    return meta;
  }
  if (typeof parsed.commit === 'string') meta.commit = parsed.commit;
  if (typeof parsed.uploadedAt === 'string') meta.uploadedAt = parsed.uploadedAt;
  // What the runner reported with the upload: a file it had to leave out, for example.
  const uploaded = checkUploadedProblems(parsed.problems);
  if (uploaded.ok) meta.problems = uploaded.problems;
  meta.files =
    parseRecorded(parsed.files) ?? (parsed.files === undefined ? `${SNAPSHOT_RECORD} has no record of the view's files` : `${SNAPSHOT_RECORD} has a record of the view's files that cannot be read`);
  return meta;
}

const define = (target: Record<string, string>, rel: string, text: string): void => {
  Object.defineProperty(target, rel, { value: text, enumerable: true, writable: true, configurable: true });
};

/**
 * A stored snapshot, read from its folder and validated by the workspace loader; null when there
 * is none. Every file `.snapshot.json` records is checked against its SHA-256 and size:
 * one that differs or is missing is left out, as a problem of the board, and named in `damaged`. A
 * folder without a record of its files that reads is served without its files: `.snapshot.json` is
 * then the problem and the one entry of `damaged`, and `unrecorded` says what was found. Its time
 * grows with the snapshot, so the hub runs it in a worker.
 */
export async function loadSnapshotDir(dir: string, options: { texts?: boolean } = {}): Promise<LoadedSnapshot | null> {
  try {
    if (!(await fs.lstat(dir)).isDirectory()) return null;
  } catch {
    return null;
  }
  const root = await realRoot(dir);
  if (!root) return null;
  const meta = await readMeta(root);
  const texts: Record<string, string> = {};
  const files = new Map<string, StoredFile>();
  const damaged: string[] = [];
  let snapshot: WorkspaceSnapshot;
  if (typeof meta.files === 'string') {
    damaged.push(SNAPSHOT_RECORD);
    snapshot = emptySnapshot([problemOf('error', SNAPSHOT_RECORD, say('problem.damaged'))]);
  } else {
    for (const [rel, recorded] of meta.files) {
      files.set(rel, recorded);
      const bytes = await readBytesInside(root, rel, SNAPSHOT_MAX_FILE_BYTES);
      if (bytes === null || bytes.length !== recorded.bytes || sha256Of(bytes) !== recorded.sha256) {
        damaged.push(rel);
        continue;
      }
      define(texts, rel, bytes.toString('utf8'));
    }
    snapshot = await loadWorkspaceFrom(recordedReader(meta.files.keys(), texts));
    for (const rel of damaged) snapshot.problems.push(problemOf('error', rel, say('problem.damaged')));
  }
  snapshot.problems.push(...meta.problems);
  const html = new Map<string, string>();
  for (const name of snapshot.widgetDirs) {
    const rel = `widgets/${name}/index.html`;
    if (Object.hasOwn(texts, rel)) html.set(name, texts[rel]!);
  }
  return {
    snapshot,
    html,
    commit: meta.commit,
    digest: snapshotDigest(texts),
    uploadedAt: meta.uploadedAt,
    files,
    damaged,
    ...(typeof meta.files === 'string' ? { unrecorded: meta.files } : {}),
    heldBytes: JSON.stringify(snapshot).length,
    ...(options.texts ? { texts } : {}),
  };
}
