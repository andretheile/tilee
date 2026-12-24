// The history of a board that lives on the hub: its last 20 states, each with what made it, so that the
// person can go back to one, and to one widget's earlier version, as the history of a workspace's
// repository allows. Keeping it is the work of crates/history. The hub writes it inside the account's
// queue of hub edits (hub-board.ts), so that one account's history is written by one edit at a time.

import { createHash, randomBytes } from 'node:crypto';
import { assertAccountStands } from './account-stands.ts';
import { native, type NativeHistory } from './native.ts';

export const REVISION_ID_PATTERN = /^[0-9a-f]{40}$/;

/** A tile the board took from the library or the gallery: the entry or starter, and its files' SHA-256 as taken. */
interface TakenTile {
  entry: string;
  html: string;
  manifest: string;
}

/** The SHA-256 of a text, as the history names its files. */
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

export class HubHistory {
  readonly #dataDir: string;
  readonly #now: () => number;
  readonly #kept: NativeHistory;

  constructor(dataDir: string, now: () => number = Date.now) {
    this.#dataDir = dataDir;
    this.#now = now;
    this.#kept = new native.History(dataDir);
  }

  /** The kept states, newest first; none when there is no history or it cannot be read. */
  async list(user: string): Promise<HubRevision[]> {
    return JSON.parse(await this.#kept.states(user)) as HubRevision[];
  }

  /**
   * The text the history keeps under `sha256`, when it is what its name says; null otherwise. A board
   * on the hub brings a file that was damaged on disk back from here.
   */
  text(user: string, sha256: string): Promise<string | null> {
    return this.#kept.text(user, sha256);
  }

  /** The files of a kept state, or null when one of them cannot be read. */
  async files(user: string, revision: HubRevision): Promise<Record<string, string> | null> {
    const files: Record<string, string> = {};
    for (const [rel, sha256] of Object.entries(revision.files)) {
      const text = await this.text(user, sha256);
      if (text === null) return null;
      Object.defineProperty(files, rel, { value: text, enumerable: true, writable: true, configurable: true });
    }
    return files;
  }

  /**
   * Adds the state `files` as the newest, with what made it. `id` is the state's id when the caller
   * named the snapshot after it already (its `commit`).
   */
  async record(user: string, files: Readonly<Record<string, string>>, message: string, author: string, id: string = randomBytes(20).toString('hex')): Promise<void> {
    // No folder for an account that is deleted or being deleted.
    assertAccountStands(this.#dataDir, user);
    const head = { id, at: new Date(this.#now()).toISOString(), message, author };
    await this.#kept.record(user, head, Object.entries(files).map(([path, text]) => ({ path, text })));
  }

  /**
   * The tiles this board took from the library or the gallery: by widget, the entry or starter and the
   * SHA-256 of the two files as they were taken. Kept with the history and gone with it.
   */
  async taken(user: string): Promise<Record<string, TakenTile>> {
    return JSON.parse(await this.#kept.taken(user)) as Record<string, TakenTile>;
  }

  /** The board took widget `name` from `entry` with these two files; the last thousand are remembered. */
  async noteTaken(user: string, name: string, taken: { entry: string; html: string; manifest: string }): Promise<void> {
    assertAccountStands(this.#dataDir, user);
    await this.#kept.noteTaken(user, name, taken.entry, taken.html, taken.manifest);
  }

  /**
   * The oldest states go until what the history keeps is at most `bytes`, the newest state always kept:
   * a board on the hub that is full makes room by its history before an edit is refused.
   */
  trim(user: string, bytes: number): Promise<void> {
    return this.#kept.trim(user, bytes);
  }

  /** What the history keeps on disk. */
  bytes(user: string): Promise<number> {
    return this.#kept.size(user);
  }

  /** Forgets the whole history (the board went to a workspace, whose repository goes on from its last state). */
  clear(user: string): Promise<void> {
    return this.#kept.clear(user);
  }
}
