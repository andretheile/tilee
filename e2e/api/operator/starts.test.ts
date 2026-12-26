// A server that starts on what an earlier one left: on data of its own version it goes on, changing nothing by that, and
// data of another version it leaves alone.

import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { REPORT } from '../support/board.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
beforeEach(async () => {
  world = await createWorld();
  await world.addUser('alice');
});
afterEach(closeWorlds);

/** Asks the database's file while no server has it. */
function ask<T>(sql: string): T[] {
  const db = new DatabaseSync(path.join(world.dataDir, 'hub.sqlite'));
  try {
    return db.prepare(sql).all() as T[];
  } finally {
    db.close();
  }
}
const content = () => {
  const tables = ask<{ name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name");
  return JSON.stringify([ask('SELECT type, name, sql FROM sqlite_schema ORDER BY name'), tables.map(({ name }) => [name, ask(`SELECT * FROM "${name}"`)])]);
};
/** The oldest version that the hub reads: it brings the database to its own, step by step (crates/storage/src/directory/tables.rs). */
const OLDEST = 77;
const version = () => ask<{ user_version: number }>('PRAGMA user_version')[0]!.user_version;

describe('the database of the server', () => {
  it('is as it was after another start', async () => {
    await world.newToken('alice');
    let before = '';
    await world.restart(() => void (before = content()));
    await world.close();
    expect(content()).toBe(before);
  });

  it('is refused in another version, by the server and by its commands, which say what to do, and stays as it was', async () => {
    await world.close();
    const own = version();
    for (const [other, says] of [
      [OLDEST - 1, `hub.sqlite has schema version ${OLDEST - 1}, older than this hub reads (${OLDEST} and later); nothing in it was changed. Move it out of the data folder, and the hub starts with a new one`],
      [own + 1, `hub.sqlite has schema version ${own + 1}, newer than this hub (${own}); update the hub`],
    ] as const) {
      ask(`PRAGMA user_version = ${other}`);
      const before = content();
      await expect(world.restart()).rejects.toThrow(says);
      const { code, out, err } = await world.tryAdmin('jobs');
      expect([code, out]).toEqual([1, []]);
      expect(err.join('\n')).toContain(says);
      expect([version(), content()]).toEqual([other, before]);
    }
  });
});

describe('a run that goes on and one that waits behind it', () => {
  it('are still there after another start: the first ends with its own token, and then the next one starts in the same session', async () => {
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
    type Trigger = { type: string; run: string; runToken: string; conversation: string; prompt: string; newConversation: boolean };
    const started = async (stream: Awaited<ReturnType<World['runner']>>) => (await stream.waitFor(({ data }) => (data as Trigger)?.type === 'agent-run')).data as Trigger;
    const send = async (text: string) => (await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text, conversation: 'builder' } })).body.run as { id: string; status: string };
    const runner = await world.runner('alice');
    const first = await send('Move the todo list to the top');
    const going = await started(runner);
    await world.answer('alice', (going as unknown as { id: string }).id, true);
    const second = await send('And add a clock');
    expect([first.status, second.status]).toEqual(['running', 'queued']);

    await world.restart();
    expect((await world.api('GET', '/api/chat?conversation=builder', { as: 'alice' })).body).toMatchObject({ run: { id: first.id, status: 'running' }, queued: 1 });
    const asRun = async () => (await world.api('GET', '/api/check', { token: going.runToken })).status;
    expect(await asRun()).toBe(200);
    const again = await world.runner('alice');
    const end = { events: [{ type: 'end', ok: true, text: 'Moved it.', error: null, commit: null }] };
    expect((await world.api('POST', `/api/workspace/runs/${first.id}/events`, { token: 'alice', body: end })).status).toBe(200);
    expect(await asRun()).toBe(401);
    expect(await started(again)).toMatchObject({ run: second.id, prompt: 'And add a clock', conversation: going.conversation, newConversation: false });
  });
});
