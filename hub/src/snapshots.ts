// Snapshots in server mode. The runner, or the hub itself for a board
// it edits, uploads the files the hub serves; the hub keeps two views per user,
// `draft` and `published`.
//
// - Here: what an upload may hold, what its files mean (the workspace loader's work), the snapshots in
//   memory, and one account's reads and writes one after another.
// - The files themselves, on the disk, are the work of crates/views: a view is replaced whole, read back
//   checked, and what boards have in common is there once.
//
// In memory: a cache of loaded snapshots bounded by what they hold (SNAPSHOT_CACHE_MB), and the widget
// pages shared between entries by their hash. What an account's snapshots keep on disk counts toward
// UPLOADS_LIMIT_MB, each view by its own files' sizes (runner-uploads.ts).

import { oneLine } from '@tilee/rules/text';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { AccountGone, accountStands, assertAccountStands } from './account-stands.ts';
import { USER_ID_PATTERN } from './config.ts';
import { native, type StoredView, type ViewHead, type Views } from './native.ts';
import { problemOf, say } from './said.ts';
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
/** Problems the runner may report with an upload, and their lengths. */
const SNAPSHOT_MAX_PROBLEMS = 50;
const UPLOADED_FILE_MAX = 200;
const UPLOADED_MESSAGE_MAX = 500;

/** A view's record of its files: the commit, the runner's problems, each file's SHA-256 and size. */
export const SNAPSHOT_RECORD = '.snapshot.json';
/** A widget's files in the order a stored snapshot has them. */
const WIDGET_FILES = ['index.html', 'widget.json'] as const;
/** What a cache entry costs besides what its snapshot holds; a file's recorded hash and size besides. */
const ENTRY_BYTES = 1024;
const FILE_ENTRY_BYTES = 128;
/** The shared files are swept by the first byte of their hashes. */
const STORE_SHELVES = 256;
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
  files: ReadonlyMap<string, StoredFile>;
  /**
   * Files whose bytes on disk were not what was stored, or were missing: left out. `.snapshot.json`
   * when the view has no record of its files that reads (`unrecorded` says what was found).
   */
  damaged: readonly string[];
  /** What the view's folder holds instead of a record of its files; the view is then served without them. */
  unrecorded?: string;
  /** What the snapshot holds in memory, for the cache's bound: its parsed form as JSON, in characters. */
  heldBytes: number;
}

const SHA = /^[0-9a-f]{4,64}$/;

/** Lone surrogates as U+FFFD, as UTF-8 stores them (String.prototype.toWellFormed, ES2024). */
const wellFormed = (text: string): string => (text as unknown as { toWellFormed(): string }).toWellFormed();

/** An upload read, checked and validated, before it is stored. */
export interface CheckedUpload {
  commit: string | null;
  /** The files as they are stored: path and text, in the order of the body. */
  files: [string, string][];
  problems: Problem[];
  /** What the loader reads of a folder holding exactly these files, the runner's problems added. */
  snapshot: WorkspaceSnapshot;
  digest: string;
  /** What `snapshot` holds in memory, for the cache's bound (made in the worker). */
  heldBytes: number;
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

/** The files a stored snapshot is made of: the board's two and those of its widget folders, their playbooks too. */
function storedFiles(files: Readonly<Record<string, string>>, dirs: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rel of ['board.json', 'theme.json', ...dirs.flatMap((name) => [...WIDGET_FILES.map((leaf) => `widgets/${name}/${leaf}`), `playbooks/${name}.md`])]) {
    if (Object.hasOwn(files, rel)) out[rel] = files[rel]!;
  }
  return out;
}

const headOf = (upload: CheckedUpload, uploadedAt: string): ViewHead => ({ commit: upload.commit ?? undefined, uploadedAt, problems: JSON.stringify(upload.problems) });

/**
 * What a view of `upload` keeps on disk: its files and its `.snapshot.json` (what counts toward
 * UPLOADS_LIMIT_MB: the files and their record). The time in the record always has 24 characters.
 */
