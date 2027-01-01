// A tile at rest is its cover, and its title opens it as a sheet over the board: by a click, by Enter
// and Space, by its address and from its line in Today; Escape, the close button and the browser's Back
// close it, and the focus goes back where it came from. The tile's marks decide what each view shows
// (t-cover, t-detail); a tile without marks shows the same in both. On a phone the sheet is the whole
// screen, with a back arrow, and the tile's page ends above the dock. With the chat open, the sheet
// stands left of it from a window of 840 pixels; below that the chat lies over it and its own close
// button gives the tile back. A press on a free spot of a cover opens the tile too, marked or not, one
// on its button or field does not, and only a person's press under the pointer does.

import type { Locator, Page } from '@playwright/test';
import { tileMenuEntry, tileMenuWindows } from '../support/menu.ts';
import { apiCall, expect, pinned, test, type World } from '../support/server.ts';

const STYLE = '<style>html,body{margin:0}body{padding:8px;font:14px/1.4 var(--board-font);color:var(--board-fg)}</style>';

// A tile with marks: its cover shows the stored text, its detail a field that stores it.
const MARKED = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body>
<p class="t-cover">stored: <span id="stored">none</span></p>
<div class="t-cover"><button id="tick" type="button">Tick</button> <input id="quick" aria-label="Quick"></div>
<div class="t-detail"><input id="field" aria-label="Text"> <button id="save" type="button">Save</button></div>
<p id="view"></p>
<script>
  document.getElementById('view').textContent = document.documentElement.getAttribute('data-view') || 'none';
  board.onData(function (data) { document.getElementById('stored').textContent = data && data.text ? data.text : 'none'; });
  document.getElementById('save').addEventListener('click', function () { board.setData({ text: document.getElementById('field').value }); });
</script>
</body></html>`;

const PLAIN = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body><p id="all">all of it</p><button id="press" type="button">Press</button></body></html>`;

// A tile that moves inside its own page, with a link to a part of it and with its script: both are entries of its frame
// in the browser's history.
const PAGED = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body>
<a href="#part">Part</a> <button id="next" type="button">Next</button><p id="part">first</p>
<script>
  document.getElementById('next').addEventListener('click', function () { history.pushState(null, ''); document.getElementById('part').textContent = 'second'; });
