// Sources that publish into an account from outside: what the hub keeps of
// them in its database (accounts.ts), and their tokens.
//
// A token is `bs_` and 43 url-safe characters from the system's random source (randomSecret: 32
// bytes). The hub keeps only its SHA-256: it is shown once, in the answer that made it, and nowhere
// else, never in a listing, a log, an error or the database. A token is looked up by its hash, and
// the hash found is compared with the one asked for in constant time once more (safeEqual), so that
// nothing about a stored hash can be timed. A source whose last day is over, or that was ended (its
// row is gone), answers exactly as a token that never existed: `byToken` gives null for all three.

import type { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { toldOf } from './account-ids.ts';
import type { AccountStore } from './accounts.ts';
import { hashSecret, randomSecret, safeEqual } from './secrets.ts';
import { zonedTime } from '@tilee/rules/wall-clock';
import {
  PUBLISH_LIMITS,
  SOURCE_ID_PATTERN,
  SOURCE_TOKEN_PATTERN,
  WIDGET_NAME_PATTERN,
  type PublishSource,
  type SourcePublish,
} from './shared/types.ts';

const SOURCE_TOKEN_PREFIX = 'bs_';
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/** What a publish path knows of the source of a token. */
export interface SourceRecord {
  id: string;
  user: string;
  name: string;
  widgets: string[];
  sites: string[];
  place: boolean;
  ends: string | null;
  endsAt: string | null;
  hash: string;
}

interface Row {
  id: string;
  user_id: string;
  name: string;
  token_hash: string;
  widgets: string;
  sites: string;
  place: number;
  ends: string | null;
  ends_at: string | null;
  created_at: string;
  created_by: string | null;
  last_at: string | null;
  last_kind: string | null;
  last_name: string | null;
  last_version: string | null;
  last_outcome: string | null;
  last_commit: string | null;
  last_message: string | null;
}

const names = (raw: string): string[] => {
  try {
    const list = JSON.parse(raw) as unknown;
    return Array.isArray(list) ? list.filter((n): n is string => typeof n === 'string' && WIDGET_NAME_PATTERN.test(n)) : [];
  } catch {
    return [];
  }
};

const recordOf = (row: Row): SourceRecord => ({
  id: row.id,
  user: row.user_id,
  name: row.name,
  widgets: names(row.widgets),
  sites: names(row.sites),
  place: row.place === 1,
  ends: row.ends,
  endsAt: row.ends_at,
  hash: row.token_hash,
});

interface MakeSource {
  name: string;
  widgets: string[];
  sites: string[];
  place: boolean;
  /** The last day it may publish, `YYYY-MM-DD`, or null. */
  ends: string | null;
  /** The person who makes it. */
  by: string;
}

type MakeOutcome = { ok: true; source: PublishSource; token: string } | { ok: false; code: 'source_exists' | 'too_many_sources' | 'invalid_end' };

/** The kinds the limits count: a widget and its data together, a site apart. */
export type CountedKind = 'widget' | 'site';

export class SourceStore {
  readonly #db: DatabaseSync;
  readonly #accounts: AccountStore;
  readonly #now: () => number;

  constructor(db: DatabaseSync, accounts: AccountStore, now: () => number = Date.now) {
    this.#db = db;
    this.#accounts = accounts;
    this.#now = now;
    // What a hub before this process said was on its way is not any more: it went with that process.
    this.#db.prepare(`UPDATE publish_sources SET last_outcome = 'lost' WHERE last_outcome = 'waiting'`).run();
  }

  #iso(ms = this.#now()): string {
    return new Date(ms).toISOString();
  }

  #zone(user: string): string {
    return this.#accounts.timezone(user) ?? 'UTC';
  }

  /** The moment after `ends`, the last day it may publish, in the account's time zone; null for a day that is no date. */
  #endsAt(user: string, ends: string): string | null {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ends);
    if (!match) return null;
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const check = new Date(Date.UTC(year, month - 1, day));
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
    const next = new Date(Date.UTC(year, month - 1, day + 1));
    return this.#iso(zonedTime(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, 0, this.#zone(user)));
  }

  /** A new source with its token, which is never kept and never shown again. */
  make(user: string, make: MakeSource): MakeOutcome {
    let endsAt: string | null = null;
    if (make.ends !== null) {
      endsAt = this.#endsAt(user, make.ends);
      // A day already over makes a source that could never publish.
      if (endsAt === null || Date.parse(endsAt) <= this.#now()) return { ok: false, code: 'invalid_end' };
    }
    const count = (this.#db.prepare('SELECT COUNT(*) AS n FROM publish_sources WHERE user_id = ?').get(user) as { n: number }).n;
    if (count >= PUBLISH_LIMITS.sourcesPerAccount) return { ok: false, code: 'too_many_sources' };
    if (this.#db.prepare('SELECT 1 FROM publish_sources WHERE user_id = ? AND name = ?').get(user, make.name)) return { ok: false, code: 'source_exists' };
    const id = `ps_${randomBytes(9).toString('base64url')}`;
    const token = `${SOURCE_TOKEN_PREFIX}${randomSecret()}`;
    this.#db
      .prepare(
        'INSERT INTO publish_sources (id, user_id, name, token_hash, widgets, sites, place, ends, ends_at, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, user, make.name, hashSecret(token), JSON.stringify(make.widgets), JSON.stringify(make.sites), make.place ? 1 : 0, make.ends, endsAt, this.#iso(), make.by);
    return { ok: true, source: this.view(this.#row(user, id)!), token };
  }

  #row(user: string, id: string): Row | null {
    return (this.#db.prepare('SELECT * FROM publish_sources WHERE id = ? AND user_id = ?').get(id, user) as Row | undefined) ?? null;
  }

  /** The account's sources, oldest first. */
  list(user: string): PublishSource[] {
    return (this.#db.prepare('SELECT * FROM publish_sources WHERE user_id = ? ORDER BY created_at, id').all(user) as unknown as Row[]).map((row) => this.view(row));
  }

  /** Ends a source: its row goes, and its token is unknown from now on. What it published stays. */
  end(user: string, id: string): boolean {
    if (!SOURCE_ID_PATTERN.test(id)) return false;
    return this.#db.prepare('DELETE FROM publish_sources WHERE id = ? AND user_id = ?').run(id, user).changes > 0;
  }

  /**
   * The source of a token, or null for every token that does not work: one of another form, one
   * that never existed, one whose source was ended, and one whose last day is over.
   */
  byToken(token: string): SourceRecord | null {
    if (!SOURCE_TOKEN_PATTERN.test(token)) return null;
    const hash = hashSecret(token);
    const row = this.#db.prepare('SELECT * FROM publish_sources WHERE token_hash = ?').get(hash) as Row | undefined;
    if (!row || !safeEqual(row.token_hash, hash)) return null;
    if (row.ends_at !== null && Date.parse(row.ends_at) <= this.#now()) return null;
    return recordOf(row);
  }

  /** Whether the source of `record` still works this moment, unchanged (asked again at the moment of a write). */
  holds(record: SourceRecord): boolean {
    const row = this.#db.prepare('SELECT * FROM publish_sources WHERE id = ?').get(record.id) as Row | undefined;
    if (!row || row.token_hash !== record.hash || row.user_id !== record.user) return false;
    return row.ends_at === null || Date.parse(row.ends_at) > this.#now();
  }

  /**
   * One more publish of `kind`, if the source has room in its hour and the
   * account in its day; counted then. Otherwise how long until the oldest that is in the way leaves
   * its window, in milliseconds.
   */
  take(record: SourceRecord, kind: CountedKind): { ok: true } | { ok: false; retryAfterMs: number } {
    const now = this.#now();
    const perHour = kind === 'site' ? PUBLISH_LIMITS.sitesPerHour : PUBLISH_LIMITS.widgetsPerHour;
    const perDay = kind === 'site' ? PUBLISH_LIMITS.sitesPerDay : PUBLISH_LIMITS.widgetsPerDay;
    this.#db.prepare('DELETE FROM publish_log WHERE at <= ?').run(this.#iso(now - DAY_MS));
    const hour = this.#db
      .prepare('SELECT at FROM publish_log WHERE source_id = ? AND kind = ? AND at > ? ORDER BY at')
      .all(record.id, kind, this.#iso(now - HOUR_MS)) as { at: string }[];
    if (hour.length >= perHour) return { ok: false, retryAfterMs: Math.max(1000, Date.parse(hour[hour.length - perHour]!.at) + HOUR_MS - now) };
    const day = this.#db
      .prepare('SELECT at FROM publish_log WHERE user_id = ? AND kind = ? AND at > ? ORDER BY at')
      .all(record.user, kind, this.#iso(now - DAY_MS)) as { at: string }[];
    if (day.length >= perDay) return { ok: false, retryAfterMs: Math.max(1000, Date.parse(day[day.length - perDay]!.at) + DAY_MS - now) };
    this.#db.prepare('INSERT INTO publish_log (user_id, source_id, kind, at) VALUES (?, ?, ?, ?)').run(record.user, record.id, kind, this.#iso(now));
    return { ok: true };
  }

  /** The bytes of published widgets and sites the account took in the last day (as they arrived). */
  bytesToday(user: string): number {
    const row = this.#db.prepare("SELECT COALESCE(SUM(bytes), 0) AS n FROM publish_log WHERE user_id = ? AND kind = 'bytes' AND at > ?").get(user, this.#iso(this.#now() - DAY_MS)) as { n: number };
    return row.n;
  }

  /** How long until the account's day has room again: when its oldest bytes leave the day. */
  bytesOpenInMs(user: string, limit: number): number {
    const rows = this.#db.prepare("SELECT at, bytes FROM publish_log WHERE user_id = ? AND kind = 'bytes' AND at > ? ORDER BY at").all(user, this.#iso(this.#now() - DAY_MS)) as { at: string; bytes: number }[];
    let left = rows.reduce((sum, r) => sum + r.bytes, 0);
    for (const row of rows) {
      left -= row.bytes;
      if (left < limit) return Math.max(1000, Date.parse(row.at) + DAY_MS - this.#now());
    }
    return 60_000;
  }

  /** A widget's or a site's bytes as they arrived, whole or not, counted toward the account's day. */
  addBytes(record: SourceRecord, bytes: number): void {
    if (bytes <= 0) return;
    this.#db.prepare("INSERT INTO publish_log (user_id, source_id, kind, at, bytes) VALUES (?, ?, 'bytes', ?, ?)").run(record.user, record.id, this.#iso(), bytes);
  }

  /** What the source last did, for Settings. A source ended meanwhile notes nothing. */
  note(record: SourceRecord, last: Omit<SourcePublish, 'at'> & { at?: string }): void {
    this.#db
      .prepare(
        'UPDATE publish_sources SET last_at = ?, last_kind = ?, last_name = ?, last_version = ?, last_outcome = ?, last_commit = ?, last_message = ? WHERE id = ? AND user_id = ?',
      )
      .run(last.at ?? this.#iso(), last.kind, last.name, last.version, last.outcome, last.commit, last.message, record.id, record.user);
  }

  /** A source as Settings lists it: never its token, nor its hash. */
  view(row: Row): PublishSource {
    const by = row.created_by ? this.#accounts.user(row.created_by) : null;
    const last: SourcePublish | null =
      row.last_at && row.last_kind && row.last_name && row.last_outcome
        ? {
            at: row.last_at,
            kind: row.last_kind as SourcePublish['kind'],
            name: row.last_name,
            version: row.last_version,
            outcome: row.last_outcome,
            commit: row.last_commit,
            message: row.last_message,
          }
        : null;
    return {
      id: row.id,
      name: row.name,
      widgets: names(row.widgets),
      sites: names(row.sites),
      place: row.place === 1,
      ends: row.ends,
      ended: row.ends_at !== null && Date.parse(row.ends_at) <= this.#now(),
      createdAt: row.created_at,
      createdBy: by ? toldOf(by) : null,
      last,
    };
  }
}
