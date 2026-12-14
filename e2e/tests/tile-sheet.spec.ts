// A tile at rest is its cover, and its title opens it as a sheet over the board: by a click, by Enter
// and Space, by its address and from its line in Now; Escape, the close button and the browser's Back
// close it, and the focus goes back where it came from. The tile's marks decide what each view shows
// (t-cover, t-detail); a tile without marks shows the same in both. On a phone the sheet is the whole
// screen, with a back arrow, and the tile's page ends above the dock.

import type { Page } from '@playwright/test';
import { apiCall, expect, pinned, test, type World } from '../support/server.ts';

const STYLE = '<style>html,body{margin:0}body{padding:8px;font:14px/1.4 var(--board-font);color:var(--board-fg)}</style>';

// A tile with marks: its cover shows the stored text, its detail a field that stores it.
const MARKED = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body>
<p class="t-cover">stored: <span id="stored">none</span></p>
<div class="t-detail"><input id="field" aria-label="Text"> <button id="save" type="button">Save</button></div>
<p id="view"></p>
<script>
  document.getElementById('view').textContent = document.documentElement.getAttribute('data-view') || 'none';
  board.onData(function (data) { document.getElementById('stored').textContent = data && data.text ? data.text : 'none'; });
  document.getElementById('save').addEventListener('click', function () { board.setData({ text: document.getElementById('field').value }); });
</script>
</body></html>`;

const PLAIN = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body><p id="all">all of it</p></body></html>`;

function files(): Record<string, string> {
  return {
    'board.json': JSON.stringify({
      version: 1,
      title: 'Sheet board',
      pinned: [
        { widget: 'note', x: 0, y: 0, w: 4, h: 2 },
        { widget: 'plain', x: 4, y: 0, w: 4, h: 2 },
      ],
    }),
    'theme.json': JSON.stringify({ version: 1 }),
    'widgets/note/index.html': MARKED,
    'widgets/note/widget.json': JSON.stringify({ version: 1, title: 'Note', size: { w: 4, h: 2 } }),
    'widgets/plain/index.html': PLAIN,
    'widgets/plain/widget.json': JSON.stringify({ version: 1, title: 'Plain', size: { w: 4, h: 2 } }),
  };
}

async function board(world: World, prefix: string, phone = false) {
  const user = await world.user(prefix, { files, ...(phone ? { viewport: { width: 390, height: 844 }, touch: true } : { viewport: { width: 1280, height: 860 } }) });
  await user.runner.connect();
  await user.page.goto('/');
  await expect(cover(user.page).locator('#view')).toHaveText('cover');
  return user;
}

const cover = (page: Page, name = 'note') => page.frameLocator(`${pinned(name)} iframe`);
const opened = (page: Page, name = 'note') => page.frameLocator(`.tile-sheet [data-zone="full"][data-widget="${name}"] iframe`);
const sheet = (page: Page, title = 'Note') => page.getByRole('dialog', { name: title });
const titleButton = (page: Page, name = 'note', title = 'Note') => page.locator(pinned(name)).getByRole('button', { name: `Open ${title}`, exact: true });

test('the cover shows what is marked for it; the title opens the sheet with the rest, a change there reaches the cover, and Escape brings the focus back', async ({ world }) => {
  const { page } = await board(world, 'sheet');
  // At rest: the cover's part, not the detail.
  await expect(cover(page).locator('#stored')).toBeVisible();
  await expect(cover(page).locator('#field')).toBeHidden();

  // A click on the title: the sheet, at the tile's address, with the focus in it.
  await titleButton(page).click();
  await expect(sheet(page)).toBeVisible();
  await expect(page).toHaveURL(/\/widget\/note$/);
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest('dialog.tile-sheet')))).toBe(true);
  await expect(opened(page).locator('#view')).toHaveText('open');
  await expect(opened(page).locator('#field')).toBeVisible();
  await expect(opened(page).locator('#stored')).toBeHidden();
  // The board stays under it, its frame not loaded again; a change in the sheet reaches the cover.
  // A press first: a frame that takes the keyboard by itself is stopped.
  await opened(page).locator('#field').click();
  await page.keyboard.type('milk');
  await opened(page).locator('#save').click();
  await expect(cover(page).locator('#stored')).toHaveText('milk');

  // Escape inside the tile's page is the tile's; on the sheet's own parts it closes the sheet.
  await opened(page).locator('#field').click();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Close Note' }).focus();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  await expect(titleButton(page)).toBeFocused();

  // Enter and Space open it too; the close button closes it.
  await page.keyboard.press('Enter');
  await expect(sheet(page)).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Close Note' }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(titleButton(page)).toBeFocused();
  await page.keyboard.press('Space');
  await expect(sheet(page)).toBeVisible();

  // The browser's Back closes it, and Forward opens it again.
  await page.goBack();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  await page.goForward();
  await expect(sheet(page)).toBeVisible();
});

