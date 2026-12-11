// The workspace's database from the runner's side: the values a widget's
// query answers with, what the runner refuses before it asks the server, the wire protocol against
// a stand-in server (the real PostgreSQL is in containers.test.ts), and the link to the database's
// supervisor: its states, ending a user's sessions, and the end of a server that was ready.

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { DatabaseLink, clampLimits, closedFunctionMessage, socketAt } from '../src/db.ts';
import { PgClient, PgTooLarge, jsonValue, queryProblem, textParams } from '../src/pg.ts';
import { memoryLogger, tmpDir, cleanupTmp, TEMPLATE_DIR } from './helpers.ts';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  cleanupTmp();
});

describe('values as JSON', () => {
  it('numbers as numbers where that loses nothing, else as text; times as ISO text; binary as null; JSON as JSON', () => {
    expect(jsonValue(23, '42')).toBe(42);
    expect(jsonValue(20, '9007199254740993')).toBe('9007199254740993');
    expect(jsonValue(20, '-12')).toBe(-12);
    expect(jsonValue(701, '1.5')).toBe(1.5);
    expect(jsonValue(701, 'NaN')).toBe('NaN');
    expect(jsonValue(701, 'Infinity')).toBe('Infinity');
    expect(jsonValue(1700, '10.50')).toBe(10.5);
    expect(jsonValue(1700, '0.000001234')).toBe(0.000001234);
    expect(jsonValue(1700, '12345678901234567890.5')).toBe('12345678901234567890.5');
    expect(jsonValue(1700, `1${'0'.repeat(30)}`)).toBe(`1${'0'.repeat(30)}`);
    expect(jsonValue(1700, 'NaN')).toBe('NaN');
    expect(jsonValue(16, 't')).toBe(true);
    expect(jsonValue(16, 'f')).toBe(false);
    expect(jsonValue(1184, '2024-03-01 06:00:00+00')).toBe('2024-03-01T06:00:00Z');
    expect(jsonValue(1184, '2024-03-01 06:00:00.123456+00')).toBe('2024-03-01T06:00:00.123456Z');
    expect(jsonValue(1184, 'infinity')).toBe('infinity');
    expect(jsonValue(1114, '2024-03-01 07:00:00')).toBe('2024-03-01T07:00:00');
    expect(jsonValue(1082, '2024-03-01')).toBe('2024-03-01');
    expect(jsonValue(17, '\\x78')).toBeNull();
    expect(jsonValue(3802, '{"a": [1, 2]}')).toEqual({ a: [1, 2] });
    expect(jsonValue(25, 'text')).toBe('text');
    // Nested deeper than the hub takes an answer: as its text.
    const deep = '['.repeat(40) + ']'.repeat(40);
    expect(jsonValue(3802, deep)).toBe(deep);
    expect(jsonValue(3802, '[[[1]]]')).toEqual([[[1]]]);
    expect(jsonValue(23, null)).toBeNull();
  });
});

