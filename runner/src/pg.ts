// A small client of PostgreSQL's wire protocol (version 3), for the runner's own use of the
// workspace's database: the read-only queries of widgets that the hub asks
// for, the page's view of what is in the database, and its size. The runner has no runtime
// dependencies, so this is the part of the protocol it needs and nothing more: a start-up without a
// password (the server knows the caller by the socket's peer), simple queries, and one statement in
// the extended protocol (parse, describe, bind with text parameters, execute with a row limit).
//
// It reads every message's length before the message itself and gives up on one that would pass the
// caller's byte limit, so that an answer that is huge is never held in memory.

import type { Duplex } from 'node:stream';

export class PgError extends Error {
  readonly code: string;
  readonly detail: string | undefined;
  constructor(code: string, message: string, detail?: string) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

/** A message from the server that is larger than the caller allows. */
export class PgTooLarge extends Error {}

export interface Column {
  name: string;
  /** The type's oid and modifier, as the server describes the column. */
  oid: number;
  typmod: number;
}

interface Described {
  /** null: the statement returns no rows. */
  columns: Column[] | null;
  params: number[];
}

interface Executed {
  rows: Array<Array<string | null>>;
  /** The row limit stopped it: there is more. */
  more: boolean;
}

interface Message {
  type: string;
  body: Buffer;
}

const PROTOCOL = 196608;
/** The name of the one statement the extended protocol prepares on a connection. */
const STATEMENT = 'board_query';
/** No message of the server for the runner's own statements is ever larger than this. */
const DEFAULT_MESSAGE_LIMIT = 16 * 1024 * 1024;

function cstring(text: string): Buffer {
  return Buffer.concat([Buffer.from(text, 'utf8'), Buffer.from([0])]);
}

function frame(type: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(5);
  head.write(type, 0, 'latin1');
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}

function int16(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeInt16BE(n);
  return b;
}

function int32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n);
  return b;
}

function errorOf(body: Buffer): PgError {
  const fields: Record<string, string> = {};
  let at = 0;
  while (at < body.length && body[at] !== 0) {
    const key = String.fromCharCode(body[at]!);
    const end = body.indexOf(0, at + 1);
    fields[key] = body.toString('utf8', at + 1, end < 0 ? body.length : end);
    at = end < 0 ? body.length : end + 1;
  }
  return new PgError(fields.C ?? '', fields.M ?? 'the database refused it', fields.D);
}

export class PgClient {
  private readonly stream: Duplex;
  private buffer: Buffer = Buffer.alloc(0);
  private waiting: (() => void) | null = null;
  private failure: Error | null = null;
  private closed = false;
  /** The largest message the next read accepts. */
  messageLimit = DEFAULT_MESSAGE_LIMIT;

  private constructor(stream: Duplex) {
    this.stream = stream;
    stream.on('data', (chunk: Buffer) => {
      this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
      this.wake();
    });
    const gone = (error?: Error) => {
      this.closed = true;
      this.failure ??= error ?? new PgError('08006', 'the connection to the database ended');
      this.wake();
    };
    stream.on('error', (error: Error) => gone(new PgError('08006', `the connection to the database failed: ${error.message}`)));
    stream.on('end', () => gone());
    stream.on('close', () => gone());
  }

  /** Connects as `user` to `database` over `stream`, with the given settings for the session. */
  static async connect(stream: Duplex, user: string, database: string, settings: Record<string, string> = {}): Promise<PgClient> {
    const client = new PgClient(stream);
    const params = [['user', user], ['database', database], ...Object.entries(settings)].flatMap(([k, v]) => [cstring(k!), cstring(v!)]);
    const body = Buffer.concat([int32(PROTOCOL), ...params, Buffer.from([0])]);
    client.write(Buffer.concat([int32(body.length + 4), body]));
    for (;;) {
      const m = await client.read();
      if (m.type === 'R') {
        const code = m.body.readInt32BE(0);
        if (code !== 0) {
          client.close();
          throw new PgError('28000', `the database asked for a kind of sign-in (${code}) that it never should; it knows the runner by the socket`);
        }
      } else if (m.type === 'E') {
        client.close();
        throw errorOf(m.body);
      } else if (m.type === 'Z') {
        return client;
      }
    }
  }

