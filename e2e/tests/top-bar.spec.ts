// The board's top bar and what goes with it, on a phone (touch, at 360 and 390 pixels) and on a wide
// screen: the bar is one row of buttons with the account at its end, never two rows, also in German;
// at rest it holds the bell of the notices and the account; the account's menu holds Arrange and the
// published board, the gallery, "Shared with me", the help and First steps, Settings and Sign out,
// in three groups; "Live" shows
// only when the page is not live; on a wide screen the bar stays in view while the board scrolls, in a
// smaller form; the board's history is in
// the settings, under Board history; "Back to the top" shows once the bar is out of sight (on a wide screen, once the
// board scrolled a screen's height) and brings the page back; on a phone the chat is the whole screen
// with a way back; and on a touch screen a tile takes the first tap, while a swipe that starts on it
// moves the board.

import type { Locator, Page } from '@playwright/test';
import { chatAbout } from '../support/chat.ts';
import type { AgentState } from '../support/fake-runner.ts';
import { G } from '../support/german.ts';
import { boardFiles, expect, frame, pinned, test, type World } from '../support/server.ts';
import { addMenu, boardHistory, chooseInMenu, noticeOf, openNotices, openSettings, settingsList } from '../support/menu.ts';
import { sideways } from '../support/page.ts';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

const STYLE = '<style>html,body{margin:0}body{padding:8px 12px;font:14px/1.4 var(--board-font);color:var(--board-fg)}</style>';

/** A tile whose own page is much taller than the tile: opened it scrolls inside, its cover does not. */
const LONG_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body>
${Array.from({ length: 80 }, (_, i) => `<p>Line ${i + 1}</p>`).join('\n')}
</body></html>`;

/** A tile with one button that counts its presses in its data. */
const COUNTER_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body>
<button id="press" type="button" style="width:100%;height:120px">Press</button>
<p id="count">0</p>
<script>
  var count = document.getElementById('count');
  board.onData(function (data) { count.textContent = String(data && data.n ? data.n : 0); });
  document.getElementById('press').addEventListener('click', function () {
    board.setData({ n: Number(count.textContent) + 1 });
  });
</script>
</body></html>`;

/** The test board with many tiles, a scrolling one and a counter among them: taller than any screen. */
function files(version: number): Record<string, string> {
  const base = boardFiles(version);
  const board = JSON.parse(base['board.json']!) as { title: string; pinned: object[] };
  board.title = 'Familienzentrale Kastanienallee';
  const extra: Record<string, string> = {
    'widgets/long/index.html': LONG_HTML,
    'widgets/long/widget.json': JSON.stringify({ version: 1, title: 'Long', size: { w: 6, h: 4 } }),
    'widgets/counter/index.html': COUNTER_HTML,
    'widgets/counter/widget.json': JSON.stringify({ version: 1, title: 'Counter', size: { w: 6, h: 4 } }),
  };
  board.pinned.unshift({ widget: 'long', x: 0, y: 0, w: 6, h: 4 }, { widget: 'counter', x: 6, y: 0, w: 6, h: 4 });
  for (let i = 0; i < 14; i++) {
    const name = `t${i}`;
    board.pinned.push({ widget: name, x: (i % 2) * 6, y: 6 + Math.floor(i / 2) * 4, w: 6, h: 4 });
    extra[`widgets/${name}/index.html`] = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body><p>Tile ${i}</p></body></html>`;
    extra[`widgets/${name}/widget.json`] = JSON.stringify({ version: 1, title: `Tile ${i}`, size: { w: 6, h: 4 } });
  }
  return {
    ...base,
    ...extra,
    'board.json': JSON.stringify(board),
    'widgets/broken/index.html': '<p>broken</p>',
    'widgets/broken/widget.json': '{ "version": 1,',
  };
}

async function open(world: World, viewport: { width: number; height: number }, touch: boolean, language: 'en' | 'de' = 'en') {
  const user = await world.user('barre', { name: 'Mira Example', files: () => files(1), viewport, touch });
  await user.runner.connect();
  await user.runner.reportAgents({ claude: agent });
  // The working copy differs from the latest commit, and a tile is broken: the bar shows both.
  await user.runner.edit(files(2));
  const origin = new URL(user.runner.hubUrl).origin;
  expect((await user.page.request.fetch('/api/agents/active', { method: 'PUT', headers: { origin }, data: { agent: 'claude' } })).status()).toBe(200);
  if (language === 'de') expect((await user.page.request.fetch('/api/me', { method: 'PUT', headers: { origin }, data: { language } })).status()).toBe(200);
  await user.page.goto('/');
  await expect(user.page.locator('.conn')).toHaveAttribute('data-connection', 'live');
  await expect(user.page.getByTestId('notices-button')).toHaveAttribute('data-dot', 'problem');
  return user;
}

async function box(locator: Locator) {
  const b = await locator.boundingBox();
  if (!b) throw new Error(`${locator} has no box`);
  return b;
}

const scrollY = (page: Page) => page.evaluate(() => window.scrollY);

/** The bar's controls at rest, each on the account's line: one row. */
async function oneRow(page: Page, what: string) {
  const account = await box(page.locator('.account-button'));
  for (const control of await page.locator('.board-bar .topbar-actions > :is(button, a, span, .account):visible').all()) {
    const b = await box(control);
    expect(Math.abs(b.y + b.height / 2 - (account.y + account.height / 2)), `${what}: ${await control.getAttribute('class')} on the bar's line`).toBeLessThanOrEqual(1);
  }
}

