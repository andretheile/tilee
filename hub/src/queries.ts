// A widget's queries: the hub asks the owner's runner, which runs the query
// from the manifest as the database's reading role, and passes the answer on.
//
// Who may ask is decided before anything here (db-api.ts, by the same check as for the
// widget's data); this part decides how much a workspace is asked, and keeps nothing it does not
// need:
//
// - Parameters are checked against their declared kinds first; nothing else reaches the runner.
// - An answer is kept in memory for 10 seconds (CACHE_MS) for the same SQL and parameters, and
//   asking again meanwhile gets it without asking the workspace; the same question that is on its
//   way is asked once. The memory for this is bounded for the whole hub (CACHE_MAX_BYTES).
// - The last answer of each query and set of parameters is kept on disk in the owner's data store
//   (store.ts), for as long as the query is in a snapshot, as a cache with a budget of its own; the
//   owner's own sets of parameters and visitors' sets apart. When the workspace cannot be reached (no
//   runner, no answer in time, or the runner says the database is unavailable), the widget gets
//   that answer with `stale: true` and its `asOf` time instead of an error.
// - Where the owner's workspace sleeps, everyone but the owner gets
//   the stored answer while it is younger than 15 minutes, also while the workspace is awake, with its
//   `asOf` to the quarter of an hour and no `stale`: when the workspace runs says when its owner had
//   their board open, and its answers say no more of it than that quarter of an hour.
// - At most 4 statements of one workspace run at once (RUNNING_MAX). Visitors (people a widget is
//   shared with, a page, a public link) together hold at most 2 of them (VISITORS_RUNNING_MAX) and
//   wait in a line of their own; the owner's own board may use all 4 and has its own line, and a freed
//   place goes to the owner's line first. Up to 16 wait in each
//   line for at most 2 seconds (QUEUE_MAX, QUEUE_WAIT_MS); beyond that a request gets the last
//   answer if there is one, else 429 `too_many_queries`.
// - Statements are counted per minute: the owner's own board in a table of its own (OWNER_PER_MINUTE),
//   so that nobody else can use it up, and everyone else per widget (VISITOR_WIDGET_PER_MINUTE) and
//   per owner, strangers (pages and public links) and people on lists apart (VISITORS_PER_MINUTE
//   each). Answers from memory are not counted; the public paths have their limit per client
//   address on top.
// - The hub waits for the runner at most the query's time limit plus 5 seconds (ANSWER_GRACE_MS)
//   from when the request came in, its time in the queue included; then the request is answered
//   and nothing is kept of it. An answer after that, an answer for an id the hub did not send to
//   that user, or a second answer, is refused, and so is an answer of the wrong shape or size.
// - Nothing of a query's rows is logged, and nothing but the last answer is stored.

import { createHash, randomUUID } from 'node:crypto';
import { RateLimiter } from './limiter.ts';
import type { DataStore } from './store.ts';
import type { TriggerHub } from './triggers.ts';
import {
  QUERY_ERROR_CODES,
  QUERY_LIMITS,
  QUERY_TEXT_MAX,
  type DbTable,
  type QueryAnswer,
  type QueryColumn,
  type QueryErrorCode,
  type QueryParam,
  type QueryParamKind,
  type WidgetQuery,
} from './shared/types.ts';

/** How long an answer is kept in memory and given again without asking the workspace. */
export const CACHE_MS = 10_000;
/** All answers in memory, for every user together, take at most this much. */
const CACHE_MAX_BYTES = 32 * 1024 * 1024;
/** Statements of one workspace at once, of them at most this many for visitors, and how many more may wait in each line, and how long. */
export const RUNNING_MAX = 4;
export const VISITORS_RUNNING_MAX = 2;
export const QUEUE_MAX = 16;
const QUEUE_WAIT_MS = 2000;
/** The hub waits for an answer at most the query's limit plus this, from when the request came in. */
const ANSWER_GRACE_MS = 5000;
/** Statements a minute that reach a workspace: the owner's own, everyone else's per widget, and per owner for strangers and for people on lists, each. */
const OWNER_PER_MINUTE = 300;
export const VISITOR_WIDGET_PER_MINUTE = 60;
export const VISITORS_PER_MINUTE = 200;
/** A look at the database (GET /api/db) waits at most this long, and the owner may ask this often. */
const INFO_WAIT_MS = 10_000;
const INFO_PER_MINUTE = 20;
/** The largest answer the hub takes from a runner: the 1 MB of rows, with room for JSON around them. */
export const ANSWER_MAX_BODY_BYTES = QUERY_LIMITS.bytes + 256 * 1024;
/** How deep a value in a row may be nested (a JSON column), and how long a column's name and type may be. */
const VALUE_DEPTH_MAX = 32;
const COLUMNS_MAX = 500;
const NAME_MAX = 128;
const TYPE_MAX = 64;
const MESSAGE_MAX = 1000;
const TABLES_MAX = 1000;

