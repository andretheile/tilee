// Settings, Accounts, end to end: an administrator finds the entry by the settings' search, sees every
// account with its e-mail address, filters a long list, and deletes a person with the page account
// only that person managed, as the admin command does, after its refusal without the page account;
// the administrator's own row and another person's settings have no such thing; the switch "Builder"
// in a person's row, off and on again. And the entry on a
// phone, where nothing sticks out of the window.

import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import { test } from '../support/browser.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { createAccount, expect, PASSWORD, signIn } from '../support/server.ts';
import { openSetting, openSettings, readHint, settingsEntry, settingsList, settingsWindow } from '../support/menu.ts';

/** A hub whose administrator is "chief", with anna (an address, a page account of her own) and ben, and `more` people besides. */
async function accountsHub(browser: Browser, more: number, options: Parameters<Browser['newContext']>[0] = {}) {
  const { hub, stop } = await startServerHub({ ADMINS: 'chief', MAX_WORKSPACES: '30' });
  const contexts: BrowserContext[] = [];
  try {
    await createAccount(hub, 'chief', 'Chief Admin');
    await createAccount(hub, 'anna', 'Anna Example');
    await createAccount(hub, 'ben', 'Ben Example');
    for (let i = 1; i <= more; i++) await createAccount(hub, `person${i}`, `Person ${i}`);
    hub.admin('page-account', 'annaclub', '--manager', 'anna', '--name', 'Anna Club');
    setAddress(hub, 'anna', 'anna@example.org');
    const context = await browser.newContext({ baseURL: hub.url, ...options });
    contexts.push(context);
    await signIn(context, hub, 'chief');
    const page = await context.newPage();
    return {
      hub,
      page,
      async other(handle: string): Promise<Page> {
        const another = await browser.newContext({ baseURL: hub.url });
        contexts.push(another);
        await signIn(another, hub, handle);
        return another.newPage();
      },
      stop: async () => {
        for (const c of contexts) await c.close();
        await stop();
      },
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

/** A confirmed address, as the hub keeps one once its code was typed. */
function setAddress(hub: ServerHub, handle: string, address: string): void {
  const db = new DatabaseSync(path.join(hub.dataDir, 'hub.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.prepare('INSERT INTO account_addresses (user_id, address, display, verified_at) VALUES ((SELECT id FROM users WHERE handle = ?), ?, ?, ?)').run(handle, address, address, new Date().toISOString());
  } finally {
    db.close();
  }
}

/** Whether the hub has switched the person's builder off. */
function builderOff(hub: ServerHub, handle: string): boolean {
  const db = new DatabaseSync(path.join(hub.dataDir, 'hub.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    return (db.prepare('SELECT builder_off_at FROM users WHERE handle = ?').get(handle) as { builder_off_at: string | null }).builder_off_at !== null;
  } finally {
    db.close();
  }
}

/** Opens a row of the list onto what is known of the account and what can be done with it. */
async function unfold(row: Locator): Promise<void> {
  await row.locator('.account-details > summary').click();
}

async function openAccounts(page: Page) {
  await page.goto('/');
  await openSetting(page, 'Accounts', { exact: true });
  const dialog = page.getByRole('dialog', { name: 'Accounts' });
  await expect(dialog.getByTestId('accounts')).toBeVisible();
  return dialog;
}

test('an administrator finds every account with its address, filters them, and deletes a person with their page account', async ({ browser }) => {
  const world = await accountsHub(browser, 8);
  const { page } = world;
  try {
    // Found by the settings' search, by its words.
    await page.goto('/');
    await openSettings(page);
    await settingsWindow(page).getByRole('searchbox', { name: 'Search the settings' }).fill('mail address');
    await expect(settingsList(page).getByRole('link', { name: 'Accounts', exact: true })).toBeVisible();
    // "admin" finds the section's entries, and only them.
    await settingsWindow(page).getByRole('searchbox', { name: 'Search the settings' }).fill('admin');
    await expect(settingsList(page).locator('.settings-entry-name')).toHaveText(['Server AI', 'Accounts', 'New accounts']);

    const dialog = await openAccounts(page);
    const list = dialog.getByRole('list', { name: 'Accounts' });
    // 12 accounts: chief, anna, ben, 8 more, the page account.
    // How many there may be is said once few are left.
    await expect(dialog.getByText('of 1,000')).toHaveCount(0);
    await expect(list.locator('.account-row')).toHaveCount(12);
    const anna = list.locator('.account-row[data-handle="anna"]');
    // A row opens onto what is known of the account.
    await expect(anna.getByTestId('account-address')).toBeHidden();
    await unfold(anna);
    await expect(anna.getByTestId('account-address')).toHaveText('anna@example.org');
    await expect(anna).toContainText('Invited with the admin command');
    await expect(list.locator('.account-row[data-handle="ben"]').getByTestId('account-address')).toHaveText('No e-mail address');
    await expect(list.locator('.account-row[data-handle="annaclub"]')).toContainText('Page account, managed by @anna');
    // Newest first: the page account was made last.
    await expect(list.locator('.account-row').first()).toHaveAttribute('data-handle', 'annaclub');
    // One's own row says so, and has no Delete.
    const own = list.locator('.account-row[data-handle="chief"]');
    await expect(own.locator('summary')).toContainText('You');
    await expect(own.locator('summary')).toContainText('Administrator');
    await unfold(own);
    await expect(own.getByRole('button', { name: /^Delete/ })).toHaveCount(0);

    // The switch "Builder": in every person's row, the administrator's own too; a page account has none.
    expect(await readHint(own, 'Builder for @chief')).toBe('With the builder off, a person works with the assistant only: nobody makes or changes tiles for them. Their tiles, data and the builder’s conversation stay.');
    await expect(own.getByRole('switch', { name: 'Builder for @chief' })).toBeChecked();
    await expect(list.locator('.account-row[data-handle="annaclub"]').getByRole('switch')).toHaveCount(0);
    const benSwitch = list.locator('.account-row[data-handle="ben"]').getByRole('switch', { name: 'Builder for @ben' });
    await unfold(list.locator('.account-row[data-handle="ben"]'));
    await benSwitch.click();
    await expect(benSwitch).not.toBeChecked();
    expect(builderOff(world.hub, 'ben')).toBe(true);
    await benSwitch.click();
    await expect(benSwitch).toBeChecked();
    expect(builderOff(world.hub, 'ben')).toBe(false);

    // The filter: by a part of a handle, a name or an address.
    const filter = dialog.getByLabel('Find an account');
    await filter.fill('example.org');
    await expect(list.locator('.account-row')).toHaveCount(1);
    await filter.fill('anna');
    await expect(list.locator('.account-row')).toHaveCount(2);

    // Delete anna: what goes with her, then the refusal without her page account, then with it.
    await anna.getByRole('button', { name: 'Delete the account @anna' }).click();
    const panel = anna.getByTestId('account-delete');
    await expect(panel.getByTestId('account-delete-pages')).toContainText('@annaclub');
    await expect(panel).toContainText('anna@example.org gets one mail that says the person who runs this server deleted the account.');
    await panel.getByLabel('Current password').fill(PASSWORD);
    await panel.getByLabel('Type the handle again').fill('anna');
    await panel.getByRole('button', { name: 'Delete @anna for good' }).click();
    await expect(panel.getByRole('alert')).toHaveText(
      'Refused: @anna is the last manager of the page accounts annaclub, which would be deleted with it. Choose to delete them too, or give them another manager first.',
    );
    await panel.getByLabel('Delete these page accounts too').check();
    await panel.getByRole('button', { name: 'Delete @anna for good' }).click();
    await expect(dialog.getByTestId('account-deleted')).toHaveText('@anna is being deleted. The server carries it out now.');
    // The hub finishes it within seconds; the list, loaded again, no longer has her.
    await expect(async () => {
      await page.reload();
      await expect(page.getByRole('dialog', { name: 'Accounts' }).locator('.account-row[data-handle="ben"]')).toBeVisible();
      await expect(page.getByRole('dialog', { name: 'Accounts' }).locator('.account-row[data-handle="anna"], .account-row[data-handle="annaclub"]')).toHaveCount(0);
    }).toPass({ timeout: 20_000 });

    // Another person has no such entry, and the hub gives them nothing.
    const ben = await world.other('ben');
    await ben.goto('/');
    await expect(await settingsEntry(ben, 'Accounts', { exact: true })).toHaveCount(0);
    expect((await ben.request.get('/api/admin/accounts')).status()).toBe(403);
  } finally {
    await world.stop();
  }
});

test('the Accounts entry on a phone: every row and the deletion fit the window', async ({ browser }) => {
  const world = await accountsHub(browser, 0, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const { page } = world;
  try {
    const dialog = await openAccounts(page);
    const anna = dialog.locator('.account-row[data-handle="anna"]');
    // The switch "Builder" is in the row once it is opened, and works with a tap.
    await unfold(anna);
    const builder = anna.getByRole('switch', { name: 'Builder for @anna' });
    await expect(builder).toBeVisible();
    await anna.locator('.page-switch').tap();
    await expect(builder).not.toBeChecked();
    await anna.getByRole('button', { name: 'Delete the account @anna' }).click();
    await expect(anna.getByTestId('account-delete-pages')).toBeVisible();
    const fits = await page.evaluate(() => {
      const box = document.querySelector('dialog[open]')!;
      const wide = [...box.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 0.5);
      return { scroll: document.documentElement.scrollWidth, width: window.innerWidth, wide: wide.map((el) => el.className) };
    });
    expect(fits.scroll).toBeLessThanOrEqual(fits.width);
    expect(fits.wide).toEqual([]);
    await anna.getByRole('button', { name: 'Cancel' }).click();
    await expect(anna.getByTestId('account-delete')).toHaveCount(0);
  } finally {
    await world.stop();
  }
});
