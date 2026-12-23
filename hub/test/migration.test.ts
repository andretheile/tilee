// hub.sqlite across starts of the hub: a new database is made at this hub's schema version with
// the schema kept in fixtures/hub-schema.sql, a database older than this hub reads or newer than
// this hub is refused and left as it was, a step is taken once and whole, opening again changes
// nothing, and a run that was going and one that was waiting when the hub stopped go on after it
// starts again.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { migrate, openHubDb } from '../src/accounts.ts';
import { runAdmin } from '../src/admin-commands.ts';
import { createHub, type Hub } from '../src/hub.ts';
import { LOWEST_SCHEMA_VERSION, MIGRATIONS, SCHEMA_VERSION } from '../src/schema.ts';
import type { PostMessageResponse } from '../src/shared/types.ts';
import { readEvents, removeTempDirs, serverConfig, tempDir, waitFor } from './helpers.ts';
import { BASE, createWorld, REPORT, type World } from './world.ts';

let hub: Hub | null = null;
const worlds: World[] = [];
afterEach(async () => {
  await hub?.close();
  hub = null;
  for (const world of worlds.splice(0)) await world.close();
});
afterAll(removeTempDirs);

function rows<T>(dataDir: string, sql: string): T[] {
  const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'), { readOnly: true });
  try {
    return db.prepare(sql).all() as T[];
  } finally {
    db.close();
  }
}

function snapshotOf(dataDir: string): string {
  const tables = rows<{ name: string }>(dataDir, "SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").map((t) => t.name);
  return JSON.stringify([rows(dataDir, 'PRAGMA user_version'), rows(dataDir, 'SELECT type, name, sql FROM sqlite_schema ORDER BY name'), tables.map((name) => [name, rows(dataDir, `SELECT * FROM "${name}"`)])]);
}

describe('the schema version', () => {
  /** A database file at `version`, with one table and one row in it. */
  async function databaseAt(version: number): Promise<string> {
    const dataDir = await tempDir('hub-version-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT; INSERT INTO users VALUES ('alice', 'Alice'); PRAGMA user_version = ${version};`);
    db.close();
    return dataDir;
  }
  const contentOf = (dataDir: string) => ({
    version: rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version,
    objects: rows(dataDir, 'SELECT type, name, sql FROM sqlite_schema ORDER BY name'),
    users: rows(dataDir, 'SELECT * FROM users'),
  });

  const olderMessage = (version: number) =>
    `hub.sqlite has schema version ${version}, older than this hub reads (47 and later); nothing in it was changed. No version of Tilee reads it: move it out of the data folder, and the hub starts with a new one`;

  it('a database older than this hub reads (versions 1 to 46) is refused, saying what it found, what it reads and what to do, and stays as it was', async () => {
    expect(LOWEST_SCHEMA_VERSION).toBe(47);
    for (const version of [1, 41, LOWEST_SCHEMA_VERSION - 1]) {
      const dataDir = await databaseAt(version);
      const before = contentOf(dataDir);
      const message = olderMessage(version);
      expect(() => openHubDb(dataDir)).toThrow(message);
      expect(() => createHub(serverConfig(dataDir), { routineTickMs: 0 })).toThrow(message);
      const errors: string[] = [];
      expect(runAdmin(['users'], serverConfig(dataDir), { out: () => {}, err: (line) => errors.push(line) })).toBe(1);
      expect(errors).toEqual([`Cannot open the account database in ${dataDir}: ${message}`]);
      expect(contentOf(dataDir)).toEqual(before);
    }
  });

  it('a database at version 0 with tables in it is refused the same way, and stays as it was', async () => {
    const dataDir = await databaseAt(0);
    const before = contentOf(dataDir);
    expect(() => openHubDb(dataDir)).toThrow(olderMessage(0));
    expect(contentOf(dataDir)).toEqual(before);
  });

  it('a database from newer code is refused, and stays as it was', async () => {
    const dataDir = await databaseAt(SCHEMA_VERSION + 1);
    const before = contentOf(dataDir);
    expect(() => openHubDb(dataDir)).toThrow(`hub.sqlite has schema version ${SCHEMA_VERSION + 1}, newer than this hub (${SCHEMA_VERSION}); update the hub`);
    expect(contentOf(dataDir)).toEqual(before);
  });

  it('no step is empty: a database that ran an empty step as its number would never run the real one', () => {
    for (const [i, step] of MIGRATIONS.entries()) expect(step.trim().length, `step ${LOWEST_SCHEMA_VERSION + i + 1}`).toBeGreaterThan(0);
    expect(SCHEMA_VERSION).toBe(LOWEST_SCHEMA_VERSION + MIGRATIONS.length);
  });

  it('a new database has exactly the schema kept in fixtures/hub-schema.sql: a change to SCHEMA without a step fails here', async () => {
    const dataDir = await tempDir('hub-version-kept-');
    openHubDb(dataDir).close();
    const version = rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version;
    const objects = rows<{ type: string; name: string; tbl_name: string; sql: string | null }>(dataDir, 'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name');
    const text = [`-- user_version ${version}\n`, ...objects.map((o) => `-- ${o.type} ${o.name} on ${o.tbl_name}\n${o.sql === null ? '' : `${o.sql};\n`}`)].join('\n');
    await expect(text).toMatchFileSnapshot('./fixtures/hub-schema.sql');
  });

  it('a step is taken once, in order, with its version, and a step that fails leaves the database as it was', async () => {
    const steps = ['ALTER TABLE users ADD COLUMN made_up_one TEXT;', "UPDATE users SET made_up_one = 'two';"];
    // Made at the folded schema, before this hub's own steps, so that the made-up ones are the steps after it.
    const dataDir = await tempDir('hub-version-steps-');
    let db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    migrate(db, []);
    db.prepare("INSERT INTO users (id, name, password, created_at) VALUES ('alice', 'Alice Example', 'x', '2026-12-01T00:00:00Z')").run();
    migrate(db, steps);
    migrate(db, steps);
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: LOWEST_SCHEMA_VERSION + 2 });
    expect(db.prepare('SELECT id, made_up_one FROM users').all().map((r) => ({ ...r }))).toEqual([{ id: 'alice', made_up_one: 'two' }]);
    expect(() => migrate(db, steps.slice(0, 1))).toThrow(`hub.sqlite has schema version ${LOWEST_SCHEMA_VERSION + 2}, newer than this hub (${LOWEST_SCHEMA_VERSION + 1}); update the hub`);
    db.close();

    const failing = await tempDir('hub-version-failing-');
    db = new DatabaseSync(path.join(failing, 'hub.sqlite'));
    migrate(db, []);
    db.close();
    const before = snapshotOf(failing);
    db = new DatabaseSync(path.join(failing, 'hub.sqlite'));
    expect(() => migrate(db, [steps[0]!, 'ALTER TABLE no_such_table ADD COLUMN x TEXT;'])).toThrow(/no_such_table/);
    db.close();
    expect(snapshotOf(failing)).toBe(before);
  });

  it('a new folder, and an empty database file, are made at this hub\'s version, 76', async () => {
    expect(SCHEMA_VERSION).toBe(76);
    const fresh = await tempDir('hub-version-new-');
    openHubDb(fresh).close();
    const empty = await tempDir('hub-version-empty-');
    fs.writeFileSync(path.join(empty, 'hub.sqlite'), '');
    openHubDb(empty).close();
    for (const dataDir of [fresh, empty]) {
      expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
      expect(rows(dataDir, 'SELECT * FROM telegram_offset')).toEqual([{ id: 1, next: 0, topics: 0 }]);
    }
    expect(rows(empty, "SELECT type, name, sql FROM sqlite_schema ORDER BY name")).toEqual(rows(fresh, "SELECT type, name, sql FROM sqlite_schema ORDER BY name"));
  });

  it('opening a database with accounts in it again, by the hub and by the admin CLI\'s path, changes nothing', async () => {
    const dataDir = await tempDir('hub-version-again-');
    hub = createHub(serverConfig(dataDir), { routineTickMs: 0 });
    const accounts = hub.context.server!.accounts;
    expect(accounts.acceptInvite(accounts.createInvite(null), { id: 'alice', name: 'Alice Example', password: 'a made-up password' }).ok).toBe(true);
    accounts.createSession('alice');
    accounts.createWorkspaceToken('alice');
    await hub.close();
    hub = null;
    const after = snapshotOf(dataDir);
    hub = createHub(serverConfig(dataDir), { routineTickMs: 0 });
    await hub.close();
    hub = null;
    const db = openHubDb(dataDir);
    migrate(db);
    db.close();
    expect(snapshotOf(dataDir)).toBe(after);
  });
});