/** Whether a workspace has a database the board may ask. */
type QueryAvailability = { ok: true } | { ok: false; reason: 'not_protected' | 'no_database' | 'no_workspace' };

interface QueryHubOptions {
  triggers: TriggerHub;
  store: DataStore;
  available(owner: string): QueryAvailability;
  now?: () => number;
  /** How long the hub waits for an answer from when a request came in (tests shorten it): the limit plus ANSWER_GRACE_MS. */
  waitMs?: number;
  /**
   * A query with no stored answer while the owner's workspace sleeps may
   * wake it (the owner's own board always; viewers who are not the account at most once in 10 minutes
   * per workspace). True once the workspace is awake with its runner.
   */
  wake?: (owner: string, own: boolean) => Promise<boolean>;
  /**
   * Whether the owner's workspace sleeps on this server, so that an
   * answer to anyone but the owner could tell when the owner last had their board open. Then such an
   * answer is the stored one while that is younger than 15 minutes (VIEWER_ANSWER_MS), also while the
   * workspace is awake; its `asOf` is given to the quarter of an hour, rounded down; and it has no
   * `stale`. Where it is false (a server without sleeping), none of this applies.
   */
  sleeps?: (owner: string) => boolean;
}

/** A stored answer younger than this is what everyone but the owner gets, and their `asOf` is to this. */
const VIEWER_ANSWER_MS = 15 * 60_000;

/** An answer as everyone but the owner gets it where the workspace sleeps: its time to the quarter of an hour, and no `stale`. */
function forViewers(answer: QueryAnswer): QueryAnswer {
  const at = Date.parse(answer.asOf);
  const asOf = Number.isFinite(at) ? new Date(Math.floor(at / VIEWER_ANSWER_MS) * VIEWER_ANSWER_MS).toISOString() : answer.asOf;
  return { columns: answer.columns, rows: answer.rows, more: answer.more, asOf };
}

/**
 * Who asks: the owner's own board, a person the widget is shared with
 * (on a list, or everyone on the server), or a stranger (a page or a public link).
 */
export type QueryAsker = 'owner' | 'shared' | 'stranger';

/** One question to a workspace: the query as the snapshot the asker sees has it, and its checked parameters. */
interface QueryRequest {
  owner: string;
  widget: string;
  query: string;
  spec: WidgetQuery;
  params: QueryParam[];
  asker: QueryAsker;
}

/** The owner's own turns and line, or the visitors' together. */
type Lane = 'owner' | 'visitors';
const laneOf = (asker: QueryAsker): Lane => (asker === 'owner' ? 'owner' : 'visitors');

export type QueryFailure = {
  ok: false;
  status: 400 | 404 | 409 | 413 | 429 | 502 | 503 | 504;
  code: string;
  message: string;
};

/** `kept`: the answer is a stored one, not the workspace's of this moment (nor one of the last 10 seconds, CACHE_MS). */
export type QueryOutcome = { ok: true; answer: QueryAnswer; kept: boolean } | QueryFailure;

type Settled =
  | { kind: 'answer'; columns: QueryColumn[]; rows: unknown[][]; more: boolean }
  | { kind: 'info'; tables: DbTable[]; bytes: number; present: boolean }
  | { kind: 'error'; code: QueryErrorCode; message: string }
  /** No answer in time (or the hub closes). */
  | { kind: 'unreachable' }
  /** The runner went away before it answered (a stop, a restart): the workspace is offline. */
  | { kind: 'gone' }
  /** The runner answered in a shape or size the hub does not take. */
  | { kind: 'invalid'; message: string };

/** A request waiting in a line for its turn. */
interface Waiter {
  grant: (granted: boolean) => void;
  timer: NodeJS.Timeout;
}

