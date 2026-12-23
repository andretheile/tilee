// Whether an account's folders may be written. A write into them after the deletion's disk step
// would bring a folder back, and the handle's next owner would be given what was in it. Every store
// that writes into an account's folders (users/<id>/, uploads/<id>/, publish/<id>/) asks here,
// right before it makes a folder and right before the last rename that puts a file in place,
// whether the account still stands: its row is there and it is not being deleted.
//
// The hub registers its check for its data folder in server mode (hub.ts); a data folder without one
// (a local hub, the admin CLI's own stores) answers yes. Keyed by the data folder, so that hubs of
// different data folders in one process (the tests) do not meet.

import { randomBytes } from 'node:crypto';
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

/** The parts of the data folder that hold a folder per account. */
const ACCOUNT_PARTS = ['users', 'uploads', 'publish'] as const;
/**
 * What was in an account's folder before the account was made,
 * moved aside as `<part>/.leftover-<handle>-<stamp>` (the stamp has no "-", so the handle is what stands
 * before the last one). No handle starts with ".", so nothing that lists the parts takes it for an account.
 */
const LEFTOVER_PREFIX = '.leftover-';

/** What `clearLeftoverFolders` throws when a leftover cannot be moved aside: the account is not made. */
export class LeftoverFolderError extends Error {
  constructor(user: string, part: string, code: string) {
    super(`${part}/${user} was there before the account was made and could not be moved aside (${code})`);
    this.name = 'LeftoverFolderError';
  }
}

/**
 * An account that is made never takes over a folder that is there (a write that came after a
 * deletion's last look, a folder a restored backup left). Called in the transaction that makes the
 * account, before its row is written, it only moves what is there aside (one rename each); the
 * removal runs after it, beside the main loop (and a start sweeps what is still there,
 * sweepLeftovers). When one cannot be moved aside, the account is not made: a new account must
 * never take over old files. What was moved aside before it is moved back (the data folder as it
 * was), and one line says which and why. Otherwise a line for each that was moved.
 */
export function clearLeftoverFolders(dataDir: string, user: string, log: (line: string) => void): void {
  const moved: { part: string; dir: string; target: string }[] = [];
  for (const part of ACCOUNT_PARTS) {
    const dir = path.join(dataDir, part, user);
    const target = path.join(dataDir, part, `${LEFTOVER_PREFIX}${user}-${Date.now()}${randomBytes(4).toString('hex')}`);
    try {
      // A part that cannot even be looked at counts as one that cannot be moved aside.
      if (!fs.lstatSync(dir, { throwIfNoEntry: false })) continue;
      fs.renameSync(dir, target);
    } catch (error) {
      for (const done of moved.reverse()) {
        try {
          fs.renameSync(done.target, done.dir);
        } catch {
          // It stays aside; the next start removes it (sweepLeftovers), and no account was made.
        }
      }
      const code = (error as NodeJS.ErrnoException).code ?? (error as Error).name ?? 'Error';
      log(`account.leftover-folder @${user}: ${part}/${user} could not be moved aside (${code}); the account is not made`);
      throw new LeftoverFolderError(user, part, code);
    }
    moved.push({ part, dir, target });
  }
  if (moved.length === 0) return;
  for (const { part } of moved) log(`account.leftover-folder @${user}: ${part}/${user} was there before the account was made; it is moved aside and removed`);
  // After the step that makes the account, which is synchronous: nothing of the removal holds it.
  setImmediate(() => {
    for (const { target } of moved) void removeAside(target, log);
  });
}

async function removeAside(target: string, log: (line: string) => void): Promise<void> {
  try {
    await fs.promises.rm(target, { recursive: true, force: true });
  } catch (error) {
    log(`account.leftover-left ${path.basename(path.dirname(target))}/${path.basename(target)}: ${(error as NodeJS.ErrnoException).code ?? 'Error'}; the next start tries again`);
  }
}

/** The leftovers of `user` moved aside in the data folder, for the deletion of that handle. */
export function leftoversOf(dataDir: string, user: string): string[] {
  const found: string[] = [];
  for (const part of ACCOUNT_PARTS) {
    let names: string[];
    try {
      names = fs.readdirSync(path.join(dataDir, part));
    } catch {
      continue;
    }
    for (const name of names) {
      if (name.startsWith(LEFTOVER_PREFIX) && name.slice(LEFTOVER_PREFIX.length, name.lastIndexOf('-')) === user) found.push(path.join(dataDir, part, name));
    }
  }
  return found;
}

/** At a start: every leftover still there goes, beside the main loop. */
export async function sweepLeftovers(dataDir: string, log: (line: string) => void): Promise<void> {
  for (const part of ACCOUNT_PARTS) {
    let names: string[];
    try {
      names = await fs.promises.readdir(path.join(dataDir, part));
    } catch {
      continue;
    }
    for (const name of names) if (name.startsWith(LEFTOVER_PREFIX)) await removeAside(path.join(dataDir, part, name), log);
  }
}
