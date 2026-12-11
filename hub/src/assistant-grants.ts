// Tables an assistant's run may write, as the hub keeps them.
//
// The builder asks (`bin/board db assistant-may <table> <rights>`): the hub asks the workspace what
// that table is (its identity, its columns, what reaches further from it) and keeps the question with
// what it was told. Only the person answers, on the page, and their yes names what they were shown:
// the rights and the table's identity; when the question changed meanwhile, the yes is refused. What
// the person allowed is bound to that identity, never to the name alone.
//
// The hub is the only keeper of what is allowed. Its list has a version that goes up with every change
// (an answer of the person's, a right taken back, a table that is no longer the one allowed), and it is
// sent to the runner at every connection, the empty list too, and after every change. The runner
// applies it and reports what holds, table by table, with the version it applied: until the reported
// version is the current one, the page says that the workspace has not confirmed the change yet. A
// table the workspace reports as another one now (dropped and made again, or another renamed into its
// place) becomes the person's question again, with what the workspace says it is now.

import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ASSISTANT_DB_PRIVILEGES, type AssistantDbGrant, type AssistantDbPrivilege, type AssistantGrantsResponse, type AssistantTableFacts } from './shared/types.ts';

export const ASSISTANT_TABLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const MAX_ASSISTANT_GRANTS_PER_USER = 200;

interface GrantRow {
  table_name: string;
  table_oid: number | null;
  privileges: string;
  wants: string | null;
  wants_oid: number | null;
  wants_facts: string | null;
  table_shape: string | null;
  previous_facts: string | null;
  requested_at: string | null;
  decided_at: string | null;
  held: number | null;
  held_reason: string | null;
  held_detail: string | null;
}

/** One table as the runner reports it after applying the list. */
export interface HeldReport {
  table: string;
  oid: number;
  held: boolean;
  reason?: string;
  detail?: string;
  now?: AssistantTableFacts;
}

/** What goes to the runner: the tables the person allowed, by name, identity and columns. */
interface AllowedTable {
  table: string;
  oid: number;
  privileges: AssistantDbPrivilege[];
  shape: string;
}

/**
 * The digest of a question as the page shows it: the rights asked for and everything the workspace said
 * of the table (identity, kind, columns with their types, rules, tables below it, other tables' keys). A
 * yes carries it back; another digest is another question.
 */
function questionDigest(wants: readonly AssistantDbPrivilege[], facts: AssistantTableFacts | null): string {
  const f = facts ?? ({} as AssistantTableFacts);
  const shown = {
    rights: [...wants],
    table: f.table ?? null,
    oid: f.oid ?? null,
    kind: f.kind ?? null,
    columns: (f.columns ?? []).map((c) => [c.name, c.type]),
    rules: f.rules ?? 0,
    children: f.children ?? [],
    cascades: (f.cascades ?? []).map((k) => [k.from, k.on, k.action]),
    shape: f.shape ?? null,
  };
  return createHash('sha256').update(JSON.stringify(shown)).digest('hex');
}

function privilegesOf(raw: string | null): AssistantDbPrivilege[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? ASSISTANT_DB_PRIVILEGES.filter((p) => parsed.includes(p)) : [];
  } catch {
    return [];
  }
}

function normalizePrivileges(raw: readonly string[]): AssistantDbPrivilege[] {
  const lower = raw.map((p) => p.toLowerCase());
  return ASSISTANT_DB_PRIVILEGES.filter((p) => lower.includes(p));
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

function factsOf(raw: string | null): AssistantTableFacts | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AssistantTableFacts;
  } catch {
    return null;
  }
}

function toGrant(row: GrantRow): AssistantDbGrant {
  const wants = row.wants === null ? null : privilegesOf(row.wants);
  const facts = factsOf(row.wants_facts);
  return {
    table: row.table_name,
    privileges: privilegesOf(row.privileges),
    oid: row.table_oid,
    wants,
    wantsOid: row.wants_oid,
    facts,
    wantsDigest: wants === null ? null : questionDigest(wants, facts),
    previousFacts: factsOf(row.previous_facts),
    requestedAt: row.requested_at,
    decidedAt: row.decided_at,
    held: row.held === null ? null : row.held === 1,
    reason: row.held_reason,
    detail: row.held_detail,
  };
}

const COLUMNS = 'table_name, table_oid, privileges, wants, wants_oid, wants_facts, table_shape, previous_facts, requested_at, decided_at, held, held_reason, held_detail';

