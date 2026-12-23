// The identities in hub.sqlite: the ways into an account through an identity provider, each tied to
// it by the provider's issuer and its subject for the person, and by nothing else (never an address,
// never a name). Apart from oidc.ts, which speaks the protocol and knows nothing of accounts.

import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { transaction } from './sqlite-db.ts';

/** An identity's id in the paths: `oi_` and 16 url-safe characters. */
export const IDENTITY_ID = /^oi_[A-Za-z0-9_-]{16}$/;

/** An identity as stored. */
export interface StoredIdentity {
  id: string;
  userId: string;
  /** The id in OIDC_FILE it came through. */
  provider: string;
  issuer: string;
  subject: string;
  createdAt: string;
  lastUsedAt: string | null;
}

interface IdentityRow {
  id: string;
  user_id: string;
  provider: string;
  issuer: string;
  subject: string;
  created_at: string;
  last_used_at: string | null;
}

function fromRow(row: IdentityRow): StoredIdentity {
  return { id: row.id, userId: row.user_id, provider: row.provider, issuer: row.issuer, subject: row.subject, createdAt: row.created_at, lastUsedAt: row.last_used_at };
}

/** An identity to be added to an account. */
export type NewIdentity = Pick<StoredIdentity, 'provider' | 'issuer' | 'subject'>;

/** Whether some account has this identity. */
export function identityTaken(db: DatabaseSync, identity: Pick<StoredIdentity, 'issuer' | 'subject'>): boolean {
  return db.prepare('SELECT 1 FROM account_identities WHERE issuer = ? AND subject = ?').get(identity.issuer, identity.subject) !== undefined;
}

/** Inserts an identity, inside the caller's transaction, which has checked that nobody has it. */
export function insertIdentity(db: DatabaseSync, identity: NewIdentity & { userId: string }, createdAt: string): StoredIdentity {
  const stored: StoredIdentity = { ...identity, id: `oi_${randomBytes(12).toString('base64url')}`, createdAt, lastUsedAt: null };
  db.prepare('INSERT INTO account_identities (id, user_id, provider, issuer, subject, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, NULL)').run(stored.id, stored.userId, stored.provider, stored.issuer, stored.subject, stored.createdAt);
  return stored;
}

/**
 * How many persons have no password and no identity that signs in now (`available`): their provider
 * left the file, or its id or issuer changed. They cannot get in until it is back or the
 * administrator sends them a reset link.
 */
export function strandedAccounts(db: DatabaseSync, available: (identity: Pick<StoredIdentity, 'provider' | 'issuer'>) => boolean): number {
  const rows = db
    .prepare("SELECT u.id AS id, i.provider AS provider, i.issuer AS issuer FROM users u LEFT JOIN account_identities i ON i.user_id = u.id WHERE u.kind = 'person' AND u.password = ''")
    .all() as unknown as { id: string; provider: string | null; issuer: string | null }[];
  const signsIn = new Map<string, boolean>();
  for (const row of rows) signsIn.set(row.id, (signsIn.get(row.id) ?? false) || (row.provider !== null && row.issuer !== null && available({ provider: row.provider, issuer: row.issuer })));
  return [...signsIn.values()].filter((yes) => !yes).length;
}

/** What adding an identity came to. */
export type IdentityAdded =
  | { ok: true; identity: StoredIdentity; added: boolean }
  /** Another account has this identity. */
  | { ok: false; reason: 'taken' }
  /** The account has another identity of this provider. */
  | { ok: false; reason: 'provider_taken' };

export class IdentityStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;
  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  #iso(): string {
    return new Date(this.#now()).toISOString();
  }

  forUser(userId: string): StoredIdentity[] {
    return (this.#db.prepare('SELECT * FROM account_identities WHERE user_id = ? ORDER BY created_at, id').all(userId) as unknown as IdentityRow[]).map(fromRow);
  }

  byIssuerSubject(issuer: string, subject: string): StoredIdentity | null {
    const row = this.#db.prepare('SELECT * FROM account_identities WHERE issuer = ? AND subject = ?').get(issuer, subject) as unknown as IdentityRow | undefined;
    return row ? fromRow(row) : null;
  }

  byId(userId: string, id: string): StoredIdentity | null {
    const row = this.#db.prepare('SELECT * FROM account_identities WHERE id = ? AND user_id = ?').get(id, userId) as unknown as IdentityRow | undefined;
    return row ? fromRow(row) : null;
  }

  /** Whether the account has an identity of this provider. */
  hasProvider(userId: string, provider: string): boolean {
    return this.#db.prepare('SELECT 1 FROM account_identities WHERE user_id = ? AND provider = ?').get(userId, provider) !== undefined;
  }

  /**
   * Adds an identity to an account, in one transaction: refused when another account has it, or when
   * the account has another one of this provider. The same identity added again to its own account
   * is answered as it is, with `added: false`.
   */
  add(identity: Pick<StoredIdentity, 'userId' | 'provider' | 'issuer' | 'subject'>): IdentityAdded {
    return transaction(this.#db, () => {
      const existing = this.byIssuerSubject(identity.issuer, identity.subject);
      if (existing) return existing.userId === identity.userId && existing.provider === identity.provider ? { ok: true as const, identity: existing, added: false } : { ok: false as const, reason: 'taken' as const };
      if (this.hasProvider(identity.userId, identity.provider)) return { ok: false as const, reason: 'provider_taken' as const };
      return { ok: true as const, identity: insertIdentity(this.#db, identity, this.#iso()), added: true };
    });
  }

  /** After a sign-in with it. */
  recordUse(id: string): void {
    this.#db.prepare('UPDATE account_identities SET last_used_at = ? WHERE id = ?').run(this.#iso(), id);
  }

  remove(userId: string, id: string): boolean {
    return this.#db.prepare('DELETE FROM account_identities WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
  }
}
