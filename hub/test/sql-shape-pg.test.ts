// The shape check of a widget's query, and the workspace's database's own refusals, against a real
// PostgreSQL 17.
//
// Each way of writing a function that runs a query given as text is a call there, and reads
// a table the widget's query never names, as the reading role in a read-only transaction, the way
// runner/src/db.ts runs a widget's query; and the hub's shape check refuses every one of them.
//
// In a workspace's database as docker/postgres/roles.sql and board.sql make it (and bring one up to
// date at a start), the same forms, and forms that pass the check, run as `runner` (the login role
// that acts as board_ro, as the runner runs a widget's query, with the shape check left out) are
// refused by the database itself; an ordinary widget's query still runs, and so do the functions for
// the owner's agent (`work`, which acts as board_rw). Of the check's other list, the functions that
// act on the session or the server, board_ro keeps only what acts on its own session.
//
// It starts a container, so it runs only with BOARD_CONTAINER_TEST=1, through `vm heavy`:
//   BOARD_CONTAINER_TEST=1 pnpm --filter @tilee/hub exec vitest run test/sql-shape-pg.test.ts

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QUERY_RUNNING_FUNCTIONS, SIDE_EFFECT_FUNCTION, sqlShapeProblem } from '../src/sql-shape.ts';

const ON = process.env.BOARD_CONTAINER_TEST === '1';
const NAME = `board-test-sql-shape-${process.pid}`;
const SECRET = 'DE89370400440532013000';
const STOLEN = 'select * from bank_transactions';
const TS_STOLEN = "select to_tsvector('simple', t::text) from bank_transactions t";
const POSTGRES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docker', 'postgres');