interface Pending {
  owner: string;
  kind: 'query' | 'info';
  rows: number;
  timer: NodeJS.Timeout;
  resolve: (settled: Settled) => void;
}

interface Cached {
  owner: string;
  json: string;
  bytes: number;
  at: number;
}

/** What the runner may answer with (the block between hub and runner), checked before anything is kept. */
type AnswerResult = { ok: true } | { ok: false; status: 400 | 404; code: string; message: string };

const MESSAGES: Record<QueryErrorCode, string> = {
  timeout: 'the query took longer than 5 seconds',
  too_large: 'the answer is larger than 1 MB; ask for fewer columns or rows',
  sql_error: 'the database refused the query',
  unavailable: 'the workspace\'s database is not available right now',
};

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * The parameters a widget passed, checked against the kinds its query declares: exactly as many,
 * each a value of its kind or null. A date is "YYYY-MM-DD" or an ISO 8601 date and time with its
 * time zone. Returns the parameters as they go to the runner, or why not.
 */
export function checkParams(kinds: readonly QueryParamKind[], raw: unknown): { ok: true; params: QueryParam[] } | { ok: false; message: string } {
  const params = raw === undefined ? [] : raw;
  if (!Array.isArray(params)) return { ok: false, message: 'params must be a list of values, in the order of $1, $2, ...' };
  if (params.length !== kinds.length) {
    return { ok: false, message: `this query takes ${kinds.length} parameter${kinds.length === 1 ? '' : 's'}${kinds.length ? ` (${kinds.join(', ')})` : ''}, not ${params.length}` };
  }
  const out: QueryParam[] = [];
  for (let i = 0; i < kinds.length; i++) {
    const value: unknown = params[i];
    const kind = kinds[i]!;
    const where = `$${i + 1} (${kind})`;
    if (value === null) {
      out.push(null);
      continue;
    }
    switch (kind) {
      case 'text':
        if (typeof value !== 'string') return { ok: false, message: `${where} must be a text` };
        if (value.length > QUERY_TEXT_MAX) return { ok: false, message: `${where} has more than ${QUERY_TEXT_MAX} characters` };
        if (/\u0000/.test(value)) return { ok: false, message: `${where} must not contain a NUL character` };
        out.push(value);
        break;
      case 'number':
        if (typeof value !== 'number' || !Number.isFinite(value)) return { ok: false, message: `${where} must be a finite number` };
        out.push(value);
        break;
      case 'boolean':
        if (typeof value !== 'boolean') return { ok: false, message: `${where} must be true or false` };
        out.push(value);
        break;
      case 'date': {
        if (typeof value !== 'string') return { ok: false, message: `${where} must be a date such as "2026-11-27" or a date and time such as "2026-11-27T07:00:00Z"` };
        const day = DATE.exec(value);
        const valid = day
          ? (() => {
              const date = new Date(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3])));
              return date.getUTCFullYear() === Number(day[1]) && date.getUTCMonth() === Number(day[2]) - 1 && date.getUTCDate() === Number(day[3]);
            })()
          : DATE_TIME.test(value) && Number.isFinite(Date.parse(value));
        if (!valid) return { ok: false, message: `${where} must be a date such as "2026-11-27" or a date and time with its time zone, such as "2026-11-27T07:00:00Z"` };
        out.push(value);
        break;
      }
    }
  }
  return { ok: true, params: out };
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);

/** The hash that names a query's SQL in the kept answers. */
export function sqlHash(sql: string): string {
  return hash(`sql\n${sql}`);
}

/** Whether `value` is JSON nested at most `depth` deep (a row's cell; a JSON column may hold objects). */
function shallow(value: unknown, depth: number): boolean {
  if (value === null || typeof value !== 'object') return true;
  if (depth <= 0) return false;
  const stack: { value: unknown; depth: number }[] = [{ value, depth }];
  while (stack.length > 0) {
    const item = stack.pop()!;
    if (item.value === null || typeof item.value !== 'object') continue;
    if (item.depth <= 0) return false;
    const children = Array.isArray(item.value) ? item.value : Object.values(item.value as Record<string, unknown>);
    for (const child of children) if (child !== null && typeof child === 'object') stack.push({ value: child, depth: item.depth - 1 });
  }
  return true;
}

const cut = (text: string, max: number) => [...text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()].slice(0, max).join('');

