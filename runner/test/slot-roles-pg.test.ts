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
