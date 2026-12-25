// The sources of a page account, which several people look after: one who no longer does takes no source along.

import { afterEach, expect, test } from 'vitest';
import { publish } from '../support/board.ts';
import { Publisher, refusal, Taker, waiting } from '../support/publish-world.ts';
import type { SourcesResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

afterEach(closeWorlds);

test('the sources of a manager who leaves end in the same step, with what they have on its way', async () => {
  const world = await createWorld();
  await world.addUsers('alice', 'bob');
  const does = async (as: string, method: string, path: string, body?: object) => {
    const done = await world.api(method, path, { as, body });
    expect(done.status, `${method} ${path}: ${done.text}`).toBeLessThan(300);
    return done.body;
  };
  await does('alice', 'POST', '/api/page-accounts', { handle: 'club', name: 'The Club' });
  await does('alice', 'PUT', '/api/page-accounts/club/managers/bob');
  for (const who of ['alice', 'bob']) await does(who, 'POST', '/api/session/act-as', { handle: 'club' });
  const [alices, bobs] = [await Publisher.of(world, 'alice', { name: 'alices-repo', widgets: ['other'] }), await Publisher.of(world, 'bob', { name: 'bobs-repo' })];
  expect([alices.source.createdBy?.handle, bobs.source.createdBy?.handle]).toEqual(['alice', 'bob']);
  await publish(world, 'club');
  await does('bob', 'POST', '/api/widgets/notes/push-address');

  const club = await Taker.of(world, 'club');
  const published = bobs.tile();
  const told = await club.next();
  // The address of a tile goes on, so whoever removes him is told of it.
  expect((await does('alice', 'DELETE', '/api/page-accounts/club/managers/bob')).removed).toEqual({ sources: ['bobs-repo'], pushAddresses: ['notes'] });
  expect([(await club.fetches(told)).status, await club.begins(told)]).toEqual([404, 410]);
  expect(refusal(await published)).toEqual([401, 'invalid_token']);
  expect(refusal(await bobs.tile())).toEqual([401, 'invalid_token']);
  await waitFor(() => waiting(world).length === 0);
  const { sources } = (await does('alice', 'GET', '/api/sources')) as SourcesResponse;
  expect(sources.map(({ name }) => name)).toEqual(['alices-repo']);
  const others = alices.tile('other');
  await club.takesTile();
  expect((await others).status).toBe(200);
});
