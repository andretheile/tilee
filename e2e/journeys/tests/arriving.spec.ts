// How people come to a Tilee that somebody has just set up.

import { expect, test } from '../support/journey.ts';

test('an invitation leads to a board of one’s own, and works once', async ({ tilee, journey }) => {
  const mira = await journey.invited('Mira');
  const link = mira.page.url();
  await mira.arrive();
  await expect(mira.page.locator('.empty')).toContainText('Nothing here yet.');
  await mira.live();
  expect(await tilee.workspace(mira.handle)).toBe('running');

  const late = await journey.stranger();
  await late.page.goto(link);
  await expect(late.page.getByRole('button', { name: 'Create my board' })).toHaveCount(0);
});

test('a stranger sees the sign-in page and nothing of anybody', async ({ tilee, journey }) => {
  const stranger = await journey.stranger();
  await stranger.page.goto(tilee.url);
  await expect(stranger.page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  expect(await stranger.page.evaluate(async () => (await fetch('/api/board')).status)).toBe(401);
});
