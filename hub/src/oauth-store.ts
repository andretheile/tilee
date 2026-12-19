// The hub's own authorization server for apps with access (oauth-api.ts): the apps as they identified
// themselves (oauth_clients), what a person allowed one (oauth_grants), authorization codes
// (oauth_codes) and access and refresh tokens (oauth_tokens), in hub.sqlite (schema.ts, step 67).
// Every code, token and client secret is kept as its SHA-256 alone, and none is ever logged.
//
// This file holds the store's contract; its body follows in its own change. Until then every
// method that answers something throws, and nothing constructs the store while MCP is off.

import type { DatabaseSync } from 'node:sqlite';
import type { AppScope } from './shared/types.ts';

export const ACCESS_TOKEN_PREFIX = 'bma_',
  REFRESH_TOKEN_PREFIX = 'bmr_',
  CODE_PREFIX = 'bmc_',
  CLIENT_SECRET_PREFIX = 'bmk_';
export const ACCESS_TTL_MS = 3_600_000,
  REFRESH_TTL_MS = 90 * 86_400_000,
  CODE_TTL_MS = 120_000,
  REFRESH_GRACE_MS = 60_000;
export const GRANTS_PER_ACCOUNT = 10,
  CLIENTS_MAX = 1000,
  ACCESS_TOKENS_PER_GRANT = 8;

/** How an app authenticates at the token endpoint: `none` for one without a secret. */
export type ClientAuthMethod = 'none' | 'client_secret_basic' | 'client_secret_post';

/** An app as it identified itself: by a metadata document at its https address, or by registering. */
export interface OauthClient {
  id: string;
  kind: 'metadata' | 'registered';
  name: string;
  redirectUris: string[];
  authMethod: ClientAuthMethod;
  fetchedAt: number | null;
}

/** What a live access token stands for. */
export interface AccessInfo {
  user: string;
  grant: string;
  client: string;
  clientName: string;
  scopes: AppScope[];
  tokenHash: string;
}

/** The answer of the token endpoint, before it is written as JSON. */
export interface Issued {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  scope: string;
}

/** A grant as Settings lists it. */
export interface GrantRow {
  id: string;
  user: string;
  clientId: string;
  clientName: string;
  redirectHost: string;
  scopes: AppScope[];
  createdAt: number;
  lastUsedAt: number | null;
}

function notYet(): never {
  throw new Error('not implemented');
}

export class OauthStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  client(_id: string): OauthClient | null {
    return notYet();
  }

  keepMetadataClient(_c: { id: string; name: string; redirectUris: string[] }): OauthClient {
    return notYet();
  }

  register(_c: { name: string; redirectUris: string[]; authMethod: ClientAuthMethod }): { client: OauthClient; secret: string | null } | 'full' {
    return notYet();
  }

  clientSecretFits(_id: string, _secret: string): boolean {
    return notYet();
  }

  grantCount(_user: string): number {
    return notYet();
  }

  createCode(_c: { client: OauthClient; user: string; redirectUri: string; redirectHost: string; challenge: string; scope: string }): string | 'too_many' {
    return notYet();
  }

  redeemCode(_code: string, _c: { client: string; redirectUri: string | null; verifier: string }): { ok: true; issued: Issued } | { ok: false; reason: 'invalid' | 'reused' } {
    return notYet();
  }

  refresh(_token: string, _client: string): { ok: true; issued: Issued } | { ok: false; reason: 'invalid' | 'reused' } {
    return notYet();
  }

  /** Null for an expired or unknown token, or one of a suspended account. */
  access(_token: string): AccessInfo | null {
    return notYet();
  }

  holds(_grant: string, _tokenHash: string): boolean {
    return notYet();
  }

  /** Notes the grant's use (last_used_at), at most once a minute. */
  touch(_grant: string): void {
    notYet();
  }

  revokeToken(_token: string, _client: string | null): boolean {
    return notYet();
  }

  grants(_user: string): GrantRow[] {
    return notYet();
  }

  removeGrant(_user: string, _id: string): boolean {
    return notYet();
  }

  /** Takes away what has expired. Until the store's body is there, there is nothing to take away. */
  sweep(): void {
    void this.#db;
    void this.#now;
  }
}
