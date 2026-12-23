// The passkeys in hub.sqlite: the credentials of the accounts,
// their random user handles, and the address the hub last started under with passkeys on. Apart from
// passkeys.ts, which holds the ceremonies, so that the admin CLI reads them without the WebAuthn library.

import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { algorithmName } from './passkey-settings.ts';
import type { PasskeyInfo, PasskeyProblem } from './shared/types.ts';
import { transaction } from './sqlite-db.ts';

/** At most this many passkeys for an account. */
export const MAX_PASSKEYS = 10;
/** A passkey's id in the paths: `pk_` and 16 url-safe characters. */
export const PASSKEY_ID = /^pk_[A-Za-z0-9_-]{16}$/;
/** The transports a browser may name; anything else it says is dropped. */
export const TRANSPORTS: ReadonlySet<string> = new Set(['ble', 'cable', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb']);

/** A passkey as stored. */
export interface StoredPasskey {
  id: string;
  userId: string;
  credentialId: string;
  publicKey: Uint8Array<ArrayBuffer>;
  /** Its COSE algorithm. */
  algorithm: number;
  counter: number;
  /** The relying party it was made for: PUBLIC_ORIGIN's host then. */
  rpId: string;
  origin: string;
  name: string;
  transports: string[];
  /** `singleDevice` or `multiDevice`, as the authenticator said when it was made. */
  deviceType: string;
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

interface PasskeyRow {
  id: string;
  user_id: string;
  credential_id: string;
  public_key: Uint8Array;
  algorithm: number;
  counter: number;
  rp_id: string;
  origin: string;
  name: string;
  transports: string;
  device_type: string;
  backed_up: number;
  created_at: string;
  last_used_at: string | null;
}

function fromRow(row: PasskeyRow): StoredPasskey {
  let transports: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.transports);
    if (Array.isArray(parsed)) transports = parsed.filter((t): t is string => typeof t === 'string' && TRANSPORTS.has(t));
  } catch {
    // Stored by this file only; an unreadable list is no list.
  }
  return {
    id: row.id,
    userId: row.user_id,
    credentialId: row.credential_id,
    publicKey: new Uint8Array(row.public_key),
    algorithm: row.algorithm,
    counter: row.counter,
    rpId: row.rp_id,
    origin: row.origin,
    name: row.name,
    transports,
    deviceType: row.device_type,
    backedUp: row.backed_up === 1,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}

/** The passkeys of the accounts, their random user handles, and the address the hub last ran under with passkeys on. */
export class PasskeyStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  #iso(): string {
    return new Date(this.#now()).toISOString();
  }

  forUser(userId: string): StoredPasskey[] {
    const rows = this.#db.prepare('SELECT * FROM passkeys WHERE user_id = ? ORDER BY created_at, id').all(userId) as unknown as PasskeyRow[];
    return rows.map(fromRow);
  }

  byCredentialId(credentialId: string): StoredPasskey | null {
    const row = this.#db.prepare('SELECT * FROM passkeys WHERE credential_id = ?').get(credentialId) as unknown as PasskeyRow | undefined;
    return row ? fromRow(row) : null;
  }

  byId(userId: string, id: string): StoredPasskey | null {
    const row = this.#db.prepare('SELECT * FROM passkeys WHERE id = ? AND user_id = ?').get(id, userId) as unknown as PasskeyRow | undefined;
    return row ? fromRow(row) : null;
  }

  count(userId: string): number {
    return (this.#db.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?').get(userId) as { n: number }).n;
  }

  /**
   * The account's user handle: 32 random bytes, base64url, made the first time it
   * is asked for. Never the account's handle, which is public.
   */
  userHandle(userId: string): string {
    const found = this.#db.prepare('SELECT user_handle FROM passkey_users WHERE user_id = ?').get(userId) as { user_handle: string } | undefined;
    if (found) return found.user_handle;
    const handle = randomBytes(32).toString('base64url');
    this.#db.prepare('INSERT INTO passkey_users (user_id, user_handle) VALUES (?, ?) ON CONFLICT (user_id) DO NOTHING').run(userId, handle);
    return (this.#db.prepare('SELECT user_handle FROM passkey_users WHERE user_id = ?').get(userId) as { user_handle: string }).user_handle;
  }

  /** The stored handle of an account, without making one. */
  storedUserHandle(userId: string): string | null {
    return (this.#db.prepare('SELECT user_handle FROM passkey_users WHERE user_id = ?').get(userId) as { user_handle: string } | undefined)?.user_handle ?? null;
  }

  /**
   * Stores a new passkey, unless the account has MAX_PASSKEYS already or the credential is stored
   * already (for any account): one transaction, so that two at once cannot make an eleventh.
   */
  insert(passkey: Omit<StoredPasskey, 'id' | 'createdAt' | 'lastUsedAt'>): StoredPasskey | 'too_many' | 'taken' {
    return transaction(this.#db, () => {
      if (this.count(passkey.userId) >= MAX_PASSKEYS) return 'too_many';
      if (this.#db.prepare('SELECT 1 FROM passkeys WHERE credential_id = ?').get(passkey.credentialId)) return 'taken';
      const id = `pk_${randomBytes(12).toString('base64url')}`;
      const createdAt = this.#iso();
      this.#db
        .prepare(
          `INSERT INTO passkeys (id, user_id, credential_id, public_key, algorithm, counter, rp_id, origin, name, transports, device_type, backed_up, created_at, last_used_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .run(
          id,
          passkey.userId,
          passkey.credentialId,
          passkey.publicKey,
          passkey.algorithm,
          passkey.counter,
          passkey.rpId,
          passkey.origin,
          passkey.name,
          JSON.stringify(passkey.transports.filter((t) => TRANSPORTS.has(t))),
          passkey.deviceType,
          passkey.backedUp ? 1 : 0,
          createdAt,
        );
      return { ...passkey, id, createdAt, lastUsedAt: null };
    });
  }

  /** After a sign-in: the counter the authenticator gave, whether it is backed up now, and when. */
  recordUse(id: string, counter: number, backedUp: boolean): void {
    this.#db.prepare('UPDATE passkeys SET counter = ?, backed_up = ?, last_used_at = ? WHERE id = ?').run(counter, backedUp ? 1 : 0, this.#iso(), id);
  }

  rename(userId: string, id: string, name: string): boolean {
    return this.#db.prepare('UPDATE passkeys SET name = ? WHERE id = ? AND user_id = ?').run(name, id, userId).changes > 0;
  }

  remove(userId: string, id: string): boolean {
    return this.#db.prepare('DELETE FROM passkeys WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
  }

  /** Every passkey of an account (the administrator's `remove-passkeys`); how many there were. */
  removeAll(userId: string): number {
    return Number(this.#db.prepare('DELETE FROM passkeys WHERE user_id = ?').run(userId).changes);
  }

  /** The address the hub last started under with passkeys on, or null the first time. */
  lastAddress(): string | null {
    return (this.#db.prepare("SELECT value FROM passkey_server WHERE key = 'rp_id'").get() as { value: string } | undefined)?.value ?? null;
  }

  setLastAddress(rpId: string): void {
    this.#db.prepare("INSERT INTO passkey_server (key, value) VALUES ('rp_id', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(rpId);
  }

  /** The passkeys made for another address than `rpId`, per address, with how many accounts hold them. */
  otherAddresses(rpId: string): { rpId: string; passkeys: number; accounts: number }[] {
    return (
      this.#db
        .prepare('SELECT rp_id, COUNT(*) AS passkeys, COUNT(DISTINCT user_id) AS accounts FROM passkeys WHERE rp_id <> ? GROUP BY rp_id ORDER BY rp_id')
        .all(rpId) as { rp_id: string; passkeys: number; accounts: number }[]
    ).map((row) => ({ rpId: row.rp_id, passkeys: row.passkeys, accounts: row.accounts }));
  }

  /** All passkeys made for another address than `rpId`, and how many accounts hold them. */
  otherTotals(rpId: string): { passkeys: number; accounts: number } {
    const row = this.#db.prepare('SELECT COUNT(*) AS passkeys, COUNT(DISTINCT user_id) AS accounts FROM passkeys WHERE rp_id <> ?').get(rpId) as { passkeys: number; accounts: number };
    return { passkeys: row.passkeys, accounts: row.accounts };
  }

  /** Every passkey of the server, by account, for `hub admin passkeys` without a handle. */
  summary(): { userId: string; passkeys: number; lastUsedAt: string | null }[] {
    return (
      this.#db.prepare('SELECT user_id, COUNT(*) AS n, MAX(last_used_at) AS last FROM passkeys GROUP BY user_id ORDER BY user_id').all() as {
        user_id: string;
        n: number;
        last: string | null;
      }[]
    ).map((row) => ({ userId: row.user_id, passkeys: row.n, lastUsedAt: row.last }));
  }
}

/** Why a stored passkey does not sign in here now, or null when it does. */
export function passkeyProblem(passkey: Pick<StoredPasskey, 'rpId' | 'algorithm'>, rpId: string, algorithms: readonly number[]): PasskeyProblem | null {
  if (passkey.rpId !== rpId) return 'address';
  if (!algorithms.includes(passkey.algorithm)) return 'algorithm';
  return null;
}

/** What the page and the admin CLI see of a passkey. */
export function passkeyInfo(passkey: StoredPasskey, rpId: string, algorithms: readonly number[]): PasskeyInfo {
  const problem = passkeyProblem(passkey, rpId, algorithms);
  return {
    id: passkey.id,
    name: passkey.name,
    createdAt: passkey.createdAt,
    lastUsedAt: passkey.lastUsedAt,
    synced: passkey.backedUp,
    madeFor: passkey.rpId,
    algorithm: algorithmName(passkey.algorithm),
    fits: problem === null,
    problem,
  };
}