describe('what the runner refuses before it asks the server', () => {
  it('runs only what starts with SELECT, WITH, VALUES or TABLE, after any comments', () => {
    for (const sql of ['select 1', ' SELECT 1', 'with x as (select 1) select * from x', 'values (1)', 'table runs', '-- a note\nselect 1', '/* a /* nested */ note */ select 1', '-- a note a carriage return ends\rselect 1']) expect(queryProblem(sql), sql).toBeNull();
    for (const sql of ['', '   ', 'delete from runs', 'insert into runs values (1)', 'set role board_rw', 'set statement_timeout = 0', 'show all', 'copy runs to stdout', 'do $$ begin end $$', 'call p()', 'explain select 1', 'begin', 'listen x', 'notify x', 'prepare p as select 1', '/* select */ delete from runs', '-- select\ndelete from runs', '-- select\rdelete from runs', 'select 1\0']) {
      expect(queryProblem(sql), sql).not.toBeNull();
    }
    expect(queryProblem(42)).not.toBeNull();
    expect(queryProblem(`select '${'x'.repeat(70_000)}'`)).toMatch(/64 KB/);
  });

  it('takes as parameters only values: text, numbers, true, false and null', () => {
    expect(textParams(['2024-01-01', 5, 1.5, true, false, null])).toEqual(['2024-01-01', '5', '1.5', 'true', 'false', null]);
    expect(textParams(undefined)).toEqual([]);
    for (const bad of [[{ x: 1 }], [[1]], [Number.NaN], [Infinity], ['a\0b'], 'x', { 0: 'a' }, Array(101).fill(1)]) expect(Array.isArray(textParams(bad)), JSON.stringify(bad)).toBe(false);
  });

  it('keeps the limits within the widget limits, whatever the trigger asks', () => {
    expect(clampLimits({ ms: 5000, rows: 100, bytes: 2048 })).toEqual({ ms: 5000, rows: 100, bytes: 2048 });
    expect(clampLimits({ ms: 10 ** 9, rows: 10 ** 9, bytes: 10 ** 12 })).toEqual({ ms: 30_000, rows: 5000, bytes: 1024 * 1024 });
    expect(clampLimits({ ms: -1, rows: 0, bytes: 1 })).toEqual({ ms: 100, rows: 1, bytes: 1024 });
    expect(clampLimits(undefined)).toEqual({ ms: 5000, rows: 5000, bytes: 1024 * 1024 });
    expect(clampLimits({ ms: '5000' })).toEqual({ ms: 5000, rows: 5000, bytes: 1024 * 1024 });
  });
});

// ------------------------------------------------------------------------------- a stand-in server

function msg(type: string, body: Buffer = Buffer.alloc(0)): Buffer {
  const head = Buffer.alloc(5);
  head.write(type, 0, 'latin1');
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}
const i16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeInt16BE(n);
  return b;
};
const i32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeInt32BE(n);
  return b;
};
const cstr = (s: string) => Buffer.concat([Buffer.from(s), Buffer.from([0])]);
const ready = () => msg('Z', Buffer.from('I'));
const rowDescription = (cols: Array<[string, number]>) => msg('T', Buffer.concat([i16(cols.length), ...cols.map(([name, oid]) => Buffer.concat([cstr(name), i32(0), i16(0), i32(oid), i16(-1), i32(-1), i16(0)]))]));
const dataRow = (values: Array<string | null>) => msg('D', Buffer.concat([i16(values.length), ...values.map((v) => (v === null ? i32(-1) : Buffer.concat([i32(Buffer.byteLength(v)), Buffer.from(v)])))]));
const errorResponse = (code: string, message: string) => msg('E', Buffer.concat([Buffer.from('S'), cstr('ERROR'), Buffer.from('C'), cstr(code), Buffer.from('M'), cstr(message), Buffer.from([0])]));

interface FakeServer {
  path: string;
  seen: string[];
  startups: Array<Record<string, string>>;
}

/**
 * A server that speaks enough of the protocol: start-up without a password, simple queries
 * (answered by `simple`), and one statement in the extended protocol (described and executed by
 * `statement`).
 */
