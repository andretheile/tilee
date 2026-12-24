// The identities in hub.sqlite: the ways into an account through an identity provider, each tied to
// it by the provider's issuer and its subject for the person, and by nothing else (never an address,
// never a name). Apart from oidc.ts, which speaks the protocol and knows nothing of accounts.

import { randomBytes } from 'node:crypto';
import { outcomeOf, type Asked, type Database } from './sqlite-db.ts';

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

/** An identity to be added to an account. */
export type NewIdentity = Pick<StoredIdentity, 'provider' | 'issuer' | 'subject'>;

export function newIdentityId(): string {
  return `oi_${randomBytes(12).toString('base64url')}`;
}

/**
 * How many persons have no password and no identity that signs in now (`available`): their provider
 * left the file, or its id or issuer changed. They cannot get in until it is back or the
 * administrator sends them a reset link.
 */
export function strandedAccounts(db: Database, available: (identity: Pick<StoredIdentity, 'provider' | 'issuer'>) => boolean): number {
  const people = db.ask<{ identities: [provider: string, issuer: string][] }[]>({ waysIn: 'withoutPassword' }, Date.now());
  return people.filter(({ identities }) => !identities.some(([provider, issuer]) => available({ provider, issuer }))).length;
}

export class IdentityStore {
  readonly #db: Database;
  readonly #now: () => number;
  constructor(db: Database, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  #ask<T>(question: object): T {
    return this.#db.ask<T>({ waysIn: question }, this.#now());
  }

  forUser(person: string): StoredIdentity[] {
    return this.#ask({ identities: { person } });
  }

  byIssuerSubject(issuer: string, subject: string): StoredIdentity | null {
    return this.#ask({ identity: { issuer, subject } });
  }

  /**
   * Adds an identity to an account, in one step: refused when another account has it, or when
   * the account has another one of this provider. The same identity added again to its own account
   * is answered as it is, with `added: false`.
   */
  add(person: string, identity: NewIdentity): Asked<{ identity: StoredIdentity; added: boolean }, { reason: 'identity_taken' | 'provider_taken' }> {
    return outcomeOf(this.#ask({ addIdentity: { person, identity: { id: newIdentityId(), ...identity } } }));
  }

  /** After a sign-in with it. */
  recordUse(id: string): void {
    this.#ask({ usedIdentity: { id } });
  }

  remove(person: string, id: string): boolean {
    return this.#ask({ removeIdentity: { person, id } });
  }
}
