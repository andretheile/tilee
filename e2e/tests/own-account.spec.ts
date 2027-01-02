// What a person changes of their own account in the settings: the name that others see, at once wherever the page shows it,
// and the password, with the one they have: everywhere else they are signed out, and here they stay.

import { openSetting, settingsWindow } from '../support/menu.ts';
import { expect, PASSWORD, signIn, test } from '../support/server.ts';

const NEW_PASSWORD = 'another horse battery staple';

test('a new name is saved with its button and stands in the page at once; an empty one cannot be saved, and a name typed is not lost by a wrong press', async ({ world }) => {
  const { page } = await world.user('rename', { name: 'Ada Example' });
  await page.goto('/');
  const dialog = await openSetting(page, 'Your account');
  const part = dialog.getByRole('region', { name: 'Name', exact: true });
  const field = part.getByRole('textbox', { name: 'Name' });
  const save = part.getByRole('button', { name: 'Save' });
  await expect(field).toHaveValue('Ada Example');
  await expect(save).toBeDisabled();
  await field.fill('   ');
  await expect(save).toBeDisabled();

  // Typed and not saved: leaving asks first.
  await field.fill('Ada Lovelace');
  await dialog.getByRole('link', { name: 'Look', exact: true }).click();
  await expect(dialog.getByText('Discard your changes?')).toBeVisible();
  await dialog.getByRole('button', { name: 'Keep editing' }).click();
  await expect(field).toHaveValue('Ada Lovelace');

  await field.press('Enter');
  await expect(part.getByRole('status')).toHaveText('Saved.');
  await expect(save).toBeDisabled();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Account: Ada Lovelace' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Account: Ada Lovelace' })).toBeVisible();
});

test('the password changes with the one there is: a wrong one is said, every other browser is signed out, this one stays, and only the new one signs in', async ({ world, browser, server }) => {
  const { page, handle } = await world.user('repass', { name: 'Ada Example' });
  const elsewhere = await browser.newContext({ baseURL: server.url });
  await page.goto('/');
  // Somebody has a copy of this browser's cookie, and the browser has a second page open.
  const copied = await browser.newContext({ baseURL: server.url, storageState: await page.context().storageState() });
  const beside = await page.context().newPage();
  try {
    expect((await copied.request.get('/api/me')).status()).toBe(200);
    await beside.goto('/');
    await signIn(elsewhere, server, handle);
    const other = await elsewhere.newPage();
    await other.goto('/');
    await expect(other.getByRole('button', { name: 'Account: Ada Example' })).toBeVisible();

    await page.goto('/');
    await openSetting(page, 'Password');
    await expect(settingsWindow(page)).toHaveAccessibleName('Signing in');
    const part = settingsWindow(page).getByRole('region', { name: 'Password', exact: true });
    await part.getByRole('button', { name: 'Change password' }).click();
    // What it does is said before it is done.
    await expect(part).toContainText('You’ll be signed out everywhere else');
    const change = part.getByRole('button', { name: 'Change password' });
    await expect(change).toBeDisabled();
    await part.getByLabel('Current password').fill('not the password at all');
    await part.getByLabel('New password').fill(NEW_PASSWORD);
    await change.click();
    await expect(part.getByRole('alert')).toHaveText('That password isn’t right.');
    await part.getByLabel('Current password').fill(PASSWORD);
    const comeBack = [page, beside].map((one) => one.waitForResponse((answer) => answer.url().endsWith('/api/events') && answer.status() === 200));
    await change.click();
    await expect(part.getByRole('status')).toHaveText('Your new password is set. You’re signed out everywhere else.');

    // The copy is worth nothing now. Both pages here have the new cookie and go on with it.
    expect((await copied.request.get('/api/me')).status()).toBe(401);
    await Promise.all(comeBack);
    await expect(beside.getByRole('button', { name: 'Account: Ada Example' })).toBeVisible();
    await expect(part.getByRole('status')).toBeVisible();

    // Elsewhere the sign-in page; here the board goes on.
    await expect(other.getByRole('button', { name: 'Account: Ada Example' })).toHaveCount(0, { timeout: 15_000 });
    await page.reload();
    await expect(settingsWindow(page)).toHaveAccessibleName('Signing in');

    const signs = (password: string) => elsewhere.request.post('/api/session', { headers: { origin: server.url }, data: { login: handle, password } }).then((answer) => answer.status());
    expect(await signs(PASSWORD)).toBe(401);
    expect(await signs(NEW_PASSWORD)).toBe(200);
  } finally {
    await Promise.all([elsewhere, copied].map((one) => one.close()));
  }
});
