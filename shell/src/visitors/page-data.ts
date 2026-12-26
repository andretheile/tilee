// The data of the tiles on somebody's page, as the visitor who looks may read it.

import type { DataEntry, DataSource } from '../tile/index.ts';
import { hubGet } from '../reach.ts';
import type { TileHolds } from '../server/index.ts';
import { askQuery, type QueryAnswer, type QueryParam } from '../request.ts';

export class PageData implements DataSource {
  readonly #base: string;
  readonly #queries: string;
  readonly #query: string;
  readonly #entries = new Map<string, DataEntry>();
  readonly #inflight = new Map<string, Promise<DataEntry>>();
  readonly #listeners = new Map<string, Set<(entry: DataEntry) => void>>();

  constructor(handle: string, query: string) {
    this.#base = `/api/pages/${encodeURIComponent(handle)}/data/`;
    this.#queries = `/api/pages/${encodeURIComponent(handle)}/queries/`;
    this.#query = query;
  }

  /** A widget's named query on the page, checked for this visitor like its data. */
  query(name: string, query: string, params: QueryParam[]): Promise<QueryAnswer> {
    return askQuery(`${this.#queries}${encodeURIComponent(name)}/${encodeURIComponent(query)}${this.#query}`, params);
  }

  ensureData(name: string): Promise<DataEntry> {
    const known = this.#entries.get(name);
    if (known) return Promise.resolve(known);
    return this.#read(name);
  }

  /** Reads a widget's data, or joins the read that is on its way. */
  #read(name: string): Promise<DataEntry> {
    let request = this.#inflight.get(name);
    if (!request) {
      request = (async () => {
        try {
          const res = await hubGet(`${this.#base}${encodeURIComponent(name)}${this.#query}`, { headers: { Accept: 'application/json' } });
          if (res.ok) this.apply(name, (await res.json()) as TileHolds);
        } catch {
          // The widget starts with null and catches up with the stream.
        }
        return this.#entries.get(name) ?? { data: null, updatedAt: null };
      })().finally(() => this.#inflight.delete(name));
      this.#inflight.set(name, request);
    }
    return request;
  }

  subscribeData(name: string, listener: (entry: DataEntry) => void): () => void {
    let set = this.#listeners.get(name);
    if (!set) {
      set = new Set();
      this.#listeners.set(name, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }

  apply(name: string, entry: DataEntry): void {
    const current = this.#entries.get(name);
    if (current && (entry.updatedAt === null || (current.updatedAt !== null && Date.parse(entry.updatedAt) <= Date.parse(current.updatedAt)))) return;
    this.#entries.set(name, entry);
    for (const listener of [...(this.#listeners.get(name) ?? [])]) listener(entry);
  }

  /**
   * Asks again for everything it knows or is reading, once the stream is up: what changed before it
   * was (the first time, or while it was down; the hub closes a stream that fell behind) was not
   * heard. A read on its way may have begun before the stream, so another one follows it.
   */
  reload(): void {
    for (const name of new Set([...this.#entries.keys(), ...this.#inflight.keys()])) {
      const running = this.#inflight.get(name);
      if (running) void running.then(() => this.#read(name));
      else void this.#read(name);
    }
  }
}
