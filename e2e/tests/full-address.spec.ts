// The full address of an account (`mira@tilee.example`): it stands in the account menu, its person signs
// in with it, a tile is shared with somebody by it as by their handle, and an address on another server is
// told apart from a handle that nobody has.

import { accountMenu, tileMenuEntry } from '../support/menu.ts';
import { boardFiles, expect, PASSWORD, pinned, test } from '../support/server.ts';

/** The server's name in its people's addresses: the host and port its pages are at. */
const nameOf = (url: string) => new URL(url).host;

test('the account menu names the account as other servers know it, and with that address its person signs in', async ({ world, server }) => {
  const { handle, page } = await world.user('famira', { name: 'Mira Example' });
  const address = `${handle}@${nameOf(server.url)}`;
  await page.goto('/');
  const menu = await accountMenu(page);
  await expect(menu.locator('.menu-handle')).toHaveText(`@${handle}`);
  await expect(menu.locator('.menu-address')).toHaveText(address);
  await expect(menu.locator('.menu-address')).toHaveAttribute('title', 'This account’s name on other servers. It is not an e-mail address.');

  const stranger = await world.anonymous();
  await stranger.goto('/');
  // As a person writes it: with the @ in front, and in any case.
  await stranger.getByLabel('Handle').fill(`@${address.toUpperCase()}`);
  await stranger.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await stranger.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(stranger.getByRole('button', { name: 'Account: Mira Example' })).toBeVisible();
  await expect(stranger.locator(pinned('echo'))).toBeVisible();
});

test('a tile is shared with somebody by their full address, and they see it; an address on another server is said to be one, and shares nothing', async ({ world, server }) => {
  const mira = await world.user('faowner', { name: 'Mira Example' });
  const ref = `@${mira.handle}/echo`;
  const theo = await world.user('fatheo', {
    name: 'Theo Example',
    files: () => ({ ...boardFiles(1), 'board.json': JSON.stringify({ version: 1, title: 'Theo', pinned: [{ widget: ref, x: 0, y: 0, w: 4, h: 4 }] }) }),
  });
  await theo.page.goto('/');
  await expect(theo.page.locator(pinned(ref))).toHaveAttribute('data-state', 'not-shared');

  await mira.page.goto('/');
  await (await tileMenuEntry(mira.page.locator(pinned('echo')), 'Share')).click();
  const dialog = mira.page.getByRole('dialog', { name: /^Share “/ });
  const field = dialog.getByRole('textbox', { name: 'Name or handle' });
  await field.fill(`${theo.handle}@elsewhere.example`);
  await field.press('Enter');
  await expect(dialog.getByRole('alert')).toHaveText('That address is on another server. Here you can only name people who have an account on this one.');
  await expect(dialog.locator('.share-person-row')).toHaveCount(0);

  await field.fill(`${theo.handle}@${nameOf(server.url)}`);
  await field.press('Enter');
  await expect(dialog.locator('.share-told')).toHaveText(`Shared with Theo Example (@${theo.handle}).`);
  await expect(dialog.locator(`.share-person-row[data-handle="${theo.handle}"]`)).toContainText('Theo Example');
  await expect(theo.page.locator(pinned(ref))).toHaveAttribute('data-access', 'view');
});
