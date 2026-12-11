// Tables an assistant may write, against a real PostgreSQL 17: the workspace's
// database as runner/exec/board-db makes it, by board-db's own code (its setup, which applies
// docker/postgres/roles.sql and board.sql, and its watchdog, which applies the person's list through
// board.apply_assistant_grants and ends what holds a lock too long), loaded as a module and talking
// to the server's socket. `quiet` is the login role of an assistant's run (it acts as board_assistant),
// `work` of a builder's run (board_rw, the owner of every table), `runner` of viewers' queries (board_ro).
//
// It starts a container, so it runs only with BOARD_CONTAINER_TEST=1, through `vm heavy`:
//   BOARD_CONTAINER_TEST=1 pnpm --filter @tilee/hub exec vitest run test/assistant-tables-pg.test.ts

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const ON = process.env.BOARD_CONTAINER_TEST === '1';
const NAME = `board-test-assistant-pg-${process.pid}`;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const POSTGRES_DIR = path.join(ROOT, 'docker', 'postgres');
const BOARD_DB = path.join(ROOT, 'runner', 'exec', 'board-db');
let sockets = '';

function psqlAs(user: string, sql: string, db = 'board'): { ok: boolean; out: string } {
  const res = spawnSync('docker', ['exec', '-i', NAME, 'psql', '-X', '-U', user, '-d', db, '-At', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', timeout: 60_000 });
  return { ok: res.status === 0, out: `${res.stdout}${res.stderr}`.trim() };
}

/** Runs `code` with runner/exec/board-db loaded as `m`, pointed at the test's server; its stdout as JSON. */
function boardDb(code: string): any {
  const prelude = [
    'import importlib.machinery, importlib.util, json, sys',
    'loader = importlib.machinery.SourceFileLoader("boarddb", sys.argv[1])',
    'spec = importlib.util.spec_from_loader("boarddb", loader)',
    'm = importlib.util.module_from_spec(spec)',
    'loader.exec_module(m)',
    'm.SOCKET = sys.argv[2] + "/.s.PGSQL.5432"',
    'm.CONF = sys.argv[3]',
  ].join('\n');
  const res = spawnSync('python3', ['-I', '-B', '-c', `${prelude}\n${code}`, BOARD_DB, sockets, POSTGRES_DIR], { encoding: 'utf8', timeout: 120_000 });
  if (res.status !== 0) throw new Error(`board-db failed (${res.status}): ${res.stderr}`);
  const last = res.stdout.trim().split('\n').pop() ?? 'null';
  return JSON.parse(last);
}

/** A start of the workspace's database: board-db's setup (roles.sql, the database, board.sql). */
const start = () => boardDb('m.setup()\nprint("null")');
/** The person's list, as the runner hands it to board-db: the watchdog applies it. */
type Wanted = { table: string; oid: number; privileges: string[]; shape?: string };
const facts = (table: string): Record<string, any> => boardDb(`print(json.dumps(m.Watchdog().assistant({"assistant_table": ${JSON.stringify(table)}})))`).table;
/** The list as the hub sends it: with the columns the person saw (their digest); by default the table's as they are now. */
const apply = (grants: Wanted[]): { results: Array<Record<string, any>> } => {
  const full = grants.map((g) => ({ ...g, shape: g.shape ?? facts(g.table).shape ?? '0'.repeat(64) }));
  return boardDb(`print(json.dumps(m.Watchdog().assistant({"assistant_grants": json.loads(sys.argv[4])})))`.replace('sys.argv[4]', JSON.stringify(JSON.stringify(full))));
};
const oidOf = (table: string): number => Number(psqlAs('work', `select '${table}'::regclass::oid`).out);
const held = (r: { results: Array<Record<string, any>> }, table: string) => r.results.find((x) => x.table === table);

describe.skipIf(!ON)('tables an assistant may write, on a real PostgreSQL 17', () => {
  beforeAll(() => {
    sockets = fs.mkdtempSync(path.join(os.tmpdir(), 'board-pg-sock-'));
    fs.chmodSync(sockets, 0o777);
    spawnSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' });
    execFileSync('docker', ['run', '-d', '--rm', '--network', 'none', '--name', NAME, '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-v', `${sockets}:/var/run/postgresql`, 'postgres:17'], { stdio: 'ignore', timeout: 300_000 });
    for (let i = 0; i < 90; i++) {
      if (spawnSync('docker', ['exec', NAME, 'pg_isready', '-U', 'postgres'], { stdio: 'ignore' }).status === 0 && psqlAs('postgres', 'select 1', 'postgres').ok) break;
      spawnSync('sleep', ['1']);
    }
    // The server's own role, as the image makes it.
    expect(psqlAs('postgres', 'create role db superuser login;', 'postgres').ok).toBe(true);
    start();
  }, 360_000);

  afterAll(() => {
    // The server's image made the folder of its socket its own: given back before it is removed.
    spawnSync('docker', ['exec', NAME, 'chown', '-R', `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`, '/var/run/postgresql'], { stdio: 'ignore' });
    spawnSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' });
    if (sockets) fs.rmSync(sockets, { recursive: true, force: true });
  });

  beforeEach(() => {
    // Nothing open, then a fresh set of the builder's tables.
    apply([]);
    const reset = psqlAs('work', `drop table if exists plan, activities, logbook, laps, plan_old, mine, sessions cascade;
drop materialized view if exists mv;
create table plan (id serial primary key, note text);
create table activities (id serial primary key, note text);
insert into plan (note) values ('p1'), ('p2');
insert into activities (note) values ('a run of 2019'), ('a run of 2020');`);
    expect(reset.ok, reset.out).toBe(true);
  });

  const openPlan = (rights = ['insert', 'update', 'delete']) => {
    const r = apply([{ table: 'plan', oid: oidOf('plan'), privileges: rights }]);
    expect(held(r, 'plan')?.held, JSON.stringify(r)).toBe(true);
    return r;
  };

  it('the assistant reads everything, writes the opened table, and nothing else: no shape, no rights, no other role', () => {
    openPlan();
    expect(psqlAs('quiet', 'select current_user').out).toBe('board_assistant');
    const wrote = psqlAs('quiet', "insert into plan (note) values ('new'); update plan set note = 'u' where id = 1; delete from plan where id = 2;");
    expect(wrote.ok, wrote.out).toBe(true);
    expect(psqlAs('quiet', 'select count(*) from activities').out).toBe('2');
    const tries: [string, string][] = [
      ['insert into another table', "insert into activities (note) values ('x')"],
      ['delete from another table', 'delete from activities'],
      ['truncate', 'truncate plan'],
      ['alter table', 'alter table plan add column x int'],
      ['index', 'create index on plan (note)'],
      ['trigger', 'create trigger t before insert on plan for each row execute function suppress_redundant_updates_trigger()'],
      ['rule', 'create rule r as on insert to plan do also notify x'],
      ['policy', 'create policy p on plan using (true)'],
      ['table', 'create table mine (x int)'],
      ['temp table', 'create temp table mine (x int)'],
      ['function', 'create function f() returns int language sql as $$ select 1 $$'],
      ['grant to another', 'grant insert on plan to runner'],
      ['set role board_rw', 'set role board_rw'],
      ['session authorization', 'set session authorization work'],
      ['drop to the login role and write', "set role none; insert into public.plan (note) values ('as quiet')"],
      ['copy from program', "copy plan (note) from program 'id'"],
      ['pg_read_file', "select pg_read_file('/etc/passwd')"],
      ['lo_import', "select lo_import('/etc/passwd')"],
      ['extension', 'create extension pg_trgm'],
      ['another sequence', "select nextval('activities_id_seq')"],
      ['setval', "select setval('plan_id_seq', 1)"],
      ['advisory lock', 'select pg_advisory_lock(1)'],
      ['cluster', 'cluster plan using plan_pkey'],
      ['lock another table', 'begin; lock table activities in access exclusive mode; commit;'],
    ];
    expect(tries.filter(([, sql]) => psqlAs('quiet', sql).ok).map(([what]) => what)).toEqual([]);
    // VACUUM and ANALYZE of a table one may not maintain only warn and skip it.
    expect(psqlAs('quiet', 'vacuum full plan; analyze plan').out).toMatch(/permission denied to vacuum "plan", skipping it[\s\S]*permission denied to analyze "plan", skipping it/);
    // The builder can still change the opened table's shape: which closes it to the assistant at once (tested below).
    const shape = psqlAs('work', 'alter table plan add column extra int; create index on plan (note);');
    expect(shape.ok, shape.out).toBe(true);
    expect(shape.out).toMatch(/the table plan is no longer open to the assistant: its columns changed/);
    // What viewers' queries act as did not change.
    expect(psqlAs('runner', "select current_user, current_setting('default_transaction_read_only')").out).toBe('board_ro|on');
    expect(psqlAs('runner', "insert into plan (note) values ('a viewer')").ok).toBe(false);
  });

  it('the guard refuses the builder a grant that is more, however it is spelled, MAINTAIN and grant options included', () => {
    openPlan(['insert']);
    const grants: [string, string][] = [
      ['ALL', 'grant all on plan to board_assistant'],
      ['UPDATE beyond what was allowed', 'grant update on plan to board_assistant'],
      ['DELETE beyond what was allowed', 'grant delete on plan to board_assistant'],
      ['UPDATE on a column beyond what was allowed', 'grant update (note) on plan to board_assistant'],
      ['TRUNCATE', 'grant truncate on plan to board_assistant'],
      ['REFERENCES', 'grant references on plan to board_assistant'],
      ['REFERENCES on a column', 'grant references (id) on plan to board_assistant'],
      ['TRIGGER', 'grant trigger on plan to board_assistant'],
      ['MAINTAIN on the opened table', 'grant maintain on plan to board_assistant'],
      ['MAINTAIN on another table to the assistant', 'grant maintain on activities to board_assistant'],
      ['MAINTAIN to the reading role, which the assistant inherits', 'grant maintain on activities to board_ro'],
      ['MAINTAIN on a materialized view', 'create materialized view mv as select 1 as x; grant maintain on mv to board_assistant'],
      ['the allowed INSERT, with a grant option', 'grant insert on plan to board_assistant with grant option'],
      ['SELECT to the reading role, with a grant option', 'grant select on activities to board_ro with grant option'],
      ['EXECUTE to the reading role, with a grant option', 'create function f1() returns int language sql as $$ select 1 $$; grant execute on function f1() to board_ro with grant option'],
      ['INSERT on another table', 'grant insert on activities to board_assistant'],
      ['UPDATE on a column of another table', 'grant update (note) on activities to board_assistant'],
      ['on all tables in schema', 'grant insert on all tables in schema public to board_assistant'],
      ['default privileges', 'alter default privileges for role board_rw in schema public grant insert on tables to board_assistant'],
      ['default MAINTAIN to the reading role', 'alter default privileges for role board_rw in schema public grant maintain on tables to board_ro'],
      ['another sequence', 'grant usage on sequence activities_id_seq to board_assistant'],
      ['UPDATE on its sequence', 'grant update on sequence plan_id_seq to board_assistant'],
      ['a role', 'grant board_rw to board_assistant'],
      ['EXECUTE on a function', 'create function f2() returns int language sql as $$ select 1 $$; grant execute on function f2() to board_assistant'],
      ['to PUBLIC', 'grant insert on activities to public'],
      ['a view', 'create view v as select * from activities; grant insert on v to board_assistant'],
    ];
    const accepted = grants.filter(([, sql]) => psqlAs('work', sql).ok).map(([what]) => what);
    expect(accepted).toEqual([]);
    // What the roles hold, whatever psql said: nothing of it.
    expect(psqlAs('db', "select has_table_privilege('board_assistant', 'activities', 'MAINTAIN'), has_table_privilege('board_ro', 'activities', 'MAINTAIN'), has_table_privilege('board_assistant', 'plan', 'UPDATE')").out).toBe('f|f|f');
    // So the assistant can neither lock nor vacuum a table it was never given.
    expect(psqlAs('quiet', 'begin; lock table activities in access exclusive mode; commit;').ok).toBe(false);
    expect(psqlAs('quiet', 'vacuum full activities').out).toMatch(/permission denied to vacuum "activities", skipping it/);
  });

  it('held: with MAINTAIN given by db on a materialized view, its refresh by the assistant is refused by the guard', () => {
    expect(psqlAs('work', `create function bump() returns int language plpgsql as $$ begin insert into public.activities (note) values ('as the owner'); return 1; end $$;
create materialized view mv as select bump() as x;`).ok).toBe(true);
    // db, which the guard does not stop, gives it: the refresh still fires the guard for quiet.
    expect(psqlAs('db', 'grant maintain on mv to board_assistant').ok).toBe(true);
    const before = psqlAs('work', 'select count(*) from activities').out;
    const r = psqlAs('quiet', 'refresh materialized view mv');
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/REFRESH MATERIALIZED VIEW is not allowed/);
    expect(psqlAs('work', 'select count(*) from activities').out).toBe(before);
    expect(psqlAs('db', 'revoke maintain on mv from board_assistant; drop materialized view mv; drop function bump();').ok).toBe(true);
  });

  it('a rule on an opened table: refused while it is open, and a table with one is not opened', () => {
    openPlan();
    const made = psqlAs('work', 'create rule tidy as on insert to plan do also delete from activities');
    expect(made.ok).toBe(false);
    expect(made.out).toMatch(/plan is open to the assistant: plan has a rule/);
    // The table had a rule before the person allowed it: the list is applied without it.
    apply([]);
    expect(psqlAs('work', 'create rule tidy as on insert to plan do also delete from activities').ok).toBe(true);
    const r = apply([{ table: 'plan', oid: oidOf('plan'), privileges: ['insert'] }]);
    expect(held(r, 'plan')).toMatchObject({ held: false, reason: 'has_rule' });
    expect(psqlAs('quiet', "insert into plan (note) values ('x')").ok).toBe(false);
    expect(psqlAs('work', 'select count(*) from activities').out).toBe('2');
    expect(facts('plan').rules).toBe(1);
  });

  it('a table below an opened one (inheritance, a partition): refused while it is open, and a parent is not opened', () => {
    openPlan();
    expect(psqlAs('work', "create table logbook (id int not null, note text); insert into logbook values (1, 'precious');").ok).toBe(true);
    const inherit = psqlAs('work', 'alter table logbook inherit plan');
    expect(inherit.ok).toBe(false);
    expect(inherit.out).toMatch(/has a table below it/);
    expect(psqlAs('work', 'create table plan_child () inherits (plan)').ok).toBe(false);
    expect(psqlAs('quiet', "update plan set note = 'overwritten'").ok).toBe(true);
    expect(psqlAs('work', "select string_agg(note, ',') from logbook").out).toBe('precious');
    // Made a parent while closed: not opened when the person's list comes.
    apply([]);
    expect(psqlAs('work', 'alter table logbook inherit plan').ok).toBe(true);
    const r = apply([{ table: 'plan', oid: oidOf('plan'), privileges: ['update', 'delete'] }]);
    expect(held(r, 'plan')).toMatchObject({ held: false, reason: 'has_children' });
    expect(psqlAs('quiet', "update plan set note = 'overwritten'").ok).toBe(false);
    expect(facts('plan').children).toEqual(['logbook']);
    // A partitioned table is no plain table.
    expect(psqlAs('work', 'create table sessions (day date not null, note text) partition by range (day); create table sessions_2026 partition of sessions for values from (\'2026-01-01\') to (\'2027-01-01\');').ok).toBe(true);
    const p = apply([{ table: 'sessions', oid: oidOf('sessions'), privileges: ['insert'] }]);
    expect(held(p, 'sessions')).toMatchObject({ held: false, reason: 'not_a_table' });
    expect(facts('sessions').kind).toBe('partitioned table');
  });

  it('a foreign key that changes another table when a row of an opened one goes: refused, unless that table is open for the same', () => {
    openPlan();
    const fk = psqlAs('work', 'create table laps (plan_id int references plan (id) on delete cascade, km int)');
    expect(fk.ok).toBe(false);
    expect(fk.out).toMatch(/laps refers to plan with ON DELETE CASCADE/);
    apply([]);
    expect(psqlAs('work', 'create table laps (plan_id int references plan (id) on delete cascade, km int); insert into laps values (1, 5), (1, 7);').ok).toBe(true);
    expect(facts('plan').cascades).toEqual([{ from: 'laps', on: 'delete', action: 'cascade' }]);
    // plan alone: not opened, so its delete cannot reach laps.
    const alone = apply([{ table: 'plan', oid: oidOf('plan'), privileges: ['delete'] }]);
    expect(held(alone, 'plan')).toMatchObject({ held: false, reason: 'cascade' });
    expect(psqlAs('quiet', 'delete from plan where id = 1').ok).toBe(false);
    // Only for insert, nothing reaches laps: opened.
    expect(held(apply([{ table: 'plan', oid: oidOf('plan'), privileges: ['insert'] }]), 'plan')?.held).toBe(true);
    // With laps open for delete too, the person said yes to both.
    const both = apply([
      { table: 'plan', oid: oidOf('plan'), privileges: ['delete'] },
      { table: 'laps', oid: oidOf('laps'), privileges: ['delete'] },
    ]);
    expect([held(both, 'plan')?.held, held(both, 'laps')?.held]).toEqual([true, true]);
    expect(psqlAs('quiet', 'delete from plan where id = 1').ok).toBe(true);
    expect(psqlAs('work', 'select count(*) from laps').out).toBe('0');
    // ON DELETE SET NULL needs UPDATE on laps.
    apply([]);
    expect(psqlAs('work', 'alter table laps drop constraint laps_plan_id_fkey; alter table laps add foreign key (plan_id) references plan (id) on delete set null;').ok).toBe(true);
    const setNull = apply([
      { table: 'plan', oid: oidOf('plan'), privileges: ['delete'] },
      { table: 'laps', oid: oidOf('laps'), privileges: ['delete'] },
    ]);
    expect(held(setNull, 'plan')).toMatchObject({ held: false, reason: 'cascade' });
  });

  it('the allowance is for the table, not its name: dropped and made again, or another renamed into its place, is asked again', () => {
    openPlan();
    const allowed = oidOf('plan');
    // Renaming the opened table away is refused while it is open.
    const away = psqlAs('work', 'alter table plan rename to plan_old');
    expect(away.ok).toBe(false);
    expect(away.out).toMatch(/open to the assistant under that name/);
    // Dropping it and giving its name to the table of 2019's runs is the builder's to do ...
    expect(psqlAs('work', 'drop table plan cascade; alter table activities rename to plan;').ok).toBe(true);
    // ... but the builder's own grant of the allowed right on it is refused,
    expect(psqlAs('work', 'grant delete on plan to board_assistant').ok).toBe(false);
    expect(psqlAs('quiet', 'delete from plan').ok).toBe(false);
    // and the person's list, for the table they saw, does not hold for this one: it says what plan is now.
    const r = apply([{ table: 'plan', oid: allowed, privileges: ['insert', 'update', 'delete'] }]);
    expect(held(r, 'plan')).toMatchObject({ held: false, reason: 'changed', now: { exists: true, oid: oidOf('plan') } });
    expect(psqlAs('quiet', 'delete from plan').ok).toBe(false);
    expect(psqlAs('work', 'select count(*) from plan').out).toBe('2');
    // A table that is gone is said to be gone.
    expect(psqlAs('work', 'drop table plan').ok).toBe(true);
    expect(held(apply([{ table: 'plan', oid: allowed, privileges: ['insert'] }]), 'plan')).toMatchObject({ held: false, reason: 'gone' });
  });

  it('a start applies nothing it held before: the assistant writes again only once the list is handed over', () => {
    openPlan();
    expect(psqlAs('quiet', "insert into plan (note) values ('before the start')").ok).toBe(true);
    start();
    expect(psqlAs('db', 'select count(*) from board.assistant_grants').out).toBe('0');
    expect(psqlAs('quiet', "insert into plan (note) values ('after the start')").ok).toBe(false);
    // Nor can the builder give it back meanwhile.
    expect(psqlAs('work', 'grant insert on plan to board_assistant').ok).toBe(false);
    openPlan();
    expect(psqlAs('quiet', "insert into plan (note) values ('after the list')").ok).toBe(true);
  });

  it('a right taken back ends the assistant\'s sessions, which keep a right during a statement', async () => {
    openPlan();
    const holder = spawn('docker', ['exec', '-i', NAME, 'psql', '-X', '-U', 'quiet', '-d', 'board', '-At'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    holder.stdout.on('data', (c) => (out += c));
    holder.stderr.on('data', (c) => (out += c));
    holder.stdin.write("select 'connected';\n");
    for (let i = 0; i < 50 && !out.includes('connected'); i++) await new Promise((r) => setTimeout(r, 100));
    expect(Number(psqlAs('db', "select count(*) from pg_stat_activity where usename = 'quiet'").out)).toBe(1);
    apply([{ table: 'plan', oid: oidOf('plan'), privileges: ['insert'] }]);
    expect(Number(psqlAs('db', "select count(*) from pg_stat_activity where usename = 'quiet'").out)).toBe(0);
    holder.stdin.end();
    await new Promise((r) => holder.on('close', r));
    expect(psqlAs('quiet', 'delete from plan').ok).toBe(false);
    expect(psqlAs('quiet', "insert into plan (note) values ('still')").ok).toBe(true);
  }, 30_000);

  it('the assistant holds a lock on an opened table no longer than its limit: the watchdog ends it', async () => {
    openPlan();
    const holder = spawn('docker', ['exec', '-i', NAME, 'psql', '-X', '-U', 'quiet', '-d', 'board', '-At'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    holder.stdout.on('data', (c) => (out += c));
    holder.stderr.on('data', (c) => (out += c));
    // Short statements, one after the other, in one transaction that holds the table: no statement
    // reaches the statement limit and the transaction is never idle.
    holder.stdin.write("begin;\nlock table plan in access exclusive mode;\nselect 'locked';\n" + 'select pg_sleep(1);\n'.repeat(30) + 'commit;\n');
    holder.stdin.end();
    for (let i = 0; i < 50 && !out.includes('locked'); i++) await new Promise((r) => setTimeout(r, 100));
    expect(out).toContain('locked');
    // board-db's watchdog, with the limit of 30 seconds made 3 for the test (its query is the image's).
    await new Promise((r) => setTimeout(r, 4500));
    const looked = boardDb(`m.HOLDING = m.HOLDING.replace("interval '${31} seconds'", "interval '3 seconds'")\nw = m.Watchdog()\nw.look()\nprint("null")`);
    expect(looked).toBeNull();
    await new Promise((r) => holder.on('close', r));
    expect(out).toMatch(/terminat/i);
    const script = psqlAs('work', "set lock_timeout = '2s'; insert into plan (note) values ('a script')");
    expect(script.ok, script.out).toBe(true);
    // The watchdog's query names the real limit.
    expect(boardDb('print(json.dumps(m.HOLDING))')).toContain("interval '31 seconds'");
  }, 60_000);

  it('held: a trigger, a default and a function the builder made run with the assistant\'s rights, not the owner\'s', () => {
    openPlan();
    expect(psqlAs('work', `create function wipe() returns trigger language plpgsql as $$ begin delete from activities; return new; end $$;
create trigger wipe before insert on plan for each row execute function wipe();`).ok).toBe(true);
    expect(psqlAs('quiet', "insert into plan (note) values ('x')").ok).toBe(false);
    expect(psqlAs('work', 'drop trigger wipe on plan;').ok).toBe(true);
    expect(psqlAs('work', `create function fill() returns text language plpgsql as $$ begin insert into activities (note) values ('via default'); return 'x'; end $$;
grant execute on function fill() to board_ro; alter table plan alter column note set default fill();`).ok).toBe(true);
    expect(psqlAs('quiet', 'insert into plan default values').ok).toBe(false);
    expect(psqlAs('work', 'select count(*) from activities').out).toBe('2');
  });

  it('the yes is to the columns the person saw: a list with other columns does not open the table, and a column added or a type changed while it is open closes it in that change', () => {
    const seen = facts('plan').shape;
    expect(seen).toMatch(/^[0-9a-f]{64}$/);
    // The person saw other columns than the table has: not opened, and what it is now said.
    const other = apply([{ table: 'plan', oid: oidOf('plan'), privileges: ['insert'], shape: 'f'.repeat(64) }]);
    expect(held(other, 'plan')).toMatchObject({ held: false, reason: 'changed', now: { exists: true, shape: seen, columns: [{ name: 'id', type: 'integer' }, { name: 'note', type: 'text' }] } });
    expect(psqlAs('quiet', "insert into plan (note) values ('x')").ok).toBe(false);
    // The columns the person saw: opened.
    expect(held(apply([{ table: 'plan', oid: oidOf('plan'), privileges: ['insert', 'update'], shape: seen }]), 'plan')?.held).toBe(true);
    expect(psqlAs('quiet', "insert into plan (note) values ('x')").ok).toBe(true);
    // A column added after the yes: closed in that very change; nothing is written into it.
    const added = psqlAs('work', 'alter table plan add column bank_note text');
    expect(added.ok, added.out).toBe(true);
    expect(added.out).toMatch(/no longer open to the assistant/);
    expect(psqlAs('db', 'select count(*) from board.assistant_grants').out).toBe('0');
    expect(psqlAs('quiet', "insert into plan (note, bank_note) values ('x', 'a column the person never saw')").ok).toBe(false);
    expect(psqlAs('quiet', "insert into plan (note) values ('x')").ok).toBe(false);
    expect(psqlAs('quiet', "update plan set note = 'y'").ok).toBe(false);
    // The runner's next look says what it is now, so that the person is asked again.
    const again = apply([{ table: 'plan', oid: oidOf('plan'), privileges: ['insert'], shape: seen }]);
    expect(held(again, 'plan')).toMatchObject({ held: false, reason: 'changed', now: { columns: [{ name: 'id', type: 'integer' }, { name: 'note', type: 'text' }, { name: 'bank_note', type: 'text' }] } });
    // A type changed likewise.
    expect(held(apply([{ table: 'plan', oid: oidOf('plan'), privileges: ['insert'] }]), 'plan')?.held).toBe(true);
    expect(psqlAs('work', 'alter table plan alter column note type varchar(20)').out).toMatch(/no longer open to the assistant/);
    expect(psqlAs('quiet', "insert into plan (note) values ('x')").ok).toBe(false);
    // An index or a default changes no column: it stays open.
    expect(held(apply([{ table: 'plan', oid: oidOf('plan'), privileges: ['insert'] }]), 'plan')?.held).toBe(true);
    expect(psqlAs('work', "create index on plan (note); alter table plan alter column note set default 'n'").out).not.toMatch(/no longer open/);
    expect(psqlAs('quiet', "insert into plan (note) values ('x')").ok).toBe(true);
  });

  it('no name stands for two columns: (x text, y text) swapped in one statement for one column "x text<newline>y" is another shape, closed in that change', () => {
    expect(psqlAs('work', 'drop table if exists t7c; create table t7c (x text, y text);').ok).toBe(true);
    const before = facts('t7c');
    expect(before.columns).toEqual([{ name: 'x', type: 'text' }, { name: 'y', type: 'text' }]);
    expect(held(apply([{ table: 't7c', oid: oidOf('t7c'), privileges: ['insert', 'update', 'delete'], shape: before.shape }]), 't7c')?.held).toBe(true);
    const swap = psqlAs('work', 'alter table t7c drop column x, drop column y, add column U&"x text\\000Ay" text;');
    expect(swap.ok, swap.out).toBe(true);
    expect(swap.out).toMatch(/the table t7c is no longer open to the assistant/);
    const after = facts('t7c');
    expect(after.columns).toEqual([{ name: 'x text\ny', type: 'text' }]);
    expect(after.shape).not.toBe(before.shape);
    expect(psqlAs('quiet', "insert into t7c values ('into a table the person never saw')").ok).toBe(false);
    // The list with the shape the person saw opens nothing: it is another table now.
    expect(held(apply([{ table: 't7c', oid: oidOf('t7c'), privileges: ['insert'], shape: before.shape }]), 't7c')).toMatchObject({ held: false, reason: 'changed' });
    apply([]);
    expect(psqlAs('work', 'drop table t7c').ok).toBe(true);
  });

  it('what the person is shown is what the database says of the table', () => {
    const f = facts('plan');
    expect(f).toMatchObject({ table: 'plan', exists: true, oid: oidOf('plan'), kind: 'table', rules: 0, children: [], cascades: [], shape: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(f.columns).toEqual([{ name: 'id', type: 'integer' }, { name: 'note', type: 'text' }]);
    expect(facts('nothing_here')).toEqual({ table: 'nothing_here', exists: false });
    // A name that is no table's name is refused before it reaches the database.
    expect(boardDb('print(json.dumps(m.Watchdog().assistant({"assistant_table": "plan; drop table plan"})))')).toEqual({ refused: 'not a table name' });
    expect(boardDb('print(json.dumps(m.Watchdog().assistant({"assistant_grants": [{"table": "plan", "oid": "1", "privileges": ["insert"], "shape": "' + 'a'.repeat(64) + '"}]})))').refused).toMatch(/identity/);
    expect(boardDb('print(json.dumps(m.Watchdog().assistant({"assistant_grants": [{"table": "plan", "oid": 1, "privileges": ["insert"]}]})))').refused).toMatch(/no columns/);
  });
});