  private wake(): void {
    const w = this.waiting;
    this.waiting = null;
    w?.();
  }

  private write(data: Buffer): void {
    if (this.closed) return;
    this.stream.write(data);
  }

  /** The next message; throws PgTooLarge for one over messageLimit, before it has arrived. */
  private async read(): Promise<Message> {
    for (;;) {
      if (this.buffer.length >= 5) {
        const length = this.buffer.readInt32BE(1);
        if (length < 4) throw new PgError('08P01', 'the database sent a message that cannot be read');
        if (length - 4 > this.messageLimit) throw new PgTooLarge(`a message of ${length} bytes`);
        if (this.buffer.length >= length + 1) {
          const type = String.fromCharCode(this.buffer[0]!);
          const body = this.buffer.subarray(5, length + 1);
          this.buffer = this.buffer.subarray(length + 1);
          return { type, body };
        }
      }
      if (this.failure) throw this.failure;
      await new Promise<void>((resolve) => {
        this.waiting = resolve;
      });
    }
  }

  /**
   * Runs `sql` with the simple protocol (it may hold several statements) and returns the rows of
   * each statement that returned any, in order. Throws the server's error.
   */
  async simple(sql: string): Promise<Array<Array<Array<string | null>>>> {
    this.write(frame('Q', cstring(sql)));
    const results: Array<Array<Array<string | null>>> = [];
    let current: Array<Array<string | null>> | null = null;
    let error: PgError | null = null;
    for (;;) {
      const m = await this.read();
      if (m.type === 'T') {
        current = [];
        results.push(current);
      } else if (m.type === 'D') {
        current?.push(dataRow(m.body));
      } else if (m.type === 'E') {
        error = errorOf(m.body);
      } else if (m.type === 'G' || m.type === 'H') {
        // COPY: never one of the runner's own statements.
        this.close();
        throw new PgError('0A000', 'COPY is not something the runner runs');
      } else if (m.type === 'Z') {
        if (error) throw error;
        return results;
      }
    }
  }

  /** Parses `sql` as one statement (the server refuses more than one) and describes it. */
  async describe(sql: string): Promise<Described> {
    // A named statement: a simple query in between (the names of unknown types) would drop an unnamed one.
    this.write(Buffer.concat([frame('P', cstring(STATEMENT), cstring(sql), int16(0)), frame('D', Buffer.from('S'), cstring(STATEMENT)), frame('S')]));
    let error: PgError | null = null;
    let params: number[] = [];
    let columns: Column[] | null = null;
    for (;;) {
      const m = await this.read();
      if (m.type === 't') {
        const n = m.body.readInt16BE(0);
        params = Array.from({ length: n }, (_, i) => m.body.readInt32BE(2 + i * 4));
      } else if (m.type === 'T') {
        columns = rowDescription(m.body);
      } else if (m.type === 'n') {
        columns = null;
      } else if (m.type === 'E') {
        error = errorOf(m.body);
      } else if (m.type === 'Z') {
        if (error) throw error;
        return { columns, params };
      }
    }
  }

  /**
   * Binds the parsed statement with text parameters (null for SQL NULL) and executes it for at most
   * `maxRows` rows. `onRow` sees each row as it arrives and may throw to stop.
   */
  async execute(params: ReadonlyArray<string | null>, maxRows: number, onRow: (row: Array<string | null>) => void): Promise<Executed> {
    const values = params.map((p) => (p === null ? int32(-1) : Buffer.concat([int32(Buffer.byteLength(p)), Buffer.from(p, 'utf8')])));
    const bind = frame('B', cstring(''), cstring(STATEMENT), int16(0), int16(params.length), ...values, int16(0));
    this.write(Buffer.concat([bind, frame('E', cstring(''), int32(maxRows)), frame('S')]));
    const rows: Array<Array<string | null>> = [];
    let more = false;
    let error: PgError | null = null;
    for (;;) {
      const m = await this.read();
      if (m.type === 'D') {
        const row = dataRow(m.body);
        onRow(row);
        rows.push(row);
      } else if (m.type === 's') {
        more = true;
      } else if (m.type === 'G' || m.type === 'H' || m.type === 'W') {
        this.close();
        throw new PgError('0A000', 'COPY is not a query');
      } else if (m.type === 'E') {
        error = errorOf(m.body);
      } else if (m.type === 'Z') {
        if (error) throw error;
        return { rows, more };
      }
    }
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      try {
        this.stream.write(frame('X'));
        this.stream.end();
      } catch {
        // gone already
      }
    }
    this.stream.destroy();
  }
}

