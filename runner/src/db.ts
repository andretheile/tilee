// The workspace's database, from the runner's side.
//
// The server runs as `db` under its supervisor (runner/exec/board-db), which the start program
// started with one end of a socket pair; the runner holds the other end. On it the supervisor says
// whether the database is starting, ready, failed (there is none in this start, and why) or ended
// (the server stopped after it was ready: the runner then exits, and the container restarts), and
// the runner asks it to end every session of a user when a run, a script or a job of that user has
// ended, to stop the server before the container stops, and to apply the person's tables for the
// assistant and to say what a table is, both as `db` by board.sql's own functions
// (assistant-tables.ts decides when).
//
// The runner itself connects as `runner`, whose sessions act as board_ro, for three things only:
// a widget's read-only query that the hub asks for (`db-query`), the page's view of what is in the
// database (`db-info`), and the database's size for the allowance. It runs nothing else for the
// hub. A query of the hub is run only when it is one statement (the server's own parser
// refuses more than one in the extended protocol), starts with SELECT, WITH, VALUES or TABLE, and
// returns rows, and then in a read-only transaction whose first snapshot is taken before it (so it
// cannot switch the transaction to read-write), as board_ro (which may only read), with the limits
// of the trigger: the statement's time on the server and on the runner's clock, a row limit (more:
// true beyond it), and a byte limit that stops reading as soon as it is passed.
//
// In a container the connection goes through `board_exec.py pipe`, which first checks that the
// listener is the database server's own user; without users (tests) the
// caller says how to connect.

import { spawn } from 'node:child_process';
import net from 'node:net';
import { Duplex } from 'node:stream';
import { EXEC_SCRIPT } from './exec.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import { PgClient, PgError, PgTooLarge, TYPE_NAMES, jsonValue, queryProblem, textParams, type Column } from './pg.ts';

export type DbState =
  | { state: 'none'; message: string }
  | { state: 'absent'; message: string }
  | { state: 'starting'; message: string }
  | { state: 'ready'; message: string }
  | { state: 'failed'; message: string }
  | { state: 'ended'; message: string };

export type DbErrorCode = 'timeout' | 'too_large' | 'sql_error' | 'unavailable';
export type DbAnswer =
  | { columns: Array<{ name: string; type: string }>; rows: unknown[][]; more: boolean }
  | { error: { code: DbErrorCode; message: string } };
export type DbInfo =
  | { tables: Array<{ name: string; columns: Array<{ name: string; type: string }>; rows: number; bytes: number }>; bytes: number; present?: boolean }
  | { error: { code: DbErrorCode; message: string } };

interface QueryLimits {
  ms: number;
  rows: number;
  bytes: number;
}

/** What a widget query may at most take, whatever the trigger asks. */
const QUERY_MAX: QueryLimits = { ms: 30_000, rows: 5000, bytes: 1024 * 1024 };
const QUERY_MIN: QueryLimits = { ms: 100, rows: 1, bytes: 1024 };
/** Queries of the hub run side by side, at most this many (the role runner may hold 5 sessions). */
const PARALLEL = 3;
const MESSAGE_MAX = 300;
/** The hub's limits on an answer: columns, and their names and types (128 and 64 characters). */
const MAX_COLUMNS = 500;

/** The trigger's limits, each within what the runner allows; a missing one is the widget limit. */
export function clampLimits(limits: unknown): QueryLimits {
  const l = (limits && typeof limits === 'object' ? limits : {}) as Record<string, unknown>;
  const pick = (key: keyof QueryLimits, fallback: number) => {
    const v = l[key];
    const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : fallback;
    return Math.min(QUERY_MAX[key], Math.max(QUERY_MIN[key], n));
  };
  return { ms: pick('ms', 5000), rows: pick('rows', QUERY_MAX.rows), bytes: pick('bytes', QUERY_MAX.bytes) };
}

/** One table the person allowed the assistant to write, by its name and its identity (the server's oid). */
export interface AssistantTable {
  table: string;
  oid: number;
  privileges: Array<'insert' | 'update' | 'delete'>;
  /** The digest of the columns and their types the person saw (board.assistant_shape). */
  shape: string;
}

