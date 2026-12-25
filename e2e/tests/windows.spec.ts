// How the page's windows, forms and addresses behave: one window on the page at a time, with a way back
// to the one it was opened from; what is typed in the settings is not lost by closing them, and a form's
// buttons stay in view; and a reload shows what was there: the gallery's filter and search, the open
// chat with its conversation.

import type { Page } from '@playwright/test';
import { openSetting, settingsEntry, settingsWindow, tileMenuEntry } from '../support/menu.ts';
import { openChat } from '../support/page.ts';
import { expect, pinned, test } from '../support/server.ts';

const PHONE = { width: 390, height: 844 };

/** The windows a person sees: open, and not under another. */
const inSight = (page: Page) => page.locator('dialog[open]:not([data-under])');

test('a window opened from the settings takes their place; its arrow and Escape lead back to them as they were', async ({ world }) => {
  const { page, runner } = await world.user('win-one');
  await runner.connect();
  await runner.reportAgents({ codex: { installed: true, version: '0.143.0', signedIn: false, method: null, expiresAt: null, detail: '' } });
  await page.goto('/');
  const settings = await openSetting(page, 'Your AI');
  await expect(inSight(page)).toHaveCount(1);
  await settings.locator('[data-agent="codex"]').getByRole('button', { name: 'Connect' }).click();
  const signIn = page.getByRole('dialog', { name: 'Sign in to Codex' });
  await expect(signIn).toBeVisible();
  // One window in sight; the settings are behind it, not drawn and out of reach.
  await expect(inSight(page)).toHaveCount(1);
  await expect(settings).toHaveCSS('opacity', '0');
  await signIn.getByRole('button', { name: 'Cancel sign-in' }).click();
  await expect(signIn).toHaveCount(0);
  await expect(settings).toHaveCSS('opacity', '1');
  await expect(settings.getByRole('heading', { name: 'Your AI' })).toBeVisible();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);

  // The same over an opened tile: an arrow back, and Escape does the same.
  const echo = page.locator(pinned('echo'));
  await echo.getByRole('button', { name: 'Open Echo', exact: true }).click();
  const opened = page.getByRole('dialog', { name: 'Echo', exact: true });
  const share = page.getByRole('dialog', { name: 'Share “Echo”' });
  for (const back of ['arrow', 'Escape'] as const) {
    await (await tileMenuEntry(opened, 'Share')).click();
    await expect(share).toBeVisible();
    await expect(inSight(page)).toHaveCount(1);
    await expect(share.getByRole('button', { name: 'Close', exact: true })).toHaveCount(0);
    if (back === 'arrow') await share.getByRole('button', { name: 'Back', exact: true }).click();
    else await page.keyboard.press('Escape');
    await expect(share).toHaveCount(0);
    await expect(opened).toHaveCSS('opacity', '1');
  }
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[open]')).toHaveCount(0);

  // Opened from the page itself, it has a cross.
  await (await tileMenuEntry(echo, 'Share')).click();
  await expect(share.getByRole('button', { name: 'Close', exact: true })).toBeVisible();
  await expect(share.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0);
});

for (const [size, viewport] of [['a desk', { width: 1280, height: 720 }], ['a phone', PHONE]] as const) {
  test(`a routine that is being written, on ${size}: its buttons are in view, and closing the settings asks before it is lost`, async ({ world }) => {
    const { page, runner } = await world.user('win-typed', { viewport });
    await runner.connect();
    await page.goto('/');
    await openSetting(page, 'Routines');
    const settings = settingsWindow(page);
    await settings.getByRole('button', { name: 'Add a routine' }).click();
    // At the window's foot: in view without scrolling, whatever the form's length.
    const create = settings.getByRole('button', { name: 'Create routine' });
    await expect(create).toBeInViewport({ ratio: 1 });
    await expect(settings.getByRole('button', { name: 'Done' })).toHaveCount(0);
    const question = settings.getByTestId('settings-unsaved');

    // Nothing typed: nothing to ask.
    const title = settings.getByLabel('Title');
    await title.fill('Morning');
    const leave = viewport === PHONE ? settings.locator('.settings-back') : settings.getByRole('button', { name: 'Close', exact: true });
    await leave.click();
    await expect(question.getByRole('alert')).toHaveText('Discard your changes?');
    await expect(question.getByRole('button', { name: 'Keep editing' })).toBeFocused();
    await expect(question).toBeInViewport({ ratio: 1 });
    await question.getByRole('button', { name: 'Keep editing' }).click();
    await expect(question).toHaveCount(0);
    await expect(title).toHaveValue('Morning');
    await expect(create).toBeInViewport({ ratio: 1 });

    // Escape asks too, and once more is "Keep editing".
    await title.focus();
    await page.keyboard.press('Escape');
    await expect(question).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(question).toHaveCount(0);
    await expect(title).toHaveValue('Morning');

    // Discarded, it does what was pressed.
    await leave.click();
    await question.getByRole('button', { name: 'Discard' }).click();
    if (viewport === PHONE) await expect(settings).toHaveAttribute('data-view', 'list');
    else await expect(settings).toHaveCount(0);
    await openSetting(page, 'Routines');
    await expect(settings.getByRole('button', { name: 'Add a routine' })).toBeVisible();
    await expect(settings.locator('.routine-row')).toHaveCount(0);
  });
}

