// Under which names a server is reached: its own, and those that its operator adds for programs beside it. A
// browser that comes by another way to the same machine is sent to the server's own name.

import { afterEach, expect, it } from 'vitest';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

afterEach(closeWorlds);

const at = async (world: World, host: string, path: string) => {
  const answer = await world.request('GET', path, { headers: { host }, noOrigin: true });
  await answer.body?.cancel();
  return [answer.status, answer.headers.get('location')];
};

it('answers under the names that ALLOWED_HOSTS adds, pages too, and under no other', async () => {
  const world = await createWorld({ env: { ALLOWED_HOSTS: ' hub:4400, Board.Internal ' } });
  for (const host of [new URL(world.origin).host, 'hub:4400', 'board.internal', 'BOARD.internal']) {
    expect(await at(world, host, '/api/health'), host).toEqual([200, null]);
    // Nothing is built for the tests, so the page is not there; but it is asked for here.
    expect(await at(world, host, '/'), host).toEqual([503, null]);
  }
  for (const host of ['other:4400', 'hub', 'hub:4401', 'board.internal:4400']) expect(await at(world, host, '/'), host).toEqual([421, null]);
  // The same machine by its number: somebody who opened the wrong link.
  const machine = `127.0.0.1:${new URL(world.origin).port}`;
  expect(await at(world, machine, '/alice?x=1')).toEqual([307, `${world.origin}/alice?x=1`]);
  expect(await at(world, machine, '/api/health')).toEqual([200, null]);
});

it('does not start with names, proxies or a mode that are none', async () => {
  const refused = (env: Record<string, string>) => createWorld({ env }).then(() => 'it started', (reason: Error) => reason.message);
  expect(await refused({ MODE: 'cloud' })).toMatch(/MODE/);
  expect(await refused({ ALLOWED_HOSTS: 'http://hub:4400' })).toMatch(/ALLOWED_HOSTS/);
  for (const proxies of ['proxy.local', '10.0.0.0/33', '10.0.0.1/8/9', 'fd00::/129', '*']) expect(await refused({ TRUSTED_PROXIES: proxies }), proxies).toMatch(/TRUSTED_PROXIES/);
});