/** What the runner asks board-db for the assistant, and what changes it hears of. */
export type AssistantRequest = { grants: readonly AssistantTable[] } | { table: string };
export type DatabaseEvent = { kind: 'ready' } | { kind: 'sessions-ended'; user: string };

/** The database as the rest of the runner sees it. */
export interface Database {
  readonly state: DbState;
  /** Resolves once the database is ready or there is none, or after `ms`. */
  settled(ms: number): Promise<void>;
  /**
   * Makes and starts the database when it has not been created yet, once,
   * deduplicating concurrent callers. No-op when already ready.
   */
  ensure(): Promise<{ ok: boolean; error?: string }>;
  query(sql: unknown, params: unknown, limits: unknown): Promise<DbAnswer>;
  info(): Promise<DbInfo>;
  /** The database's size in bytes (pg_database_size), 0 when absent, or null when it cannot be asked. */
  size(): Promise<number | null>;
  /** Every session of `user` is ended (nothing without a database). */
  endSessions(user: string): Promise<void>;
  /**
   * board-db applies the person's tables for the assistant (`grants`: its answer
   * has `results`) or says what a table is (`table`: its answer has `table`); `error` when it cannot.
   */
  assistant(request: AssistantRequest): Promise<Record<string, unknown>>;
  /** Told when the database becomes ready, and after the sessions of a user were ended. */
  watch(fn: (event: DatabaseEvent) => void): void;
  /**
   * A project's schema, named as the project, made by the database's own user (nobody else may make
   * a schema) and given to the project's owner role (proj_<name>); the reading roles read it.
   * Rejects with why when it cannot; nothing without a database.
   */
  createSchema?(name: string): Promise<void>;
  /**
   * A project slot bound to that project's schema, or to none (null): its user (project<slot>) acts
   * as the schema's owner role, its command user (projcmd<slot>) holds the schema's rows. Nothing
   * without a ready database (the database keeps the binding over its starts). Never fails: the log
   * says it.
   */
  bindSlot?(slot: number, schema: string | null): Promise<void>;
  /** Stops the server cleanly, before the container stops. */
  stop(): Promise<void>;
  /** Called once when the server ended after it was ready. */
  onEnded(fn: (message: string) => void): void;
  /** Called whenever the database's state changes (e.g. absent -> ready or ready -> absent). */
  onStateChange?(fn: (state: DbState) => void): void;
  /**
   * Whether the workspace has a database: false while it has none, also while one is
   * being made or after its making failed; true otherwise.
   */
  readonly hasDatabase?: boolean;
}

/** No database: tests, a runner outside a container. */
export const NO_DATABASE: Database = {
  state: { state: 'none', message: 'this workspace has no database' },
  settled: async () => {},
  ensure: async () => ({ ok: false, error: 'this workspace has no database' }),
  query: async () => ({ error: { code: 'unavailable', message: 'This workspace has no database.' } }),
  info: async () => ({ error: { code: 'unavailable', message: 'This workspace has no database.' } }),
  size: async () => null,
  endSessions: async () => {},
  assistant: async () => ({ error: 'this workspace has no database' }),
  watch: () => {},
  createSchema: async () => {},
  bindSlot: async () => {},
  stop: async () => {},
  onEnded: () => {},
  onStateChange: () => {},
};

interface DatabaseLinkOptions {
  /** The runner's end of the socket pair to the supervisor. */
  channel: Duplex;
  /** A new connection to the server's socket. */
  open: () => Promise<Duplex>;
  /** The login role the runner connects as. */
  user?: string;
  log: Logger;
}

