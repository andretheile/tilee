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

/** Everything the addon offers, part by part. */
export interface Native {
  /** Until it is closed, a store keeps the process from ending. */
  Store: new (dataDir: string, options: string, answered: Answered) => NativeStore;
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