export class AssistantGrantStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  #iso(): string {
    return new Date(this.#now()).toISOString();
  }

  list(user: string): AssistantDbGrant[] {
    const rows = this.#db.prepare(`SELECT ${COLUMNS} FROM assistant_db_grants WHERE user_id = ? ORDER BY table_name`).all(user) as unknown as GrantRow[];
    return rows.map(toGrant);
  }

  get(user: string, table: string): AssistantDbGrant | null {
    const row = this.#db.prepare(`SELECT ${COLUMNS} FROM assistant_db_grants WHERE user_id = ? AND table_name = ?`).get(user, table) as unknown as GrantRow | undefined;
    return row ? toGrant(row) : null;
  }

  /** The list's version and the last one the workspace confirmed. */
  versions(user: string): { version: number; confirmed: number; confirmedAt: string | null } {
    const row = this.#db.prepare('SELECT version, confirmed, confirmed_at FROM assistant_db_versions WHERE user_id = ?').get(user) as
      | { version: number; confirmed: number; confirmed_at: string | null }
      | undefined;
    return row ? { version: row.version, confirmed: row.confirmed, confirmedAt: row.confirmed_at } : { version: 0, confirmed: -1, confirmedAt: null };
  }

  /** Whether the account ever had a list (something allowed, or taken back): until then nothing can hold anywhere. */
  hasList(user: string): boolean {
    return this.#db.prepare('SELECT 1 FROM assistant_db_versions WHERE user_id = ?').get(user) !== undefined;
  }

  view(user: string): AssistantGrantsResponse {
    return { grants: this.list(user), ...this.versions(user) };
  }

  /** The list changed: a new version, which the workspace has not confirmed yet; what held is not known for it. */
  #bump(user: string): number {
    this.#db
      .prepare('INSERT INTO assistant_db_versions (user_id, version, confirmed) VALUES (?, 1, -1) ON CONFLICT (user_id) DO UPDATE SET version = version + 1')
      .run(user);
    this.#db.prepare('UPDATE assistant_db_grants SET held = NULL, held_reason = NULL, held_detail = NULL WHERE user_id = ?').run(user);
    return this.versions(user).version;
  }

  /** What is sent to the runner: the tables the person allowed, by name and identity, with the list's version. */
  allowed(user: string): { version: number; grants: AllowedTable[] } {
    const rows = this.#db.prepare("SELECT table_name, table_oid, privileges, table_shape FROM assistant_db_grants WHERE user_id = ? AND privileges <> '[]' AND table_oid IS NOT NULL AND table_shape IS NOT NULL ORDER BY table_name").all(user) as unknown as Array<{ table_name: string; table_oid: number; privileges: string; table_shape: string }>;
    const grants = rows.flatMap((r) => {
      const privileges = privilegesOf(r.privileges);
      return privileges.length > 0 ? [{ table: r.table_name, oid: r.table_oid, privileges, shape: r.table_shape }] : [];
    });
    return { version: this.versions(user).version, grants };
  }

  /**
   * The builder asks for `privileges` on `table`, which the workspace says is `facts` (it exists, with
   * that identity). Nothing is allowed by it; the person is asked. Already allowed as asked: nothing
   * changes, and the answer says so.
   */
  request(
    user: string,
    table: string,
    privileges: readonly AssistantDbPrivilege[],
    facts: AssistantTableFacts & { oid: number },
  ): { ok: true; grant: AssistantDbGrant; alreadyAllowed: boolean } | { ok: false; code: string; message: string } {
    const clean = normalizePrivileges(privileges);
    if (clean.length === 0) return { ok: false, code: 'invalid_privileges', message: 'name at least one right: insert, update or delete' };
    if (typeof facts.shape !== 'string') return { ok: false, code: 'unavailable', message: 'the workspace did not say what the table\'s columns are; its runner needs an update' };
    const existing = this.get(user, table);
    if (!existing) {
      const count = (this.#db.prepare('SELECT COUNT(*) AS n FROM assistant_db_grants WHERE user_id = ?').get(user) as { n: number }).n;
      if (count >= MAX_ASSISTANT_GRANTS_PER_USER) return { ok: false, code: 'too_many_grants', message: `at most ${MAX_ASSISTANT_GRANTS_PER_USER} tables per account` };
    }
    const shape = (this.#db.prepare('SELECT table_shape FROM assistant_db_grants WHERE user_id = ? AND table_name = ?').get(user, table) as { table_shape: string | null } | undefined)?.table_shape ?? null;
    if (existing && existing.oid === facts.oid && shape === facts.shape && same(existing.privileges, clean)) {
      if (existing.wants !== null) this.#db.prepare('UPDATE assistant_db_grants SET wants = NULL, wants_oid = NULL, wants_facts = NULL, requested_at = NULL WHERE user_id = ? AND table_name = ?').run(user, table);
      return { ok: true, grant: this.get(user, table)!, alreadyAllowed: true };
    }
    const now = this.#iso();
    if (existing) {
      this.#db
        .prepare('UPDATE assistant_db_grants SET wants = ?, wants_oid = ?, wants_facts = ?, requested_at = ? WHERE user_id = ? AND table_name = ?')
        .run(JSON.stringify(clean), facts.oid, JSON.stringify(facts), now, user, table);
    } else {
      this.#db
        .prepare("INSERT INTO assistant_db_grants (user_id, table_name, table_oid, privileges, wants, wants_oid, wants_facts, requested_at) VALUES (?, ?, NULL, '[]', ?, ?, ?, ?)")
        .run(user, table, JSON.stringify(clean), facts.oid, JSON.stringify(facts), now);
    }
    return { ok: true, grant: this.get(user, table)!, alreadyAllowed: false };
  }

  /**
   * The person's yes, to exactly what they were shown: the rights and the table's identity.
   * When the question changed meanwhile, nothing is allowed and the answer is the question as it is now.
   */
  approve(
    user: string,
    table: string,
    shown: { privileges: readonly AssistantDbPrivilege[]; oid: number; digest: string },
  ): { ok: true; grant: AssistantDbGrant } | { ok: false; code: 'no_question' | 'question_changed'; grant: AssistantDbGrant | null } {
    const existing = this.get(user, table);
    if (!existing || !existing.wants || existing.wants.length === 0 || existing.wantsOid === null || typeof existing.facts?.shape !== 'string') return { ok: false, code: 'no_question', grant: existing };
    if (!same(normalizePrivileges(shown.privileges), existing.wants) || shown.oid !== existing.wantsOid || shown.digest !== existing.wantsDigest) {
      return { ok: false, code: 'question_changed', grant: existing };
    }
    this.#db
      .prepare(
        'UPDATE assistant_db_grants SET privileges = wants, table_oid = wants_oid, table_shape = ?, allowed_facts = wants_facts, previous_facts = NULL, wants = NULL, wants_oid = NULL, wants_facts = NULL, decided_at = ? WHERE user_id = ? AND table_name = ?',
      )
      .run(existing.facts.shape, this.#iso(), user, table);
    this.#bump(user);
    return { ok: true, grant: this.get(user, table)! };
  }

  /** The person's no to a question; what was allowed before stays. */
  decline(user: string, table: string): { changed: boolean; remaining: AssistantDbGrant | null } {
    const existing = this.get(user, table);
    if (!existing || existing.wants === null) return { changed: false, remaining: existing };
    if (existing.privileges.length === 0) {
      this.#db.prepare('DELETE FROM assistant_db_grants WHERE user_id = ? AND table_name = ?').run(user, table);
      return { changed: true, remaining: null };
    }
    this.#db.prepare('UPDATE assistant_db_grants SET wants = NULL, wants_oid = NULL, wants_facts = NULL, requested_at = NULL WHERE user_id = ? AND table_name = ?').run(user, table);
    return { changed: true, remaining: this.get(user, table) };
  }

  /** The person takes back every right on `table` (and the question with it). */
  revoke(user: string, table: string): boolean {
    const info = this.#db.prepare('DELETE FROM assistant_db_grants WHERE user_id = ? AND table_name = ?').run(user, table);
    if (Number(info.changes) === 0) return false;
    this.#bump(user);
    return true;
  }

  /**
   * The runner's report of what holds for `version` of the list. A report for another version is
   * old (or early) and changes nothing. A table the workspace says is another one now becomes the
   * person's question again, with what it is now: the list changes, and `resend` says so.
   */
  report(user: string, version: number, results: readonly HeldReport[]): { taken: boolean; resend: boolean } {
    const current = this.versions(user);
    if (version !== current.version) return { taken: false, resend: false };
    let resend = false;
    const now = this.#iso();
    for (const r of results) {
      const grant = this.get(user, r.table);
      if (!grant || grant.oid !== r.oid || grant.privileges.length === 0) continue;
      if (!r.held && r.reason === 'changed' && r.now?.exists && typeof r.now.oid === 'number') {
        this.#db
          .prepare(
            "UPDATE assistant_db_grants SET wants = privileges, wants_oid = ?, wants_facts = ?, previous_facts = allowed_facts, requested_at = ?, privileges = '[]', table_oid = NULL, table_shape = NULL, allowed_facts = NULL WHERE user_id = ? AND table_name = ?",
          )
          .run(r.now.oid, JSON.stringify(r.now), now, user, r.table);
        resend = true;
        continue;
      }
      this.#db
        .prepare('UPDATE assistant_db_grants SET held = ?, held_reason = ?, held_detail = ? WHERE user_id = ? AND table_name = ?')
        .run(r.held ? 1 : 0, r.held ? null : (r.reason ?? 'failed'), r.held ? null : (r.detail ?? null), user, r.table);
    }
    this.#db.prepare('UPDATE assistant_db_versions SET confirmed = ?, confirmed_at = ? WHERE user_id = ?').run(version, now, user);
    if (resend) this.#bump(user);
    return { taken: true, resend };
  }
}