/** In a container: the server's socket, through the pipe that checks its listener first. */
export function pipeTo(socketPath: string, python = '/usr/bin/python3', script = EXEC_SCRIPT): () => Promise<Duplex> {
  return async () => {
    const child = spawn(python, ['-I', script, 'pipe', socketPath], { cwd: '/', env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let err = '';
    child.stderr.setEncoding('utf8').on('data', (c: string) => (err += c));
    const stream = Duplex.from({ readable: child.stdout, writable: child.stdin } as unknown as Parameters<typeof Duplex.from>[0]);
    child.on('close', (code) => {
      if (code) stream.destroy(new Error(err.trim().replace(/^board-pipe: /, '') || `the database's socket cannot be reached (exit ${code})`));
    });
    child.on('error', (error) => stream.destroy(error));
    stream.on('close', () => child.kill('SIGTERM'));
    return stream;
  };
}

/** Without users (tests): a plain connection to a socket. */
export function socketAt(socketPath: string): () => Promise<Duplex> {
  return () =>
    new Promise((resolve, reject) => {
      const s = net.connect(socketPath);
      s.once('connect', () => resolve(s));
      s.once('error', reject);
    });
}

const SESSION = { application_name: 'board-runner', TimeZone: 'UTC', DateStyle: 'ISO, YMD', IntervalStyle: 'iso_8601', client_encoding: 'UTF8', search_path: 'public' };

function answerError(code: DbErrorCode, message: string): { error: { code: DbErrorCode; message: string } } {
  return { error: { code, message: message.slice(0, MESSAGE_MAX) } };
}

/** What the hub hears of a failure. */
function asAnswer(error: unknown): { error: { code: DbErrorCode; message: string } } {
  if (error instanceof PgTooLarge) return answerError('too_large', 'The answer is larger than the query may give.');
  if (error instanceof PgError) {
    if (error.code === '57014') return answerError('timeout', 'The query took longer than it may.');
    if (error.code === '25006') return answerError('sql_error', `The query tried to change something; a widget's query only reads (${error.message}).`);
    if (/^(08|53|57P|3D)/.test(error.code) || error.code === '28000') return answerError('unavailable', `The database cannot be reached: ${error.message}`);
    return answerError('sql_error', error.message);
  }
  return answerError('unavailable', `The database cannot be reached: ${errorText(error)}`);
}

class TooLarge extends Error {}

/** The function in PostgreSQL's refusal to run one ("permission denied for function <name>"), or null. */
function closedFunction(error: unknown): string | null {
  if (!(error instanceof PgError) || error.code !== '42501') return null;
  return /^permission denied for function ([^\0]{1,63})$/.exec(error.message)?.[1] ?? null;
}

/**
 * PostgreSQL's own words first, then what they mean here. A function the
 * workspace made (`own`) is closed to the queries of widgets until the builder opens it, which the
 * sentence says how, within the 300 characters of an answer: with the name twice while it is short,
 * else with "…" where the name would stand the second time. One of the system's or of an extension
 * is closed to them, and that is all: nobody here opens it.
 */
export function closedFunctionMessage(name: string, own: boolean): string {
  const base = `permission denied for function ${name}: it is closed to the queries of widgets`;
  if (!own) return `${base}.`;
  const full = `${base} until the builder opens it with GRANT EXECUTE ON FUNCTION ${name}(<argument types>) TO board_ro, never for one that runs text it is given (manual/storage.md)`;
  if (full.length <= MESSAGE_MAX) return full;
  return `${base} until the builder opens it with GRANT EXECUTE ON FUNCTION … TO board_ro (manual/storage.md), never for one that runs text it is given`;
}

/**
 * Whether a function of that name is one the workspace made: board_rw's, outside the system's
 * schemas. Asked on the refused statement's own connection, after its transaction is rolled back,
 * as board_ro (which reads the catalog); every operator named with its schema, the name as an
 * E'…' constant. One more round trip, on this refusal only; when it fails, the answer gives no advice.
 */
async function isWorkspaceFunction(client: PgClient, name: string): Promise<boolean> {
  const literal = `E'${name.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
  try {
    const results = await client.simple(
      'ROLLBACK; SELECT 1 FROM pg_catalog.pg_proc p ' +
        `WHERE p.proname OPERATOR(pg_catalog.=) ${literal} ` +
        "AND p.proowner OPERATOR(pg_catalog.=) (SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname OPERATOR(pg_catalog.=) 'board_rw') " +
        "AND p.pronamespace OPERATOR(pg_catalog.<>) ALL (ARRAY['pg_catalog'::pg_catalog.regnamespace, 'information_schema'::pg_catalog.regnamespace]) LIMIT 1",
    );
    return (results[0] ?? []).length > 0;
  } catch {
    return false;
  }
}

export class DatabaseLink implements Database {
  private current: DbState = { state: 'starting', message: 'the database is starting' };
  private readonly opts: DatabaseLinkOptions;
  private readonly waiters: Array<() => void> = [];
  private readonly replies = new Map<number, (msg: Record<string, unknown>) => void>();
  private nextId = 1;
  private ended: ((message: string) => void) | null = null;
  private readonly stateListeners: Array<(state: DbState) => void> = [];
  private endedOnce = false;
  private active = 0;
  private readonly queue: Array<() => void> = [];
  private stopping = false;
  private readonly watchers: Array<(event: DatabaseEvent) => void> = [];
  private ensuring: Promise<{ ok: boolean; error?: string }> | null = null;
  /** The supervisor's end of the channel is gone: nothing more can be asked. */
  private gone = false;
  /**
   * Whether the workspace has a database (a cluster on its volume), as far as the
   * supervisor's states tell: false from "absent" until "ready", so that a database being made, or
   * one whose making failed, is not counted as there; null until known.
   */
  private present: boolean | null = null;

  constructor(opts: DatabaseLinkOptions) {
    this.opts = opts;
    let buffer = '';
    opts.channel.setEncoding('utf8');
    opts.channel.on('data', (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        this.onMessage(msg);
      }
    });
    const gone = () => {
      this.gone = true;
      for (const reply of this.replies.values()) reply({ error: 'the database supervisor went away' });
      this.replies.clear();
      if (this.current.state === 'ready') this.setState({ state: 'ended', message: 'the database server ended' });
      else if (this.current.state === 'starting' || this.current.state === 'absent') {
        this.setState({ state: 'failed', message: 'the database could not be started (its supervisor ended); the log above says why' });
      }
    };
    opts.channel.on('end', gone);
    opts.channel.on('close', gone);
    opts.channel.on('error', () => {});
  }

  get state(): DbState {
    return this.current;
  }

  private onMessage(msg: Record<string, unknown>): void {
    if (typeof msg.id === 'number' && this.replies.has(msg.id)) {
      const reply = this.replies.get(msg.id)!;
      this.replies.delete(msg.id);
      reply(msg);
      return;
    }
    const state = msg.state;
    const message = typeof msg.message === 'string' ? msg.message.slice(0, 600) : '';
    if (state === 'absent' || state === 'starting' || state === 'ready' || state === 'failed' || state === 'ended') {
      this.setState({ state, message: message || (state === 'ready' ? '' : state === 'absent' ? 'no database yet' : `the database is ${state}`) } as DbState);
    }
  }

  private setState(next: DbState): void {
    const before = this.current.state;
    this.current = next;
    if (next.state === 'absent') this.present = false;
    else if (next.state === 'ready') this.present = true;
    if (before !== next.state) {
      if (next.state === 'ready') this.opts.log.info('db.ready');
      else if (next.state === 'absent') this.opts.log.info('db.absent', { reason: next.message });
      else if (next.state === 'failed') this.opts.log.error('db.unavailable', { reason: next.message, effect: 'the workspace runs without its database; widget queries answer "unavailable"' });
      else if (next.state === 'ended' && !this.stopping) this.opts.log.error('db.server-ended', { reason: next.message, effect: 'the runner stops, and the container restarts' });
      for (const listener of this.stateListeners) {
        try {
          listener(next);
        } catch {
          // listener errors must not break supervisor messaging
        }
      }
    }
    if (next.state !== 'starting') for (const w of this.waiters.splice(0)) w();
    if (next.state === 'ready' && before !== 'ready') this.tell({ kind: 'ready' });
    if (next.state === 'ended' && before === 'ready' && !this.endedOnce && !this.stopping) {
      this.endedOnce = true;
      this.ended?.(next.message);
    }
  }

  onEnded(fn: (message: string) => void): void {
    this.ended = fn;
  }

  onStateChange(fn: (state: DbState) => void): void {
    this.stateListeners.push(fn);
  }

  /** False while the workspace has no database (also while one is being made), else true. */
  get hasDatabase(): boolean {
    return this.present !== false;
  }

  settled(ms: number): Promise<void> {
    if (this.current.state !== 'starting') return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
      this.waiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /**
   * Lazily creates and starts PostgreSQL on first need, deduplicating
   * concurrent requests so `initdb` runs once and every caller waits for the same promise.
   */
  ensure(): Promise<{ ok: boolean; error?: string }> {
    if (this.current.state === 'ready') return Promise.resolve({ ok: true });
    // A failed start or making is tried again by the supervisor; one that
    // went away, or a server that ended, is not.
    if (this.gone || this.current.state === 'ended' || this.current.state === 'none') {
      return Promise.resolve({ ok: false, error: this.current.message });
    }
    if (this.ensuring) return this.ensuring;
    this.ensuring = (async () => {
      if (this.current.state === 'starting') {
        await this.settled(300_000);
        const after = this.state;
        if (after.state === 'ready') return { ok: true };
        if (after.state !== 'absent') return { ok: false, error: after.message };
      }
      const answer = await this.ask({ ensure: true }, 300_000);
      if (answer.ok === true) return { ok: true };
      const err = typeof answer.error === 'string' && answer.error ? answer.error : this.state.message || 'the database could not be started';
      return { ok: false, error: err };
    })().finally(() => {
      this.ensuring = null;
    });
    return this.ensuring;
  }

  private ask(request: Record<string, unknown>, ms: number): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.replies.delete(id);
        resolve({ error: 'no answer from the database supervisor' });
      }, ms);
      this.replies.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      this.opts.channel.write(`${JSON.stringify({ id, ...request })}\n`);
    });
  }

  /**
   * Never fails: a database that does not answer must not keep a run from starting (its sessions
   * reach no network, and the watchdog ends their statements within its limits); the log says it.
   */
  async endSessions(user: string): Promise<void> {
    if (this.current.state !== 'ready') return;
    const answer = await this.ask({ end: user }, 10_000);
    this.tell({ kind: 'sessions-ended', user });
    if (typeof answer.error === 'string' || typeof answer.refused === 'string' || Number(answer.left) > 0) {
      this.opts.log.error('db.sessions-not-ended', { user, left: Number(answer.left) || undefined, reason: String(answer.error ?? answer.refused ?? 'some are still there').slice(0, 200) });
      return;
    }
    if (Number(answer.ended) > 0) this.opts.log.warn('db.sessions-ended', { user, sessions: Number(answer.ended) });
  }

  async assistant(request: AssistantRequest): Promise<Record<string, unknown>> {
    if (this.current.state !== 'ready') return { error: `the database is ${this.current.state}` };
    const answer = await this.ask('grants' in request ? { assistant_grants: request.grants } : { assistant_table: request.table }, 20_000);
    if (typeof answer.error === 'string' || typeof answer.refused === 'string') {
      const reason = String(answer.error ?? answer.refused).slice(0, MESSAGE_MAX);
      this.opts.log.error('db.assistant-failed', { reason });
      return { error: reason };
    }
    return answer;
  }

  watch(fn: (event: DatabaseEvent) => void): void {
    this.watchers.push(fn);
  }

  private tell(event: DatabaseEvent): void {
    for (const fn of this.watchers) {
      try {
        fn(event);
      } catch (error) {
        this.opts.log.error('db.watcher-failed', { error: errorText(error) });
      }
    }
  }

  /**
   * A project's schema, made by the database's own user. A project needs the
   * database: it is made now when the workspace has none yet.
   */
  async createSchema(name: string): Promise<void> {
    const ready = await this.ensure();
    if (!ready.ok) throw new Error(ready.error ?? 'the database is not ready');
    const answer = await this.ask({ schema: name }, 20_000);
    if (answer.schema !== name) throw new Error(String(answer.error ?? answer.refused ?? 'the schema was not made').slice(0, 200));
  }

  async bindSlot(slot: number, schema: string | null): Promise<void> {
    if (this.current.state !== 'ready') return;
    const answer = await this.ask({ slot: { slot, schema } }, 20_000);
    if (typeof answer.error === 'string' || typeof answer.refused === 'string') {
      this.opts.log.error('db.slot-failed', { slot, schema, reason: String(answer.error ?? answer.refused).slice(0, 200) });
    } else if (schema !== null && answer.bound !== true) {
      // The project's schema is not made yet (the database became ready first): its making binds it.
      this.opts.log.info('db.slot-unbound', { slot, schema, reason: String(answer.reason ?? 'not bound').slice(0, 200) });
    }
  }

  async stop(): Promise<void> {
    if (this.current.state !== 'ready' && this.current.state !== 'absent') return;
    this.stopping = true;
    await this.ask({ stop: true }, 20_000);
  }

  /** At most PARALLEL of the runner's connections at once; the others wait their turn. */
  private async turn<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= PARALLEL) await new Promise<void>((resolve) => this.queue.push(resolve));
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      this.queue.shift()?.();
    }
  }

  private unavailable(): { error: { code: DbErrorCode; message: string } } | null {
    const s = this.current;
    if (s.state === 'ready') return null;
    if (s.state === 'starting') return answerError('unavailable', 'The database is starting; ask again in a moment.');
    return answerError('unavailable', `The workspace's database is not available: ${s.message}`);
  }

  private async connect(): Promise<PgClient> {
    const stream = await this.opts.open();
    return PgClient.connect(stream, this.opts.user ?? 'runner', 'board', SESSION);
  }

  query(sql: unknown, params: unknown, limits: unknown): Promise<DbAnswer> {
    // A widget's query against a workspace without a database yet is answered
    // as a query with no data, and makes none.
    if (this.current.state === 'absent') {
      const problem = queryProblem(sql);
      if (problem) return Promise.resolve(answerError('sql_error', `Not run: ${problem}.`));
      const values = textParams(params);
      if (!Array.isArray(values)) return Promise.resolve(answerError('sql_error', `Not run: ${values.error}.`));
      return Promise.resolve({ columns: [], rows: [], more: false });
    }
    const down = this.unavailable();
    if (down) return Promise.resolve(down);
    const problem = queryProblem(sql);
    if (problem) return Promise.resolve(answerError('sql_error', `Not run: ${problem}.`));
    const values = textParams(params);
    if (!Array.isArray(values)) return Promise.resolve(answerError('sql_error', `Not run: ${values.error}.`));
    const l = clampLimits(limits);
    return this.turn(() => this.run(sql as string, values, l));
  }

  private async run(sql: string, params: Array<string | null>, limits: QueryLimits): Promise<DbAnswer> {
    let client: PgClient | null = null;
    let stream: Duplex | null = null;
    let timedOut = false;
    // The runner's own clock, which keeps the trigger's limit for all of it, the connection included
    // (the hub waits no longer); the server has the statement's limit besides.
    const timer = setTimeout(() => {
      timedOut = true;
      client?.close();
      stream?.destroy();
    }, limits.ms);
    try {
      stream = await this.opts.open();
      if (timedOut) throw new PgError('57014', 'timed out');
      client = await PgClient.connect(stream, this.opts.user ?? 'runner', 'board', SESSION);
      if (timedOut) throw new PgError('57014', 'timed out');
      // Read-only, the first snapshot taken (SELECT 1), so that nothing after it can make the
      // transaction read-write; the statement's limit on the server.
      await client.simple(`BEGIN READ ONLY; SET LOCAL statement_timeout = ${limits.ms}; SET LOCAL idle_in_transaction_session_timeout = ${limits.ms + 5000}; SET LOCAL client_connection_check_interval = 1000; SELECT 1`);
      const described = await client.describe(sql);
      if (!described.columns) return answerError('sql_error', 'Not run: the statement returns no rows; only a query that reads is run.');
      if (described.params.length !== params.length) return answerError('sql_error', `Not run: the query takes ${described.params.length} parameters, and ${params.length} were given.`);
      const columns = described.columns;
      if (columns.length > MAX_COLUMNS) return answerError('too_large', `The query returns ${columns.length} columns; a widget's query may return at most ${MAX_COLUMNS}.`);
      const names = await typeNames(client, columns);
      const out: unknown[][] = [];
      let bytes = 64;
      client.messageLimit = limits.bytes + 64 * 1024;
      const done = await client.execute(params, limits.rows, (row) => {
        const values = row.map((v, i) => jsonValue(columns[i]?.oid ?? 25, v));
        bytes += Buffer.byteLength(JSON.stringify(values)) + 1;
        if (bytes > limits.bytes) throw new TooLarge();
        out.push(values);
      });
      return { columns: columns.map((c, i) => ({ name: c.name.slice(0, 128), type: names[i]!.slice(0, 64) })), rows: out, more: done.more };
    } catch (error) {
      if (timedOut) return answerError('timeout', 'The query took longer than it may.');
      if (error instanceof TooLarge) return answerError('too_large', `The answer is larger than ${limits.bytes} bytes.`);
      const closed = closedFunction(error);
      if (closed && client) return answerError('sql_error', closedFunctionMessage(closed, await isWorkspaceFunction(client, closed)));
      return asAnswer(error);
    } finally {
      clearTimeout(timer);
      client?.close();
      stream?.destroy();
    }
  }

  info(): Promise<DbInfo> {
    if (this.current.state === 'absent') {
      return Promise.resolve({ tables: [], bytes: 0, present: false });
    }
    const down = this.unavailable();
    if (down) return Promise.resolve(down);
    return this.turn(async () => {
      let client: PgClient | null = null;
      try {
        client = await this.connect();
        const [tables = [], total = []] = await client.simple(INFO_SQL);
        return {
          tables: tables.map(([name, rows, bytes, columns]) => ({
            name: name ?? '',
            columns: (JSON.parse(columns ?? '[]') as Array<{ name: string; type: string }>).slice(0, 200).map((c) => ({ name: c.name.slice(0, 128), type: c.type.slice(0, 64) })),
            // The server's estimate; -1 (its own word for it) while it has none, as for a table
            // that was never analysed.
            rows: rows === null || !(Number(rows) >= 0) ? -1 : Math.round(Number(rows)),
            bytes: Number(bytes) || 0,
          })),
          bytes: Number(total[0]?.[0]) || 0,
        };
      } catch (error) {
        return asAnswer(error);
      } finally {
        client?.close();
      }
    });
  }

  async size(): Promise<number | null> {
    if (this.current.state === 'absent') return 0;
    if (this.current.state !== 'ready') return null;
    return this.turn(async () => {
      let client: PgClient | null = null;
      try {
        client = await this.connect();
        const [[row] = []] = await client.simple('SELECT pg_catalog.pg_database_size(pg_catalog.current_database())::bigint');
        return row?.[0] === undefined || row[0] === null ? null : Number(row[0]);
      } catch (error) {
        this.opts.log.warn('db.size-failed', { error: errorText(error) });
        return null;
      } finally {
        client?.close();
      }
    });
  }
}

const INFO_SQL = `SELECT c.relname, c.reltuples::float8, pg_catalog.pg_total_relation_size(c.oid)::bigint,
  coalesce((SELECT pg_catalog.json_agg(pg_catalog.json_build_object('name', a.attname, 'type', pg_catalog.format_type(a.atttypid, a.atttypmod)) ORDER BY a.attnum)
            FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped), '[]')::text
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'm')
ORDER BY c.relname LIMIT 500;
SELECT pg_catalog.pg_database_size(pg_catalog.current_database())::bigint`;

/** The type of each column by name; the server is asked only about those the runner does not know. */
async function typeNames(client: PgClient, columns: Column[]): Promise<string[]> {
  const unknown = [...new Set(columns.map((c) => c.oid).filter((oid) => !(oid in TYPE_NAMES) || hasModifier(columns, oid)))];
  const named = new Map<string, string>();
  if (unknown.length) {
    const pairs = columns.filter((c) => unknown.includes(c.oid)).map((c) => `(${Math.trunc(c.oid)}, ${Math.trunc(c.typmod)})`);
    const [rows = []] = await client.simple(`SELECT t.o, t.m, pg_catalog.format_type(t.o::oid, t.m) FROM (VALUES ${[...new Set(pairs)].join(', ')}) AS t(o, m)`);
    for (const [o, m, name] of rows) named.set(`${o}:${m}`, name ?? 'unknown');
  }
  return columns.map((c) => named.get(`${c.oid}:${c.typmod}`) ?? TYPE_NAMES[c.oid] ?? 'unknown');
}

/** A column whose type has a modifier (varchar(20), numeric(10,2)) is named by the server. */
function hasModifier(columns: Column[], oid: number): boolean {
  return columns.some((c) => c.oid === oid && c.typmod >= 0);
}
