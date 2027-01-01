// The bar's one menu (the button with the initials at the top of the board, a "…" on a board without
// accounts) and the settings window it opens. The menu holds the page's entries (Arrange, View
// published), Help, First steps, and the person's (Settings, Sign out); the window lists every setting.
// The tests reach an entry as a person does: open the menu, press "Settings", press the entry in the
// window's list. This is the one place that knows how, and of the "+" beside the bell (Ready-made,
// Describe it, Shared with me, Taken off the board), of a tile's menu and of the bell's notices panel too.

import { expect, type Locator, type Page } from '@playwright/test';

/** The open bar menu; opened first when it is closed. */
export async function accountMenu(page: Page): Promise<Locator> {
  const button = page.locator('.account > button');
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
  // One that was just closed goes back in the browser's history, and the address follows a moment later:
  // then there is no window to wait for.
  const atSettings = () => /^\/settings(\/|$)/.test(new URL(page.url()).pathname);
  if (atSettings()) await expect.poll(async () => (await window.isVisible()) || !atSettings()).toBe(true);
  if (!(await window.isVisible())) {
    const menu = await accountMenu(page);
    await menu.locator('.menu-item[data-entry="settings"]').click();
    // The window loads soon after the board: opened before that, its frame stands there first.
    await expect(settingsList(page)).toBeVisible();
    // Measured after the window's opening has played, at its own size.
    await window.evaluate((dialog) => Promise.all(dialog.getAnimations({ subtree: true }).map((animation) => animation.finished)));
  }
  return window;
}

/**
 * An entry of the settings window's list, `name` as `getByRole` takes it, the window opened first
 * (and, at a phone's width, back at its list). What stands in an entry beside other things ("Language") is no entry of the
 * list: the search finds it, as a person would.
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
  const search = window.getByRole('searchbox');
  if ((await search.inputValue()) !== '') await search.fill('');
  // What few boards need is folded away under "Advanced".
  const advanced = settingsList(page).locator('.settings-unfold[aria-expanded="false"]');
  if (await advanced.isVisible()) await advanced.click();
  // An entry's name begins with it, and may go on with its value: "Your AI" is not "Where your AI runs".
  const begins = typeof name === 'string' && !options.exact ? new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i') : name;
  const entry = settingsList(page).getByRole('link', { name: begins, exact: options.exact });
  if (typeof name === 'string' && (await entry.count()) === 0) {
    await search.fill(name);
    return settingsList(page).getByRole('link', { name: new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i') });
  }
  return entry;
}

/** Opens the settings window at the entry `name`, as a person does through the account menu. */
export async function openSetting(page: Page, name: string | RegExp, options: { exact?: boolean } = {}): Promise<Locator> {
  await (await settingsEntry(page, name, options)).click();
  return settingsWindow(page);
}

