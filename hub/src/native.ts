// The hub's parts written in Rust (crates/node), as TypeScript sees them: the one place that loads
// them, and what each part offers. The file is hub/native/tilee.node, beside src/ and dist/ alike;
// `pnpm native` builds it, and so do `pnpm dev`, `pnpm build` and every command that runs tests of the hub.

import { createRequire } from 'node:module';

/** What every account has (crates/storage). Questions, options and what is said are JSON; store.ts, chat-store.ts and account-records.ts have their types. */
export interface NativeStore {
  /**
   * Each question has a number, with which its answer comes. A closed store throws. `now` in
   * milliseconds; `contents`: those of a tile that the question brings.
   */
  ask(number: number, account: string, stands: boolean, now: number, question: string, contents?: string): void;
  sweep(number: number, now: number): void;
  underway(number: number, now: number): void;
  due(number: number, kind: string, until: number, now: number): void;
  forgetPerson(number: number, person: { id: string; handle: string }, accounts: string[], everywhere: boolean, now: number): void;
  close(number: number): void;
}

/** An answer of the store: an error, or what is said with the contents of a tile that it holds. The calls come in the order of the answers. */
export type Answered = (number: number, error: string | null, said: string | null, contents: string | null) => void;

/** What SQL takes and gives: NULL, a number (a whole one goes in as INTEGER), text and bytes. */
export type SqlValue = null | number | string | Uint8Array;

/** A SQLite file that is asked in SQL (crates/node/src/sqlite.rs): it answers at once, and sqlite-db.ts is what the hub calls. */
export interface NativeSqlite {
  /** What hub.sqlite says to a question of crates/storage/src/directory; both are JSON. */
  ask(now: number, question: string): string;
  exec(sql: string): void;
  run(sql: string, values: SqlValue[]): { changes: number; lastInsertRowid: number };
  get(sql: string, values: SqlValue[]): Record<string, SqlValue> | undefined;
  all(sql: string, values: SqlValue[]): Record<string, SqlValue>[];
  readonly inTransaction: boolean;
  close(): void;
}

/** The files that are asked in SQL: hub.sqlite, and the tile-libraries.sqlite of a hub without accounts. */
type Kept = 'hub' | 'tileLibraries';

/** Everything the addon offers, part by part. */
export interface Native {
  /** Makes such a file, or brings its tables to this hub's version; throws for one of a version that it does not read, and leaves that as it is. */
  bringTables(file: string, of: Kept): void;
  /** The oldest version of such a file that is read, and this hub's. */
  tableVersions(of: Kept): { oldest: number; newest: number };
  Sqlite: {
    new (file: string, readOnly: boolean): NativeSqlite;
    /** The `hub.sqlite` of a data folder, made or brought to this hub's version; `settings` are JSON. */
    hub(dataDir: string, settings: string): NativeSqlite;
  };
  /** Until it is closed, a store keeps the process from ending. */
  Store: new (dataDir: string, options: string, answered: Answered) => NativeStore;
  Views: new (dataDir: string) => NativeViews;
  /** What a view takes on the disk with its record, before it is written. */
  viewSize(head: ViewHead, files: readonly { path: string; bytes: number }[]): number;
  Sites: new (dataDir: string) => NativeSites;
  History: new (dataDir: string) => NativeHistory;
  /** An archive whose files are all of midnight of `day` ("2026-12-06"). */
  Archive: new (day: string) => NativeArchive;
  Vectors: new () => NativeVectors;
  /** The version of `prepareText`: a change of it makes every text be embedded again. */
  PREPARATION: string;
  /** The text of a tile that the index embeds, from its `widget.json` and its `index.html`, in time that grows with the page. */
  prepareText(name: string, title: string, description: string, page: string): Promise<PreparedText>;
  /** The texts that say how high a request scores against anything. */
  referenceTexts(): string[];
  /**
   * What answers a request by meaning (crates/search): everything in `own` with its score, by its best
   * vector, and what of `library` scores at least `floor` and at least `margin` above `rest`, the
   * median score of `reference`.
   */
  compare(request: Float32Array, own: NativeVectors, library: NativeVectors, reference: NativeVectors, floor: number, margin: number): Promise<{ own: NativeFound[]; library: NativeFound[]; rest: number }>;
}

/** Something an account's folder holds, written whole beside what it replaces and seen by nobody yet. */
export interface Written {
  /** Swaps it in before it returns; the promise ends once what it replaced is removed. */
  putInPlace(): Promise<void>;
  /** Removes it. */
  discard(): Promise<void>;
}

/**
 * The files of every board on the disk (crates/views): an account's two views, `draft` and `published`,
 * and one copy of what boards have in common. The calls for one account come one after another.
 */
