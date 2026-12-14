// A tile at rest is its cover, and its title opens it as a sheet over the board: by a click, by Enter
// and Space, by its address and from its line in Now; Escape, the close button and the browser's Back
// close it, and the focus goes back where it came from. The tile's marks decide what each view shows
// (t-cover, t-detail); a tile without marks shows the same in both. On a phone the sheet is the whole
// screen, with a back arrow, and the tile's page ends above the dock. With the chat open, the sheet
// stands left of it from a window of 840 pixels; below that the chat lies over it and its own close
// button gives the tile back.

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

async function board(world: World, prefix: string, phone = false, width = 1280) {
  const user = await world.user(prefix, { files, ...(phone ? { viewport: { width: 390, height: 844 }, touch: true } : { viewport: { width, height: 860 } }) });
  await user.runner.connect();
  await user.page.goto('/');
  await expect(cover(user.page).locator('#view')).toHaveText('cover');
  return user;
}

/** Exactly `n` dialogs open, and still so a moment later: nothing opens itself again and again. */
async function openDialogs(page: Page, n: number) {
  await expect(page.locator('dialog[open]')).toHaveCount(n);
  await page.waitForTimeout(300);
  await expect(page.locator('dialog[open]')).toHaveCount(n);
}

/** The focus is in the sheet (on its own parts or in the tile's page). */
const focusInSheet = (page: Page) => page.evaluate(() => Boolean(document.activeElement?.closest('dialog.tile-sheet')));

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
  await openDialogs(page, 1);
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
  await openDialogs(page, 1);
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/shared$/);
  await expect(title).toBeFocused();
});

type Box = { x: number; y: number; width: number; height: number };
const apart = (a: Box, b: Box) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
const chatPanel = (page: Page) => page.getByRole('complementary', { name: 'Chat' });

/** The sheet and the chat, once both have come in, do not overlap, and the sheet is centred in the room left of the chat. */
async function besideTheChat(page: Page) {
  await expect
    .poll(async () => {
      const s = (await sheet(page).boundingBox())!;
      const c = (await chatPanel(page).boundingBox())!;
      // The chat in its place (its entrance slides it in), and the sheet as far from it as from the window's edge.
      return c.x === page.viewportSize()!.width - 432 && apart(s, c) && Math.abs(s.x - (c.x - s.x - s.width)) <= 1;
    })
    .toBe(true);
}