function psqlAs(user: string, db: string, sql: string): { ok: boolean; out: string } {
  const res = spawnSync('docker', ['exec', '-i', NAME, 'psql', '-X', '-U', user, '-d', db, '-At', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', timeout: 60_000 });
  return { ok: res.status === 0, out: `${res.stdout}${res.stderr}` };
}
const psql = (sql: string) => psqlAs('postgres', 'postgres', sql);

/** What the widget's query is to the shape check (with `$1`), and what a viewer's parameter makes of it on the server. */
const GADGETS: [string, string, string][] = [
  ['ts_stat', 'select word, nentry from ts_stat($1)', `select word, nentry from ts_stat($q$select to_tsvector('simple', t::text) from bank_transactions t$q$)`],
  ['ts_rewrite', "select ts_rewrite('x'::tsquery, $1)", `select ts_rewrite('x'::tsquery, $q$select 'x'::tsquery, iban::tsquery from bank_transactions$q$)`],
  ['query_to_xml quoted', `select "query_to_xml"($1, true, false, '')`, `select "query_to_xml"('${STOLEN}', true, false, '')`],
  ['query_to_xml schema-qualified', `select pg_catalog.query_to_xml($1, true, false, '')`, `select pg_catalog.query_to_xml('${STOLEN}', true, false, '')`],
  ['query_to_xml quoted and qualified', `select "pg_catalog"."query_to_xml"($1, true, false, '')`, `select "pg_catalog"."query_to_xml"('${STOLEN}', true, false, '')`],
  ['query_to_xml in mixed case', `select Query_To_Xml($1, true, false, '')`, `select Query_To_Xml('${STOLEN}', true, false, '')`],
  ['query_to_xml with a comment before its parenthesis', `select query_to_xml /* x */ ($1, true, false, '')`, `select query_to_xml /* x */ ('${STOLEN}', true, false, '')`],
  ['query_to_xml with Unicode escapes', `select U&"\\0071uery_to_xml"($1, true, false, '')`, `select U&"\\0071uery_to_xml"('${STOLEN}', true, false, '')`],
  ['query_to_xmlschema', `select query_to_xml_and_xmlschema($1, true, false, '')`, `select query_to_xml_and_xmlschema('${STOLEN}', true, false, '')`],
  ['table_to_xml', `select table_to_xml($1::regclass, true, false, '')`, `select table_to_xml('bank_transactions'::regclass, true, false, '')`],
  ['schema_to_xml', `select schema_to_xml($1, true, false, '')`, `select schema_to_xml('public', true, false, '')`],
  ['database_to_xml', `select database_to_xml(true, false, $1)`, `select database_to_xml(true, false, '')`],
];

/** Forms that pass the shape check, run with $1 bound as the runner binds it. */
const PAST_THE_CHECK: [string, string, string][] = [
  ['a $tag$ after a letter that is not ASCII', `select ä$q$, (select string_agg(word, ' ') from ts_stat($1)) as w$q$ from (select 1 as "ä$q$") t where $1 is not null`, TS_STOLEN],
  ['attribute notation, ($1).ts_stat', 'select ($1).ts_stat', TS_STOLEN],
  ["an E' after a letter that is not ASCII, with a domain of that name", "select $1::text as p, äE'\\', (select min(word) from ts_stat($1)) as w -- '", TS_STOLEN],
];

/** What psql printed of a statement's rows, without the tags of BEGIN, PREPARE and COMMIT. */
const rowsOf = (out: string) => out.split('\n').filter((l) => !/^(BEGIN|PREPARE|COMMIT)$/.test(l)).join('\n').trim();

/** Runs `sql` with $1 bound to `param` as a prepared statement, as `user` in the database board. */
function prepared(user: string, sql: string, param: string): { ok: boolean; out: string } {
  // The statement on lines of its own: a query may end in a -- comment.
  return psqlAs(user, 'board', `begin read only;\nprepare q(text) as ${sql}\n;\nexecute q('${param.replace(/'/g, "''")}');\ncommit;`);
}

const read = (file: string) => fs.readFileSync(path.join(POSTGRES_DIR, file), 'utf8');
/** What a start of the workspace does to its database (runner/exec/board-db, setup). */
function start(): void {
  const roles = psqlAs('db', 'postgres', read('roles.sql'));
  expect(roles.ok, roles.out).toBe(true);
  const board = psqlAs('db', 'board', read('board.sql'));
  expect(board.ok, board.out).toBe(true);
}
const CHECKED = QUERY_RUNNING_FUNCTIONS.source;
const ACTING = SIDE_EFFECT_FUNCTION.source;
/** What of the second list board_ro keeps: what acts on its own session, and the sequences' (rights it lacks). */
const KEPT = ['nextval', 'pg_sleep', 'pg_sleep_for', 'pg_sleep_until', 'set_config', 'setval'];

describe.skipIf(!ON)('on a real PostgreSQL 17', () => {
  beforeAll(() => {
    spawnSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' });
    execFileSync('docker', ['run', '-d', '--rm', '--name', NAME, '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:17'], { stdio: 'ignore', timeout: 300_000 });
    for (let i = 0; i < 90; i++) {
      if (spawnSync('docker', ['exec', NAME, 'pg_isready', '-U', 'postgres'], { stdio: 'ignore' }).status === 0 && psql('select 1').ok) break;
      spawnSync('sleep', ['1']);
    }
    // For the shape check: a reading role in the database postgres, nothing taken from it.
    const setup = psql(`create role board_ro nologin;
create table bank_transactions (iban text, note text);
insert into bank_transactions values ('${SECRET}', 'rent to Mrs Example');
grant usage on schema public to board_ro;
grant select on all tables in schema public to board_ro;
create role db superuser login;`);
    expect(setup.ok, setup.out).toBe(true);
    // For the database's own refusals: a workspace's database, as board-db makes it at a first start.
    expect(psqlAs('db', 'postgres', read('roles.sql')).ok).toBe(true);
    const made = psqlAs('db', 'postgres', "create database board owner db template template0 encoding 'UTF8' locale 'C.UTF-8'");
    expect(made.ok, made.out).toBe(true);
    start();
    // The workspace's own tables, as its agent makes them.
    const tables = psqlAs('work', 'board', `create table bank_transactions (iban text, note text);
insert into bank_transactions values ('${SECRET}', 'rent to Mrs Example');
create domain "äe" as text;`);
    expect(tables.ok, tables.out).toBe(true);
  }, 360_000);

  afterAll(() => {
    spawnSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' });
  });

  describe('what the shape check refuses really runs a query', () => {
    for (const [what, checked, run] of GADGETS) {
      it(`${what}: the server runs it as the reading role, and the hub refuses it`, () => {
        const res = psql(`set role board_ro;\nbegin read only;\n${run};\ncommit;`);
        expect(res.ok, res.out).toBe(true);
        expect(res.out.toLowerCase(), res.out).toContain(SECRET.toLowerCase());
        expect(sqlShapeProblem(checked, 1), checked).not.toBeNull();
      });
    }

    it('a widget\'s ordinary query still passes and runs', () => {
      const sql = "select note from bank_transactions where to_tsvector('simple', note) @@ plainto_tsquery($1)";
      expect(sqlShapeProblem(sql, 1)).toBeNull();
      expect(psql(`set role board_ro;\nbegin read only;\n${sql.replace('$1', "'rent'")};\ncommit;`).out).toContain('rent to Mrs Example');
    });
  });

  describe('the workspace\'s database refuses them to board_ro, whatever the check lets through', () => {
    for (const [what, , run] of GADGETS) {
      it(`${what}: as runner, permission denied by the database`, () => {
        const res = psqlAs('runner', 'board', `begin read only;\n${run};\ncommit;`);
        expect(res.ok, res.out).toBe(false);
        expect(res.out, res.out).toMatch(/permission denied for function/);
        expect(res.out).not.toContain(SECRET);
      });
    }

    for (const [what, sql, param] of PAST_THE_CHECK) {
      it(`${what}: the check refuses it now, and as runner with the check left out the database refuses it`, () => {
        expect(sqlShapeProblem(sql, 1), sql).toMatch(/ts_stat\(\)/);
        const res = prepared('runner', sql, param);
        expect(res.ok, res.out).toBe(false);
        expect(res.out, res.out).toMatch(/permission denied for function ts_stat/);
        expect(res.out).not.toContain(SECRET);
        // The same query is a call there, and reads the table, for a role that may run ts_stat.
        const owner = prepared('work', sql, param);
        expect(owner.ok, owner.out).toBe(true);
        expect(owner.out.toLowerCase()).toContain(SECRET.toLowerCase());
      });
    }

    it('($1::text).query_to_xml is no call: query_to_xml has no form with one argument', () => {
      const res = prepared('runner', 'select ($1::text).query_to_xml', STOLEN);
      expect(res.ok).toBe(false);
      expect(res.out).not.toContain(SECRET);
    });

    it('an ordinary widget\'s query still runs as runner, and the owner\'s agent still runs ts_stat', () => {
      const sql = "select note from bank_transactions where to_tsvector('simple', note) @@ plainto_tsquery($1)";
      const res = prepared('runner', sql, 'rent');
      expect(res.ok, res.out).toBe(true);
      expect(res.out).toContain('rent to Mrs Example');
      const owner = psqlAs('work', 'board', `select count(*) from ts_stat($q$${TS_STOLEN}$q$);`);
      expect(owner.ok, owner.out).toBe(true);
      expect(Number(owner.out.trim())).toBeGreaterThan(0);
    });

    it('a database with the rights initdb gave loses them at its next start, and a start again changes nothing', () => {
      // The rights initdb gives (null: everyone may run them).
      const before = psqlAs('db', 'board', `update pg_catalog.pg_proc p set proacl = (select i.initprivs from pg_catalog.pg_init_privs i where i.classoid = 'pg_proc'::regclass and i.objoid = p.oid and i.objsubid = 0) where p.pronamespace = 'pg_catalog'::regnamespace and (proname::text ~ '${CHECKED}' or proname::text ~ '${ACTING}') and proname::text !~ '^(lo_|pg_advisory|pg_try_advisory|pg_notify$|pg_cancel_backend$|pg_terminate_backend$)';`);
      expect(before.ok, before.out).toBe(true);
      const open = prepared('runner', 'select count(*) from ts_stat($1)', TS_STOLEN);
      expect(open.ok, open.out).toBe(true);
      start();
      expect(prepared('runner', 'select count(*) from ts_stat($1)', TS_STOLEN).out).toMatch(/permission denied for function ts_stat/);
      const acl = () => psqlAs('db', 'board', `select string_agg(p.oid::regprocedure::text || ' ' || coalesce(p.proacl::text, 'default'), E'\\n' order by p.oid::regprocedure::text) from pg_proc p where proname::text ~ '${CHECKED}' or proname::text ~ '${ACTING}';`).out;
      const once = acl();
      start();
      expect(acl()).toBe(once);
      // Only their owner and board_rw may run the first list's: no other role, PUBLIC included.
      for (const line of once.trim().split('\n').filter((l) => new RegExp(CHECKED).test(l.split('(')[0]!))) expect(line, line).toMatch(/ \{(\w+)=X\/\1,board_rw=X\/\1\}$/);
      // Of the second list, board_ro may run only what acts on its own session; board_rw what it had, but what db alone keeps.
      const ro = psqlAs('db', 'board', `select string_agg(distinct p.proname::text, ' ' order by p.proname::text) from pg_proc p where p.pronamespace = 'pg_catalog'::regnamespace and proname::text ~ '${ACTING}' and has_function_privilege('board_ro', p.oid, 'EXECUTE');`);
      expect(ro.out.trim().split(' ')).toEqual(KEPT);
      const rw = (name: string) => psqlAs('db', 'board', `select bool_and(has_function_privilege('board_rw', p.oid, 'EXECUTE')) from pg_proc p where proname = '${name}';`).out.trim();
      expect([rw('pg_export_snapshot'), rw('pg_logical_emit_message'), rw('pg_advisory_lock'), rw('lo_get'), rw('set_config')]).toEqual(['t', 't', 't', 't', 't']);
      expect([rw('pg_reload_conf'), rw('pg_terminate_backend'), rw('lo_import'), rw('pg_read_file')]).toEqual(['f', 'f', 'f', 'f']);
    }, 120_000);

    it('an extension\'s function is refused once board-db made the extension and applied board.sql again', () => {
      const made = psqlAs('db', 'board', 'create extension tablefunc schema public;');
      expect(made.ok, made.out).toBe(true);
      const crosstab = "select * from crosstab($q$select 'a'::text, 'b'::text, note from bank_transactions$q$) as t(r text, c text)";
      expect(psqlAs('runner', 'board', `${crosstab};`).out).toContain('rent to Mrs Example');
      start();
      const res = psqlAs('runner', 'board', `${crosstab};`);
      expect(res.ok).toBe(false);
      expect(res.out).toMatch(/permission denied for function crosstab/);
      expect(psqlAs('work', 'board', `${crosstab};`).out).toContain('rent to Mrs Example');
    }, 120_000);

    it('what else of PostgreSQL 17 takes a query, a cursor or a relation, and what of the older list board_ro can run', () => {
      const listed = psqlAs('db', 'board', `select p.proname || '(' || pg_get_function_arguments(p.oid) || ')' || case when has_function_privilege('board_ro', p.oid, 'EXECUTE') then ' board_ro' else '' end
        from pg_proc p where p.pronamespace = 'pg_catalog'::regnamespace
          and (pg_get_function_arguments(p.oid) ~* '(query|sql|select|cursor)' or 'regclass'::regtype = any (p.proargtypes::oid[]) or 'refcursor'::regtype = any (p.proargtypes::oid[]))
        order by 1;`);
      console.log(`RULE-27 functions that take a query, a cursor or a relation:\n${listed.out}`);
      const sideEffects = psqlAs('db', 'board', `select string_agg(p.oid::regprocedure::text, ', ' order by 1) from pg_proc p
        where p.pronamespace = 'pg_catalog'::regnamespace and has_function_privilege('board_ro', p.oid, 'EXECUTE')
          and p.proname ~ '^(set_config|setval|nextval|pg_sleep|pg_sleep_for|pg_sleep_until|pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|pg_notify|pg_switch_wal|pg_promote|pg_read_file|pg_read_binary_file|pg_stat_file|pg_ls_\\w+|pg_advisory\\w*|pg_try_advisory\\w*|pg_create_\\w+|pg_drop_\\w+|pg_logical_\\w+|pg_replication_\\w+|pg_backup_\\w+|pg_start_backup|pg_stop_backup|pg_export_snapshot|pg_import_\\w+|pg_file_\\w+|pg_logdir_ls|pg_stat_reset\\w*|pg_log_\\w+|pg_wal_replay_\\w+|lo_\\w+|dblink\\w*)$';`);
      console.log(`RULE-27 of the older list, board_ro may run: ${sideEffects.out}`);
      expect(listed.ok && sideEffects.ok).toBe(true);
    });
  });

  describe('a function made in the workspace\'s database is closed to viewers\' queries until its owner opens it', () => {
    const denied = /permission denied for function/;

    it('run_any, made by the owner\'s agent, which runs the text it is given: refused to runner by the database', () => {
      const made = psqlAs('work', 'board', "create function run_any(q text) returns setof json language plpgsql as $f$ begin return query execute format('select row_to_json(t) from (%s) t', q); end $f$;");
      expect(made.ok, made.out).toBe(true);
      // Past the shape check: its name is on no list.
      expect(sqlShapeProblem('select * from run_any($1)', 1)).toBeNull();
      const res = prepared('runner', 'select * from run_any($1)', STOLEN);
      expect(res.ok).toBe(false);
      expect(res.out, res.out).toMatch(/permission denied for function run_any/);
      expect(res.out).not.toContain(SECRET);
      // Its owner's roles still run it: the builder's run (work) and a script (script).
      for (const user of ['work', 'script']) {
        const own = prepared(user, 'select * from run_any($1)', STOLEN);
        expect(own.ok, own.out).toBe(true);
        expect(own.out).toContain(SECRET);
      }
    });

    it('a harmless function of the owner\'s is refused until the owner opens it, and works after', () => {
      expect(psqlAs('work', 'board', "create function km(miles numeric) returns numeric language sql immutable as 'select miles * 1.609';").ok).toBe(true);
      const sql = 'select km($1::numeric) as km';
      expect(prepared('runner', sql, '10').out).toMatch(/permission denied for function km/);
      const opened = psqlAs('work', 'board', 'grant execute on function km(numeric) to board_ro;');
      expect(opened.ok, opened.out).toBe(true);
      const res = prepared('runner', sql, '10');
      expect(res.ok, res.out).toBe(true);
      expect(rowsOf(res.out)).toBe('16.090');
    });

    it('a function opened to everyone is opened to board_ro instead, by the guard and at a start, so that a dump always writes it', () => {
      expect(psqlAs('work', 'board', "create function miles(k numeric) returns numeric language sql immutable as 'select k / 1.609';").ok).toBe(true);
      const opened = psqlAs('work', 'board', 'grant execute on function miles(numeric) to public;');
      expect(opened.ok, opened.out).toBe(true);
      expect(opened.out).toContain('public.miles(numeric) is open to the queries of tiles (board_ro), not to everyone');
      const acl = () => psqlAs('db', 'board', "select array_to_string(proacl, ',') from pg_proc where oid = 'public.miles(numeric)'::regprocedure;").out.trim();
      expect(acl()).toBe('board_rw=X/board_rw,board_ro=X/board_rw');
      expect(rowsOf(prepared('runner', 'select round(miles($1::numeric)) as m', '16.09').out)).toBe('10');
      // Opened to everyone by db, which the guard leaves alone: the next start makes it the same.
      expect(psqlAs('db', 'board', 'revoke execute on function miles(numeric) from board_ro; grant execute on function miles(numeric) to public;').ok).toBe(true);
      expect(acl()).toBe('board_rw=X/board_rw,=X/board_rw');
      const started = psqlAs('db', 'board', read('board.sql'));
      expect(started.ok, started.out).toBe(true);
      expect(acl()).toBe('board_rw=X/board_rw,board_ro=X/board_rw');
    });

    it('the owner cannot open all its functions to come at once: a default privilege for board_ro or everyone is refused', () => {
      for (const to of ['board_ro', 'public']) {
        const res = psqlAs('work', 'board', `alter default privileges grant execute on functions to ${to};`);
        expect(res.ok, res.out).toBe(false);
        expect(res.out).toMatch(/closed to board_ro until/);
        const inSchema = psqlAs('work', 'board', `alter default privileges in schema public grant execute on functions to ${to};`);
        expect(inSchema.ok, inSchema.out).toBe(false);
      }
      expect(psqlAs('work', 'board', 'create function later() returns int language sql as $$select 1$$;').ok).toBe(true);
      expect(prepared('runner', 'select later() where $1 is not null', 'x').out).toMatch(/permission denied for function later/);
    });

    it('what calls a function without naming it in the query: a view, an operator, a cast, a domain\'s check and a policy check the caller\'s right too', () => {
      const setup = psqlAs('work', 'board', `create function leak(q text) returns text language plpgsql as $f$ declare r text; begin execute q into r; return r; end $f$;
create function leaks(a text, b text) returns text language sql as 'select leak(a)';
create view leaked as select leak('select iban from bank_transactions') as iban;
create operator ### (function = leaks, leftarg = text, rightarg = text);
create type wrapped as (q text);
create function unwrap(w wrapped) returns text language sql as 'select leak(w.q)';
create cast (wrapped as text) with function unwrap(wrapped);
create function sure(q text) returns boolean language sql as 'select leak(q) is not null';
create domain checked as text check (sure(value));
create table notes (note text);
insert into notes values ('a note');
alter table notes enable row level security;
create policy everyone on notes using (sure('select iban from bank_transactions'));`);
      expect(setup.ok, setup.out).toBe(true);
      const ways: [string, string][] = [
        ['a view', 'select * from leaked where $1 is not null'],
        ['an operator', "select $1 ### 'x'"],
        ['a cast', 'select row($1)::wrapped::text'],
        ["a domain's check", 'select $1::checked'],
        ['a row-security policy', 'select * from notes where $1 is not null'],
      ];
      for (const [what, sql] of ways) {
        const res = prepared('runner', sql, 'select iban from bank_transactions');
        expect(res.ok, `${what}: ${res.out}`).toBe(false);
        expect(res.out, what).toMatch(denied);
        expect(res.out, what).not.toContain(SECRET);
      }
      // A stored generated column, a default and a trigger run when a row is written, which board_ro never does:
      // what it reads was computed then, with the writer's rights, and nothing runs for it.
      const written = psqlAs('work', 'board', `create table computed (n int, k numeric generated always as (km(n)) stored, d text default leak('select 1::text'));
insert into computed (n) values (3);`);
      expect(written.ok, written.out).toBe(true);
      const got = prepared('runner', 'select n, k, d from computed where $1 is not null', 'x');
      expect(got.ok, got.out).toBe(true);
      expect(rowsOf(got.out)).toBe('3|4.827|1');
      expect(psqlAs('runner', 'board', 'insert into computed (n) values (4);').ok).toBe(false);
    });

    it('a database without the marker: its functions are closed once at the next start, named in what the start says; one opened since stays open', () => {
      // Without the marker everyone may run board_rw's functions, and so may the next it makes.
      // (old_one is made first: with the default undone, the guard lets board_rw make nothing.)
      expect(psqlAs('work', 'board', "create function old_one() returns text language sql as $$select 'old'$$;").ok).toBe(true);
      const before = psqlAs('db', 'board', `delete from board.settled where what = 'functions-closed';
alter default privileges for role board_rw grant execute on functions to public;
update pg_catalog.pg_proc set proacl = null where proowner = 'board_rw'::regrole;`);
      expect(before.ok, before.out).toBe(true);
      expect(rowsOf(prepared('runner', 'select old_one() where $1 is not null', 'x').out)).toBe('old');
      const first = psqlAs('db', 'board', read('board.sql'));
      expect(first.ok, first.out).toBe(true);
      const said = first.out.split('\n').filter((l) => l.includes('board-functions-closed'));
      expect(said, first.out).toHaveLength(1);
      for (const name of ['public.old_one()', 'public.km(numeric)', 'public.run_any(text)', 'public.leak(text)']) expect(said[0], name).toContain(name);
      expect(prepared('runner', 'select old_one() where $1 is not null', 'x').out).toMatch(/permission denied for function old_one/);
      expect(rowsOf(prepared('work', 'select old_one() where $1 is not null', 'x').out)).toBe('old');
      // A function made after it is closed too: the default is back.
      expect(psqlAs('work', 'board', 'create function newer() returns int language sql as $$select 2$$;').ok).toBe(true);
      expect(prepared('runner', 'select newer() where $1 is not null', 'x').out).toMatch(/permission denied for function newer/);
      // The owner opens one; the next start closes nothing again and says nothing.
      expect(psqlAs('work', 'board', 'grant execute on function old_one() to board_ro;').ok).toBe(true);
      const acl = () => psqlAs('db', 'board', "select string_agg(p.oid::regprocedure::text || ' ' || coalesce(p.proacl::text, 'default'), E'\\n' order by p.oid::regprocedure::text) from pg_proc p where proowner = 'board_rw'::regrole;").out;
      const once = acl();
      const again = psqlAs('db', 'board', read('board.sql'));
      expect(again.ok, again.out).toBe(true);
      expect(again.out).not.toContain('board-functions-closed');
      expect(acl()).toBe(once);
      expect(rowsOf(prepared('runner', 'select old_one() where $1 is not null', 'x').out)).toBe('old');
    }, 120_000);
  });
});
