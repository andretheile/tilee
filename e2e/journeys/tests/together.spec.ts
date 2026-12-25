// What people do with each other's tiles.

import { putToUse } from '../../support/press.ts';
import { expect, test } from '../support/journey.ts';

test('a list for two: seen at once, changed by both, and gone from the other board when it ends', async ({ journey }) => {
  const [mira, theo] = await Promise.all([journey.arrives('Mira'), journey.arrives('Theo')]);
  await mira.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
  await mira.ask('assistant', 'We are out of milk', 'adds-milk.sh');
  await mira.closeChat();
  await mira.share('todo', 'Todo', theo, 'Can look');

  // Theo is told, and puts it on the board.
  await theo.takeShared('todo', 'Todo', mira);
  const milk = theo.inside('todo', mira).getByRole('checkbox', { name: 'Milk' });
  await expect(milk).toBeDisabled();

  const window = await mira.sharing('todo', 'Todo');
  await window.getByRole('combobox', { name: 'What Theo may do' }).selectOption('edit');
  await expect(milk).toBeEnabled();
  // Another person's tile takes presses only after one that says so.
  await putToUse(theo.tile('todo', mira));
  await milk.click();
  await expect(mira.inside('todo').getByRole('checkbox', { name: 'Milk' })).toHaveCount(0);

  await window.getByRole('button', { name: 'Stop sharing with Theo' }).click();
  await expect(theo.tile('todo', mira)).toHaveAttribute('data-state', 'not-shared');
  await expect(theo.tile('todo', mira).locator('iframe')).toHaveCount(0);
});

test('a public link shows one tile, live, to anybody who has it, until it is revoked', async ({ journey }) => {
  const mira = await journey.arrives('Mira');
  await mira.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
  await mira.closeChat();
  const window = await mira.sharing('todo', 'Todo');
  await window.getByRole('button', { name: 'Create public link' }).click();
  const field = window.getByRole('textbox', { name: 'Public link' });
  await expect(field).toHaveValue(/\/p\//);
  const link = await field.inputValue();
  await window.getByRole('button', { name: 'Close', exact: true }).click();

  const stranger = await journey.stranger();
  await stranger.page.goto(link);
  await expect(stranger.page.locator('.public-by')).toContainText('Shared by Mira');
  await mira.ask('assistant', 'We are out of milk', 'adds-milk.sh');
  await expect(stranger.page.frameLocator('.tile-public iframe').getByRole('checkbox', { name: 'Milk' })).toBeDisabled();
  expect(await stranger.page.content()).not.toContain(mira.handle);

  await mira.closeChat();
  await (await mira.sharing('todo', 'Todo')).getByRole('button', { name: 'Revoke' }).click();
  await expect(stranger.page.getByRole('heading', { name: 'This link doesn\'t work' })).toBeVisible();
});
