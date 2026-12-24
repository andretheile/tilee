// hub.sqlite across starts of the hub: a new database is made at this hub's version, one of a version
// that it does not read is refused by the hub and the admin CLI alike, opening again changes nothing, and a
// run that was going and one that was waiting when the hub stopped go on after it starts again. How a
// database is made and brought further is tested in crates/storage/src/directory/tables.rs.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { openHubDb, SCHEMA_VERSION } from '../src/accounts.ts';
import { runAdmin } from '../src/admin-commands.ts';
import type { Hub } from '../src/hub.ts';
import { Database } from '../src/sqlite-db.ts';
import { createHub } from './test-hub.ts';
import type { PostMessageResponse } from '../src/shared/types.ts';
import { createInvite, idFor, readEvents, removeTempDirs, serverConfig, tempDir, waitFor } from './helpers.ts';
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
  const db = new Database(path.join(dataDir, 'hub.sqlite'), { readOnly: true });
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
    const db = new Database(path.join(dataDir, 'hub.sqlite'));
    db.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT; INSERT INTO users VALUES ('alice', 'Alice'); PRAGMA user_version = ${version};`);
    db.close();
    return dataDir;
  }
  const contentOf = (dataDir: string) => ({
    version: rows<{ user_version: number }>(dataDir, 'PRAGMA user_version')[0]!.user_version,
    objects: rows(dataDir, 'SELECT type, name, sql FROM sqlite_schema ORDER BY name'),
    users: rows(dataDir, 'SELECT * FROM users'),
  });

  it('a database of a version that this hub does not read is refused, saying what it found and what to do, and stays as it was', async () => {
    for (const [version, message] of [
      [76, 'hub.sqlite has schema version 76, older than this hub reads (77 and later); nothing in it was changed. Move it out of the data folder, and the hub starts with a new one'],
      [SCHEMA_VERSION + 1, `hub.sqlite has schema version ${SCHEMA_VERSION + 1}, newer than this hub (${SCHEMA_VERSION}); update the hub`],
    ] as const) {
      const dataDir = await databaseAt(version);
      const before = contentOf(dataDir);
      expect(() => openHubDb(dataDir)).toThrow(message);
      expect(() => createHub(serverConfig(dataDir), { routineTickMs: 0 })).toThrow(message);
      const errors: string[] = [];
      expect(runAdmin(['users'], serverConfig(dataDir), { out: () => {}, err: (line) => errors.push(line) })).toBe(1);
      expect(errors).toEqual([`Cannot open the account database in ${dataDir}: ${message}`]);
      expect(contentOf(dataDir)).toEqual(before);
    }
  });

  it('two accounts never have the same handle at the same time, nor is one without', async () => {
    const db = openHubDb(await tempDir('hub-version-handles-'));
    try {
      const add = db.prepare(`INSERT INTO users (id, handle, name, password, created_at) VALUES (?, ?, 'Somebody', 'x', '2026-12-01T00:00:00Z')`);
      add.run('1', 'alice');
      expect(() => add.run('2', 'alice')).toThrow(/UNIQUE/);
      expect(() => add.run('2', null)).toThrow(/NOT NULL/);
      db.prepare("DELETE FROM users WHERE id = '1'").run();
      expect(() => add.run('2', 'alice')).not.toThrow();
    } finally {
      db.close();
    }
  });

  it('a new folder, and an empty database file, are made at this hub\'s version, 77', async () => {
    expect(SCHEMA_VERSION).toBe(77);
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
    expect(accounts.acceptInvite(createInvite(accounts, null), { handle: 'alice', name: 'Alice Example', password: 'a made-up password' }).ok).toBe(true);
    accounts.createSession(idFor('alice'));
    accounts.createWorkspaceToken(idFor('alice'));
    await hub.close();
    hub = null;
    const after = snapshotOf(dataDir);
    hub = createHub(serverConfig(dataDir), { routineTickMs: 0 });
    await hub.close();
    hub = null;
    openHubDb(dataDir).close();
    expect(snapshotOf(dataDir)).toBe(after);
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
    const asRun = () => second.api('GET', '/api/check', { headers: { authorization: `Bearer ${(started.data as { runToken: string }).runToken}` } });
    expect((await asRun()).status).toBe(200);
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
    expect((await asRun()).status).toBe(401);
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
    await waitFor(() => (second.hub.context.server!.triggers.isOnline(idFor('alice')) ? undefined : true));
  });
});