</script>
</body></html>`;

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

  // Escape closes the sheet from inside the tile's page, which does not use the key itself, and from the sheet's own parts.
  await opened(page).locator('#field').click();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  await expect(titleButton(page)).toBeFocused();
  await titleButton(page).click();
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

test("a line in Today opens its tile, and its dismiss is reached by the keyboard", async ({ world, server }) => {
  const { page } = await board(world, 'sheetnow');
  expect(await apiCall(page, server, 'PUT', '/api/now', { entries: [{ widget: 'note', reason: 'Buy milk', until: new Date(Date.now() + 3_600_000).toISOString() }] })).toBe(200);
  const line = page.locator('[data-now-line="note"]');
  const open = line.getByRole('button', { name: 'Open Note: Buy milk', exact: true });
  await expect(open).toBeVisible();
  await expect(line.locator('.today-line-text')).toHaveText('Buy milk');
  // One line: no frame in Today.
  await expect(page.locator('section.today iframe')).toHaveCount(0);
  await open.click();
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(open).toBeFocused();
  // Tab from the line: the dismiss shows and takes the press.
  await page.keyboard.press('Tab');
  const dismiss = line.getByRole('button', { name: 'Hide Note from Today' });
  await expect(dismiss).toBeFocused();
  await expect(dismiss).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(line).toHaveCount(0);
  // "Undo" brings it back, with the focus on it.
  await page.locator('section.today').getByRole('button', { name: 'Undo' }).press('Enter');
  await expect(open).toBeFocused();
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

test('an empty tile opened says so in the upper third of the sheet, not in the middle; on a phone and on a wide screen', async ({ world }) => {
  const SHOTS = process.env.SHOTS_DIR;
  const EMPTY = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>html,body{height:100%;margin:0}body{display:flex;flex-direction:column}</style></head><body>
<div class="t-empty"><svg viewBox="0 0 24 24"><path d="M5 12h14M12 5v14"/></svg><strong>No birthdays yet</strong><span>Add the first one in the field above.</span></div>
<script>board.onData(function () { document.body.classList.add('is-empty'); });</script></body></html>`;
  const user = await world.user('sheetempty', {
    viewport: { width: 390, height: 844 },
    touch: true,
    files: () => {
      const base = files();
      const board = JSON.parse(base['board.json']!) as { pinned: object[] };
      board.pinned.push({ widget: 'birthdays', x: 8, y: 0, w: 4, h: 2 });
      return { ...base, 'board.json': JSON.stringify(board), 'widgets/birthdays/index.html': EMPTY, 'widgets/birthdays/widget.json': JSON.stringify({ version: 1, title: 'Birthdays', size: { w: 4, h: 2 } }) };
    },
  });
  await user.runner.connect();
  const { page } = user;
  await page.goto('/');
  // Collapsed by itself on the board; its title opens it.
  await expect(page.locator(pinned('birthdays'))).toHaveAttribute('data-collapsed', '');
  await page.locator(pinned('birthdays')).getByRole('button', { name: 'Open Birthdays', exact: true }).tap();
  const s = sheet(page, 'Birthdays');
  await expect.poll(async () => (await s.boundingBox())!).toEqual({ x: 0, y: 0, width: 390, height: 844 });
  const empty = opened(page, 'birthdays').locator('.t-empty');
  await expect(empty).toBeVisible();
  /** Where the empty state stands in the sheet's frame: its middle as a share of the frame's height. */
  const share = async () => {
    const frame = (await s.locator('iframe').boundingBox())!;
    const box = (await empty.boundingBox())!;
    return (box.y + box.height / 2 - frame.y) / frame.height;
  };
  expect(await share()).toBeLessThan(1 / 3);
  // Where the first row would be: below the tile's own space, never under the sheet's head.
  expect(await share()).toBeGreaterThan(0.05);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/opened-empty-390.png`, animations: 'disabled' });
  await s.getByRole('button', { name: 'Close Birthdays' }).tap();
  await expect(s).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator(pinned('birthdays')).getByRole('button', { name: 'Open Birthdays', exact: true }).click();
  await expect(empty).toBeVisible();
  await expect.poll(share).toBeLessThan(1 / 3);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/opened-empty-1440.png`, animations: 'disabled' });
});