describe('a project is a repository or packages from PyPI', () => {
  it('a project or a request is one kind or the other, never with the other\'s columns or without its own', async () => {
    const dataDir = await tempDir('hub-step-42-check-');
    const db = openHubDb(dataDir);
    try {
      db.prepare("INSERT INTO users (id, name, password, created_at) VALUES ('alice', 'Alice Example', 'x', '2026-12-01T00:00:00Z')").run();
      const project = (source: string, url: string | null, commit: string | null, lock: string | null) =>
        db
          .prepare("INSERT INTO workspace_projects (user_id, name, source, url, commit_id, package, lock, lock_sha256, hosts, purpose, agreed_at) VALUES ('alice', ?, ?, ?, ?, ?, ?, ?, '[]', 'x', 1)")
          .run(`p${Math.random().toString(36).slice(2, 8)}`, source, url, commit, lock ? 'tool' : null, lock, lock ? 'a'.repeat(64) : null);
      expect(() => project('repository', 'https://githost.test/a/b', '1'.repeat(40), null)).not.toThrow();
      expect(() => project('packages', null, null, 'tool==1.0 --hash=sha256:' + 'a'.repeat(64))).not.toThrow();
      expect(() => project('packages', 'https://githost.test/a/b', null, 'tool==1.0')).toThrow(/CHECK/);
      expect(() => project('repository', 'https://githost.test/a/b', '1'.repeat(40), 'tool==1.0')).toThrow(/CHECK/);
      expect(() => project('repository', null, '1'.repeat(40), null)).toThrow(/CHECK/);
      expect(() => project('other', null, null, null)).toThrow(/CHECK/);
      const request = (source: string, commit: string | null, lock: string | null) =>
        db
          .prepare("INSERT INTO project_requests (id, user_id, kind, name, source, commit_id, lock_sha256, body, status, requested_at) VALUES (?, 'alice', 'add', 'x', ?, ?, ?, '{}', 'pending', 1)")
          .run(Math.random().toString(36), source, commit, lock);
      expect(() => request('repository', '1'.repeat(40), null)).not.toThrow();
      expect(() => request('packages', null, 'a'.repeat(64))).not.toThrow();
      expect(() => request('packages', '1'.repeat(40), 'a'.repeat(64))).toThrow(/CHECK/);
      expect(() => request('repository', null, null)).toThrow(/CHECK/);
    } finally {
      db.close();
    }
  });
});

describe('step 48: tile chats', () => {
  it('a database at 47 with a paired chat and a row waiting to go out comes to 48: no tile chat, nothing waiting to be closed, the row of no tile chat and no topic, topics off; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-48-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, []);
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 47 });
    db.prepare("INSERT INTO users (id, name, password, created_at) VALUES ('alice', 'Alice Example', 'x', '2026-12-01T00:00:00Z')").run();
    db.prepare("INSERT INTO channel_links (user_id, channel, chat_id, assistant, since) VALUES ('alice', 'telegram', '9001', 1, '2026-12-01T00:00:00Z')").run();
    db.prepare("INSERT INTO telegram_outbox (user_id, chat_id, body, queued_at, due_at) VALUES ('alice', '9001', 'Hello', 1, 1)").run();
    db.prepare("INSERT INTO chat_messages (id, user_id, role, text, at, conversation) VALUES ('m1', 'alice', 'user', 'hi', '2026-12-01T00:00:00Z', 'assistant')").run();
    db.close();
    openHubDb(dataDir).close();
    expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
    expect(rows(dataDir, 'SELECT * FROM tile_chats')).toEqual([]);
    expect(rows(dataDir, 'SELECT * FROM telegram_topic_ends')).toEqual([]);
    expect(rows(dataDir, 'SELECT user_id, chat_id, body, tile, thread_id FROM telegram_outbox')).toEqual([{ user_id: 'alice', chat_id: '9001', body: 'Hello', tile: null, thread_id: null }]);
    expect(rows(dataDir, 'SELECT next, topics FROM telegram_offset')).toEqual([{ next: 0, topics: 0 }]);
    expect(rows(dataDir, 'SELECT id, conversation FROM chat_messages')).toEqual([{ id: 'm1', conversation: 'assistant' }]);
    const fresh = await tempDir('hub-step-48-new-');
    openHubDb(fresh).close();
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step 49: Grok Build takes the place of Cursor', () => {
  it('a database at 48 with Cursor chosen, configured, checked and running comes to 49 without it, and the account is told once', async () => {
    const dataDir = await tempDir('hub-step-49-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, 1));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 48 });
    for (const id of ['alice', 'bob']) db.prepare("INSERT INTO users (id, name, password, created_at) VALUES (?, ?, 'x', '2026-12-01T00:00:00Z')").run(id, `${id} Example`);
    const entry = { installed: true, version: '1.0.0', signedIn: true, method: 'subscription', expiresAt: null, detail: '', internetLevels: ['open'], separationRev: 1, models: [] };
    const setting = { builder: { model: 'some-model', effort: null }, assistant: { model: null, effort: null }, routine: { model: null, effort: null } };
    db.prepare('INSERT INTO agent_state (user_id, report, reported_at, active, models, internet, chosen_by) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'alice', JSON.stringify({ claude: entry, cursor: entry }), '2026-12-01T00:00:00Z', 'cursor', JSON.stringify({ claude: setting, cursor: setting }), '{"assistant":"open"}', 'user',
    );
    // Bob answers with Claude Code and has Cursor only in his report.
    db.prepare('INSERT INTO agent_state (user_id, report, reported_at, active, models, internet, chosen_by) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'bob', JSON.stringify({ claude: entry, cursor: entry }), '2026-12-01T00:00:00Z', 'claude', null, null, 'auto',
    );
    for (const agent of ['claude', 'cursor']) {
      db.prepare("INSERT INTO agent_access (user_id, agent, stay, paused) VALUES ('alice', ?, '24', 1)").run(agent);
      db.prepare("INSERT INTO agent_checks (user_id, agent, commands, tools, network, checked_at, steps) VALUES ('alice', ?, 'confirmed', 'confirmed', 'open', '2026-12-01T00:00:00Z', '[]')").run(agent);
    }
    db.prepare("INSERT INTO onboarding (user_id, state, agent, created_at) VALUES ('alice', 'done', 'cursor', '2026-12-01T00:00:00Z')").run();
    db.prepare("INSERT INTO onboarding (user_id, state, agent, created_at) VALUES ('bob', 'done', 'claude', '2026-12-01T00:00:00Z')").run();
    const run = db.prepare("INSERT INTO chat_runs (id, user_id, status, agent, message_id, session, new_conversation, created_at, conversation) VALUES (?, 'alice', ?, ?, 'm1', 'cv_1', 0, '2026-12-01T00:00:00Z', 'assistant')");
    run.run('run_done', 'done', 'cursor');
    run.run('run_waiting', 'queued', 'cursor');
    run.run('run_going', 'running', 'cursor');
    run.run('run_other', 'queued', 'claude');
    db.close();

    openHubDb(dataDir).close();
    expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
    const state = rows<{ user_id: string; report: string; active: string | null; models: string | null; internet: string | null; chosen_by: string | null }>(dataDir, 'SELECT * FROM agent_state ORDER BY user_id');
    expect(state.map((r) => [r.user_id, r.active, r.chosen_by, r.internet])).toEqual([['alice', null, null, '{"assistant":"open"}'], ['bob', 'claude', 'auto', null]]);
    expect(state.map((r) => Object.keys(JSON.parse(r.report)))).toEqual([['claude'], ['claude']]);
    expect(JSON.parse(state[0]!.models!)).toEqual({ claude: setting });
    expect(state[1]!.models).toBeNull();
    expect(rows(dataDir, 'SELECT agent FROM agent_access')).toEqual([{ agent: 'claude' }]);
    expect(rows(dataDir, 'SELECT agent FROM agent_checks')).toEqual([{ agent: 'claude' }]);
    expect(rows(dataDir, 'SELECT user_id, agent FROM onboarding ORDER BY user_id')).toEqual([{ user_id: 'alice', agent: null }, { user_id: 'bob', agent: 'claude' }]);
    const runs = rows<{ id: string; status: string; error_kind: string | null; error_said: string | null }>(dataDir, 'SELECT id, status, error_kind, error_said FROM chat_runs ORDER BY id');
    expect(runs.map((r) => [r.id, r.status, r.error_kind])).toEqual([['run_done', 'done', null], ['run_going', 'failed', 'unavailable'], ['run_other', 'queued', null], ['run_waiting', 'failed', 'unavailable']]);
    expect(JSON.parse(runs[1]!.error_said!)).toEqual({ code: 'chat.agent_not_offered', values: { agent: 'Cursor' } });
    // One notice, to the account whose chat Cursor answered, in its assistant's conversation.
    const notices = rows<{ id: string; user_id: string; conversation: string; role: string; notice: string; text: string; said: string }>(dataDir, 'SELECT id, user_id, conversation, role, notice, text, said FROM chat_messages');
    expect(notices).toEqual([
      {
        id: expect.stringMatching(/^msg_[0-9a-f]{24}$/),
        user_id: 'alice',
        conversation: 'assistant',
        role: 'notice',
        notice: 'agent',
        text: 'Grok Build takes the place of Cursor here: sign in to it in Settings, Agent sign-in, to choose it.',
        said: JSON.stringify({ text: { code: 'chat.agent_gone', values: { agent: 'Cursor', next: 'Grok Build' } } }),
      },
    ]);
    // Opened again, nothing more is said.
    openHubDb(dataDir).close();
    expect(rows(dataDir, 'SELECT id FROM chat_messages')).toHaveLength(1);

    // The page reads the notice in its language, and Alice has no agent chosen.
    hub = createHub(serverConfig(dataDir), { routineTickMs: 0 });
    const cookie = `board_session=${hub.context.server!.accounts.createSession('alice')}`;
    const get = async (path: string) => (await hub!.shellApp.request(`${BASE}${path}`, { headers: { cookie } })).json() as Promise<any>;
    const chat = await get('/api/chat?conversation=assistant');
    expect(chat.messages).toEqual([expect.objectContaining({ role: 'notice', notice: 'agent', textSaid: { code: 'chat.agent_gone', values: { agent: 'Cursor', next: 'Grok Build' } } })]);
    expect((await get('/api/agents')).active).toBeNull();
  });
});

