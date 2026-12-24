// As many codes as a server keeps, in a file of its own because they take a while.

import { afterEach, expect, it } from 'vitest';
import { createMailWorld } from '../support/mail-world.ts';
import { closeWorlds } from '../support/world.ts';

afterEach(closeWorlds);

it('10,000 codes wait at once; one more is told that the server is busy', { timeout: 60_000 }, async () => {
  const world = await createMailWorld({ env: { MAIL_PER_HOUR: '100000' } });
  // A thousand clients of many networks, 10 codes each, for accounts that nobody has: no mail goes out.
  let next = 0;
  const refused: number[] = [];
  const client = async () => {
    for (let i = next++; i < 10_000; i = next++) {
      const from = `${20 + (i % 100)}.${Math.floor(i / 100) % 10}.7.9`;
      const answer = await fetch(`${world.origin}/api/codes`, { method: 'POST', headers: { origin: world.origin, 'content-type': 'application/json', 'x-forwarded-for': from }, body: JSON.stringify({ purpose: 'reset', address: `many${i}@example.org` }) });
      await answer.arrayBuffer();
      if (answer.status !== 202) refused.push(answer.status);
    }
  };
  await Promise.all(Array.from({ length: 32 }, client));
  expect(refused).toEqual([]);
  const one = () => world.browser().api('POST', '/api/codes', { purpose: 'reset', address: 'one-more@example.org' });
  const busy = await one();
  expect([busy.status, busy.body.error.code]).toEqual([503, 'busy']);
  await world.pass(60 * 60_000);
  expect((await one()).status).toBe(202);
});
