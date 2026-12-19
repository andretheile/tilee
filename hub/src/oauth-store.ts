// The hub's own authorization server for apps with access (oauth-api.ts): the apps as they identified
// themselves (oauth_clients), what a person allowed one (oauth_grants), authorization codes
// (oauth_codes) and access and refresh tokens (oauth_tokens), in hub.sqlite (schema.ts, step 67).
// Every code, token and client secret is kept as its SHA-256 alone (hashSecret), shown once to the
// one it is for, and never logged; this file logs nothing at all. Secrets are compared in constant
// time (safeEqual); a lookup goes by the hash. All times are milliseconds of the injected clock.
//
// Clients. An app with a metadata document is kept as the caller fetched it (keepMetadataClient,
// fetched_at); it is always public. A registered app without a secret gets an id that follows from
// its name and its sorted return addresses (metadata_hash), so that registering the same again makes
// nothing new; one with a secret gets a random id, and the secret is returned once. A registration
// that would make a new row first asks the caller (mayCreate, the hub's daily budget) and is refused
// (`limited`) when it says no; one that makes nothing new never asks. At CLIENTS_MAX rows a
// registration first drops, oldest use first, clients that no grant and no live code names, and is
// refused (`full`) when there are none. A client's last_used_at is its registration, its
// sign-ins and its token exchanges; when its last grant ends it is set 29 days ahead, so that the one
// rule of sweep (no grant, no live code, last_used_at more than 24 hours ago) keeps a client that never
// got a grant for 24 hours and one whose last grant ended for 30 days.
//
// Codes. A code is made for a person's own account while it has fewer than GRANTS_PER_ACCOUNT
// grants of other clients, and lives CODE_TTL_MS. Redeeming it needs the client it was made for, the
// same return address when one is given, and the verifier whose base64url SHA-256 is the challenge.
// The first redemption makes the grant and its first tokens, ends the person's earlier grants of the
// same client (letting the same app in again replaces its access, so it never counts twice), and
// keeps the code's row, with the grant's id, until it expires: a second use of the code ends that
// grant (`reused`). A refused redemption leaves the code as it was. A suspended account's code, or
// one beyond the grants' limit, is `invalid`. The same app is the same client id: an app that
// registers anew with a secret each time is a new client each time.
//
// Tokens. Every redemption and refresh issues an access token (ACCESS_TTL_MS; the newest
// ACCESS_TOKENS_PER_GRANT of a grant work, older ones are deleted). A grant of an app without a secret
// rotates its refresh token: the one presented is marked used and a new pair comes back; the same one
// again within REFRESH_GRACE_MS of its first use gets another fresh pair (a retry or a race); later
// it is reuse, and the grant ends with all its tokens. A grant of an app with a secret keeps one
// refresh token, whose expiry moves REFRESH_TTL_MS ahead at every refresh. Of a rotating grant the
// newest REFRESH_TOKENS_KEPT refresh tokens are kept, used ones included, so that reuse is seen; an
// older one is simply unknown. A refresh works while the account is suspended (access does not), so
// that the app works again when the suspension is lifted.
//
// What ends a grant: the person (removeGrant), the app's revocation of either of its tokens, reuse
// of a code or a refresh token, a new grant of the same person and client, its refresh token expiring (sweep), a new password or a reset
// (accounts.ts), and the account's deletion (ON DELETE CASCADE). Its tokens go with it.

import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { notSuspended, transaction } from './accounts.ts';
import { hashSecret, randomSecret, safeEqual } from './secrets.ts';
import { APP_SCOPES, type AppScope } from './shared/types.ts';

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

/** Of a rotating grant, this many of the newest refresh tokens are kept, used ones included. */
const REFRESH_TOKENS_KEPT = 16;
/** A client that no grant and no live code names goes this long after its last use. */
const CLIENT_IDLE_MS = 86_400_000;
/** A client whose last grant ended is kept this long after it ended. */
const CLIENT_AFTER_GRANT_MS = 30 * 86_400_000;
/** `touch` writes at most once in this time per grant. */
const TOUCH_MS = 60_000;
/** A PKCE verifier (RFC 7636): 43 to 128 unreserved characters. */
const VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;