function columnsOf(raw: unknown): QueryColumn[] | string {
  if (!Array.isArray(raw)) return 'columns must be a list of { "name", "type" }';
  if (raw.length > COLUMNS_MAX) return `at most ${COLUMNS_MAX} columns`;
  const columns: QueryColumn[] = [];
  for (const column of raw) {
    if (!column || typeof column !== 'object' || Array.isArray(column)) return 'a column is { "name", "type" }';
    const { name, type } = column as Record<string, unknown>;
    if (typeof name !== 'string' || typeof type !== 'string' || name.length > NAME_MAX || type.length > TYPE_MAX) {
      return `a column is { "name", "type" }, texts of at most ${NAME_MAX} and ${TYPE_MAX} characters`;
    }
    if (Object.keys(column).some((key) => key !== 'name' && key !== 'type')) return 'a column is { "name", "type" } and nothing else';
    columns.push({ name, type });
  }
  return columns;
}

/** A runner's answer to a query, or why it is not one. */
function parseQueryAnswer(raw: unknown, maxRows: number): Settled | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'expected { "columns", "rows", "more" } or { "error" }';
  const body = raw as Record<string, unknown>;
  if ('error' in body) {
    if (Object.keys(body).length !== 1) return 'an error answer is { "error": { "code", "message" } } and nothing else';
    const error = body.error as Record<string, unknown> | null;
    if (!error || typeof error !== 'object' || !(QUERY_ERROR_CODES as readonly unknown[]).includes(error.code)) {
      return `error.code is ${QUERY_ERROR_CODES.map((c) => `"${c}"`).join(', ')}`;
    }
    const message = typeof error.message === 'string' ? cut(error.message, MESSAGE_MAX) : '';
    return { kind: 'error', code: error.code as QueryErrorCode, message };
  }
  if (Object.keys(body).some((key) => !['columns', 'rows', 'more'].includes(key))) return 'an answer is { "columns", "rows", "more" } and nothing else';
  const columns = columnsOf(body.columns);
  if (typeof columns === 'string') return columns;
  if (!Array.isArray(body.rows)) return 'rows must be a list of rows';
  if (body.rows.length > maxRows) return `at most ${maxRows} rows`;
  for (const row of body.rows) {
    if (!Array.isArray(row) || row.length !== columns.length) return 'every row is a list with one value per column';
    for (const value of row) if (!shallow(value, VALUE_DEPTH_MAX)) return `a value is nested more than ${VALUE_DEPTH_MAX} deep`;
  }
  if (typeof body.more !== 'boolean') return 'more must be true or false';
  return { kind: 'answer', columns, rows: body.rows as unknown[][], more: body.more };
}

/** A runner's answer to a look at the database, or why it is not one. */
function parseInfoAnswer(raw: unknown): Settled | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'expected { "tables", "bytes" } or { "error" }';
  const body = raw as Record<string, unknown>;
  if ('error' in body) {
    const error = body.error as Record<string, unknown> | null;
    if (!error || typeof error !== 'object' || !(QUERY_ERROR_CODES as readonly unknown[]).includes(error.code)) return 'error.code is one of the codes of a query';
    return { kind: 'error', code: error.code as QueryErrorCode, message: typeof error.message === 'string' ? cut(error.message, MESSAGE_MAX) : '' };
  }
  if (Object.keys(body).some((key) => key !== 'tables' && key !== 'bytes' && key !== 'present')) return 'an answer is { "tables", "bytes" } and nothing else';
  if (body.present !== undefined && typeof body.present !== 'boolean') return 'present must be true or false';
  const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= -1 && value <= Number.MAX_SAFE_INTEGER;
  if (!count(body.bytes) || (body.bytes as number) < 0) return 'bytes must be a number of bytes';
  if (!Array.isArray(body.tables) || body.tables.length > TABLES_MAX) return `tables must be a list of at most ${TABLES_MAX} tables`;
  const tables: DbTable[] = [];
  for (const table of body.tables) {
    if (!table || typeof table !== 'object' || Array.isArray(table)) return 'a table is { "name", "columns", "rows", "bytes" }';
    const t = table as Record<string, unknown>;
    if (Object.keys(t).some((key) => !['name', 'columns', 'rows', 'bytes'].includes(key))) return 'a table is { "name", "columns", "rows", "bytes" } and nothing else';
    if (typeof t.name !== 'string' || !t.name || t.name.length > NAME_MAX) return `a table's name is a text of at most ${NAME_MAX} characters`;
    const columns = columnsOf(t.columns);
    if (typeof columns === 'string') return columns;
    if (!count(t.rows) || !count(t.bytes) || (t.bytes as number) < 0) return 'a table\'s rows and bytes are numbers';
    tables.push({ name: t.name, columns, rows: Math.round(t.rows as number), bytes: Math.round(t.bytes as number) });
  }
  return { kind: 'info', tables, bytes: Math.round(body.bytes as number), present: body.present !== false };
}