/** Opens the setting "Your AI"; its dialog, once shown. */
export async function openAgents(page: Page): Promise<Locator> {
  await openSetting(page, 'Your AI');
  const dialog = page.getByRole('dialog', { name: 'Your AI' });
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

/** Opens the bar menu and presses its entry `name`: "Arrange", "Settings", "Sign out", …. */
export async function chooseInMenu(page: Page, name: string | RegExp, options: { exact?: boolean } = {}): Promise<void> {
  const menu = await accountMenu(page);
  await menu.getByRole('menuitem', { name, exact: options.exact }).click();
}

/** The open menu of the "+" beside the bell; opened first when it is closed. */
export async function addMenu(page: Page): Promise<Locator> {
  const button = page.getByTestId('add-tile');
  const menu = page.locator('.add-tile .menu');
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
  await expect(menu).toBeVisible();
  return menu;
}

/** Opens the menu of the "+" and presses one of its ways to a tile. */
export async function chooseToAdd(page: Page, entry: 'gallery' | 'describe' | 'shared' | 'taken-off'): Promise<void> {
  await (await addMenu(page)).locator(`[data-entry="${entry}"]`).click();
}

/** The list "Taken off the board", opened from the "+". */
export async function takenOff(page: Page): Promise<Locator> {
  await chooseToAdd(page, 'taken-off');
  const dialog = page.getByTestId('taken-off');
  await expect(dialog).toBeVisible();
  return dialog;
}

/** An entry of the bar menu, the menu opened first. */
export async function menuEntry(page: Page, name: string | RegExp, options: { exact?: boolean } = {}): Promise<Locator> {
  const menu = await accountMenu(page);
  return menu.getByRole('menuitem', { name, exact: options.exact });
}

/**
 * The board's history, an entry of the settings: the window opened there as a person does. `entry`:
 * its name in the page's language.
 */
export async function boardHistory(page: Page, entry = 'Board history'): Promise<Locator> {
  const window = await openSetting(page, entry, { exact: true });
  const section = window.getByTestId('board-history');
  await section.scrollIntoViewIfNeeded();
  return section;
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

/**
 * An entry of a tile's menu, `name` as `getByRole` takes it, the menu opened first; a switch with
 * `role` "menuitemcheckbox". A long menu has its seldom needed entries behind "More…", pressed first
 * when the entry is not among the others.
 */
export async function tileMenuEntry(tile: Locator, name: string | RegExp, options: { exact?: boolean; role?: 'menuitem' | 'menuitemcheckbox' } = {}): Promise<Locator> {
  const menu = await tileMenu(tile);
  const entry = menu.getByRole(options.role ?? 'menuitem', { name, exact: options.exact });
  const more = menu.locator('[data-entry="more"]');
  if ((await entry.count()) === 0 && (await more.count()) > 0) await more.click();
  return entry;
}

/** The names of all entries of a tile's menu that open a window, those behind "More…" too; the menu is closed again. */
export async function tileMenuWindows(tile: Locator): Promise<string[]> {
  const menu = await tileMenu(tile);
  const windows = menu.locator('[role="menuitem"][aria-haspopup="dialog"]');
  const names = await windows.allTextContents();
  const more = menu.locator('[data-entry="more"]');
  if ((await more.count()) > 0) {
    await more.click();
    await expect(menu.locator('[data-entry="back"]')).toBeVisible();
    names.push(...(await windows.allTextContents()));
  }
  await tile.locator('.tile-menu-button').first().click();
  await expect(menu).toHaveCount(0);
  return names;
}

/** Takes a tile off the board from its menu. */
export async function takeOff(tile: Locator): Promise<void> {
  await (await tileMenu(tile)).locator('[data-entry="take-off"]').click();
  await expect(tile).toHaveCount(0);
}

/** Opens the fold at the end of a tile's Share dialog: the page and copies for others, closed until somebody looks for them. */
export async function moreWays(dialog: Locator): Promise<void> {
  await dialog.locator('details.share-fold > summary').click();
}

/** Chooses a look in the open Look settings as a person does: its card shows it on the board, where "Use this look" keeps it. */
export async function useLook(page: Page, name: RegExp): Promise<void> {
  await settingsWindow(page).getByRole('radio', { name }).click();
  await expect(settingsWindow(page)).toHaveCount(0);
  await page.locator('.trying-look').getByRole('button', { name: 'Use this look' }).click();
  await expect(page.locator('.trying-look')).toHaveCount(0);
}

/** Opens the fold with what belongs to the chosen look alone, in the Look settings, and returns it. */
export async function adjustLook(dialog: Locator, look: string): Promise<Locator> {
  const fold = dialog.locator('details.look-adjust');
  await expect(fold.locator('> summary')).toHaveText(`Adjust “${look}”`);
  if (!(await fold.evaluate((el) => (el as HTMLDetailsElement).open))) await fold.locator('> summary').click();
  return fold;
}

/** Presses the "?" beside a title or a label and returns the box that opens; `say` is `G` where the page is German. */
export async function openHint(
  scope: Page | Locator,
  about: string,
  say: (text: string, values: Record<string, string>) => string = (text, values) => text.replace('{title}', values.title!),
): Promise<Locator> {
  await scope.getByRole('button', { name: say('About “{title}”', { title: about }), exact: true }).click();
  const box = ('page' in scope ? scope.page() : scope).locator('.hint');
  await expect(box).toBeVisible();
  return box;
}

/** What the "?" beside a title or a label says; it is closed again. */
export async function readHint(scope: Page | Locator, about: string, say?: (text: string, values: Record<string, string>) => string): Promise<string> {
  const box = await openHint(scope, about, say);
  const text = await box.innerText();
  await box.page().keyboard.press('Escape');
  await expect(box).toHaveCount(0);
  return text;
}

/** The area that takes a tap: the element, or a transparent ::before or ::after placed around it. */
export async function tapArea(locator: Locator): Promise<{ width: number; height: number }> {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    let width = r.width;
    let height = r.height;
    const own = getComputedStyle(el);
    if (own.position !== 'static') {
      for (const pseudo of ['::before', '::after']) {
        const s = getComputedStyle(el, pseudo);
        if (s.content === 'none' || s.position !== 'absolute') continue;
        const inner = { w: r.width - parseFloat(own.borderLeftWidth) - parseFloat(own.borderRightWidth), h: r.height - parseFloat(own.borderTopWidth) - parseFloat(own.borderBottomWidth) };
        width = Math.max(width, inner.w - parseFloat(s.left) - parseFloat(s.right));
        height = Math.max(height, inner.h - parseFloat(s.top) - parseFloat(s.bottom));
      }
    }
    return { width, height };
  });
}