test('another entry of the settings asks before it takes the place of something typed; a form with nothing typed is left at once', async ({ world }) => {
  const { page, runner } = await world.user('win-entry');
  await runner.connect();
  await page.goto('/');
  await openSetting(page, 'Routines');
  const settings = settingsWindow(page);
  await settings.getByRole('button', { name: 'Add a routine' }).click();
  await (await settingsEntry(page, 'Look')).click();
  await expect(page).toHaveURL(/\/settings\/look$/);
  await openSetting(page, 'Routines');
  await settings.getByRole('button', { name: 'Add a routine' }).click();
  await settings.getByLabel('What the assistant does').fill('Look at my calendar.');
  await (await settingsEntry(page, 'Look')).click();
  await expect(settings.getByTestId('settings-unsaved')).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/routines$/);
  await settings.getByRole('button', { name: 'Discard' }).click();
  await expect(page).toHaveURL(/\/settings\/look$/);
  await expect(settings.getByTestId('settings-unsaved')).toHaveCount(0);
});

test('the gallery keeps its filter and its search in the address: a reload and the browser’s Back show the same cards', async ({ world }) => {
  const { page } = await world.user('win-gallery');
  await page.goto('/gallery');
  const filters = page.getByRole('radiogroup', { name: 'Show' });
  await filters.getByText('Starters', { exact: true }).click();
  await expect(page).toHaveURL(/\/gallery\?show=starters$/);
  const search = page.getByRole('searchbox', { name: 'Search the gallery' });
  await search.fill('weather');
  await expect(page).toHaveURL(/\/gallery\?show=starters&q=weather$/);
  await page.reload();
  await expect(search).toHaveValue('weather');
  await expect(filters.getByRole('radio', { name: 'Starters' })).toBeChecked();
  await expect(page.getByRole('heading', { name: 'Tiles that fit' })).toBeVisible();
  await expect(page.locator('article.gallery-card')).toHaveCount(1);
  await page.goto('/lists');
  await page.goBack();
  await expect(search).toHaveValue('weather');
  // Back to everything, the address is the plain one; a filter that does not exist is none.
  await search.fill('');
  await filters.getByText('All', { exact: true }).click();
  await expect(page).toHaveURL(/\/gallery$/);
  await page.goto('/gallery?show=nothing');
  await expect(filters.getByRole('radio', { name: 'All', exact: true })).toBeChecked();
});

test('an open chat is in the address with its conversation: a reload shows it again, closed it is gone from there', async ({ world }) => {
  const { page, runner } = await world.user('win-talk');
  await runner.connect();
  await page.goto('/');
  const panel = await openChat(page);
  await expect(page).toHaveURL(/\/\?chat=assistant$/);
  await panel.getByRole('tab', { name: 'Builder' }).click();
  await expect(page).toHaveURL(/\/\?chat=builder$/);
  await page.reload();
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('tab', { name: 'Builder' })).toHaveAttribute('aria-selected', 'true');
  // Beside an opened tile, as large as the window too, it stays in the address with the tile's own part.
  await page.locator(pinned('echo')).getByRole('button', { name: 'Open Echo', exact: true }).click();
  await expect(page).toHaveURL(/\/widget\/echo\?chat=builder$/);
  const sheet = page.getByRole('dialog', { name: 'Echo', exact: true });
  await sheet.getByRole('button', { name: 'Full screen' }).click();
  await expect(page).toHaveURL(/\/widget\/echo\?chat=builder&full$/);
  await expect(sheet).toHaveAttribute('data-full', '');
  await sheet.getByRole('button', { name: 'Close Echo' }).click();
  await expect(sheet).toHaveCount(0);
  await panel.getByRole('button', { name: 'Close the chat' }).click();
  await expect(panel).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  await page.reload();
  await expect(page.locator(pinned('echo'))).toBeVisible();
  await expect(panel).toHaveCount(0);
});

test('on a phone, where the chat is the whole screen, a reload keeps it and Back closes it', async ({ world }) => {
  const { page, runner } = await world.user('win-talk-phone', { viewport: PHONE });
  await runner.connect();
  await page.goto('/');
  const panel = await openChat(page);
  await expect(page).toHaveURL(/\/\?chat=assistant$/);
  await page.reload();
  await expect(panel).toBeVisible();
  await page.goBack();
  await expect(panel).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator(pinned('echo'))).toBeVisible();
});
