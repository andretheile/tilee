// What the assistants know, as the tile that shows it reads it (components/Memory.tsx): every
// assistant's pages, asked of the workspace. The tile on the board and the opened one show the same, so
// it is read once for both and kept beside the client, never in the browser's storage, and only while
// one of them is in the page: with the last of them it is gone.
//
// The hub answers only so many questions a minute, and a person who tidies up changes one note after the
// other. So what the client says of a change (`notesNews`) decides what is read again: the set that was
// changed and no other, once for both tiles, and only for one that the person can see.
//
// The hook the tile uses is in memory-notes.ts; this knows nothing of the page, so that the hub's tests
// can ask it.

import type { NotePageResponse, NotePageShown, NotesOutline } from '@tilee/hub/shared';
import { atRest, byWeight, knownPages, lineOf, pageKey, type Pages, type SetKey } from './memory-map.ts';

/** What may have changed the assistants' notes. */
export type NotesNews =
  /** Any page of these notes: a tile's or a folder's by its key, the board's for null, anybody's for undefined. */
  | { set: string | null | undefined; page?: undefined }
  /** One page, by the person, and what it is now. */
  | { set: string | null; page: { path: string; now: NotePageResponse } };

/** What this needs of the client. */
export interface NotesClient {
  getState(): { notesNews: NotesNews | null };
  subscribe(listener: () => void): () => void;
  loadNotes(set: SetKey): Promise<NotesOutline>;
  loadNotePage(set: SetKey, path: string): Promise<NotePageResponse>;
}

export interface Known {
  /** Each assistant's notes, the board's first; null until they were read once. */
  outlines: ReadonlyMap<SetKey, NotesOutline> | null;
  pages: Pages;
  /** The newest note that may stand on the board, and the page it is on. */
  line: { page: string; text: string } | null;
  error: string | null;
}

const NOTHING: Known = { outlines: null, pages: new Map(), line: null, error: null };
const EMPTY: NotesOutline = { entries: [], left: [], more: 0, sets: null };
/** Assistants asked at the same time, and at most how many. */
const AT_ONCE = 3;
const SETS_MOST = 40;
/** Pages looked through for a note that may stand on the board. */
const LINE_PAGES = 3;

export class MemoryNotes {
  readonly #client: NotesClient;
  readonly #sentence: (failure: unknown) => string;
  readonly #listeners = new Set<() => void>();
  #known: Known = NOTHING;
  /** What was read of each set last, the board's first. The tiles get it once nothing of it is stale. */
  #outlines: ReadonlyMap<SetKey, NotesOutline> = new Map();
  /** The sets that may be others by now; `undefined` is every one, and which there are. */
  #stale = new Set<SetKey | undefined>([undefined]);
  /** The pages that were read to choose the board's line, by their keys, while they are the same. */
  readonly #read = new Map<string, NotePageShown | null>();
  /** Whether a tile wants the line, and the pages it was chosen from. */
  #line = false;
  #chosenFrom: Pages | null = null;
  #reading = false;
  #news: NotesNews | null = null;
  #leave: (() => void) | null = null;
  /**
   * Another one from each time the last tile leaves. An answer to a question from before is dropped:
   * nobody heard what the person changed since, and a note they deleted could stand on the board again.
   */
  #stay = {};

  /** `sentence`: what the page says of a failure. */
  constructor(client: NotesClient, sentence: (failure: unknown) => string) {
    this.#client = client;
    this.#sentence = sentence;
  }