test('a tile without marks shows all of it in both views; its address opens the sheet over the board, and closing it leaves the board', async ({ world }) => {
  const { page } = await board(world, 'sheetplain');
  await expect(cover(page, 'plain').locator('#all')).toBeVisible();
  await page.goto('/widget/plain');
  await expect(sheet(page, 'Plain')).toBeVisible();
  await expect(opened(page, 'plain').locator('#all')).toBeVisible();
  // The board is under it.
  await expect(page.locator(pinned('note'))).toBeAttached();
  await sheet(page, 'Plain').getByRole('button', { name: 'Close Plain' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(sheet(page, 'Plain')).toHaveCount(0);
  // Opened by its address, the focus goes to the tile's title.
  await expect(titleButton(page, 'plain', 'Plain')).toBeFocused();
  // Back does not return to the sheet: closing it replaced its address.
  await page.goBack();
  await expect(sheet(page, 'Plain')).toHaveCount(0);
});

test("Now's line opens its tile, and its dismiss is reached by the keyboard", async ({ world, server }) => {
  const { page } = await board(world, 'sheetnow');
  expect(await apiCall(page, server, 'PUT', '/api/now', { entries: [{ widget: 'note', reason: 'Buy milk', until: new Date(Date.now() + 3_600_000).toISOString() }] })).toBe(200);
  const line = page.locator('[data-now-line="note"]');
  const open = line.getByRole('button', { name: 'Open Note: Buy milk', exact: true });
  await expect(open).toBeVisible();
  await expect(line.locator('.now-reason-text')).toHaveText('Buy milk');
  // One line: no frame in Now.
  await expect(page.locator('section[aria-label="Now"] iframe')).toHaveCount(0);
  await open.click();
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(open).toBeFocused();
  // Tab from the line: the dismiss shows and takes the press.
  await page.keyboard.press('Tab');
  const dismiss = line.getByRole('button', { name: 'Dismiss Note from Now' });
  await expect(dismiss).toBeFocused();
  await expect(dismiss).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(line).toHaveCount(0);
});

test('on a phone the sheet is the whole screen, with a back arrow, and the tile ends above the dock', async ({ world }) => {
  const { page } = await board(world, 'sheetphone', true);
  await titleButton(page).tap();
  const s = sheet(page);
  await expect(s).toBeVisible();
  // Once it has come in.
  await expect.poll(async () => (await s.boundingBox())!).toEqual({ x: 0, y: 0, width: 390, height: 844 });
  const back = s.getByRole('button', { name: 'Close Note' });
  await expect(back).toHaveCount(1);
  await expect(back).toHaveClass(/tile-sheet-back/);
  const b = (await back.boundingBox())!;
  expect(b.width).toBeGreaterThanOrEqual(44);
  expect(b.height).toBeGreaterThanOrEqual(44);
  const frame = (await s.locator('iframe').boundingBox())!;
  const dock = (await page.locator('.board-dock').boundingBox())!;
  expect(frame.y + frame.height).toBeLessThanOrEqual(dock.y);
  await back.tap();
  await expect(s).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
});

test('a tile shared with me opens as a sheet over "Shared with me", at its address there', async ({ world, server }) => {
  const theo = await world.user('sheetowner', { name: 'Theo Example', files });
  await theo.runner.connect();
  await theo.page.goto('/');
  expect(await apiCall(theo.page, server, 'PUT', '/api/shares/note', { lists: [], instance: 'view' })).toBe(200);
  const { page } = await board(world, 'sheetviewer');
  await page.goto('/shared');
  const group = page.getByRole('region', { name: 'Shared by Theo Example' });
  const title = group.getByRole('button', { name: 'Open Note', exact: true });
  await title.click();
  await expect(sheet(page)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/shared/${theo.handle}/note$`));
  await expect(page.frameLocator('.tile-sheet iframe').locator('#view')).toHaveText('open');
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/shared$/);
  await expect(title).toBeFocused();
});