export class QueryHub {
  readonly #options: QueryHubOptions;
  readonly #now: () => number;
  readonly #pending = new Map<string, Pending>();
  /** Statements running now per owner, the owner's own and the visitors' apart. */
  readonly #running = new Map<string, { owner: number; visitors: number }>();
  /** The two lines per owner; a waiter is granted a place or told that there is none. */
  readonly #queues = new Map<string, Record<Lane, Waiter[]>>();
  readonly #cache = new Map<string, Cached>();
  #cacheBytes = 0;
  readonly #asking = new Map<string, Promise<QueryOutcome>>();
  readonly #ownerRate: RateLimiter;
  readonly #visitorWidgetRate: RateLimiter;
  readonly #sharedRate: RateLimiter;
  readonly #strangerRate: RateLimiter;
  readonly #infoRate: RateLimiter;

  constructor(options: QueryHubOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    // Tables that guard no password: a full one forgets its oldest entries (limiter.ts).
    this.#ownerRate = new RateLimiter(OWNER_PER_MINUTE, 60_000, this.#now, 10_000, 'forget');
    this.#visitorWidgetRate = new RateLimiter(VISITOR_WIDGET_PER_MINUTE, 60_000, this.#now, 10_000, 'forget');
    this.#sharedRate = new RateLimiter(VISITORS_PER_MINUTE, 60_000, this.#now, 10_000, 'forget');
    this.#strangerRate = new RateLimiter(VISITORS_PER_MINUTE, 60_000, this.#now, 10_000, 'forget');
    this.#infoRate = new RateLimiter(INFO_PER_MINUTE, 60_000, this.#now, 10_000, 'forget');
  }

  /** Whether the owner's workspace has a database the board may ask. */
  available(owner: string): QueryAvailability {
    return this.#options.available(owner);
  }

  /** How many answers the hub waits for now, and how many it keeps in memory (tests). */
  get waiting(): number {
    return this.#pending.size;
  }