describe('a run going and one waiting when the hub stops', () => {
  it('go on when it starts again: the runner ends the first with its token, and the waiting one starts next in the same agent session', async () => {
    const first = await createWorld({ triggerTimeoutMs: 60_000, routineTickMs: 0 });
    worlds.push(first);
    first.addUser('alice');
    expect((await first.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
    expect((await first.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
    const token = first.tokenFor('alice');
    const runner = await first.runner('alice');
    const send = (world: World, text: string) =>
      world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text, conversation: 'builder' } });
    const going = (await send(first, 'Move the todo list to the top')).body.run;
    const started = await runner.waitFor((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run');
    const session = (started.data as { conversation: string }).conversation;
    const waiting = (await send(first, 'And add a clock')).body.run;
    expect([going.status, waiting.status]).toEqual(['running', 'queued']);
    worlds.splice(0);
    await first.close();

    const second = await createWorld({ dataDir: first.dataDir, triggerTimeoutMs: 60_000, routineTickMs: 0 });
    worlds.push(second);
    second.session('alice');
    const chat = (await second.api('GET', '/api/chat?conversation=builder', { as: 'alice' })).body;
    expect(chat.run).toMatchObject({ id: going.id, status: 'running' });
    expect(chat.queued).toBe(1);
    const controller = new AbortController();
    const again = await readEvents(
      await second.hub.shellApp.request(`${BASE}/api/workspace/triggers`, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal }),
      controller,
    );
    const end = await second.request('POST', `/api/workspace/runs/${going.id}/events`, {
      headers: { authorization: `Bearer ${token}` },
      body: { events: [{ type: 'end', ok: true, text: 'Moved it.', error: null, commit: null }] },
    });
    expect(end.status).toBe(200);
    const next = await again.waitFor((e) => e.event === 'trigger' && (e.data as { type: string }).type === 'agent-run');
    expect(next.data).toMatchObject({
      run: waiting.id,
      prompt: 'And add a clock',
      conversation: session,
      newConversation: false,
      mode: 'builder',
      origin: 'chat',
      runToken: expect.stringMatching(/^br_[A-Za-z0-9_-]{43}$/),
    });
    again.close();
    await waitFor(() => (second.hub.context.server!.triggers.isOnline('alice') ? undefined : true));
  });
});

describe('step 50: connectors', () => {
  it('a database at 49 with an account comes to 50 with no connectors, no tile files and no yes; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-50-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, 2));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 49 });
    db.prepare("INSERT INTO users (id, name, password, created_at) VALUES ('alice', 'Alice Example', 'x', '2026-12-01T00:00:00Z')").run();
    db.close();
    openHubDb(dataDir).close();
    expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
    for (const table of ['connectors', 'tile_runs', 'tile_run_approvals', 'connector_secret_reports']) expect(rows(dataDir, `SELECT * FROM ${table}`)).toEqual([]);
    const fresh = await tempDir('hub-step-50-new-');
    openHubDb(fresh).close();
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step 51: a job\'s result put away', () => {
  it('a database at 50 with an ended job comes to 51 with the job as it was and its result not put away; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-51-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, 3));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 50 });
    db.prepare("INSERT INTO users (id, name, password, created_at) VALUES ('alice', 'Alice Example', 'x', '2026-12-01T00:00:00Z')").run();
    db.prepare(
      "INSERT INTO jobs (id, user_id, widget, job, state, message, started_at, ended_at, limit_ms) VALUES ('00000000-0000-4000-8000-000000000001', 'alice', 'runs', 'sync', 'done', 'Imported 3 runs.', '2026-12-12T10:00:00.000Z', '2026-12-12T10:05:00.000Z', 1800000)",
    ).run();
    db.close();
    openHubDb(dataDir).close();
    expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
    expect(rows(dataDir, 'SELECT id, state, message, ended_at, put_away_at FROM jobs').map((r) => ({ ...(r as object) }))).toEqual([
      { id: '00000000-0000-4000-8000-000000000001', state: 'done', message: 'Imported 3 runs.', ended_at: '2026-12-12T10:05:00.000Z', put_away_at: null },
    ]);
    const fresh = await tempDir('hub-step-51-new-');
    openHubDb(fresh).close();
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step 52: sign-in through an identity provider', () => {
  it('a database at 51 with an account comes to 52 with no identity, takes one per provider and issuer, and loses it with the account; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-52-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, 4));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 51 });
    db.prepare("INSERT INTO users (id, name, password, created_at) VALUES ('alice', 'Alice Example', 'x', '2026-12-01T00:00:00Z')").run();
    db.close();
    openHubDb(dataDir).close();
    expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
    expect(rows(dataDir, 'SELECT * FROM account_identities')).toEqual([]);
    const after = openHubDb(dataDir);
    const insert = after.prepare("INSERT INTO account_identities (id, user_id, provider, issuer, subject, created_at) VALUES (?, 'alice', ?, ?, ?, '2026-12-13T00:00:00Z')");
    insert.run('oi_aaaaaaaaaaaaaaaa', 'example', 'https://id.example.org', 'subject-1');
    // One per account and provider, one account per issuer and subject.
    expect(() => insert.run('oi_bbbbbbbbbbbbbbbb', 'example', 'https://id.example.org', 'subject-2')).toThrow(/UNIQUE/);
    expect(() => insert.run('oi_cccccccccccccccc', 'other', 'https://id.example.org', 'subject-1')).toThrow(/UNIQUE/);
    after.prepare("DELETE FROM users WHERE id = 'alice'").run();
    expect(after.prepare('SELECT COUNT(*) AS n FROM account_identities').get()).toEqual({ n: 0 });
    after.close();
    const fresh = await tempDir('hub-step-52-new-');
    openHubDb(fresh).close();
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step 53: the mailbox a person connected', () => {
  it('a database at 52 with an account comes to 53 with no mailbox, keeps one per account, and loses it with the account; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-53-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, 5));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 52 });
    db.prepare("INSERT INTO users (id, name, password, created_at) VALUES ('alice', 'Alice Example', 'x', '2026-12-01T00:00:00Z')").run();
    db.close();
    openHubDb(dataDir).close();
    expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
    expect(rows(dataDir, 'SELECT * FROM mailboxes')).toEqual([]);
    const after = openHubDb(dataDir);
    const insert = after.prepare("INSERT INTO mailboxes (user_id, server, set_at) VALUES ('alice', ?, '2026-12-13T00:00:00Z')");
    insert.run('imap.example.org');
    expect(() => insert.run('imap.example.net')).toThrow(/UNIQUE|PRIMARY/);
    expect(after.prepare('SELECT user_id, server, refused_at FROM mailboxes').all().map((r) => ({ ...r }))).toEqual([{ user_id: 'alice', server: 'imap.example.org', refused_at: null }]);
    after.prepare("DELETE FROM users WHERE id = 'alice'").run();
    expect(after.prepare('SELECT COUNT(*) AS n FROM mailboxes').get()).toEqual({ n: 0 });
    after.close();
    const fresh = await tempDir('hub-step-53-new-');
    openHubDb(fresh).close();
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step 54: the notices panel', () => {
  it('a database at 53 with a share comes to 54 with its share and no time on it, keeps one row per account and key, and loses them with the account; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-54-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, 6));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 53 });
    for (const id of ['alice', 'bob']) db.prepare("INSERT INTO users (id, name, password, created_at) VALUES (?, ?, 'x', '2026-12-01T00:00:00Z')").run(id, `${id} Example`);
    db.prepare("INSERT INTO lists (id, owner_id, name, created_at) VALUES ('list_aaaaaaaaaaaa', 'alice', 'Family', '2026-12-01T00:00:00Z')").run();
    db.prepare("INSERT INTO audience_lists (owner_id, widget, list_id, access) VALUES ('alice', 'notes', 'list_aaaaaaaaaaaa', 'view')").run();
    db.prepare("INSERT INTO instance_shares (owner_id, widget, access) VALUES ('alice', 'todo', 'edit')").run();
    db.close();
    openHubDb(dataDir).close();
    expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
    // A share from before has no time: it is no news.
    expect(rows(dataDir, 'SELECT widget, access, shared_at FROM audience_lists').map((r) => ({ ...(r as object) }))).toEqual([{ widget: 'notes', access: 'view', shared_at: null }]);
    expect(rows(dataDir, 'SELECT widget, access, shared_at FROM instance_shares').map((r) => ({ ...(r as object) }))).toEqual([{ widget: 'todo', access: 'edit', shared_at: null }]);
    expect(rows(dataDir, 'SELECT * FROM notice_seen')).toEqual([]);
    const after = openHubDb(dataDir);
    const insert = after.prepare("INSERT INTO notice_seen (user_id, key, seen_at) VALUES (?, ?, '2026-12-13T00:00:00Z')");
    insert.run('bob', 'share:alice/notes');
    insert.run('alice', 'share:alice/notes');
    expect(() => insert.run('bob', 'share:alice/notes')).toThrow(/UNIQUE|PRIMARY/);
    after.prepare("DELETE FROM users WHERE id = 'bob'").run();
    expect(after.prepare('SELECT user_id FROM notice_seen').all().map((r) => r.user_id)).toEqual(['alice']);
    after.close();
    const fresh = await tempDir('hub-step-54-new-');
    openHubDb(fresh).close();
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step 55: the boards on the hub get folders', () => {
  it('a database at 54 lists the accounts whose board lives on the hub, no other, and loses the row with the account; a new one lists none', async () => {
    const dataDir = await tempDir('hub-step-55-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, 7));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 54 });
    for (const [id, mode] of [['alice', 'hub'], ['bob', 'own'], ['carol', 'hub']] as const) db.prepare("INSERT INTO users (id, name, password, created_at, workspace_mode) VALUES (?, ?, 'x', '2026-12-01T00:00:00Z', ?)").run(id, `${id} Example`, mode);
    db.close();
    openHubDb(dataDir).close();
    expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
    expect(rows<{ user_id: string }>(dataDir, 'SELECT user_id FROM board_folders_due ORDER BY user_id').map((r) => r.user_id)).toEqual(['alice', 'carol']);
    const after = openHubDb(dataDir);
    after.prepare("DELETE FROM users WHERE id = 'carol'").run();
    expect(after.prepare('SELECT user_id FROM board_folders_due').all().map((r) => r.user_id)).toEqual(['alice']);
    after.close();
    const fresh = await tempDir('hub-step-55-new-');
    openHubDb(fresh).close();
    expect(rows(fresh, 'SELECT * FROM board_folders_due')).toEqual([]);
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step 56: a tile\'s lines on the phone', () => {
  it('a database at 55 with an account gets the table with no switch, keeps one per account and tile, and loses them with the account; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-56-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, 8));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 55 });
    for (const id of ['alice', 'bob']) db.prepare("INSERT INTO users (id, name, password, created_at) VALUES (?, ?, 'x', '2026-12-01T00:00:00Z')").run(id, `${id} Example`);
    db.close();
    openHubDb(dataDir).close();
    expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
    expect(rows(dataDir, 'SELECT * FROM tile_phone')).toEqual([]);
    const after = openHubDb(dataDir);
    const insert = after.prepare("INSERT INTO tile_phone (user_id, widget, since, next_at) VALUES (?, ?, '2026-12-15T10:00:00Z', ?)");
    insert.run('alice', 'sourdough', 1);
    insert.run('bob', '@alice/sourdough', null);
    expect(() => insert.run('alice', 'sourdough', 2)).toThrow(/UNIQUE|PRIMARY/);
    expect(after.prepare("SELECT seen, day, sent, held FROM tile_phone WHERE user_id = 'alice'").get()).toEqual({ seen: '[]', day: '', sent: 0, held: null });
    // The look for what is due uses its index.
    expect(JSON.stringify(after.prepare('EXPLAIN QUERY PLAN SELECT * FROM tile_phone WHERE next_at IS NOT NULL AND next_at <= 5 ORDER BY next_at').all())).toContain('tile_phone_due');
    after.prepare("DELETE FROM users WHERE id = 'bob'").run();
    expect(after.prepare('SELECT user_id FROM tile_phone').all().map((r) => r.user_id)).toEqual(['alice']);
    after.close();
    const fresh = await tempDir('hub-step-56-new-');
    openHubDb(fresh).close();
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step: a daily routine has a list of times', () => {
  it('a daily routine\'s one time becomes a list of that time, in its schedule and in what was allowed; every other value stays', async () => {
    // Found by what it does, so that it holds wherever the step stands among the others.
    const step = MIGRATIONS.findIndex((sql) => sql.includes("'$.times'"));
    expect(step).toBeGreaterThan(0);
    const dataDir = await tempDir('hub-step-times-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, step));
    db.prepare("INSERT INTO users (id, name, password, created_at) VALUES ('alice', 'Alice Example', 'x', '2026-12-01T00:00:00Z')").run();
    const insert = db.prepare(
      "INSERT INTO routines (id, user_id, title, prompt, schedule, enabled, quiet, created_at, allowed) VALUES (?, 'alice', 'T', 'p', ?, 1, 1, '2026-12-01T00:00:00Z', ?)",
    );
    const allowed = (schedule: unknown) => JSON.stringify({ title: 'T', prompt: 'p', schedule, quiet: true, widget: null, internet: null });
    insert.run('r_daily', JSON.stringify({ kind: 'daily', time: '07:00' }), allowed({ kind: 'daily', time: '06:30' }));
    insert.run('r_days', JSON.stringify({ kind: 'daily', time: '19:15', days: ['mon', 'fri'] }), allowed({ kind: 'daily', time: '19:15', days: ['mon', 'fri'] }));
    insert.run('r_every', JSON.stringify({ kind: 'every', minutes: 60 }), allowed({ kind: 'every', minutes: 60 }));
    insert.run('r_none', JSON.stringify({ kind: 'daily', time: '08:00' }), null);
    insert.run('r_broken', 'not json', 'not json either');
    db.close();
    openHubDb(dataDir).close();
    const after = rows<{ id: string; schedule: string; allowed: string | null }>(dataDir, 'SELECT id, schedule, allowed FROM routines ORDER BY id');
    const parsed = (text: string | null) => {
      try {
        return text === null ? null : (JSON.parse(text) as unknown);
      } catch {
        return text;
      }
    };
    expect(after.map((r) => ({ id: r.id, schedule: parsed(r.schedule), allowed: parsed(r.allowed) }))).toEqual([
      { id: 'r_broken', schedule: 'not json', allowed: 'not json either' },
      { id: 'r_daily', schedule: { kind: 'daily', times: ['07:00'] }, allowed: { title: 'T', prompt: 'p', schedule: { kind: 'daily', times: ['06:30'] }, quiet: true, widget: null, internet: null } },
      { id: 'r_days', schedule: { kind: 'daily', times: ['19:15'], days: ['mon', 'fri'] }, allowed: { title: 'T', prompt: 'p', schedule: { kind: 'daily', times: ['19:15'], days: ['mon', 'fri'] }, quiet: true, widget: null, internet: null } },
      { id: 'r_every', schedule: { kind: 'every', minutes: 60 }, allowed: { title: 'T', prompt: 'p', schedule: { kind: 'every', minutes: 60 }, quiet: true, widget: null, internet: null } },
      { id: 'r_none', schedule: { kind: 'daily', times: ['08:00'] }, allowed: null },
    ]);
  });
});

describe('step 58: accounts without the builder', () => {
  it('a database at 57 keeps the builder for every account, gets the one row of settings with new accounts on, and runs that name no sender; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-58-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, 10));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 57 });
    for (const id of ['alice', 'bob']) db.prepare("INSERT INTO users (id, name, password, created_at) VALUES (?, ?, 'x', '2026-12-01T00:00:00Z')").run(id, `${id} Example`);
    db.close();
    openHubDb(dataDir).close();
    expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
    expect(rows(dataDir, 'SELECT id, builder_off_at FROM users ORDER BY id')).toEqual([
      { id: 'alice', builder_off_at: null },
      { id: 'bob', builder_off_at: null },
    ]);
    expect(rows(dataDir, 'SELECT * FROM hub_settings')).toEqual([{ id: 1, new_builder_off: 0 }]);
    expect(rows(dataDir, "SELECT name FROM pragma_table_info('chat_runs') WHERE name = 'sent_by'")).toEqual([{ name: 'sent_by' }]);
    const after = openHubDb(dataDir);
    expect(() => after.prepare('INSERT INTO hub_settings (id) VALUES (2)').run()).toThrow(/CHECK/);
    expect(() => after.prepare('UPDATE hub_settings SET new_builder_off = 2').run()).toThrow(/CHECK/);
    after.close();
    const fresh = await tempDir('hub-step-58-new-');
    openHubDb(fresh).close();
    expect(rows(fresh, 'SELECT * FROM hub_settings')).toEqual([{ id: 1, new_builder_off: 0 }]);
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step 59: sharing with everyone only by a proposal', () => {
  it('a database at 58 keeps the record of downloads\' consents and its proposals, none replaced; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-59-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, 11));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 58 });
    db.prepare("INSERT INTO users (id, name, password, created_at) VALUES ('alice', 'Alice Example', 'x', '2026-12-01T00:00:00Z')").run();
    db.prepare("INSERT INTO gallery_contributions (user_id, entry_id, entry_version, name, idea_version, consent, made_by, made_at, hash) VALUES ('alice', 'le_x', 1, 'tally', 1, '5', 'alice', '2026-12-01T00:00:00Z', 'h')").run();
    db.prepare(
      "INSERT INTO gallery_proposals (id, user_id, handle, entry_id, entry_version, name, idea_version, title, files, hash, consent, made_by, made_at, state) VALUES ('gp_abcdefghijkl', 'alice', 'alice', 'le_x', 1, 'tally', 1, 'Tally', '[]', 'h', '6', 'alice', '2026-12-01T00:00:00Z', 'waiting')",
    ).run();
    db.close();
    openHubDb(dataDir).close();
    expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
    expect(rows(dataDir, 'SELECT user_id, name, consent FROM gallery_contributions')).toEqual([{ user_id: 'alice', name: 'tally', consent: '5' }]);
    expect(rows(dataDir, 'SELECT id, state, replaced_by FROM gallery_proposals')).toEqual([{ id: 'gp_abcdefghijkl', state: 'waiting', replaced_by: null }]);
    const fresh = await tempDir('hub-step-59-new-');
    openHubDb(fresh).close();
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step 60: instructions for the assistant switched off', () => {
  it('a database at 59 with an account comes to 60 with nothing switched off, keeps one row per account and tile, and loses them with the account; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-60-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, 12));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 59 });
    for (const id of ['alice', 'bob']) db.prepare("INSERT INTO users (id, name, password, created_at) VALUES (?, ?, 'x', '2026-12-01T00:00:00Z')").run(id, `${id} Example`);
    db.close();
    openHubDb(dataDir).close();
    expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
    expect(rows(dataDir, 'SELECT * FROM playbook_consents')).toEqual([]);
    const after = openHubDb(dataDir);
    const off = after.prepare("INSERT INTO playbook_consents (user_id, widget, sha256, text, decided_at, pending) VALUES (?, ?, 'a1', '# Steps\n', '2026-12-16T09:00:00Z', ?)");
    off.run('alice', 'steps', 1);
    off.run('bob', 'steps', 0);
    expect(() => off.run('alice', 'steps', 0)).toThrow(/UNIQUE/);
    expect(() => off.run('alice', 'garden', 2)).toThrow(/CHECK/);
    expect(after.prepare("SELECT user_id, widget, pending, rewritten FROM playbook_consents ORDER BY user_id").all()).toEqual([
      { user_id: 'alice', widget: 'steps', pending: 1, rewritten: 0 },
      { user_id: 'bob', widget: 'steps', pending: 0, rewritten: 0 },
    ]);
    after.prepare("DELETE FROM users WHERE id = 'alice'").run();
    expect(after.prepare('SELECT user_id FROM playbook_consents').all()).toEqual([{ user_id: 'bob' }]);
    after.close();
    const fresh = await tempDir('hub-step-60-new-');
    openHubDb(fresh).close();
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step 61: instructions for the assistant that came with a taken tile', () => {
  it('a database at 60 with a playbook switched off comes to 61 with it as it was and no taken one; a row per account and tile, gone with the account; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-61-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, 13));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 60 });
    for (const id of ['alice', 'bob']) db.prepare("INSERT INTO users (id, name, password, created_at) VALUES (?, ?, 'x', '2026-12-01T00:00:00Z')").run(id, `${id} Example`);
    db.prepare("INSERT INTO playbook_consents (user_id, widget, sha256, text, decided_at, pending) VALUES ('alice', 'steps', 'a1', '# Steps\n', '2026-12-16T09:00:00Z', 0)").run();
    db.close();
    openHubDb(dataDir).close();
    expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
    expect(rows(dataDir, 'SELECT user_id, widget, pending FROM playbook_consents')).toEqual([{ user_id: 'alice', widget: 'steps', pending: 0 }]);
    expect(rows(dataDir, 'SELECT * FROM taken_playbooks')).toEqual([]);
    const after = openHubDb(dataDir);
    const taken = after.prepare("INSERT INTO taken_playbooks (user_id, widget, entry, version, sha256, text, agreed_at, stopped) VALUES (?, ?, 'gi_product_plant-round', 2, 'b2', '# Plants\n', ?, ?)");
    taken.run('alice', 'plant-round', '2026-12-16T10:00:00Z', null);
    taken.run('bob', 'plant-round', null, 'dropped');
    expect(() => taken.run('alice', 'plant-round', null, null)).toThrow(/UNIQUE/);
    expect(() => taken.run('alice', 'garden', null, 'gone')).toThrow(/CHECK/);
    expect(after.prepare('SELECT user_id, agreed_at, stopped FROM taken_playbooks ORDER BY user_id').all()).toEqual([
      { user_id: 'alice', agreed_at: '2026-12-16T10:00:00Z', stopped: null },
      { user_id: 'bob', agreed_at: null, stopped: 'dropped' },
    ]);
    after.prepare("DELETE FROM users WHERE id = 'alice'").run();
    expect(after.prepare('SELECT user_id FROM taken_playbooks').all()).toEqual([{ user_id: 'bob' }]);
    after.close();
    const fresh = await tempDir('hub-step-61-new-');
    openHubDb(fresh).close();
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step 62: what a project of packages\' contract declares', () => {
  it('a database at 61 with a project of packages and a repository comes to 62 with both as they were and nothing read of a contract; the columns take a reading; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-62-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, 14));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 61 });
    db.prepare("INSERT INTO users (id, name, password, created_at) VALUES ('alice', 'Alice Example', 'x', '2026-12-01T00:00:00Z')").run();
    db.prepare(
      "INSERT INTO workspace_projects (user_id, name, source, package, lock, lock_sha256, hosts, purpose, agreed_at, state) VALUES ('alice', 'sync', 'packages', 'example-sync', 'example-sync==1.0 --hash=sha256:aa', ?, '[]', 'Syncs', 1, 'ready')",
    ).run('a'.repeat(64));
    db.prepare("INSERT INTO workspace_projects (user_id, name, source, url, commit_id, hosts, purpose, agreed_at, state) VALUES ('alice', 'tool', 'repository', 'https://githost.test/a/b', ?, '[]', 'A tool', 1, 'ready')").run('1'.repeat(40));
    db.close();
    openHubDb(dataDir).close();
    expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
    expect(rows(dataDir, 'SELECT name, state, contract_json, settings_json, commands_offered_json FROM workspace_projects ORDER BY name')).toEqual([
      { name: 'sync', state: 'ready', contract_json: null, settings_json: null, commands_offered_json: null },
      { name: 'tool', state: 'ready', contract_json: null, settings_json: null, commands_offered_json: null },
    ]);
    const after = openHubDb(dataDir);
    after.prepare("UPDATE workspace_projects SET contract_json = '{}', settings_json = '{\"optional\":[]}', commands_offered_json = NULL WHERE name = 'sync'").run();
    expect(after.prepare("SELECT settings_json FROM workspace_projects WHERE name = 'sync'").get()).toEqual({ settings_json: '{"optional":[]}' });
    after.prepare("DELETE FROM users WHERE id = 'alice'").run();
    expect(after.prepare('SELECT name FROM workspace_projects').all()).toEqual([]);
    after.close();
    const fresh = await tempDir('hub-step-62-new-');
    openHubDb(fresh).close();
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step 63: the values of a project\'s settings', () => {
  it('a database at 62 comes to 63 with its projects as they were and no value; the values go with their project and with the account; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-63-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, 15));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 62 });
    for (const id of ['alice', 'bob']) db.prepare("INSERT INTO users (id, name, password, created_at) VALUES (?, ?, 'x', '2026-12-01T00:00:00Z')").run(id, `${id} Example`);
    for (const [user, name] of [['alice', 'sync'], ['alice', 'other'], ['bob', 'sync']]) {
      db.prepare("INSERT INTO workspace_projects (user_id, name, source, package, lock, lock_sha256, hosts, purpose, agreed_at, state) VALUES (?, ?, 'packages', 'example-sync', 'example-sync==1.0 --hash=sha256:aa', ?, '[]', 'Syncs', 1, 'ready')").run(user!, name!, 'a'.repeat(64));
    }
    db.close();
    openHubDb(dataDir).close();
    expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
    expect(rows(dataDir, 'SELECT user_id, name, settings_saved_at FROM workspace_projects ORDER BY user_id, name')).toEqual([
      { user_id: 'alice', name: 'other', settings_saved_at: null },
      { user_id: 'alice', name: 'sync', settings_saved_at: null },
      { user_id: 'bob', name: 'sync', settings_saved_at: null },
    ]);
    expect(rows(dataDir, 'SELECT * FROM project_settings')).toEqual([]);
    const after = openHubDb(dataDir);
    const value = after.prepare("INSERT INTO project_settings (user_id, project, name, value, declared, how, set_at, reset_for) VALUES (?, ?, ?, ?, '{}', ?, '2026-12-16T10:00:00Z', ?)");
    value.run('alice', 'sync', 'SYNC_NAME', 'Kai', 'person', null);
    value.run('alice', 'other', 'SYNC_NAME', 'Mia', 'person', null);
    value.run('bob', 'sync', 'SYNC_NAME', 'Ola', 'person', null);
    value.run('alice', 'sync', 'SYNC_SPORTS', null, 'reset', 'example-sync 2.0');
    // A row says what it is: a value set, or one an update sent back (no value).
    expect(() => value.run('alice', 'sync', 'SYNC_X', null, 'person', null)).toThrow();
    expect(() => value.run('alice', 'sync', 'SYNC_Y', 'x', 'reset', null)).toThrow();
    // Only for a project of the record.
    expect(() => value.run('alice', 'gone', 'SYNC_NAME', 'x', 'person', null)).toThrow();
    const proposal = after.prepare("INSERT INTO project_setting_proposals (id, user_id, project, name, value, by_whom, proposed_at) VALUES (?, 'alice', 'sync', ?, 'Lisbon', ?, '2026-12-16T10:00:00Z')");
    proposal.run('p1', 'SYNC_HOME', 'assistant');
    // At most one waits per setting.
    expect(() => proposal.run('p2', 'SYNC_HOME', 'builder')).toThrow();
    expect(() => proposal.run('p3', 'SYNC_NAME', 'routine')).toThrow();
    after.prepare("INSERT INTO project_settings_versions (user_id, version) VALUES ('alice', 3)").run();
    // The project removed: its values and proposals go with it.
    after.prepare("DELETE FROM workspace_projects WHERE user_id = 'alice' AND name = 'sync'").run();
    expect(after.prepare('SELECT user_id, project, value FROM project_settings ORDER BY user_id').all()).toEqual([
      { user_id: 'alice', project: 'other', value: 'Mia' },
      { user_id: 'bob', project: 'sync', value: 'Ola' },
    ]);
    expect(after.prepare('SELECT * FROM project_setting_proposals').all()).toEqual([]);
    // The account deleted: everything of it goes, nothing of another's.
    after.prepare("DELETE FROM users WHERE id = 'alice'").run();
    expect(after.prepare('SELECT user_id FROM project_settings').all()).toEqual([{ user_id: 'bob' }]);
    expect(after.prepare('SELECT * FROM project_settings_versions').all()).toEqual([]);
    after.close();
    const fresh = await tempDir('hub-step-63-new-');
    openHubDb(fresh).close();
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step 64: the routine that arranges the board', () => {
  it('a database at 63 with routines comes to 64 with none of them arranging and every other value as it was; the mark is 0 or 1; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-64-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, 16));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 63 });
    db.prepare("INSERT INTO users (id, name, password, created_at) VALUES ('alice', 'Alice Example', 'x', '2026-12-01T00:00:00Z')").run();
    const insert = db.prepare("INSERT INTO routines (id, user_id, title, prompt, schedule, enabled, quiet, created_at, approved) VALUES (?, 'alice', ?, 'p', '{\"kind\":\"daily\",\"times\":[\"07:00\"]}', 1, 0, '2026-12-01T00:00:00Z', 1)");
    insert.run('r_morning', 'Morning');
    insert.run('r_evening', 'Evening');
    db.close();
    openHubDb(dataDir).close();
    expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
    expect(rows(dataDir, 'SELECT id, title, enabled, approved, arranges FROM routines ORDER BY id')).toEqual([
      { id: 'r_evening', title: 'Evening', enabled: 1, approved: 1, arranges: 0 },
      { id: 'r_morning', title: 'Morning', enabled: 1, approved: 1, arranges: 0 },
    ]);
    const after = openHubDb(dataDir);
    after.prepare("UPDATE routines SET arranges = 1 WHERE id = 'r_morning'").run();
    expect(() => after.prepare("UPDATE routines SET arranges = 2 WHERE id = 'r_evening'").run()).toThrow();
    after.close();
    const fresh = await tempDir('hub-step-64-new-');
    openHubDb(fresh).close();
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step 65: notifications on devices', () => {
  it('a database at 64 keeps its channel links, takes `device` among them, gets the devices and their outbox empty, and loses both with the account; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-65-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, 17));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 64 });
    for (const id of ['alice', 'bob']) db.prepare("INSERT INTO users (id, name, password, created_at) VALUES (?, ?, 'x', '2026-12-01T00:00:00Z')").run(id, `${id} Example`);
    db.prepare("INSERT INTO channel_links (user_id, channel, chat_id, assistant, since) VALUES ('alice', 'telegram', '9001', 1, '2026-12-01T00:00:00Z')").run();
    db.prepare("INSERT INTO channel_links (user_id, channel, chat_id, assistant, since) VALUES ('alice', 'mail', NULL, 0, '2026-12-02T00:00:00Z')").run();
    expect(() => db.prepare("INSERT INTO channel_links (user_id, channel, chat_id, assistant, since) VALUES ('bob', 'device', NULL, 0, '2026-12-02T00:00:00Z')").run()).toThrow(/CHECK/);
    db.close();
    openHubDb(dataDir).close();
    expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
    expect(rows(dataDir, 'SELECT user_id, channel, chat_id, assistant, since FROM channel_links ORDER BY channel')).toEqual([
      { user_id: 'alice', channel: 'mail', chat_id: null, assistant: 0, since: '2026-12-02T00:00:00Z' },
      { user_id: 'alice', channel: 'telegram', chat_id: '9001', assistant: 1, since: '2026-12-01T00:00:00Z' },
    ]);
    expect(rows(dataDir, 'SELECT * FROM devices')).toEqual([]);
    expect(rows(dataDir, 'SELECT * FROM device_outbox')).toEqual([]);
    const after = openHubDb(dataDir);
    after.prepare("INSERT INTO channel_links (user_id, channel, chat_id, assistant, since) VALUES ('bob', 'device', NULL, 0, '2026-12-03T00:00:00Z')").run();
    // One chat stays one account's.
    expect(() => after.prepare("INSERT INTO channel_links (user_id, channel, chat_id, assistant, since) VALUES ('bob', 'telegram', '9001', 0, '2026-12-03T00:00:00Z')").run()).toThrow(/UNIQUE/);
    const device = after.prepare("INSERT INTO devices (id, user_id, endpoint, p256dh, auth, label, created_at) VALUES (?, ?, ?, 'k', 'a', 'Safari · iPhone', '2026-12-03T00:00:00Z')");
    device.run('dev_a', 'alice', 'https://web.push.apple.com/a');
    device.run('dev_b', 'bob', 'https://fcm.googleapis.com/fcm/send/b');
    expect(() => device.run('dev_c', 'bob', 'https://web.push.apple.com/a')).toThrow(/UNIQUE/);
    const out = after.prepare("INSERT INTO device_outbox (user_id, device, topic, body, queued_at, due_at) VALUES (?, ?, 't', '{}', 1, 1)");
    out.run('alice', 'dev_a');
    out.run('bob', 'dev_b');
    // A device that goes takes what waited for it.
    after.prepare("DELETE FROM devices WHERE id = 'dev_b'").run();
    expect(after.prepare('SELECT user_id FROM device_outbox').all()).toEqual([{ user_id: 'alice' }]);
    after.prepare("DELETE FROM users WHERE id = 'alice'").run();
    expect(after.prepare('SELECT * FROM devices').all()).toEqual([]);
    expect(after.prepare('SELECT * FROM device_outbox').all()).toEqual([]);
    expect(after.prepare('SELECT user_id, channel FROM channel_links').all()).toEqual([{ user_id: 'bob', channel: 'device' }]);
    after.close();
    const fresh = await tempDir('hub-step-65-new-');
    openHubDb(fresh).close();
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step 66: a notification when something waits', () => {
  it('a database at 65 gets the switch on for every device row and an empty record of what waited, which goes with the account; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-66-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, 18));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 65 });
    for (const id of ['alice', 'bob']) db.prepare("INSERT INTO users (id, name, password, created_at) VALUES (?, ?, 'x', '2026-12-01T00:00:00Z')").run(id, `${id} Example`);
    db.prepare("INSERT INTO channel_links (user_id, channel, chat_id, assistant, since) VALUES ('alice', 'device', NULL, 1, '2026-12-01T00:00:00Z')").run();
    db.close();
    openHubDb(dataDir).close();
    expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
    expect(rows(dataDir, 'SELECT user_id, channel, assistant, waits FROM channel_links')).toEqual([{ user_id: 'alice', channel: 'device', assistant: 1, waits: 1 }]);
    const after = openHubDb(dataDir);
    expect(() => after.prepare("UPDATE channel_links SET waits = 3 WHERE user_id = 'alice'").run()).toThrow(/CHECK/);
    const insert = after.prepare('INSERT INTO device_waits (user_id, key, began_at, told) VALUES (?, ?, 1, 0)');
    insert.run('alice', 'routine:r1');
    insert.run('bob', 'routine:r2');
    expect(() => insert.run('alice', 'routine:r1')).toThrow(/UNIQUE|PRIMARY/);
    after.prepare("DELETE FROM users WHERE id = 'alice'").run();
    expect(after.prepare('SELECT user_id FROM device_waits').all()).toEqual([{ user_id: 'bob' }]);
    after.close();
    const fresh = await tempDir('hub-step-66-new-');
    openHubDb(fresh).close();
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step 67: apps with access', () => {
  it('a database at 66 gets the four tables empty and chat_messages.app; grants and codes go with the account, tokens with their grant; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-67-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, 19));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 66 });
    for (const id of ['alice', 'bob']) db.prepare("INSERT INTO users (id, name, password, created_at) VALUES (?, ?, 'x', '2026-12-01T00:00:00Z')").run(id, `${id} Example`);
    db.close();
    openHubDb(dataDir).close();
    expect(rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version).toBe(SCHEMA_VERSION);
    for (const table of ['oauth_clients', 'oauth_grants', 'oauth_codes', 'oauth_tokens']) expect(rows(dataDir, `SELECT * FROM ${table}`), table).toEqual([]);
    expect(rows<{ name: string }>(dataDir, 'PRAGMA table_info(chat_messages)').map((c) => c.name)).toContain('app');
    const after = openHubDb(dataDir);
    // An app without a secret has no secret's hash, one with a secret has one.
    const client = after.prepare('INSERT INTO oauth_clients (id, kind, name, redirect_uris, auth_method, secret_hash, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, 1, 1)');
    client.run('mc_public', 'registered', 'Claude', '["https://claude.ai/api/mcp/auth_callback"]', 'none', null);
    client.run('mc_secret', 'registered', 'Gemini', '["https://oauth-redirect.googleusercontent.com/r/x"]', 'client_secret_post', 'h');
    expect(() => client.run('mc_bad', 'registered', 'X', '[]', 'none', 'h')).toThrow(/CHECK/);
    expect(() => client.run('mc_bad', 'registered', 'X', '[]', 'client_secret_basic', null)).toThrow(/CHECK/);
    expect(() => client.run('mc_bad', 'other', 'X', '[]', 'none', null)).toThrow(/CHECK/);
    const grant = after.prepare("INSERT INTO oauth_grants (id, user_id, client_id, client_name, redirect_host, scope, rotates, created_at) VALUES (?, ?, 'mc_public', 'Claude', 'claude.ai', 'board:read', 1, 1)");
    grant.run('mg_alice', 'alice');
    grant.run('mg_bob', 'bob');
    const token = after.prepare("INSERT INTO oauth_tokens (hash, grant_id, kind, expires_at) VALUES (?, ?, 'access', 1)");
    token.run('t_alice', 'mg_alice');
    token.run('t_bob', 'mg_bob');
    const code = after.prepare("INSERT INTO oauth_codes (hash, user_id, client_id, client_name, redirect_uri, redirect_host, challenge, scope, rotates, expires_at) VALUES (?, ?, 'mc_public', 'Claude', 'https://claude.ai/cb', 'claude.ai', 'c', 'board:read', 1, 1)");
    code.run('c_alice', 'alice');
    code.run('c_bob', 'bob');
    after.prepare("DELETE FROM users WHERE id = 'alice'").run();
    expect(after.prepare('SELECT id FROM oauth_grants').all()).toEqual([{ id: 'mg_bob' }]);
    expect(after.prepare('SELECT hash FROM oauth_tokens').all()).toEqual([{ hash: 't_bob' }]);
    expect(after.prepare('SELECT hash FROM oauth_codes').all()).toEqual([{ hash: 'c_bob' }]);
    after.prepare("DELETE FROM oauth_grants WHERE id = 'mg_bob'").run();
    expect(after.prepare('SELECT hash FROM oauth_tokens').all()).toEqual([]);
    // No account names an app: both stay until the store takes them away.
    expect(after.prepare('SELECT id FROM oauth_clients ORDER BY id').all()).toEqual([{ id: 'mc_public' }, { id: 'mc_secret' }]);
    after.close();
    const fresh = await tempDir('hub-step-67-new-');
    openHubDb(fresh).close();
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step 71: what must fit', () => {
  it('a database at the step before gets the table empty; a rule goes with its account; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-fits-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((step) => step.includes('CREATE TABLE fit_rules'))));
    for (const id of ['alice', 'bob']) db.prepare("INSERT INTO users (id, name, password, created_at) VALUES (?, ?, 'x', '2026-12-01T00:00:00Z')").run(id, `${id} Example`);
    db.close();
    const after = openHubDb(dataDir);
    expect(after.prepare('SELECT COUNT(*) AS n FROM fit_rules').get()).toEqual({ n: 0 });
    const insert = after.prepare("INSERT INTO fit_rules (id, user_id, rule, tiles, watched, created_at) VALUES (?, ?, '{}', '[]', ?, '2026-12-22T00:00:00Z')");
    insert.run('f_1', 'alice', 0);
    insert.run('f_2', 'bob', 1);
    expect(() => insert.run('f_3', 'bob', 2)).toThrow(/CHECK/);
    after.prepare("DELETE FROM users WHERE id = 'alice'").run();
    expect(after.prepare('SELECT id, enabled, hidden FROM fit_rules').all()).toEqual([{ id: 'f_2', enabled: 1, hidden: '[]' }]);
    after.close();
    const fresh = await tempDir('hub-step-fits-new-');
    openHubDb(fresh).close();
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step 74: the routine that goes through the notes', () => {
  it('a database at the step before gets the mark, which no routine has, and keeps every other value; it is 0 or 1; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-tidies-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((step) => step.includes('ADD COLUMN tidies'))));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 73 });
    db.prepare("INSERT INTO users (id, name, password, created_at) VALUES ('alice', 'Alice Example', 'x', '2026-12-01T00:00:00Z')").run();
    db.prepare("INSERT INTO routines (id, user_id, title, prompt, schedule, enabled, quiet, created_at, approved, arranges) VALUES ('r_morning', 'alice', 'Morning', 'p', '{}', 1, 0, '2026-12-01T00:00:00Z', 1, 1)").run();
    db.close();
    const after = openHubDb(dataDir);
    expect(after.prepare('SELECT id, title, enabled, approved, arranges, tidies FROM routines').all()).toEqual([{ id: 'r_morning', title: 'Morning', enabled: 1, approved: 1, arranges: 1, tidies: 0 }]);
    expect(() => after.prepare('UPDATE routines SET tidies = 2').run()).toThrow(/CHECK/);
    after.close();
    const fresh = await tempDir('hub-step-tidies-new-');
    openHubDb(fresh).close();
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});

describe('step 76: indexes of the rows that are live', () => {
  it('a database at the step before gets them with its rows as they were; each holds the few rows its statement asks for, and that statement reads it; as a new one is made', async () => {
    const dataDir = await tempDir('hub-step-live-');
    const db = new DatabaseSync(path.join(dataDir, 'hub.sqlite'));
    db.exec('PRAGMA foreign_keys = ON;');
    migrate(db, MIGRATIONS.slice(0, MIGRATIONS.findIndex((step) => step.includes('INDEX routines_waiting'))));
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 75 });
    for (const id of ['alice', 'bob']) db.prepare("INSERT INTO users (id, name, password, created_at) VALUES (?, ?, 'x', '2026-12-01T00:00:00Z')").run(id, `${id} Example`);
    const routine = db.prepare("INSERT INTO routines (id, user_id, title, prompt, schedule, enabled, quiet, created_at, approved, next_run, waiting_since) VALUES (?, 'alice', ?, 'p', '{}', ?, 0, '2026-12-01T00:00:00Z', 1, ?, ?)");
    routine.run('r_due', 'Morning', 1, '2026-12-02T07:00:00Z', null);
    routine.run('r_off', 'Evening', 0, null, null);
    routine.run('r_waits', 'Noon', 1, '2026-12-02T12:00:00Z', '2026-12-01T12:00:00Z');
    // A line as the hub writes it, one of a list, one without a code, and one whose code cannot be read.
    const line = db.prepare("INSERT INTO share_log (owner_id, at, widget, change, said) VALUES ('alice', '2026-12-01T00:00:00Z', 'todo', ?, ?)");
    line.run('Shared with Bob', '{"code":"x","values":{"name":"Bob","handle":"bob"}}');
    line.run('Shared with Family', '{"code":"x","values":{"list":"Family"}}');
    line.run('Shared', null);
    line.run('Shared', 'not JSON');
    const before = [db.prepare('SELECT * FROM routines').all(), db.prepare('SELECT * FROM share_log').all()];
    db.close();
    const after = openHubDb(dataDir);
    expect([after.prepare('SELECT * FROM routines').all(), after.prepare('SELECT * FROM share_log').all()]).toEqual(before);
    const plan = (sql: string) => (after.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail).join('; ');
    const dueSql = 'SELECT id FROM routines WHERE enabled = 1 AND approved = 1 AND next_run IS NOT NULL AND next_run <= ? ORDER BY next_run';
    expect(plan(dueSql)).toContain('INDEX routines_due (next_run>? AND next_run<?)');
    expect(after.prepare(dueSql).all('2026-12-03')).toEqual([{ id: 'r_due' }, { id: 'r_waits' }]);
    const namedSql = "DELETE FROM share_log WHERE CASE WHEN json_valid(said) THEN json_extract(said, '$.values.handle') END = ?";
    expect(plan(namedSql)).toContain('INDEX share_log_by_handle');
    expect(after.prepare(namedSql).run('bob').changes).toBe(1);
    expect(after.prepare('SELECT COUNT(*) AS n FROM share_log').get()).toEqual({ n: 3 });
    // A page account that goes: the foreign key finds the sessions that act for it without reading all of them.
    expect(plan('DELETE FROM users WHERE id = ?')).toContain('INDEX sessions_acting (acting_as=?)');
    after.close();
    const fresh = await tempDir('hub-step-live-new-');
    openHubDb(fresh).close();
    const objects = (dir: string) => rows(dir, 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY name');
    expect(objects(dataDir)).toEqual(objects(fresh));
  });
});
