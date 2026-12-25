// Which runs ask for a table that an assistant may write, and what they read of those. For all else see
// assistant-tables.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { REPORT } from '../support/board.ts';
import { triggers } from '../support/connector-world.ts';
import { refusal } from '../support/database-world.ts';
import { Tables } from '../support/tables-world.ts';
import type { PostMessageResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
let alice: Tables;

beforeEach(async () => {
  world = await createWorld();
  await world.addUser('alice');
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
  expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
  alice = await Tables.of(world, 'alice');
});
afterEach(closeWorlds);

/** What a run sends that was just begun: its token. */
async function running(conversation: 'assistant' | 'builder'): Promise<{ headers: Record<string, string> }> {
  const sent = await world.api<PostMessageResponse>('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Keep my plans', conversation } });
  expect(sent.status, sent.text).toBe(202);
  const { runToken } = await waitFor(() => triggers(alice.runner, 'agent-run').find((trigger) => trigger.run === sent.body.run.id));
  return { headers: { authorization: `Bearer ${runToken}` } };
}

test('the builder asks, every run reads what is allowed, and only the person says yes', async () => {
  const [assistant, builder] = [await running('assistant'), await running('builder')];
  const body = { table: 'plans', privileges: ['insert'] };
  for (const init of [assistant, { token: 'alice' }]) expect((await world.api('POST', '/api/db/assistant-grants', { ...init, body })).status).toBe(403);
  expect((await alice.asks(['insert'], undefined, builder)).status).toBe(202);
  for (const run of [assistant, builder]) {
    const read = await world.api('GET', '/api/db/assistant-grants', run);
    expect(read.body.grants).toEqual([expect.objectContaining({ table: 'plans', privileges: [], wants: ['insert'] })]);
    expect((await alice.allows(await alice.plans(), {}, run)).status).toBe(403);
    expect((await alice.takesBack(run)).status).toBe(403);
    for (const [method, path] of [['GET', '/api/kept'], ['POST', '/api/kept/remove'], ['POST', '/api/kept/verify']] as const) expect((await world.api(method, path, run)).status, path).toBe(403);
  }
});

test('they ask sixty times in an hour', async () => {
  const builder = await running('builder');
  for (let i = 0; i < 60; i++) expect((await alice.asks(['insert'], { table: { table: 'plans', exists: false } }, builder)).status).toBe(409);
  const over = await world.api('POST', '/api/db/assistant-grants', { ...builder, body: { table: 'plans', privileges: ['insert'] } });
  expect(refusal(over)).toEqual([429, 'too_many_requests']);
});
