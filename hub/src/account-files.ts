// The files every account has its own of, one each: what its tiles hold (store.ts), what was said in its
// chat (chat-store.ts) and its other things (account-records.ts). The store of them is written in Rust (crates/storage), which says what is kept, for
// how long and in what form; here is how it is asked, and what is done with a file as a whole.
//
// Every call answers with a promise. What is asked of one account takes effect in the order it was asked,
// and is answered in that order. So whoever writes checks the right in the same step as the call, with
// nothing awaited between them (data-write.ts); a read asked after a write sees it, whether or not the
// write was awaited; and what the page is told of two changes comes in the order they were made (chat.ts).
//
// An account that is deleted or being deleted gets no file: what is read of it is empty, and what is
// written goes nowhere. Whether it stands is asked in the same step as the question (account-stands.ts).

import { isAccountId } from './account-ids.ts';
import { accountStands } from './account-stands.ts';
import { native, type Answered, type NativeStore } from './native.ts';
import { EARLIER_CONTENTS_DAYS, EARLIER_CONTENTS_PER_TILE, PROPOSED_DAYS } from './shared/types.ts';

/** How many messages of a conversation are kept, and how many of its runs. */
export const MESSAGES_KEPT = 500;
/** An account's data may take this much in all unless DATA_LIMIT_MB says otherwise. */
const DEFAULT_DATA_LIMIT_BYTES = 200 * 1024 * 1024;

/** A data file too large to be written anew (AccountFiles.scrub), with its size in bytes. */
export interface LargeFile {
  account: string;
  bytes: number;
}

interface AccountFilesOptions {
  /** How much an account's data may take in all, in bytes. */
  limitBytes?: number;
  now?: () => number;
  /** What an account's kept answers, earlier contents and proposals may take, in bytes, where tests make it smaller (crates/storage has them). */
  budgets?: { answers?: number; earlier?: number; proposed?: number };
}

/** An answer of the store: what is said, as JSON, and the contents of a tile that come with it. */
interface Answer {
  said: string;
  contents: string | null;
}

/** An account's id, which it has to be: a handle in its place would find nothing and say nothing. */
function known(account: string): string {
  if (!isAccountId(account)) throw new Error(`invalid user id: ${JSON.stringify(account)}`);
  return account;
}

export class AccountFiles {
  readonly #store: NativeStore;
  /** The questions that wait for their answer, by number. */
  readonly #asked = new Map<number, { resolve: (answer: Answer) => void; reject: (error: Error) => void }>();
  #questions = 0;
  #closed: Promise<void> | null = null;
  readonly #dataDir: string;
  /** The data limit of every account, in bytes as rows count them. */
  readonly limitBytes: number;
  readonly #now: () => number;

