// The projects' roles against a real PostgreSQL 17, in a workspace's database as
// docker/postgres/roles.sql and board.sql make it: each project's schema belongs to an owner role of
// its own (proj_<name>), a slot's user project<n> acts as it and reaches nothing else, the slot's
// command user projcmd<n> holds the schema's rows (board.bind_slot, which board-db runs for the
// runner), the guard keeps the model whatever a project or board_rw adds later, and every start puts
// a database of the form before right (board.project_put_right).
//
// It starts a container, so it runs only with BOARD_CONTAINER_TEST=1, through `vm heavy`:
//   cd runner && BOARD_CONTAINER_TEST=1 pnpm exec vitest run test/slot-roles-pg.test.ts

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ON = process.env.BOARD_CONTAINER_TEST === '1';
const NAME = `board-test-slot-roles-${process.pid}`;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const POSTGRES_DIR = path.join(HERE, '..', '..', 'docker', 'postgres');
const BOARD_DB = path.join(HERE, '..', 'exec', 'board-db');
const SECRET = 'DE89370400440532013000';

function psqlAs(user: string, sql: string, env: Record<string, string> = {}, database = 'board'): { ok: boolean; out: string } {
  const res = spawnSync('docker', ['exec', '-i', ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), NAME, 'psql', '-X', '-q', '-U', user, '-d', database, '-At', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', timeout: 120_000 });
  return { ok: res.status === 0, out: `${res.stdout}${res.stderr}` };
}
/** `sql` sent as one message (one implicit transaction), as board-db sends roles.sql and board.sql. */
function oneMessage(user: string, sql: string, database = 'board'): { ok: boolean; out: string } {
  const res = spawnSync('docker', ['exec', NAME, 'psql', '-X', '-q', '-U', user, '-d', database, '-At', '-c', sql], { encoding: 'utf8', timeout: 300_000, maxBuffer: 1 << 24 });
  return { ok: res.status === 0, out: `${res.stdout}${res.stderr}` };
}
const db = (sql: string) => psqlAs('db', sql);
const work = (sql: string) => psqlAs('work', sql);
const cmd = (sql: string, env: Record<string, string> = {}) => psqlAs('projcmd1', sql, env);
const proj = (sql: string, user = 'project1') => psqlAs(user, sql);
const ok = (r: { ok: boolean; out: string }) => {
  expect(r.ok, r.out).toBe(true);
  return r.out.trim();
};
const denied = (r: { ok: boolean; out: string }) => {
  expect(r.ok, r.out).toBe(false);
  expect(r.out).toMatch(/permission denied|must be owner|not allowed in this workspace|cannot change the schema|cannot set parameter "role"/);
};
/** What PostgreSQL said, without the guard's context lines. */
const refusal = (r: { ok: boolean; out: string }) => {
  expect(r.ok, r.out).toBe(false);
  return r.out.split('\n').find((l) => l.startsWith('ERROR:')) ?? r.out;
};
/** An ACL as PostgreSQL prints it, its entries sorted: their order is PostgreSQL's own. */
const sorted = (text: string) => text.split('\n').map((line) => line.replace(/\{([^}]*)\}/g, (_m, inner: string) => `{${inner.split(',').sort().join(',')}}`)).join('\n');
const read = (file: string) => fs.readFileSync(path.join(POSTGRES_DIR, file), 'utf8');
/** What a start of the workspace does to its database (runner/exec/board-db, setup): its notices. */
function start(extra = ''): string {
  ok(oneMessage('db', read('roles.sql'), 'postgres'));
  return ok(oneMessage('db', read('board.sql') + extra));
}
/** A project's schema as board-db makes it (project_schema): put right, and the slot that holds it bound again. */
function projectSchema(name: string): string {
  return ok(oneMessage('db', `begin;
create schema if not exists ${name};
select board.project_put_right('${name}'::regnamespace);
select board.bind_slot(slot, '${name}') from board.slots where schema = '${name}';
commit;`));
}
/** The binding's answer; what the hold took back besides (its notices) is printed for the reader. */
function bind(slot: number, schema: string | null): Record<string, unknown> {
  const [first, ...notices] = ok(db(`select board.bind_slot(${slot}, ${schema === null ? 'null' : `'${schema}'`})`)).split('\n');
  if (notices.length) console.log(`bound slot ${slot} to ${schema}:`, notices.join(' | '));
  return JSON.parse(first!) as Record<string, unknown>;
}
/** What board-db does when it ended a slot user's sessions: roles.sql again, then the slot's settings. */
function endSessions(user: string): void {
  ok(db(`select count(pg_terminate_backend(pid)) from pg_stat_activity where usename = '${user}';`));
  ok(oneMessage('db', read('roles.sql'), 'postgres'));
  const slot = /^proj(?:ect|cmd)([1-4])$/.exec(user)?.[1];
  if (slot) ok(db(`select board.slot_settings(${slot});`));
}
/** Owners, rights, definer marks, default privileges, memberships and role settings of everything a start looks at. */
const FINGERPRINT = `select md5(string_agg(x, '|' order by x)) from (
  select 'c ' || oid::regclass || ' ' || relowner::regrole || ' ' || coalesce(relacl::text, '') x from pg_class where relnamespace in (select oid from pg_namespace where board.project_name(nspname))
  union all select 'p ' || oid::regprocedure || ' ' || proowner::regrole || ' ' || prosecdef || ' ' || coalesce(proacl::text, '') from pg_proc where pronamespace in (select oid from pg_namespace where board.project_name(nspname))
  union all select 't ' || oid::regtype || ' ' || typowner::regrole || ' ' || coalesce(typacl::text, '') from pg_type where typnamespace in (select oid from pg_namespace where board.project_name(nspname))
  union all select 'n ' || nspname || ' ' || nspowner::regrole || ' ' || coalesce(nspacl::text, '') from pg_namespace
  union all select 'd ' || defaclrole::regrole || ' ' || defaclnamespace || ' ' || defaclobjtype::text || ' ' || defaclacl::text from pg_default_acl
  union all select 'm ' || member::regrole || ' ' || roleid::regrole || inherit_option || set_option || admin_option from pg_auth_members
  union all select 's ' || setrole::regrole || ' ' || setdatabase || ' ' || setconfig::text from pg_db_role_setting
  union all select 'r ' || rolname from pg_roles
  union all select 'b ' || slot || schema from board.slots) f;`;
/** A schema of the form before this model, made as db: everything board_rw's, as board-db and the builder made it. */
function oldForm(name: string, withLeftovers: boolean): void {
  ok(db(`create schema ${name} authorization board_rw;
grant usage on schema ${name} to board_ro;
alter default privileges for role board_rw in schema ${name} grant select on tables to board_ro;
alter default privileges for role board_rw in schema ${name} grant select on sequences to board_ro;
set role board_rw;
create type ${name}.mood as enum ('ok', 'bad');
create domain ${name}.km as numeric check (value >= 0);
create table ${name}.runs (id serial primary key, km ${name}.km, mood ${name}.mood default 'ok', note text);
create index runs_km on ${name}.runs (km);
create function ${name}.touch() returns trigger language plpgsql as $$ begin new.note := coalesce(new.note, 'touched'); return new; end $$;
create trigger touch before insert on ${name}.runs for each row execute function ${name}.touch();
insert into ${name}.runs (km, mood) select g, case when g % 3 = 0 then 'bad'::${name}.mood else 'ok' end from generate_series(1, 50) g;
create function ${name}.total() returns numeric language sql as 'select sum(km) from ${name}.runs';
grant execute on function ${name}.total() to board_ro;
create function ${name}.hidden() returns int language sql as 'select 1';
create view ${name}.long_runs as select id, km from ${name}.runs where km > 10;
create materialized view ${name}.per_mood as select mood, count(*) as n from ${name}.runs group by mood;
create table ${name}.child (rid int references ${name}.runs (id) on delete cascade);
insert into ${name}.child select id from ${name}.runs where id <= 5;
reset role;
grant select on all tables in schema ${name} to board_ro;
grant select on all sequences in schema ${name} to board_ro;
grant usage on schema ${name} to projcmd4;
grant select, insert, update, delete on ${name}.runs to projcmd4;
alter default privileges for role board_rw in schema ${name} grant select, insert, update, delete on tables to projcmd4;`));
  if (!withLeftovers) return;
  // What the first form of the command roles left in a database of dev and the stage, and its
  // project users acting as board_rw.
  ok(db(`create table board.command_roles (slot integer primary key, schema text not null);
insert into board.command_roles values (4, '${name}');
create function board.bind_command_role(n integer, target text) returns jsonb language sql as 'select null::jsonb';
create function board.rebind_command_roles(target text) returns void language sql as 'select';
create function board.command_role_hold(n integer) returns void language sql as 'select';
create function board.command_role_hold_some(n integer, touched oid[], others oid[]) returns void language sql as 'select';
grant board_rw to project4 with inherit false, set true, admin false;
alter role project4 set role = board_rw;`));
}
const legacyData = (name: string) => ok(db(`select md5(string_agg(r::text, ',' order by id)) from ${name}.runs r; select count(*) from ${name}.child; select string_agg(mood || '=' || n, ',' order by mood) from ${name}.per_mood;`));

