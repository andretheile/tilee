// Connectors: a small box of the person's own (at home) that runs the refresh scripts of the tiles
// whose widget.json names it (`"runsAt": "<name>"`), and nothing else. In hub.sqlite:
//
// - `connectors`: one row per connector of an account, with the SHA-256 of its token (`bc_`), never
//   the token. A new password ends the token (hash NULL); the connector, its yes and its secrets
//   stay, and a new token is made in its settings.
// - `tile_runs`: what the workspace last sent of a marked tile's files (tile-runs.ts), by digest. The
//   files are kept under {DATA_DIR}/users/<user>/tile-runs/<digest>.json, as long as a row here or
//   a yes names that digest, and count toward UPLOADS_LIMIT_MB.
// - `tile_run_approvals`: the person's latest yes per tile of a connector: to which files (digest),
//   with which address for each place the tile declares. Only a session gives one; only the latest
//   counts, so files that go back to an earlier state ask again.
// - `connector_secret_reports`: the names and times of the secrets the connector keeps, never a value.
//
// In memory, as for the workspace's runner: the connector's key for a secret's value (it makes a new
// one at every start, and it goes when the connector goes away) and since when it is connected.
//
// What a tile stands at (tileState) is worked out from the published view each time it is asked:
// the published widget.json's `runsAt`, the account's connector of that name, the files the
// workspace sent, and the yes.

import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { notSuspended } from './accounts.ts';
import { USER_ID_PATTERN } from './config.ts';
import { hashSecret, randomSecret } from './secrets.ts';
import type { PublicJwk, TileRunState, WidgetManifest } from './shared/types.ts';
import { DIGEST_PATTERN } from './tile-runs.ts';
import type { TileRunFile } from '@tilee/rules/tile-runs';

export const CONNECTOR_TOKEN_PREFIX = 'bc_';
const CONNECTOR_TOKEN_PATTERN = /^bc_[A-Za-z0-9_-]{43}$/;
export const CONNECTOR_ID_PATTERN = /^cn_[A-Za-z0-9_-]{12}$/;
/** At most this many connectors per account. */
export const MAX_CONNECTORS = 1;
/** At most this many tiles run at one connector; the next ones, by name, are refused. */
export const MAX_CONNECTOR_TILES = 4;

export interface ConnectorRow {
  id: string;
  user: string;
  name: string;
  createdAt: string;
  hasToken: boolean;
  firstUsedAt: string | null;
  lastSeen: string | null;
}

export interface TileRunRow {
  widget: string;
  connector: string;
  digest: string;
  commit: string | null;
  bytes: number;
  uploadedAt: string;
}

export interface Approval {
  widget: string;
  digest: string;
  reaches: Record<string, string>;
  at: string;
  by: string;
}

interface Raw {
  id: string;
  user_id: string;
  name: string;
  created_at: string;
  hash: string | null;
  first_used_at: string | null;
  last_seen_at: string | null;
}

const rowOf = (r: Raw): ConnectorRow => ({ id: r.id, user: r.user_id, name: r.name, createdAt: r.created_at, hasToken: r.hash !== null, firstUsedAt: r.first_used_at, lastSeen: r.last_seen_at });

export class ConnectorStore {
  readonly #db: DatabaseSync;
  readonly #dataDir: string;
  readonly #now: () => number;
  /** The connector's key while it is connected (it reported one). */
  readonly #keys = new Map<string, PublicJwk>();
  /** Since when each connected connector is connected. */
  readonly #since = new Map<string, string>();

  constructor(db: DatabaseSync, dataDir: string, now: () => number = Date.now) {
    this.#db = db;
    this.#dataDir = dataDir;
    this.#now = now;
  }

  #iso(): string {
    return new Date(this.#now()).toISOString();
  }

  // --- connectors and their tokens ------------------------------------------------------------

