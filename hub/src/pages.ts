// Page settings and the hosts an account allows embeds from, kept in hub.sqlite next to the accounts and
// asked for in Rust (crates/storage/src/directory/pages.rs). Every method takes the account it is about
// from the session (or from the page's own handle, for what visitors may read), never from a request body.

import type { PageSettings } from './shared/types.ts';
import type { Database } from './sqlite-db.ts';

export const PAGE_ABOUT_MAX = 160;

export { EMBED_HOST_PATTERN, EMBED_HOSTS_MAX, embedHost } from './shared/types.ts';

interface ListedPage {
  handle: string;
  name: string;
  about: string;
  kind: 'person' | 'page';
}

export class PageStore {
  readonly #db: Database;
  readonly #now: () => number;

  constructor(db: Database, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  #ask<T>(question: object | 'listed'): T {
    return this.#db.ask<T>({ pages: question }, this.#now());
  }

  /** The account's page settings; every account that chose nothing has its page off. */
  settings(user: string): PageSettings {
    return this.#ask({ page: { account: user } });
  }

  /**
   * Whether `user` has a page that is on, on a server that has pages. The page of a suspended account,
   * and its public sites, are as if they did not exist. A reserved handle never has one, because its
   * address belongs to the shell.
   */
  isOn(user: string): boolean {
    return this.#ask({ isShown: { account: user } });
  }

  /** Replaces the settings. Returns the settings before. */
  set(user: string, { enabled, about, indexing, background, listed }: PageSettings): PageSettings {
    return this.#ask({ setPage: { account: user, page: { enabled, about, indexing, background, listed } } });
  }

  /** Pages that are on and chose to be listed, for `/explore`. */
  listed(): ListedPage[] {
    return this.#ask('listed');
  }

  // --- embed hosts ------------------------------------------------------------

  embedHosts(user: string): string[] {
    return this.#ask({ hosts: { account: user } });
  }

  allowsHost(user: string, host: string): boolean {
    return this.#ask({ allowsHost: { account: user, host } });
  }

  /** Those of `users` who allow at least one host; nobody but its owner sees an embed of any of the others. */
  allowingHosts(users: readonly string[]): ReadonlySet<string> {
    return new Set(this.#ask<string[]>({ allowAnyHost: { accounts: users } }));
  }

  /** Replaces the list; the caller has checked each host and the count. */
  setEmbedHosts(user: string, hosts: readonly string[]): void {
    this.#ask({ setHosts: { account: user, hosts } });
  }
}
