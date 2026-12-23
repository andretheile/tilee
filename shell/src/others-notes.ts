// What others show the person of their notes, for every part of the page that shows it: the window with
// somebody's pages, the page "Shared with me" and the tile Memory. Read once for all of them and kept
// beside the client, never in the browser's storage, and only while one of them is in the page. Read
// again whenever the hub says that it changed (the event `shown-notes`), so that what is no longer shown
// is gone from here as well.

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { AccountUser, NotesFromOthersResponse, ShownAnswer, ShownNotePage } from '@tilee/hub/shared';
import { errorSentence, type BoardClient } from './client.ts';

export interface FromOthers {
  /** Null until it was read once. */
  now: NotesFromOthersResponse | null;
  error: string | null;
}

const NOTHING: FromOthers = { now: null, error: null };

class OthersNotes {
  readonly #client: BoardClient;
  readonly #listeners = new Set<() => void>();
  #is: FromOthers = NOTHING;
  /** The `shown-notes` event that was read last. */
  #read: number | null = null;
  #reading = false;
  /** Another one from each time nothing shows it any more: an answer to a question from before is dropped. */
  #stay = {};

  constructor(client: BoardClient) {
    this.#client = client;
  }

  readonly get = (): FromOthers => this.#is;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
      if (this.#listeners.size > 0) return;
      // One window that closes and another that opens change places within one step of the page.
      queueMicrotask(() => {
        if (this.#listeners.size > 0) return;
        this.#stay = {};
        this.#is = NOTHING;
        this.#read = null;
        this.#reading = false;
      });
    };
  };

  #set(is: FromOthers): void {
    this.#is = is;
    for (const listener of [...this.#listeners]) listener();
  }

  /** Reads it when it may be another one than what is here; `again`: in any case. */
  want(again = false): void {
    if (again) this.#read = null;
    if (!this.#reading) void this.#run();
  }

  async #run(): Promise<void> {
    const stay = this.#stay;
    this.#reading = true;
    try {
      for (let stamp = this.#client.getState().shownNotesStamp; stay === this.#stay && this.#read !== stamp; stamp = this.#client.getState().shownNotesStamp) {
        this.#read = stamp;
        const now = await this.#client.loadNotesFromOthers();
        if (stay === this.#stay) this.#set({ now, error: null });
      }
    } catch (failure) {
      if (stay === this.#stay) {
        this.#read = null;
        this.#set({ ...this.#is, error: errorSentence(failure) });
      }
    }
    if (stay === this.#stay) this.#reading = false;
  }

  async answer(owner: string, answer: ShownAnswer): Promise<void> {
    const stay = this.#stay;
    const now = await this.#client.answerShownNotes(owner, answer);
    if (stay === this.#stay) this.#set({ now, error: null });
  }
}

const kept = new WeakMap<BoardClient, OthersNotes>();

/** What others show the person, read while `active`; `again` tries once more, `answer` says what the person says to one of them. */
export function useOthersNotes(client: BoardClient, active = true): FromOthers & { again: () => void; answer: (owner: string, answer: ShownAnswer) => Promise<void> } {
  let notes = kept.get(client);
  if (!notes) kept.set(client, (notes = new OthersNotes(client)));
  const store = notes;
  const is = useSyncExternalStore(store.subscribe, store.get);
  const stamp = useSyncExternalStore(client.subscribe, () => client.getState().shownNotesStamp);
  useEffect(() => {
    if (active) store.want();
  }, [store, active, stamp]);
  const again = useCallback(() => store.want(true), [store]);
  const answer = useCallback((owner: string, said: ShownAnswer) => store.answer(owner, said), [store]);
  return { ...is, again, answer };
}

/** The page of somebody's notes that has this entry, its own id or a note's, among those the person sees; null for every other one. */
export function pageOfOthers(now: Pick<NotesFromOthersResponse, 'from'> | null, far: { owner: string; entry: string } | null): { owner: AccountUser; page: ShownNotePage } | null {
  const theirs = far && now?.from.find(({ owner }) => owner.handle === far.owner);
  const page = theirs?.pages.find(({ id, facts }) => id === far!.entry || facts.some((fact) => fact.id === far!.entry));
  return theirs && page ? { owner: theirs.owner, page } : null;
}
