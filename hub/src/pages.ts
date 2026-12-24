// Page settings and the hosts an account allows embeds from,
// kept in hub.sqlite next to the accounts. Every method takes the account it is about from the
// session (or from the page's own handle, for what visitors may read), never from a request body.

import type { DatabaseSync } from 'node:sqlite';
import { notSuspended } from './accounts.ts';
import { isReservedHandle, type PageSettings } from './shared/types.ts';
import { transaction } from './sqlite-db.ts';

export const PAGE_ABOUT_MAX = 160;

export { EMBED_HOST_PATTERN, EMBED_HOSTS_MAX, embedHost } from './shared/types.ts';

const NO_PAGE: PageSettings = { enabled: false, about: '', indexing: false, background: false, listed: false };

interface ListedPage {
  handle: string;
  name: string;
  about: string;
  kind: 'person' | 'page';
}

export class PageStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  readonly #enabled: () => boolean;

  /** `enabled` is the instance's PAGES setting: while it is off, no page is on. */
  constructor(db: DatabaseSync, now: () => number = Date.now, enabled: () => boolean = () => false) {
    this.#db = db;
    this.#now = now;
    this.#enabled = enabled;
  }

  /** Whether this instance has pages at all (PAGES=on). */
  get enabled(): boolean {
    return this.#enabled();
  }

  /** The account's page settings; every account without a row has its page off. */
  settings(user: string): PageSettings {
    const row = this.#db.prepare('SELECT enabled, about, indexing, background, listed FROM pages WHERE user_id = ?').get(user) as
      | { enabled: number; about: string; indexing: number; background: number; listed: number }
      | undefined;
    if (!row) return { ...NO_PAGE };
    return { enabled: row.enabled === 1, about: row.about, indexing: row.indexing === 1, background: row.background === 1, listed: row.listed === 1 };
  }

  /**
   * Whether `user` has a page that is on. A reserved handle (an account older than the rule) never
   * has one, because its address belongs to the shell.
   */
  isOn(user: string): boolean {
    if (!this.#enabled()) return false;
    // A suspended account's page, and its public sites, are as if they did not exist.
    const on = this.#db.prepare(`SELECT u.handle FROM pages p JOIN users u ON u.id = p.user_id WHERE p.user_id = ? AND p.enabled = 1 AND ${notSuspended('u')}`).get(user) as { handle: string } | undefined;
    return on !== undefined && !isReservedHandle(on.handle);
  }

  /** Replaces the settings. Returns the settings before. */
  set(user: string, settings: PageSettings): PageSettings {
    return transaction(this.#db, () => {
      const before = this.settings(user);
      this.#db
        .prepare(
          `INSERT INTO pages (user_id, enabled, about, indexing, background, listed, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (user_id) DO UPDATE SET enabled = excluded.enabled, about = excluded.about, indexing = excluded.indexing,
             background = excluded.background, listed = excluded.listed, updated_at = excluded.updated_at`,
        )
        .run(user, Number(settings.enabled), settings.about, Number(settings.indexing), Number(settings.background), Number(settings.listed), new Date(this.#now()).toISOString());
      return before;
    });
  }

  /** Pages that are on and chose to be listed, for `/explore`. */
  listed(): ListedPage[] {
    if (!this.#enabled()) return [];
    const rows = this.#db
      .prepare(
        `SELECT u.handle, u.name, u.kind, p.about FROM pages p JOIN users u ON u.id = p.user_id
         WHERE p.enabled = 1 AND p.listed = 1 AND ${notSuspended('u')} ORDER BY u.name COLLATE NOCASE, u.handle`,
      )
      .all() as { handle: string; name: string; kind: string; about: string }[];
    return rows
      .filter((r) => !isReservedHandle(r.handle))
      .map((r) => ({ handle: r.handle, name: r.name, about: r.about, kind: r.kind === 'page' ? 'page' : 'person' }));
  }

  // --- embed hosts ------------------------------------------------------------

  embedHosts(user: string): string[] {
    const rows = this.#db.prepare('SELECT host FROM embed_hosts WHERE user_id = ? ORDER BY added_at, host').all(user) as { host: string }[];
    return rows.map((r) => r.host);
  }

  allowsHost(user: string, host: string): boolean {
    return Boolean(this.#db.prepare('SELECT 1 FROM embed_hosts WHERE user_id = ? AND host = ?').get(user, host));
  }

  /** Those of `users` who allow at least one host; nobody but its owner sees an embed of any of the others. */
  allowingHosts(users: readonly string[]): ReadonlySet<string> {
    const rows = this.#db.prepare('SELECT DISTINCT user_id FROM embed_hosts WHERE user_id IN (SELECT value FROM json_each(?))').all(JSON.stringify(users)) as { user_id: string }[];
    return new Set(rows.map((r) => r.user_id));
  }

  /** Replaces the list; the caller has checked each host and the count. */
  setEmbedHosts(user: string, hosts: readonly string[]): void {
    transaction(this.#db, () => {
      const keep = new Set(hosts);
      for (const host of this.embedHosts(user)) {
        if (!keep.has(host)) this.#db.prepare('DELETE FROM embed_hosts WHERE user_id = ? AND host = ?').run(user, host);
      }
      const now = new Date(this.#now()).toISOString();
      for (const host of keep) this.#db.prepare('INSERT OR IGNORE INTO embed_hosts (user_id, host, added_at) VALUES (?, ?, ?)').run(user, host, now);
    });
  }
}
