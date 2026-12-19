// A hub with MCP unset knows nothing of apps with access: the apps' paths are paths of a session it
// has no route for, and a token that starts like an app's is an unknown token, both answered exactly
// as any other such path and token.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { removeTempDirs } from './helpers.ts';
import { createWorld, type World } from './world.ts';

let world: World;

beforeEach(async () => {
  world = await createWorld();
  world.addUser('ann');
});
afterEach(() => world.close());
afterAll(removeTempDirs);

const UNKNOWN_TOKEN = { error: { code: 'invalid_token', message: 'the workspace token is not valid (it may have been replaced or revoked)' } };
const APP_TOKENS = [`bma_${'a'.repeat(43)}`, `bmr_${'b'.repeat(43)}`, 'bma_short'];

describe('a hub with MCP unset', () => {
  it('does not offer apps', async () => {
    const options = await world.api('GET', '/api/signin/options');
    expect(options.status).toBe(200);
    expect(options.body).not.toHaveProperty('apps');
  });

  it('answers the apps\' paths as paths of a session without a route', async () => {
    for (const path of ['/api/mcp', '/api/mcp/', '/api/oauth/token', '/api/oauth/register', '/api/oauth/revoke']) {
      for (const method of ['GET', 'POST']) {
        const body = method === 'POST' ? {} : undefined;
        const anonymous = await world.api(method, path, { body });
        expect(anonymous.status, `${method} ${path}`).toBe(401);
        expect(anonymous.body).toEqual({ error: { code: 'not_signed_in', message: 'sign in first' } });
        const signedIn = await world.api(method, path, { as: 'ann', body });
        expect(signedIn.status, `${method} ${path}`).toBe(404);
        expect(signedIn.body).toEqual({ error: { code: 'not_found', message: `no endpoint ${method} ${path}` } });
        for (const token of ['bw_not-valid', ...APP_TOKENS]) {
          const res = await world.api(method, path, { headers: { authorization: `Bearer ${token}` }, body });
          expect(res.status, `${method} ${path} with ${token}`).toBe(401);
          expect(res.body).toEqual(UNKNOWN_TOKEN);
        }
      }
    }
  });

  it('answers an app\'s access or refresh token as any unknown token', async () => {
    for (const [method, path] of [
      ['GET', '/api/board'],
      ['GET', '/api/data/todo'],
      ['PUT', '/api/now'],
      ['GET', '/api/me'],
      ['GET', '/api/workspace/shares'],
    ] as const) {
      const body = method === 'PUT' ? { entries: [] } : undefined;
      const unknown = await world.api(method, path, { headers: { authorization: 'Bearer nonsense' }, body });
      expect(unknown.status).toBe(401);
      expect(unknown.body).toEqual(UNKNOWN_TOKEN);
      for (const token of APP_TOKENS) {
        const res = await world.api(method, path, { headers: { authorization: `Bearer ${token}` }, body });
        expect(res.status, `${token} ${method} ${path}`).toBe(401);
        expect(res.body).toEqual(UNKNOWN_TOKEN);
      }
    }
  });
});