for (const width of [1440, 1280]) {
  test(`at ${width} pixels the opened tile stands left of the open chat, whichever opened first, and its close button is pressed`, async ({ world }) => {
    const { page } = await board(world, `sheetchat${width}`, false, width);
    // The chat first, then the tile.
    await page.getByRole('button', { name: 'Chat', exact: true }).click();
    await expect(chatPanel(page)).toBeVisible();
    await titleButton(page).click();
    await expect(sheet(page)).toBeVisible();
    await besideTheChat(page);
    expect((await sheet(page).boundingBox())!.width).toBe(Math.min(760, width - 432 - 48));
    await sheet(page).getByRole('button', { name: 'Close Note' }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(chatPanel(page)).toBeVisible();
    await page.getByRole('button', { name: 'Close the chat' }).click();
    await expect(chatPanel(page)).toHaveCount(0);

    // The tile first, then the chat by the dock's button.
    await titleButton(page).click();
    await expect(sheet(page)).toBeVisible();
    await sheet(page).getByRole('button', { name: 'Chat', exact: true }).click();
    await expect(chatPanel(page)).toBeVisible();
    await besideTheChat(page);
    // Its "More" is pressed too, and pressed again closes it.
    await sheet(page).getByRole('button', { name: 'More for Note' }).click();
    await expect(page.getByRole('menu', { name: 'More for Note' })).toBeVisible();
    await sheet(page).getByRole('button', { name: 'More for Note' }).click();
    await expect(page.getByRole('menu', { name: 'More for Note' })).toHaveCount(0);
    await sheet(page).getByRole('button', { name: 'Close Note' }).click();
    await expect(sheet(page)).toHaveCount(0);
  });
}

test('the tile moves aside as the chat opens and closes, its frame the same one with what was typed into it', async ({ world }) => {
  const { page } = await board(world, 'sheetkeep', false, 1440);
  await titleButton(page).click();
  await expect(opened(page).locator('#field')).toBeVisible();
  await opened(page).locator('#field').click();
  await page.keyboard.type('half a thought');
  const frame = sheet(page).locator('iframe');
  await frame.evaluate((el) => ((el as HTMLIFrameElement & { kept?: boolean }).kept = true));
  const before = (await sheet(page).boundingBox())!;

  await sheet(page).getByRole('button', { name: 'Chat', exact: true }).click();
  await expect(chatPanel(page)).toBeVisible();
  await besideTheChat(page);
  expect((await sheet(page).boundingBox())!.x).toBeLessThan(before.x);
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await expect(chatPanel(page)).toHaveCount(0);
  await expect.poll(async () => (await sheet(page).boundingBox())!.x).toBe(before.x);

  expect(await frame.evaluate((el) => (el as HTMLIFrameElement & { kept?: boolean }).kept === true)).toBe(true);
  await expect(opened(page).locator('#field')).toHaveValue('half a thought');
});

test('from a window of 840 pixels the sheet is at least 360 wide beside the chat; below it the chat lies over the sheet and its close button gives the tile back', async ({ world }) => {
  const { page } = await board(world, 'sheetnarrow', false, 840);
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await titleButton(page).click();
  await besideTheChat(page);
  expect((await sheet(page).boundingBox())!.width).toBe(360);

  await page.setViewportSize({ width: 839, height: 860 });
  const s = (await sheet(page).boundingBox())!;
  const c = (await chatPanel(page).boundingBox())!;
  expect(s.width).toBe(760);
  expect(apart(s, c)).toBe(false);
  // The chat's own way out is there and gives the tile back, its close button with it.
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await expect(chatPanel(page)).toHaveCount(0);
  await sheet(page).getByRole('button', { name: 'Close Note' }).click();
  await expect(sheet(page)).toHaveCount(0);
});

test('on a phone the chat opened over a tile is the whole screen, and its back arrow gives the tile back', async ({ world }) => {
  const { page } = await board(world, 'sheetchatphone', true);
  await titleButton(page).tap();
  await expect(sheet(page)).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Chat', exact: true }).tap();
  await expect.poll(async () => (await chatPanel(page).boundingBox())!).toEqual({ x: 0, y: 0, width: 390, height: 844 });
  await chatPanel(page).getByRole('button', { name: 'Back to the board' }).tap();
  await expect(chatPanel(page)).toHaveCount(0);
  await expect(sheet(page)).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Close Note' }).tap();
  await expect(sheet(page)).toHaveCount(0);
});

test('Share pressed in the sheet opens one share window over it, loads the lists once, and closing it gives the sheet back', async ({ world }) => {
  const { page } = await board(world, 'sheetshare');
  const lists: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/lists') lists.push(request.url());
  });
  const everyone = (share: ReturnType<typeof sheet>) => share.getByRole('checkbox', { name: 'Everyone on this server' });
  // On the board first, for the number of requests the same steps make there.
  await page.locator(pinned('note')).getByRole('button', { name: 'Share Note' }).click();
  await everyone(page.getByRole('dialog', { name: 'Share “Note”' })).check();
  await expect(page.locator(`${pinned('note')} .share-badge`)).toHaveCount(1);
  await everyone(page.getByRole('dialog', { name: 'Share “Note”' })).uncheck();
  await expect(page.locator(`${pinned('note')} .share-badge`)).toHaveCount(0);
  await page.waitForTimeout(300);
  await page.getByRole('dialog', { name: 'Share “Note”' }).getByRole('button', { name: 'Done' }).click();
  const onBoard = lists.length;
  lists.length = 0;

  await titleButton(page).click();
  await expect(sheet(page)).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Share Note' }).click();
  const share = page.getByRole('dialog', { name: 'Share “Note”' });
  await expect(share).toBeVisible();
  await openDialogs(page, 2);
  expect(lists).toHaveLength(1);
  // A share set there shows on the tile's badge, in the sheet and on the board under it.
  await everyone(share).check();
  await expect(sheet(page).locator('.share-badge')).toHaveAttribute('title', /everyone on this server/);
  await expect(page.locator(`${pinned('note')} .share-badge`)).toHaveAttribute('title', /everyone on this server/);
  await everyone(share).uncheck();
  await expect(sheet(page).locator('.share-badge')).toHaveCount(0);
  // Each change loads the lists again, as many times as on the board.
  await openDialogs(page, 2);
  expect(lists).toHaveLength(onBoard);
  // Escape closes the share window only, and the focus is back in the sheet.
  await page.keyboard.press('Escape');
  await expect(share).toHaveCount(0);
  await expect(sheet(page)).toBeVisible();
  await openDialogs(page, 1);
  expect(await focusInSheet(page)).toBe(true);
  // Its Done button too.
  await sheet(page).getByRole('button', { name: 'Share Note' }).click();
  await share.getByRole('button', { name: 'Done' }).click();
  await openDialogs(page, 1);
  expect(await focusInSheet(page)).toBe(true);
});

test("every action of the sheet's head and its More menu opens at most one window over the sheet, and closing it gives the sheet back", async ({ world }) => {
  const { page } = await board(world, 'sheetwalk');
  await titleButton(page).click();
  await expect(sheet(page)).toBeVisible();
  await openDialogs(page, 1);
  const more = sheet(page).getByRole('button', { name: 'More for Note' });
  await more.click();
  const entries = await page.getByRole('menu', { name: 'More for Note' }).getByRole('menuitem').allTextContents();
  await more.click();
  expect(entries.length).toBeGreaterThan(0);
  const actions: { name: string; open: () => Promise<void> }[] = [
    { name: 'Share', open: () => sheet(page).getByRole('button', { name: 'Share Note' }).click() },
    ...entries.map((entry) => ({
      name: entry,
      open: async () => {
        await more.click();
        await page.getByRole('menu', { name: 'More for Note' }).getByRole('menuitem', { name: entry }).click();
      },
    })),
  ];
  for (const action of actions) {
    await action.open();
    await openDialogs(page, 2);
    // The window is on top: Escape closes it and only it.
    await page.keyboard.press('Escape');
    await openDialogs(page, 1);
    await expect(sheet(page), action.name).toBeVisible();
    expect(await focusInSheet(page), action.name).toBe(true);
  }
  // The dock's chat is no window: it stays one dialog.
  await sheet(page).getByRole('button', { name: 'Chat', exact: true }).click();
  await expect(chatPanel(page)).toBeVisible();
  await openDialogs(page, 1);
});