function rowDescription(body: Buffer): Column[] {
  const n = body.readInt16BE(0);
  const columns: Column[] = [];
  let at = 2;
  for (let i = 0; i < n; i++) {
    const end = body.indexOf(0, at);
    const name = body.toString('utf8', at, end);
    at = end + 1;
    const oid = body.readInt32BE(at + 6);
    const typmod = body.readInt32BE(at + 12);
    at += 18;
    columns.push({ name, oid, typmod });
  }
  return columns;
}

function dataRow(body: Buffer): Array<string | null> {
  const n = body.readInt16BE(0);
  const row: Array<string | null> = [];
  let at = 2;
  for (let i = 0; i < n; i++) {
    const size = body.readInt32BE(at);
    at += 4;
    if (size < 0) row.push(null);
    else {
      row.push(body.toString('utf8', at, at + size));
      at += size;
    }
  }
  return row;
}

// ------------------------------------------------------------------------------- values as JSON

/** The names of the built-in types, as the server's format_type writes them. */
export const TYPE_NAMES: Readonly<Record<number, string>> = {
  16: 'boolean', 17: 'bytea', 18: '"char"', 19: 'name', 20: 'bigint', 21: 'smallint', 23: 'integer', 25: 'text', 26: 'oid',
  114: 'json', 142: 'xml', 650: 'cidr', 700: 'real', 701: 'double precision', 790: 'money', 829: 'macaddr', 869: 'inet',
  1000: 'boolean[]', 1005: 'smallint[]', 1007: 'integer[]', 1009: 'text[]', 1016: 'bigint[]', 1021: 'real[]', 1022: 'double precision[]',
  1042: 'character', 1043: 'character varying', 1082: 'date', 1083: 'time without time zone', 1114: 'timestamp without time zone',
  1115: 'timestamp without time zone[]', 1182: 'date[]', 1184: 'timestamp with time zone', 1185: 'timestamp with time zone[]',
  1186: 'interval', 1231: 'numeric[]', 1266: 'time with time zone', 1560: 'bit', 1562: 'bit varying', 1700: 'numeric',
  2249: 'record', 2278: 'void', 2950: 'uuid', 2951: 'uuid[]', 3614: 'tsvector', 3802: 'jsonb', 3807: 'jsonb[]', 705: 'unknown',
};

/** How deep a JSON value of a column may be nested and still go as JSON (the answer adds two). */
const MAX_JSON_DEPTH = 28;

function depth(value: unknown): number {
  let deepest = 0;
  const stack: Array<[unknown, number]> = [[value, 1]];
  while (stack.length) {
    const [v, d] = stack.pop()!;
    if (v === null || typeof v !== 'object') continue;
    deepest = Math.max(deepest, d);
    if (d > MAX_JSON_DEPTH) return d;
    for (const child of Array.isArray(v) ? v : Object.values(v as Record<string, unknown>)) stack.push([child, d + 1]);
  }
  return deepest;
}

/** Whether a decimal number written as `text` is held exactly enough by a JavaScript number. */
function fitsNumber(text: string): boolean {
  const m = /^-?(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) return false;
  // Every decimal of at most 15 significant digits comes back unchanged from a double.
  const digits = `${m[1]!.replace(/^0+/, '')}${(m[2] ?? '').replace(/0+$/, '')}`.replace(/^0+/, '');
  return digits.length <= 15;
}

/**
 * A value of the server's text format as JSON, as the hub reads it: numbers as numbers where that loses nothing and as text otherwise, times as ISO text (in UTC
 * when they have a time zone), binary values as null, JSON as JSON, everything else as its text.
 */
