// What people have is still there, whatever happens to the server or to their own connection. An
// entry that is ticked off leaves the list on the board; the opened tile keeps it.

import { putToUse } from '../../support/press.ts';
import { tileMenuEntry } from '../../support/menu.ts';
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

test('a server is lost: a new one gets back everyone, what they had and what that was before, from the last backup', async ({ journey }) => {
  const lost = await journey.anotherTilee('lost');
  const [mira, theo] = await Promise.all([journey.arrives('Mira', { at: lost }), journey.arrives('Theo', { at: lost })]);
  await mira.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
  await mira.ask('assistant', 'We are out of milk', 'adds-milk.sh');
  await mira.closeChat();
  await mira.share('todo', 'Todo', theo, 'Can tick and add');
  await theo.takeShared('todo', 'Todo', mira);
  const milk = mira.inside('todo').getByRole('checkbox', { name: 'Milk' });
  const theirMilk = theo.inside('todo', mira).getByRole('checkbox', { name: 'Milk' });
  await putToUse(theo.tile('todo', mira));
  await theirMilk.click();
  await expect(milk).toHaveCount(0);
  const backup = await lost.backup(test.info().outputPath('backup'));
  await mira.ask('assistant', 'We are out of milk again', 'adds-milk.sh');
  await expect(milk).toBeVisible();

  await lost.close();
  const found = await journey.anotherTilee('lost');
  await found.restore(backup, [mira.handle, theo.handle]);

  for (const person of [mira, theo]) {
    await person.page.goto(found.url);
    await person.signIn();
    await person.live();
  }
  // As it was when the backup was made: the milk is ticked off, and that it came again is lost.
  await expect(mira.tile('todo').locator('iframe')).toBeVisible();
  await expect(milk).toHaveCount(0);
  // What was said stands in the chat, up to the backup.
  const said = (await mira.chat('assistant')).locator('.chat-msg');
  await expect(said.and(mira.page.locator('[data-role="user"]'))).toHaveText([/We are out of milk/]);
  await expect(said.and(mira.page.locator('[data-role="agent"]'))).toHaveCount(1);
  await mira.closeChat();
  // What was there before Theo ticked it is kept too, and comes back on both boards.
  await (await tileMenuEntry(mira.tile('todo'), 'History')).click();
  const contents = mira.page.getByRole('dialog', { name: 'History of “Todo”' }).getByRole('region', { name: 'Contents' });
  await expect(contents.locator('[data-current]')).toContainText(theo.name);
  await contents.getByRole('button', { name: /^Bring this back: / }).first().click();
  await mira.page.keyboard.press('Escape');
  await expect(milk).toBeVisible();
  await expect(theirMilk).toBeVisible();
  // And the server is one to live on: a change by one is seen by the other.
  await milk.click();
  await expect(theirMilk).toHaveCount(0);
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
