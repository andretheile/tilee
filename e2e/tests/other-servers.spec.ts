// A tile shared between two whole Tilee servers, by two people who each see only their own: offered
// after a second look, taken, followed live, given back or taken back, with a server that is away for a
// while. What a server that misbehaves gets is in other-servers-rogue.spec.ts, and every rule between
// servers in crates/servers and e2e/api/sharing/other-servers*.test.ts.

import type { Locator, Page } from '@playwright/test';
import { starters } from '../../gallery/starters.mjs';
import { G } from '../support/german.ts';
import { expect, test } from '../support/internet.ts';
import { openNotices, tileMenuEntry } from '../support/menu.ts';
import { apiCall, boardFiles, frame, pinned, type World } from '../support/server.ts';

const TASKS = { items: [{ id: 'a', text: 'Water the plants', done: false }] };
/** The time for something to come from the other server by itself; a message that finds it away is sent again after 10 seconds. */
const COMES = { timeout: 15_000 };

/** Anna's board: her to-do alone, so that nothing above it moves it while the page loads. */
const withTodo = (): Record<string, string> => ({
  ...boardFiles(1),
  'board.json': JSON.stringify({ version: 1, title: 'Anna', pinned: [{ widget: 'todo', x: 0, y: 0, w: 4, h: 4 }] }),
  'widgets/todo/index.html': starters().todo!.pages.en,
  'widgets/todo/widget.json': JSON.stringify({ version: 1, title: 'To-do', de: { title: 'Aufgaben' }, size: { w: 4, h: 4 } }),
});

type Options = { viewport?: { width: number; height: number }; touch?: boolean };

async function twoPeople(here: World, there: World, prefix: string, options: Options = {}) {
  const anna = await here.user(`${prefix}anna`, { name: 'Anna Example', files: withTodo, ...options });
  await anna.runner.putData('todo', TASKS);
  const mira = await there.user(`${prefix}mira`, { name: 'Mira Example', ...options });
  return { anna, mira, address: `${mira.handle}@mira.test`, ref: `@${anna.handle}@anna.test/todo` };
}