/** How an app authenticates at the token endpoint: `none` for one without a secret. */
export type ClientAuthMethod = 'none' | 'client_secret_basic' | 'client_secret_post';

/** What a registration asks the store for. */
type Registered = { name: string; redirectUris: string[]; authMethod: ClientAuthMethod };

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

/**
 * What a redemption or a refresh gives: the tokens, or why not. A reuse names the grant it ended, so
 * that the caller can log which (its id is no secret).
 */
export type Redeemed = { ok: true; issued: Issued } | { ok: false; reason: 'invalid' } | { ok: false; reason: 'reused'; grant: string };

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

interface ClientRaw {
  id: string;
  kind: 'metadata' | 'registered';
  name: string;
  redirect_uris: string;
  auth_method: ClientAuthMethod;
  secret_hash: string | null;
  fetched_at: number | null;
}

interface GrantRaw {
  id: string;
  user_id: string;
  client_id: string;
  client_name: string;
  redirect_host: string;
  scope: string;
  rotates: number;
  created_at: number;
  last_used_at: number | null;
}

interface CodeRaw {
  user_id: string;
  client_id: string;
  client_name: string;
  redirect_uri: string;
  redirect_host: string;
  challenge: string;
  scope: string;
  rotates: number;
  expires_at: number;
  grant_id: string | null;
}

const clientOf = (r: ClientRaw): OauthClient => ({
  id: r.id,
  kind: r.kind,
  name: r.name,
  redirectUris: JSON.parse(r.redirect_uris) as string[],
  authMethod: r.auth_method,
  fetchedAt: r.fetched_at,
});

/** The scopes of a grant's space-separated scope, without `offline_access`. */
const scopesOf = (scope: string): AppScope[] => {
  const words = scope.split(' ');
  return APP_SCOPES.filter((s) => words.includes(s));
};

const grantOf = (r: GrantRaw): GrantRow => ({
  id: r.id,
  user: r.user_id,
  clientId: r.client_id,
  clientName: r.client_name,
  redirectHost: r.redirect_host,
  scopes: scopesOf(r.scope),
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
});

