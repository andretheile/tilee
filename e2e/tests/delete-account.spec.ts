// Deleting an account in the browser: a person deletes their account
// in the settings, with the page account that goes with them, and one they manage with its owner,
// which stays without them (nothing is handed to anyone); the sign-in
// page says so, nobody signs in to it afterwards, and its handle is not free. And a page account
// deleted alone, where page accounts are made, at a phone's width.

import { createAccount, expect, PASSWORD, test, uniqueHandle } from '../support/server.ts';
import { openSetting } from '../support/menu.ts';

test('a person deletes their account in the settings, cannot sign in afterwards, and their handle is not free', async ({ world, server }) => {
  const quentin = await world.user('quentin', { name: 'Quentin Example' });
  const page = quentin.page;
  const headers = { origin: server.url, 'content-type': 'application/json' };
  const club = uniqueHandle('chessclub');
  expect((await page.request.post('/api/page-accounts', { headers, data: { handle: club, name: 'Chess Club' } })).status()).toBe(201);
  // Rosa made a page account and added him: she is its owner, and he cannot remove her.
  const rosa = await world.user('rosa', { name: 'Rosa Example' });
  const books = uniqueHandle('bookclub');
  expect((await rosa.page.request.post('/api/page-accounts', { headers, data: { handle: books, name: 'Book Club' } })).status()).toBe(201);
  expect((await rosa.page.request.put(`/api/page-accounts/${books}/managers/${quentin.handle}`, { headers })).status()).toBe(200);
  expect((await page.request.delete(`/api/page-accounts/${books}/managers/${rosa.handle}`, { headers })).status()).toBe(403);

  await page.goto('/');
  await openSetting(page, 'Look');
  const dialog = page.locator('.settings-dialog');
  await openSetting(dialog.page(), 'Download and delete');
  await expect(dialog.getByRole('heading', { name: 'Download and delete', level: 2 })).toBeVisible();
  const section = dialog.getByTestId('delete-account');
  await expect(section).not.toContainText('What goes');
  // With the keyboard: the button opens the form, the password has the focus, and the last button
  // waits for the handle typed again.
  await section.getByRole('button', { name: 'Delete account' }).focus();
  await page.keyboard.press('Enter');
  const password = section.getByLabel('Current password');
  await expect(password).toBeFocused();
  // What goes is said before it is done, with the form.
  await expect(section).toContainText('What goes');
  await expect(section).toContainText('What does not go');
  await expect(section).toContainText(`Nobody, you included, can take the handle @${quentin.handle} for 12 months.`);
  // The page account whose only manager he is goes with him, and the page names it first.
  await expect(section.getByTestId('delete-page-accounts')).toContainText(`Chess Club (@${club})`);
  await expect(section.getByTestId('delete-page-accounts')).not.toContainText('Book Club');
  await expect(section).toContainText('The page accounts you manage with others stay, without you.');
  await expect(section).not.toContainText('goes back to');
  await page.keyboard.type('not the password at all');
  const last = section.getByRole('button', { name: 'Delete my account for good' });
  await expect(last).toBeDisabled();
  await page.keyboard.press('Tab');
  await page.keyboard.type(`${quentin.handle}x`);
  await expect(last).toBeDisabled();
  await section.getByLabel('Type the handle again').fill(quentin.handle);
  // A wrong password is said in the form and signs nobody out.
  await last.click();
  await expect(section.getByRole('alert')).toHaveText('The password is wrong.');
  await expect(dialog).toBeVisible();

  await password.fill(PASSWORD);
  await page.keyboard.press('Enter');
  // Signed out, on the sign-in page, which says it once.
  await expect(page.getByTestId('account-deleted')).toHaveText(`Your account @${quentin.handle} was deleted.`);
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();

  // Nobody signs in to it.
  await page.getByLabel('Handle').fill(quentin.handle);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByTestId('account-deleted')).toBeVisible();
  expect((await page.request.get('/api/me')).status()).toBe(401);

  // Its handle and its page account's are not free: an invitation cannot take them.
  await expect(createAccount(server, quentin.handle)).rejects.toThrow(/could not create .*: 409/);
  await expect(createAccount(server, club)).rejects.toThrow(/could not create .*: 409/);
  // The book club is Rosa's, without him.
  const hers = await rosa.page.request.get('/api/page-accounts');
  expect(((await hers.json()) as { accounts: { handle: string; managers: { handle: string }[] }[] }).accounts.map((a) => [a.handle, a.managers.map((m) => m.handle)])).toEqual([[books, [rosa.handle]]]);
});

test('its only manager deletes a page account where page accounts are made, at a phone\'s width', async ({ world, server }) => {
  const alice = await world.user('alice', { name: 'Alice Example', viewport: { width: 390, height: 844 } });
  const page = alice.page;
  const headers = { origin: server.url, 'content-type': 'application/json' };
  const garden = uniqueHandle('garden');
  expect((await page.request.post('/api/page-accounts', { headers, data: { handle: garden, name: 'Community Garden' } })).status()).toBe(201);

  await page.goto('/');
  await openSetting(page, 'Page accounts');
  const dialog = page.getByRole('dialog', { name: 'Page accounts' });
  const card = dialog.locator(`.page-account[data-account="${garden}"]`);
  await card.getByRole('button', { name: 'Delete Community Garden' }).click();
  const form = card.getByTestId('delete-page-account');
  await expect(form).toContainText(`Nobody can take the handle @${garden} for 12 months.`);
  await form.getByLabel('Current password').fill(PASSWORD);
  await form.getByLabel('Type the handle again').fill(garden);
  // Nothing of the form is wider than the phone.
  const overflow = await dialog.evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await form.getByRole('button', { name: 'Delete Community Garden for good' }).click();
  await expect(card).toHaveCount(0);
  // Alice stays signed in, with her board.
  expect((await page.request.get('/api/me')).status()).toBe(200);
  await expect(createAccount(server, garden)).rejects.toThrow(/could not create .*: 409/);
});
