// Whether an account's folders may be written. A write into them after the deletion's disk step
// would bring back a folder of somebody whose account is gone. Every store
// that writes into an account's folders (users/<id>/, uploads/<id>/, publish/<id>/) asks here,
// right before it makes a folder and right before the last rename that puts a file in place,
// whether the account still stands: its row is there and it is not being deleted.
//
// The hub registers its check for its data folder in server mode (hub.ts); a data folder without one
// (a local hub, the admin CLI's own stores) answers yes. Keyed by the data folder, so that hubs of
// different data folders in one process (the tests) do not meet.

import fs from 'node:fs';
import path from 'node:path';
import type { Written } from './native.ts';

const checks = new Map<string, Set<(user: string) => boolean>>();

/** Registers `stands` for `dataDir` (several hubs of one data folder in one process: each); returns how to take it away again. */
export function registerAccountCheck(dataDir: string, stands: (user: string) => boolean): () => void {
  const key = path.resolve(dataDir);
  const set = checks.get(key) ?? new Set();
  set.add(stands);
  checks.set(key, set);
  return () => {
    set.delete(stands);
    if (set.size === 0 && checks.get(key) === set) checks.delete(key);
  };
}

/** Whether the account's folders may be written. A check that throws (the database closed under a hub that ends) says no. */
export function accountStands(dataDir: string, user: string): boolean {
  const set = checks.get(path.resolve(dataDir));
  if (!set) return true;
  for (const stands of set) {
    try {
      if (!stands(user)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** What a store throws instead of writing for an account that does not stand. */
export class AccountGone extends Error {
  constructor(user: string) {
    super(`the account ${user} is deleted or being deleted: nothing is written for it`);
    this.name = 'AccountGone';
  }
}

export function assertAccountStands(dataDir: string, user: string): void {
  if (!accountStands(dataDir, user)) throw new AccountGone(user);
}

/**
 * Puts what was written for an account in its place. The account is asked for again in the very step
 * that swaps, so that nothing of a deleted one comes back; `before` runs right before it, when all is on
 * the disk and nothing is seen yet. When either says no, what was written is removed and nothing changed.
 */
export async function putInPlace(dataDir: string, user: string, written: Written, log: (line: string) => void, before?: () => void): Promise<void> {
  let replacedGone: Promise<void>;
  try {
    before?.();
    if (!accountStands(dataDir, user)) {
      await fs.promises.rm(path.join(dataDir, 'users', user), { recursive: true, force: true });
      throw new AccountGone(user);
    }
    replacedGone = written.putInPlace();
  } catch (error) {
    await written.discard();
    throw error;
  }
  // The new one stands whether or not the old one can be removed; that is tried again later.
  await replacedGone.catch((error: Error) => log(`account.replaced-left @${user}: ${error.message}`));
}
