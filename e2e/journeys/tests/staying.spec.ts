// What people have is still there, whatever happens to the server or to their own connection. An
// entry that is ticked off leaves the list on the board; the opened tile keeps it.

import { expect, test } from '../support/journey.ts';

test('an update of the server: an open board comes back by itself, and everything works on', async ({ journey }) => {
  const tilee = await journey.anotherTilee('updated');
  const mira = await journey.arrives('Mira', { at: tilee });
  await mira.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
  await mira.ask('assistant', 'We are out of milk', 'adds-milk.sh');
  await mira.closeChat();
  await mira.page.evaluate(() => Object.assign(window, { neverReloaded: true }));

  await tilee.update();

  await mira.live();
  const milk = mira.inside('todo').getByRole('checkbox', { name: 'Milk' });
  await milk.click();
  await expect(milk).toHaveCount(0);
  // The workspace, which the update left alone, is connected to the new hub.
  await mira.ask('assistant', 'We are out of milk again', 'adds-milk.sh');
  await expect(milk).toBeVisible();
  expect(await mira.page.evaluate(() => 'neverReloaded' in window)).toBe(true);
});

test('a power cut: the server starts again without anybody’s help, with every list as it was', async ({ journey }) => {
  const tilee = await journey.anotherTilee('dark');
  const mira = await journey.arrives('Mira', { at: tilee });
  await mira.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
  await mira.ask('assistant', 'We are out of milk', 'adds-milk.sh');
  await mira.closeChat();
  const milk = mira.inside('todo').getByRole('checkbox', { name: 'Milk' });
  await milk.click();
  await expect(milk).toHaveCount(0);

  await tilee.powerCut();

  await mira.live();
  await mira.page.reload();
  const list = await mira.open('todo', 'Todo');
  await expect(list.getByRole('checkbox', { name: 'Milk' })).toBeChecked();
  await mira.close('Todo');
  await mira.ask('assistant', 'We are out of milk again', 'adds-milk.sh');
  await expect(milk).toBeVisible();
});

test('no network: the board says so, keeps what is ticked meanwhile, and catches up when it is back', async ({ journey }) => {
  const mira = await journey.arrives('Mira');
  await mira.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
  await mira.ask('assistant', 'We are out of milk', 'adds-milk.sh');
  await mira.closeChat();
  const laptop = await journey.alsoOn(mira);
  await laptop.live();

  mira.line.cut();
  await expect(mira.page.locator('.conn')).toHaveAttribute('data-connection', 'reconnecting', { timeout: 60_000 });
  const milk = mira.inside('todo').getByRole('checkbox', { name: 'Milk' });
  const elsewhere = laptop.inside('todo').getByRole('checkbox', { name: 'Milk' });
  await milk.click();
  await expect(milk).toHaveCount(0);
  await expect(elsewhere).not.toBeChecked();

  mira.line.mend();
  await mira.live();
  await expect(elsewhere).toHaveCount(0, { timeout: 60_000 });
  await expect(milk).toHaveCount(0);
});
