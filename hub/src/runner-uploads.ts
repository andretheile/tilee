// What a workspace's runner may bring in and keep. A runner may be a
// stranger's software (a workspace of one's own), so its uploads are hostile input:
//
// - On their way in: at most 2 of an account's snapshot, history and site uploads arrive at once, and
//   all accounts' together hold at most RUNNER_ARRIVING_BYTES (128 MB) of the hub's memory, each counted
//   at its declared length (the most of its kind when it declares none). One beyond is 503 `busy` with
//   `Retry-After`, before its body is read (a source's publishes are bounded the same way).
// - What it keeps: UPLOADS_LIMIT_MB (100 MB) for one account's snapshots (both views), sites (both
//   views), history, its tiles' files for a connector and the files and pictures its workspace gave its person together,
//   counted by their bytes as stored, beside DATA_LIMIT_MB, which counts its widgets' data. An upload that would take the account beyond it is refused 413 `workspace_uploads_full`
//   with what it holds, before anything of it is stored; what it replaces does not count, and an upload
//   that does not raise what the account holds is always taken, so that an account above the limit
//   (one that held more before the limit was lowered) can shrink. The first refusal is told on
//   the board, once until an upload is taken again (`onRefused`).

import fs from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { USER_ID_PATTERN } from './config.ts';
import { BOARD_VIEWS, type BoardView } from './shared/types.ts';

/** At most this many of one account's runner uploads arrive at once. */
export const RUNNER_ARRIVING_PER_ACCOUNT = 2;
/** All runner uploads arriving at once hold at most this many bytes of the hub's memory. */
const RUNNER_ARRIVING_BYTES = 128 * 1024 * 1024;
/** What a refused arrival is told to wait (`Retry-After`). */
export const RUNNER_ARRIVING_RETRY_MS = 10_000;

/** What an upload replaces: a snapshot of a view, a site of a view, or the history; `given` is what the workspace gave its person. */
type UploadPart = { kind: 'snapshot'; view: BoardView } | { kind: 'site'; view: BoardView; name: string } | { kind: 'history' } | { kind: 'hub-history' } | { kind: 'given' } | { kind: 'tile-runs' };

interface RunnerUploadsOptions {
  dataDir: string;
  db: DatabaseSync;
  /** UPLOADS_LIMIT_MB, in bytes. */
  limitBytes: number;
  /** The room for arriving bodies (tests make it small). */
  arrivingBytes?: number;
  /** The first refusal since an upload was last taken: the board says so. */
  onRefused?: (user: string, holds: number, limit: number) => void;
  /** The bytes of the files and pictures the account's workspace gave its person, which count too. */
  givenBytes?: (user: string) => number;
}

export class RunnerUploads {
  readonly #options: RunnerUploadsOptions;
  readonly #arriving = new Map<number, { user: string; bytes: number }>();
  /** Accounts whose board was told of a refusal, until an upload of theirs is taken again (this process). */
  readonly #told = new Set<string>();
  #ids = 0;

  constructor(options: RunnerUploadsOptions) {
    this.#options = options;
  }

  /** A deleted account is told nothing more (its uploads on their way end with their requests). */
  forget(user: string): void {
    this.#told.delete(user);
  }

  get limitBytes(): number {
    return this.#options.limitBytes;
  }