export function jsonValue(oid: number, text: string | null): unknown {
  if (text === null) return null;
  switch (oid) {
    case 16:
      return text === 't';
    case 17:
      return null;
    case 20:
    case 21:
    case 23:
    case 26: {
      const n = Number(text);
      return Number.isSafeInteger(n) ? n : text;
    }
    case 700:
    case 701: {
      const n = Number(text);
      return Number.isFinite(n) ? n : text;
    }
    case 1700:
      return fitsNumber(text) ? Number(text) : text;
    case 1114: {
      const m = /^(\d{4,}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/.exec(text);
      return m ? `${m[1]}T${m[2]}` : text;
    }
    case 1184: {
      // The session's time zone is UTC (the runner says so at the start), so the offset is +00.
      const m = /^(\d{4,}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)\+00$/.exec(text);
      return m ? `${m[1]}T${m[2]}Z` : text;
    }
    case 114:
    case 3802:
      // As JSON, unless it is nested deeper than the hub takes an answer (32 levels with the rows).
      try {
        const value = JSON.parse(text) as unknown;
        return depth(value) <= MAX_JSON_DEPTH ? value : text;
      } catch {
        return text;
      }
    default:
      return text;
  }
}

// ------------------------------------------------------------------------------- what the hub may ask

/** The text with its comments and the white space around it taken off, for a look at its first word. */
function withoutLeadingComments(sql: string): string {
  let s = sql;
  for (;;) {
    const trimmed = s.replace(/^\s+/, '');
    if (trimmed.startsWith('--')) {
      // A carriage return ends it as well as a line feed, as in PostgreSQL.
      const end = trimmed.search(/[\n\r]/);
      s = end < 0 ? '' : trimmed.slice(end + 1);
    } else if (trimmed.startsWith('/*')) {
      // Comments nest in PostgreSQL.
      let depth = 0;
      let i = 0;
      for (; i < trimmed.length; i++) {
        if (trimmed.startsWith('/*', i)) {
          depth += 1;
          i += 1;
        } else if (trimmed.startsWith('*/', i)) {
          depth -= 1;
          i += 1;
          if (depth === 0) break;
        }
      }
      s = trimmed.slice(i + 1);
    } else return trimmed;
  }
}

/**
 * Why the hub's `sql` is not one query that only reads, by the look of it, or null. The server's
 * parser decides what the statement is; this is the first of several checks: it must start with
 * SELECT, WITH, VALUES or TABLE (not SET, SHOW, COPY, DO, CALL, EXPLAIN or anything else).
 */
export function queryProblem(sql: unknown): string | null {
  if (typeof sql !== 'string' || !sql.trim()) return 'the query is empty';
  if (sql.length > 64 * 1024) return 'the query is longer than 64 KB';
  if (sql.includes('\0')) return 'the query holds a NUL character';
  const first = /^[A-Za-z]+/.exec(withoutLeadingComments(sql))?.[0]?.toLowerCase();
  if (!first || !['select', 'with', 'values', 'table'].includes(first)) return 'only one query that reads is run: it starts with SELECT, WITH, VALUES or TABLE';
  return null;
}

/** The hub's parameters as text, or why they are not values (strings, numbers, booleans, null). */
export function textParams(params: unknown): Array<string | null> | { error: string } {
  if (params === undefined) return [];
  if (!Array.isArray(params)) return { error: '"params" must be a list' };
  if (params.length > 100) return { error: 'at most 100 parameters' };
  const out: Array<string | null> = [];
  for (const [i, p] of params.entries()) {
    if (p === null) out.push(null);
    else if (typeof p === 'string') {
      if (p.length > 10_000 || p.includes('\0')) return { error: `parameter ${i + 1} is longer than 10,000 characters or holds a NUL` };
      out.push(p);
    } else if (typeof p === 'number') {
      if (!Number.isFinite(p)) return { error: `parameter ${i + 1} is not a finite number` };
      out.push(String(p));
    } else if (typeof p === 'boolean') out.push(p ? 'true' : 'false');
    else return { error: `parameter ${i + 1} is not a value (a text, a number, true, false or null)` };
  }
  return out;
}