test('a tile shared with me opens as a sheet over "Shared with me", at its address there and as wide as it asks for', async ({ world, server }) => {
  const wide = { 'widgets/note/widget.json': JSON.stringify({ version: 1, title: 'Note', size: { w: 4, h: 2 }, opens: 'wide' }) };
  const theo = await world.user('sheetowner', { name: 'Theo Example', files: () => ({ ...files(), ...wide }) });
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
  expect((await sheet(page).boundingBox())!.width).toBe(1180);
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

test('on a phone the chat opened over a tile is the whole screen, and its back arrow, named by the tile, gives the tile back', async ({ world }) => {
  const { page } = await board(world, 'sheetchatphone', true);
  await titleButton(page).tap();
  await expect(sheet(page)).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Chat', exact: true }).tap();
  await expect.poll(async () => (await chatPanel(page).boundingBox())!).toEqual({ x: 0, y: 0, width: 390, height: 844 });
  const back = chatPanel(page).getByRole('button', { name: 'Back to Note' });
  // The heading beside it is the tile's name already: the arrow stands alone.
  await expect(chatPanel(page).getByRole('heading', { level: 2 })).toHaveText('Note');
  await expect(back).toHaveText('');
  await back.tap();
  await expect(chatPanel(page)).toHaveCount(0);
  await expect(sheet(page)).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Close Note' }).tap();
  await expect(sheet(page)).toHaveCount(0);
});

test("Escape closes the innermost thing only: the tile's menu in the sheet, then the sheet; in the chat over the sheet, the chat", async ({ world }) => {
  const { page, runner } = await board(world, 'sheetescape', false, 1440);
  // An agent, so that the chat has its field to type in.
  await runner.reportAgents({ claude: { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' } });
  expect((await page.request.fetch('/api/agents/active', { method: 'PUT', headers: { origin: new URL(page.url()).origin }, data: { agent: 'claude' } })).status()).toBe(200);
  await titleButton(page).click();
  await expect(sheet(page)).toBeVisible();
  // The tile's menu, opened in the sheet: Escape closes it and gives the focus to its button.
  const menuButton = sheet(page).getByRole('button', { name: 'More for Note' });
  await menuButton.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: 'More for Note' });
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(sheet(page)).toBeVisible();
  await expect(menuButton).toBeFocused();
  await expect(page).toHaveURL(/\/widget\/note$/);

  // The chat beside the sheet: Escape typed in it closes the chat, and the tile stays open.
  await sheet(page).getByRole('button', { name: 'Chat', exact: true }).click();
  await expect(chatPanel(page)).toBeVisible();
  const field = chatPanel(page).getByRole('textbox', { name: 'Message in the chat of Note' });
  await field.click();
  await page.keyboard.type('half');
  await expect(field).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(chatPanel(page)).toHaveCount(0);
  await expect(sheet(page)).toBeVisible();
  await expect(page).toHaveURL(/\/widget\/note$/);
  // With the focus in the sheet again, Escape closes the sheet.
  await sheet(page).getByRole('button', { name: 'Close Note' }).focus();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
});

test('the chat comes in once: a tile opened and closed while it is open does not slide it in again', async ({ world }) => {
  const { page } = await board(world, 'sheetstill', false, 1440);
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await expect(chatPanel(page)).toBeVisible();
  await titleButton(page).click();
  await expect(sheet(page)).toBeVisible();
  // The panel stands: no animation runs on it.
  await expect(chatPanel(page)).toHaveAttribute('data-still', '');
  expect(await chatPanel(page).evaluate((el) => el.getAnimations().length)).toBe(0);
  await sheet(page).getByRole('button', { name: 'Close Note' }).click();
  await expect(sheet(page)).toHaveCount(0);
  expect(await chatPanel(page).evaluate((el) => el.getAnimations().length)).toBe(0);
});

// ---------------------------------------------------------------- an opened tile as large as the window

const fullButton = (page: Page) => sheet(page).getByRole('button', { name: 'Full screen', exact: true });
const leaveButton = (page: Page) => sheet(page).getByRole('button', { name: 'Leave full screen', exact: true });
/** The sheet fills the window, or the window left of the chat. */
async function fills(page: Page, width: number, height = 860, title = 'Note') {
  await expect.poll(async () => (await sheet(page, title).boundingBox())!).toEqual({ x: 0, y: 0, width, height });
}

test('full screen from the sheet by mouse and keyboard: the same frame with what was typed, Escape gives the normal size back and then closes, Back closes it from either size, a reload keeps it', async ({ world }) => {
  const { page } = await board(world, 'sheetfull', false, 1440);
  await titleButton(page).click();
  await opened(page).locator('#field').click();
  await page.keyboard.type('half a thought');
  const frame = sheet(page).locator('iframe');
  await frame.evaluate((el) => ((el as HTMLIFrameElement & { kept?: boolean }).kept = true));
  const normal = (await sheet(page).boundingBox())!;

  // By mouse: as large as the window, at the address with ?full, the same frame.
  await fullButton(page).click();
  await expect(page).toHaveURL(/\/widget\/note\?full$/);
  await fills(page, 1440);
  await expect(leaveButton(page)).toHaveAttribute('aria-pressed', 'true');
  expect(await frame.evaluate((el) => (el as HTMLIFrameElement & { kept?: boolean }).kept === true)).toBe(true);
  await expect(opened(page).locator('#field')).toHaveValue('half a thought');
  // The button and the close button stand in its head, in reach.
  await expect(leaveButton(page)).toBeInViewport();
  await expect(sheet(page).getByRole('button', { name: 'Close Note' })).toBeInViewport();

  // Escape: the normal size first, the tile stays; then it closes.
  await leaveButton(page).focus();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/widget\/note$/);
  await expect.poll(async () => (await sheet(page).boundingBox())!.width).toBe(normal.width);
  await expect(opened(page).locator('#field')).toHaveValue('half a thought');
  // By keyboard: the button again with Enter.
  await fullButton(page).focus();
  await page.keyboard.press('Enter');
  await fills(page, 1440);
  await leaveButton(page).focus();
  await page.keyboard.press('Escape');
  await expect(fullButton(page)).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Close Note' }).focus();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);

  // Back closes it as large as the window too.
  await titleButton(page).click();
  await fullButton(page).click();
  await expect(page).toHaveURL(/\?full$/);
  await page.goBack();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);

  // A reload, or a link, at the address opens it so.
  await page.goto('/widget/note?full');
  await fills(page, 1440);
  await page.reload();
  await fills(page, 1440);
  await expect(leaveButton(page)).toBeVisible();
});

test("the bar's icon opens a tile as large as the window, by mouse and keyboard; the title still opens it at its normal size", async ({ world }) => {
  const { page } = await board(world, 'sheetfullicon', false, 1440);
  const icon = page.locator(pinned('note')).getByRole('button', { name: 'Open Note in full screen' });
  await page.locator(pinned('note')).hover();
  // Full screen, then the menu: the same order on the board and in the opened tile.
  const order = (within: Locator) => within.locator('.tile-actions button').evaluateAll((all) => all.map((button) => button.getAttribute('aria-label')));
  expect(await order(page.locator(pinned('note')))).toEqual(['Open Note in full screen', 'More for Note']);
  await icon.click();
  await expect(page).toHaveURL(/\/widget\/note\?full$/);
  await fills(page, 1440);
  expect(await order(sheet(page))).toEqual(['Leave full screen', 'More for Note', 'Close Note']);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await icon.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/widget\/note\?full$/);
  await fills(page, 1440);
  await sheet(page).getByRole('button', { name: 'Close Note' }).click();
  await titleButton(page).click();
  await expect(page).toHaveURL(/\/widget\/note$/);
  await expect(fullButton(page)).toBeVisible();
});