export function storedBytes(upload: CheckedUpload): number {
  const files = upload.files.map(([rel, text]) => ({ path: rel, bytes: Buffer.byteLength(text, 'utf8') }));
  return native.viewSize(headOf(upload, new Date(0).toISOString()), files);
}

/** What the loader is asked. */
export interface SnapshotLoad {
  dataDir: string;
  user: string;
  view: BoardView;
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
  /** The files that stay in the store. */
  kept: number;
  /** Those that no view used any more, removed, and their bytes. */
  removed: number;
  removedBytes: number;
  /** Leftovers of interrupted writes removed (in accounts' folders and in the store). */
  leftovers: number;
  /** Files of views shared with the store (an upload leaves files new to the account unshared). */
  shared: number;
  /** Why the store and the views cannot share files here (a file system without hard links), or null. */
  cannotShare: string | null;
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

export class SnapshotStore {
  readonly #dataDir: string;
  readonly #views: Views;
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
  /** Why boards cannot share files here, once the first collection has tried (and said so in the log). */
  #cannotShare: string | null | undefined;

  constructor(dataDir: string, options: SnapshotStoreOptions = {}) {
    this.#dataDir = dataDir;
    this.#views = new native.Views(dataDir);
    this.#loadStored = options.load ?? loadSnapshot;
    this.#maxCacheBytes = Math.max(64 * 1024, options.maxCacheBytes ?? DEFAULT_SNAPSHOT_CACHE_BYTES);
    this.#log = options.log ?? ((line) => console.error(line));
  }

  /**
   * Hears every view that was stored, by any way (an upload, a board the hub edits), once it is
   * on disk and in the cache: the tile libraries (tile-libraries.ts) read what its pages name. A listener
   * never makes a store fail.
   */
  whenStored(listener: (user: string, view: BoardView, current: LoadedSnapshot) => void): void {
    this.#storedListeners.push(listener);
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
   * problems the runner reported join the view's own.
   */
  put(user: string, view: BoardView, upload: CheckedUpload, options: PutOptions = {}): Promise<{ previous: LoadedSnapshot | null; current: LoadedSnapshot }> {
    return this.#serial(user, async () => {
      const previous = await this.#cachedOrLoaded(user, view);
      const uploadedAt = new Date().toISOString();
      const files = await this.#write(user, view, upload, uploadedAt, options.beforeSwap);
      const { snapshot, commit, digest, heldBytes } = upload;
      const html = pagesOf(snapshot, new Map(upload.files));
      const current = this.#storeInCache(keyOf(user, view), { snapshot, html, commit, digest, uploadedAt, files, damaged: [], heldBytes })!;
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
      const stored = await this.#views.read(user, view);
      const files: Record<string, string> = {};
      const damaged: { path: string; sha256: string | null }[] = [];
      if (stored?.unrecorded !== undefined) damaged.push({ path: SNAPSHOT_RECORD, sha256: null });
      for (const { path: rel, sha256, text } of stored?.files ?? []) {
        if (text === undefined) damaged.push({ path: rel, sha256 });
        else define(files, rel, text);
      }
      this.#sayDamaged(user, view, damaged.map((file) => file.path), stored?.unrecorded);
      return { files, damaged };
    });
  }

  /** The size of a view's record (`.snapshot.json`), 0 without one: UPLOADS_LIMIT_MB counts it with the view's files. */
  recordBytes(user: string, view: BoardView): Promise<number> {
    return this.#views.recordSize(user, view);
  }

  /** The store's copy of a file, when it is what its name says; null otherwise. */
  storedCopy(sha256: string): Promise<string | null> {
    return this.#views.copy(sha256);
  }

  /** True when the draft and the published snapshot differ. */
  async differ(user: string): Promise<boolean> {
    const [draft, published] = await Promise.all([this.get(user, 'draft'), this.get(user, 'published')]);
    if (!draft && !published) return false;
    return draft?.digest !== published?.digest;
  }

