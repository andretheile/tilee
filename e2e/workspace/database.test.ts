// A workspace's own database, from its first use to what a page reads of it, and the room that it may take together
// with the files. Only a workspace whose users are apart has one, so these tests are for the runner in its container.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { waitFor } from './support/wait.ts';
import { closeWorlds, type World } from '../api/support/world.ts';
import type { Chat } from './support/chat.ts';
import { asAlice, atHome } from './support/home.ts';
import type { Page } from './support/page.ts';
import { closeWorkspaces, type Workspace } from './support/workspace.ts';

let world: World;
let workspace: Workspace;
let page: Page;
let chat: Chat;

const database = () => page.get('/api/db');
/** What the workspace takes, as it last said it. */
const room = async () => (await page.get('/api/me/storage')).workspace;
const does = (method: string, path: string, body?: unknown) => asAlice(world, method, path, body);

/** Statements of the builder's, each on its own. */
const sql = (statements: string) => workspace.sh(`psql -XqAtv ON_ERROR_STOP=1 <<'END'\n${statements}\nEND`);
const program = (name: string, script: string) => `cat > ${name} <<'END'\n#!/bin/sh\n${script}\nEND\nchmod +x ${name}\n`;

/** A tile, and the script that its widget.json may name. */
const tile = (name: string, manifest: object, script = '') => `mkdir -p widgets/${name}; cd widgets/${name}; echo '<p>${name}</p>' > index.html
${script && program('run.sh', script)}
printf '%s' '${JSON.stringify({ version: 1, title: name, ...manifest }).replaceAll("'", "'\\''")}' > widget.json; cd ../..\n`;
const refreshes = (more: object = {}) => ({ refresh: { command: './run.sh', every: '6h', ...more } });
const status = async (name: string) => (await page.get('/api/board?view=draft')).widgets[name]?.refresh;
/** How the script of a tile did when it ran for the first time. */
const hasRun = (name: string) => waitFor(async () => [await status(name)].find((now) => now?.lastRun), 20_000);
/** Gives the tile what a command prints, as text. */
const tells = (name: string, command: string) => `(${command}) 2>&1 | node -p 'JSON.stringify(require("node:fs").readFileSync(0, "utf8").trim())' | ../../bin/board data set ${name} -`;
const data = async (name: string) => (await page.get(`/api/data/${name}`)).data;

let runs = 0;
/** What a command of an agent's says, and with what it ends. */
async function says(agent: 'builder' | 'assistant', command: string): Promise<string> {
  // What it leaves in a home stays when the run is over.
  const said = `/home/${agent === 'builder' ? 'work' : 'quiet'}/said-${(runs += 1)}`;
  await workspace.sh(program('do.sh', `(${command}) > ${said} 2>&1; echo "exit $?" >> ${said}`));
  await (await chat.says('Do it [fake:run do.sh]', agent)).answer();
  return workspace.asRoot(`cat ${said}`);
}