test('full screen with the chat open: beside the chat from 840 pixels, under it below that with the buttons left of it, the frame the same', async ({ world }) => {
  const { page } = await board(world, 'sheetfullchat', false, 1440);
  await titleButton(page).click();
  const frame = sheet(page).locator('iframe');
  await frame.evaluate((el) => ((el as HTMLIFrameElement & { kept?: boolean }).kept = true));
  await fullButton(page).click();
  await sheet(page).getByRole('button', { name: 'Chat', exact: true }).click();
  await expect(chatPanel(page)).toBeVisible();
  await fills(page, 1440 - 432);
  const c = (await chatPanel(page).boundingBox())!;
  expect((await sheet(page).boundingBox())!.width).toBeLessThanOrEqual(c.x);
  expect(await frame.evaluate((el) => (el as HTMLIFrameElement & { kept?: boolean }).kept === true)).toBe(true);

  await page.setViewportSize({ width: 800, height: 860 });
  await fills(page, 800);
  const chat = (await chatPanel(page).boundingBox())!;
  for (const button of [leaveButton(page), sheet(page).getByRole('button', { name: 'Close Note' })]) {
    const box = (await button.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(chat.x);
  }
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await expect(chatPanel(page)).toHaveCount(0);
  await leaveButton(page).click();
  await expect(page).toHaveURL(/\/widget\/note$/);
});

test("a folder's tile and a tile shared with me open as large as the window at their addresses with ?full", async ({ world }) => {
  const { page, runner } = await world.user('fullfolder', {
    viewport: { width: 1440, height: 860 },
    files: () => {
      const f = files();
      return { ...f, 'board.json': JSON.stringify({ version: 1, title: 'Sheet board', pinned: [{ folder: 'f', groupTitle: 'F', x: 0, y: 0, w: 4, h: 3, subTiles: [{ widget: 'note', x: 0, y: 0, w: 4, h: 2 }, { widget: 'plain', x: 4, y: 0, w: 4, h: 2 }] }] }) };
    },
  });
  await runner.connect();
  await page.goto('/folder/f');
  // In the folder the bar's icon opens it so, at the folder's address.
  const plain = page.locator('.zone-pinned .tile[data-widget="plain"]');
  await plain.hover();
  await plain.getByRole('button', { name: 'Open Plain in full screen' }).click();
  await expect(page).toHaveURL(/\/folder\/f\/plain\?full$/);
  await fills(page, 1440, 860, 'Plain');
  await page.goBack();
  await expect(page).toHaveURL(/\/folder\/f$/);
  await page.goto('/folder/f/note?full');
  await fills(page, 1440);

  // Someone else's tile, by a link to its address with ?full: over Shared with me, as large as the window.
  const { page: owner, handle } = await world.user('fullowner', { files });
  await owner.goto('/');
  expect((await owner.request.fetch('/api/shares/plain', { method: 'PUT', headers: { origin: new URL(owner.url()).origin, 'content-type': 'application/json' }, data: JSON.stringify({ lists: [], instance: 'view' }) })).status()).toBe(200);
  await page.goto(`/shared/${handle}/plain?full`);
  const shared = page.getByRole('dialog', { name: 'Plain' });
  await expect.poll(async () => (await shared.boundingBox())!).toEqual({ x: 0, y: 0, width: 1440, height: 860 });
  await shared.getByRole('button', { name: 'Leave full screen' }).click();
  await expect(page).toHaveURL(new RegExp(`/shared/${handle}/plain$`));
  await expect(shared.getByRole('button', { name: 'Full screen', exact: true })).toBeVisible();
});

test('on a phone the opened tile is the whole screen already: no full-screen button or icon, and the ?full address shows the same', async ({ world }) => {
  const { page } = await board(world, 'sheetfullphone', true);
  await expect(page.locator(pinned('note')).getByRole('button', { name: 'Open Note in full screen' })).toBeHidden();
  await titleButton(page).tap();
  await expect(sheet(page)).toBeVisible();
  await expect(fullButton(page)).toBeHidden();
  const normal = (await sheet(page).boundingBox())!;
  await page.goto('/widget/note?full');
  await expect(sheet(page)).toBeVisible();
  await expect(leaveButton(page)).toBeHidden();
  await expect.poll(async () => (await sheet(page).boundingBox())!).toEqual(normal);
});

test('Share pressed in the sheet opens one share window over it, loads the lists once, and closing it gives the sheet back', async ({ world }) => {
  const { page } = await board(world, 'sheetshare');
  const lists: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/lists') lists.push(request.url());
  });
  const everyone = (share: ReturnType<typeof sheet>) => share.getByRole('checkbox', { name: 'Everyone on this server' });
  // On the board first, for the number of requests the same steps make there.
  await (await tileMenuEntry(page.locator(pinned('note')), 'Share')).click();
  await everyone(page.getByRole('dialog', { name: 'Share “Note”' })).check();
  await expect(page.locator(`${pinned('note')} .share-badge`)).toHaveCount(1);
  await everyone(page.getByRole('dialog', { name: 'Share “Note”' })).uncheck();
  await expect(page.locator(`${pinned('note')} .share-badge`)).toHaveCount(0);
  await page.waitForTimeout(300);
  await page.getByRole('dialog', { name: 'Share “Note”' }).getByRole('button', { name: 'Close', exact: true }).click();
  const onBoard = lists.length;
  lists.length = 0;

  await titleButton(page).click();
  await expect(sheet(page)).toBeVisible();
  await (await tileMenuEntry(sheet(page), 'Share')).click();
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
  // Its Back button too.
  await (await tileMenuEntry(sheet(page), 'Share')).click();
  await share.getByRole('button', { name: 'Back', exact: true }).click();
  await openDialogs(page, 1);
  expect(await focusInSheet(page)).toBe(true);
});