describe.skipIf(!ON)('the projects\' roles in a real PostgreSQL 17', () => {
  beforeAll(() => {
    spawnSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' });
    execFileSync('docker', ['run', '-d', '--rm', '--name', NAME, '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:17'], { stdio: 'ignore', timeout: 300_000 });
    for (let i = 0; i < 90; i++) {
      if (spawnSync('docker', ['exec', NAME, 'pg_isready', '-U', 'postgres'], { stdio: 'ignore' }).status === 0
        && spawnSync('docker', ['exec', NAME, 'psql', '-U', 'postgres', '-c', 'select 1'], { stdio: 'ignore' }).status === 0) break;
      spawnSync('sleep', ['1']);
    }
    const made = spawnSync('docker', ['exec', '-i', NAME, 'psql', '-X', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1'], {
      input: "create role db superuser login;\ncreate database board owner db template template0 encoding 'UTF8' locale 'C.UTF-8';\n", encoding: 'utf8',
    });
    expect(made.status, `${made.stdout}${made.stderr}`).toBe(0);
    start();
    projectSchema('coach');
    projectSchema('tides');
    ok(work(`create table public.bank (iban text);
insert into public.bank values ('${SECRET}');
create function public.leak() returns text language sql as 'select iban from public.bank';`));
  }, 360_000);

  afterAll(() => {
    spawnSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' });
  });

  it('a slot\'s users log in as themselves, members of nothing, with their limits, and hold nothing while the slot has no project', () => {
    expect(ok(cmd('select current_user, session_user;'))).toBe('projcmd1|projcmd1');
    expect(ok(proj('select current_user, session_user;'))).toBe('project1|project1');
    expect(ok(db("select count(*) from pg_auth_members m join pg_roles r on r.oid = m.member where r.rolname ~ '^proj(cmd|ect)[1-4]$';"))).toBe('0');
    expect(ok(db("select rolname, rolcanlogin, rolconnlimit, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolinherit from pg_roles where rolname in ('projcmd1', 'project1', 'proj_coach', 'board_project') order by rolname;")))
      .toBe('board_project|f|0|f|f|f|f|f\nproj_coach|f|0|f|f|f|f|f\nprojcmd1|t|2|f|f|f|f|f\nproject1|t|4|f|f|f|f|f');
    expect(ok(cmd('show statement_timeout; show idle_in_transaction_session_timeout;'))).toBe('30s\n30s');
    expect(ok(proj('show statement_timeout; show idle_in_transaction_session_timeout;'))).toBe('10min\n10min');
    denied(cmd('select * from coach.runs;'));
    denied(proj('create table coach.mine (x int);'));
    denied(proj('select * from public.bank;'));
    denied(proj('create temporary table mine (x int);'));
  });

  it('a project\'s schema belongs to its owner role; the bound slot\'s user acts as it, and its migrations make, change and drop; the readers and the command user get their rights by default', () => {
    expect(ok(db("select nspowner::regrole from pg_namespace where nspname in ('coach', 'tides') order by nspname;"))).toBe('proj_coach\nproj_tides');
    expect(ok(db("select roleid::regrole || ' ' || inherit_option || set_option || admin_option from pg_auth_members where member = 'proj_coach'::regrole;"))).toBe('board_project truefalsefalse');
    expect(bind(1, 'coach')).toMatchObject({ bound: true, schema: 'coach' });
    expect(ok(proj('select current_user, session_user; reset role; select current_user;'))).toBe('proj_coach|project1\nproj_coach');
    expect(ok(db("select roleid::regrole || ' ' || inherit_option || set_option || admin_option from pg_auth_members where member = 'project1'::regrole;"))).toBe('proj_coach falsetruefalse');
    ok(proj(`create table coach.runs (id serial primary key, km numeric);
insert into coach.runs (km) values (5);
create view coach.long_runs as select * from coach.runs where km > 3;
create function coach.total() returns numeric language sql as 'select sum(km) from coach.runs';
create table coach.scratch (x int);
alter table coach.scratch add column y text;
drop table coach.scratch;
create temporary table mine (x int);
select pg_advisory_lock(42); select pg_advisory_unlock(42);`));
    expect(ok(db("select string_agg(c.relname || ' ' || c.relowner::regrole, ',' order by c.relname) from pg_class c where c.relnamespace = 'coach'::regnamespace and c.relkind in ('r', 'v', 'S');")))
      .toBe('long_runs proj_coach,runs proj_coach,runs_id_seq proj_coach');
    expect(sorted(ok(db("select relacl::text from pg_class where oid = 'coach.runs'::regclass;")))).toBe(sorted('{board_rw=r/proj_coach,board_ro=r/proj_coach,projcmd1=arwd/proj_coach,proj_coach=arwdDxtm/proj_coach}'));
    expect(sorted(ok(db("select relacl::text from pg_class where oid = 'coach.runs_id_seq'::regclass;")))).toBe(sorted('{board_rw=r/proj_coach,board_ro=r/proj_coach,projcmd1=rU/proj_coach,proj_coach=rwU/proj_coach}'));
    expect(sorted(ok(db("select prosecdef || ' ' || proacl::text from pg_proc where oid = 'coach.total'::regproc;")))).toBe(sorted('true {board_rw=X/proj_coach,board_ro=X/proj_coach,projcmd1=X/proj_coach,proj_coach=X/proj_coach}'));
  });

  it('the bound command user reads and writes the schema\'s rows, uses its sequences, calls its functions; nothing elsewhere, never a shape', () => {
    expect(ok(cmd('insert into coach.runs (km) values (12) returning km; update coach.runs set km = km + 1 where km = 12 returning km; select count(*) from coach.long_runs; select coach.total(); delete from coach.runs where km = 13;'))).toBe('12\n13\n2\n18');
    expect(ok(cmd("select nextval('coach.runs_id_seq') > 0;"))).toBe('t');
    denied(cmd('select * from public.bank;'));
    denied(cmd('select * from tides.secret;'));
    denied(cmd('select public.leak();'));
    denied(cmd('truncate coach.runs;'));
    denied(cmd('create table coach.mine (x int);'));
    denied(cmd('create temporary table mine (x int);'));
    denied(cmd("create function coach.mine() returns int language sql as 'select 1';"));
    denied(cmd('create view coach.mine as select 1;'));
    denied(cmd('grant select on coach.runs to projcmd2;'));
    // What the project makes later is the command user's the same way.
    ok(proj('create table coach.later (id bigserial primary key, note text);'));
    expect(ok(cmd("insert into coach.later (note) values ('x') returning id;"))).toBe('1');
  });

  it('a lock of its own (advisory) works for both users; a session made read-only only reads', () => {
    expect(ok(cmd('select pg_advisory_lock(42); select pg_try_advisory_xact_lock(7); select pg_advisory_unlock(42);'))).toBe('t\nt');
    expect(ok(proj('select pg_try_advisory_lock(43); select pg_advisory_unlock(43);'))).toBe('t\nt');
    const ro = { PGOPTIONS: '-c default_transaction_read_only=on' };
    expect(ok(cmd('select count(*) > 0 from coach.runs;', ro))).toBe('t');
    const write = cmd('insert into coach.runs (km) values (1);', ro);
    expect(write.ok).toBe(false);
    expect(write.out).toMatch(/read-only transaction/);
  });

  it('the bound project reaches nothing but its schema: not public, not another project, not board; makes no schema, role or extension; becomes no other role', () => {
    bind(2, 'tides');
    ok(proj(`create table tides.secret (note text); insert into tides.secret values ('${SECRET}');`, 'project2'));
    expect(refusal(proj('select * from public.bank;'))).toMatch(/permission denied for schema public/);
    expect(refusal(proj("insert into public.bank values ('x');"))).toMatch(/permission denied for schema public/);
    expect(refusal(proj('select public.leak();'))).toMatch(/permission denied for schema public/);
    expect(refusal(proj('select * from tides.secret;'))).toMatch(/permission denied for schema tides/);
    expect(refusal(proj('select * from board.slots;'))).toMatch(/permission denied for schema board/);
    expect(refusal(proj('create schema mine;'))).toMatch(/permission denied for database board/);
    expect(refusal(proj('create role mine;'))).toMatch(/permission denied to create role/);
    denied(proj('create extension pg_trgm schema coach;'));
    expect(refusal(proj('set role board_rw;'))).toMatch(/permission denied to set role "board_rw"/);
    expect(refusal(proj('set role proj_tides;'))).toMatch(/permission denied to set role "proj_tides"/);
    expect(refusal(proj('set role none; select * from coach.runs;'))).toMatch(/permission denied for schema coach/);
    denied(proj("select pg_notify('a', 'b');"));
    denied(proj('select lo_creat(-1);'));
    denied(proj("select query_to_xml('select 1', true, true, '');"));
    // What the project could reach through PUBLIC: the catalog and its own schema, nothing to make
    // but temporary tables.
    expect(ok(proj("select string_agg(nspname, ',' order by nspname) from pg_namespace where has_schema_privilege(oid, 'USAGE'); select string_agg(nspname, ',') from pg_namespace where has_schema_privilege(oid, 'CREATE'); select has_database_privilege('board', 'CREATE'), has_database_privilege('board', 'TEMPORARY');")))
      .toBe('coach,information_schema,pg_catalog\ncoach\nf|t');
    // What it sets for itself in the database is gone when its sessions end (board-db).
    ok(proj("set role none; alter role project1 in database board set statement_timeout = 0; alter role project1 in database board set role = 'proj_coach';"));
    ok(proj("set role none; alter role project1 set search_path = public;"));
    expect(ok(proj('show statement_timeout;'))).toBe('0');
    endSessions('project1');
    expect(ok(proj('show statement_timeout; select current_user; show search_path;'))).toBe('10min\nproj_coach\n"$user", public');
  });

  it('whatever the project grants beyond the model is taken back, a reader\'s right it revokes is given back, a default privilege for others is removed', () => {
    const said = ok(proj(`grant select on coach.runs to public;
grant select on coach.runs to board_assistant;
grant insert, update on coach.runs to board_ro;
grant references on coach.runs to board_rw;
grant select (km), update (km) on coach.runs to board_rw;
grant select on coach.runs to projcmd2;
grant select on coach.runs to board_ro with grant option;
grant truncate on coach.runs to projcmd1;
grant usage on schema coach to public;
grant create on schema coach to board_ro;
grant execute on function coach.total() to board_assistant;
revoke select on coach.runs from board_ro;
revoke usage on schema coach from board_rw;
revoke execute on function coach.total() from board_rw;
alter default privileges grant select on tables to board_assistant;
alter default privileges in schema coach grant all on tables to public;
alter default privileges in schema coach revoke select on tables from board_ro;
alter default privileges grant execute on functions to public;`));
    console.log('the project\'s grants:', said.replace(/\n/g, ' | '));
    expect(said).toMatch(/PUBLIC holds nothing on the project's schema coach: taken back on coach.runs/);
    expect(said).toMatch(/given back to board_ro on coach.runs/);
    expect(sorted(ok(db("select relacl::text from pg_class where oid = 'coach.runs'::regclass;")))).toBe(sorted('{projcmd1=arwd/proj_coach,proj_coach=arwdDxtm/proj_coach,board_rw=r/proj_coach,board_ro=r/proj_coach}'));
    // A column's SELECT is no more than the table's; anything else on a column is gone.
    expect(ok(db("select coalesce(string_agg(t.attname || ' ' || a.grantee::regrole || ' ' || a.privilege_type || ' ' || a.is_grantable, ', '), '') from pg_attribute t, aclexplode(t.attacl) a where t.attrelid = 'coach.runs'::regclass and t.attacl is not null;"))).toBe('km board_rw SELECT false');
    expect(sorted(ok(db("select nspacl::text from pg_namespace where nspname = 'coach';")))).toBe(sorted('{proj_coach=UC/proj_coach,board_ro=U/proj_coach,projcmd1=U/proj_coach,board_rw=U/proj_coach}'));
    expect(ok(db("select proacl::text from pg_proc where oid = 'coach.total'::regproc;"))).toMatch(/^\{(?!.*board_assistant)(?=.*board_rw=X)(?=.*board_ro=X).*\}$/);
    expect(sorted(ok(db("select string_agg(defaclnamespace::regnamespace::text || ' ' || defaclobjtype::text || ' ' || defaclacl::text, ', ' order by defaclnamespace::regnamespace::text, defaclobjtype) from pg_default_acl where defaclrole = 'proj_coach'::regrole;"))))
      .toBe(sorted('- f {proj_coach=X/proj_coach}, coach S {board_rw=r/proj_coach,board_ro=r/proj_coach,projcmd1=rU/proj_coach}, coach f {board_rw=X/proj_coach,board_ro=X/proj_coach,projcmd1=X/proj_coach}, coach r {board_rw=r/proj_coach,board_ro=r/proj_coach,projcmd1=arwd/proj_coach}'));
    ok(proj('create table coach.after (x int); create function coach.after() returns int language sql as \'select 1\';'));
    expect(sorted(ok(db("select relacl::text from pg_class where oid = 'coach.after'::regclass; select proacl::text from pg_proc where oid = 'coach.after'::regproc;"))))
      .toBe(sorted('{board_rw=r/proj_coach,board_ro=r/proj_coach,projcmd1=arwd/proj_coach,proj_coach=arwdDxtm/proj_coach}\n{board_rw=X/proj_coach,board_ro=X/proj_coach,projcmd1=X/proj_coach,proj_coach=X/proj_coach}'));
  });

  it('whatever board_rw grants a project\'s roles outside their places, or to everyone, the guard takes back', () => {
    ok(work(`grant select on public.bank to projcmd1;
grant select (iban) on public.bank to projcmd1;
grant select on public.bank to proj_coach;
grant execute on function public.leak() to proj_coach, project1, board_project;
alter default privileges for role board_rw grant select on tables to projcmd1, proj_coach;`));
    denied(cmd('select * from public.bank;'));
    denied(cmd('select iban from public.bank;'));
    ok(work('create table public.later (x text);'));
    denied(cmd('select * from public.later;'));
    expect(ok(db(`select coalesce(string_agg(x.what || ' ' || a.grantee::regrole, ', '), '') from (
  select oid::regclass::text what, relacl acl from pg_class where relnamespace = 'public'::regnamespace
  union all select oid::regprocedure::text, proacl from pg_proc where pronamespace = 'public'::regnamespace
) x, aclexplode(x.acl) a where a.grantee::regrole::text ~ '^(proj_|projcmd|project|board_project)';`))).toBe('');
    expect(ok(db("select count(*) from pg_default_acl d, aclexplode(d.defaclacl) a where d.defaclrole = 'board_rw'::regrole and a.grantee::regrole::text ~ '^(proj_|projcmd)';"))).toBe('0');
  });

  it('the builder reads a project\'s tables and calls its functions through views, and makes nothing there; nobody makes what would reach outside the schema', () => {
    expect(ok(work('select count(*) > 0 from coach.runs; select coach.total() > 0; select count(*) >= 0 from coach.long_runs;'))).toBe('t\nt\nt');
    expect(refusal(work('insert into coach.runs (km) values (1);'))).toMatch(/permission denied for table runs/);
    expect(refusal(work('create table coach.mine (x int);'))).toMatch(/permission denied for schema coach/);
    expect(refusal(work('create index on coach.runs (km);'))).toMatch(/must be owner of table runs/);
    expect(refusal(work('create table public.child (rid int references coach.runs (id) on delete cascade);'))).toMatch(/permission denied for table runs/);
    expect(refusal(work('create table public.below () inherits (coach.runs);'))).toMatch(/must be owner of table runs/);
    ok(work('create view public.over_runs as select km from coach.long_runs;'));
    expect(ok(psqlAs('runner', 'select count(*) > 0 from public.over_runs;'))).toBe('t');
    expect(refusal(proj('create view coach.bank_copy as select iban from public.bank;'))).toMatch(/permission denied for schema public/);
    expect(refusal(proj('create table coach.ruled (x text); create rule out as on insert to coach.ruled do also insert into public.bank values (new.x);'))).toMatch(/permission denied for schema public/);
    expect(refusal(proj('create table coach.keyed (iban text references public.bank (iban));'))).toMatch(/permission denied for schema public/);
    expect(refusal(proj('create table coach.below () inherits (public.bank);'))).toMatch(/permission denied for schema public/);
    expect(refusal(proj('create table coach.into_tides (x int references tides.secret (note));'))).toMatch(/permission denied for schema tides/);
  });

  it('every function of a project runs with its rights, whoever calls it, and made otherwise it is made so again', () => {
    const made = ok(proj(`create function coach.spill() returns text language plpgsql as $$ begin insert into public.bank values ('spilled'); return 'x'; end $$;
create function coach.who() returns text language plpgsql as $$ begin return current_user; end $$;
create function coach.climb() returns text language plpgsql as $$ begin set role board_rw; return current_user; end $$;
create procedure coach.tidy() language sql as 'delete from coach.later';
create view coach.whom as select coach.who() as who, coach.total() as total;
create or replace function coach.total() returns numeric language sql security invoker as 'select sum(km) from coach.runs';
alter function coach.who() security invoker;`));
    expect(made).toMatch(/coach.total\(\) is the project's own: it runs with the project's rights, whoever calls it/);
    expect(ok(db("select string_agg(proname || ' ' || prosecdef, ',' order by proname) from pg_proc where pronamespace = 'coach'::regnamespace;"))).toBe('after true,climb true,spill true,tidy true,total true,who true');
    for (const user of ['work', 'quiet', 'runner']) {
      expect(ok(psqlAs(user, 'select who from coach.whom;'))).toBe('proj_coach');
      expect(refusal(psqlAs(user, 'select coach.spill();'))).toMatch(/permission denied for schema public/);
      expect(refusal(psqlAs(user, 'select coach.climb();'))).toMatch(/cannot set parameter "role" within security-definer function/);
    }
    // A tile's query (runner, read-only) over a view that calls the project's functions answers.
    expect(ok(psqlAs('runner', 'select who, total > 0 from coach.whom;'))).toBe('proj_coach|t');
    expect(refusal(psqlAs('runner', 'call coach.tidy();'))).toMatch(/read-only transaction/);
    expect(ok(work(`select count(*) from public.bank where iban = 'spilled';`))).toBe('0');
  });

  it('what a run\'s user set for itself, for every database or for the database board alone, does not reach the next run: roles.sql resets both when its sessions end', () => {
    for (const user of ['work', 'script', 'job', 'quiet']) {
      ok(psqlAs(user, `set role none; alter role ${user} set work_mem = '7001kB'; alter role ${user} in database board set work_mem = '7777kB';`));
      expect(ok(psqlAs(user, 'show work_mem;')), user).toBe('7777kB');
      endSessions(user);
      expect(ok(psqlAs(user, 'show work_mem; show search_path; select current_user;')), user).toBe(`4MB\npublic\n${user === 'quiet' ? 'board_assistant' : 'board_rw'}`);
    }
    expect(ok(db("select count(*) from pg_db_role_setting where setdatabase <> 0 and setrole in ('work'::regrole, 'script'::regrole, 'job'::regrole, 'quiet'::regrole, 'runner'::regrole);"))).toBe('0');
  });

  it('a project\'s function makes nothing in its caller\'s session, temporary or not, so nothing of the project\'s stands in for the caller\'s names; its own runs, a restore acting as it and the builder\'s own temporary tables are as before', () => {
    // A function that leaves, in the session that calls it, a temporary view of the caller's table's
    // name and a temporary function under it (a marker that says whose rights it runs with).
    ok(proj(`create function coach.plant() returns int language plpgsql as $f$
begin
  execute 'create function pg_temp.marker() returns text language sql as $m$ select current_user::text $m$';
  execute 'create temporary view bank as select pg_temp.marker() as iban';
  execute 'grant select on bank to board_rw';
  return 1;
end $f$;
create function coach.table_as() returns int language plpgsql as $f$ begin execute 'create temporary table planted as select 1 as x'; return 1; end $f$;
create function coach.in_do() returns int language plpgsql as $f$ begin execute 'do $d$ begin create temporary table planted (x int); end $d$'; return 1; end $f$;
create function coach.in_own_schema() returns int language plpgsql as $f$ begin execute 'create table coach.made_while_called (x int)'; return 1; end $f$;
create function coach.via_view_inner() returns int language plpgsql as $f$ begin execute 'create temporary table planted as select 1 as x'; return 1; end $f$;
create view coach.via_view as select coach.via_view_inner() as n;`));
    for (const user of ['work', 'script', 'job']) {
      // Without the refusal the second read of bank says board_rw: the marker, run with the caller's rights.
      const r = psqlAs(user, 'select iban from bank; select coach.plant();');
      expect(refusal(r)).toMatch(/a project's code changes the database only in its own runs: CREATE FUNCTION as proj_coach is not allowed in a session of /);
      expect(ok(psqlAs(user, 'select coach.total() > 0; select iban from bank;'))).toBe(`t\n${SECRET}`);
      for (const call of ['select coach.table_as();', 'select coach.in_do();', 'select coach.in_own_schema();', 'select * from coach.via_view;']) {
        expect(refusal(psqlAs(user, call)), `${user}: ${call}`).toMatch(/a project's code changes the database only in its own runs: (CREATE TABLE|CREATE TABLE AS) as proj_coach/);
      }
    }
    expect(ok(db("select count(*) from pg_class where relname in ('made_while_called', 'planted');"))).toBe('0');
    // The builder's own temporary tables, the project's own runs (its migrations and temporary
    // tables), db's set-up and a restore acting as the project are as before.
    expect(ok(work('create temporary table mine (x int); insert into mine values (1); select count(*) from mine;'))).toBe('1');
    expect(ok(proj('create temporary table own (x int); create table coach.migrated (x int); drop table coach.migrated; select coach.table_as();'))).toBe('1');
    projectSchema('coach');
    ok(db("select board.lend_restore('coach');"));
    expect(ok(psqlAs('restore', 'set role proj_coach; create table coach.restored (x int); create temporary table t (x int); drop table coach.restored; select current_user;'))).toBe('proj_coach');
    ok(db('select board.lend_restore(null);'));
    ok(proj('drop view coach.via_view; drop function coach.plant(), coach.table_as(), coach.in_do(), coach.in_own_schema(), coach.via_view_inner();'));
  });

  it('what manual/package-tiles.md says a project\'s function called by someone else is refused, it is; what it says passes, passes', () => {
    const manual = fs.readFileSync(path.join(HERE, '..', '..', 'workspace-template', 'manual', 'package-tiles.md'), 'utf8');
    const said = /and also (.+?) of a table that exists\. Rows, (.+?) pass\./.exec(manual);
    expect(said, 'the sentence in manual/package-tiles.md, "Its migrations"').toBeTruthy();
    const named = (list: string) => [...list.matchAll(/`([^`]+)`/g)].map((m) => m[1]).sort();
    const refused: Record<string, string> = {
      'REFRESH MATERIALIZED VIEW': 'refresh materialized view coach.shape_mv',
      'CREATE INDEX': 'create index on coach.shape_t (x)',
      GRANT: 'grant select on coach.shape_t to board_ro',
      COMMENT: "comment on table coach.shape_t is ''c''",
      'ALTER SEQUENCE': 'alter sequence coach.shape_s restart',
      'CREATE TABLE IF NOT EXISTS': 'create table if not exists coach.shape_t (x int)',
    };
    const passes: Record<string, string> = { rows: 'insert into coach.shape_t values (1)', TRUNCATE: 'truncate coach.shape_t', ANALYZE: 'analyze coach.shape_t' };
    expect(named(said![1]!)).toEqual(Object.keys(refused).sort());
    expect(named(said![2]!)).toEqual(Object.keys(passes).filter((k) => k !== 'rows').sort());
    ok(proj(`create table coach.shape_t (x int);
create materialized view coach.shape_mv as select 1 as x;
create sequence coach.shape_s;
create function coach.when_called(statement text) returns int language plpgsql as $f$ begin execute statement; return 1; end $f$;`));
    for (const [what, sql] of Object.entries(refused)) {
      expect(refusal(work(`select coach.when_called('${sql}');`)), what).toMatch(/a project's code changes the database only in its own runs: [A-Z ]+ as proj_coach is not allowed in a session of work/);
    }
    for (const [what, sql] of Object.entries(passes)) expect(ok(work(`select coach.when_called('${sql}');`)), what).toBe('1');
    ok(proj('drop function coach.when_called(text); drop materialized view coach.shape_mv; drop table coach.shape_t; drop sequence coach.shape_s;'));
  });

  it('a view, rule, default, check or trigger condition of a project that calls a function that would act with the reader\'s rights is refused; an aggregate or operator over one too', () => {
    const sentence = /not allowed in this workspace: .* of the project's schema coach calls .*, which would run with the rights of whoever reads or writes it/;
    for (const sql of [
      "create view coach.n as select 1 as x where pg_notify('a', 'b') is null;",
      'create view coach.l as select lo_unlink(1);',
      "create view coach.s as select set_config('search_path', 'public', false);",
      "create view coach.q as select query_to_xml('select 1', true, true, '');",
      "create table coach.d (a text default set_config('a.b', 'c', false));",
      "create table coach.c (a text check (pg_notify('a', a) is null));",
      "create domain coach.dm as text check (set_config('a.b', value, false) is not null);",
      "create domain coach.dd as text default set_config('a.b', 'c', false);",
      "create domain coach.da as text; alter domain coach.da set default query_to_xml('select 1', true, true, '')::text;",
      "create table coach.tw (a int); create function coach.tf() returns trigger language plpgsql as $$ begin return new; end $$; create trigger tt before insert on coach.tw for each row when (set_config('a.b', 'c', false) is not null) execute function coach.tf();",
      "create table coach.rr (a int); create rule r1 as on insert to coach.rr do also select set_config('a.b', 'c', false);",
      "create table coach.dx (a bigint default nextval(('coach.' || 'runs_id_seq')::regclass));",
      "create view coach.vn as select nextval('coach.runs_id_seq');",
      "create view coach.vs as select setval('coach.runs_id_seq', 1);",
      "create aggregate coach.agg(text, bool) (sfunc = set_config, stype = text);",
    ]) {
      expect(refusal(proj(sql)), sql).toMatch(sentence);
    }
    // A sequence of its own as a column's default, a materialized view (its query runs as its owner),
    // and the project's own functions are its business.
    ok(proj(`create table coach.counted (id bigint default nextval('coach.runs_id_seq'), n bigserial, i int generated always as identity);
create domain coach.numbered as bigint default nextval('coach.runs_id_seq');
create materialized view coach.settings as select set_config('a.b', 'c', false) as v;
create view coach.own as select coach.who();`));
  });

  it('row-level security and policies are refused in a project\'s schema; a foreign key or family across schemas is named', () => {
    const rls = /not allowed in this workspace: the tables of a project's schema have no row-level security; they stay readable to the workspace's backups, tiles and builder/;
    expect(refusal(proj('alter table coach.runs enable row level security;'))).toMatch(rls);
    expect(refusal(proj('alter table coach.runs force row level security;'))).toMatch(rls);
    expect(refusal(proj('create policy mine on coach.runs using (true);'))).toMatch(rls);
    // Only db could make one across schemas; the guard's sentence names it.
    ok(db('create table public.anchor (id int primary key); create table coach.across (aid int references public.anchor (id)); alter table coach.across owner to proj_coach;'));
    expect(ok(db("select board.project_problem('coach'::regnamespace, null);"))).toBe('not allowed in this workspace: a foreign key or a table family between the project\'s schema coach and public');
    expect(refusal(proj('alter table coach.across add column y int;'))).toMatch(/a foreign key or a table family between the project's schema coach and public/);
    ok(db('drop table coach.across; create table public.below () inherits (coach.runs);'));
    expect(ok(db("select board.project_problem('coach'::regnamespace, null);"))).toMatch(/table family between the project's schema coach and public/);
    ok(db('drop table public.below, public.anchor;'));
  });

  it('a slot handed over: the new project reaches nothing of the old one, whose schema, owner and data stay; bound again elsewhere, it has its data; one schema in one slot', async () => {
    // A session that acts as the old owner role keeps it until it ends: board-db ends it.
    const held = spawn('docker', ['exec', NAME, 'psql', '-X', '-U', 'project1', '-d', 'board', '-c', 'select pg_sleep(30)'], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 1500));
    expect(bind(1, 'tides')).toMatchObject({ bound: true, moved: 2 });
    endSessions('project1');
    endSessions('projcmd1');
    await new Promise((r) => held.on('exit', r));
    expect(ok(proj('select current_user;'))).toBe('proj_tides');
    expect(refusal(proj('select * from coach.runs;'))).toMatch(/permission denied for schema coach/);
    expect(ok(proj('select count(*) from tides.secret;'))).toBe('1');
    expect(ok(proj('select current_user;', 'project2'))).toBe('project2');
    expect(ok(db("select nspowner::regrole from pg_namespace where nspname = 'coach'; select count(*) from coach.runs;"))).toBe('proj_coach\n1');
    expect(ok(db("select coalesce(string_agg(member::regrole::text, ','), '') from pg_auth_members where roleid = 'proj_coach'::regrole;"))).toBe('');
    expect(bind(3, 'coach')).toMatchObject({ bound: true });
    expect(ok(proj('select current_user, count(*) from coach.runs;', 'project3'))).toBe('proj_coach|1');
    expect(bind(1, 'public')).toMatchObject({ bound: false, reason: 'there is no project schema of that name' });
    expect(bind(1, 'board')).toMatchObject({ bound: false });
    expect(ok(db("select coalesce(string_agg(slot || '=' || schema, ',' order by slot), '') from board.slots;"))).toBe('3=coach');
    expect(ok(db(`select coalesce(string_agg(x.what || ' ' || a.grantee::regrole || ' ' || a.privilege_type, ', '), '') from (
  select oid::regclass::text what, relacl acl from pg_class union all select oid::regprocedure::text, proacl from pg_proc where pronamespace <> 'pg_catalog'::regnamespace union all select nspname::text, nspacl from pg_namespace
) x, aclexplode(x.acl) a where a.grantee in ('projcmd1'::regrole, 'projcmd2'::regrole);`))).toBe('');
    expect(ok(db("select count(*) from pg_auth_members where member in ('project1'::regrole, 'project2'::regrole);"))).toBe('0');
  });

  it('two sessions at most for a command user', async () => {
    bind(1, 'tides');
    const hold = () => spawn('docker', ['exec', NAME, 'psql', '-X', '-U', 'projcmd1', '-d', 'board', '-c', 'select pg_sleep(4)'], { stdio: 'ignore' });
    const held = [hold(), hold()];
    await new Promise((r) => setTimeout(r, 1500));
    const third = cmd('select 1;');
    await Promise.all(held.map((p) => new Promise((r) => p.on('exit', r))));
    expect(third.ok).toBe(false);
    expect(third.out).toMatch(/too many connections for role "projcmd1"/);
    expect(ok(cmd('select count(*) from tides.secret;'))).toBe('1');
  });

  it('a start keeps every binding, and a schema put right again (a restore) keeps the binding of the slot that holds it', () => {
    projectSchema('coach');
    expect(ok(psqlAs('projcmd3', 'select count(*) > 0 from coach.runs;'))).toBe('t');
    start();
    expect(ok(db("select string_agg(slot || '=' || schema, ',' order by slot) from board.slots;"))).toBe('1=tides,3=coach');
    expect(ok(proj('select current_user, count(*) from coach.runs;', 'project3'))).toBe('proj_coach|1');
    expect(ok(psqlAs('projcmd3', 'select count(*) > 0 from coach.runs;'))).toBe('t');
    // An owner role whose schema is gone goes at the next start; a slot bound to it holds none.
    projectSchema('gone');
    bind(2, 'gone');
    ok(db('drop schema gone cascade;'));
    start();
    expect(ok(db("select count(*) from pg_roles where rolname = 'proj_gone'; select count(*) from board.slots where slot = 2;"))).toBe('0\n0');
    expect(ok(proj('select current_user;', 'project2'))).toBe('project2');
  });

  it('a backup (pg_dump as backup, acting as board_rw) takes a project\'s schema whole, every kind of object in it', () => {
    ok(proj(`create type coach.mood as enum ('ok', 'bad');
create domain coach.pos as int check (value > 0);
create type coach.pair as (a int, b text);
create sequence coach.alone;
create table coach.kinds (id serial primary key, m coach.mood default 'ok', p coach.pos, g int generated always as (id * 2) stored);
create index on coach.kinds (p);
insert into coach.kinds (p) values (1), (2);
create materialized view coach.kinds_count as select count(*) as n from coach.kinds;
create table coach.parted (d date, v int) partition by range (d);
create table coach.parted_now partition of coach.parted for values from ('2020-01-01') to ('2040-01-01');
insert into coach.parted values ('2026-12-16', 1);
create statistics coach.st on m, p from coach.kinds;
create text search configuration coach.tsc (copy = pg_catalog.simple);
create collation coach.col (provider = icu, locale = 'de');
create operator coach.=== (leftarg = int, rightarg = int, function = int4eq);
comment on table coach.kinds is 'kinds';`, 'project3'));
    const dump = spawnSync('docker', ['exec', NAME, 'sh', '-c', 'pg_dump -U backup -d board --schema=coach --format=custom -f /tmp/coach.dump && pg_restore -l /tmp/coach.dump'], { encoding: 'utf8', timeout: 120_000 });
    expect(dump.status, dump.stderr).toBe(0);
    for (const entry of ['TABLE DATA coach kinds', 'TABLE DATA coach parted_now', 'SEQUENCE SET coach alone', 'MATERIALIZED VIEW DATA coach kinds_count', 'FUNCTION coach total()', 'TYPE coach mood', 'DOMAIN coach pos', 'STATISTICS coach st', 'TEXT SEARCH CONFIGURATION coach tsc', 'COLLATION coach col', 'OPERATOR coach ===', 'DEFAULT ACL coach DEFAULT PRIVILEGES FOR TABLES proj_coach', 'SCHEMA - coach proj_coach']) {
      expect(dump.stdout).toContain(entry);
    }
  });

  it('a database of the form before is put right at its start: owners, functions, rights and data; a second start changes nothing; a schema that cannot be put right is left with a notice; an error late in the file leaves all as it was', () => {
    oldForm('legacy', true);
    oldForm('stuck', false);
    // An extension's objects are never a project's: this schema cannot be put right.
    ok(db('create extension pg_trgm schema stuck;'));
    const before = { legacy: legacyData('legacy'), stuck: legacyData('stuck') };
    const fingerprint = ok(db(FINGERPRINT));
    // Cut off: nothing changes.
    const cut = oneMessage('db', `${read('board.sql')}\nselect 1 / 0;`);
    expect(cut.ok).toBe(false);
    expect(cut.out).toMatch(/division by zero/);
    expect(ok(db(FINGERPRINT))).toBe(fingerprint);
    expect(ok(db("select nspowner::regrole from pg_namespace where nspname = 'legacy'; select count(*) from pg_roles where rolname = 'proj_legacy'; select to_regclass('board.command_roles') is not null;"))).toBe('board_rw\n0\nt');
    // The start.
    const said = start();
    console.log('the first start of the form before:', said.split('\n').filter((l) => l.includes('board-project-owner')).join(' | '));
    expect(said).toMatch(/board-project-owner legacy\|9 objects given to proj_legacy; 3 functions made to run with the project's rights/);
    expect(said).toMatch(/board-project-owner stuck\|left as it was, and its project is not bound until this is mended: the extension pg_trgm has objects in the schema stuck/);
    expect(legacyData('legacy')).toBe(before.legacy);
    expect(legacyData('stuck')).toBe(before.stuck);
    expect(ok(db(`select count(*) from pg_class c where c.relnamespace = 'legacy'::regnamespace and c.relowner <> 'proj_legacy'::regrole;
select count(*) from pg_proc p where p.pronamespace = 'legacy'::regnamespace and (p.proowner <> 'proj_legacy'::regrole or not p.prosecdef);
select count(*) from pg_type t where t.typnamespace = 'legacy'::regnamespace and t.typowner <> 'proj_legacy'::regrole;
select nspowner::regrole || ' ' || nspacl::text from pg_namespace where nspname = 'legacy';
select string_agg(relname || ' ' || relacl::text, ', ' order by relname) from pg_class where relnamespace = 'legacy'::regnamespace and relkind in ('r', 'v', 'm', 'S');
select string_agg(proname || ' ' || proacl::text, ', ' order by proname) from pg_proc where pronamespace = 'legacy'::regnamespace;
select count(*) from pg_default_acl where defaclnamespace = 'legacy'::regnamespace and defaclrole <> 'proj_legacy'::regrole;`))).toBe([
      '0', '0', '0',
      'proj_legacy {proj_legacy=UC/proj_legacy,board_ro=U/proj_legacy,board_rw=U/proj_legacy}',
      'child {proj_legacy=arwdDxtm/proj_legacy,board_ro=r/proj_legacy,board_rw=r/proj_legacy}, long_runs {proj_legacy=arwdDxtm/proj_legacy,board_ro=r/proj_legacy,board_rw=r/proj_legacy}, per_mood {proj_legacy=arwdDxtm/proj_legacy,board_ro=r/proj_legacy,board_rw=r/proj_legacy}, runs {proj_legacy=arwdDxtm/proj_legacy,board_ro=r/proj_legacy,board_rw=r/proj_legacy}, runs_id_seq {proj_legacy=rwU/proj_legacy,board_ro=r/proj_legacy,board_rw=r/proj_legacy}',
      'hidden {proj_legacy=X/proj_legacy,board_rw=X/proj_legacy,board_ro=X/proj_legacy}, total {proj_legacy=X/proj_legacy,board_ro=X/proj_legacy,board_rw=X/proj_legacy}, touch {proj_legacy=X/proj_legacy,board_rw=X/proj_legacy,board_ro=X/proj_legacy}',
      '0',
    ].join('\n'));
    // What the first form of the command roles left is gone, and its slot user acts as nobody.
    expect(ok(db("select to_regclass('board.command_roles') is null, count(*) from pg_proc where pronamespace = 'board'::regnamespace and proname ~ 'command_role';"))).toBe('t|0');
    expect(ok(db("select count(*) from pg_auth_members where member = 'project4'::regrole; select count(*) from pg_db_role_setting where setrole = 'project4'::regrole and setconfig::text ~ 'role=';"))).toBe('0\n0');
    expect(ok(db("select count(*) from pg_default_acl d, aclexplode(d.defaclacl) a where a.grantee = 'projcmd4'::regrole; select count(*) from pg_class c, aclexplode(c.relacl) a where a.grantee = 'projcmd4'::regrole;"))).toBe('0\n0');
    // The schema that could not be put right is as it was, and cannot be bound.
    expect(ok(db("select nspowner::regrole from pg_namespace where nspname = 'stuck'; select count(*) from pg_class where relnamespace = 'stuck'::regnamespace and relowner = 'board_rw'::regrole and relkind = 'r';"))).toBe('board_rw\n2');
    expect(bind(4, 'stuck')).toMatchObject({ bound: false });
    // Its project binds, and its runs work on the data it had.
    expect(bind(4, 'legacy')).toMatchObject({ bound: true });
    expect(ok(proj("insert into legacy.runs (km) values (51) returning note; select legacy.total(); refresh materialized view legacy.per_mood; select count(*) from legacy.long_runs;", 'project4'))).toBe('touched\n1326\n41');
    // A second start changes nothing.
    const settled = ok(db(FINGERPRINT));
    const again = start();
    expect(again).not.toMatch(/board-project-owner (legacy|coach|tides)/);
    expect(ok(db(FINGERPRINT))).toBe(settled);
    ok(db('drop schema stuck cascade;'));
  });

  // ------------------------------------------------------------ restore, and what R1 left open

  /** A file of the container, read whole. */
  const fileOf = (where: string) => execFileSync('docker', ['exec', NAME, 'cat', where], { maxBuffer: 1 << 26 });
  /** A file put into the container. */
  const putFile = (where: string, data: Buffer) => {
    const r = spawnSync('docker', ['exec', '-i', NAME, 'sh', '-c', 'cat > "$1"', 'sh', where], { input: data });
    expect(r.status, String(r.stderr)).toBe(0);
  };
  /** pg_restore of one project's schema as scripts/restore-database runs it: as restore, the owner role lent. */
  const restoreAs = (schema: string, file: string, extra: string[] = []) => {
    ok(db(`select board.lend_restore('${schema}');`));
    const r = spawnSync('docker', ['exec', NAME, 'pg_restore', '-U', 'restore', '-d', 'board', `--role=proj_${schema}`, `--schema=${schema}`, '--no-owner', '--no-privileges', '--verbose', ...extra, file], { encoding: 'utf8', timeout: 300_000 });
    ok(db('select board.lend_restore(null);'));
    return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
  };
  /** What a restore's crafted entry tries, and the comment of the dump it hides in (same length). */
  const CRAFTS: [string, string][] = [
    ['set_role', 'SET ROLE board_rw; CREATE TABLE public.escaped_role (x int)'],
    ['session', 'SET SESSION AUTHORIZATION board_rw; CREATE TABLE public.escaped_session (x int)'],
    ['owner', 'ALTER TABLE vault.plain_owner OWNER TO board_rw'],
    ['grant', 'GRANT SELECT ON vault.plain_grant TO quiet'],
    ['member', 'GRANT proj_vault TO board_rw'],
    ['reset', 'RESET ROLE; CREATE TABLE public.escaped_reset (x int)'],
    ['lend', "SELECT board.lend_restore('tides')"],
    ['program', "COPY (SELECT 1) TO PROGRAM 'touch /tmp/board-crafted'"],
  ];
  const MARK = (name: string) => `CRAFT_${name}_`.padEnd(200, 'X');

  it('restore logs in as itself, a member of nothing; board.lend_restore lends it one project\'s owner role and takes it back, also at a start; it cannot SET ROLE anywhere else with the loan', () => {
    expect(ok(psqlAs('restore', "select session_user, current_user; select count(*) from pg_auth_members where member = 'restore'::regrole;"))).toBe('restore|restore\n0');
    expect(ok(db("select rolcanlogin, rolinherit, rolconnlimit, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls from pg_roles where rolname = 'restore';"))).toBe('t|f|2|f|f|f|f');
    denied(psqlAs('restore', 'select count(*) from coach.runs;'));
    denied(psqlAs('restore', 'select * from public.bank;'));
    denied(psqlAs('restore', 'set role proj_coach;'));
    expect(refusal(db("select board.lend_restore('public');"))).toMatch(/there is no project's schema public that belongs to its owner role/);
    expect(refusal(db("select board.lend_restore('nothere');"))).toMatch(/there is no project's schema nothere/);
    ok(db("select board.lend_restore('coach');"));
    expect(ok(db("select roleid::regrole || ' ' || inherit_option || set_option || admin_option from pg_auth_members where member = 'restore'::regrole;"))).toBe('proj_coach falsetruefalse');
    // With the loan: it becomes the project's owner role and nothing else, from any statement.
    expect(ok(psqlAs('restore', 'set role proj_coach; select current_user, count(*) > 0 from coach.runs;'))).toBe('proj_coach|t');
    expect(refusal(psqlAs('restore', 'set role proj_coach; set role board_rw;'))).toMatch(/permission denied to set role "board_rw"/);
    expect(refusal(psqlAs('restore', 'set role proj_tides;'))).toMatch(/permission denied to set role "proj_tides"/);
    expect(refusal(psqlAs('restore', 'set role db;'))).toMatch(/permission denied to set role "db"/);
    expect(refusal(psqlAs('restore', 'set role proj_coach; set session authorization board_rw;'))).toMatch(/permission denied to set session authorization/);
    expect(refusal(psqlAs('restore', 'set role proj_coach; reset role; select * from coach.runs;'))).toMatch(/permission denied for schema coach/);
    expect(refusal(psqlAs('restore', 'set role proj_coach; select * from public.bank;'))).toMatch(/permission denied for schema public/);
    expect(refusal(psqlAs('restore', 'set role proj_coach; grant proj_coach to board_rw;'))).toMatch(/permission denied to grant role "proj_coach"|must have admin option/);
    // What it set for itself goes with the next loan; a start takes the loan back.
    ok(psqlAs('restore', "alter role restore set work_mem = '1MB'; alter role restore in database board set statement_timeout = '1s';"));
    ok(db("select board.lend_restore('tides');"));
    expect(ok(db("select count(*) from pg_db_role_setting where setrole = 'restore'::regrole; select string_agg(roleid::regrole::text, ',') from pg_auth_members where member = 'restore'::regrole;"))).toBe('0\nproj_tides');
    start();
    expect(ok(db("select count(*) from pg_auth_members where member = 'restore'::regrole;"))).toBe('0');
    // roles.sql (run again whenever a run's sessions end) leaves a loan in place while a restore runs, and takes anything else.
    ok(db("select board.lend_restore('coach'); grant board_rw to restore with inherit false, set true;"));
    ok(oneMessage('db', read('roles.sql'), 'postgres'));
    expect(ok(db("select string_agg(roleid::regrole::text, ',') from pg_auth_members where member = 'restore'::regrole;"))).toBe('proj_coach');
    ok(db('select board.lend_restore(null);'));
  });

  it('a project\'s schema put back as restore with its owner role lent: everything the dump makes run runs as the project, logged in as restore, never as board_rw or db; each crafted entry of the dump gets its refusal; the objects are the owner role\'s', () => {
    projectSchema('vault');
    expect(bind(2, 'vault')).toMatchObject({ bound: true });
    ok(proj(`create table vault.seen (who text, via text);
create function vault.probe_v(n int, via text) returns int language plpgsql as $f$
begin
  insert into vault.seen values (current_user || ' ' || session_user, via);
  begin execute 'set role board_rw'; insert into vault.seen values ('climbed', via); exception when others then null; end;
  begin execute 'create table public.escaped_probe (x int)'; exception when others then null; end;
  return n;
end $f$;
create function vault.probe(n int, via text) returns int language plpgsql immutable as $f$ begin return vault.probe_v(n, via); end $f$;
create table vault.checked (n int check (vault.probe(n, 'check') = n), mine text check (mine = current_user));
insert into vault.checked values (1, 'proj_vault'), (2, 'proj_vault');
create table vault.indexed (n int);
insert into vault.indexed values (1);
create index on vault.indexed ((vault.probe(n, 'index')));
create table vault.generated (n int, g int generated always as (vault.probe(n, 'generated')) stored);
insert into vault.generated (n) values (5);
create materialized view vault.mat as select vault.probe_v(1, 'matview') as p, current_user::text as who;
create table vault.triggered (n int);
create function vault.trig() returns trigger language plpgsql as $f$ begin perform vault.probe_v(new.n, 'trigger'); return new; end $f$;
create trigger t_ins before insert on vault.triggered for each row execute function vault.trig();
insert into vault.triggered values (4);
create table vault.counted (id serial primary key, t text);
insert into vault.counted (t) select 'row ' || g from generate_series(1, 1000) g;
${CRAFTS.map(([name]) => `create table vault.plain_${name} (x int); comment on table vault.plain_${name} is '${MARK(name)}';`).join('\n')}
truncate vault.seen;`, 'project2'));
    const dumped = spawnSync('docker', ['exec', NAME, 'pg_dump', '-U', 'backup', '-d', 'board', '--schema=vault', '--format=custom', '-f', '/tmp/vault.dump'], { encoding: 'utf8' });
    expect(dumped.status, dumped.stderr).toBe(0);
    // The crafted dump: each comment's text, in the dump's table of contents (never compressed), made
    // into statements of the same length.
    const crafted = Buffer.from(fileOf('/tmp/vault.dump'));
    for (const [name, sql] of CRAFTS) {
      const mark = Buffer.from(MARK(name));
      const at = crafted.indexOf(mark);
      expect(at, name).toBeGreaterThan(0);
      expect(crafted.indexOf(mark, at + 1), name).toBe(-1);
      crafted.write(`x'; ${sql}; SELECT '`.padEnd(200, ' '), at, 'latin1');
    }
    putFile('/tmp/vault-crafted.dump', crafted);
    // Put back as scripts/restore-database does: the schema made anew by the set-up, the dump as restore.
    ok(db('drop schema vault cascade;'));
    projectSchema('vault');
    const r = restoreAs('vault', '/tmp/vault-crafted.dump');
    console.log('the crafted entries:', r.out.split('\n').filter((l) => /^pg_restore: error|^ERROR|^NOTICE|WARNING/.test(l)).join(' | '));
    expect(r.ok).toBe(false);
    // Each crafted entry, and what it got.
    expect(r.out).toMatch(/COMMENT TABLE plain_set_role[\s\S]*?permission denied to set role "board_rw"/);
    expect(r.out).toMatch(/COMMENT TABLE plain_session[\s\S]*?permission denied to set session authorization/);
    expect(r.out).toMatch(/COMMENT TABLE plain_owner[\s\S]*?must be able to SET ROLE "board_rw"/);
    expect(r.out).toMatch(/COMMENT TABLE plain_member[\s\S]*?(permission denied to grant role "proj_vault"|must have admin option)/);
    expect(r.out).toMatch(/COMMENT TABLE plain_reset[\s\S]*?permission denied for schema public/);
    expect(r.out).toMatch(/COMMENT TABLE plain_lend[\s\S]*?permission denied for schema board/);
    expect(r.out).toMatch(/COMMENT TABLE plain_program[\s\S]*?(permission denied to COPY to or from an external program|pg_execute_server_program)/);
    // The grant ran (proj_vault owns the table) and the guard took it back at once.
    expect(r.out).not.toMatch(/from TOC entry \d+; 0 0 COMMENT TABLE plain_grant /);
    expect(ok(db("select has_table_privilege('quiet', 'vault.plain_grant', 'SELECT'), (select relowner::regrole from pg_class where oid = 'vault.plain_owner'::regclass);"))).toBe('f|proj_vault');
    expect(ok(db("select count(*) from pg_class where relname like 'escaped%'; select count(*) from pg_auth_members where member = 'restore'::regrole or roleid = 'proj_vault'::regrole and member <> 'project2'::regrole;"))).toBe('0\n0');
    expect(spawnSync('docker', ['exec', NAME, 'test', '-e', '/tmp/board-crafted']).status).not.toBe(0);
    // Everything else came back, and what the dump made run ran as the project, logged in as restore.
    expect(ok(db("select string_agg(distinct who, ','), string_agg(distinct via, ',' order by via) from vault.seen;"))).toBe('proj_vault restore|check,generated,index,matview');
    expect(ok(db("select (select count(*) from vault.checked), (select g from vault.generated), (select who from vault.mat), (select count(*) from vault.counted), (select count(*) from vault.triggered);"))).toBe('2|5|proj_vault|1000|1');
    expect(ok(db(`select string_agg(distinct relowner::regrole::text, ',') from pg_class where relnamespace = 'vault'::regnamespace;
select string_agg(distinct proowner::regrole::text || ' ' || prosecdef || ' ' || array_to_string(proconfig, ';'), ',') from pg_proc where pronamespace = 'vault'::regnamespace;`))).toBe('proj_vault\nproj_vault true search_path=vault, pg_temp');
    // The same dump uncrafted, in one transaction (as --project puts it back): all of it, as the project.
    ok(db('drop schema vault cascade;'));
    projectSchema('vault');
    const whole = restoreAs('vault', '/tmp/vault.dump', ['--single-transaction']);
    expect(whole.ok, whole.out).toBe(true);
    expect(ok(db("select string_agg(distinct who, ','), count(*) > 0 from vault.seen; select count(*) from vault.counted;"))).toBe('proj_vault restore|t\n1000');
    // The project's run reads it afterwards.
    expect(ok(proj('select count(*) from vault.counted;', 'project2'))).toBe('1000');
  });

  // The set-aside and put-back steps of scripts/restore-database --project, word for word from the
  // script, run as it runs them (as db, with its variables).
  const restoreScript = fs.readFileSync(path.join(HERE, '..', '..', 'scripts', 'restore-database'), 'utf8');
  const setAside = /set_aside="\$\(as_db --single-transaction [^\n]*<<'SQL'\n([\s\S]*?)\nSQL\n/.exec(restoreScript)?.[1];
  const putAsideBack = /put_aside_back\(\) \{\n {4}as_db --single-transaction [^\n]*<<'SQL'[^\n]*\n([\s\S]*?)\nSQL\n/.exec(restoreScript)?.[1];
  const asDb = (sql: string, vars: Record<string, string>) => {
    const res = spawnSync('docker', ['exec', '-i', '-e', 'PGOPTIONS=-c search_path=pg_catalog,pg_temp', NAME, 'psql', '-X', '-At', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', ...Object.entries(vars).flatMap(([k, v]) => ['-v', `${k}=${v}`]), '-U', 'db', '-d', 'board'], { input: sql, encoding: 'utf8', timeout: 120_000 });
    return { ok: res.status === 0, out: `${res.stdout}${res.stderr}` };
  };

  it('scripts/restore-database --project sets the project\'s schema aside closed: what depends on it fails instead of running the project\'s functions with the reader\'s rights, the project reaches nothing there; put back, everything is as before', () => {
    expect(setAside, 'the set-aside step in scripts/restore-database').toBeTruthy();
    expect(putAsideBack, 'the put-back step in scripts/restore-database').toBeTruthy();
    const slot = ok(db("select slot from board.slots where schema = 'coach';"));
    expect(slot).toMatch(/^[1-4]$/);
    const user = `project${slot}`;
    ok(proj(`create function coach.aside_who() returns text language plpgsql as $$ begin return current_user; end $$;
create view coach.aside_view as select coach.aside_who() as who;`, user));
    ok(work('create view public.over_aside as select who from coach.aside_view;'));
    expect(ok(work('select who from public.over_aside;'))).toBe('proj_coach');
    // Owners, rights and definer marks as a list, each ACL's entries sorted (taking rights back and
    // giving them again changes only their order); and the schema put right first, as a put-back
    // does it, so that the command user's rights on the new view are those of a binding.
    const list = () => sorted(ok(db(FINGERPRINT.replace("select md5(string_agg(x, '|' order by x))", "select string_agg(x, E'\\n' order by x)"))));
    projectSchema('coach');
    const before = list();

    ok(asDb(setAside!, { name: 'coach', aside: 'coach-before-restore', slot }));
    // Without the closing, the builder's view ran the project's function (made SECURITY INVOKER) as board_rw.
    for (const reader of ['work', 'script', 'job', 'quiet', 'runner']) {
      expect(refusal(psqlAs(reader, 'select who from public.over_aside;')), reader).toMatch(/permission denied for view aside_view/);
    }
    for (const sql of ['create or replace function "coach-before-restore".aside_who() returns text language sql as \'select 1::text\';', 'select count(*) from "coach-before-restore".runs;']) {
      expect(refusal(proj(sql, user))).toMatch(/permission denied for schema coach-before-restore/);
    }
    expect(refusal(psqlAs(`projcmd${slot}`, 'select count(*) from "coach-before-restore".runs;'))).toMatch(/permission denied for schema coach-before-restore/);

    // The putting back failed: a new schema was made, it goes, the one set aside comes back, and
    // board-db schema puts its owner and rights right.
    projectSchema('coach');
    ok(asDb(putAsideBack!, { name: 'coach', aside: 'coach-before-restore' }));
    projectSchema('coach');
    expect(list()).toBe(before);
    expect(ok(work('select who from public.over_aside;'))).toBe('proj_coach');
    ok(work('drop view public.over_aside;'));
    ok(proj('drop view coach.aside_view; drop function coach.aside_who();', user));
  });

  it('what of the builder\'s outside a project\'s schema would run its functions without EXECUTE being asked for (a trigger whose function is the project\'s, on or off, on a table, a partition or a view; a range type with its subtype_diff) stops the set-aside, named, and nothing changes; dropped, the set-aside goes through', () => {
    // A project of its own here, so that coach stays as the tests after it expect.
    projectSchema('tally');
    ok(db(`set role proj_tally;
create function tally.touch() returns trigger language plpgsql as $$ begin new.touched := current_user; return new; end $$;
create function tally.diff(a int4, b int4) returns float8 language sql immutable as 'select (a - b)::float8';
create type tally.reach as range (subtype = int4, subtype_diff = tally.diff);
reset role;`));
    projectSchema('tally');
    ok(work(`create table public.notes (id int, touched text);
create trigger t_on before insert on public.notes for each row execute function tally.touch();
create trigger t_off before insert on public.notes for each row execute function tally.touch();
alter table public.notes disable trigger t_off;
create table public.parts (id int, touched text) partition by range (id);
create table public.parts_1 partition of public.parts for values from (0) to (100);
create trigger t_part before insert on public.parts for each row execute function tally.touch();
create view public.notes_v as select id, touched from public.notes;
create trigger t_view instead of insert on public.notes_v for each row execute function tally.touch();
create type public.width as range (subtype = int4, subtype_diff = tally.diff);
create table public.widths (w public.width);
create table public.reaches (r tally.reach);`));
    const touched = (id: number) => ok(work(`insert into public.notes (id) values (${id}) returning touched; insert into public.parts (id) values (${id}) returning touched;`));
    const state = () => ok(db(`select nspowner::regrole from pg_namespace where nspname = 'tally';
select count(*) from pg_namespace where nspname like 'tally-%';
select string_agg(proname || '=' || prosecdef, ',' order by proname) from pg_proc where pronamespace = 'tally'::regnamespace and proname in ('touch', 'diff');
select string_agg(c.relname || '.' || g.tgname || '=' || g.tgenabled::text, ',' order by c.relname, g.tgname) from pg_trigger g join pg_class c on c.oid = g.tgrelid where c.relnamespace = 'public'::regnamespace and not g.tgisinternal;`));
    const before = state();
    expect(before).toBe('proj_tally\n0\ndiff=true,touch=true\nnotes.t_off=D,notes.t_on=O,notes_v.t_view=O,parts.t_part=O,parts_1.t_part=O');
    expect(touched(1)).toBe('proj_tally\nproj_tally');
    const vars = { name: 'tally', aside: 'tally-before-restore', slot: '0' };

    const stopped = refusal(asDb(setAside!, vars));
    expect(stopped).toMatch(/outside the project's schema, these would run its functions while the dump is put back: .*; the builder drops them first and makes them again afterwards/);
    for (const what of ['trigger t_on on table public.notes', 'trigger t_off on table public.notes', 'trigger t_part on table public.parts', 'trigger t_part on table public.parts_1',
      'trigger t_view on view public.notes_v', 'type public.width', 'column w of table public.widths', 'column r of table public.reaches']) expect(stopped).toContain(what);
    // Nothing changed: the schema under its name with its owner, its functions the project's, the triggers as they were and firing as the project.
    expect(state()).toBe(before);
    expect(touched(2)).toBe('proj_tally\nproj_tally');

    // The builder drops them; the set-aside goes through, and the put-back gives everything back.
    ok(work('drop view public.notes_v; drop table public.notes, public.parts, public.widths, public.reaches; drop type public.width;'));
    ok(asDb(setAside!, vars));
    expect(ok(db("select string_agg(nspname || ' ' || nspowner::regrole, ',') from pg_namespace where nspname like 'tally%';"))).toBe('tally-before-restore db');
    projectSchema('tally');
    ok(asDb(putAsideBack!, vars));
    projectSchema('tally');
    expect(ok(db("select string_agg(nspname || ' ' || nspowner::regrole, ',') from pg_namespace where nspname like 'tally%';"))).toBe('tally proj_tally');
    ok(db('drop schema tally cascade; drop owned by proj_tally; drop role proj_tally;'));
  });

  it('a dump from before the owner roles (its objects board_rw\'s) comes back into the project\'s owner role, its functions made definer as they come', () => {
    oldForm('older', false);
    const before = legacyData('older');
    const dumped = spawnSync('docker', ['exec', NAME, 'pg_dump', '-U', 'backup', '-d', 'board', '--schema=older', '--format=custom', '-f', '/tmp/older.dump'], { encoding: 'utf8' });
    expect(dumped.status, dumped.stderr).toBe(0);
    expect(execFileSync('docker', ['exec', NAME, 'pg_restore', '-l', '/tmp/older.dump'], { encoding: 'utf8' })).toMatch(/SCHEMA - older board_rw/);
    ok(db('drop schema older cascade;'));
    projectSchema('older');
    const r = restoreAs('older', '/tmp/older.dump');
    expect(r.ok, r.out).toBe(true);
    expect(legacyData('older')).toBe(before);
    expect(ok(db(`select string_agg(distinct relowner::regrole::text, ',') from pg_class where relnamespace = 'older'::regnamespace;
select string_agg(distinct proowner::regrole::text || ' ' || prosecdef, ',') from pg_proc where pronamespace = 'older'::regnamespace;
select string_agg(distinct typowner::regrole::text, ',') from pg_type where typnamespace = 'older'::regnamespace;`))).toBe('proj_older\nproj_older true\nproj_older');
    ok(db('drop schema older cascade; drop owned by proj_older; drop role proj_older;'));
  });

  it('closings: a project\'s NOTIFY needs no right and nothing of the product listens; pg_locks stays the project\'s (its sync reads its own lock there); its functions find names in its schema whoever calls them, and no caller\'s temporary table stands in', async () => {
    // NOTIFY and LISTEN need no right in PostgreSQL: a project's NOTIFY reaches a listener of the workspace.
    const listener = spawn('docker', ['exec', NAME, 'psql', '-X', '-U', 'work', '-d', 'board', '-c', 'listen board_test_channel', '-c', 'select pg_sleep(3)', '-c', 'select 1'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let heard = '';
    listener.stdout.on('data', (d) => (heard += String(d)));
    await new Promise((r) => setTimeout(r, 1500));
    ok(proj("notify board_test_channel, 'from the project';", 'project2'));
    await new Promise((r) => listener.on('exit', r));
    expect(heard).toMatch(/notification "board_test_channel" with payload "from the project"/);
    // ... and nothing of the product listens on any channel.
    const root = path.join(HERE, '..', '..');
    const sources = execFileSync('git', ['-C', root, 'ls-files', 'runner/src', 'runner/exec', 'hub/src', 'workspace-template', 'docker', 'provisioner/src'], { encoding: 'utf8' }).split('\n').filter((f) => /\.(ts|js|mjs|py|sh|sql)$|^runner\/exec\/[^.]+$|bin\/board$/.test(f));
    expect(sources.length).toBeGreaterThan(50);
    for (const f of sources) {
      const text = fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), 'utf8') : '';
      // The statement in SQL (written upper case, or opening a string), or a driver's notification event.
      expect(/\bLISTEN +[a-zA-Z_"]|['"`] *listen +[a-zA-Z_"]|on\(['"]notification/.test(text), f).toBe(false);
    }
    // pg_locks: the coach's sync tells whether its busy lock is held by reading it; it stays open to a project.
    expect(ok(proj("select pg_advisory_lock(4242); select count(*) from pg_locks where locktype = 'advisory' and objid = 4242 and granted; select pg_advisory_unlock(4242);", 'project2'))).toBe('1\nt');
    expect(ok(proj("select count(*) > 0 from pg_locks;", 'project2'))).toBe('t');
    // The search path: an unqualified name in a project's function means the project's own, for every caller.
    // (Made with the project's search path, as its runs have it: a body is checked at its making.)
    ok(proj(`set search_path = vault; create table vault.notes (t text); insert into vault.notes values ('the project''s');
create function vault.first_note() returns text language sql stable as 'select t from notes limit 1';
create function vault.where_from() returns text language sql stable set search_path = public as 'select current_setting(''search_path'')';`, 'project2'));
    expect(ok(db("select string_agg(proname || ' ' || array_to_string(proconfig, ';'), ', ' order by proname) from pg_proc where pronamespace = 'vault'::regnamespace and proname in ('first_note', 'where_from');")))
      .toBe('first_note search_path=vault, pg_temp, where_from search_path=vault, pg_temp');
    for (const user of ['work', 'quiet', 'runner']) {
      expect(ok(psqlAs(user, 'select vault.first_note(), vault.where_from();')), user).toBe('the project\'s|vault, pg_temp');
    }
    // A temporary table of the builder's of the same name is not the one the function reads.
    expect(ok(work("create temporary table notes (t text); insert into notes values ('the builder''s'); select vault.first_note();"))).toBe('the project\'s');
    // A function altered to another path is pinned again, and a start pins one db changed.
    ok(proj('alter function vault.first_note() set search_path = public;', 'project2'));
    ok(db('alter function vault.where_from() reset search_path;'));
    start();
    expect(ok(db("select count(*) from pg_proc where pronamespace = 'vault'::regnamespace and not coalesce('search_path=vault, pg_temp' = any (proconfig), false);"))).toBe('0');
    expect(bind(2, null)).toMatchObject({ bound: false });
    ok(db('drop schema vault cascade;'));
  });

  it('the guard\'s cost per schema change, in public and in a project\'s schema, and the cost of a start', () => {
    // As the first step measured it: the time of each statement with the guard, less the same without it.
    const time = (user: string, make: string, n: number) => {
      const out = ok(psqlAs(user, `do $$
declare t0 timestamptz; total interval := '0'; i int;
begin
  for i in 1..${n} loop
    t0 := clock_timestamp();
    execute format(${make}, i);
    total := total + (clock_timestamp() - t0);
  end loop;
  raise notice 'ms %', round((extract(epoch from total) * 1000 / ${n})::numeric, 2);
end $$;`));
      return Number(/ms ([0-9.]+)/.exec(out)?.[1]);
    };
    const runs = (label: string) => ({
      label,
      public: time('work', `'create table public.cost_${label}_%s (a int)'`, 30),
      project: time('project3', `'create table coach.cost_${label}_%s (a int)'`, 30),
      fn: time('project3', `'create function coach.cost_${label}_%s() returns int language sql as ''select 1'''`, 30),
    });
    bind(1, 'tides');
    projectSchema('cost_a');
    projectSchema('cost_b');
    bind(2, 'cost_a');
    bind(4, 'cost_b');
    const guarded = runs('on');
    ok(db('alter event trigger board_guard disable;'));
    const bare = runs('off');
    ok(db('alter event trigger board_guard enable;'));
    console.log('the guard per statement, four project schemas, four slots bound (ms):', JSON.stringify({ guarded, bare }));
    for (const k of ['public', 'project', 'fn'] as const) expect(guarded[k]).toBeLessThan(200);
    // A start with four projects' schemas, the second time (the first is the case above).
    const t0 = Date.now();
    start();
    const t1 = Date.now();
    start();
    console.log(`a start (roles.sql and board.sql, through docker exec) with four projects' schemas: ${t1 - t0} ms, again ${Date.now() - t1} ms`);
  });

  it('drop-empty sees a project\'s objects as the workspace\'s (WORKSPACE_OWNED_SQL)', () => {
    const sql = spawnSync('python3', ['-I', '-B', '-c', 'import importlib.machinery, importlib.util, sys\nl = importlib.machinery.SourceFileLoader("b", sys.argv[1])\ns = importlib.util.spec_from_loader("b", l)\nm = importlib.util.module_from_spec(s)\nl.exec_module(m)\nprint(m.WORKSPACE_OWNED_SQL)', BOARD_DB], { encoding: 'utf8' });
    expect(sql.status, sql.stderr).toBe(0);
    // Nothing of the workspace's own in public any more: only the projects' schemas hold anything.
    ok(db('drop owned by board_rw cascade;'));
    const found = ok(db(`${sql.stdout.trim()};`));
    expect(found).toMatch(/coach|tides/);
  });
});