  constructor(dataDir: string, { limitBytes = DEFAULT_DATA_LIMIT_BYTES, now = Date.now, budgets }: AccountFilesOptions = {}) {
    this.#dataDir = dataDir;
    this.limitBytes = limitBytes;
    this.#now = now;
    this.#store = new native.Store(
      dataDir,
      JSON.stringify({
        dataLimit: limitBytes,
        earlierPerTile: EARLIER_CONTENTS_PER_TILE,
        earlierDays: EARLIER_CONTENTS_DAYS,
        proposedDays: PROPOSED_DAYS,
        messagesPerConversation: MESSAGES_KEPT,
        budgets,
      }),
      this.#answered,
    );
  }

  /** One question to the store: `ask` puts it, with the number it is given. */
  #question(ask: (number: number) => void): Promise<Answer> {
    return new Promise((resolve, reject) => {
      const number = ++this.#questions;
      ask(number);
      this.#asked.set(number, { resolve, reject });
    });
  }

  /** Questions that have no answer yet. */
  get waiting(): number {
    return this.#asked.size;
  }

  readonly #answered: Answered = (number, error, said, contents) => {
    const asked = this.#asked.get(number);
    this.#asked.delete(number);
    if (error === null) asked?.resolve({ said: said ?? 'null', contents });
    else asked?.reject(new Error(error));
  };

  /**
   * Asks the account's file. A tile's contents go beside the question, and come beside the answer, as the
   * text they are. `stands` says whether it is a file of an account that stands (AccountRecords.last asks of one
   * that is being deleted).
   */
  async ask<T>(account: string, question: object | string, contents?: string, stands = accountStands(this.#dataDir, account)): Promise<{ said: T; contents: string | null }> {
    const answer = await this.#question((number) => this.#store.ask(number, known(account), stands, this.#now(), JSON.stringify(question), contents));
    return { said: JSON.parse(answer.said) as T, contents: answer.contents };
  }

  /**
   * The pass over every account's file, also of accounts nobody writes to any more: deletes the earlier
   * contents and the proposed ones that are older than they are kept. Returns how many went, and the
   * accounts whose file holds a copy of a shown note: only the rights say which of them may stay
   * (entry-shares.ts).
   */
  async sweep(): Promise<{ gone: number; showing: string[] }> {
    const { said } = await this.#question((number) => this.#store.sweep(number, this.#now()));
    return JSON.parse(said) as { gone: number; showing: string[] };
  }

  /** The runs that wait or go, each with its message, of every account that has some; the first asked first. */
  async underway<Run, Message>(): Promise<{ account: string; runs: { run: Run; message: Message }[] }[]> {
    const { said } = await this.#question((number) => this.#store.underway(number, this.#now()));
    return JSON.parse(said) as { account: string; runs: { run: Run; message: Message }[] }[];
  }

  /** The records of one kind, of every account, that are to be looked at by `until`; the one that waits longest first. */
  async due(kind: string, until: number): Promise<{ account: string; id: string; at: string }[]> {
    const { said } = await this.#question((number) => this.#store.due(number, kind, until, this.#now()));
    return JSON.parse(said) as { account: string; id: string; at: string }[];
  }

  /**
   * A deleted account's file is closed and deleted. A later call for it would make a new, empty file while
   * the account stands; the deletion removes the account's folder after this, and forgets it again at its
   * last step.
   */
  async forget(account: string): Promise<void> {
    await this.ask(account, 'forget');
  }

  /**
   * For a deleted account: other accounts' files that name `person` as the one who last wrote a tile's
   * data, among its earlier contents, or as the sender of a message, name nobody instead; the rest stays.
   * What an assistant proposed for a tile of `person` goes: it is kept under the tile's address, which has
   * the handle. `accounts` first (those whose tiles the person could write, found before the person's rows
   * went), then, with `everywhere`, every other account's file that exists (a share that ended earlier left
   * the name where the person wrote then). A file it changed is scrubbed, so that its bytes hold the name no
   * more; `held` are those another process held back, which the deletion scrubs again. A file it cannot read
   * makes all of it fail, to be tried again.
   */
  async forgetPerson(person: { id: string; handle: string }, accounts: readonly string[], everywhere: boolean): Promise<{ changed: number; held: string[]; large: LargeFile[] }> {
    const { said } = await this.#question((number) => this.#store.forgetPerson(number, { ...person, id: known(person.id) }, accounts.map(known), everywhere, this.#now()));
    return JSON.parse(said) as { changed: number; held: string[]; large: LargeFile[] };
  }

  /**
   * The account's file written anew without its freed space, and its log emptied. `busy` while another
   * process holds it; `large` for one that is too large, of which only the log is emptied.
   */
  async scrub(account: string): Promise<'done' | 'busy' | { large: number }> {
    return (await this.ask<'done' | 'busy' | { large: number }>(account, 'scrub')).said;
  }

  /** Answers what was asked before, then closes every file. What is asked after that fails. */
  close(): Promise<void> {
    return (this.#closed ??= this.#question((number) => this.#store.close(number)).then(() => {}));
  }
}
