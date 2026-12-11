// The history of a board that lives on the hub: its last 20 states, each with
// what made it, so that the person can go back to one, and to one widget's earlier version, as the
// history of a workspace's repository allows.
//
// Kept under {DATA_DIR}/users/<user>/hub-history/: `revisions.json` (the states, newest first, each
// naming its files by the SHA-256 of their content) and `blobs/<sha256>` (each content once, however
// many states hold it). An edit of the look or the arrangement adds a few hundred bytes; a take adds
// its two files. A blob that no kept state names any more is deleted with the state that last named
// it. Every write goes to a fresh file that is then renamed into place, and the hub writes only into
// directories it made itself (no link is followed). The hub calls this inside the account's queue of
// hub edits (hub-board.ts), so that one account's history is written by one edit at a time.

import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { USER_ID_PATTERN } from './config.ts';
import { isNotFound } from './files.ts';
import { assertAccountStands } from './account-stands.ts';

/** How many states a board on the hub keeps. */
export const HUB_HISTORY_MAX = 20;
export const REVISION_ID_PATTERN = /^[0-9a-f]{40}$/;
const BLOB = /^[0-9a-f]{64}$/;
const INDEX = 'revisions.json';
const TAKEN = 'taken.json';
/** How many tiles the board remembers it took. */
const TAKEN_MAX = 1000;

/** A tile the board took from the library or the gallery: the entry or starter, and its files' SHA-256 as taken. */
interface TakenTile {
  entry: string;
  html: string;
  manifest: string;
}

/** The SHA-256 of a text, as the history names its blobs. */
export const textHash = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

export interface HubRevision {
  /** 40 hexadecimal digits, as a commit's id looks: the history view and a restore name it so. */
  id: string;
  at: string;
  /** What made this state, as a commit's message: "Rearrange the board", "Add widgets/x/ from the library". */
  message: string;
  author: string;
  /** The widgets whose files this state changed against the one before it (what the widget history shows as "Changed"). */
  widgets: string[];
  /** Every file of the board in this state, by its path, as the SHA-256 of its content. */
  files: Record<string, string>;
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const sha256Of = sha256;

/** The widget a snapshot path belongs to, or null for board.json and theme.json. */
function widgetOfPath(rel: string): string | null {
  const parts = rel.split('/');
  return parts.length === 3 && parts[0] === 'widgets' ? (parts[1] ?? null) : null;
}

/** The widgets whose files differ between two states' file lists (paths to anything comparable). */
function changedWidgets(before: Readonly<Record<string, string>> | null, after: Readonly<Record<string, string>>): string[] {
  const names = new Set<string>();
  const all = new Set([...Object.keys(before ?? {}), ...Object.keys(after)]);
  for (const rel of all) {
    const widget = widgetOfPath(rel);
    if (!widget) continue;
    const a = before && Object.hasOwn(before, rel) ? before[rel] : undefined;
    const b = Object.hasOwn(after, rel) ? after[rel] : undefined;
    if (a !== b) names.add(widget);
  }
  return [...names].sort();
}

function isRevision(value: unknown): value is HubRevision {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  if (typeof r.id !== 'string' || !REVISION_ID_PATTERN.test(r.id)) return false;
  if (typeof r.at !== 'string' || typeof r.message !== 'string' || typeof r.author !== 'string') return false;
  if (!Array.isArray(r.widgets) || !r.widgets.every((w) => typeof w === 'string')) return false;
  if (!r.files || typeof r.files !== 'object' || Array.isArray(r.files)) return false;
  return Object.values(r.files as Record<string, unknown>).every((v) => typeof v === 'string' && BLOB.test(v));
}

export class HubHistory {
  readonly #dataDir: string;
  readonly #now: () => number;
  /** What each account's history keeps on disk, once counted. */
  readonly #bytes = new Map<string, number>();

  constructor(dataDir: string, now: () => number = Date.now) {
    this.#dataDir = dataDir;
    this.#now = now;
  }

