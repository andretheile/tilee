// Push addresses: an address with which another system puts data into one
// widget, kept in hub.sqlite. The token is kept readable, as a public link's is (sharing.ts), so
// that the owner can copy the address again; it is looked up by its hash. An address belongs to
// exactly one widget of one owner, and nothing about a push can name another one.

import type { DatabaseSync } from 'node:sqlite';
import { hashSecret, randomSecret } from './secrets.ts';

interface PushAddressRecord {
  owner: string;
  widget: string;
  token: string;
  hash: string;
  createdAt: string;
  lastUsed: string | null;
}

interface Row {
  owner_id: string;
  widget: string;
  token: string;
  hash: string;
  created_at: string;
  last_used: string | null;
}

const recordOf = (row: Row): PushAddressRecord => ({
  owner: row.owner_id,
  widget: row.widget,
  token: row.token,
  hash: row.hash,
  createdAt: row.created_at,
  lastUsed: row.last_used,
});

const PUSH_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export class PushStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  /** Makes the widget's address, replacing an existing one, which stops working at once. */
  create(owner: string, widget: string): { record: PushAddressRecord; replaced: PushAddressRecord | null } {
    const replaced = this.get(owner, widget);
    const token = randomSecret();
    const record: PushAddressRecord = { owner, widget, token, hash: hashSecret(token), createdAt: new Date(this.#now()).toISOString(), lastUsed: null };
    this.#db
      .prepare(
        `INSERT INTO push_addresses (owner_id, widget, token, hash, created_at, last_used) VALUES (?, ?, ?, ?, ?, NULL)
         ON CONFLICT (owner_id, widget) DO UPDATE SET token = excluded.token, hash = excluded.hash, created_at = excluded.created_at, last_used = NULL`,
      )
      .run(owner, widget, record.token, record.hash, record.createdAt);
    return { record, replaced };
  }

  get(owner: string, widget: string): PushAddressRecord | null {
    const row = this.#db.prepare('SELECT * FROM push_addresses WHERE owner_id = ? AND widget = ?').get(owner, widget) as Row | undefined;
    return row ? recordOf(row) : null;
  }

  /** The owner's addresses, by widget name. */
  list(owner: string): PushAddressRecord[] {
    return (this.#db.prepare('SELECT * FROM push_addresses WHERE owner_id = ? ORDER BY widget').all(owner) as unknown as Row[]).map(recordOf);
  }

  /** The address with this token, or null for one that is unknown or revoked. */
  byToken(token: string): PushAddressRecord | null {
    if (!PUSH_TOKEN_PATTERN.test(token)) return null;
    const row = this.#db.prepare('SELECT * FROM push_addresses WHERE hash = ?').get(hashSecret(token)) as Row | undefined;
    return row ? recordOf(row) : null;
  }

  used(record: PushAddressRecord, at: string): void {
    this.#db.prepare('UPDATE push_addresses SET last_used = ? WHERE hash = ?').run(at, record.hash);
  }

  /** Revokes the widget's address. Returns the one that was revoked, or null. */
  revoke(owner: string, widget: string): PushAddressRecord | null {
    const record = this.get(owner, widget);
    if (record) this.#db.prepare('DELETE FROM push_addresses WHERE owner_id = ? AND widget = ?').run(owner, widget);
    return record;
  }

  /** Deletes the addresses of the owner's widgets that are not in `keep`; returns those widgets. */
  dropExcept(owner: string, keep: ReadonlySet<string>): string[] {
    const gone = this.list(owner).filter((r) => !keep.has(r.widget));
    for (const record of gone) this.#db.prepare('DELETE FROM push_addresses WHERE owner_id = ? AND widget = ?').run(owner, record.widget);
    return gone.map((r) => r.widget);
  }
}