async function fakeServer(opts: {
  simple?: (sql: string) => Buffer[];
  statement?: { params: number; columns: Array<[string, number]> | null; rows: Array<Array<string | null>>; error?: [string, string]; hang?: boolean; huge?: number };
  auth?: number;
}): Promise<FakeServer> {
  const dir = tmpDir('pg-');
  const path = `${dir}/.s.PGSQL.5432`;
  const state: FakeServer = { path, seen: [], startups: [] };
  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    let started = false;
    let error = false;
    socket.on('error', () => {});
    socket.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (!started) {
          if (buf.length < 4) return;
          const len = buf.readInt32BE(0);
          if (buf.length < len) return;
          const parts = buf.subarray(8, len).toString('utf8').split('\0');
          const params: Record<string, string> = {};
          for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i]) params[parts[i]!] = parts[i + 1]!;
          state.startups.push(params);
          buf = buf.subarray(len);
          started = true;
          socket.write(Buffer.concat([msg('R', i32(opts.auth ?? 0)), ...(opts.auth ? [] : [ready()])]));
          continue;
        }
        if (buf.length < 5) return;
        const type = String.fromCharCode(buf[0]!);
        const len = buf.readInt32BE(1);
        if (buf.length < len + 1) return;
        const body = buf.subarray(5, len + 1);
        buf = buf.subarray(len + 1);
        state.seen.push(type);
        const st = opts.statement;
        if (type === 'Q') {
          const sql = body.toString('utf8', 0, body.length - 1);
          state.seen.push(`Q:${sql}`);
          socket.write(Buffer.concat([...(opts.simple?.(sql) ?? [msg('C', cstr('OK'))]), ready()]));
        } else if (type === 'P') {
          if (st?.error) {
            socket.write(errorResponse(...st.error));
            error = true;
          } else socket.write(msg('1'));
        } else if (type === 'D') {
          if (!error && st) socket.write(Buffer.concat([msg('t', Buffer.concat([i16(st.params), ...Array.from({ length: st.params }, () => i32(25))])), st.columns ? rowDescription(st.columns) : msg('n')]));
        } else if (type === 'B') {
          if (!error) socket.write(msg('2'));
        } else if (type === 'E') {
          if (error || !st) continue;
          if (st.hang) continue;
          if (st.huge) {
            // One row whose message says it is huge: the client must give up before it arrives.
            const head = Buffer.alloc(5);
            head.write('D', 0, 'latin1');
            head.writeInt32BE(st.huge, 1);
            socket.write(head);
            continue;
          }
          const max = body.readInt32BE(body.indexOf(0) + 1);
          const rows = max > 0 ? st.rows.slice(0, max) : st.rows;
          socket.write(Buffer.concat([...rows.map(dataRow), rows.length < st.rows.length ? msg('s') : msg('C', cstr(`SELECT ${rows.length}`))]));
        } else if (type === 'S') {
          if (!st?.hang) socket.write(ready());
          error = false;
        } else if (type === 'X') {
          socket.end();
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return state;
}

/** A link whose supervisor is the test: `channel` is what the supervisor writes and reads. */
function link(path: string) {
  // The runner reads what the supervisor says (toRunner) and writes its requests (fromRunner).
  const toRunner = new PassThrough();
  const fromRunner = new PassThrough();
  const runnerSide = Duplex.from({ readable: toRunner, writable: fromRunner } as unknown as Parameters<typeof Duplex.from>[0]);
  const log = memoryLogger();
  const db = new DatabaseLink({ channel: runnerSide, open: socketAt(path), log });
  const say = (obj: unknown) => toRunner.write(`${JSON.stringify(obj)}\n`);
  const requests: Array<Record<string, unknown>> = [];
  fromRunner.setEncoding('utf8').on('data', (chunk: string) => {
    for (const line of chunk.split('\n').filter(Boolean)) requests.push(JSON.parse(line) as Record<string, unknown>);
  });
  return { db, say, requests, log, end: () => toRunner.end() };
}

/** The supervisor says that the database is ready, and the runner has heard it. */
async function isReady(l: ReturnType<typeof link>): Promise<void> {
  l.say({ state: 'ready' });
  await l.db.settled(1000);
}