test("every window of the sheet's More menu opens alone over the sheet, and closing it gives the sheet back", async ({ world }) => {
  const { page } = await board(world, 'sheetwalk');
  await titleButton(page).click();
  await expect(sheet(page)).toBeVisible();
  await openDialogs(page, 1);
  // Its head holds the menu, full screen and close; Share is in the menu with the other windows.
  const entries = await tileMenuWindows(sheet(page));
  expect(entries).toContain('Share');
  // The tile's colour is chosen on the board, where its neighbours are seen with it (the next test).
  expect(entries).toContain('Colour…');
  const actions: { name: string; open: () => Promise<void> }[] = [
    ...entries.filter((entry) => entry !== 'Colour…').map((entry) => ({
      name: entry,
      open: async () => {
        await (await tileMenuEntry(sheet(page), entry, { exact: true })).click();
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

test("the tile's colour, chosen in the sheet's More menu, is chosen on the board, which keeps the focus at the tile", async ({ world }) => {
  const { page } = await board(world, 'sheetcolour');
  await titleButton(page).click();
  await expect(sheet(page)).toBeVisible();
  await (await tileMenuEntry(sheet(page), 'Colour…', { exact: true })).click();
  const colours = page.getByRole('dialog', { name: 'Colour of “Note”' });
  await expect(colours).toBeVisible();
  // The sheet has closed.
  await openDialogs(page, 1);
  const before = await page.locator(pinned('note')).evaluate((tile) => getComputedStyle(tile).backgroundColor);
  await colours.getByRole('radio').last().click();
  await expect(page.locator(pinned('note'))).not.toHaveCSS('background-color', before);
  await page.keyboard.press('Escape');
  await openDialogs(page, 0);
  await expect(titleButton(page)).toBeFocused();
});

test("a press on a free spot of a cover opens the tile at its normal size, also of a tile without marks; one on the cover's button or field does not", async ({ world }) => {
  const { page } = await board(world, 'sheetpress');
  // The cover's button and field are the tile's own.
  await cover(page).locator('#tick').click();
  await cover(page).locator('#quick').click();
  await page.waitForTimeout(300);
  await expect(sheet(page)).toHaveCount(0);
  // A tile without t-cover and t-detail, whose cover is the whole tile: its button is its own, a free spot opens it.
  await cover(page, 'plain').locator('#press').click();
  await page.waitForTimeout(300);
  await expect(sheet(page, 'Plain')).toHaveCount(0);
  await expect(cover(page, 'plain').locator('#all')).toHaveCSS('cursor', 'pointer');
  await cover(page, 'plain').locator('#all').click();
  await expect(sheet(page, 'Plain')).toBeVisible();
  await expect(page).toHaveURL(/\/widget\/plain$/);
  await sheet(page, 'Plain').getByRole('button', { name: 'Close Plain' }).click();
  await expect(sheet(page, 'Plain')).toHaveCount(0);
  // Closed, the keyboard is at the tile's title, not in its frame, which the board would stop for it.
  await expect(titleButton(page, 'plain', 'Plain')).toBeFocused();
  await page.waitForTimeout(300);
  await expect(page.locator(pinned('plain')).getByTestId('frame-stopped')).toHaveCount(0);
  // The pointer says that the free parts open it.
  await expect(cover(page).locator('#view')).toHaveCSS('cursor', 'pointer');
  await expect(cover(page).locator('#quick')).toHaveCSS('cursor', 'auto');
  // A free spot: the sheet at the tile's address, at its normal size.
  await cover(page).locator('#view').click();
  await expect(sheet(page)).toBeVisible();
  await expect(page).toHaveURL(/\/widget\/note$/);
  await expect(sheet(page)).not.toHaveAttribute('data-full');
  await expect(opened(page).locator('#view')).toHaveText('open');
  // Escape, the pointer elsewhere: the same.
  await page.mouse.move(5, 5);
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(titleButton(page)).toBeFocused();
  await page.waitForTimeout(300);
  await expect(page.locator(pinned('note')).getByTestId('frame-stopped')).toHaveCount(0);
});

test("the focus that comes back to the title shows its ring only after a key: not after a press beside the sheet, the close button or the browser's Back", async ({ world }) => {
  const { page } = await board(world, 'sheetring');
  const ring = () => titleButton(page).evaluate((el) => getComputedStyle(el).outlineStyle);
  const closedAtTitle = async () => {
    await expect(sheet(page)).toHaveCount(0);
    await expect(titleButton(page)).toBeFocused();
  };
  // A press beside the sheet.
  await cover(page).locator('#view').click();
  await expect(sheet(page)).toBeVisible();
  await page.mouse.click(8, 300);
  await closedAtTitle();
  expect(await ring()).toBe('none');
  // A key then shows where the keyboard is.
  await page.keyboard.press('Shift');
  expect(await ring()).toBe('solid');
  // The browser's Back, after a press that opened it.
  await titleButton(page).click();
  await expect(sheet(page)).toBeVisible();
  await page.goBack();
  await closedAtTitle();
  expect(await ring()).toBe('none');
  // The close button.
  await cover(page).locator('#view').click();
  await sheet(page).getByRole('button', { name: 'Close Note' }).click();
  await closedAtTitle();
  expect(await ring()).toBe('none');
  // Escape is a key: the ring is there.
  await cover(page).locator('#view').click();
  await expect(sheet(page)).toBeVisible();
  await page.mouse.move(5, 5);
  await page.keyboard.press('Escape');
  await closedAtTitle();
  expect(await ring()).toBe('solid');
});

test('a tile cannot open itself: its own message counts only right after a press in its frame while the pointer is on it', async ({ world }) => {
  const { page } = await board(world, 'sheetself');
  // A press in the frame on its button, which keeps the press; then the pointer leaves the frame.
  await cover(page).locator('#tick').click();
  await page.mouse.move(1200, 800);
  const say = () => cover(page).locator('body').evaluate(() => window.parent.postMessage({ type: 'board:open' }, '*'));
  await say();
  await page.waitForTimeout(300);
  await expect(sheet(page)).toHaveCount(0);
  // Back over its frame, within the press's time, the same message opens it: the pointer decided.
  await page.locator(`${pinned('note')} iframe`).hover();
  await say();
  await expect(sheet(page)).toBeVisible();
});

test("a press on a free spot of a folder's cover tile opens the folder", async ({ world }) => {
  const user = await world.user('sheetfolder', {
    files: () => ({
      ...files(),
      'board.json': JSON.stringify({
        version: 1,
        title: 'Sheet board',
        pinned: [{ folder: 'shelf', groupTitle: 'Shelf', cover: 'note', x: 0, y: 0, w: 4, h: 3, subTiles: [{ widget: 'note', x: 0, y: 0, w: 4, h: 2 }, { widget: 'plain', x: 4, y: 0, w: 4, h: 2 }] }],
      }),
    }),
    viewport: { width: 1280, height: 860 },
  });
  await user.runner.connect();
  const { page } = user;
  await page.goto('/');
  const folderCover = page.frameLocator('.cell[data-folder="shelf"] iframe');
  await expect(folderCover.locator('#view')).toHaveText('cover');
  await folderCover.locator('#view').click();
  await expect(page.locator('h1.board-title')).toHaveText('Shelf');
  await expect(sheet(page)).toHaveCount(0);
});

for (const phone of [false, true]) {
  test(`a tile that moved inside its own page closes at one press${phone ? ', on a phone' : ''}`, async ({ world }) => {
    const { page, runner } = await world.user('tspaged', {
      files: () => ({ ...files(), 'widgets/plain/index.html': PAGED }),
      ...(phone ? { viewport: { width: 390, height: 844 }, touch: true } : { viewport: { width: 1280, height: 860 } }),
    });
    await runner.connect();
    await page.goto('/');
    const tile = opened(page, 'plain');
    const move = async () => {
      await titleButton(page, 'plain', 'Plain').click();
      await tile.getByRole('link', { name: 'Part' }).click();
      await tile.getByRole('button', { name: 'Next' }).click();
      await expect(tile.locator('#part')).toHaveText('second');
    };

    await move();
    await page.locator(phone ? '.tile-sheet-back' : '.tile-sheet-close').click();
    await expect(sheet(page, 'Plain')).toBeHidden();
    expect(new URL(page.url()).pathname).toBe('/');

    await move();
    await page.keyboard.press('Escape');
    await expect(sheet(page, 'Plain')).toBeHidden();
  });
}