  /**
   * A place for a body about to be read, holding `reserve` bytes; null while the account has 2 on
   * their way or the room is taken. The caller gives it back with the function it returns.
   */
  arrive(user: string, reserve: number): (() => void) | null {
    let mine = 0;
    let held = 0;
    for (const a of this.#arriving.values()) {
      if (a.user === user) mine++;
      held += a.bytes;
    }
    if (mine >= RUNNER_ARRIVING_PER_ACCOUNT || held + reserve > (this.#options.arrivingBytes ?? RUNNER_ARRIVING_BYTES)) return null;
    const id = ++this.#ids;
    this.#arriving.set(id, { user, bytes: reserve });
    return () => this.#arriving.delete(id);
  }

  /**
   * The bytes the account's uploads keep now, by part: each snapshot, each site, and the history.
   * `known` gives parts the caller has counted already (a board on the hub holds its views in memory),
   * which are then not read from disk.
   */
  async usage(user: string, known: ReadonlyMap<UploadPart['kind'] | string, number> = new Map()): Promise<{ total: number; of: (part: UploadPart) => number }> {
    if (!USER_ID_PATTERN.test(user)) return { total: 0, of: () => 0 };
    const parts = new Map<string, number>();
    const base = path.join(this.#options.dataDir, 'users', user);
    for (const view of BOARD_VIEWS) {
      const key = `snapshot ${view}`;
      parts.set(key, known.get(key) ?? (await folderBytes(path.join(base, 'snapshots', view))));
      let names: string[] = [];
      try {
        names = await fs.readdir(path.join(base, 'sites', view));
      } catch {
        names = [];
      }
      for (const name of names) if (!name.startsWith('.')) parts.set(`site ${view} ${name}`, await siteBytes(path.join(base, 'sites', view, name)));
    }
    const row = this.#options.db.prepare('SELECT LENGTH(CAST(history AS BLOB)) AS n FROM workspace_state WHERE user_id = ?').get(user) as { n: number | null } | undefined;
    parts.set('history', row?.n ?? 0);
    // What a board on the hub keeps of its states counts as its uploads do.
    parts.set('hub-history', known.get('hub-history') ?? (await folderBytes(path.join(base, 'hub-history'))));
    // A tile's files for a connector (connectors.ts), all of the account's together.
    parts.set('tile-runs', await folderBytes(path.join(base, 'tile-runs')));
    // What the workspace gave its person is kept for it on the hub, within the same limit.
    parts.set('given', known.get('given') ?? this.#options.givenBytes?.(user) ?? 0);
    let total = 0;
    for (const n of parts.values()) total += n;
    return { total, of: (part) => parts.get(partKey(part)) ?? 0 };
  }

  /**
   * Whether `bytes` stored in place of `part` keep the account within UPLOADS_LIMIT_MB; null when they
   * do, or the refusal's message (what it holds, and what makes room).
   */
  async refusal(user: string, part: UploadPart, bytes: number): Promise<string | null> {
    return this.refusalOf(user, [part], bytes);
  }

  /**
   * The same for `bytes` stored in place of several parts at once: an edit of a board on the hub
   * replaces both snapshots and adds to its history.
   */
  async refusalOf(
    user: string,
    parts: readonly UploadPart[],
    bytes: number,
    what = 'what this workspace keeps on the hub (its snapshots, sites and history, and the files and pictures it gave)',
    known?: ReadonlyMap<string, number>,
  ): Promise<string | null> {
    const usage = await this.usage(user, known);
    const replaced = parts.reduce((sum, part) => sum + usage.of(part), 0);
    const after = usage.total - replaced + bytes;
    // Within the limit, or no more than the account holds now: taken.
    if (after <= this.#options.limitBytes || bytes <= replaced) {
      this.#told.delete(user);
      return null;
    }
    if (!this.#told.has(user)) {
      this.#told.add(user);
      this.#options.onRefused?.(user, after, this.#options.limitBytes);
    }
    return `${what} may take at most ${megabytes(this.#options.limitBytes)} on the hub, and this one would make it ${megabytes(after)}; make a site or the board smaller, or remove a site, a tile or a file it gave (\`bin/board file list\`, \`bin/board file remove <file:id>\`)`;
  }
}

/** Whole megabytes, rounded up, as the refusal and the board's notice say them. */
export function megabytes(bytes: number): string {
  return `${Math.ceil(bytes / (1024 * 1024))} MB`;
}

function partKey(part: UploadPart): string {
  return part.kind === 'history' || part.kind === 'hub-history' || part.kind === 'given' || part.kind === 'tile-runs' ? part.kind : part.kind === 'snapshot' ? `snapshot ${part.view}` : `site ${part.view} ${part.name}`;
}

/**
 * A site's bytes as its index (sites.ts) counts them, so that a site of 500 files costs one read; the
 * folder's files when its index cannot be read.
 */
async function siteBytes(dir: string): Promise<number> {
  try {
    const index = JSON.parse(await fs.readFile(path.join(dir, 'index.json'), 'utf8')) as { bytes?: unknown };
    if (typeof index.bytes === 'number' && Number.isSafeInteger(index.bytes) && index.bytes >= 0) return index.bytes;
  } catch {
    // No index, or not one: count the files.
  }
  return folderBytes(dir);
}

/** The bytes of the files below a folder, links not followed; 0 when there is none. */
async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await folderBytes(full);
    else if (entry.isFile()) total += (await fs.lstat(full)).size;
  }
  return total;
}