  get cached(): { entries: number; bytes: number } {
    return { entries: this.#cache.size, bytes: this.#cacheBytes };
  }

  /** Statements of `owner` running now, the owner's own and the visitors' together (tests). */
  running(owner: string): number {
    const running = this.#running.get(owner);
    return running ? running.owner + running.visitors : 0;
  }

  /** Asks the owner's workspace one of a widget's queries, or answers from memory or the last answer kept. */
  async ask(request: QueryRequest): Promise<QueryOutcome> {
    const available = this.#options.available(request.owner);
    if (!available.ok) {
      return {
        ok: false,
        status: 409,
        code: 'no_database',
        message:
          available.reason === 'no_workspace'
            ? 'this board is kept on the hub and has no workspace, so it has no database'
            : available.reason === 'not_protected'
              ? 'this workspace has no database for widgets: it does not run with separate users yet'
              : 'this workspace has no database for widgets yet: its runner needs an update',
      };
    }
    const sql = sqlHash(request.spec.sql);
    const key = hash(`${sql}\n${JSON.stringify(request.params)}`);
    const cacheKey = `${request.owner}\n${key}`;
    // For everyone but the owner, where the workspace sleeps.
    const coarse = request.asker !== 'owner' && (this.#options.sleeps?.(request.owner) ?? false);
    const shown = (outcome: QueryOutcome): QueryOutcome => (coarse && outcome.ok ? { ...outcome, answer: forViewers(outcome.answer) } : outcome);
    const cached = this.#fresh(cacheKey);
    if (cached) return shown({ ok: true, answer: { ...(JSON.parse(cached.json) as Omit<QueryAnswer, 'stale'>), stale: false }, kept: false });
    if (coarse) {
      // The stored answer while it is younger than 15 minutes, whether the workspace is awake or not:
      // its age says nothing of when the owner had their board open.
      const kept = this.#options.store.lastAnswer(request.owner, request.widget, request.query, key, sql);
      const age = kept ? this.#now() - Date.parse(kept.asOf) : Infinity;
      if (kept && age >= 0 && age < VIEWER_ANSWER_MS) return shown({ ok: true, answer: { ...(JSON.parse(kept.json) as Omit<QueryAnswer, 'asOf' | 'stale'>), asOf: kept.asOf }, kept: true });
    }
    // The same question on its way is asked once, in each lane (a visitor's that waits for its turn
    // never holds up the owner); each asker passes its own access check after it.
    const askingKey = `${cacheKey}\n${laneOf(request.asker)}`;
    const asking = this.#asking.get(askingKey);
    if (asking) return shown(await asking);
    const started = this.#now();
    const outcome = this.#ask(request, sql, key, cacheKey, started).finally(() => this.#asking.delete(askingKey));
    this.#asking.set(askingKey, outcome);
    return shown(await outcome);
  }

  async #ask(request: QueryRequest, sql: string, key: string, cacheKey: string, asked: number): Promise<QueryOutcome> {
    let started = asked;
    const { owner } = request;
    const lane = laneOf(request.asker);
    const stale = (failure: QueryFailure): QueryOutcome => {
      const kept = this.#options.store.lastAnswer(owner, request.widget, request.query, key, sql);
      if (!kept) return failure;
      return { ok: true, answer: { ...(JSON.parse(kept.json) as Omit<QueryAnswer, 'asOf' | 'stale'>), asOf: kept.asOf, stale: true }, kept: true };
    };
    const counted =
      request.asker === 'owner'
        ? this.#ownerRate.take(owner)
        : this.#visitorWidgetRate.take(`${owner}\n${request.widget}`) && (request.asker === 'shared' ? this.#sharedRate : this.#strangerRate).take(owner);
    if (!counted) return stale({ ok: false, status: 429, code: 'too_many_queries', message: 'this widget asked its workspace too often; try again in a minute' });
    if (!this.#options.triggers.isOnline(owner)) {
      // The stored answer, with its time, when there is one; a sleeping
      // workspace is woken only for a question it has none for, and the wait counts apart.
      if (this.#options.store.lastAnswer(owner, request.widget, request.query, key, sql) || !this.#options.wake) return stale(offline());
      if (!(await this.#options.wake(owner, request.asker === 'owner'))) return stale(offline());
      started = this.#now();
    }
    const slot = await this.#acquire(owner, lane);
    if (!slot) return stale({ ok: false, status: 429, code: 'too_many_queries', message: 'the workspace is busy with other queries; try again in a moment' });
    let settled: Settled;
    try {
      const id = randomUUID();
      const deadline = started + (this.#options.waitMs ?? QUERY_LIMITS.ms + ANSWER_GRACE_MS);
      settled = await this.#wait(owner, id, 'query', QUERY_LIMITS.rows, Math.max(1, deadline - this.#now()), () =>
        this.#options.triggers.push(owner, { type: 'db-query', id, sql: request.spec.sql, params: request.params, limits: { ...QUERY_LIMITS } }),
      );
    } finally {
      this.#release(owner, lane);
    }
    switch (settled.kind) {
      case 'answer': {
        const asOf = new Date(this.#now()).toISOString();
        const answer = { columns: settled.columns, rows: settled.rows, more: settled.more };
        const json = JSON.stringify(answer);
        this.#remember(cacheKey, owner, JSON.stringify({ ...answer, asOf }));
        try {
          this.#options.store.keepAnswer(owner, request.widget, request.query, key, sql, json, asOf, lane === 'owner' ? 'owner' : 'visitor');
        } catch {
          // The widget gets its answer all the same; only the last answer for a restart is missing.
        }
        return { ok: true, answer: { ...answer, asOf, stale: false }, kept: false };
      }
      case 'error':
        switch (settled.code) {
          case 'sql_error':
            return { ok: false, status: 400, code: 'sql_error', message: settled.message || MESSAGES.sql_error };
          case 'timeout':
            return { ok: false, status: 504, code: 'timeout', message: MESSAGES.timeout };
          case 'too_large':
            return { ok: false, status: 413, code: 'too_large', message: MESSAGES.too_large };
          default:
            return stale({ ok: false, status: 503, code: 'unavailable', message: MESSAGES.unavailable });
        }
      case 'invalid':
        return stale({ ok: false, status: 502, code: 'bad_answer', message: 'the workspace answered in a way the board does not take' });
      case 'gone':
        // A query cut by the workspace's stop is answered as one asked of a
        // workspace that is offline (the stored answer, or 503).
        return stale(offline());
      default:
        return stale({ ok: false, status: 504, code: 'no_answer', message: 'the workspace did not answer in time' });
    }
  }

  /** What is in the owner's database: tables, columns, sizes (GET /api/db). */
  async info(owner: string): Promise<{ ok: true; tables: DbTable[]; bytes: number; present: boolean; asOf: string } | QueryFailure> {
    const available = this.#options.available(owner);
    if (!available.ok) return { ok: false, status: 409, code: 'no_database', message: available.reason };
    if (!this.#options.triggers.isOnline(owner)) return offline();
    if (!this.#infoRate.take(owner)) return { ok: false, status: 429, code: 'too_many_requests', message: 'try again in a minute' };
    const slot = await this.#acquire(owner, 'owner');
    if (!slot) return { ok: false, status: 429, code: 'too_many_queries', message: 'the workspace is busy with other queries; try again in a moment' };
    let settled: Settled;
    try {
      const id = randomUUID();
      settled = await this.#wait(owner, id, 'info', 0, this.#options.waitMs ?? INFO_WAIT_MS, () => this.#options.triggers.push(owner, { type: 'db-info', id }));
    } finally {
      this.#release(owner, 'owner');
    }
    if (settled.kind === 'info') return { ok: true, tables: settled.tables, bytes: settled.bytes, present: settled.present, asOf: new Date(this.#now()).toISOString() };
    if (settled.kind === 'error') return { ok: false, status: 503, code: 'unavailable', message: settled.message || MESSAGES.unavailable };
    if (settled.kind === 'gone') return offline();
    if (settled.kind === 'invalid') return { ok: false, status: 502, code: 'bad_answer', message: 'the workspace answered in a way the board does not take' };
    return { ok: false, status: 504, code: 'no_answer', message: 'the workspace did not answer in time' };
  }

  /**
   * The runner's answer to `id` (POST /api/workspace/db-answers/:id). Only the user the question was
   * sent to answers it, once, while the hub still waits.
   */
  answer(user: string, id: string, raw: unknown): AnswerResult {
    const pending = this.#pending.get(id);
    if (!pending || pending.owner !== user) return { ok: false, status: 404, code: 'unknown_query', message: 'the hub is not waiting for this answer: it was never asked, was answered already, or waited too long' };
    const parsed = pending.kind === 'query' ? parseQueryAnswer(raw, pending.rows) : parseInfoAnswer(raw);
    if (typeof parsed === 'string') {
      this.#settle(id, { kind: 'invalid', message: parsed });
      return { ok: false, status: 400, code: 'invalid_body', message: parsed };
    }
    this.#settle(id, parsed);
    return { ok: true };
  }

  /** An answer too large to read: the widget hears `too_large` at once. */
  tooLarge(user: string, id: string): void {
    const pending = this.#pending.get(id);
    if (pending && pending.owner === user) this.#settle(id, { kind: 'error', code: 'too_large', message: '' });
  }

  /** The runner went away: what it was asked is not answered any more. */
  offline(user: string): void {
    for (const [id, pending] of [...this.#pending]) if (pending.owner === user) this.#settle(id, { kind: 'gone' });
  }

  /** Forgets an owner's answers in memory (their snapshot changed: a query may read differently now). */
  forget(owner: string): void {
    for (const [key, entry] of [...this.#cache]) {
      if (entry.owner !== owner) continue;
      this.#cache.delete(key);
      this.#cacheBytes -= entry.bytes;
    }
  }

  close(): void {
    for (const id of [...this.#pending.keys()]) this.#settle(id, { kind: 'unreachable' });
    for (const lines of this.#queues.values()) {
      for (const waiter of [...lines.owner.splice(0), ...lines.visitors.splice(0)]) {
        clearTimeout(waiter.timer);
        waiter.grant(false);
      }
    }
    this.#queues.clear();
    this.#cache.clear();
    this.#cacheBytes = 0;
  }

  #wait(owner: string, id: string, kind: 'query' | 'info', rows: number, ms: number, send: () => boolean): Promise<Settled> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.#settle(id, { kind: 'unreachable' }), ms);
      timer.unref();
      this.#pending.set(id, { owner, kind, rows, timer, resolve });
      if (!send()) this.#settle(id, { kind: 'unreachable' });
    });
  }

  #settle(id: string, settled: Settled): void {
    const pending = this.#pending.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.#pending.delete(id);
    pending.resolve(settled);
  }

  /** Whether `lane` may take a place now: all 4 for the owner, at most 2 for the visitors together. */
  #free(running: { owner: number; visitors: number }, lane: Lane): boolean {
    if (running.owner + running.visitors >= RUNNING_MAX) return false;
    return lane === 'owner' || running.visitors < VISITORS_RUNNING_MAX;
  }

  /** A place among the statements of `owner` for `lane`, after a short wait in its own line; false when there is none. */
  #acquire(owner: string, lane: Lane): Promise<boolean> {
    const running = this.#running.get(owner) ?? { owner: 0, visitors: 0 };
    const lines = this.#queues.get(owner);
    if (this.#free(running, lane) && !(lines && lines[lane].length > 0)) {
      running[lane] += 1;
      this.#running.set(owner, running);
      return Promise.resolve(true);
    }
    const queues = lines ?? { owner: [], visitors: [] };
    const queue = queues[lane];
    if (queue.length >= QUEUE_MAX) return Promise.resolve(false);
    this.#queues.set(owner, queues);
    return new Promise((resolve) => {
      const waiter: Waiter = {
        grant: resolve,
        timer: setTimeout(() => {
          const at = queue.indexOf(waiter);
          if (at >= 0) queue.splice(at, 1);
          this.#dropEmptyLines(owner);
          resolve(false);
        }, QUEUE_WAIT_MS),
      };
      waiter.timer.unref();
      queue.push(waiter);
    });
  }

  /** Frees a place of `lane` and hands free places on: to the owner's line first, then the visitors'. */
  #release(owner: string, lane: Lane): void {
    const running = this.#running.get(owner) ?? { owner: 0, visitors: 0 };
    running[lane] = Math.max(0, running[lane] - 1);
    const lines = this.#queues.get(owner);
    for (const next of ['owner', 'visitors'] as const) {
      const queue = lines?.[next];
      while (queue && queue.length > 0 && this.#free(running, next)) {
        const waiter = queue.shift()!;
        clearTimeout(waiter.timer);
        running[next] += 1;
        waiter.grant(true);
      }
    }
    this.#dropEmptyLines(owner);
    if (running.owner + running.visitors > 0) this.#running.set(owner, running);
    else this.#running.delete(owner);
  }

  #dropEmptyLines(owner: string): void {
    const lines = this.#queues.get(owner);
    if (lines && lines.owner.length === 0 && lines.visitors.length === 0) this.#queues.delete(owner);
  }

  #fresh(key: string): Cached | null {
    this.#expire();
    return this.#cache.get(key) ?? null;
  }

  /** Answers older than CACHE_MS go; they were put in in order of time, so they are at the front. */
  #expire(): void {
    const cutoff = this.#now() - CACHE_MS;
    for (const [key, entry] of this.#cache) {
      if (entry.at > cutoff) break;
      this.#cache.delete(key);
      this.#cacheBytes -= entry.bytes;
    }
  }

  #remember(key: string, owner: string, json: string): void {
    const bytes = Buffer.byteLength(json, 'utf8');
    const previous = this.#cache.get(key);
    if (previous) {
      this.#cache.delete(key);
      this.#cacheBytes -= previous.bytes;
    }
    if (bytes > CACHE_MAX_BYTES) return;
    this.#expire();
    while (this.#cacheBytes + bytes > CACHE_MAX_BYTES) {
      const oldest = this.#cache.entries().next().value;
      if (!oldest) break;
      this.#cache.delete(oldest[0]);
      this.#cacheBytes -= oldest[1].bytes;
    }
    this.#cache.set(key, { owner, json, bytes, at: this.#now() });
    this.#cacheBytes += bytes;
  }
}

function offline(): QueryFailure {
  return { ok: false, status: 503, code: 'workspace_offline', message: 'the workspace is not connected' };
}
