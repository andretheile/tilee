// What a board is for: a person says what they want, their AI builds it, and it is theirs to use, on
// every device they have.

import { devices } from '@playwright/test';
import { noticeOf, openNotices, settingsWindow } from '../../support/menu.ts';
import { expect, test } from '../support/journey.ts';

test('a list asked for in the chat comes to the board, and is the same one on laptop and phone', async ({ journey }) => {
  const mira = await journey.arrives('Mira');
  await expect(await mira.ask('builder', 'I need a list for shopping', 'builds-a-list.sh')).toContainText('Your list is on the board.');
  await mira.closeChat();
  await expect(mira.inside('todo').getByText('What must not be forgotten?')).toBeVisible();

  const phone = await journey.alsoOn(mira, devices['Pixel 7']);
  await phone.live();
  const list = await mira.open('todo', 'Todo');
  await mira.type(list.getByRole('textbox', { name: 'New task' }), 'Bread');
  await expect(list.getByRole('checkbox', { name: 'Bread' })).not.toBeChecked();
  await mira.close('Todo');

  // Ticked off, it leaves the list on the board; the opened tile keeps it.
  await phone.inside('todo').getByRole('checkbox', { name: 'Bread' }).click();
  await expect(mira.inside('todo').getByRole('checkbox', { name: 'Bread' })).toHaveCount(0);

  // A change to a tile in use keeps what is in it.
  await mira.ask('builder', 'Call it Shopping', 'renames-the-list.sh');
  await mira.closeChat();
  await expect(phone.tile('todo').getByRole('button', { name: 'Open Shopping', exact: true })).toBeVisible();
  await phone.page.reload();
  const kept = await phone.open('todo', 'Shopping');
  await expect(kept.getByRole('checkbox', { name: 'Bread' })).toBeChecked();
});

test('the assistant changes a list and says so in Today; what it proposes to do regularly waits for a yes', async ({ journey }) => {
  const mira = await journey.arrives('Mira');
  await mira.ask('builder', 'I need a list for shopping', 'builds-a-list.sh');
  await expect(await mira.ask('assistant', 'We are out of milk', 'adds-milk.sh')).toContainText('Milk is on your list.');
  await expect(mira.page.locator('section.today .today-line-text')).toHaveText(['Milk is out']);
  await expect(mira.inside('todo').getByRole('checkbox', { name: 'Milk' })).toBeVisible();

  await mira.ask('assistant', 'Remind me of milk all day', 'proposes-a-routine.sh');
  await mira.closeChat();
  const waiting = noticeOf(await openNotices(mira.page), 'routine-proposed');
  await expect(waiting).toContainText('Allow the routine “Milk every hour”?');
  await waiting.getByRole('button', { name: 'Look at it' }).click();
  const settings = settingsWindow(mira.page);
  const run = settings.getByRole('button', { name: 'Run Milk every hour now' });
  await expect(run).toHaveCount(0);
  await settings.getByRole('group', { name: 'Routine “Milk every hour”: needs your answer' }).getByRole('button', { name: 'Allow' }).click();
  await run.click();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(mira.inside('todo').getByRole('checkbox', { name: 'Milk' })).toHaveCount(2, { timeout: 60_000 });
});
