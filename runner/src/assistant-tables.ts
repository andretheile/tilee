// The tables an assistant's run may write, from the runner's side.
//
// What the person allowed is the hub's: it sends its whole list at every connection of the runner,
// the empty list too, and again after every change (`db-assistant-grants`, with a version). The
// runner keeps the last list it was sent, in memory only, and has board-db apply it (board.sql's
// board.apply_assistant_grants, which takes every right of the assistant's first and opens only what
// is still the table the person allowed):
//
//   - when the list arrives;
//   - when the database becomes ready (a start of the database applies nothing of an earlier one,
//     so until the hub's list has come the assistant writes nothing; with a database made on first
//     need, the list waits here for it);
//   - after a builder's run, a script or a job has ended (whatever DDL they did is then looked at:
//     a table dropped and made again is no longer open, and the person is asked again);
//   - when the workspace goes over its allowance (then nothing is open: an assistant's writes count
//     like everyone's, and it may not write beyond the allowance) and when it is back under it.
//
// After each it reports to the hub what holds, table by table (PUT /api/workspace/assistant-grants,
// with the version it applied), so that the page can say whether the workspace has confirmed the
// person's last change. And it answers the hub's question about one table (`db-assistant-table`, on
// POST /api/workspace/assistant-answers/:id) with what the database says of it, for the person's
// question. Everything here comes from the hub or from board-db and is checked for its shape.

import { ASSISTANT_DB_PRIVILEGES } from '@tilee/rules/agent-words';
import type { Database } from './db.ts';
import type { AssistantTable } from './db.ts';
import type { TriggerResult } from './hub.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';

const TABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const MAX_TABLES = 200;
const REASONS = new Set(['invalid', 'gone', 'changed', 'not_a_table', 'has_rule', 'has_children', 'cascade', 'no_database', 'database_starting', 'over_allowance', 'failed']);
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** One table's state after the runner applied the list: whether it holds and, when not, why. */
interface AssistantResult {
  table: string;
  oid: number;
  held: boolean;
  reason?: string;
  detail?: string;
  now?: Record<string, unknown>;
}

interface AssistantTablesOptions {
  database: Database;
  hub: { request(method: string, route: string, body?: unknown, timeoutMs?: number): Promise<unknown> };
  /** Whether the workspace is over its allowance now. */
  over: () => boolean;
  log: Logger;
}

/** The hub's list as the runner takes it, or why it is not one. */
function parseList(raw: unknown): AssistantTable[] | string {
  if (!Array.isArray(raw) || raw.length > MAX_TABLES) return `"grants" must be a list of at most ${MAX_TABLES} tables`;
  const out: AssistantTable[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return 'each grant is { "table", "oid", "privileges" }';
    const { table, oid, privileges, shape } = item as Record<string, unknown>;
    if (typeof table !== 'string' || !TABLE_NAME.test(table)) return 'a grant names a table of letters, digits and underscores';
    if (typeof oid !== 'number' || !Number.isSafeInteger(oid) || oid <= 0 || oid >= 2 ** 32) return `the grant for ${table} has no identity`;
    if (!Array.isArray(privileges) || privileges.length === 0 || privileges.some((p) => !(ASSISTANT_DB_PRIVILEGES as readonly unknown[]).includes(p))) return `the grant for ${table} names insert, update or delete`;
    if (typeof shape !== 'string' || !/^[0-9a-f]{64}$/.test(shape)) return `the grant for ${table} names no columns`;
    if (seen.has(table)) return `${table} is named twice`;
    seen.add(table);
    out.push({ table, oid, privileges: ASSISTANT_DB_PRIVILEGES.filter((r) => privileges.includes(r)), shape });
  }
  return out;
}

/** board-db's answer for one table, as the hub may be told it. */
function result(raw: unknown): AssistantResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.table !== 'string' || !TABLE_NAME.test(r.table) || typeof r.held !== 'boolean') return null;
  const out: AssistantResult = { table: r.table, oid: typeof r.oid === 'number' && Number.isSafeInteger(r.oid) ? r.oid : 0, held: r.held };
  if (!r.held) {
    out.reason = typeof r.reason === 'string' && REASONS.has(r.reason) ? r.reason : 'failed';
    if (typeof r.detail === 'string') out.detail = r.detail.slice(0, 300);
    const now = table(r.now);
    if (now) out.now = now;
  }
  return out;
}

/** What board-db says of a table, as the hub may be told it: names, kinds and counts, nothing of its rows. */
function table(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Record<string, unknown>;
  if (typeof t.table !== 'string' || !TABLE_NAME.test(t.table) || typeof t.exists !== 'boolean') return null;
  if (!t.exists) return { table: t.table, exists: false };
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
  const columns = Array.isArray(t.columns)
    ? t.columns.slice(0, 200).flatMap((c) => (c && typeof c === 'object' && typeof (c as { name?: unknown }).name === 'string' ? [{ name: text((c as { name: string }).name, 128), type: text((c as { type?: unknown }).type, 64) }] : []))
    : [];
  const names = (v: unknown) => (Array.isArray(v) ? v.slice(0, 20).filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 128)) : []);
  const cascades = Array.isArray(t.cascades)
    ? t.cascades.slice(0, 20).flatMap((c) => {
        if (!c || typeof c !== 'object') return [];
        const k = c as Record<string, unknown>;
        return typeof k.from === 'string' && (k.on === 'delete' || k.on === 'update') && ['cascade', 'set null', 'set default'].includes(String(k.action))
          ? [{ from: k.from.slice(0, 128), on: k.on, action: String(k.action) }]
          : [];
      })
    : [];
  if (typeof t.oid !== 'number' || !Number.isSafeInteger(t.oid) || t.oid <= 0 || t.oid >= 2 ** 32) return null;
  return {
    table: t.table,
    exists: true,
    oid: t.oid,
    ...(typeof t.shape === 'string' && /^[0-9a-f]{64}$/.test(t.shape) ? { shape: t.shape } : {}),
    kind: text(t.kind, 40) || 'other',
    rows: typeof t.rows === 'number' && Number.isSafeInteger(t.rows) ? t.rows : -1,
    columns,
    rules: typeof t.rules === 'number' && Number.isSafeInteger(t.rules) ? t.rules : 0,
    children: names(t.children),
    cascades,
  };
}

