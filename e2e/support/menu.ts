// The account menu (the button with the initials at the top of the board) and the settings window it
// opens. The menu holds "Settings", "First steps", the help links and "Sign out"; the window lists
// every setting. The tests reach an entry as a person does: open the menu, press "Settings", press
// the entry in the window's list. This is the one place that knows how, and of the bell's notices
// panel too.

import { expect, type Locator, type Page } from '@playwright/test';

/** The open account menu; opened first when it is closed. */
export async function accountMenu(page: Page): Promise<Locator> {
  const button = page.locator('.account-button');
  const menu = page.locator('.account .menu');
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
  await expect(menu).toBeVisible();
  return menu;
}

/** The settings window, in any language. */
export function settingsWindow(page: Page): Locator {
  return page.locator('dialog.settings-dialog');
}

/** The window's list of entries. */
export function settingsList(page: Page): Locator {
  return settingsWindow(page).locator('nav.settings-nav');
}

/** The open settings window; opened from the account menu first when it is closed. */
export async function openSettings(page: Page): Promise<Locator> {
  const window = settingsWindow(page);
  // A page loaded at a settings address opens the window by itself (a reload with the window open):
  // wait for that window, where a look this early would find none yet and reach for the menu under it.
  if (/^\/settings(\/|$)/.test(new URL(page.url()).pathname)) await expect(window).toBeVisible();
  if (!(await window.isVisible())) {
    const menu = await accountMenu(page);
    await menu.locator('.menu-item', { has: page.locator('.menu-item-name') }).first().click();
    await expect(window).toBeVisible();
    // Measured after the window's opening has played, at its own size.
    await window.evaluate((dialog) => Promise.all(dialog.getAnimations({ subtree: true }).map((animation) => animation.finished)));
  }
  return window;
}

/**
 * An entry of the settings window's list, `name` as `getByRole` takes it, the window opened first
 * (and, at a phone's width, back at its list).
 * An entry the window does not have is returned as it is, so that `toHaveCount(0)` says so.
 */
export async function settingsEntry(page: Page, name: string | RegExp, options: { exact?: boolean } = {}): Promise<Locator> {
  const window = await openSettings(page);
  // At a phone's width an entry fills the window: back to the list first.
  const back = window.locator('.settings-back');
  if (await back.isVisible()) {
    await back.click();
    await expect(window).toHaveAttribute('data-view', 'list');
  }
  return settingsList(page).getByRole('link', { name, exact: options.exact });
}

/** Opens the settings window at the entry `name`, as a person does through the account menu. */
export async function openSetting(page: Page, name: string | RegExp, options: { exact?: boolean } = {}): Promise<Locator> {
  await (await settingsEntry(page, name, options)).click();
  return settingsWindow(page);
}

/** Opens the setting "Agent sign-in"; its dialog, once shown. */
export async function openAgents(page: Page): Promise<Locator> {
  await openSetting(page, 'Agent sign-in');
  const dialog = page.getByRole('dialog', { name: 'Agent sign-in' });
  await expect(dialog).toBeVisible();
  return dialog;
}

/**
 * The checks of how agent `name` is kept from its own login, on the agent page `dialog`: under its
 * "Details", opened first where they are closed.
 */
export async function agentChecks(dialog: Locator, name: string): Promise<Locator> {
  const details = dialog.getByTestId('agents-details');
  if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) await details.locator('summary').click();
  return dialog.locator(`[data-checks-agent="${name}"]`).getByTestId('separation');
}

/** Opens the account menu and presses its entry `name`: "Settings", "First steps", a help link, "Sign out". */
export async function chooseInMenu(page: Page, name: string | RegExp, options: { exact?: boolean } = {}): Promise<void> {
  const menu = await accountMenu(page);
  await menu.getByRole('menuitem', { name, exact: options.exact }).click();
}

/** An entry of the account menu, the menu opened first. */
export async function menuEntry(page: Page, name: string | RegExp, options: { exact?: boolean } = {}): Promise<Locator> {
  const menu = await accountMenu(page);
  return menu.getByRole('menuitem', { name, exact: options.exact });
}

/**
 * The board's history, the last section of Settings, Look: the window opened at Look as a person
 * does, and the section scrolled into view. `look`: the entry's name in the page's language.
 */
export async function boardHistory(page: Page, look = 'Look'): Promise<Locator> {
  const window = await openSetting(page, look, { exact: true });
  const section = window.getByTestId('board-history');
  await section.scrollIntoViewIfNeeded();
  return section;
}

/** Presses the entry `name` of the top bar's "More", in any language. */
export async function chooseInMore(page: Page, name: string | RegExp, options: { exact?: boolean } = {}): Promise<void> {
  await page.locator('.board-bar .topbar-more-button').click();
  await page.locator('.topbar-more-menu').getByRole('menuitem', { name, exact: options.exact }).click();
}

/** An entry of the top bar's "More", the menu opened first. */
export async function moreEntry(page: Page, name: string | RegExp, options: { exact?: boolean } = {}): Promise<Locator> {
  const menu = page.locator('.topbar-more-menu');
  if (!(await menu.isVisible())) await page.locator('.board-bar .topbar-more-button').click();
  return menu.getByRole('menuitem', { name, exact: options.exact });
}

/** The notices panel, opened from the bell in the top bar first when it is closed. */
export async function openNotices(page: Page): Promise<Locator> {
  const panel = page.getByTestId('notices-panel');
  if (!(await panel.isVisible())) await page.getByTestId('notices-button').click();
  await expect(panel).toBeVisible();
  return panel;
}

/** The entries of one kind in the notices panel (`job-failed`, `signin`, …). */
export function noticeOf(panel: Locator, kind: string): Locator {
  return panel.locator(`.notice[data-kind="${kind}"]`);
}

/** Waits until the hub lists the account's workspace as offline among its notices, or no more. */
export async function workspaceOffline(page: Page, offline: boolean, timeout = 10_000): Promise<void> {
  const listed = async () => {
    const res = await page.request.get('/api/notices');
    return res.ok() && ((await res.json()) as { notices: { kind: string }[] }).notices.some((n) => n.kind === 'workspace-offline');
  };
  await expect.poll(listed, { timeout }).toBe(offline);
}

/**
 * The open menu of a tile, its three dots pressed first when it is closed. `tile` is the tile's
 * element, or an opened tile's sheet. Its bar holds only full screen and these dots: everything else
 * there is to do with a tile is an entry here.
 */
export async function tileMenu(tile: Locator): Promise<Locator> {
  const button = tile.locator('.tile-menu-button').first();
  if ((await button.getAttribute('aria-expanded')) !== 'true') {
    // On the screen first: the menu closes on a scroll, and a scroll for the press may come after it.
    await button.scrollIntoViewIfNeeded();
    await tile.page().waitForTimeout(100);
    await button.click();
  }
  const menu = tile.page().locator('.tile-menu-popover[role="menu"]');
  await expect(menu).toBeVisible();
  return menu;
}

/** An entry of a tile's menu, `name` as `getByRole` takes it, the menu opened first. */
export async function tileMenuEntry(tile: Locator, name: string | RegExp, options: { exact?: boolean } = {}): Promise<Locator> {
  return (await tileMenu(tile)).getByRole('menuitem', { name, exact: options.exact });
}
