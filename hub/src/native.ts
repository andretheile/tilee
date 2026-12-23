// The hub's parts written in Rust (crates/node), as TypeScript sees them: the one place that loads
// them, and what each part offers. The file is hub/native/tilee.node, beside src/ and dist/ alike;
// `pnpm native` builds it, and so do `pnpm dev`, `pnpm build` and every command that runs tests of the hub.

import { createRequire } from 'node:module';

/** What the tiles hold (crates/storage). Questions, options and what is said are JSON; store.ts has their types. */
export interface NativeTiles {
  /** `now` in milliseconds; `contents`: those of a tile that the question brings or the answer holds. */
  ask(account: string, stands: boolean, now: number, question: string, contents?: string): Promise<{ said: string; contents?: string }>;
  sweep(now: number): Promise<string>;
  forgetPerson(person: { id: string; handle: string }, accounts: string[], everywhere: boolean, now: number): Promise<string>;
  close(): Promise<void>;
}

/** Everything the addon offers, part by part. */
export interface Native {
  Tiles: new (dataDir: string, options: string) => NativeTiles;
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