test('on a phone the bar is one row of buttons as high as a finger, the account at its end, the title under it, and the rest in the menus of + and the account', async ({ world }) => {
  const { page } = await open(world, { width: 360, height: 740 }, true);
  for (const size of [
    { width: 360, height: 740 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    expect(await sideways(page), `${size.width}`).toBeLessThanOrEqual(0);
    const bar = page.locator('.board-bar .topbar-actions');
    const controls = bar.locator(':scope > :is(button, a, .account, .add-tile, .notices):visible');
    const account = await box(page.locator('.account-button'));
    expect(account.x + account.width, `the account at the end at ${size.width}`).toBeLessThanOrEqual(size.width);
    for (const control of await controls.all()) {
      const b = await box(control);
      // One row: each control at the account's height and line, inside the screen.
      expect(Math.abs(b.y + b.height / 2 - (account.y + account.height / 2)), `${await control.getAttribute('class')} on the bar's line`).toBeLessThanOrEqual(1);
      expect(b.height, `${await control.getAttribute('class')} as high as a finger`).toBeGreaterThanOrEqual(44);
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(account.x + account.width);
    }
    // The board's name under the bar, whole enough to read.
    const title = await box(page.locator('.board-title'));
    expect(title.y).toBeGreaterThanOrEqual(account.y + account.height);
    expect(title.width).toBeGreaterThan(250);
    // At rest: the "+", the bell and the account; the rest is in the account's menu, by name, on the screen.
    await expect(bar.locator(':scope > :visible')).toHaveCount(3);
    await expect(bar.getByTestId('notices-button')).toBeVisible();
    // The ways to a new tile, in one menu under the "+", whole on the screen.
    const add = await addMenu(page);
    await expect(add.getByRole('menuitem')).toHaveText(['Ready-made', 'Describe it', 'Shared with me', 'Taken off the board']);
    const under = await box(add);
    expect(under.x).toBeGreaterThanOrEqual(0);
    expect(under.x + under.width).toBeLessThanOrEqual(size.width);
    await page.keyboard.press('Escape');
    await expect(add).toHaveCount(0);
    await expect(page.getByTestId('add-tile')).toBeFocused();
    await expect(bar.locator('.conn')).toBeHidden();
    await page.locator('.account-button').click();
    const menu = page.getByRole('menu', { name: 'Account' });
    await expect(menu.getByRole('menuitem')).toHaveText(['Arrange', 'See it as others do', 'Help', 'First steps', 'Settings', 'Sign out']);
    await expect(menu.getByRole('separator')).toHaveCount(2);
    const m = await box(menu);
    expect(m.x).toBeGreaterThanOrEqual(0);
    expect(m.x + m.width).toBeLessThanOrEqual(size.width);
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(page.locator('.account-button')).toBeFocused();
  }
  // The menu's entries do what they say.
  await page.locator('.account-button').click();
  await page.getByRole('menuitem', { name: 'See it as others do' }).click();
  await expect(page.getByText('This is your board as others see it.')).toBeVisible();
  await (await addMenu(page)).getByRole('menuitem', { name: 'Ready-made' }).click();
  await expect(page).toHaveURL(/\/gallery$/);
});

test('on a wide screen the bar holds the +, the bell and the account, is one row that stays in view while the board scrolls, smaller and quieter', async ({ world }) => {
  const { page } = await open(world, { width: 1440, height: 900 }, false);
  const bar = page.locator('.board-bar');
  // At rest: the "+", the bell and the account, in this order; no "Live", no words of unpublished changes.
  expect(await bar.locator('.topbar-actions > :visible').evaluateAll((els) => els.map((e) => e.className))).toEqual(['add-tile', 'notices', 'account']);
  await expect(bar.locator('.conn')).toBeHidden();
  await expect(bar.getByText('Unpublished changes')).toHaveCount(0);
  await expect(bar.getByRole('button', { name: 'Arrange' })).toHaveCount(0);
  // The account's menu: the board's own entries, help, the person's, a hairline between them.
  await page.locator('.account-button').click();
  const menu = page.getByRole('menu', { name: 'Account' });
  const groups = await menu.evaluate((el) => {
    const held: string[][] = [[]];
    for (const child of el.children) {
      if (child.matches('hr[role="separator"]')) held.push([]);
      else if (child.matches('[role="menuitem"]')) held.at(-1)!.push(child.textContent ?? '');
    }
    return held;
  });
  expect(groups).toEqual([['Arrange', 'See it as others do'], ['Help', 'First steps'], ['Settings', 'Sign out']]);
  // No entry is the current page on the board itself.
  await expect(menu.locator('[aria-current]')).toHaveCount(0);
  // The keys: the first entry has the focus, arrows move it round, Home and End.
  await expect(menu.getByRole('menuitem', { name: 'Arrange' })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(menu.getByRole('menuitem', { name: 'Sign out' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Arrange' })).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowUp');
  await expect(menu.getByRole('menuitem', { name: 'Settings' })).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'Arranging the board' })).toBeVisible();
  await page.locator('.account-button').click();
  await expect(page.getByRole('menuitem', { name: 'Arrange' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.account-button')).toBeFocused();
  await page.getByRole('region', { name: 'Arranging the board' }).getByRole('button', { name: 'Done' }).click();
  const top = await box(bar);
  await page.evaluate(() => window.scrollTo(0, 1200));
  await expect(bar).toHaveAttribute('data-scrolled', '');
  await expect.poll(async () => (await box(bar)).y).toBe(0);
  await expect.poll(async () => (await box(bar)).height).toBeLessThan(top.height);
  // Its buttons still work from there: the account menu opens on the screen.
  await page.locator('.account-button').click();
  await expect(menu).toBeInViewport();
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(bar).not.toHaveAttribute('data-scrolled', '');
});

test('"Back to the top" shows once the bar is out of sight on a phone, and after a screen\'s height on a wide screen, and brings the page and the focus back', async ({ world }) => {
  const { page } = await open(world, { width: 390, height: 844 }, true);
  const toTop = page.getByRole('button', { name: 'Back to the top' });
  await expect(toTop).toBeHidden();
  // The bar scrolls away on a phone; the button comes.
  const bar = await box(page.locator('.board-bar'));
  await page.evaluate((y) => window.scrollTo(0, y), bar.y + bar.height + 40);
  await expect(toTop).toBeVisible();
  // In the lower right corner, clear of the dock's Chat.
  // Once it has come in (it rises 8 pixels as it shows).
  await toTop.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const b = await box(toTop);
  expect(b.x + b.width).toBeLessThanOrEqual(390 - 12);
  expect(b.y + b.height).toBeLessThanOrEqual(844 - 12);
  expect(b.x + b.width).toBeGreaterThan(390 - 70);
  expect(b.width).toBeGreaterThanOrEqual(44);
  const chat = await box(page.locator('.board-dock .chat-button'));
  expect(chat.x + chat.width).toBeLessThan(b.x);
  await toTop.tap();
  await expect.poll(() => scrollY(page)).toBe(0);
  await expect(toTop).toBeHidden();
  await expect(page.locator('.board-title')).toBeFocused();
  // With the chat open, the chat is the screen and the button is not there.
  await page.evaluate(() => window.scrollTo(0, 2000));
  await expect(toTop).toBeVisible();
  await page.getByRole('button', { name: 'Chat' }).tap();
  await expect(toTop).toBeHidden();
  await page.getByRole('button', { name: 'Back to the board' }).tap();

  // A wide screen: the bar stays, so the button waits for a screen's height of scrolling.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.evaluate(() => window.scrollTo(0, 500));
  await page.waitForTimeout(200);
  await expect(toTop).toBeHidden();
  await page.evaluate(() => window.scrollTo(0, 1000));
  await expect(toTop).toBeVisible();
  // With the keyboard, and with less motion asked for: at once.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await toTop.focus();
  await page.keyboard.press('Enter');
  expect(await scrollY(page)).toBe(0);
  await expect(page.locator('.board-title')).toBeFocused();
});

test('with the chat open on a wide screen, "Back to the top" stands left of the chat, clear of its writing field and Send', async ({ world }) => {
  const { page } = await open(world, { width: 1440, height: 900 }, false);
  await page.evaluate(() => window.scrollTo(0, 2000));
  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await expect(panel).toBeVisible();
  const toTop = page.getByRole('button', { name: 'Back to the top' });
  await expect(toTop).toBeVisible();
  const p = await box(panel);
  await expect.poll(async () => (await box(toTop)).x + (await box(toTop)).width).toBeLessThan(p.x);
});

for (const width of [1440, 1024]) {
  test(`at ${width} with the chat open, the bell and the account stand left of the chat, in both forms of the bar, and so do their menus; the tiles keep their places and the settings window opens over the chat`, async ({ world }) => {
    const { page } = await open(world, { width, height: 900 }, false);
    const bar = page.locator('.board-bar');
    const bell = page.getByTestId('notices-button');
    const account = page.locator('.account-button');
    const tile = page.locator('.cell').first();
    const before = { bar: await box(bar), tile: await box(tile) };
    await page.getByRole('button', { name: 'Chat' }).click();
    const panel = page.getByRole('complementary', { name: 'Chat' });
    await expect(panel).toBeVisible();
    await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const left = (await box(panel)).x;
    const leftOfChat = async (what: string, locator: Locator) => {
      const b = await box(locator);
      expect(b.x + b.width, `${what} left of the chat`).toBeLessThanOrEqual(left);
      expect(b.x, `${what} on the screen`).toBeGreaterThanOrEqual(0);
    };
    // The bar keeps its height and the title its one line. In a wide window the tiles become narrower at their places, in a
    // narrower one nothing but the bar's own room changed.
    expect(await box(bar)).toMatchObject({ y: before.bar.y, height: before.bar.height });
    const { width: wide, ...place } = before.tile;
    expect(await box(tile)).toMatchObject(place);
    if (width === 1440) expect((await box(tile)).width).toBeLessThan(wide);
    else expect((await box(tile)).width).toBe(wide);
    await oneRow(page, 'with the chat open');
    await leftOfChat('the bell', bell);
    await leftOfChat('the account', account);
    // Pressed, each opens its menu beside the chat, not under it.
    await bell.click();
    await leftOfChat('the notices', await openNotices(page));
    // Escape closes the notices, and only them.
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('notices-panel')).toBeHidden();
    await expect(panel).toBeVisible();
    await account.click();
    const menu = page.getByRole('menu', { name: 'Account' });
    await expect(menu).toBeVisible();
    await leftOfChat('the account menu', menu);
    // Settings, from there: the window lies over the chat and takes the presses.
    await menu.getByRole('menuitem', { name: 'Settings' }).click();
    const settings = page.locator('dialog.settings-dialog');
    await expect(settings).toBeVisible();
    const s = await box(settings);
    expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('dialog.settings-dialog') !== null, { x: s.x + s.width - 30, y: s.y + 30 })).toBe(true);
    await page.keyboard.press('Escape');
    await expect(settings).toBeHidden();
    await expect(panel).toBeVisible();
    // The bar in its smaller form, pinned while the board scrolls: the same.
    await page.evaluate(() => window.scrollTo(0, 1200));
    await expect(bar).toHaveAttribute('data-scrolled', '');
    await leftOfChat('the pinned bell', bell);
    await leftOfChat('the pinned account', account);
    await account.click();
    await leftOfChat('the pinned account menu', menu);
  });
}

test('on a phone the chat is the whole screen, and Board at its start goes back to the board', async ({ world }) => {
  const { page } = await open(world, { width: 390, height: 844 }, true);
  await page.evaluate(() => window.scrollTo(0, 300));
  await page.getByRole('button', { name: 'Chat' }).tap();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await expect(panel).toBeVisible();
  await expect.poll(async () => JSON.stringify(await box(panel))).toBe(JSON.stringify({ x: 0, y: 0, width: 390, height: 844 }));
  // The close button at the end gives way to the way back at the start.
  await expect(panel.getByRole('button', { name: 'Close the chat' })).toBeHidden();
  const back = panel.getByRole('button', { name: 'Back to the board' });
  const b = await box(back);
  expect(b.x).toBeLessThan(40);
  expect(b.height).toBeGreaterThanOrEqual(44);
  // What the chat is about is on the screen.
  await expect(chatAbout(panel)).toBeInViewport();
  await back.tap();
  await expect(panel).toHaveCount(0);
  // The board is where it was.
  expect(await scrollY(page)).toBe(300);
});

test('in German the bar stays one line at a wide screen and on a phone, also with what is wrong in it', async ({ world }) => {
  const { page } = await open(world, { width: 1440, height: 900 }, false, 'de');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  for (const size of [
    { width: 1440, height: 900 },
    { width: 1024, height: 800 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    expect(await sideways(page), `${size.width}`).toBeLessThanOrEqual(0);
    await oneRow(page, `German at ${size.width}`);
  }
  await page.locator('.account-button').click();
  await expect(page.getByRole('menu', { name: G('Account') }).getByRole('menuitem')).toHaveText([G('Arrange'), G('See it as others do'), G('Help'), G('First steps'), G('Settings'), G('Sign out')]);
});

test('"Live" shows only while the page is not live, and what it says then stays in the bar', async ({ world }) => {
  const { page } = await open(world, { width: 1440, height: 900 }, false);
  const conn = page.locator('.board-bar .conn');
  await expect(conn).toBeHidden();
  // The page's events cut: it is not live, and says so.
  let cut = true;
  await page.route('**/api/events', (route) => (cut ? route.abort('internetdisconnected') : route.continue()));
  await page.reload();
  await expect(conn).not.toHaveAttribute('data-connection', 'live');
  await expect(conn).toBeVisible();
  cut = false;
  await expect(conn).toHaveAttribute('data-connection', 'live', { timeout: 15_000 });
  await expect(conn).toBeHidden();
});

test('"Shared with me" is in the menu of the +; a tile shared newly is New in Notices, unread until it was in view, and its "Show" opens Shared with me', async ({ world }) => {
  const { page } = await open(world, { width: 1440, height: 900 }, false);
  // Shared with everyone after the account was made: news to it.
  const other = await world.user('theo', { name: 'Theo Example' });
  await other.runner.connect();
  await other.page.goto('/');
  const otherOrigin = new URL(other.page.url()).origin;
  expect((await other.page.request.fetch('/api/shares/echo', { method: 'PUT', headers: { origin: otherOrigin }, data: { lists: [], instance: 'view' } })).status()).toBe(200);
  const bar = page.locator('.board-bar');
  // The account carries no count and no dot: the bell tells.
  await expect(bar.locator('.account .bar-dot')).toHaveCount(0);
  const panel = await openNotices(page);
  const share = noticeOf(panel, 'share');
  await expect(share).toHaveAttribute('data-unread', '', { timeout: 10_000 });
  await expect(share.locator('.notice-title')).toHaveText(/^Unread: Theo Example shares “.+” with you$/);
  await expect(share.locator('xpath=ancestor::section')).toHaveAttribute('data-group', 'new');
  // A moment in view, then "Show": the entry is read, and Shared with me shows the tile.
  await page.waitForTimeout(1500);
  await share.getByRole('button', { name: 'Show' }).click();
  await expect(panel).toHaveCount(0);
  await expect(page).toHaveURL(/\/shared$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Shared with me' })).toBeVisible();
  await page.goto('/');
  await expect(noticeOf(await openNotices(page), 'share')).not.toHaveAttribute('data-unread', '');
  await page.keyboard.press('Escape');
  await expect((await addMenu(page)).getByRole('menuitem', { name: 'Shared with me', exact: true })).toBeVisible();
});

test('the board\'s history is an entry of the settings, found by searching for it, and nowhere on the board', async ({ world }) => {
  const { page } = await open(world, { width: 1440, height: 900 }, false);
  await expect(page.getByRole('button', { name: 'History', exact: true })).toHaveCount(0);
  const history = await boardHistory(page);
  await expect(page.locator('dialog.settings-dialog').getByRole('heading', { name: 'Board history', level: 2 })).toBeVisible();
  await expect(history.locator('.commit-message').first()).toHaveText('First version');
  await expect(history.locator('[data-current] .badge')).toHaveText('Current');
  // Searching the settings for it finds its entry.
  const window = await openSettings(page);
  await window.getByRole('searchbox').fill('history');
  await expect(settingsList(page).getByRole('link')).toHaveText(['Board history']);
});

test('on a touch screen a tile takes the first tap: its button presses and stores, a free spot opens it, and a swipe that starts on it scrolls the board, also where its page is longer than the tile', async ({ world, browserName }) => {
  test.skip(browserName !== 'chromium', 'touches are sent through the DevTools protocol');
  const { page } = await open(world, { width: 390, height: 844 }, true);
  const long = page.locator(pinned('long')).locator('iframe');
  const scrolled = (frameElement: string) => page.frameLocator(frameElement).locator('body').evaluate(() => document.scrollingElement!.scrollTop);
  await expect(frame(page, 'long').getByText('Line 80')).toBeAttached();
  const cdp = await page.context().newCDPSession(page);
  const swipe = async (x: number, y: number, by: number) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 10; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - (i * by) / 10 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };

  // A swipe up that starts on the tile scrolls the board; the tile's cover, longer than the tile, stays still.
  const b = await box(long);
  await swipe(b.x + b.width / 2, b.y + b.height - 20, 120);
  await expect.poll(() => scrollY(page)).toBeGreaterThan(40);
  expect(await scrolled(`${pinned('long')} iframe`)).toBe(0);
  // Once the board has stopped gliding, back at the top.
  await expect
    .poll(async () => {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(250);
      return scrollY(page);
    })
    .toBe(0);

  // The first tap on a cover's button presses it, and its change is stored; nothing opens.
  const c = await box(page.locator(pinned('counter')).locator('iframe'));
  await page.touchscreen.tap(c.x + c.width / 2, c.y + 40);
  await expect(frame(page, 'counter').locator('#count')).toHaveText('1');
  await page.waitForTimeout(300);
  await expect(page).not.toHaveURL(/\/widget\//);

  // The first tap on a free spot of a cover opens the tile; opened, its page scrolls under the finger.
  const l = await box(long);
  await page.touchscreen.tap(l.x + l.width / 2, l.y + 30);
  await expect(page).toHaveURL(/\/widget\/long$/);
  const opened = '[data-zone="full"][data-widget="long"] iframe';
  await expect(page.locator(opened)).toBeVisible();
  const o = await box(page.locator(opened));
  await swipe(o.x + o.width / 2, o.y + o.height - 40, 200);
  await expect.poll(() => scrolled(opened)).toBeGreaterThan(20);

  // The press was stored: the board shows it again after a reload.
  await page.goto('/');
  await expect(frame(page, 'counter').locator('#count')).toHaveText('1');
});

test('with a mouse a tile takes the pointer at once, and an opened tile on a touch screen takes the first tap', async ({ world }) => {
  const { page } = await open(world, { width: 1440, height: 900 }, false);
  await frame(page, 'counter').locator('#press').click();
  await expect(frame(page, 'counter').locator('#count')).toHaveText('1');

  const phone = await open(world, { width: 390, height: 844 }, true);
  await phone.page.goto('/widget/counter');
  const opened = phone.page.frameLocator('[data-zone="full"][data-widget="counter"] iframe');
  await expect(opened.locator('#count')).toHaveText('0');
  await opened.locator('#press').tap();
  await expect(opened.locator('#count')).toHaveText('1');
});

test('"Shared with me" and the gallery have the board\'s bar: the way back to the board, the account, and the chat in the dock', async ({ world }) => {
  const wide = await open(world, { width: 1440, height: 900 }, false);
  const touch = await open(world, { width: 360, height: 740 }, true);
  for (const size of [
    { width: 1440, height: 900, touch: false },
    { width: 360, height: 740, touch: true },
    { width: 390, height: 844, touch: true },
  ]) {
    const page = size.touch ? touch.page : wide.page;
    await page.setViewportSize(size);
    for (const to of ['/shared', '/lists', '/gallery']) {
      await page.goto(to);
      const bar = page.locator('.board-bar');
      await expect(bar, `${to} at ${size.width}`).toHaveCount(1);
      // One bar component: the same controls as on the board, what the page needs.
      await expect(bar.locator('.conn')).toHaveAttribute('data-connection', 'live');
      // The menu of the "+" holds the places tiles come from; where the page is, its entry says so.
      const menu = await addMenu(page);
      await expect(menu.getByRole('menuitem')).toHaveText(['Ready-made', 'Describe it', 'Shared with me', 'Taken off the board']);
      await expect(menu.locator('[aria-current="page"]')).toHaveText(to === '/gallery' ? ['Ready-made'] : to === '/shared' ? ['Shared with me'] : []);
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      // The way back to the board, by its name.
      const back = bar.getByRole('link', { name: 'Back to the board: Familienzentrale Kastanienallee' });
      await expect(back).toBeVisible();
      // The account and the chat, as on the board.
      await expect(page.getByRole('navigation', { name: 'Board controls' }).getByRole('button', { name: 'Chat' })).toBeVisible();
      if (size.touch) {
        // One row of buttons as high as a finger, inside the screen.
        expect(await sideways(page), `${to} at ${size.width}`).toBeLessThanOrEqual(0);
        const account = await box(bar.locator('.account-button'));
        for (const control of await bar.locator('.topbar-actions > :is(button, a, .account):visible').all()) {
          const b = await box(control);
          expect(Math.abs(b.y + b.height / 2 - (account.y + account.height / 2)), `${to}: ${await control.getAttribute('class')} on the bar's line`).toBeLessThanOrEqual(1);
          expect(b.height).toBeGreaterThanOrEqual(44);
          expect(b.x + b.width).toBeLessThanOrEqual(size.width);
        }
      }
    }
    await page.goto('/gallery');
    await page.locator('.board-bar').getByRole('link', { name: /^Back to the board/ }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('.board-title')).toBeVisible();
  }
  // The account menu's Settings opens over the board, and closing them goes back to the page.
  const { page } = wide;
  await page.goto('/gallery');
  await page.locator('.account-button').click();
  await page.getByRole('menuitem', { name: /^Settings/ }).click();
  await expect(page.locator('dialog.settings-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/gallery$/);
  // The chat opens on the gallery itself.
  await page.getByRole('navigation', { name: 'Board controls' }).getByRole('button', { name: 'Chat' }).click();
  await expect(page.getByRole('complementary', { name: 'Chat' })).toBeVisible();
  await expect(page).toHaveURL(/\/gallery\?chat=assistant$/);
});

test('on a phone the bar\'s buttons are all as large as each other, the account too', async ({ world }) => {
  const { page } = await open(world, { width: 360, height: 740 }, true);
  for (const size of [
    { width: 360, height: 740 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    const sizes = new Set<string>();
    for (const control of await page.locator('.board-bar .topbar-actions > :is(.notices, .account):visible').all()) {
      const inner = control.locator('.notices-button, .account-button .avatar');
      const target = (await inner.count()) ? inner.first() : control;
      const b = await box(target);
      sizes.add(`${Math.round(b.width)}x${Math.round(b.height)}`);
    }
    expect([...sizes], `at ${size.width}`).toEqual(['44x44']);
  }
});

test('the smaller bar leaves the page as it was: a small scroll stays where it was put, also on a page hardly longer than the window', async ({ world }) => {
  const { page } = await open(world, { width: 1440, height: 900 }, false);
  const bar = page.locator('.board-bar');
  const length = await page.evaluate(() => document.documentElement.scrollHeight);
  // [how far the page can scroll, how far it is scrolled]: a long page scrolled a little, and pages
  // that scroll by less than the bar loses, where the bar changed its form again and again.
  for (const [range, to] of [[2000, 8], [2000, 20], [100, 100], [60, 60], [30, 30], [8, 8]] as const) {
    await page.setViewportSize({ width: 1440, height: length - range });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(bar).not.toHaveAttribute('data-scrolled', '');
    const seen = await page.evaluate(async (to) => {
      const el = document.querySelector('.board-bar') as HTMLElement;
      const page = () => ({ tile: Math.round(document.querySelector('.cell')!.getBoundingClientRect().top + window.scrollY), length: document.documentElement.scrollHeight });
      const before = page();
      let changes = 0;
      const watch = new MutationObserver((list) => (changes += list.length));
      watch.observe(el, { attributes: true, attributeFilter: ['data-scrolled'] });
      window.scrollTo(0, to);
      await new Promise((r) => setTimeout(r, 600));
      watch.disconnect();
      return { changes, small: 'scrolled' in el.dataset, at: window.scrollY, before, after: page() };
    }, to);
    expect(seen, `a page that scrolls by ${range}, scrolled to ${to}`).toMatchObject({ changes: 1, small: true, at: to });
    expect(seen.after).toEqual(seen.before);
  }
});

/** The test board as it is, its weather tile with a refresh script. */
async function tiles(world: World, viewport: { width: number; height: number }, touch: boolean) {
  const user = await world.user('kachel', { name: 'Mira Example', files: () => boardFiles(1), viewport, touch });
  await user.runner.connect();
  await user.page.goto('/');
  await expect(user.page.locator(pinned('weather'))).toBeVisible();
  return user;
}

test('at rest a tile\'s bar is its title and its marks, one of them for something wrong; under the pointer and on keyboard focus it holds full screen, the arrow that collapses it and the three dots, whose menu has everything else and how current it is and who sees it', async ({ world }) => {
  const { page, runner } = await tiles(world, { width: 1440, height: 900 }, false);
  const origin = new URL(page.url()).origin;
  expect((await page.request.fetch('/api/shares/weather', { method: 'PUT', headers: { origin }, data: { lists: [], instance: 'view' } })).status()).toBe(200);
  const now = Date.now();
  await runner.uploadRefreshStatus({ weather: { ok: true, lastRun: new Date(now - 12 * 60_000).toISOString(), lastSuccess: new Date(now - 12 * 60_000).toISOString(), nextRun: null, message: '' } });
  await page.reload();
  const tile = page.locator(pinned('weather'));
  await page.mouse.move(1, 1);
  // At rest: the title and the glyph of who sees it, a mark and no button; no words of how current it is, no actions.
  const badge = tile.locator('.share-badge');
  await expect(badge).toBeVisible();
  await expect(badge).toHaveText('');
  await expect(badge).toHaveAccessibleName('Shared with everyone on this server.');
  await expect(tile.locator('.tile-refresh')).toBeHidden();
  for (const action of await tile.locator('.tile-action').all()) await expect(action).toHaveCSS('opacity', '0');
  await expect(tile.locator('.tile-title')).toHaveAttribute('title', 'Updated 12 minutes ago\nShared with everyone on this server.');
  // On hover: the words, and the bar's only three buttons besides the title, full screen, the three
  // dots and, at the bar's end, the arrow that collapses it (it has something to show, so it is open).
  await tile.locator('.tile-title').hover();
  await expect(tile.locator('.tile-refresh')).toHaveText('Updated 12 minutes ago');
  await expect(tile.locator('.tile-bar button')).toHaveText(['Weather', '', '', '']);
  await expect(tile.locator('.tile-action')).toHaveCount(3);
  await expect(tile.locator('.tile-bar button').nth(3)).toHaveAccessibleName('Collapse Weather');
  await expect(tile.locator('.tile-bar button').nth(3)).toHaveAttribute('aria-expanded', 'true');
  for (const action of await tile.locator('.tile-action').all()) await expect(action).toHaveCSS('opacity', '1');
  await page.mouse.move(1, 1);
  await expect(tile.locator('.tile-refresh')).toBeHidden();
  // With the keyboard: from the title on, full screen, the dots and the arrow show while the focus is in the tile.
  await tile.getByRole('button', { name: 'Open Weather', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(tile.getByRole('button', { name: 'Open Weather in full screen' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(tile.getByRole('button', { name: 'More for Weather' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(tile.getByRole('button', { name: 'Collapse Weather' })).toBeFocused();
  for (const action of await tile.locator('.tile-action').all()) await expect(action).toHaveCSS('opacity', '1');
  // The menu says how current it is and who sees it, and holds what the bar had.
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: 'More for Weather' });
  await expect(menu.getByTestId('tile-note')).toHaveText(['Updated 12 minutes ago', 'Shared with everyone on this server.']);
  await expect(menu.getByRole('menuitem')).toHaveText(['Run the refresh script now', 'Chat about Weather', 'Add from a file…', 'Change this tile…', 'Share', 'Take off the board', 'More…']);
  await expect(menu.getByRole('menuitem', { name: 'Run the refresh script now' })).toBeFocused();
  await page.keyboard.press('Escape');
  // A refresh that failed shows at rest as the tile's one mark; the notices say what.
  await runner.uploadRefreshStatus({ weather: { ok: false, lastRun: new Date().toISOString(), lastSuccess: null, nextRun: null, message: 'The service answered 503.' } });
  await page.mouse.move(1, 1);
  await page.locator('.board-title').focus();
  await expect(tile.locator('.tile-refresh')).toBeHidden();
  await expect(tile.getByRole('img', { name: 'Something is wrong with Weather. The notifications say what.' })).toBeVisible();
  await expect(noticeOf(await openNotices(page), 'refresh-failed').locator('.notice-title')).toHaveText('Weather could not refresh', { timeout: 10_000 });
});

test('at rest the bar\'s hidden buttons take no room: a title two columns wide is not cut, the marks stand at the bar\'s end; under the pointer only the title shortens, nothing on the board moves; in Arrange the size badge covers no mark', async ({ world }) => {
  const files = () => {
    const base = boardFiles(1);
    const board = JSON.parse(base['board.json']!) as { pinned: { widget: string; x: number; y: number; w: number; h: number }[] };
    board.pinned = board.pinned.map((entry) => (entry.widget === 'echo' ? { ...entry, w: 2 } : entry));
    return { ...base, 'board.json': JSON.stringify(board), 'widgets/echo/widget.json': JSON.stringify({ version: 1, title: 'Shopping list', size: { w: 2, h: 2 } }) };
  };
  const { page, runner } = await world.user('ruhe', { name: 'Mira Example', files, viewport: { width: 1280, height: 800 } });
  await runner.connect();
  await page.goto('/');
  const origin = new URL(page.url()).origin;
  expect((await page.request.fetch('/api/shares/weather', { method: 'PUT', headers: { origin }, data: { lists: [], instance: 'view' } })).status()).toBe(200);
  await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');
  await runner.uploadRefreshStatus({ weather: { ok: false, lastRun: new Date().toISOString(), lastSuccess: null, nextRun: null, message: 'The service answered 503.' } });
  await page.reload();
  await page.mouse.move(1, 1);
  const shopping = page.locator(pinned('echo'));
  const weather = page.locator(pinned('weather'));
  await expect(weather.locator('.tile-mark')).toBeVisible();
  // A title two columns wide is whole: no button takes its room at rest.
  const cut = (tile: Locator) => tile.locator('.tile-title').evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(await cut(shopping), 'Shopping list is not cut at rest').toBe(false);
  // The marks stand at the bar's end: the last of them ends where the bar's padding begins.
  const end = async (tile: Locator) => {
    const bar = (await tile.locator('.tile-bar').boundingBox())!;
    const last = (await tile.locator('.tile-bar > :is(.tile-alert, .share-badge)').last().boundingBox())!;
    return bar.x + bar.width - (last.x + last.width);
  };
  expect(await end(weather)).toBeLessThanOrEqual(8);
  await expect(weather.locator('.tile-bar > .share-badge')).toBeVisible();
  // Under the pointer the buttons appear: nothing on the board moves, the tiles and their pages keep their places.
  const boxes = () => page.locator('.grid > .cell').evaluateAll((cells) => cells.map((cell) => {
    const at = (el: Element | null) => (el ? ((r) => [r.x, r.y, r.width, r.height].map(Math.round).join(','))(el.getBoundingClientRect()) : '');
    return `${at(cell)} ${at(cell.querySelector('.tile-body'))}`;
  }));
  const before = await boxes();
  await weather.locator('.tile-title').hover();
  await expect(weather.getByRole('button', { name: 'More for Weather' })).toHaveCSS('opacity', '1');
  expect((await weather.getByRole('button', { name: 'More for Weather' }).boundingBox())!.width).toBeGreaterThan(20);
  expect(await boxes()).toEqual(before);
  await shopping.locator('iframe').hover();
  await expect(shopping.getByRole('button', { name: 'More for Shopping list' })).toHaveCSS('opacity', '1');
  expect(await boxes()).toEqual(before);
  await page.mouse.move(1, 1);
  // In Arrange the remove button stands at the bar's end, where no mark shows; the size only while it changes.
  await chooseInMenu(page, 'Arrange');
  await expect(page.locator('.arrange-layer').first()).toBeVisible();
  await expect(page.locator('.arrange-size')).toHaveCount(0);
  await expect(weather.locator('.tile-mark')).toBeHidden();
  await expect(weather.locator('.share-badge')).toBeHidden();
});

test('on a phone a tile\'s bar holds its title, which opens it, the arrow that collapses it, and its menu, which has refresh and share', async ({ world }) => {
  const { page, runner } = await tiles(world, { width: 390, height: 844 }, true);
  const now = Date.now();
  await runner.uploadRefreshStatus({ weather: { ok: true, lastRun: new Date(now - 5 * 60_000).toISOString(), lastSuccess: new Date(now - 5 * 60_000).toISOString(), nextRun: null, message: '' } });
  await page.reload();
  const tile = page.locator(pinned('weather'));
  await tile.scrollIntoViewIfNeeded();
  await expect(tile.locator('.tile-bar :is(button, a):visible')).toHaveCount(3);
  await expect(tile.getByRole('button', { name: 'Open Weather', exact: true })).toBeVisible();
  await expect(tile.getByRole('button', { name: 'Collapse Weather', exact: true })).toBeVisible();
  await tile.getByRole('button', { name: 'More for Weather' }).tap();
  const menu = page.getByRole('menu', { name: 'More for Weather' });
  await expect(menu.getByTestId('tile-note')).toHaveText(['Updated 5 minutes ago']);
  // Arrange on a phone too, where it orders the column (phone-arrange.spec.ts).
  await expect(menu.getByRole('menuitem')).toHaveText(['Run the refresh script now', 'Chat about Weather', 'Add from a file…', 'Change this tile…', 'Share', 'Take off the board', 'More…']);
  await menu.getByRole('menuitem', { name: 'Run the refresh script now' }).tap();
  await runner.waitForTrigger('refresh');
  await tile.getByRole('button', { name: 'More for Weather' }).tap();
  await menu.getByRole('menuitem', { name: 'Share' }).tap();
  await expect(page.getByRole('dialog', { name: 'Share “Weather”' })).toBeVisible();
});