  /**
   * The collector: removes every shared file that no view uses any more, and what interrupted writes
   * left. It never removes a file a view uses, so it is safe beside uploads, in this process and in
   * another one. With `share` (the hub's own run, in each account's turn) it first gives what boards have
   * in common one place on the disk. It stops when `signal` is aborted.
   */
  async collect(options: { signal?: AbortSignal; share?: boolean } = {}): Promise<SnapshotCollectResult> {
    if (this.#cannotShare === undefined) {
      this.#cannotShare = await this.#views.cannotShare();
      if (this.#cannotShare !== null) this.#log(`snapshots.no-links ${this.#cannotShare}: every board keeps its own copies on this disk and nothing is shared`);
    }
    const result: SnapshotCollectResult = { kept: 0, removed: 0, removedBytes: 0, leftovers: 0, shared: 0, cannotShare: this.#cannotShare };
    const share = options.share === true && this.#cannotShare === null;
    for (const user of await this.#views.accounts()) {
      if (options.signal?.aborted) return result;
      if (!USER_ID_PATTERN.test(user)) continue;
      const tidied = await this.#serial(user, () => this.#views.tidy(user, share));
      result.leftovers += tidied.leftovers;
      result.shared += tidied.shared;
      for (const sha256 of tidied.repaired) this.#log(`snapshots.store-repaired ${sha256.slice(0, 12)}: the store's copy was not what its name says, and a board's checked copy replaced it`);
    }
    // After the sharing, so that a copy a view has just taken is not removed before.
    for (let shelf = 0; shelf < STORE_SHELVES; shelf++) {
      if (options.signal?.aborted) return result;
      const swept = await this.#views.sweep(shelf);
      result.kept += swept.kept;
      result.removed += swept.removed;
      result.removedBytes += swept.removedBytes;
      result.leftovers += swept.leftovers;
    }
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
          this.#log(`snapshots.collected removed=${done.removed} bytes=${done.removedBytes} leftovers=${done.leftovers} shared=${done.shared} store=${done.kept}`);
        }
      } catch (error) {
        this.#log(`snapshots.collect-failed: ${(error as Error).message}`);
      }
    }
  }

  #touch(key: string, entry: CacheEntry): void {
    this.#cache.delete(key);
    this.#cache.set(key, entry);
  }

  async #cachedOrLoaded(user: string, view: BoardView): Promise<LoadedSnapshot | null> {
    const key = keyOf(user, view);
    const hit = this.#cache.get(key);
    if (hit) {
      this.#touch(key, hit);
      return hit.value;
    }
    const loaded = await this.#loadStored({ dataDir: this.#dataDir, user, view });
    if (loaded) this.#sayDamaged(user, view, loaded.damaged, loaded.unrecorded);
    return this.#storeInCache(key, loaded);
  }

  #entryOf(loaded: LoadedSnapshot | null): CacheEntry {
    if (loaded === null) return { value: null, pages: [], cost: ENTRY_BYTES };
    const html = new Map<string, string>();
    const pages = new Set<string>();
    for (const [widget, text] of loaded.html) {
      // From the record: the same work whether another snapshot holds the page or not.
      const { sha256, bytes } = loaded.files.get(`widgets/${widget}/index.html`)!;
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
    return {
      value: { ...loaded, html },
      pages: [...pages],
      cost: ENTRY_BYTES + loaded.heldBytes + FILE_ENTRY_BYTES * loaded.files.size,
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

  /** Writes the upload and puts it in the place of the view. What the new view's files are, as recorded. */
  async #write(user: string, view: BoardView, upload: CheckedUpload, uploadedAt: string, beforeSwap?: () => void): Promise<Map<string, StoredFile>> {
    // No folder for an account that is deleted or being deleted.
    assertAccountStands(this.#dataDir, user);
    const next = await this.#views.write(user, view, headOf(upload, uploadedAt), upload.files.map(([rel, text]) => ({ path: rel, text })));
    const files = new Map(next.files().map(({ path: rel, sha256, bytes }) => [rel, { sha256, bytes }]));
    let replacedGone: Promise<void>;
    try {
      beforeSwap?.();
      // Asked again in the step that swaps, so that nothing of a deleted account is put in place.
      if (!accountStands(this.#dataDir, user)) {
        await fs.rm(path.join(this.#dataDir, 'users', user), { recursive: true, force: true });
        throw new AccountGone(user);
      }
      replacedGone = next.putInPlace();
    } catch (error) {
      await next.discard();
      throw error;
    }
    // The new view stands whether or not the old one can be removed; the collector tries that again.
    await replacedGone.catch((error: Error) => this.#log(`snapshots.replaced-left @${user} ${view}: ${error.message}`));
    return files;
  }

  /** Names in the log what a read from disk had to leave out. */
  #sayDamaged(user: string, view: BoardView, damaged: readonly string[], unrecorded: string | undefined): void {
    if (unrecorded !== undefined) {
      this.#log(`snapshots.damaged @${user} ${view}: ${unrecorded}; the folder is not read, and the view is served without its files until the next upload`);
    } else if (damaged.length > 0) {
      const named = damaged.slice(0, 5).join(', ') + (damaged.length > 5 ? ` and ${damaged.length - 5} more` : '');
      this.#log(`snapshots.damaged @${user} ${view}: ${damaged.length} stored file(s) not what was uploaded or missing (${named}); served without them until the next upload`);
    }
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

const define = (target: Record<string, string>, rel: string, text: string): void => {
  Object.defineProperty(target, rel, { value: text, enumerable: true, writable: true, configurable: true });
};

/** The widgets' pages, by the widget's name. */
function pagesOf(snapshot: WorkspaceSnapshot, texts: ReadonlyMap<string, string>): Map<string, string> {
  return new Map(
    snapshot.widgetDirs.flatMap((name) => {
      const text = texts.get(`widgets/${name}/index.html`);
      return text === undefined ? [] : [[name, text] as const];
    }),
  );
}

/** The problems a view was stored with: those the runner reported, a file it had to leave out for example. */
function reportedProblems(stored: StoredView): Problem[] {
  const checked = checkUploadedProblems(JSON.parse(stored.problems ?? 'null'));
  return checked.ok ? checked.problems : [];
}

/**
 * A stored snapshot, validated by the workspace loader; null when there is none. A file that is not what
 * was stored is left out, as a problem of the board, and named in `damaged`. A folder without a record of
 * its files is served without them: `.snapshot.json` is then the problem and the one entry of `damaged`,
 * and `unrecorded` says what was found. Its time grows with the snapshot, so the hub runs it in a worker.
 */
export async function loadSnapshot({ dataDir, user, view }: SnapshotLoad): Promise<LoadedSnapshot | null> {
  const stored: StoredView | null = await new native.Views(dataDir).read(user, view);
  if (!stored) return null;
  const { unrecorded } = stored;
  const texts: Record<string, string> = {};
  for (const { path: rel, text } of stored.files) if (text !== undefined) define(texts, rel, text);
  const damaged = unrecorded === undefined ? stored.files.filter((file) => file.text === undefined).map((file) => file.path) : [SNAPSHOT_RECORD];
  const snapshot = unrecorded === undefined ? await loadWorkspaceFrom(recordedReader(stored.files.map((file) => file.path), texts)) : emptySnapshot([]);
  snapshot.problems.push(...damaged.map((rel) => problemOf('error', rel, say('problem.damaged'))), ...reportedProblems(stored));
  return {
    snapshot,
    html: pagesOf(snapshot, new Map(Object.entries(texts))),
    commit: stored.commit ?? null,
    digest: snapshotDigest(texts),
    uploadedAt: stored.uploadedAt ?? null,
    files: new Map(stored.files.map(({ path: rel, sha256, bytes }) => [rel, { sha256, bytes }])),
    damaged,
    ...(unrecorded === undefined ? {} : { unrecorded }),
    heldBytes: JSON.stringify(snapshot).length,
  };
}