async function openShare(page: Page, title = 'To-do'): Promise<Locator> {
  await (await tileMenuEntry(page.locator(pinned('todo')), 'Share')).click();
  const dialog = page.getByRole('dialog', { name: `Share “${title}”` });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Anna shares her to-do with Mira's address, both steps. */
async function offer(page: Page, address: string): Promise<Locator> {
  await page.goto('/');
  const dialog = await openShare(page);
  await dialog.getByRole('textbox', { name: 'Name or handle' }).fill(`@${address}`);
  await dialog.getByRole('button', { name: 'Share', exact: true }).click();
  await dialog.getByRole('button', { name: 'Yes, share it' }).click();
  await expect(dialog.locator('.share-told')).toHaveText(`Offered to @${address}. They see it once they take it.`);
  return dialog;
}

const row = (dialog: Locator, address: string) => dialog.locator(`.share-person-row[data-handle="${address}"]`);
const offers = (page: Page) => page.getByRole('region', { name: 'Offered from other servers' });

test('a tile goes to somebody on another server: looked at twice, taken there, live, and taken back', async ({ here, there }) => {
  test.setTimeout(90_000);
  const { anna, mira, address, ref } = await twoPeople(here, there, 'os1');
  await anna.page.goto('/');
  const dialog = await openShare(anna.page);
  await dialog.getByRole('textbox', { name: 'Name or handle' }).fill(`@${address}`);
  // Ticking is for people on this server; the window says so before anything is asked.
  await expect(dialog.getByRole('radio', { name: 'Can tick and add' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Share', exact: true }).click();

  // The second look: what, with whom, how, and where. "No" shares nothing.
  const confirm = dialog.getByTestId('far-confirm');
  await expect(confirm.getByRole('heading', { name: 'Share with somebody on another server?' })).toBeFocused();
  await expect(confirm.locator('dd')).toHaveText(['To-do', `@${address}`, 'look, and change nothing', /^mira\.test unproven/]);
  await expect(confirm).toContainText('The person who runs mira.test can read what is in this tile too.');
  await confirm.getByRole('button', { name: 'No' }).click();
  await expect(confirm).toHaveCount(0);
  await expect(dialog.getByRole('textbox', { name: 'Name or handle' })).toBeFocused();
  await expect(row(dialog, address)).toHaveCount(0);

  await anna.page.keyboard.type(`@${address}`);
  await dialog.getByRole('button', { name: 'Share', exact: true }).click();
  await confirm.getByRole('button', { name: 'Yes, share it' }).click();
  await expect(row(dialog, address)).toHaveAttribute('data-state', 'offered');
  await expect(anna.page.locator(`${pinned('todo')} .share-badge`)).toHaveAttribute('title', `Shared with @${address}.`);

  // Mira hears of it on her own server, and sees nothing of the tile before she takes it.
  await mira.page.goto('/');
  const notice = (await openNotices(mira.page)).locator('.notice', { hasText: 'To-do' });
  await expect(notice).toContainText('Anna Example offers you “To-do”', COMES);
  await expect(notice).toContainText(`From @${anna.handle}@anna.test. anna.test can’t prove that it runs an unchanged Tilee.`);
  await notice.getByRole('button', { name: 'Look at it' }).click();
  await expect(mira.page.locator(`article.tile[data-widget="${ref}"]`)).toHaveCount(0);
  await offers(mira.page).getByRole('button', { name: 'Take “To-do”' }).click();

  // It is among what is shared with her, marked with its server, and cannot be changed.
  const tile = mira.page.locator(`article.tile[data-widget="${ref}"]`);
  await expect(tile).toBeVisible(COMES);
  await expect(tile).toHaveAttribute('data-access', 'view');
  await expect(tile.locator('.unproven')).toBeVisible();
  await expect(tile.frameLocator('iframe').getByText('Water the plants').filter({ visible: true })).toBeVisible();
  await expect(offers(mira.page)).toHaveCount(0);
  await expect(row(dialog, address)).toContainText('Mira Example', COMES);
  await expect(row(dialog, address)).toHaveAttribute('data-state', 'accepted');

  // On her board it follows what Anna writes, without a reload.
  await mira.runner.commit('With the tile of Anna', { ...boardFiles(1), 'board.json': JSON.stringify({ version: 1, title: 'Mira', pinned: [{ widget: ref, x: 0, y: 0, w: 4, h: 4 }] }) });
  await mira.page.goto('/');
  await expect(frame(mira.page, ref).getByText('Water the plants').filter({ visible: true })).toBeVisible();
  await anna.runner.putData('todo', { items: [...TASKS.items, { id: 'b', text: 'Call the plumber', done: false }] });
  await expect(frame(mira.page, ref).getByText('Call the plumber').filter({ visible: true })).toBeVisible(COMES);
  // Its own address opens it.
  await mira.page.locator(pinned(ref)).getByRole('button', { name: 'Open To-do', exact: true }).click();
  await expect(mira.page).toHaveURL(`https://mira.test/shared/${anna.handle}@anna.test/todo`);
  await expect(mira.page.locator('dialog.tile-sheet[open]').getByRole('heading', { name: 'To-do' })).toBeVisible();
  await mira.page.goBack();

  // Anna takes it back: gone there, and both keep that it was.
  await row(dialog, address).getByRole('button', { name: `Stop sharing with Mira Example (@${address})` }).click();
  await expect(row(dialog, address)).toHaveCount(0);
  await expect(mira.page.locator(pinned(ref))).toHaveAttribute('data-state', 'not-shared', COMES);
  await expect(mira.page.locator(pinned(ref))).toContainText('Anna Example stopped sharing “To-do”');
  await anna.page.goto('/lists');
  await expect(anna.page.getByRole('region', { name: 'With other servers' }).getByRole('listitem')).toContainText([`To-do to Mira Example (@${address})`]);
  await expect(anna.page.getByRole('region', { name: 'With other servers' })).toContainText('you stopped it');
  await mira.page.goto('/lists');
  await expect(mira.page.getByRole('region', { name: 'With other servers' })).toContainText(`To-do from Anna Example (@${anna.handle}@anna.test)`);
  await expect(mira.page.getByRole('region', { name: 'With other servers' })).toContainText('they stopped it');
});

test('an offer is declined, and a taken tile is given back; Anna sees both', async ({ here, there }) => {
  test.setTimeout(90_000);
  const { anna, mira, address, ref } = await twoPeople(here, there, 'os2');
  const dialog = await offer(anna.page, address);
  await mira.page.goto('/shared');
  await offers(mira.page).getByRole('button', { name: 'Decline “To-do”' }).click(COMES);
  await expect(offers(mira.page)).toHaveCount(0);
  await expect(row(dialog, address)).toHaveCount(0, COMES);

  // She may be offered it again.
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await offer(anna.page, address);
  await offers(mira.page).getByRole('button', { name: 'Take “To-do”' }).click(COMES);
  const tile = mira.page.locator(`article.tile[data-widget="${ref}"]`);
  await expect(tile).toBeVisible(COMES);
  await mira.page.getByRole('button', { name: 'Give “To-do” back to Anna Example' }).click();
  await mira.page.getByRole('button', { name: 'Give it back' }).click();
  await expect(tile).toHaveCount(0);
  await expect(row(anna.page.getByRole('dialog'), address)).toHaveCount(0, COMES);
  await anna.page.goto('/lists');
  const record = anna.page.getByRole('region', { name: 'With other servers' }).getByRole('listitem');
  await expect(record).toHaveCount(2);
  await expect(record.nth(0)).toContainText('they gave it back');
  await expect(record.nth(1)).toContainText('they declined it');
});

test('a server that is away hears of an offer when it is back; a wrong address is told at once', async ({ here, there, internet }) => {
  test.setTimeout(90_000);
  const { anna, mira, address } = await twoPeople(here, there, 'os3');
  await anna.page.goto('/');
  const dialog = await openShare(anna.page);
  const field = dialog.getByRole('textbox', { name: 'Name or handle' });
  await field.fill('@mira@nobody.test');
  await dialog.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('That server didn’t answer as a Tilee that shares with others.');

  await field.fill(`@${address}`);
  await dialog.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(dialog.getByTestId('far-confirm')).toBeVisible();
  internet.plug('mira', false);
  try {
    await dialog.getByRole('button', { name: 'Yes, share it' }).click();
    await expect(row(dialog, address)).toContainText('Their server hasn’t heard about it yet');
  } finally {
    internet.plug('mira', true);
  }
  await expect(row(dialog, address)).toContainText('Hasn’t answered yet', { timeout: 40_000 });
  await mira.page.goto('/shared');
  await expect(offers(mira.page).getByRole('listitem')).toContainText(['To-do']);
});

test('at a phone’s width and in German everything of it can be read and pressed', async ({ here, there, annas, miras }) => {
  test.setTimeout(90_000);
  const phone = { viewport: { width: 360, height: 740 }, touch: true };
  const { anna, mira, address, ref } = await twoPeople(here, there, 'os4', phone);
  expect(await apiCall(anna.page, annas, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  expect(await apiCall(mira.page, miras, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  await anna.page.goto('/');
  await (await tileMenuEntry(anna.page.locator(pinned('todo')), G('Share'))).click();
  const dialog = anna.page.getByRole('dialog', { name: '„Aufgaben“ teilen' });
  await dialog.getByRole('textbox', { name: G('Name or handle') }).fill(`@${address}`);
  await dialog.getByRole('button', { name: G('Share'), exact: true }).click();
  const confirm = dialog.getByTestId('far-confirm');
  await expect(confirm.locator('dd')).toHaveText(['Aufgaben', `@${address}`, G('look, and change nothing'), /^mira\.test nicht nachgewiesen/]);
  await fits(anna.page, confirm);
  await confirm.getByRole('button', { name: G('Yes, share it') }).click();
  await expect(row(dialog, address)).toBeVisible();
  await fits(anna.page, row(dialog, address));
  await mira.page.goto('/shared');
  const offered = mira.page.locator(`[data-offer="${ref}"]`);
  await expect(offered).toBeVisible(COMES);
  await fits(mira.page, offered);
  // Whose it is can be read before anything is pressed: the address is covered by nothing.
  const whose = offered.getByText(`@${anna.handle}@anna.test`);
  expect(await whose.evaluate((el) => [...el.getClientRects()].every((r) => [r.left + 1, r.right - 1].every((x) => document.elementFromPoint(x, r.top + r.height / 2) === el)))).toBe(true);
  await offered.getByRole('button', { name: '„Aufgaben“ annehmen' }).click();
  const tile = mira.page.locator(`article.tile[data-widget="${ref}"]`);
  await expect(tile).toBeVisible(COMES);
  await fits(mira.page, tile);
});

/** Nothing of `part` is wider than the page, and nothing in it is cut at its own edge. */
async function fits(page: Page, part: Locator): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  const box = (await part.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
}