  /** `{DATA_DIR}/users/<user>/hub-history` */
  dir(user: string): string {
    if (!USER_ID_PATTERN.test(user)) throw new Error(`invalid user id: ${JSON.stringify(user)}`);
    return path.join(this.#dataDir, 'users', user, 'hub-history');
  }

  /** The kept states, newest first; none when there is no history or it cannot be read. */
  async list(user: string): Promise<HubRevision[]> {
    let text: string;
    try {
      const dir = this.dir(user);
      if (!(await fs.lstat(dir)).isDirectory()) return [];
      const file = path.join(dir, INDEX);
      if (!(await fs.lstat(file)).isFile()) return [];
      text = await fs.readFile(file, 'utf8');
    } catch {
      return [];
    }
    try {
      const parsed: unknown = JSON.parse(text);
      return Array.isArray(parsed) ? parsed.filter(isRevision).slice(0, HUB_HISTORY_MAX) : [];
    } catch {
      return [];
    }
  }

  /**
   * The text the history keeps under `sha256`, when it is what its name says; null otherwise. A board
   * on the hub brings a file that was damaged on disk back from here.
   */
  async blob(user: string, sha256: string): Promise<string | null> {
    if (!BLOB.test(sha256)) return null;
    try {
      const dir = this.dir(user);
      for (const step of [dir, path.join(dir, 'blobs')]) if (!(await fs.lstat(step)).isDirectory()) return null;
      const file = path.join(dir, 'blobs', sha256);
      if (!(await fs.lstat(file)).isFile()) return null;
      const text = await fs.readFile(file, 'utf8');
      return sha256 === sha256Of(text) ? text : null;
    } catch {
      return null;
    }
  }

  /** The files of a kept state, or null when one of them cannot be read. */
  async files(user: string, revision: HubRevision): Promise<Record<string, string> | null> {
    const blobs = path.join(this.dir(user), 'blobs');
    const out: Record<string, string> = {};
    for (const [rel, hash] of Object.entries(revision.files)) {
      try {
        const file = path.join(blobs, hash);
        if (!(await fs.lstat(file)).isFile()) return null;
        const text = await fs.readFile(file, 'utf8');
        if (sha256(text) !== hash) return null;
        Object.defineProperty(out, rel, { value: text, enumerable: true, writable: true, configurable: true });
      } catch {
        return null;
      }
    }
    return out;
  }

  /**
   * Adds the state `files` as the newest, with what made it; the oldest beyond 20 go, and with them
   * every blob no kept state names. `id` is the state's id when the caller named the snapshot after
   * it already (its `commit`). `same` names the paths whose text is the same as in the state `from`
   * (the caller compared them): while that state is the newest, their blobs are taken from it as they
   * are, so that an edit of the look hashes and writes one file, not the board's 400. Returns the new state.
   */
  async record(
    user: string,
    files: Readonly<Record<string, string>>,
    message: string,
    author: string,
    id: string = randomBytes(20).toString('hex'),
    same?: { from: string | null; paths: ReadonlySet<string> },
  ): Promise<HubRevision> {
    if (!REVISION_ID_PATTERN.test(id)) throw new Error('a state of the history is named by 40 hexadecimal digits');
    const dir = await this.#ensureDir(user);
    const blobs = path.join(dir, 'blobs');
    const kept = await this.list(user);
    const newest = kept[0] && same?.from === kept[0].id ? kept[0] : null;
    const named: Record<string, string> = {};
    for (const [rel, text] of Object.entries(files)) {
      const known = newest && same!.paths.has(rel) && Object.hasOwn(newest.files, rel) ? newest.files[rel]! : null;
      const hash = known ?? sha256(text);
      Object.defineProperty(named, rel, { value: hash, enumerable: true, writable: true, configurable: true });
      if (!known) await this.#writeOnce(blobs, hash, text);
    }
    const revision: HubRevision = {
      id,
      at: new Date(this.#now()).toISOString(),
      message: message.slice(0, 500),
      author: author.slice(0, 120),
      widgets: changedWidgets(kept[0]?.files ?? null, named).slice(0, 200),
      files: named,
    };
    const next = [revision, ...kept].slice(0, HUB_HISTORY_MAX);
    await this.#writeIndex(dir, next);
    // A blob loses the last state that names it only when a state leaves the history.
    if (kept.length >= HUB_HISTORY_MAX) await this.#collect(blobs, next);
    return revision;
  }

  /**
   * The tiles this board took from the library or the gallery: by widget, the
   * entry or starter and the SHA-256 of the two files as they were taken. Kept with the history and
   * gone with it.
   */
  async taken(user: string): Promise<Record<string, TakenTile>> {
    try {
      const file = path.join(this.dir(user), TAKEN);
      if (!(await fs.lstat(file)).isFile()) return {};
      const parsed: unknown = JSON.parse(await fs.readFile(file, 'utf8'));
      const out: Record<string, TakenTile> = {};
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
      for (const [name, t] of Object.entries(parsed as Record<string, unknown>)) {
        const r = t as Partial<TakenTile> | null;
        if (r && typeof r.entry === 'string' && typeof r.html === 'string' && BLOB.test(r.html) && typeof r.manifest === 'string' && BLOB.test(r.manifest)) {
          Object.defineProperty(out, name, { value: { entry: r.entry, html: r.html, manifest: r.manifest }, enumerable: true, writable: true, configurable: true });
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  /**
   * The board took widget `name` from `entry` with these two files. The record stays when the tile is
   * removed (a "Bring back" or a restore puts the same files back), and at most TAKEN_MAX are kept, the
   * oldest forgotten first.
   */
  async noteTaken(user: string, name: string, taken: { entry: string; html: string; manifest: string }): Promise<void> {
    const dir = await this.#ensureDir(user);
    const all = await this.taken(user);
    delete all[name];
    Object.defineProperty(all, name, { value: { entry: taken.entry, html: sha256(taken.html), manifest: sha256(taken.manifest) }, enumerable: true, writable: true, configurable: true });
    const names = Object.keys(all);
    for (const old of names.slice(0, Math.max(0, names.length - TAKEN_MAX))) delete all[old];
    await this.#replace(dir, TAKEN, JSON.stringify(all));
  }

  /**
   * The oldest states go, one by one, until what the history keeps is at most
   * `bytes`, the newest state always kept: a board on the hub that is full makes room by its history
   * before an edit is refused.
   */
  async trim(user: string, bytes: number): Promise<void> {
    let kept = await this.list(user);
    if (kept.length <= 1 || (await this.bytes(user)) <= bytes) return;
    const dir = this.dir(user);
    const blobs = path.join(dir, 'blobs');
    while (kept.length > 1 && (await this.bytes(user)) > bytes) {
      kept = kept.slice(0, -1);
      await this.#writeIndex(dir, kept);
      await this.#collect(blobs, kept);
    }
  }

  /** Forgets the whole history (the board went to a workspace, whose repository goes on from its last state). */
  async clear(user: string): Promise<void> {
    this.#bytes.delete(user);
    await fs.rm(this.dir(user), { recursive: true, force: true });
  }

  /** What the history keeps on disk, its files' bytes (counted once, then kept up to date in this process). */
  async bytes(user: string): Promise<number> {
    const known = this.#bytes.get(user);
    if (known !== undefined) return known;
    let total = 0;
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (entry.isFile()) total += (await fs.lstat(full)).size;
      }
    };
    await walk(this.dir(user));
    this.#bytes.set(user, total);
    return total;
  }

  #grow(user: string, by: number): void {
    const known = this.#bytes.get(user);
    if (known !== undefined) this.#bytes.set(user, Math.max(0, known + by));
  }

  /** The history's folder and its blobs' folder, made as real directories; a link on the way is refused. */
  async #ensureDir(user: string): Promise<string> {
    // No folder for an account that is deleted or being deleted.
    assertAccountStands(this.#dataDir, user);
    const dir = this.dir(user);
    const chain = [path.join(this.#dataDir, 'users'), path.dirname(dir), dir, path.join(dir, 'blobs')];
    for (const step of chain) {
      try {
        const stat = await fs.lstat(step);
        if (!stat.isDirectory()) throw new Error(`${step} is not a directory (links are not followed)`);
      } catch (error) {
        if (!isNotFound(error)) throw error;
        await fs.mkdir(step).catch((e: NodeJS.ErrnoException) => {
          if (e.code !== 'EEXIST') throw e;
        });
      }
    }
    return dir;
  }

  async #writeOnce(blobs: string, hash: string, text: string): Promise<void> {
    const target = path.join(blobs, hash);
    try {
      if ((await fs.lstat(target)).isFile()) return;
      await fs.rm(target, { recursive: true, force: true });
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    const temp = path.join(blobs, `.incoming-${randomBytes(8).toString('hex')}`);
    await fs.writeFile(temp, text, { flag: 'wx', mode: 0o644 });
    await fs.rename(temp, target);
    this.#grow(path.basename(path.dirname(path.dirname(blobs))), Buffer.byteLength(text, 'utf8'));
  }

  async #writeIndex(dir: string, revisions: readonly HubRevision[]): Promise<void> {
    await this.#replace(dir, INDEX, JSON.stringify(revisions));
  }

  /** Writes `name` in the history's folder anew, and keeps the count of its bytes. */
  async #replace(dir: string, name: string, text: string): Promise<void> {
    const target = path.join(dir, name);
    const before = await fs.lstat(target).then((s) => s.size, () => 0);
    const temp = path.join(dir, `.incoming-${randomBytes(8).toString('hex')}`);
    await fs.writeFile(temp, text, { flag: 'wx', mode: 0o644 });
    await fs.rename(temp, target);
    this.#grow(path.basename(path.dirname(dir)), Buffer.byteLength(text, 'utf8') - before);
  }

  async #collect(blobs: string, kept: readonly HubRevision[]): Promise<void> {
    const named = new Set(kept.flatMap((r) => Object.values(r.files)));
    let entries: string[];
    try {
      entries = await fs.readdir(blobs);
    } catch {
      return;
    }
    // Only the account's queue writes here, so nothing is on its way now: what no state names goes,
    // a file a crash left half written too.
    const user = path.basename(path.dirname(path.dirname(blobs)));
    for (const entry of entries) {
      if (BLOB.test(entry) && named.has(entry)) continue;
      const size = await fs.lstat(path.join(blobs, entry)).then((s) => (s.isFile() ? s.size : 0), () => 0);
      await fs.rm(path.join(blobs, entry), { recursive: true, force: true });
      this.#grow(user, -size);
    }
  }
}