/** PKCE S256: the base64url SHA-256 of the verifier. */
function challengeOf(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

export class OauthStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  // --- clients ----------------------------------------------------------------------------------

  client(id: string): OauthClient | null {
    const row = this.#db.prepare('SELECT * FROM oauth_clients WHERE id = ?').get(id) as ClientRaw | undefined;
    return row ? clientOf(row) : null;
  }

  /** Keeps an app's metadata document as just fetched (fetched_at is now); always a public client. */
  keepMetadataClient(c: { id: string; name: string; redirectUris: string[] }): OauthClient {
    return transaction(this.#db, () => {
      const now = this.#now();
      const changed = this.#db
        .prepare("UPDATE oauth_clients SET name = ?, redirect_uris = ?, fetched_at = ?, last_used_at = MAX(last_used_at, ?) WHERE id = ? AND kind = 'metadata'")
        .run(c.name, JSON.stringify(c.redirectUris), now, now, c.id).changes;
      if (changed === 0) {
        // Only a signed-in person's look makes the hub fetch, so a new document is kept even when
        // the table is full; room is made where there is some.
        this.#makeRoom();
        this.#db
          .prepare("INSERT INTO oauth_clients (id, kind, name, redirect_uris, auth_method, secret_hash, metadata_hash, fetched_at, created_at, last_used_at) VALUES (?, 'metadata', ?, ?, 'none', NULL, NULL, ?, ?, ?)")
          .run(c.id, c.name, JSON.stringify(c.redirectUris), now, now, now);
      }
      return this.client(c.id)!;
    });
  }

  /**
   * Registers an app. Without a secret (`none`) the same name and return addresses give the same
   * client, and nothing new; with one, a new client and its secret, returned this once. Before a new
   * row `mayCreate` is asked, and `limited` comes back when it says no. `full` when CLIENTS_MAX rows
   * are there and none can be dropped.
   */
  register(c: Registered): { client: OauthClient; secret: string | null } | 'full';
  register(c: Registered, mayCreate: () => boolean): { client: OauthClient; secret: string | null } | 'full' | 'limited';
  register(c: Registered, mayCreate: () => boolean = () => true): { client: OauthClient; secret: string | null } | 'full' | 'limited' {
    return transaction(this.#db, () => {
      const now = this.#now();
      const uris = JSON.stringify(c.redirectUris);
      if (c.authMethod === 'none') {
        const digest = createHash('sha256')
          .update(JSON.stringify({ name: c.name, redirect_uris: [...c.redirectUris].sort() }), 'utf8')
          .digest();
        const metadataHash = digest.toString('hex');
        const id = `mc_${digest.toString('base64url').slice(0, 22)}`;
        const known = this.#db.prepare('UPDATE oauth_clients SET last_used_at = MAX(last_used_at, ?) WHERE metadata_hash = ?').run(now, metadataHash).changes;
        if (known > 0) {
          const row = this.#db.prepare('SELECT * FROM oauth_clients WHERE metadata_hash = ?').get(metadataHash) as unknown as ClientRaw;
          return { client: clientOf(row), secret: null };
        }
        if (!mayCreate()) return 'limited';
        if (!this.#makeRoom()) return 'full';
        this.#db
          .prepare("INSERT INTO oauth_clients (id, kind, name, redirect_uris, auth_method, secret_hash, metadata_hash, fetched_at, created_at, last_used_at) VALUES (?, 'registered', ?, ?, 'none', NULL, ?, NULL, ?, ?)")
          .run(id, c.name, uris, metadataHash, now, now);
        return { client: this.client(id)!, secret: null };
      }
      if (!mayCreate()) return 'limited';
      if (!this.#makeRoom()) return 'full';
      const id = `mc_${randomBytes(16).toString('base64url')}`;
      const secret = `${CLIENT_SECRET_PREFIX}${randomSecret()}`;
      this.#db
        .prepare("INSERT INTO oauth_clients (id, kind, name, redirect_uris, auth_method, secret_hash, metadata_hash, fetched_at, created_at, last_used_at) VALUES (?, 'registered', ?, ?, ?, ?, NULL, NULL, ?, ?)")
        .run(id, c.name, uris, c.authMethod, hashSecret(secret), now, now);
      return { client: this.client(id)!, secret };
    });
  }

  /** Whether `secret` is the secret of client `id`; false for a public or unknown client. */
  clientSecretFits(id: string, secret: string): boolean {
    const row = this.#db.prepare('SELECT secret_hash FROM oauth_clients WHERE id = ?').get(id) as { secret_hash: string | null } | undefined;
    // The comparison runs for an unknown client too, so that the time tells nothing.
    const fits = safeEqual(hashSecret(secret), row?.secret_hash ?? '');
    return fits && Boolean(row?.secret_hash);
  }

  /**
   * Room for one more client below CLIENTS_MAX: drops, oldest use first, clients that no grant and
   * no live code names. False when the table stays full.
   */
  #makeRoom(): boolean {
    const { n } = this.#db.prepare('SELECT COUNT(*) AS n FROM oauth_clients').get() as { n: number };
    const over = n - CLIENTS_MAX + 1;
    if (over <= 0) return true;
    const dropped = this.#db
      .prepare(
        `DELETE FROM oauth_clients WHERE id IN (SELECT c.id FROM oauth_clients c WHERE ${this.#unnamed('c')} ORDER BY c.last_used_at, c.id LIMIT ?)`,
      )
      .run(this.#now(), over).changes;
    return dropped >= over;
  }

  /** SQL: no grant and no live code names client `alias`; one parameter, now. */
  #unnamed(alias: string): string {
    return `NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.client_id = ${alias}.id) AND NOT EXISTS (SELECT 1 FROM oauth_codes k WHERE k.client_id = ${alias}.id AND k.expires_at > ?)`;
  }

  /** After a grant of `client` ended: with no grant left, the client is kept CLIENT_AFTER_GRANT_MS. */
  #grantEnded(client: string): void {
    const keep = this.#now() + CLIENT_AFTER_GRANT_MS - CLIENT_IDLE_MS;
    this.#db
      .prepare('UPDATE oauth_clients SET last_used_at = MAX(last_used_at, ?) WHERE id = ? AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.client_id = oauth_clients.id)')
      .run(keep, client);
  }

  /** Ends a grant and its tokens. Inside the caller's transaction. */
  #endGrant(grant: string, client: string): boolean {
    const ended = this.#db.prepare('DELETE FROM oauth_grants WHERE id = ?').run(grant).changes > 0;
    if (ended) this.#grantEnded(client);
    return ended;
  }

  // --- codes ------------------------------------------------------------------------------------

  /** The person's grants; with `except`, those of other clients than that one. */
  grantCount(user: string, except?: string): number {
    const sql = except === undefined ? 'SELECT COUNT(*) AS n FROM oauth_grants WHERE user_id = ?' : 'SELECT COUNT(*) AS n FROM oauth_grants WHERE user_id = ? AND client_id <> ?';
    return (this.#db.prepare(sql).get(...(except === undefined ? [user] : [user, except])) as { n: number }).n;
  }

  /**
   * A code for the person's allowing, returned this once; `too_many` at GRANTS_PER_ACCOUNT grants of
   * other clients (a grant of this client is replaced, so it does not count).
   */
  createCode(c: { client: OauthClient; user: string; redirectUri: string; redirectHost: string; challenge: string; scope: string }): string | 'too_many' {
    return transaction(this.#db, () => {
      if (this.grantCount(c.user, c.client.id) >= GRANTS_PER_ACCOUNT) return 'too_many';
      const now = this.#now();
      const code = `${CODE_PREFIX}${randomSecret()}`;
      this.#db
        .prepare('INSERT INTO oauth_codes (hash, user_id, client_id, client_name, redirect_uri, redirect_host, challenge, scope, rotates, expires_at, grant_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)')
        .run(hashSecret(code), c.user, c.client.id, c.client.name, c.redirectUri, c.redirectHost, c.challenge, c.scope, c.client.authMethod === 'none' ? 1 : 0, now + CODE_TTL_MS);
      this.#db.prepare('UPDATE oauth_clients SET last_used_at = MAX(last_used_at, ?) WHERE id = ?').run(now, c.client.id);
      return code;
    });
  }

  /**
   * Exchanges a code for the grant's first tokens; the person's earlier grants of the same client
   * end, with their tokens. `reused` when the code made a grant already (that grant ends, and is
   * named); `invalid` for an unknown or expired code, another client, another return address (when
   * one is given), a verifier that does not fit, a suspended account, or one at the grants' limit.
   */
  redeemCode(code: string, c: { client: string; redirectUri: string | null; verifier: string }): Redeemed {
    return transaction(this.#db, () => {
      const now = this.#now();
      const hash = hashSecret(code);
      const row = this.#db.prepare('SELECT * FROM oauth_codes WHERE hash = ?').get(hash) as CodeRaw | undefined;
      if (!row) return { ok: false, reason: 'invalid' } as const;
      if (row.grant_id !== null) {
        this.#endGrant(row.grant_id, row.client_id);
        return { ok: false, reason: 'reused', grant: row.grant_id } as const;
      }
      if (row.expires_at <= now) return { ok: false, reason: 'invalid' } as const;
      const fits =
        safeEqual(c.client, row.client_id) &&
        (c.redirectUri === null || safeEqual(c.redirectUri, row.redirect_uri)) &&
        VERIFIER_PATTERN.test(c.verifier) &&
        safeEqual(challengeOf(c.verifier), row.challenge);
      if (!fits) return { ok: false, reason: 'invalid' } as const;
      if (!this.#db.prepare(`SELECT 1 FROM users u WHERE u.id = ? AND ${notSuspended('u')}`).get(row.user_id)) return { ok: false, reason: 'invalid' } as const;
      if (this.grantCount(row.user_id, row.client_id) >= GRANTS_PER_ACCOUNT) return { ok: false, reason: 'invalid' } as const;
      const grant = `mg_${randomBytes(9).toString('base64url')}`;
      this.#db
        .prepare('INSERT INTO oauth_grants (id, user_id, client_id, client_name, redirect_host, scope, rotates, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)')
        .run(grant, row.user_id, row.client_id, row.client_name, row.redirect_host, row.scope, row.rotates, now);
      const earlier = this.#db.prepare('SELECT id FROM oauth_grants WHERE user_id = ? AND client_id = ? AND id <> ?').all(row.user_id, row.client_id, grant) as { id: string }[];
      for (const old of earlier) this.#endGrant(old.id, row.client_id);
      this.#db.prepare('UPDATE oauth_codes SET grant_id = ? WHERE hash = ?').run(grant, hash);
      this.#db.prepare('UPDATE oauth_clients SET last_used_at = MAX(last_used_at, ?) WHERE id = ?').run(now, row.client_id);
      const accessToken = this.#accessToken(grant);
      const refreshToken = this.#refreshToken(grant, row.rotates === 1);
      return { ok: true, issued: { accessToken, refreshToken, expiresIn: ACCESS_TTL_MS / 1000, scope: row.scope } } as const;
    });
  }

  // --- tokens -----------------------------------------------------------------------------------

  /** A new access token of `grant`; of its access tokens the newest ACCESS_TOKENS_PER_GRANT stay. */
  #accessToken(grant: string): string {
    const token = `${ACCESS_TOKEN_PREFIX}${randomSecret()}`;
    this.#db.prepare("INSERT INTO oauth_tokens (hash, grant_id, kind, expires_at, used_at) VALUES (?, ?, 'access', ?, NULL)").run(hashSecret(token), grant, this.#now() + ACCESS_TTL_MS);
    this.#keepNewest(grant, 'access', ACCESS_TOKENS_PER_GRANT);
    return token;
  }

  /** A new refresh token of `grant`; of a rotating grant's the newest REFRESH_TOKENS_KEPT stay. */
  #refreshToken(grant: string, rotates: boolean): string {
    const token = `${REFRESH_TOKEN_PREFIX}${randomSecret()}`;
    this.#db.prepare("INSERT INTO oauth_tokens (hash, grant_id, kind, expires_at, used_at) VALUES (?, ?, 'refresh', ?, NULL)").run(hashSecret(token), grant, this.#now() + REFRESH_TTL_MS);
    if (rotates) this.#keepNewest(grant, 'refresh', REFRESH_TOKENS_KEPT);
    return token;
  }

  #keepNewest(grant: string, kind: 'access' | 'refresh', keep: number): void {
    this.#db
      .prepare('DELETE FROM oauth_tokens WHERE grant_id = ? AND kind = ? AND rowid NOT IN (SELECT rowid FROM oauth_tokens WHERE grant_id = ? AND kind = ? ORDER BY expires_at DESC, rowid DESC LIMIT ?)')
      .run(grant, kind, grant, kind, keep);
  }

  /**
   * A refresh by `client`. Rotating: a new pair, also for the same token again within
   * REFRESH_GRACE_MS of its first use; later `reused`, and the grant ends (and is named). Not
   * rotating: a new access token, and the same refresh token with its expiry moved ahead. `invalid`
   * for an unknown or expired token, or another client's.
   */
  refresh(token: string, client: string): Redeemed {
    return transaction(this.#db, () => {
      const now = this.#now();
      const hash = hashSecret(token);
      const row = this.#db
        .prepare("SELECT t.expires_at, t.used_at, g.id AS grant_id, g.client_id, g.scope, g.rotates FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id WHERE t.hash = ? AND t.kind = 'refresh'")
        .get(hash) as { expires_at: number; used_at: number | null; grant_id: string; client_id: string; scope: string; rotates: number } | undefined;
      if (!row || row.expires_at <= now || !safeEqual(client, row.client_id)) return { ok: false, reason: 'invalid' } as const;
      let refreshToken: string;
      if (row.rotates === 1) {
        if (row.used_at !== null && now - row.used_at > REFRESH_GRACE_MS) {
          this.#endGrant(row.grant_id, row.client_id);
          return { ok: false, reason: 'reused', grant: row.grant_id } as const;
        }
        if (row.used_at === null) this.#db.prepare('UPDATE oauth_tokens SET used_at = ? WHERE hash = ?').run(now, hash);
        refreshToken = this.#refreshToken(row.grant_id, true);
      } else {
        this.#db.prepare('UPDATE oauth_tokens SET expires_at = ? WHERE hash = ?').run(now + REFRESH_TTL_MS, hash);
        refreshToken = token;
      }
      const accessToken = this.#accessToken(row.grant_id);
      this.#db.prepare('UPDATE oauth_clients SET last_used_at = MAX(last_used_at, ?) WHERE id = ?').run(now, row.client_id);
      return { ok: true, issued: { accessToken, refreshToken, expiresIn: ACCESS_TTL_MS / 1000, scope: row.scope } } as const;
    });
  }

  /** Null for an expired or unknown token, or one of a suspended account. */
  access(token: string): AccessInfo | null {
    const tokenHash = hashSecret(token);
    const row = this.#db
      .prepare(
        `SELECT g.id, g.user_id, g.client_id, g.client_name, g.scope FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id JOIN users u ON u.id = g.user_id
         WHERE t.hash = ? AND t.kind = 'access' AND t.expires_at > ? AND ${notSuspended('u')}`,
      )
      .get(tokenHash, this.#now()) as { id: string; user_id: string; client_id: string; client_name: string; scope: string } | undefined;
    if (!row) return null;
    return { user: row.user_id, grant: row.id, client: row.client_id, clientName: row.client_name, scopes: scopesOf(row.scope), tokenHash };
  }

  /** Whether the access token of hash `tokenHash` still works for `grant`, as `access` would answer. */
  holds(grant: string, tokenHash: string): boolean {
    return Boolean(
      this.#db
        .prepare(
          `SELECT 1 FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id JOIN users u ON u.id = g.user_id
           WHERE t.hash = ? AND t.grant_id = ? AND t.kind = 'access' AND t.expires_at > ? AND ${notSuspended('u')}`,
        )
        .get(tokenHash, grant, this.#now()),
    );
  }

  /** Notes the grant's use (last_used_at), at most once a minute. */
  touch(grant: string): void {
    const now = this.#now();
    this.#db.prepare('UPDATE oauth_grants SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at <= ?)').run(now, grant, now - TOUCH_MS);
  }

  /**
   * Revocation (RFC 7009): either token of a grant ends the whole grant. With `client`, only a token
   * of that client's grant. Returns whether a grant ended; an unknown token ends nothing.
   */
  revokeToken(token: string, client: string | null): boolean {
    return transaction(this.#db, () => {
      const row = this.#db.prepare('SELECT g.id, g.client_id FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id WHERE t.hash = ?').get(hashSecret(token)) as
        | { id: string; client_id: string }
        | undefined;
      if (!row || (client !== null && !safeEqual(client, row.client_id))) return false;
      return this.#endGrant(row.id, row.client_id);
    });
  }

  // --- grants -----------------------------------------------------------------------------------

  /** The person's grants, oldest first. */
  grants(user: string): GrantRow[] {
    return (this.#db.prepare('SELECT * FROM oauth_grants WHERE user_id = ? ORDER BY created_at, id').all(user) as unknown as GrantRaw[]).map(grantOf);
  }

  /** The person ends a grant of theirs; false for one that is not theirs or not there. */
  removeGrant(user: string, id: string): boolean {
    return transaction(this.#db, () => {
      const row = this.#db.prepare('SELECT client_id FROM oauth_grants WHERE id = ? AND user_id = ?').get(id, user) as { client_id: string } | undefined;
      return row ? this.#endGrant(id, row.client_id) : false;
    });
  }

  /**
   * Takes away what has expired: tokens and codes past their time, grants without a refresh token
   * that still works (their app has not refreshed for REFRESH_TTL_MS), and clients that no grant and
   * no live code names, 24 hours after their last use (see the header for a client whose grant ended).
   */
  sweep(): void {
    transaction(this.#db, () => {
      const now = this.#now();
      this.#db.prepare('DELETE FROM oauth_codes WHERE expires_at <= ?').run(now);
      this.#db.prepare('DELETE FROM oauth_tokens WHERE expires_at <= ?').run(now);
      const ended = this.#db
        .prepare("SELECT id, client_id FROM oauth_grants g WHERE NOT EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.grant_id = g.id AND t.kind = 'refresh')")
        .all() as { id: string; client_id: string }[];
      for (const grant of ended) this.#endGrant(grant.id, grant.client_id);
      this.#db.prepare(`DELETE FROM oauth_clients WHERE ${this.#unnamed('oauth_clients')} AND last_used_at < ?`).run(now, now - CLIENT_IDLE_MS);
    });
  }
}
