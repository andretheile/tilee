// What a script on the server asks of an account's agents before and after it updates their workspace.

import { afterEach, expect, test } from 'vitest';
import { REPORT } from '../support/board.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

afterEach(closeWorlds);

const START = '2026-11-25T10:00:00.000Z';
const HOUR = 60 * 60_000;

test('an operator reads how the agents of an account stand, one in a line', async () => {
  const world: World = await createWorld({ at: START });
  await world.addUser('alice');
  const lines = async () => (await world.admin('agents', 'alice')).trim().split('\n');
  const done = async (method: string, path: string, body: object) => expect((await world.api(method, path, { as: 'alice', body })).status).toBe(200);
  expect(await lines()).toEqual(['reported never']);

  const antigravity = { ...REPORT.agents.grok, installed: true, signedIn: null };
  expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: { agents: { ...REPORT.agents, antigravity } } })).status).toBe(200);
  expect(await lines()).toEqual([`reported ${START}`, 'claude signed-in', 'codex signed-out', 'grok not-installed', 'antigravity unknown']);

  await done('PUT', '/api/agents/claude/access', { staySignedIn: 1 });
  await done('POST', '/api/agents/claude/pause', { hours: null });
  expect(await lines()).toContain('claude signed-in paused');
  await done('POST', '/api/agents/claude/resume', {});
  expect(await lines()).toContain('claude signed-in');
  await world.pass(HOUR);
  expect(await lines()).toContain('claude signed-in time-up');

  expect(await world.tryAdmin('agents', 'bob')).toMatchObject({ code: 1, out: [] });
  expect(await world.tryAdmin('agents')).toMatchObject({ code: 2, out: [] });
});
