// A server whose operator lets no apps in (MCP unset) knows nothing of them: their paths and their tokens are
// answered as any other that does not exist.

import { afterEach, expect, test } from 'vitest';
import { createMcpWorld } from '../support/mcp-world.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

afterEach(closeWorlds);

const TOKENS = [`bma_${'a'.repeat(43)}`, `bmr_${'b'.repeat(43)}`, 'bma_short', 'nonsense'];
const UNKNOWN = { error: { code: 'invalid_token', message: 'the workspace token is not valid (it may have been replaced or revoked)' } };

test('a server without apps does not offer them', async () => {
  const offers = async (world: Promise<Awaited<ReturnType<typeof createWorld>>>) => (await (await world).api('GET', '/api/signin/options')).body.apps;
  expect(await offers(createMcpWorld())).toBe(true);
  expect(await offers(createWorld())).toBeUndefined();
});

test('the paths of apps are paths like any other that is none', async () => {
  const world = await createWorld();
  await world.addUser('ann');
  const paths = ['/api/mcp', '/api/mcp/', '/api/oauth/token', '/api/oauth/register', '/api/oauth/revoke', '/api/oauth/authorization', '/api/oauth/grants', '/api/oauth/grants/mg_x'];
  for (const path of paths) {
    for (const method of ['GET', 'POST', 'DELETE']) {
      const stranger = await world.api(method, path);
      expect([stranger.status, stranger.body], path).toEqual([401, { error: { code: 'not_signed_in', message: 'sign in first' } }]);
      const person = await world.api(method, path, { as: 'ann' });
      expect([person.status, person.body], path).toEqual([404, { error: { code: 'not_found', message: `no endpoint ${method} ${path}` } }]);
    }
    for (const token of TOKENS) {
      const app = await world.api('POST', path, { headers: { authorization: `Bearer ${token}` } });
      expect([app.status, app.body], `${path} with ${token}`).toEqual([401, UNKNOWN]);
    }
  }
  expect((await world.request('GET', '/.well-known/oauth-authorization-server')).headers.get('content-type') ?? '').not.toContain('json');
});

test("the tokens of apps are nobody's", async () => {
  const world = await createWorld();
  for (const [method, path] of [['GET', '/api/board'], ['GET', '/api/data/todo'], ['GET', '/api/me'], ['GET', '/api/workspace/shares']] as const) {
    for (const token of TOKENS) {
      const refused = await world.api(method, path, { headers: { authorization: `Bearer ${token}` } });
      expect([refused.status, refused.body], `${path} with ${token}`).toEqual([401, UNKNOWN]);
    }
  }
});
