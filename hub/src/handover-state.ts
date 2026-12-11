// What the hub keeps of a hand-over besides its mark: the published
// uploads that did not hold it (how often, and which files and why), and, once it ended, the files
// the workspace did not take, kept for the person for LEFT_KEPT_MS. Files under
// {DATA_DIR}/users/<user>/: `handover.json` and `handover-left.json`, each written as a new file renamed
// into place. The admin CLI (`end-handover`, another process) writes the second too.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { USER_ID_PATTERN } from './config.ts';
import { isNotFound } from './files.ts';
import { AccountGone, accountStands, assertAccountStands } from './account-stands.ts';

/** A published upload that names the hand-over and does not hold it may be refused this often; the next ends it. */
export const HANDOVER_TRIES = 3;
/** How long the files a workspace did not take are kept for the person. */
export const LEFT_KEPT_MS = 30 * 24 * 60 * 60_000;
const LIST_MAX = 500;

export interface NotHeld {
  path: string;
  /** `missing`: the upload has no such file; `different`: its text is another, also with line endings read alike. */
  why: 'missing' | 'different';
}

interface Tries {
  id: string;
  tries: number;
  notHeld: NotHeld[];
}

export interface LeftFile {
  path: string;
  reason: string;
  text: string;
}

export interface Left {
  /** The hand-over these files were left by. */
  id: string;
  at: string;
  until: string;
  /** `workspace`: it said so; `tries`: its uploads did not hold them; `administrator`: `hub admin end-handover`. */
  by: 'workspace' | 'tries' | 'administrator';
  files: LeftFile[];
}

export class HandoverState {
  readonly #dataDir: string;
  readonly #now: () => number;

  constructor(dataDir: string, now: () => number = Date.now) {
    this.#dataDir = dataDir;
    this.#now = now;
  }

  #file(user: string, name: string): string {
    if (!USER_ID_PATTERN.test(user)) throw new Error(`invalid user id: ${JSON.stringify(user)}`);
    return path.join(this.#dataDir, 'users', user, name);
  }

  async #read<T>(user: string, name: string): Promise<T | null> {
    try {
      const file = this.#file(user, name);
      if (!(await fs.lstat(file)).isFile()) return null;
      return JSON.parse(await fs.readFile(file, 'utf8')) as T;
    } catch {
      return null;
    }
  }

  async #write(user: string, name: string, value: unknown): Promise<void> {
    // Nothing for an account that is deleted or being deleted.
    assertAccountStands(this.#dataDir, user);
    const file = this.#file(user, name);
    const dir = path.dirname(file);
    for (const step of [path.join(this.#dataDir, 'users'), dir]) {
      try {
        if (!(await fs.lstat(step)).isDirectory()) throw new Error(`${step} is not a directory (links are not followed)`);
      } catch (error) {
        if (!isNotFound(error)) throw error;
        await fs.mkdir(step).catch((e: NodeJS.ErrnoException) => {
          if (e.code !== 'EEXIST') throw e;
        });
      }
    }
    const temp = path.join(dir, `.incoming-${randomBytes(8).toString('hex')}`);
    await fs.writeFile(temp, JSON.stringify(value), { flag: 'wx', mode: 0o644 });
    if (!accountStands(this.#dataDir, user)) {
      await fs.rm(path.join(this.#dataDir, 'users', user), { recursive: true, force: true });
      throw new AccountGone(user);
    }
    await fs.rename(temp, file);
  }

  /** The refusals of the hand-over `id` so far (another id's do not count). */
  async tries(user: string, id: string): Promise<Tries | null> {
    const tries = await this.#read<Tries>(user, 'handover.json');
    return tries && tries.id === id && Number.isInteger(tries.tries) ? { id, tries: tries.tries, notHeld: Array.isArray(tries.notHeld) ? tries.notHeld.slice(0, LIST_MAX) : [] } : null;
  }

  /** One more refusal of hand-over `id`, with what was not held; returns how many there were. */
  async refused(user: string, id: string, notHeld: readonly NotHeld[]): Promise<number> {
    const tries = ((await this.tries(user, id))?.tries ?? 0) + 1;
    await this.#write(user, 'handover.json', { id, tries, notHeld: notHeld.slice(0, LIST_MAX) });
    return tries;
  }

  async clearTries(user: string): Promise<void> {
    await fs.rm(this.#file(user, 'handover.json'), { force: true });
  }

  /** Keeps what a workspace did not take for LEFT_KEPT_MS, in place of what an earlier hand-over left. */
  async keepLeft(user: string, left: Omit<Left, 'at' | 'until'>): Promise<Left> {
    const at = this.#now();
    const kept: Left = { ...left, files: left.files.slice(0, LIST_MAX), at: new Date(at).toISOString(), until: new Date(at + LEFT_KEPT_MS).toISOString() };
    await this.#write(user, 'handover-left.json', kept);
    return kept;
  }

  /** What a workspace did not take, while it is kept; once its time is over it is deleted. */
  async left(user: string): Promise<Left | null> {
    const left = await this.#read<Left>(user, 'handover-left.json');
    if (!left || !Array.isArray(left.files) || typeof left.until !== 'string') return null;
    if (Date.parse(left.until) <= this.#now()) {
      await fs.rm(this.#file(user, 'handover-left.json'), { force: true });
      return null;
    }
    return left;
  }
}

/** Two texts with their line endings read alike (CRLF as LF): a repository's git may store either. */
export function sameText(a: string, b: string): boolean {
  return a === b || a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');
}
