// What an owner sees of their workspace's database, and what the runner says of the room that is taken.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Database, refusal, reportUsage, separates } from '../support/database-world.ts';
import type { DbResponse } from '../support/types.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

const LIMIT = 8 * 1024 ** 3;
let world: World;
beforeEach(async () => {
  world = await createWorld({ at: '2026-11-27T10:00:00.000Z' });
  for (const handle of ['alice', 'bob']) await world.addUser(handle);
});
afterEach(closeWorlds);

const look = (as = 'alice') => world.api<DbResponse>('GET', '/api/db', { as });

describe('what is in it', () => {
  test('is asked of the runner', async () => {
    const database = await Database.of(world, 'alice');
    const usage = { files: 1000, database: 2000, databasePresent: true, limit: LIMIT, over: false, reportedAt: '2026-11-27T10:00:00.000Z' };
    const none = { available: true, tables: null, bytes: null, usage, asOf: null };
    const wrong = await database.waiting(look, 'db-info');
    expect(wrong.question).toEqual({ type: 'db-info', id: expect.any(String) });
    expect((await database.answer(wrong.question.id, { tables: [{ name: 'x' }], bytes: 1 })).status).toBe(400);
    expect((await wrong.answer).body).toEqual({ ...none, reason: 'unavailable' });

    const contents = { tables: [{ name: 'activities', columns: [{ name: 'id', type: 'int8' }, { name: 'local_date', type: 'date' }], rows: 1240, bytes: 491520 }], bytes: 9_000_000 };
    const right = await database.waiting(look, 'db-info');
    await database.answer(right.question.id, contents);
    expect((await right.answer).body).toEqual({ ...contents, available: true, present: true, reason: null, usage, asOf: '2026-11-27T10:00:00.000Z' });
    // Nothing has needed it yet.
    const empty = await database.waiting(look, 'db-info');
    await database.answer(empty.question.id, { tables: [], bytes: 0, present: false });
    expect((await empty.answer).body).toMatchObject({ available: true, present: false, reason: null, tables: [], bytes: null });

    await database.leaves();
    expect((await look()).body).toEqual({ ...none, reason: 'workspace_offline' });
    expect((await world.api('GET', '/api/db', { token: 'alice' })).status).toBe(403);
    expect((await world.api('GET', '/api/db')).status).toBe(401);
  });

  test('is nothing where there is no database, with the reason', async () => {
    const none = { available: false, tables: null, bytes: null, usage: null, asOf: null };
    expect((await look()).body).toEqual({ ...none, reason: 'not_protected' });
    await separates(world, 'alice');
    expect((await look()).body).toEqual({ ...none, reason: 'no_database' });
    await world.workspace('bob', 'hub');
    expect((await look('bob')).body).toEqual({ ...none, present: false, reason: 'no_workspace' });
  });

  test('is asked for at most twenty times a minute', async () => {
    const database = await Database.of(world, 'alice');
    let answered = 0;
    const timer = setInterval(() => {
      for (const { id } of database.asked('db-info').slice(answered)) {
        answered++;
        void database.answer(id, { tables: [], bytes: 0 });
      }
    }, 5);
    try {
      for (let i = 0; i < 20; i++) expect((await look()).status).toBe(200);
      expect(refusal(await look())).toEqual([429, 'too_many_requests']);
    } finally {
      clearInterval(timer);
    }
  });
});

describe('the room that is taken', () => {
  test('is what the runner says, in whole bytes and nothing else, and the runner alone', async () => {
    const good = { files: 1, database: 1, limit: 1, over: false };
    const { over: _, ...without } = good;
    for (const body of [without, { ...good, files: -1 }, { ...good, files: 1.5 }, { ...good, limit: 0 }, { ...good, extra: 1 }, { ...good, over: 'no' }]) expect((await world.api('PUT', '/api/workspace/usage', { token: 'alice', body })).status, JSON.stringify(body)).toBe(400);
    expect((await world.api('PUT', '/api/workspace/usage', { as: 'alice', body: good })).status).toBe(403);
    expect((await look()).body.usage).toBeNull();
    // The answer says whether the runner may give its scripts what agents must not see.
    expect((await reportUsage(world, 'alice')).body).toEqual({ ok: true, protected: false });
    await separates(world, 'alice');
    expect((await reportUsage(world, 'alice')).body).toEqual({ ok: true, protected: true });
  });

  test('is told to the pages when it changes, and changes the notices when it is over', async () => {
    // The first word ever of a workspace is told to the pages, too.
    expect((await world.api('GET', '/api/workspace/agent-access', { token: 'alice' })).status).toBe(200);
    const page = await world.shell('alice');
    const told = () => {
      const names = page.events.map((event) => event.event).filter((name) => ['storage', 'jobs', 'notices'].includes(name));
      page.events.length = 0;
      return names.sort();
    };
    await reportUsage(world, 'alice');
    expect(told()).toEqual(['jobs', 'storage']);
    await reportUsage(world, 'alice');
    expect(told()).toEqual([]);
    await reportUsage(world, 'alice', { over: true });
    expect(told()).toEqual(['jobs', 'notices', 'storage']);
    await reportUsage(world, 'alice', { files: 2000, over: true });
    expect(told()).toEqual(['jobs', 'storage']);
    await reportUsage(world, 'alice');
    expect(told()).toEqual(['jobs', 'notices', 'storage']);
  });
});
