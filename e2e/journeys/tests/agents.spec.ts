// The agents' real programs, in the versions that the workspace's image has: each keeps to what the runner lets
// it do, and works for its person. Only their vendors' models are stand-ins (e2e/fixtures/real-cli), so nobody
// needs an account. Run it for an image with another version of one before that goes to people.

import { expect, test } from '../support/journey.ts';

const { JOURNEYS_AGENTS: image } = process.env;
/** Those that take a model of somebody else's. */
const AGENTS = ['antigravity', 'codex', 'copilot', 'grok', 'opencode'] as const;

test('each of the agents passes its check and builds a list', async ({ journey }) => {
  test.skip(!image, 'JOURNEYS_AGENTS names no workspace image with the agents’ programs');
  test.setTimeout(20 * 60_000);
  const tilee = await journey.anotherTilee('agents', { env: { PROVISION_IMAGE: 'board-workspace:agents' } });

  for (const agent of AGENTS) {
    await test.step(agent, async () => {
      const mira = await journey.invited('Mira', { at: tilee });
      await mira.accept();
      await mira.passOnAgent();
      await mira.choosesAgent(agent);
      expect(await mira.checksAgent(agent)).toEqual(['confirmed', 'confirmed', 'confirmed']);

      await mira.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
      await mira.ask('assistant', 'We are out of milk', 'adds-milk.sh');
      await expect(mira.inside('todo').getByRole('checkbox', { name: 'Milk' })).toBeVisible();
    });
  }
});
