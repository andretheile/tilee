// A workspace that nobody needs for a while sleeps, which costs its server nothing, and a person who
// comes back notices no more than a moment's wait.

import { expect, test } from '../support/journey.ts';

test('a workspace sleeps once its person is gone; the board is there at once when they return, and their AI a moment later', async ({ journey }) => {
  // The hub learns that a new workspace may sleep from the provisioner's next list, sent every 5 minutes.
  test.setTimeout(9 * 60_000);
  const tilee = await journey.anotherTilee('sleepy', { env: { PROVISION_SLEEP: 'on', SLEEP_AFTER: '1' } });
  const mira = await journey.arrives('Mira', { at: tilee });
  await mira.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
  await mira.ask('assistant', 'We are out of milk', 'adds-milk.sh');

  await mira.page.goto('about:blank');
  await expect.poll(() => tilee.workspace(mira.handle), { timeout: 6 * 60_000, intervals: [2_000] }).toBe('stopped');

  await mira.page.goto(tilee.url);
  await expect(mira.inside('todo').getByRole('checkbox', { name: 'Milk' })).toBeVisible();
  await mira.ask('assistant', 'We need more milk', 'adds-milk.sh');
  await expect(mira.inside('todo').getByRole('checkbox', { name: 'Milk' })).toHaveCount(2);
  expect(await tilee.workspace(mira.handle)).toBe('running');
});