  list(user: string): ConnectorRow[] {
    return (this.#db.prepare('SELECT * FROM connectors WHERE user_id = ? ORDER BY name').all(user) as unknown as Raw[]).map(rowOf);
  }

  get(user: string, id: string): ConnectorRow | null {
    const row = this.#db.prepare('SELECT * FROM connectors WHERE id = ? AND user_id = ?').get(id, user) as Raw | undefined;
    return row ? rowOf(row) : null;
  }

  byId(id: string): ConnectorRow | null {
    const row = this.#db.prepare('SELECT * FROM connectors WHERE id = ?').get(id) as Raw | undefined;
    return row ? rowOf(row) : null;
  }

  byName(user: string, name: string): ConnectorRow | null {
    const row = this.#db.prepare('SELECT * FROM connectors WHERE user_id = ? AND name = ?').get(user, name) as Raw | undefined;
    return row ? rowOf(row) : null;
  }

  /** A new connector and its token, shown once; `limit` at MAX_CONNECTORS, `taken` for a name the account has. */
  create(user: string, name: string): { id: string; token: string; createdAt: string } | 'limit' | 'taken' {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const count = (this.#db.prepare('SELECT COUNT(*) AS n FROM connectors WHERE user_id = ?').get(user) as { n: number }).n;
      if (count >= MAX_CONNECTORS) {
        this.#db.exec('ROLLBACK');
        return 'limit';
      }
      if (this.#db.prepare('SELECT 1 FROM connectors WHERE user_id = ? AND name = ?').get(user, name)) {
        this.#db.exec('ROLLBACK');
        return 'taken';
      }
      const id = `cn_${randomSecret().slice(0, 12)}`;
      const token = `${CONNECTOR_TOKEN_PREFIX}${randomSecret()}`;
      const createdAt = this.#iso();
      this.#db.prepare('INSERT INTO connectors (id, user_id, name, hash, created_at) VALUES (?, ?, ?, ?, ?)').run(id, user, name, hashSecret(token), createdAt);
      this.#db.exec('COMMIT');
      return { id, token, createdAt };
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  /** A new token for the connector; the previous one stops at once. Null when there is no such connector. */
  newToken(user: string, id: string): string | null {
    const token = `${CONNECTOR_TOKEN_PREFIX}${randomSecret()}`;
    const changed = this.#db.prepare('UPDATE connectors SET hash = ?, first_used_at = NULL WHERE id = ? AND user_id = ?').run(hashSecret(token), id, user).changes;
    if (changed === 0) return null;
    this.#forgetReport(id);
    return token;
  }

  /** Removes the connector, its yes and its report; its tiles' files stay the workspace's. */
  remove(user: string, id: string): boolean {
    const removed = this.#db.prepare('DELETE FROM connectors WHERE id = ? AND user_id = ?').run(id, user).changes > 0;
    if (removed) {
      this.#keys.delete(id);
      this.#since.delete(id);
      this.#sweep(user);
    }
    return removed;
  }

  /** The connector a token acts for, and whether this is its first use; null too while its account is suspended. */
  lookup(token: string): { id: string; user: string; name: string; firstUse: boolean } | null {
    if (!CONNECTOR_TOKEN_PATTERN.test(token)) return null;
    const row = this.#db
      .prepare(`SELECT c.* FROM connectors c JOIN users u ON u.id = c.user_id WHERE c.hash = ? AND ${notSuspended('u')}`)
      .get(hashSecret(token)) as Raw | undefined;
    return row ? { id: row.id, user: row.user_id, name: row.name, firstUse: row.first_used_at === null } : null;
  }

  /** Whether `tokenHash` is still the connector's token, its account not suspended. */
  holds(id: string, tokenHash: string): boolean {
    return Boolean(this.#db.prepare(`SELECT 1 FROM connectors c JOIN users u ON u.id = c.user_id WHERE c.id = ? AND c.hash = ? AND ${notSuspended('u')}`).get(id, tokenHash));
  }

  /** The first use of the token, noted once: true for the one request that noted it. */
  noteFirstUse(id: string, tokenHash: string): boolean {
    return this.#db.prepare('UPDATE connectors SET first_used_at = ? WHERE id = ? AND hash = ? AND first_used_at IS NULL').run(this.#iso(), id, tokenHash).changes > 0;
  }

  // --- presence ---------------------------------------------------------------------------------

  /** The connector connected (true) or went away (false). */
  presence(id: string, online: boolean): void {
    const now = this.#iso();
    this.#db.prepare('UPDATE connectors SET last_seen_at = ? WHERE id = ?').run(now, id);
    if (online) this.#since.set(id, now);
    else {
      this.#since.delete(id);
      this.#keys.delete(id);
    }
  }

  since(id: string): string | null {
    return this.#since.get(id) ?? null;
  }

  // --- the connector's secrets -----------------------------------------------------------------

  /** The connector's report, checked already: names and times, and its key. Returns whether anything changed. */
  report(id: string, secrets: readonly { name: string; updatedAt: string }[], publicKey: PublicJwk): boolean {
    const before = JSON.stringify([this.secrets(id), this.#keys.get(id) ?? null]);
    const names = [...secrets].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map(({ name, updatedAt }) => ({ name, updatedAt }));
    this.#db
      .prepare(
        `INSERT INTO connector_secret_reports (connector_id, names, reported_at) VALUES (?, ?, ?)
         ON CONFLICT (connector_id) DO UPDATE SET names = excluded.names, reported_at = excluded.reported_at`,
      )
      .run(id, JSON.stringify(names), this.#iso());
    this.#keys.set(id, { kty: 'EC', crv: 'P-256', x: publicKey.x, y: publicKey.y });
    return JSON.stringify([this.secrets(id), this.#keys.get(id) ?? null]) !== before;
  }

  /** The names and times of the connector's last report; empty without one. */
  secrets(id: string): { name: string; updatedAt: string }[] {
    const row = this.#db.prepare('SELECT names FROM connector_secret_reports WHERE connector_id = ?').get(id) as { names: string } | undefined;
    if (!row) return [];
    try {
      const parsed = JSON.parse(row.names) as unknown;
      return Array.isArray(parsed) ? parsed.filter((e): e is { name: string; updatedAt: string } => typeof e?.name === 'string' && typeof e?.updatedAt === 'string') : [];
    } catch {
      return [];
    }
  }

  /** The key of the connector that is connected now, and no other. */
  publicKey(id: string): PublicJwk | null {
    return this.#since.has(id) ? (this.#keys.get(id) ?? null) : null;
  }

  #forgetReport(id: string): void {
    this.#db.prepare('DELETE FROM connector_secret_reports WHERE connector_id = ?').run(id);
    this.#keys.delete(id);
  }

  // --- a tile's files ----------------------------------------------------------------------------

  tileRun(user: string, widget: string): TileRunRow | null {
    const row = this.#db.prepare('SELECT * FROM tile_runs WHERE user_id = ? AND widget = ?').get(user, widget) as
      | { widget: string; connector: string; digest: string; commit_sha: string | null; bytes: number; uploaded_at: string }
      | undefined;
    return row ? { widget: row.widget, connector: row.connector, digest: row.digest, commit: row.commit_sha, bytes: row.bytes, uploadedAt: row.uploaded_at } : null;
  }

  /** What the hub has of each tile's files, by widget: its digest. */
  tileRuns(user: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const row of this.#db.prepare('SELECT widget, digest FROM tile_runs WHERE user_id = ? ORDER BY widget').all(user) as { widget: string; digest: string }[]) out[row.widget] = row.digest;
    return out;
  }

  /** The bytes all of the account's kept files take. */
  tileRunBytes(user: string): number {
    const dir = this.#dir(user);
    if (!dir) return 0;
    let total = 0;
    for (const name of safeList(dir)) {
      try {
        total += fs.lstatSync(path.join(dir, name)).size;
      } catch {
        // gone meanwhile
      }
    }
    return total;
  }

  /** Keeps the tile's files under their digest. Returns whether the digest changed. */
  setTileRun(user: string, widget: string, connector: string, files: readonly TileRunFile[], digest: string, commit: string | null, bytes: number): boolean {
    const dir = this.#dir(user);
    if (!dir) throw new Error(`not an account: ${user}`);
    const file = path.join(dir, `${digest}.json`);
    if (!fs.existsSync(file)) {
      fs.mkdirSync(dir, { recursive: true });
      const text = JSON.stringify({ files: files.map((f) => ({ path: f.path, exec: f.exec, content: f.bytes.toString('base64') })) });
      const temp = `${file}.${randomSecret().slice(0, 8)}.tmp`;
      fs.writeFileSync(temp, text, { mode: 0o600 });
      fs.renameSync(temp, file);
    }
    const before = this.tileRun(user, widget);
    this.#db
      .prepare(
        `INSERT INTO tile_runs (user_id, widget, connector, digest, commit_sha, bytes, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, widget) DO UPDATE SET connector = excluded.connector, digest = excluded.digest, commit_sha = excluded.commit_sha, bytes = excluded.bytes, uploaded_at = excluded.uploaded_at`,
      )
      .run(user, widget, connector, digest, commit, bytes, this.#iso());
    this.#sweep(user);
    return before?.digest !== digest || before.connector !== connector;
  }

  /** The tile no longer runs at a connector: its files go, unless a yes still names them. */
  dropTileRun(user: string, widget: string): boolean {
    const dropped = this.#db.prepare('DELETE FROM tile_runs WHERE user_id = ? AND widget = ?').run(user, widget).changes > 0;
    if (dropped) this.#sweep(user);
    return dropped;
  }

  /** The files kept under `digest`; null when there are none. */
  readFiles(user: string, digest: string): TileRunFile[] | null {
    const dir = this.#dir(user);
    if (!dir || !DIGEST_PATTERN.test(digest)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, `${digest}.json`), 'utf8')) as { files: { path: string; exec: boolean; content: string }[] };
      return parsed.files.map((f) => ({ path: f.path, exec: f.exec, bytes: Buffer.from(f.content, 'base64') }));
    } catch {
      return null;
    }
  }

  // --- the person's yes --------------------------------------------------------------------------

  approval(id: string, widget: string): Approval | null {
    const row = this.#db.prepare('SELECT * FROM tile_run_approvals WHERE connector_id = ? AND widget = ?').get(id, widget) as
      | { widget: string; digest: string; reaches: string; approved_at: string; approved_by: string }
      | undefined;
    return row ? approvalOf(row) : null;
  }

  approvals(id: string): Approval[] {
    return (this.#db.prepare('SELECT * FROM tile_run_approvals WHERE connector_id = ? ORDER BY widget').all(id) as { widget: string; digest: string; reaches: string; approved_at: string; approved_by: string }[]).map(approvalOf);
  }

  approve(user: string, id: string, widget: string, digest: string, reaches: Record<string, string>, by: string): void {
    this.#db
      .prepare(
        `INSERT INTO tile_run_approvals (connector_id, widget, digest, reaches, approved_at, approved_by) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (connector_id, widget) DO UPDATE SET digest = excluded.digest, reaches = excluded.reaches, approved_at = excluded.approved_at, approved_by = excluded.approved_by`,
      )
      .run(id, widget, digest, JSON.stringify(reaches), this.#iso(), by);
    this.#sweep(user);
  }

  withdraw(user: string, id: string, widget: string): boolean {
    const gone = this.#db.prepare('DELETE FROM tile_run_approvals WHERE connector_id = ? AND widget = ?').run(id, widget).changes > 0;
    if (gone) this.#sweep(user);
    return gone;
  }

  /**
   * Where a tile stands, from its published manifest (null when the published view has no such
   * widget or it does not name `runsAt`). `others` are the names of the published widgets that name
   * the same connector, for the limit of tiles per connector.
   */
  tileState(user: string, widget: string, manifest: WidgetManifest, others: readonly string[]): { connector: string; row: ConnectorRow | null; state: TileRunState } | null {
    const runsAt = manifest.runsAt;
    if (!runsAt) return null;
    const row = this.byName(user, runsAt.connector);
    if (!row) return { connector: runsAt.connector, row: null, state: 'no_connector' };
    if (runsAt.refused || !withinLimit(widget, others)) return { connector: runsAt.connector, row, state: 'refused' };
    const run = this.tileRun(user, widget);
    if (!run || run.connector !== runsAt.connector) return { connector: runsAt.connector, row, state: 'no_files' };
    const yes = this.approval(row.id, widget);
    if (!yes) return { connector: runsAt.connector, row, state: 'waits' };
    return { connector: runsAt.connector, row, state: yes.digest === run.digest ? 'approved' : 'changed' };
  }

  /** The account's files kept for a connector go where neither a tile nor a yes names them. */
  #sweep(user: string): void {
    const dir = this.#dir(user);
    if (!dir) return;
    const named = new Set<string>([
      ...(this.#db.prepare('SELECT digest FROM tile_runs WHERE user_id = ?').all(user) as { digest: string }[]).map((r) => r.digest),
      ...(this.#db.prepare('SELECT a.digest FROM tile_run_approvals a JOIN connectors c ON c.id = a.connector_id WHERE c.user_id = ?').all(user) as { digest: string }[]).map((r) => r.digest),
    ]);
    for (const name of safeList(dir)) {
      const digest = name.endsWith('.json') ? name.slice(0, -5) : '';
      if (named.has(digest)) continue;
      // A file being written now ends in .tmp and is younger than a minute: it stays.
      const full = path.join(dir, name);
      if (name.endsWith('.tmp')) {
        try {
          if (this.#now() - fs.statSync(full).mtimeMs < 60_000) continue;
        } catch {
          continue;
        }
      }
      fs.rmSync(full, { force: true });
    }
  }

  #dir(user: string): string | null {
    return USER_ID_PATTERN.test(user) ? path.join(this.#dataDir, 'users', user, 'tile-runs') : null;
  }
}

/** Whether `widget` is among the first MAX_CONNECTOR_TILES, by name, of the widgets that name its connector. */
function withinLimit(widget: string, others: readonly string[]): boolean {
  return [...new Set([...others, widget])].sort().indexOf(widget) < MAX_CONNECTOR_TILES;
}

function approvalOf(row: { widget: string; digest: string; reaches: string; approved_at: string; approved_by: string }): Approval {
  let reaches: Record<string, string> = {};
  try {
    const parsed = JSON.parse(row.reaches) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) reaches = Object.fromEntries(Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch {
    // A damaged row: no addresses, so nothing is reached.
  }
  return { widget: row.widget, digest: row.digest, reaches, at: row.approved_at, by: row.approved_by };
}

function safeList(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

// --- the addresses of the home network ------------------------------------------------------------

/** The ranges of a home network: IPv4 private and link-local, IPv6 unique local and link-local. */
const HOME_RANGES: readonly { v: 4 | 6; net: bigint; prefix: number }[] = [
  { v: 4, net: v4('10.0.0.0'), prefix: 8 },
  { v: 4, net: v4('172.16.0.0'), prefix: 12 },
  { v: 4, net: v4('192.168.0.0'), prefix: 16 },
  { v: 4, net: v4('169.254.0.0'), prefix: 16 },
  { v: 6, net: v6('fc00::')!, prefix: 7 },
  { v: 6, net: v6('fe80::')!, prefix: 10 },
];

function v4(text: string): bigint {
  return text.split('.').reduce((n, part) => (n << 8n) | BigInt(Number(part)), 0n);
}

function parseV4(text: string): bigint | null {
  const parts = text.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^(0|[1-9][0-9]{0,2})$/.test(p) && Number(p) <= 255)) return null;
  return v4(text);
}

function v6(text: string): bigint | null {
  if (!/^[0-9a-f:]+$/i.test(text) || text.includes(':::')) return null;
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (![...head, ...tail].every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  return groups.reduce((n, g) => (n << 16n) | BigInt(parseInt(g, 16)), 0n);
}

/**
 * Why `value` cannot be the address of a place in the home network; null when it can. One IPv4 or
 * IPv6 address, or a network in CIDR form, wholly inside a home range; no name.
 */
export function homeAddressProblem(value: unknown): string | null {
  const wrong = 'an address of the home network is one IPv4 or IPv6 address, or a network such as 192.168.1.0/24, inside 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16, fc00::/7 or fe80::/10';
  if (typeof value !== 'string' || value.length > 64) return wrong;
  const [address = '', prefixText, ...more] = value.trim().toLowerCase().split('/');
  if (more.length > 0) return wrong;
  const four = parseV4(address);
  const six = four === null ? v6(address) : null;
  if (four === null && six === null) return wrong;
  const bits = four !== null ? 32 : 128;
  let prefix = bits;
  if (prefixText !== undefined) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(prefixText) || Number(prefixText) > bits) return wrong;
    prefix = Number(prefixText);
  }
  const n = four ?? six!;
  const inside = HOME_RANGES.some((r) => r.v === (four !== null ? 4 : 6) && prefix >= r.prefix && n >> BigInt(bits - r.prefix) === r.net >> BigInt(bits - r.prefix));
  return inside ? null : wrong;
}