  readonly get = (): Known => this.#known;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    if (!this.#leave) {
      this.#news = this.#client.getState().notesNews;
      this.#leave = this.#client.subscribe(this.#hear);
    }
    return () => {
      this.#listeners.delete(listener);
      if (this.#listeners.size > 0) return;
      // An opened tile that closes and the one on the board change places within one step of the page.
      queueMicrotask(() => {
        if (this.#listeners.size > 0) return;
        this.#leave?.();
        this.#leave = null;
        this.#stay = {};
        this.#reading = false;
        this.#known = NOTHING;
        this.#outlines = new Map();
        this.#stale = new Set([undefined]);
        this.#read.clear();
        this.#line = false;
        this.#chosenFrom = null;
      });
    };
  };

  #set(known: Partial<Known>): void {
    if (this.#listeners.size === 0) return;
    this.#known = { ...this.#known, ...known };
    for (const listener of [...this.#listeners]) listener();
  }

  /** Something may have changed: what is stale by it is read when a tile asks (`want`). */
  readonly #hear = (): void => {
    const news = this.#client.getState().notesNews;
    if (!news || news === this.#news) return;
    this.#news = news;
    this.#stale.add(news.set);
    if (news.page) this.#read.set(pageKey(news.set, news.page.path), news.page.now.page);
    else for (const key of this.#read.keys()) if (news.set === undefined || key.startsWith(pageKey(news.set, ''))) this.#read.delete(key);
  };

  /** Reads what is stale; `line`: and chooses the note for the board. */
  want(line: boolean): void {
    this.#line ||= line;
    if (!this.#reading) void this.#run();
  }

  #due(): boolean {
    return this.#stale.size > 0 || this.#known.outlines !== this.#outlines || (this.#line && this.#chosenFrom !== this.#known.pages);
  }

  async #run(): Promise<void> {
    const stay = this.#stay;
    this.#reading = true;
    try {
      while (stay === this.#stay && this.#due()) await this.#readOnce();
    } catch (failure) {
      if (stay === this.#stay) this.#set({ error: this.#sentence(failure) });
    }
    if (stay === this.#stay) this.#reading = false;
  }

  async #readOnce(): Promise<void> {
    const stay = this.#stay;
    await this.#readStale();
    if (stay !== this.#stay) return;
    const outlines = this.#outlines;
    const pages = this.#known.outlines === outlines ? this.#known.pages : knownPages(outlines);
    const line = this.#line ? await this.#choose(pages) : null;
    // Another change meanwhile: shown now, a page that was just deleted would be back for a moment.
    if (stay !== this.#stay || this.#stale.size > 0 || outlines !== this.#outlines) return;
    if (this.#line) this.#chosenFrom = pages;
    this.#set({ outlines, pages, line, error: null });
  }

  async #readStale(): Promise<void> {
    const stay = this.#stay;
    if (this.#stale.delete(undefined)) {
      await this.#list(null).catch((failure: unknown) => {
        if (stay === this.#stay) this.#stale.add(undefined);
        throw failure;
      });
      if (stay !== this.#stay) return;
      const own = this.#outlines.get(null)!;
      const sets = (own.sets ?? []).filter((set) => set.files > 0).map((set) => set.key).slice(0, SETS_MOST);
      this.#outlines = new Map<SetKey, NotesOutline>([[null, own], ...sets.map((key): [SetKey, NotesOutline] => [key, this.#outlines.get(key) ?? EMPTY])]);
      for (const key of sets) this.#stale.add(key);
    }
    const next = [...this.#stale].filter((set) => set !== undefined).values();
    const ended = await Promise.allSettled(
      Array.from({ length: AT_ONCE }, async () => {
        for (const set of next) if (stay === this.#stay) await this.#list(set);
      }),
    );
    for (const one of ended) if (one.status === 'rejected') throw one.reason;
  }

  /** Reads one set. It is stale again when that fails, so that the next try reads what is missing and no more. */
  async #list(set: SetKey): Promise<void> {
    const stay = this.#stay;
    this.#stale.delete(set);
    try {
      const outline = await this.#client.loadNotes(set);
      if (stay === this.#stay) this.#outlines = new Map(this.#outlines).set(set, outline);
    } catch (failure) {
      if (stay === this.#stay) this.#stale.add(set);
      throw failure;
    }
  }

  /** The newest note that may stand on the board. */
  async #choose(pages: Pages): Promise<Known['line']> {
    const newest = [...atRest(pages, new Date().toISOString().slice(0, 10)).pages.values()].filter((page) => page.facts > page.others);
    newest.sort((a, b) => ((b.newest ?? '') < (a.newest ?? '') ? -1 : (b.newest ?? '') > (a.newest ?? '') ? 1 : byWeight(a, b)));
    for (const page of newest.slice(0, LINE_PAGES)) {
      let shown = this.#read.get(page.key);
      if (shown === undefined) {
        const [stay, news] = [this.#stay, this.#news];
        shown = (await this.#client.loadNotePage(page.set, page.path)).page;
        // It may be from before a change: chosen again, once that was read.
        if (stay !== this.#stay || news !== this.#news) return null;
        this.#read.set(page.key, shown);
      }
      const text = shown && lineOf(shown);
      if (text) return { page: page.key, text };
    }
    return null;
  }
}