describe('the wire protocol, against a stand-in server', () => {
  it('starts without a password, in UTC, and refuses a server that asks for one', async () => {
    const s = await fakeServer({});
    const client = await PgClient.connect(await socketAt(s.path)(), 'runner', 'board', { TimeZone: 'UTC' });
    client.close();
    expect(s.startups[0]).toMatchObject({ user: 'runner', database: 'board', TimeZone: 'UTC' });
    const p = await fakeServer({ auth: 3 });
    await expect(PgClient.connect(await socketAt(p.path)(), 'runner', 'board')).rejects.toThrow(/never should/);
  });

  it('a widget query: read-only transaction with the time limit first, then one described statement, rows as JSON and more beyond the row limit', async () => {
    const s = await fakeServer({ statement: { params: 1, columns: [['day', 1082], ['km', 1700], ['at', 1184]], rows: [['2024-03-01', '10.50', '2024-03-01 06:00:00+00'], ['2024-03-02', '5', null], ['2024-03-03', '7', null]] } });
    const l = link(s.path);
    await isReady(l);
    const answer = await l.db.query('select day, km, at from runs where day >= $1', ['2024-01-01'], { ms: 2000, rows: 2, bytes: 10_000 });
    expect(answer).toEqual({ columns: [{ name: 'day', type: 'date' }, { name: 'km', type: 'numeric' }, { name: 'at', type: 'timestamp with time zone' }], rows: [['2024-03-01', 10.5, '2024-03-01T06:00:00Z'], ['2024-03-02', 5, null]], more: true });
    const begin = s.seen.find((x) => x.startsWith('Q:BEGIN'));
    expect(begin).toMatch(/^Q:BEGIN READ ONLY; SET LOCAL statement_timeout = 2000;.*SELECT 1$/);
    // The transaction's first snapshot is taken before the statement is parsed.
    expect(s.seen.indexOf(begin!)).toBeLessThan(s.seen.indexOf('P'));
  });

  it('refuses a statement that returns no rows, a wrong number of parameters, an answer over the byte limit, and one that never ends', async () => {
    const none = await fakeServer({ statement: { params: 0, columns: null, rows: [] } });
    let l = link(none.path);
    await isReady(l);
    expect(await l.db.query('select 1', [], {})).toEqual({ error: { code: 'sql_error', message: expect.stringContaining('returns no rows') } });
    expect(none.seen).not.toContain('E');

    const params = await fakeServer({ statement: { params: 2, columns: [['x', 23]], rows: [] } });
    l = link(params.path);
    await isReady(l);
    expect(await l.db.query('select $1, $2', ['a'], {})).toEqual({ error: { code: 'sql_error', message: expect.stringContaining('takes 2 parameters') } });

    const big = await fakeServer({ statement: { params: 0, columns: [['t', 25]], rows: Array.from({ length: 100 }, () => ['x'.repeat(100)]) } });
    l = link(big.path);
    await isReady(l);
    expect(await l.db.query('select t from big', [], { bytes: 2048 })).toEqual({ error: { code: 'too_large', message: expect.any(String) } });

    const huge = await fakeServer({ statement: { params: 0, columns: [['t', 25]], rows: [], huge: 512 * 1024 * 1024 } });
    l = link(huge.path);
    await isReady(l);
    expect(await l.db.query('select t from huge', [], { bytes: 2048 })).toEqual({ error: { code: 'too_large', message: expect.any(String) } });

    const hang = await fakeServer({ statement: { params: 0, columns: [['t', 25]], rows: [], hang: true } });
    l = link(hang.path);
    await isReady(l);
    const started = Date.now();
    expect(await l.db.query('select pg_sleep(100)', [], { ms: 300 })).toEqual({ error: { code: 'timeout', message: expect.any(String) } });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("passes the server's own refusal on, and maps a cancelled statement to timeout", async () => {
    const two = await fakeServer({ statement: { params: 0, columns: null, rows: [], error: ['42601', 'cannot insert multiple commands into a prepared statement'] } });
    let l = link(two.path);
    await isReady(l);
    expect(await l.db.query('select 1; delete from runs', [], {})).toEqual({ error: { code: 'sql_error', message: 'cannot insert multiple commands into a prepared statement' } });
    const ro = await fakeServer({ statement: { params: 0, columns: null, rows: [], error: ['25006', 'cannot execute DELETE in a read-only transaction'] } });
    l = link(ro.path);
    await isReady(l);
    expect(await l.db.query('with x as (delete from runs returning *) select * from x', [], {})).toMatchObject({ error: { code: 'sql_error', message: expect.stringContaining('only reads') } });
    const slow = await fakeServer({ statement: { params: 0, columns: null, rows: [], error: ['57014', 'canceling statement due to statement timeout'] } });
    l = link(slow.path);
    await isReady(l);
    expect(await l.db.query('select pg_sleep(10)', [], {})).toMatchObject({ error: { code: 'timeout' } });
  });

  it('a function closed to viewers\' queries: PostgreSQL\'s words first, and the advice to open it only for one the workspace made', async () => {
    // The refusal, then the runner's look into the catalog on the same connection: is it board_rw's?
    const closed = (own: boolean) =>
      fakeServer({
        statement: { params: 1, columns: null, rows: [], error: ['42501', own ? 'permission denied for function km' : 'permission denied for function lo_from_bytea'] },
        simple: (sql) => (sql.includes('pg_catalog.pg_proc') ? [rowDescription([['?column?', 23]]), ...(own ? [dataRow(['1'])] : []), msg('C', cstr(own ? 'SELECT 1' : 'SELECT 0'))] : [msg('C', cstr('OK'))]),
      });
    const mine = await closed(true);
    let l = link(mine.path);
    await isReady(l);
    expect(await l.db.query('select km($1::numeric)', ['3'], {})).toEqual({
      error: { code: 'sql_error', message: 'permission denied for function km: it is closed to the queries of widgets until the builder opens it with GRANT EXECUTE ON FUNCTION km(<argument types>) TO board_ro, never for one that runs text it is given (manual/storage.md)' },
    });
    // It asked after rolling the refused statement back, with the name as a constant.
    expect(mine.seen.find((q) => q.startsWith('Q:ROLLBACK; SELECT 1 FROM pg_catalog.pg_proc'))).toContain("OPERATOR(pg_catalog.=) E'km'");
    const theirs = await closed(false);
    l = link(theirs.path);
    await isReady(l);
    expect(await l.db.query('select lo_from_bytea(0, $1)', ['x'], {})).toEqual({ error: { code: 'sql_error', message: 'permission denied for function lo_from_bytea: it is closed to the queries of widgets.' } });
    // Another refusal of a right is passed on as the server said it.
    const table = await fakeServer({ statement: { params: 0, columns: null, rows: [], error: ['42501', 'permission denied for table secrets'] } });
    const t = link(table.path);
    await isReady(t);
    expect(await t.db.query('select * from secrets', [], {})).toEqual({ error: { code: 'sql_error', message: 'permission denied for table secrets' } });
  });

  it('the sentence fits an answer: the name twice while it is short, once with a long one, and its meaning kept', () => {
    for (const name of ['km', 'a'.repeat(39), 'b'.repeat(40), 'c'.repeat(63), `quote'and\\back`]) {
      const message = closedFunctionMessage(name, true);
      expect(message.length, name).toBeLessThanOrEqual(300);
      expect(message.startsWith(`permission denied for function ${name}: it is closed to the queries of widgets until the builder opens it with GRANT EXECUTE ON FUNCTION `), name).toBe(true);
      expect(message, name).toMatch(/TO board_ro.*never for one that runs text it is given|never for one that runs text it is given.*TO board_ro/);
      expect(message, name).toContain('manual/storage.md');
    }
    expect(closedFunctionMessage('a'.repeat(39), true)).toContain(`ON FUNCTION ${'a'.repeat(39)}(<argument types>)`);
    expect(closedFunctionMessage('b'.repeat(40), true)).toContain('ON FUNCTION … TO board_ro');
    expect(closedFunctionMessage('pg_read_file', false)).toBe('permission denied for function pg_read_file: it is closed to the queries of widgets.');
  });

  it('manual/storage.md says how a builder opens a function for a widget\'s query, and never one that runs text', () => {
    const manual = fs.readFileSync(path.join(TEMPLATE_DIR, 'manual', 'storage.md'), 'utf8');
    expect(manual).toContain('GRANT EXECUTE ON FUNCTION');
    expect(manual).toContain('TO board_ro');
    expect(manual).toMatch(/[Nn]ever open one that runs text/);
  });

  it('gives up on a message larger than it allows, before it has arrived', async () => {
    const s = await fakeServer({ simple: () => [Buffer.from([0x54, 0x7f, 0xff, 0xff, 0xff])] });
    const client = await PgClient.connect(await socketAt(s.path)(), 'runner', 'board');
    client.messageLimit = 1024;
    await expect(client.simple('select 1')).rejects.toBeInstanceOf(PgTooLarge);
    client.close();
  });

  it("db-info: the tables of public with their columns, the server's estimate (-1 while it has none) and sizes, and the database's size", async () => {
    const s = await fakeServer({
      simple: (sql) => sql.includes('pg_class')
        ? [rowDescription([['relname', 19], ['reltuples', 701], ['size', 20], ['cols', 25]]), dataRow(['runs', '120', '16384', '[{"name":"day","type":"date"}]']), dataRow(['fresh', '-1', '8192', '[]']), msg('C', cstr('SELECT 2')), rowDescription([['size', 20]]), dataRow(['7878323']), msg('C', cstr('SELECT 1'))]
        : [msg('C', cstr('OK'))],
    });
    const l = link(s.path);
    await isReady(l);
    expect(await l.db.info()).toEqual({ tables: [{ name: 'runs', columns: [{ name: 'day', type: 'date' }], rows: 120, bytes: 16384 }, { name: 'fresh', columns: [], rows: -1, bytes: 8192 }], bytes: 7878323 });
  });
});

describe("the link to the database's supervisor", () => {
  it('answers unavailable while the database starts and when it failed, and says why', async () => {
    const l = link('/nonexistent/.s.PGSQL.5432');
    expect(await l.db.query('select 1', [], {})).toEqual({ error: { code: 'unavailable', message: expect.stringContaining('starting') } });
    l.say({ state: 'failed', message: 'the first set-up of the database failed: No space left on device' });
    await l.db.settled(1000);
    expect(l.db.state).toEqual({ state: 'failed', message: 'the first set-up of the database failed: No space left on device' });
    expect(await l.db.info()).toEqual({ error: { code: 'unavailable', message: expect.stringContaining('No space left on device') } });
    expect(await l.db.size()).toBeNull();
    await l.db.endSessions('quiet'); // nothing to end without a database
    expect(l.requests).toEqual([]);
    expect(l.log.has('db.unavailable')).toBe(true);
  });

  it("ends a user's sessions through the supervisor, and says so when some are left", async () => {
    const l = link('/nonexistent/.s.PGSQL.5432');
    await isReady(l);
    const ending = l.db.endSessions('quiet');
    await new Promise((r) => setTimeout(r, 50));
    expect(l.requests[0]).toMatchObject({ end: 'quiet' });
    l.say({ id: l.requests[0]!.id, ended: 2, left: 0 });
    await ending;
    const again = l.db.endSessions('work');
    await new Promise((r) => setTimeout(r, 50));
    l.say({ id: l.requests[1]!.id, ended: 1, left: 1 });
    await again; // a run is not kept from starting by the database, and the log says what is left
    expect(l.log.events.find((e) => e.event === 'db.sessions-not-ended')).toMatchObject({ level: 'error', fields: { user: 'work', left: 1 } });
  });

  it('a server that ended after it was ready ends the runner (once); one that never was ready does not', async () => {
    const l = link('/nonexistent/.s.PGSQL.5432');
    let ended = 0;
    l.db.onEnded(() => (ended += 1));
    await isReady(l);
    await new Promise((r) => setTimeout(r, 20));
    l.say({ state: 'ended', message: 'the database server ended: PANIC' });
    l.end();
    await new Promise((r) => setTimeout(r, 50));
    expect(ended).toBe(1);
    const never = link('/nonexistent/.s.PGSQL.5432');
    let neverEnded = 0;
    never.db.onEnded(() => (neverEnded += 1));
    never.end();
    await new Promise((r) => setTimeout(r, 50));
    expect(neverEnded).toBe(0);
    expect(never.db.state.state).toBe('failed');
  });
});
