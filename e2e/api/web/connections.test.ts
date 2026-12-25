// The connections of a server: its two ports, and what goes over one connection after the other.

import net from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { freePort } from '../support/folders.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

afterEach(closeWorlds);

it.each(['PORT', 'WIDGET_PORT'])('a server does not start when its %s is taken, and names it', async (name) => {
  const port = await freePort();
  const other = net.createServer();
  await new Promise<void>((resolve) => other.listen(port, '127.0.0.1', resolve));
  try {
    await expect(createWorld({ env: { [name]: String(port) } })).rejects.toThrow(new RegExp(`\\b${port}\\b`));
  } finally {
    other.close();
  }
});

it('a request is answered on a connection on which the server refused a body before all of it came', async () => {
  const world = await createWorld();
  await world.addUsers('alice');
  const asks = `${world.origin}/api/workspace/projects/requests`;
  const headers = { authorization: `Bearer ${await world.tokenFor('alice')}`, 'content-type': 'application/json' };
  const large = JSON.stringify({ lockDiff: 'x'.repeat(300 * 1024) });
  const statuses = new Set<number>();
  // These go over connections that stay open, as a runner's do.
  for (let round = 0; round < 40; round++) {
    // One whose length says that it is too much, and one that says no length and is cut off while it comes.
    const said = fetch(asks, { method: 'POST', headers, body: large });
    const unsaid = fetch(asks, { method: 'POST', headers, body: new Blob([large]).stream(), duplex: 'half' } as RequestInit);
    for (const refused of await Promise.all([said, unsaid])) statuses.add(refused.status);
    for (let i = 0; i < 6; i++) expect((await fetch(`${world.origin}/api/health`)).status).toBe(200);
  }
  expect([...statuses]).toEqual([413]);
}, 30_000);
