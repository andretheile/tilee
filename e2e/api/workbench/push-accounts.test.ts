// The push address of an account that nobody uses for now: it does not work, and says so as one that never was.

import { afterEach, expect, test } from 'vitest';
import { publish } from '../support/board.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

afterEach(closeWorlds);

test('it works no more while its account is suspended', async () => {
  const world = await createWorld();
  await world.addUser('alice');
  await publish(world, 'alice');
  const { url } = (await world.api<{ url: string }>('POST', '/api/widgets/notes/push-address', { as: 'alice' })).body;
  const push = (to: string) => world.api('POST', to.slice(world.origin.length), { noOrigin: true, from: '198.51.100.20', body: { day: 'Monday' } });
  expect((await push(url)).status).toBe(204);
  await world.admin('suspend', 'alice');
  const refused = await push(url);
  expect(refused.status).toBe(404);
  expect(refused.text).toBe((await push(`${world.origin}/api/push/${'A'.repeat(43)}`)).text);
  await world.admin('unsuspend', 'alice');
  expect((await push(url)).status).toBe(204);
});
