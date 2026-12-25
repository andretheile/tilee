// What the token of a workspace is good for: the paths of its runner, for its own account.

import { afterEach, beforeEach, expect, it } from 'vitest';
import { publish } from '../support/board.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
beforeEach(async () => {
  world = await createWorld();
  await world.addUsers('alice', 'bob');
  await publish(world, 'alice');
});
afterEach(closeWorlds);

const answer = ({ status, body }: { status: number; body: any }) => [status, body.error?.code];

it('its data, the check and the paths of a workspace, and nothing that is for the person', async () => {
  for (const [method, path, body] of [
    ['GET', '/api/data/todo'],
    ['PUT', '/api/data/todo', 1],
    ['GET', '/api/check'],
    ['PUT', '/api/workspace/history', { head: 'abc1234', commits: [] }],
  ] as const) {
    expect([path, (await world.api(method, path, { token: 'alice', body })).status]).toEqual([path, 200]);
  }
  for (const [method, path, body] of [
    ['GET', '/api/board'],
    ['GET', '/api/events'],
    ['GET', '/api/me'],
    ['GET', '/api/history'],
    ['POST', '/api/history/restore', { sha: 'abc1234' }],
    ['POST', '/api/session', { login: 'alice', password: 'any at all' }],
    ['DELETE', '/api/session'],
    ['POST', '/api/session/act-as', { handle: 'bob' }],
    ['POST', '/api/page-accounts', { handle: 'tokens', name: 'T' }],
    ['POST', '/api/widget-errors', { widget: 'todo', message: 'x' }],
    ['GET', '/api/invites/whatever'],
  ] as const) {
    expect([path, ...answer(await world.api(method, path, { token: 'alice', body }))]).toEqual([path, 403, 'token_not_allowed']);
  }
  // It is judged alone: the person's session beside it adds nothing.
  expect(answer(await world.api('GET', '/api/board', { token: 'alice', as: 'alice' }))).toEqual([403, 'token_not_allowed']);
});

it("the paths of a workspace are not for the person's page", async () => {
  expect(answer(await world.api('PUT', '/api/workspace/snapshot/draft', { as: 'alice', body: { commit: 'abc1234', files: {} } }))).toEqual([403, 'token_required']);
  expect(answer(await world.api('GET', '/api/workspace/triggers', { as: 'alice' }))).toEqual([403, 'token_required']);
  expect((await world.api('GET', '/api/workspace/triggers')).status).toBe(401);
});

it('it is for one account, whatever the request says beside it', async () => {
  await publish(world, 'bob');
  for (const path of ['/api/data/todo', '/api/data/todo?user=bob']) {
    await world.api('PUT', path, { token: 'alice', body: { owner: path }, headers: { 'x-user': 'bob' } });
    expect((await world.api('GET', '/api/data/todo', { as: 'alice' })).body).toMatchObject({ data: { owner: path } });
    expect((await world.api('GET', '/api/data/todo', { as: 'bob' })).body).toEqual({ data: null, updatedAt: null, by: null });
  }
});

it('a new one ends the one before, and what is none is refused', async () => {
  const [first, second] = [await world.newToken('alice'), await world.newToken('alice')];
  for (const token of [first, 'bw_nope', 'x'.repeat(46), '']) {
    expect([token, ...answer(await world.api('GET', '/api/check', { headers: { authorization: `Bearer ${token}` } }))]).toEqual([token, 401, 'invalid_token']);
  }
  expect((await world.api('GET', '/api/check', { token: second })).status).toBe(200);
  // The server keeps no token as it is.
  expect(JSON.stringify(world.db.prepare('SELECT * FROM workspace_tokens').all())).not.toContain(second.slice(3));
});
