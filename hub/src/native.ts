// The hub's parts written in Rust (crates/node), as TypeScript sees them: the one place that loads
// them, and what each part offers. The file is hub/native/tilee.node, beside src/ and dist/ alike;
// `pnpm native` builds it, and so do `pnpm dev`, `pnpm build` and `pnpm test`.

import { createRequire } from 'node:module';

/** Everything the addon offers, part by part. */
export interface Native {
  Views: new (dataDir: string) => Views;
  /** What a view takes on the disk with its record, before it is written. */
  viewSize(head: ViewHead, files: readonly { path: string; bytes: number }[]): number;
}

/**
 * The files of every board on the disk (crates/views): an account's two views, `draft` and `published`,
 * and one copy of what boards have in common. The calls for one account come one after another.
 */
export interface Views {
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
export interface NewView {
  files(): { path: string; sha256: string; bytes: number }[];
  /** Swaps it in before it returns; the promise ends once the view it replaced is removed. */
  putInPlace(): Promise<void>;
  /** Removes it. */
  discard(): Promise<void>;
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

function load(): Native {
  try {
    return createRequire(import.meta.url)('../native/tilee.node') as Native;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw error;
    throw new Error('hub/native/tilee.node is missing, the parts of the hub written in Rust: `pnpm native` builds it (docs/rust.md)', { cause: error });
  }
}

export const native: Native = load();
