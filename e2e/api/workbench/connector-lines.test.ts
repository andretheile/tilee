// The lines in Today that a script writes at a connector (`bin/board now say`): of the tile it runs, and of no other.

import { afterEach, expect, test } from 'vitest';
import { PASSWORD, PLUG, plugFiles, publish, runsPlug } from '../support/connector-world.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

afterEach(closeWorlds);

test('a connector writes the lines of its own tile', async () => {
  const world = await createWorld({ at: '2026-12-01T10:00:00.000Z' });
  await world.addUser('alice', undefined, { password: PASSWORD });
  const { connector } = await runsPlug(world, 'alice');
  await publish(world, 'alice', plugFiles(PLUG, { notes: { version: 1, title: 'Notes' } }));
  const lines = [{ text: 'The plug is off', until: '2026-12-01T11:00:00.000Z' }];
  expect((await connector.api('PUT', '/api/tile-lines/plug', { lines })).status).toBe(200);
  expect((await connector.api('PUT', '/api/tile-lines/notes', { lines })).status).toBe(403);
  // It reads none, whether it is not let in or hears that there is nothing to read.
  expect([401, 403, 404]).toContain((await connector.api('GET', '/api/tile-lines/plug')).status);
  expect((await world.api('GET', '/api/board', { as: 'alice' })).body.nowLines).toEqual([{ widget: 'plug', ...lines[0], script: true }]);
});
