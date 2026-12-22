// What the assistants know, as the tile that shows it reads it (components/Memory.tsx): every
// assistant's pages, asked of the workspace. The tile on the board and the opened one show the same, so
// it is read once for both and kept beside the client, never in the browser's storage, and only while
// one of them is in the page: with the last of them it is gone.
//
// It is read again when an assistant's run has ended or the person changed a note (`notesStamp`), and
// then only for a tile the person can see.

import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { NotesOutline } from '@tilee/hub/shared';
import { errorSentence, type BoardClient } from './client.ts';
import { atRest, byWeight, knownPages, lineOf, type KnownPage, type Pages, type SetKey } from './memory-map.ts';

export interface Known {
  /** Each assistant's notes, the board's first; null until they were read once. */
  outlines: ReadonlyMap<SetKey, NotesOutline> | null;
  pages: Pages;
  /** The newest note that may stand on the board, and the page it is on. */
  line: { page: string; text: string } | null;
  error: string | null;
}

const NOTHING: Known = { outlines: null, pages: new Map(), line: null, error: null };
/** Assistants asked at the same time, and at most how many. */
const AT_ONCE = 3;
const SETS_MOST = 40;
/** Pages looked through for a note that may stand on the board. */
const LINE_PAGES = 3;

class MemoryNotes {
  readonly #client: BoardClient;
  readonly #listeners = new Set<() => void>();
  #known: Known = NOTHING;
  /** What was read last: the stamp it was read at, and whether with the board's line. */
  #read: { stamp: number; line: boolean } | null = null;
  #reading = false;
  #asked: { stamp: number; line: boolean } | null = null;

  constructor(client: BoardClient) {
    this.#client = client;
  }

  readonly get = (): Known => this.#known;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
      if (this.#listeners.size > 0) return;
      // An opened tile that closes and the one on the board change places within one step of the page.
      queueMicrotask(() => {
        if (this.#listeners.size > 0) return;
        this.#known = NOTHING;
        this.#read = null;
        this.#asked = null;
      });
    };
  };

  #set(known: Partial<Known>): void {
    if (this.#listeners.size === 0) return;
    this.#known = { ...this.#known, ...known };
    for (const listener of [...this.#listeners]) listener();
  }

  /** Reads what stands at `stamp`, unless that is here already; `line`: with the note for the board. */
  want(stamp: number, line: boolean): void {
    if (this.#read && this.#read.stamp === stamp && (this.#read.line || !line) && this.#known.error === null) return;
    this.#asked = { stamp, line: line || (this.#asked?.line ?? false) };
    if (!this.#reading) void this.#run();
  }

  async #run(): Promise<void> {
    this.#reading = true;
    try {
      while (this.#asked && this.#listeners.size > 0) {
        const asked = this.#asked;
        this.#asked = null;
        try {
          const outlines = await this.#outlines();
          const pages = knownPages(outlines);
          const line = asked.line ? await this.#line(pages) : this.#known.line;
          this.#read = asked;
          this.#set({ outlines, pages, line, error: null });
        } catch (failure) {
          this.#read = asked;
          this.#set({ error: errorSentence(failure) });
        }
      }
    } finally {
      this.#reading = false;
    }
  }

  async #outlines(): Promise<Map<SetKey, NotesOutline>> {
    const own = await this.#client.loadNotes(null);
    const outlines = new Map<SetKey, NotesOutline>([[null, own]]);
    const sets = (own.sets ?? []).filter((set) => set.files > 0).map((set) => set.key).slice(0, SETS_MOST);
    for (const key of sets) outlines.set(key, { entries: [], left: [], more: 0, sets: null });
    const next = sets.values();
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        for (const key of next) outlines.set(key, await this.#client.loadNotes(key));
      }),
    );
    return outlines;
  }

  async #line(pages: Pages): Promise<Known['line']> {
    const newest = [...atRest(pages, new Date().toISOString().slice(0, 10)).pages.values()].filter((page) => page.facts > page.others);
    newest.sort((a, b) => ((b.newest ?? '') < (a.newest ?? '') ? -1 : (b.newest ?? '') > (a.newest ?? '') ? 1 : byWeight(a, b)));
    for (const page of newest.slice(0, LINE_PAGES)) {
      const shown = (await this.#client.loadNotePage(page.set, page.path)).page;
      const text = shown && lineOf(shown);
      if (text) return { page: page.key, text };
    }
    return null;
  }
}

const kept = new WeakMap<BoardClient, MemoryNotes>();

/**
 * What the assistants know, read while `active` (in view, with the workspace there to answer), again
 * whenever it may have changed. `line`: with the note that stands on the board. `again` tries once more.
 */
export function useKnown(client: BoardClient, { active, line }: { active: boolean; line: boolean }): Known & { again: () => void } {
  let notes = kept.get(client);
  if (!notes) kept.set(client, (notes = new MemoryNotes(client)));
  const store = notes;
  const known = useSyncExternalStore(store.subscribe, store.get);
  const stamp = useSyncExternalStore(client.subscribe, () => client.getState().notesStamp);
  useEffect(() => {
    if (active) store.want(stamp, line);
  }, [store, active, stamp, line]);
  const again = useCallback(() => store.want(client.getState().notesStamp, line), [store, client, line]);
  return { ...known, again };
}

/** The pages of one assistant, or of all of them. */
export function pagesOf(pages: Pages, set: SetKey | undefined): Pages {
  if (set === undefined) return pages;
  const own = new Map<string, KnownPage>();
  for (const page of pages.values()) if (page.set === set) own.set(page.key, page);
  return own;
}
