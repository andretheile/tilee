// The history of a board, as the workspace reports it, and going back to an earlier one. What a tile has of
// it is in widget-history.test.ts; how the workspace is asked and answers, in workspaces/runner.test.ts.

import { beforeEach, afterEach, expect, test } from 'vitest';
import { triggers } from '../support/connector-world.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
beforeEach(async () => {
  world = await createWorld();
  await world.addUser('alice');
});
afterEach(closeWorlds);

const commit = (letter: string, message: string, day: number, author = 'agent') => ({ sha: letter.repeat(40), message, at: `2026-11-${day}T12:00:00Z`, author });
const HISTORY = { head: 'c'.repeat(40), commits: [commit('c', 'Add a weather widget', 25), commit('b', 'Move the todo list', 24), commit('a', 'Initial board', 23, 'Board setup')] };
const reports = (body: unknown) => world.api('PUT', '/api/workspace/history', { token: 'alice', body });
const restores = async (sha: string, who: { as?: string; token?: string } = { as: 'alice' }) => {
  const { status, body } = await world.api('POST', '/api/history/restore', { ...who, body: { sha } });
  return status === 202 ? 'asked' : `${status} ${body.error.code}`;
};

test('is what the workspace says, and the pages hear of it', async () => {
  const page = await world.shell('alice');
  expect((await world.api('GET', '/api/history', { as: 'alice' })).body.workspace).toEqual({ online: false, lastSeen: null });
  expect((await reports(HISTORY)).status).toBe(200);
  expect(page.events.filter(({ event }) => event === 'history')).toHaveLength(1);
  expect((await world.api('GET', '/api/history', { as: 'alice' })).body).toMatchObject(HISTORY);
});

test('has at most 200 entries, each with its time', async () => {
  const many = Array.from({ length: 201 }, (_, i) => ({ ...commit('a', 'm', 25), sha: `abcd${String(i).padStart(4, '0')}` }));
  expect((await reports({ head: many[0]!.sha, commits: many.slice(1) })).status).toBe(200);
  for (const commits of [many, [{ ...commit('a', 'm', 25), at: 'yesterday' }]]) expect((await reports({ head: 'abcd0000', commits })).status).toBe(400);
});

test('goes back to one that it has, by its person and while the workspace is there', async () => {
  await reports(HISTORY);
  expect([await restores('d'.repeat(40)), await restores('a'.repeat(40))]).toEqual(['404 unknown_commit', '409 workspace_offline']);
  const runner = await world.runner('alice');
  expect(await restores('a'.repeat(40), { token: 'alice' })).toMatch(/^403 /);
  expect(triggers(runner)).toEqual([]);
  expect(await restores('a'.repeat(7))).toBe('asked');
  expect(triggers(runner)).toEqual([{ id: expect.any(String), type: 'restore', sha: 'a'.repeat(40) }]);
});