export class AssistantTables {
  private readonly opts: AssistantTablesOptions;
  /** The hub's last list; null until it has sent one (the assistant then writes nothing). */
  private list: { version: number; grants: AssistantTable[] } | null = null;
  private running = false;
  private again = false;
  private wasOver: boolean;

  constructor(opts: AssistantTablesOptions) {
    this.opts = opts;
    this.wasOver = opts.over();
    opts.database.watch((event) => {
      if (event.kind === 'ready') this.changed('the database is ready');
      // What a builder's run, a script or a job did to the tables is looked at once it has ended.
      else if (event.user === 'work' || event.user === 'script' || event.user === 'job') this.changed(`${event.user} ended`);
    });
  }

  /** The allowance's use changed: applied again when the workspace went over it or came back under it. */
  usageChanged(): void {
    const over = this.opts.over();
    if (over === this.wasOver) return;
    this.wasOver = over;
    this.changed(over ? 'the workspace is over its allowance' : 'the workspace is back within its allowance');
  }

  /** `db-assistant-grants`: the hub's list. Answered at once; applied and reported on its own. */
  received(trigger: Record<string, unknown>): TriggerResult {
    const version = trigger.version;
    if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) return { ok: false, message: 'db-assistant-grants needs a "version"' };
    const grants = parseList(trigger.grants);
    if (typeof grants === 'string') return { ok: false, message: grants };
    // A list older than the one held is one that came late; it changes nothing.
    if (this.list && version < this.list.version) {
      this.opts.log.info('assistant-tables.older-list', { version, held: this.list.version });
      return { ok: true, message: '' };
    }
    this.list = { version, grants };
    this.changed('the hub sent its list');
    return { ok: true, message: '' };
  }

  /** Applies the last list again (one at a time; a change meanwhile applies once more after it). */
  changed(why: string): void {
    if (!this.list) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    void (async () => {
      try {
        do {
          this.again = false;
          await this.applyOnce(why);
        } while (this.again);
      } finally {
        this.running = false;
      }
    })();
  }

  private async applyOnce(why: string): Promise<void> {
    const list = this.list;
    if (!list) return;
    const { database, log } = this.opts;
    let results: AssistantResult[];
    const none = (reason: string, detail?: string) => list.grants.map((g) => ({ table: g.table, oid: g.oid, held: false, reason, ...(detail ? { detail } : {}) }));
    const state = database.state.state;
    if (state !== 'ready') {
      results = none(state === 'starting' ? 'database_starting' : 'no_database');
    } else {
      const over = this.opts.over();
      const answer = await database.assistant({ grants: over ? [] : list.grants });
      if (typeof answer.error === 'string') results = none('failed', answer.error.slice(0, 300));
      else if (over) results = none('over_allowance');
      else {
        const raw = Array.isArray(answer.results) ? answer.results : [];
        const parsed = raw.map(result).filter((r): r is AssistantResult => r !== null);
        // Every table of the list is answered for, once.
        results = list.grants.map((g) => parsed.find((r) => r.table === g.table) ?? { table: g.table, oid: g.oid, held: false, reason: 'failed', detail: 'board-db said nothing of it' });
      }
    }
    log.info('assistant-tables.applied', { why, version: list.version, tables: results.length, held: results.filter((r) => r.held).length });
    try {
      await this.opts.hub.request('PUT', '/api/workspace/assistant-grants', { version: list.version, results });
    } catch (error) {
      log.warn('assistant-tables.report-failed', { error: errorText(error) });
    }
  }

  /** `db-assistant-table`: what the database says of one table, answered on its own path. */
  async describe(trigger: Record<string, unknown>): Promise<TriggerResult> {
    const id = trigger.id;
    if (typeof id !== 'string' || !ID.test(id)) return { ok: false, message: 'a trigger needs a valid "id"' };
    const name = trigger.table;
    let body: Record<string, unknown>;
    if (typeof name !== 'string' || !TABLE_NAME.test(name)) body = { error: { code: 'invalid', message: 'not a table name' } };
    else {
      const state = this.opts.database.state;
      if (state.state !== 'ready') body = { error: { code: state.state === 'starting' ? 'database_starting' : 'no_database', message: state.message.slice(0, 300) } };
      else {
        const answer = await this.opts.database.assistant({ table: name });
        const facts = table(answer.table);
        body = facts ? { table: facts } : { error: { code: 'failed', message: typeof answer.error === 'string' ? answer.error.slice(0, 300) : 'board-db gave no answer' } };
      }
    }
    try {
      await this.opts.hub.request('POST', `/api/workspace/assistant-answers/${encodeURIComponent(id)}`, body);
    } catch (error) {
      this.opts.log.warn('assistant-tables.answer-failed', { error: errorText(error) });
    }
    return { ok: !('error' in body), message: '' };
  }
}