export interface NativeViews {
  /** Writes a view beside the one in use; nobody sees it before `putInPlace`. */
  write(account: string, view: string, head: ViewHead, files: readonly { path: string; text: string }[]): Promise<NewView>;
  /** A view, each of its files checked; null when there is none. */
  read(account: string, view: string): Promise<StoredView | null>;
  /** The size of a view's record, 0 without one. */
  recordSize(account: string, view: string): Promise<number>;
  /** The store's copy of a file, when it is what its name says. */
  copy(sha256: string): Promise<string | null>;
  accounts(): Promise<string[]>;
  /** Why boards cannot share files on this disk, or null. */
  cannotShare(): Promise<string | null>;
  /** Removes what interrupted writes of the account left; with `share`, gives what it has in common with others one place. */
  tidy(account: string, share: boolean): Promise<{ leftovers: number; shared: number; repaired: string[] }>;
  /** Removes what no view uses any more from one of the store's 256 shelves; safe beside everything else, also from another process. */
  sweep(shelf: number): Promise<{ kept: number; removed: number; removedBytes: number; leftovers: number }>;
}

/** What is recorded with a view's files. */
export interface ViewHead {
  commit: string | undefined;
  uploadedAt: string;
  /** As JSON. */
  problems: string;
}

/** A view that is written whole. */
export interface NewView extends Written {
  files(): { path: string; sha256: string; bytes: number }[];
}

export interface StoredView {
  commit?: string;
  uploadedAt?: string;
  problems?: string;
  /** A file without a text is damaged or gone. */
  files: { path: string; sha256: string; bytes: number; text?: string }[];
  /** What the folder has in the place of a record of its files; they are then not read. */
  unrecorded?: string;
}

/**
 * The files of the sites that workspaces publish (crates/sites), each site in one of an account's two
 * views. What a site is, is JSON; sites.ts has its type. The calls that write in one view of an account
 * come one after another.
 */
export interface NativeSites {
  names(account: string, view: string): Promise<string[]>;
  /** What the site is; null when there is none, or not all of it. */
  index(account: string, view: string, name: string): Promise<string | null>;
  /** Where a file of this version of the site lies. Nothing is there once the site has another version. */
  file(account: string, view: string, name: string, version: string, path: string): string;
  /** Writes a site beside the one in use; nobody sees it before `putInPlace`. */
  write(account: string, view: string, name: string, head: SiteHead, files: readonly { path: string; bytes: Uint8Array }[]): Promise<NewSite>;
  /** Whether there was one. */
  remove(account: string, view: string, name: string): Promise<boolean>;
}

/** What is recorded with a site's files. */
export interface SiteHead {
  commit: string | undefined;
  hash: string;
  /** As JSON. */
  manifest: string;
  uploadedAt: string;
}

/** A site that is written whole. */
export interface NewSite extends Written {
  index(): string;
}

/**
 * The last states of the boards that live on the hub (crates/history). What is JSON has its type in
 * hub-history.ts. The calls that write for one account come one after another.
 */
export interface NativeHistory {
  /** The states that are kept, newest first, as JSON. */
  states(account: string): Promise<string>;
  /** The text of a file of a state, when it is what its SHA-256 says. */
  text(account: string, sha256: string): Promise<string | null>;
  /** Adds the newest state; the oldest one beyond the twentieth goes. */
  record(account: string, head: { id: string; at: string; message: string; author: string }, files: readonly { path: string; text: string }[]): Promise<void>;
  /** The oldest states go until the history takes at most `most` bytes; the newest stays. */
  trim(account: string, most: number): Promise<void>;
  size(account: string): Promise<number>;
  clear(account: string): Promise<void>;
  /** The tiles the board took, as JSON. */
  taken(account: string): Promise<string>;
  noteTaken(account: string, name: string, entry: string, html: string, manifest: string): Promise<void>;
}

/** A zip archive that is made in parts and sent while it is made (crates/zip). */
export interface NativeArchive {
  /** The next bytes of the archive, with these files. The files' bytes may not change meanwhile. */
  part(files: readonly ArchiveFile[]): Promise<Uint8Array>;
  /** The last bytes. */
  end(): Uint8Array;
}

export interface ArchiveFile {
  path: string;
  bytes: Uint8Array;
  /** Whether it may be run. */
  executable: boolean;
}

export interface PreparedText {
  /** As the model gets it. */
  text: string;
  /** SHA-256 of the text and the preparation's version. */
  hash: string;
}

/** The vectors of things that can be found by meaning; one may have several. */
export interface NativeVectors {
  /** Adds a vector as the database holds it; false for what is not one. */
  add(name: string, stored: Uint8Array): boolean;
}

export interface NativeFound {
  name: string;
  score: number;
}

function load(): Native {
  try {
    return createRequire(import.meta.url)('../native/tilee.node') as Native;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw error;
    throw new Error('hub/native/tilee.node is missing, the parts of the hub written in Rust: `pnpm native` builds it (docs/rust.md)', { cause: error });
  }
}

export const native: Native = load();
