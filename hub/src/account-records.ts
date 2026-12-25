// The small things of an account, such as its routines, its tile chats and the files that wait for its
// workspace. They are in the account's file (account-files.ts) and, while the account is in use, all in the
// hub's memory: `of` reads them, and is all that waits. What it gives is looked at and changed at once, so a
// check and the change it allows are one step, with nothing of another request between them.
//
// What one step changes is written in one transaction right after it, and `saved` says when that is done:
// whoever tells a person that something is kept waits for it. A change that cannot be written is taken back,
// as the records are then read again.
//
// Another process may write them too (`hub admin import-account`). Every version of an account's records has
// a number drawn at random: `of` reads them again when the file has another version than the memory, and the
// file takes no change that was made from another version than its own.
//
// Each kind of record is defined beside the code that has its rules (`Kind`), which takes an account's records
// where it needs them, never the account's id alone.

import { randomInt } from 'node:crypto';
import type { AccountFiles } from './account-files.ts';

/** A kind of record: its name in the file, what a record's id is, and when it is to be looked at (AccountRecords.due), null for not before it changes. */
export interface Kind<T> {
  readonly name: string;
  id(record: T): string;
  due?(record: T): string | null;
}

/** A record that is to be looked at, and when. */
export interface DueRecord {
  account: string;
  id: string;
  at: string;
}

/** The records of this many accounts stay in memory, those that were asked for last. */
const ACCOUNTS_IN_MEMORY = 1000;

interface Read {
  version: number;
  /** Kind, id and record of each. */
  records: [string, string, unknown][];
}

interface Change {
  kind: string;
  id: string;
  due?: string | null;
  /** Left out for one that goes. */
  record?: unknown;
}

const newVersion = (): number => randomInt(2 ** 48 - 1);

/** An account's records, as they are in memory. */
export class Records {
  readonly account: string;
  readonly #files: AccountFiles;
  /** By kind, then by id, in the order they were made. */
  #kinds = new Map<string, Map<string, unknown>>();
  #version = newVersion();
  /** What this step changed. */
  #changes: Change[] = [];
  readonly #saving = new Set<Promise<unknown>>();
  readonly #log: (line: string) => void;

  constructor(files: AccountFiles, account: string, log: (line: string) => void) {
    this.#files = files;
    this.account = account;
    this.#log = log;
  }

  all<T>(kind: Kind<T>): readonly T[] {
    return [...(this.#kinds.get(kind.name)?.values() ?? [])] as T[];
  }

  get<T>(kind: Kind<T>, id: string): T | undefined {
    return this.#kinds.get(kind.name)?.get(id) as T | undefined;
  }

  /** Adds the record, or puts it in the place of the one with its id. It is not to be changed after that: a changed one is put as a new object. */
  put<T>(kind: Kind<T>, record: T): void {
    const id = kind.id(record);
    let records = this.#kinds.get(kind.name);
    if (!records) this.#kinds.set(kind.name, (records = new Map()));
    records.set(id, record);
    this.#change({ kind: kind.name, id, due: kind.due?.(record) ?? null, record });
  }

  /** Whether there was one. */
  delete<T>(kind: Kind<T>, id: string): boolean {
    const gone = this.#kinds.get(kind.name)?.delete(id) ?? false;
    if (gone) this.#change({ kind: kind.name, id });
    return gone;
  }

  /** Resolves once all that was changed so far is in the account's file, and fails when some of it could not be written. */
  async saved(): Promise<void> {
    this.#save();
    await Promise.all(this.#saving);
  }

  #change(change: Change): void {
    if (this.#changes.length === 0) queueMicrotask(() => this.#save());
    this.#changes.push(change);
  }

  #save(): void {
    if (this.#changes.length === 0) return;
    const [from, to, changes] = [this.#version, newVersion(), this.#changes];
    this.#version = to;
    this.#changes = [];
    const saving = this.#files.ask(this.account, { records: { change: { from, to, changes } } });
    this.#saving.add(saving);
    void saving
      .catch((error: Error) => {
        this.#log(`records of @${this.account}: a change was not kept: ${error.message}`);
        // Neither this change nor what was made on top of it is in the file.
        this.#version = newVersion();
        return this.read();
      })
      .catch(() => {})
      .finally(() => this.#saving.delete(saving));
  }

  /** Reads them from the file, unless they are in memory as they are there; `going`: also those of an account that is being deleted. */
  async read(going = false): Promise<void> {
    let version: number;
    let said: Read | null;
    do {
      this.#save();
      version = this.#version;
      ({ said } = await this.#files.ask<Read | null>(this.account, { records: { read: { version } } }, undefined, going || undefined));
      if (!said) return;
      // Again when they were changed meanwhile, which the file did not take, or read for somebody else.
    } while (this.#version !== version);
    this.#kinds = new Map();
    for (const [kind, id, record] of said.records) {
      const records = this.#kinds.get(kind);
      if (records) records.set(id, record);
      else this.#kinds.set(kind, new Map([[id, record]]));
    }
    this.#version = said.version;
  }
}

/** The records of every account, as the hub asks for them. */
export class AccountRecords {
  readonly #files: AccountFiles;
  readonly #log: (line: string) => void;
  /** Those that somebody has: an account's records are in memory once, as two that differ would both be written. */
  readonly #held = new Map<string, WeakRef<Records>>();
  /** Those that stay though nobody has them just now, the one asked for last at the end. */
  readonly #recent = new Map<string, Records>();
  readonly #dropped = new FinalizationRegistry<string>((account) => {
    if (!this.#held.get(account)?.deref()) this.#held.delete(account);
  });

  constructor(files: AccountFiles, log: (line: string) => void = () => {}) {
    this.#files = files;
    this.#log = log;
  }

  /** The account's records, as they are in its file now; none for an account that is deleted. */
  async of(account: string): Promise<Records> {
    let records = this.#held.get(account)?.deref();
    if (!records) {
      records = new Records(this.#files, account, this.#log);
      this.#held.set(account, new WeakRef(records));
      this.#dropped.register(records, account);
    }
    this.#recent.delete(account);
    this.#recent.set(account, records);
    for (const oldest of this.#recent.keys()) {
      if (this.#recent.size <= ACCOUNTS_IN_MEMORY) break;
      this.#recent.delete(oldest);
    }
    await records.read();
    return records;
  }

  /** The last records of an account that is being deleted, to be read by the deletion: for everybody else it has none any more. */
  async last(account: string): Promise<Records> {
    const records = new Records(this.#files, account, this.#log);
    await records.read(true);
    return records;
  }

  /** The records of one kind that are to be looked at by `until` (Kind.due), of all accounts or of `only` one; the one that waits longest first. */
  async due<T>(kind: Kind<T>, until: number, only?: string): Promise<DueRecord[]> {
    if (only === undefined) return this.#files.due(kind.name, until);
    return (await this.of(only))
      .all(kind)
      .flatMap((record) => {
        const at = kind.due?.(record) ?? null;
        return at !== null && Date.parse(at) <= until ? [{ account: only, id: kind.id(record), at }] : [];
      })
      .sort((a, b) => a.at.localeCompare(b.at));
  }

  /** A deleted account's records leave the memory. */
  forget(account: string): void {
    this.#held.delete(account);
    this.#recent.delete(account);
  }
}
