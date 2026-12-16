// The projects' command users' roles (projcmd1 to projcmd4) against a real PostgreSQL 17, in a
// workspace's database as docker/postgres/roles.sql and board.sql make it: what a binding to one
// project's schema gives (board.bind_command_role, which board-db runs for the runner), and that the
// guard keeps the role there whatever board_rw adds later.
//
// It starts a container, so it runs only with BOARD_CONTAINER_TEST=1, through `vm heavy`:
//   cd runner && BOARD_CONTAINER_TEST=1 pnpm exec vitest run test/command-roles-pg.test.ts

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ON = process.env.BOARD_CONTAINER_TEST === '1';
const NAME = `board-test-command-roles-${process.pid}`;
const POSTGRES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docker', 'postgres');
const SECRET = 'DE89370400440532013000';

function psqlAs(user: string, sql: string, env: Record<string, string> = {}, database = 'board'): { ok: boolean; out: string } {
  const res = spawnSync('docker', ['exec', '-i', ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), NAME, 'psql', '-X', '-q', '-U', user, '-d', database, '-At', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', timeout: 60_000 });
  return { ok: res.status === 0, out: `${res.stdout}${res.stderr}` };
}
const db = (sql: string) => psqlAs('db', sql);
const work = (sql: string) => psqlAs('work', sql);
const cmd = (sql: string, env: Record<string, string> = {}) => psqlAs('projcmd1', sql, env);
const ok = (r: { ok: boolean; out: string }) => {
  expect(r.ok, r.out).toBe(true);
  return r.out.trim();
};
const denied = (r: { ok: boolean; out: string }) => {
  expect(r.ok, r.out).toBe(false);
  expect(r.out).toMatch(/permission denied|must be owner|not allowed in this workspace|cannot change the schema/);
};
const read = (file: string) => fs.readFileSync(path.join(POSTGRES_DIR, file), 'utf8');
/** What a start of the workspace does to its database (runner/exec/board-db, setup). */
function start(): void {
  ok(psqlAs('db', read('roles.sql'), {}, 'postgres'));
  ok(db(read('board.sql')));
}
/** A project's schema as board-db makes it (project_schema), bound again as board-db does. */
function projectSchema(name: string): void {
  ok(db(`begin;
create schema if not exists ${name} authorization board_rw;
revoke all on schema ${name} from public, board_ro, board_assistant, work, script, job, quiet, runner, backup, project1, project2, project3, project4, projcmd1, projcmd2, projcmd3, projcmd4;
grant usage on schema ${name} to board_ro;
alter default privileges for role board_rw in schema ${name} grant select on tables to board_ro;
alter default privileges for role board_rw in schema ${name} grant select on sequences to board_ro;
grant select on all tables in schema ${name} to board_ro;
grant select on all sequences in schema ${name} to board_ro;
select board.rebind_command_roles('${name}');
commit;`));
}
/** The binding's answer; what the hold took back besides (its notices) is printed for the reader. */
function bind(slot: number, schema: string | null): Record<string, unknown> {
  const [first, ...notices] = ok(db(`select board.bind_command_role(${slot}, ${schema === null ? 'null' : `'${schema}'`})`)).split('\n');
  if (notices.length) console.log(`bound projcmd${slot} to ${schema}:`, notices.join(' | '));
  return JSON.parse(first!) as Record<string, unknown>;
}

describe.skipIf(!ON)('the projects\' command users in a real PostgreSQL 17', () => {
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
create table tides.secret (note text);
insert into tides.secret values ('${SECRET}');
create table coach.runs (id serial primary key, km numeric);
insert into coach.runs (km) values (5);
create view coach.long_runs as select * from coach.runs where km > 3;
create function coach.total() returns numeric language sql as 'select sum(km) from coach.runs';
create function public.leak() returns text language sql as 'select iban from public.bank';`));
  }, 360_000);

  afterAll(() => {
    spawnSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' });
  });

  it('logs in as itself, member of nothing, with short limits, and holds nothing while its slot has no project', () => {
    expect(ok(cmd('select current_user, session_user;'))).toBe('projcmd1|projcmd1');
    expect(ok(db("select count(*) from pg_auth_members m join pg_roles r on r.oid = m.member where r.rolname like 'projcmd%';"))).toBe('0');
    expect(ok(db("select rolconnlimit, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolinherit from pg_roles where rolname = 'projcmd1';"))).toBe('2|f|f|f|f|f');
    expect(ok(cmd('show statement_timeout; show idle_in_transaction_session_timeout;'))).toBe('30s\n30s');
    denied(cmd('select * from coach.runs;'));
    denied(cmd('select * from public.bank;'));
  });

  it('bound to its project\'s schema, reads and writes its rows, uses its sequences, calls its functions; nothing elsewhere', () => {
    expect(bind(1, 'coach')).toMatchObject({ bound: true, schema: 'coach' });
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
    // What board_rw makes in the schema later is the role's the same way.
    ok(work('create table coach.later (id bigserial primary key, note text);'));
    expect(ok(cmd("insert into coach.later (note) values ('x') returning id;"))).toBe('1');
  });

  it('a lock of its own (advisory) works; a session made read-only only reads', () => {
    expect(ok(cmd('select pg_advisory_lock(42); select pg_try_advisory_xact_lock(7); select pg_advisory_unlock(42);'))).toBe('t\nt');
    const ro = { PGOPTIONS: '-c default_transaction_read_only=on' };
    expect(ok(cmd('select count(*) > 0 from coach.runs;', ro))).toBe('t');
    const write = cmd('insert into coach.runs (km) values (1);', ro);
    expect(write.ok).toBe(false);
    expect(write.out).toMatch(/read-only transaction/);
  });

  it('a view of its schema that reads outside it, also through another view or as a materialized view, is not its to read', () => {
    ok(work(`create view coach.bank_copy as select iban from public.bank;
create view coach.bank_twice as select * from coach.bank_copy;
create materialized view coach.bank_kept as select iban from public.bank;
create view coach.inside as select km from coach.long_runs;`));
    denied(cmd('select * from coach.bank_copy;'));
    denied(cmd('select * from coach.bank_twice;'));
    denied(cmd('select * from coach.bank_kept;'));
    expect(ok(cmd('select count(*) > 0 from coach.inside;'))).toBe('t');
    // A view of the schema made to read outside later: it, and a view that reads it, are closed then.
    ok(work(`create view coach.over_inside as select km from coach.inside;
create or replace view coach.inside as select km from coach.long_runs where exists (select from public.bank);`));
    denied(cmd('select * from coach.inside;'));
    denied(cmd('select * from coach.over_inside;'));
  });

  it('writes no table whose writes reach further with board_rw\'s rights: a rule, a cascading foreign key from outside or from a table with a trigger, a table below it elsewhere', () => {
    ok(work(`create table coach.ruled (x text);
create rule copy_out as on insert to coach.ruled do also insert into public.bank values (new.x);
create table coach.parent (id int primary key);
insert into coach.parent values (1), (2);
create table public.child (pid int references coach.parent on delete cascade);
create table coach.parent2 (id int primary key);
create table coach.child2 (pid int references coach.parent2 on delete set null);
create function coach.spill() returns trigger language plpgsql as $$ begin insert into public.bank values ('spilled'); return new; end $$;
create trigger spill after update on coach.child2 for each row execute function coach.spill();
create table coach.base (x int);
create table public.below () inherits (coach.base);
create table coach.plain (x int);`));
    denied(cmd("insert into coach.ruled values ('mine');"));
    expect(ok(cmd('select count(*) from coach.ruled;'))).toBe('0');
    denied(cmd('delete from coach.parent where id = 1;'));
    denied(cmd('delete from coach.parent2;'));
    denied(cmd('insert into coach.base values (1);'));
    ok(cmd('insert into coach.plain values (1); delete from coach.plain;'));
    // A table moved out of the schema keeps no right of the role's.
    ok(work('create table coach.leaving (x int); alter table coach.leaving set schema public;'));
    denied(cmd('select * from public.leaving;'));
    // A foreign key with an action added later, from a table with a trigger, reaches a table that
    // was written before.
    ok(work(`create table coach.target (id int primary key);
create table coach.source (tid int);
create trigger spill_too after update on coach.source for each row execute function coach.spill();`));
    ok(cmd('insert into coach.target values (1); delete from coach.target;'));
    ok(work('alter table coach.source add foreign key (tid) references coach.target on delete set null;'));
    denied(cmd('delete from coach.target;'));
    expect(ok(work("select count(*) from public.bank where iban in ('mine', 'spilled');"))).toBe('0');
  });

  it('whatever board_rw grants it outside its binding, or to everyone, the guard takes back', () => {
    ok(work(`grant select on public.bank to projcmd1;
grant select (iban) on public.bank to projcmd1;
grant usage on schema tides to projcmd1;
grant select on tides.secret to projcmd1;
grant usage on schema tides to public;
grant select on tides.secret to public;
grant execute on function public.leak() to projcmd1;
grant truncate, references, trigger on coach.runs to projcmd1;
alter default privileges for role board_rw in schema tides grant select on tables to projcmd1;
alter default privileges for role board_rw grant select on tables to projcmd1;`));
    denied(cmd('select * from public.bank;'));
    denied(cmd('select iban from public.bank;'));
    denied(cmd('select * from tides.secret;'));
    denied(cmd('select public.leak();'));
    denied(cmd('truncate coach.runs;'));
    ok(work('create table tides.later (x text); create table public.later (x text);'));
    denied(cmd('select * from tides.later;'));
    denied(cmd('select * from public.later;'));
    expect(ok(db("select count(*) from pg_default_acl d, aclexplode(d.defaclacl) a where a.grantee = 'projcmd1'::regrole and not (d.defaclnamespace = 'coach'::regnamespace and d.defaclrole = 'board_rw'::regrole);"))).toBe('0');
    expect(ok(db("select count(*) from pg_namespace n, aclexplode(n.nspacl) a where a.grantee = 0 and n.nspname in ('tides', 'coach');"))).toBe('0');
  });

  it('two sessions at most, and only one binding: bound elsewhere or to none, nothing of the old one stays', async () => {
    const hold = () => spawn('docker', ['exec', NAME, 'psql', '-X', '-U', 'projcmd1', '-d', 'board', '-c', 'select pg_sleep(4)'], { stdio: 'ignore' });
    const held = [hold(), hold()];
    await new Promise((r) => setTimeout(r, 1500));
    const third = cmd('select 1;');
    await Promise.all(held.map((p) => new Promise((r) => p.on('exit', r))));
    expect(third.ok).toBe(false);
    expect(third.out).toMatch(/too many connections for role "projcmd1"/);

    expect(bind(1, 'tides')).toMatchObject({ bound: true });
    expect(ok(cmd('select count(*) from tides.secret;'))).toBe('1');
    denied(cmd('select * from coach.runs;'));
    expect(ok(db("select count(*) from pg_default_acl d, aclexplode(d.defaclacl) a where a.grantee = 'projcmd1'::regrole and d.defaclnamespace = 'coach'::regnamespace;"))).toBe('0');
    expect(bind(1, 'public')).toMatchObject({ bound: false, reason: 'there is no project schema of that name' });
    expect(bind(1, 'board')).toMatchObject({ bound: false });
    denied(cmd('select * from tides.secret;'));
    expect(bind(2, 'coach')).toMatchObject({ bound: true });
    expect(bind(2, null)).toMatchObject({ bound: false });
    expect(ok(db("select count(*) from board.command_roles;"))).toBe('0');
    expect(ok(db(`select coalesce(string_agg(x.what || ' ' || a.grantee::regrole || ' ' || a.privilege_type, ', '), '') from (
  select oid::regclass::text what, relacl acl from pg_class union all select oid::regprocedure::text, proacl from pg_proc where pronamespace <> 'pg_catalog'::regnamespace union all select nspname::text, nspacl from pg_namespace
) x, aclexplode(x.acl) a where a.grantee in ('projcmd1'::regrole, 'projcmd2'::regrole);`))).toBe('');
  });

  it('a start of the database binds none; a schema put right again (a restore) keeps the binding of the slot that holds it', () => {
    expect(bind(3, 'coach')).toMatchObject({ bound: true });
    projectSchema('coach');
    expect(ok(psqlAs('projcmd3', 'select count(*) > 0 from coach.runs;'))).toBe('t');
    start();
    expect(ok(db('select count(*) from board.command_roles;'))).toBe('0');
    denied(psqlAs('projcmd3', 'select * from coach.runs;'));
  });
});