describe('the database of a workspace', () => {
  beforeEach(async () => {
    ({ world, workspace, page, chat } = await atHome('claude'));
  });
  afterEach(async () => {
    await closeWorkspaces();
    await closeWorlds();
  });

  const makes = async (queries: Record<string, { sql: string; params?: string[] }>) => {
    await workspace.sh(tile('runs', { queries }));
    await waitFor(async () => (await room()).databasePresent, 20_000);
  };
  const answers = async (query: string, params: unknown[] = []) => {
    const { status, body } = await world.api('POST', `/api/queries/runs/${query}`, { as: 'alice', body: { params } });
    return status === 200 ? body : `${status} ${body.error.code}: ${body.error.message}`;
  };

  test('is made for the first tile that asks it, and keeps what is in it', async () => {
    expect(await waitFor(database)).toMatchObject({ available: true, present: false, tables: [], bytes: null });
    expect(await waitFor(room)).toMatchObject({ database: 0, databasePresent: false, over: false });

    const all = { sql: 'select * from weeks where week >= $1 order by week', params: ['date'] };
    await makes({ all });
    await waitFor(async () => (await room()).databasePresent && (await room()).database > 0);
    await sql(`create table weeks (week date, km numeric(6,2), climbed bigint, sum float8, at timestamptz, gpx jsonb, note varchar(20), raw bytea);
insert into weeks values ('2026-11-16', 42.50, 9007199254740993, 'NaN', '2026-11-16 08:00:00.5+01', '{"a":[1]}', 'Läufe', '\\x00'), ('2026-11-09', 1, 1, 1, null, null, null, null)`);
    const found = {
      columns: Object.entries({ week: 'date', km: 'numeric(6,2)', climbed: 'bigint', sum: 'double precision', at: 'timestamp with time zone', gpx: 'jsonb', note: 'character varying(20)', raw: 'bytea' }).map(([name, type]) => ({ name, type })),
      rows: [['2026-11-16', 42.5, '9007199254740993', 'NaN', '2026-11-16T07:00:00.5Z', { a: [1] }, 'Läufe', null]],
      more: false,
    };
    expect(await answers('all', ['2026-11-10'])).toMatchObject(found);
    expect((await answers('all', ['2026-11-01'])).rows).toHaveLength(2);

    expect(await workspace.stop()).toBe(0);
    await workspace.start();
    expect(await waitFor(async () => [await answers('all', ['2026-11-11'])].find((answer) => typeof answer !== 'string'), 20_000)).toMatchObject(found);
    const { tables, bytes } = await database();
    expect(tables).toEqual([{ name: 'weeks', columns: found.columns, rows: expect.any(Number), bytes: expect.any(Number) }]);
    expect(bytes).toBeGreaterThan(1_000_000);
  });

  test('answers only what reads, and not more than a page can use', async () => {
    await makes({
      many: { sql: 'select n from generate_series(1, 6000) n' },
      large: { sql: "select repeat('x', 2000000)" },
      slow: { sql: 'select count(*) from generate_series(1, 100000) a, generate_series(1, 100000) b' },
      wrong: { sql: 'select 1 from nowhere' },
      closed: { sql: 'select doubled(2)' },
      writes: { sql: 'select noted()' },
      nothing: { sql: 'select n from generate_series(1, 0) n' },
    });
    await sql(`create function doubled(n int) returns int language sql as 'select 2 * n'; create table notes (note text);
create function noted() returns int language sql as 'insert into notes values (1) returning 1'; grant execute on function noted() to board_ro`);
    const { rows, more } = await answers('many');
    expect([rows.length, rows.at(-1), more]).toEqual([5000, [5000], true]);
    expect(await answers('nothing')).toMatchObject({ columns: [{ name: 'n', type: 'integer' }], rows: [], more: false });
    expect(await answers('large')).toBe('413 too_large: the answer is larger than 1 MB; ask for fewer columns or rows');
    expect(await answers('slow')).toBe('504 timeout: the query took longer than 5 seconds');
    expect(await answers('wrong')).toBe('400 sql_error: relation "nowhere" does not exist');
    expect(await answers('closed')).toMatch(/^400 sql_error: permission denied for function doubled: .* GRANT EXECUTE ON FUNCTION doubled\(<argument types>\) TO board_ro/);
    expect(await answers('writes')).toMatch(/^400 sql_error: The query tried to change something; a widget's query only reads \(cannot execute INSERT/);
    await sql('grant execute on function doubled(int) to board_ro');
    // The server gives an answer again for some seconds, and forgets it with another query.
    await makes({ closed: { sql: 'select doubled(3)' } });
    await waitFor(async () => (await answers('closed')).rows?.[0][0] === 6);
  });

  test('is there before a script that says that it uses it, and nothing of the script stays in it', async () => {
    const leaves = `psql -Xqc 'create table if not exists days (day int); insert into days values (1)'
setsid psql -Xc 'select pg_sleep(100)' > /dev/null 2>&1 &
until [ "$(psql -XAtc "select count(*) from pg_stat_activity where usename = 'script'")" -gt 1 ]; do sleep 0.05; done`;
    await workspace.sh(tile('days', refreshes({ database: true }), leaves));
    expect(await hasRun('days')).toMatchObject({ ok: true, message: '' });
    expect(await sql("select count(*) from pg_stat_activity where usename = 'script'; select count(*) from days")).toBe('0\n1\n');
  });

  test('is made by the builder, and only read by the assistant', async () => {
    expect(await says('assistant', 'bin/board db query "select 1"')).toBe('board: This workspace has no database yet, so there is nothing to read in it.\nexit 3\n');
    expect((await database()).present).toBe(false);
    expect(await says('builder', 'bin/board db create')).toBe("The workspace's database is made and runs. bin/board db says how to reach it.\nexit 0\n");
    expect(await says('builder', 'bin/board db query "create table plans (what text)"')).toMatch(/exit 0\n$/);
    expect(await says('assistant', 'bin/board db query "select count(*) from plans"')).toMatch(/ 0\n.*exit 0\n$/s);
    expect(await says('assistant', 'bin/board db query "insert into plans values (1)"')).toMatch(/permission denied for table plans.*exit 1\n$/s);
  });

  test('lets the assistant write a table that the person allowed, and no other by its name', async () => {
    const open = async () => (await page.get('/api/db/assistant-grants')).grants[0];
    const writes = (statement: string) => says('assistant', `psql -Xqc "${statement}"`);
    const refused = expect.stringContaining('permission denied for table plans');
    expect(await says('builder', 'bin/board db assistant-may plans insert')).toContain('there is no database yet in this workspace');
    await says('builder', 'bin/board db create');
    await sql('create table plans (id int primary key, what text)');
    expect(await says('builder', 'bin/board db assistant-may plans insert update')).toContain('Nothing is open until they allow it');
    const asked = await open();
    expect(asked).toMatchObject({ table: 'plans', privileges: [], wants: ['insert', 'update'], held: null, facts: { kind: 'table', columns: [{ name: 'id', type: 'integer' }, { name: 'what', type: 'text' }] } });
    expect(await writes("insert into plans values (1, 'run')")).toEqual(refused);

    const allowed = await does('POST', '/api/db/assistant-grants/plans/approve', { privileges: asked.wants, oid: asked.wantsOid, digest: asked.wantsDigest });
    expect(allowed).toMatchObject({ synced: true, grant: { table: 'plans', privileges: ['insert', 'update'], held: true } });
    expect(await writes("insert into plans values (1, 'run')")).toBe('exit 0\n');
    expect(await writes('delete from plans')).toEqual(refused);

    // It is open again after a start, which knows it from the server alone.
    await workspace.stop();
    await workspace.start();
    await waitFor(async () => (await workspace.logged('assistant-tables.applied')).some((line) => line.includes('held=1')), 20_000);
    expect(await writes("update plans set what = 'walk'")).toBe('exit 0\n');

    await says('builder', 'psql -Xqc "drop table plans; create table plans (id int primary key, what text)"');
    // The person is asked anew, for the table that has the name now.
    const again = await waitFor(async () => [await open()].find(({ wantsOid }) => wantsOid && wantsOid !== asked.wantsOid));
    expect(again).toMatchObject({ privileges: [], wants: ['insert', 'update'], held: null });
    expect(await writes("insert into plans values (1, 'run')")).toEqual(refused);
    expect(await does('DELETE', '/api/db/assistant-grants/plans')).toMatchObject({ ok: true, synced: true });
  });

  test('ends the workspace with it, which starts again', async () => {
    await says('builder', 'bin/board db create');
    await workspace.asRoot('pkill -KILL -o -x postgres');
    expect(await workspace.ended).not.toBe(0);
    expect(workspace.logged('db.server-ended')).toHaveLength(1);
    await workspace.start();
    // The workspace is connected before its database answers, which first reads again what the killed one left.
    expect(await waitFor(() => sql('select 1').catch(() => false as const))).toBe('1\n');
  });

  test('is there for a tile that connects a service', async () => {
    const connects = `psql -Xqc 'create table service (since date)' && echo '{"step":"done","ok":true}'`;
    await workspace.sh(tile('service', { connect: { command: './run.sh', title: 'Connect', database: true } }, connects));
    await waitFor(async () => 'service' in (await page.get('/api/board?view=draft')).widgets);
    const { connect } = await does('POST', '/api/widgets/service/connect');
    expect(await page.hears('connect', (told) => told.connect === connect && told.step === 'done')).toMatchObject({ ok: true });
    expect((await database()).tables).toMatchObject([{ name: 'service' }]);
  });
});

describe('the room of a workspace', () => {
  beforeEach(async () => {
    ({ world, workspace, page, chat } = await atHome('claude'));
    await workspace.stop();
    workspace.settings.BOARD_ALLOWANCE = '4m';
    await workspace.start();
  });
  afterEach(async () => {
    await closeWorkspaces();
    await closeWorlds();
  });

  const hands = async (name: string) => {
    const headers = { 'x-upload-name': name, 'content-type': 'text/csv' };
    const { status, body, text } = await world.api('POST', '/api/chat/uploads', { as: 'alice', raw: Buffer.from('km;12\n'), headers });
    expect(status, text).toBe(201);
    return (await chat.says('Look at this', 'builder', { attachments: [body.id] })).answer();
  };

  test('is measured, and what would write more does not start when it is full', async () => {
    const limit = 4 * 1024 ** 2;
    expect(await waitFor(async () => [await room()].find((room) => room?.limit === limit))).toMatchObject({ database: 0, databasePresent: false, over: false });
    const told = `echo "$BOARD_FILES $BOARD_OVER_ALLOWANCE $BOARD_USAGE"`;
    await workspace.sh(tile('writer', refreshes({ files: true }), tells('writer', told)) + tile('reader', refreshes(), tells('reader', told)));
    await Promise.all([hasRun('writer'), hasRun('reader')]);
    const usage = JSON.parse(/\{.*/.exec(await data('writer'))![0]);
    expect([await data('writer'), usage]).toEqual([expect.stringMatching(/^\/files {2}\{/), { files: expect.any(Number), database: 0, databasePresent: false, limit, over: false }]);

    await workspace.sh('head -c 5000000 /dev/urandom > /files/big');
    // It is looked at once something came in.
    await hands('one.csv');
    const full = await waitFor(async () => [await room()].find(({ over }) => over));
    expect(full.files).toBeGreaterThan(5_000_000);
    const why = 'Your space is full: files 4.8 MB and database 0 B are together more than 4.0 MB.';
    expect(await page.asks('POST', '/api/workspace/refresh/writer')).toMatchObject({ ok: false, message: expect.stringContaining(why), messageSaid: { code: 'refresh.not_started' } });
    expect(await waitFor(async () => [await status('writer')].find((now) => now?.ok === false))).toMatchObject({ ok: false, message: expect.stringContaining(why) });
    expect(await page.asks('POST', '/api/workspace/refresh/reader')).toMatchObject({ ok: true });
    expect(await data('reader')).toMatch(/^\/files 1 \{/);
    expect(await says('builder', 'bin/board files')).toMatch(/^File space \/files: 4\.8 MB \(measured .*Database: no database yet.*The workspace is OVER its allowance.*exit 1\n$/s);

    await workspace.sh('rm /files/big');
    await workspace.stop();
    await workspace.start();
    await waitFor(async () => !(await room()).over);
    expect(await page.asks('POST', '/api/workspace/refresh/writer')).toMatchObject({ ok: true });
    await waitFor(async () => (await status('writer')).ok);
  });

  test('is taken to be full while somebody hides what is in it', async () => {
    await workspace.sh('mkdir -m 0700 /files/mine');
    await hands('one.csv');
    await waitFor(async () => (await room()).over);
    expect(await says('assistant', 'bin/board files')).toMatch(/cannot look into everything in \/files: 1 folder\(s\) closed to the group files, such as \/files\/mine.*exit 1\n$/s);
  });
});
