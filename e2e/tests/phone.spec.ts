// The page on a phone: a touch screen (pointer: coarse, no hover) at the device's pixel ratio, upright
// and on its side. Nothing leaves the screen or scrolls it sideways, the top bar keeps every button
// (top-bar.spec.ts says more of it),
// what a finger taps is 44 by 44 pixels, an input's text is 16 pixels (iOS zooms the page for less),
// a dialog's buttons and the chat's input stay on a screen that the on-screen keyboard made short, the
// page behind a dialog stays still, a popover opens where it can be seen, and arranging with a finger
// scrolls with a swipe and moves a tile that was held.

import type { Locator } from '@playwright/test';
import { chooseChat } from '../support/chat.ts';
import type { AgentState, Trigger } from '../support/fake-runner.ts';
import { boardFiles, expect, pinned, test, type World } from '../support/server.ts';
import { agentChecks, chooseInMenu, openHint, openSetting, openSettings, settingsList, tapArea, tileMenuEntry } from '../support/menu.ts';
import { sideways } from '../support/page.ts';

const PHONES = [
  { width: 360, height: 640 },
  { width: 640, height: 360 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
];

/** The on-screen keyboard takes half of an upright phone. */
const KEYBOARD = { width: 390, height: 420 };

const NAME = 'Annemarie-Friederike von Hohenzollern';
const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

/** A board with everything the header can show: a draft that differs from the published board, and a problem. */
function files(version: number): Record<string, string> {
  const base = boardFiles(version);
  const board = JSON.parse(base['board.json']!) as { title: string; pinned: object[] };
  board.title = 'Familienzentrale Kastanienallee';
  board.pinned.push({ widget: 'broken', x: 6, y: 2, w: 4, h: 2 }, { widget: 'tiny', x: 10, y: 2, w: 2, h: 1 });
  return {
    ...base,
    'board.json': JSON.stringify(board),
    'widgets/broken/index.html': '<p>broken</p>',
    'widgets/broken/widget.json': '{ "version": 1,',
    // Two columns of the grid: on a phone on its side, about 120 pixels wide.
    'widgets/tiny/index.html': '<p>Bio</p>',
    'widgets/tiny/widget.json': JSON.stringify({ version: 1, title: 'Müllabfuhr', size: { w: 2, h: 1 }, refresh: { command: './r.mjs', every: '1h' } }),
  };
}

async function phone(world: World, viewport = PHONES[0]!, onRun?: (run: Trigger & { run: string }, runner: import('../support/fake-runner.ts').FakeRunner) => Promise<void>) {
  const user = await world.user('annemarie-friederike-', { name: NAME, files: () => files(1), viewport, touch: true, onRun });
  await user.runner.connect();
  await user.runner.reportAgents({ claude: agent });
  await user.runner.reportSecrets(true);
  // The working copy differs from the latest commit.
  await user.runner.edit(files(2));
  const origin = new URL(user.runner.hubUrl).origin;
  expect((await user.page.request.fetch('/api/agents/active', { method: 'PUT', headers: { origin }, data: { agent: 'claude' } })).status()).toBe(200);
  await user.page.goto('/');
  await expect(user.page.locator('.conn')).toHaveAttribute('data-connection', 'live');
  await expect(user.page.locator('.notices-button')).toBeVisible();
  return user;
}

async function box(locator: Locator) {
  const b = await locator.boundingBox();
  if (!b) throw new Error(`${locator} has no box`);
  return b;
}

async function expectTappable(locator: Locator, what: string) {
  const area = await tapArea(locator);
  expect(area.width, `${what}: width`).toBeGreaterThanOrEqual(44);
  expect(area.height, `${what}: height`).toBeGreaterThanOrEqual(44);
}

test('upright and on its side, nothing scrolls sideways and the header keeps every button on the screen, beside a title that can be read', async ({ world }) => {
  const { page } = await phone(world);
  for (const size of PHONES) {
    await page.setViewportSize(size);
    await page.goto('/');
    await expect(page.locator('.notices-button')).toBeVisible();
    expect(await sideways(page), `${size.width}x${size.height}`).toBeLessThanOrEqual(0);
    for (const selector of ['.chat-button', '.notices-button', '.account-button']) {
      const b = await box(page.locator(selector));
      expect(b.x, `${selector} at ${size.width}`).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width, `${selector} at ${size.width}`).toBeLessThanOrEqual(size.width);
      await expectTappable(page.locator(selector), `${selector} at ${size.width}`);
    }
    // The title is not squeezed away by the buttons, and the account stays on its line.
    const title = await box(page.locator('.board-title'));
    expect(title.width, `title at ${size.width}`).toBeGreaterThan(200);
    const account = await box(page.locator('.account-button'));
    expect(account.y, `account at ${size.width}`).toBeLessThan(title.y + title.height);
    await expect(page.getByRole('button', { name: 'Notifications: a problem' })).toBeVisible();
    // The account menu opens on the screen, and can be scrolled when the screen is low.
    await page.locator('.account-button').click();
    const menu = page.getByRole('menu', { name: 'Account' });
    const m = await box(menu);
    expect(m.x).toBeGreaterThanOrEqual(0);
    expect(m.x + m.width).toBeLessThanOrEqual(size.width);
    expect(m.y + m.height, `menu at ${size.width}x${size.height}`).toBeLessThanOrEqual(size.height);
    await menu.getByRole('menuitem', { name: 'Sign out' }).scrollIntoViewIfNeeded();
    await expect(menu.getByRole('menuitem', { name: 'Sign out' })).toBeInViewport();
    await expectTappable(menu.getByRole('menuitem', { name: /^Settings/ }), 'a menu item');
    await page.keyboard.press('Escape');
  }
});

test('a tile\'s title keeps its room, its buttons take a finger, and its menu opens where it can be seen', async ({ world }) => {
  const { page } = await phone(world);
  const tile = page.locator(pinned('echo'));
  // Shared with everyone and its page: the badge gives way before the title does.
  const origin = new URL(page.url()).origin;
  expect((await page.request.fetch('/api/shares/echo', { method: 'PUT', headers: { origin }, data: { lists: [], instance: 'view', page: true } })).status()).toBe(200);
  await expect(tile.locator('.share-badge')).toBeVisible();
  for (const size of PHONES) {
    await page.setViewportSize(size);
    const title = tile.locator('.tile-title');
    expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth), `the title "Echo" whole at ${size.width}`).toBe(true);
    // 44 by 44; in a tile of a few of the grid's columns (a phone on its side) as tall as the bar and
    // narrower: 36 pixels up to 300 pixels of tile, less up to 200 (tile.css), and always inside it.
    const t = await box(tile);
    const least = t.width > 300 ? 44 : t.width > 200 ? 36 : 16;
    for (const button of await tile.locator('.tile-bar :is(button, a):visible').all()) {
      const area = await tapArea(button);
      expect(area.height, `a tile's button at ${size.width}`).toBeGreaterThanOrEqual(44);
      expect(area.width, `a tile's button at ${size.width}, in a tile ${t.width} wide`).toBeGreaterThanOrEqual(least);
      const b = await box(button);
      expect(b.x + b.width, `a tile's button inside the tile at ${size.width}`).toBeLessThanOrEqual(t.x + t.width);
    }
  }
  // Every tile's buttons stay inside it, the narrowest of the grid included.
  for (const size of PHONES) {
    await page.setViewportSize(size);
    for (const each of await page.locator('[data-zone="pinned"].tile').all()) {
      const t = await box(each);
      for (const button of await each.locator('.tile-bar :is(button, a):visible').all()) {
        const b = await box(button);
        expect(b.x + b.width, `${await each.getAttribute('data-widget')} at ${size.width}`).toBeLessThanOrEqual(t.x + t.width + 0.5);
      }
    }
  }
  // A tile low on the screen: its menu opens above the button rather than past the screen's end.
  await page.setViewportSize(PHONES[0]!);
  await tile.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - window.innerHeight + 60));
  await tile.getByRole('button', { name: 'More for Echo' }).click();
  const menu = page.getByRole('menu', { name: 'More for Echo' });
  await expect(menu).toBeVisible();
  const m = await box(menu);
  expect(m.y).toBeGreaterThanOrEqual(0);
  expect(m.y + m.height).toBeLessThanOrEqual(PHONES[0]!.height);
});

test('every input has text of 16 pixels and every control in the settings takes a finger', async ({ world }) => {
  const { page } = await phone(world, { width: 390, height: 844 });
  const dialog = await openSettings(page);
  // The list: the search and every entry.
  await expect(dialog.getByRole('searchbox')).toBeVisible();
  expect(await dialog.getByRole('searchbox').evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  for (const entry of await settingsList(page).getByRole('link').all()) await expectTappable(entry, `the entry ${await entry.textContent()}`);
  for (const tab of ['Look', 'Your AI', 'Routines', 'Keys and passwords', 'Database', 'Your page', 'Your account', 'Signing in']) {
    if (await dialog.getByRole('button', { name: 'Back to the settings' }).isVisible()) await dialog.getByRole('button', { name: 'Back to the settings' }).click();
    await settingsList(page).getByRole('link', { name: tab }).click();
    await expect(dialog.getByRole('heading', { name: tab, level: 2 })).toBeVisible();
    for (const input of await dialog.locator('input:not([type=radio]):not([type=checkbox]):not([type=range]):not([type=file]):not([type=color]), select, textarea').all()) {
      if (!(await input.isVisible())) continue;
      expect(await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)), `an input in ${tab}`).toBeGreaterThanOrEqual(16);
    }
    for (const control of await dialog.locator('button:visible, [role=radio]:visible, .segmented label:visible').all()) {
      if (await control.isDisabled()) continue;
      await expectTappable(control, `${tab}: ${(await control.getAttribute('aria-label')) ?? (await control.textContent())?.trim()}`);
    }
  }
  expect(await sideways(page)).toBeLessThanOrEqual(0);
});

test('with the keyboard up, a sheet\'s buttons and the chat\'s input stay on the screen, and the page behind a dialog stays still', async ({ world, browserName }) => {
  let release!: () => void;
  const answering = new Promise<void>((resolve) => (release = resolve));
  const { page } = await phone(world, { width: 390, height: 844 }, async (run, r) => {
    await r.runEvents(run.run, [{ type: 'activity', label: 'Lese die Wettervorhersage' }]);
    await answering;
    const long = Array.from({ length: 40 }, (_, i) => `Zeile ${i + 1}: Donaudampfschifffahrtsgesellschaftskapitänsmütze und https://www.dwd.de/DE/wetter/vorhersage_aktuell/berlin_brandenburg/vhs_bbb_node.html`).join('\n\n');
    await r.runEvents(run.run, [{ type: 'end', ok: true, text: `${long}\n\n| Tag | Temperatur | Niederschlag | Wind |\n| --- | --- | --- | --- |\n| Freitag | 4 bis 7 °C | 85 % | Südwest, 35 km/h, Böen bis 60 km/h |`, error: null, commit: null }]);
  });
  // The settings, with the keyboard up: Done is on the screen without scrolling to it.
  await openSetting(page, 'Look');
  const dialog = page.locator('dialog.settings-dialog');
  await expect(dialog).toBeVisible();
  // The board behind it, scrolled a little (a script may, a finger may not).
  await page.evaluate(() => document.documentElement.scrollTo(0, 120));
  const scrolled = await page.evaluate(() => window.scrollY);
  expect(scrolled).toBeGreaterThan(0);
  await page.setViewportSize(KEYBOARD);
  await expect.poll(async () => (await box(dialog)).y + (await box(dialog)).height).toBeLessThanOrEqual(KEYBOARD.height + 0.5);
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeInViewport();
  // The page behind it stays where it was, whatever the finger does over the dimmed part.
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflow)).toBe('hidden');
  // (Mobile WebKit has no wheel.)
  if (browserName === 'chromium') {
    await page.mouse.move(195, 10);
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(200);
  }
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toBeHidden();

  // The chat: a long answer wraps, and the input and Send stay above the keyboard while it has the focus.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Chat' }).click();
  const input = page.getByLabel('Message to the assistant');
  await input.fill('Wie wird das Wetter morgen?');
  await input.press('Enter');
  const panel = page.getByRole('complementary', { name: 'Chat' });
  // While the agent works, the chat says so; the dock is not there while the chat is open.
  await expect(panel.locator('.chat-live')).toBeVisible();
  await expect(panel.getByRole('tab', { name: 'Assistant' }).locator('.chat-tab-running')).toBeVisible();
  await expect(page.locator('.board-dock')).toHaveCount(0);
  release();
  await expect(panel.locator('.chat-msg[data-role="agent"] .chat-bubble')).toContainText('Zeile 40');
  await page.setViewportSize(KEYBOARD);
  await input.focus();
  await expect(input).toBeInViewport();
  await expect(panel.getByRole('button', { name: 'Send' })).toBeInViewport();
  expect(await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  await expectTappable(panel.getByRole('button', { name: 'Send' }), 'Send');
  await expectTappable(panel.getByRole('button', { name: 'Back to the board' }), 'Back to the board');
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  const p = await box(panel);
  expect(p.x).toBeGreaterThanOrEqual(0);
  expect(p.x + p.width).toBeLessThanOrEqual(KEYBOARD.width);
});

test('arranging with a finger: a swipe over the tiles scrolls the board, and a tile that is held moves', async ({ world, browserName }) => {
  test.skip(browserName !== 'chromium', 'touches are sent through the DevTools protocol');
  const { page, runner } = await phone(world, { width: 844, height: 390 });
  await chooseInMenu(page, 'Arrange');
  const how = await openHint(page.locator('.arrange-bar'), 'Arranging the board');
  await expect(how.locator('.arrange-hint-touch')).toBeVisible();
  await expect(how.locator('.arrange-hint-pointer')).toBeHidden();
  await page.keyboard.press('Escape');
  const layer = page.locator('.arrange-layer[data-widget="echo"]');
  await layer.scrollIntoViewIfNeeded();
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });

  // The tile near the top of the screen, and the board at rest: a finger that lands on a page still
  // gliding stops it instead of holding a tile.
  const rest = await layer.evaluate((el) => Math.max(0, Math.round(el.getBoundingClientRect().top + window.scrollY - 60)));
  const settle = () =>
    expect
      .poll(async () => {
        await page.evaluate((y) => window.scrollTo(0, y), rest);
        await page.waitForTimeout(250);
        return page.evaluate(() => window.scrollY);
      })
      .toBe(rest);
  await settle();

  // A swipe up over a tile scrolls the board and moves nothing.
  const start = await box(layer);
  const edits = () => runner.received.filter((t) => t.type === 'board-edit').length;
  const before = edits();
  await touch('touchStart', start.x + start.width / 2, start.y + 130);
  for (let i = 1; i <= 10; i++) await touch('touchMove', start.x + start.width / 2, start.y + 130 - i * 10);
  await touch('touchEnd');
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(rest + 20);
  await page.waitForTimeout(700);
  expect(edits()).toBe(before);

  // Held a moment, then dragged over the next one, which is as large: they change places, and the page does not scroll.
  await settle();
  const tile = await box(layer);
  const column = (await box(page.locator('.grid'))).width / 12;
  const x = tile.x + tile.width / 2;
  const y = tile.y + Math.min(tile.height / 2, 60);
  await touch('touchStart', x, y);
  // Picked up once held (350 ms): the cell says so.
  await expect(page.locator('.cell[data-moving]')).toHaveCount(1);
  for (let i = 1; i <= 10; i++) await touch('touchMove', x + (i * column * 2.2) / 10, y);
  await touch('touchEnd');
  expect(await page.evaluate(() => window.scrollY)).toBe(rest);
  const edit = await runner.waitForTrigger('board-edit', (t) => Boolean(t.layout?.pinned.some((p) => p.widget === 'echo' && p.x === 4)));
  expect(edit.layout?.pinned.find((p) => p.widget === 'version')).toMatchObject({ x: 0, y: 0 });
  // The corner takes a finger.
  await expectTappable(page.locator('.arrange-layer[data-widget="echo"] .arrange-resize'), 'the corner');
});

test('on a phone on its side, nothing is under the notch or the home indicator', async ({ world, browserName }) => {
  test.skip(browserName !== 'chromium', 'safe areas are set through the DevTools protocol');
  const { page } = await phone(world, { width: 844, height: 390 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { top: 0, left: 47, right: 47, bottom: 21 } } as never);
  await page.goto('/');
  for (const selector of ['.board-title', '.account-button', pinned('echo')]) {
    const b = await box(page.locator(selector));
    expect(b.x, selector).toBeGreaterThanOrEqual(47);
    expect(b.x + b.width, selector).toBeLessThanOrEqual(844 - 47);
  }
  await page.getByRole('button', { name: 'Chat' }).click();
  const chat = page.getByRole('complementary', { name: 'Chat' });
  // Once it has slid in.
  await expect.poll(async () => (await box(chat)).x + (await box(chat)).width).toBeLessThanOrEqual(844 - 47);
  const send = await box(page.getByRole('button', { name: 'Send' }));
  expect(send.y + send.height).toBeLessThanOrEqual(390 - 21);
});

test('a sign-in that waits for a pasted code is still there after the page was loaded again, as a phone does with a tab in the background', async ({ world }) => {
  const user = await world.user('reload', {
    name: NAME,
    viewport: { width: 390, height: 844 },
    touch: true,
    async onLogin(login, r) {
      await r.loginStep(login.id, { step: 'link', url: 'https://claude.ai/oauth/authorize?code=true&state=made-up', userCode: null });
      await r.askForCode(login.id);
    },
  });
  await user.runner.connect();
  await user.runner.reportAgents({ claude: { ...agent, signedIn: false, method: null } });
  const { page, runner } = user;
  await page.goto('/');
  await openSetting(page, 'Your AI');
  await page.locator('[data-agent="claude"]').getByRole('button', { name: 'Connect' }).click();
  const dialog = page.getByRole('dialog', { name: 'Connect Claude' });
  await dialog.getByRole('button', { name: 'Start sign-in' }).click();
  await expect(dialog.getByLabel('Code from claude.ai')).toBeEnabled();
  // The user went to the vendor's site; coming back, the phone loads the page again.
  await page.reload();
  const field = dialog.getByLabel(/^Code from/);
  await expect(field).toBeEnabled();
  expect(await field.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  await field.fill('pasted-after-reload#state');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByText('Claude is connected', { exact: true })).toBeVisible();
  expect(runner.codes).toEqual(['pasted-after-reload#state']);
});


// On a phone: the agents panel with points that are not built (OpenCode run the
// way numbered 1, with nothing built, Antigravity run the way numbered 1), and one's own page that is off.
test('the agents panel with points not built yet, and one\'s own page that is off, stay on the screen and take a finger', async ({ world }) => {
  const { page, runner, handle } = await phone(world);
  await runner.reportAgents({
    claude: agent,
    opencode: { ...agent, version: '1.19.0', signedIn: null, method: null, internetLevels: ['off', 'open'], separationRev: 1 },
    antigravity: { ...agent, version: '1.5.17', internetLevels: ['search', 'open'] },
  });
  const origin = new URL(page.url()).origin;
  expect((await page.request.fetch('/api/shares/echo', { method: 'PUT', headers: { origin }, data: { lists: [], instance: false, page: true } })).status()).toBe(200);
  for (const size of PHONES) {
    await page.setViewportSize(size);
    await page.goto('/');
    await openSetting(page, 'Your AI');
    const dialog = page.getByRole('dialog', { name: 'Your AI' });
    await expect(dialog).toBeVisible();
    const d = await box(dialog);
    for (const name of ['opencode', 'antigravity']) {
      const section = await agentChecks(dialog, name);
      await expect(section.locator('[data-state="not_built"]').first()).toBeVisible();
      await expect(section.getByTestId('separation-not-built')).toBeVisible();
      for (const part of await section.locator('.separation-point, .separation-not-built').all()) {
        const b = await box(part);
        expect(b.x, `${name} at ${size.width}`).toBeGreaterThanOrEqual(d.x - 0.5);
        expect(b.x + b.width, `${name} at ${size.width}`).toBeLessThanOrEqual(d.x + d.width + 0.5);
      }
      // "Not built yet" whole, beside a sentence that wraps.
      for (const chip of await section.locator('.separation-chip').all()) {
        expect(await chip.evaluate((el) => el.scrollWidth <= el.clientWidth), `a chip of ${name} at ${size.width}`).toBe(true);
      }
    }
    const check = (await agentChecks(dialog, 'claude')).getByRole('button', { name: 'Check' });
    await check.scrollIntoViewIfNeeded();
    await expectTappable(check, `Check at ${size.width}`);
    expect(await sideways(page), `the agents panel at ${size.width}x${size.height}`).toBeLessThanOrEqual(0);
    await page.keyboard.press('Escape');

    await page.goto(`/${handle}`);
    const off = page.getByTestId('own-page-off');
    await expect(off.getByRole('heading', { name: 'Your page is off' })).toBeVisible();
    await expect(off.getByTestId('own-page-waiting')).toHaveText('1 tile is set to show on your page. It appears when you switch the page on.');
    expect(await sideways(page), `the page that is off at ${size.width}x${size.height}`).toBeLessThanOrEqual(0);
    for (const link of await off.getByRole('link').all()) {
      await expectTappable(link, `${await link.textContent()} at ${size.width}`);
      const b = await box(link);
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(size.width);
      expect(b.y + b.height, `${await link.textContent()} at ${size.width}x${size.height}`).toBeLessThanOrEqual(size.height);
    }
  }
});

test('Escape pressed twice in a row in the settings closes them and leaves the board where it is', async ({ world }) => {
  const { page } = await phone(world);
  await openSetting(page, 'Look');
  // From the entry back to the list.
  await page.keyboard.press('Escape');
  await expect(settingsList(page)).toBeVisible();
  // Two presses before the browser has gone back: the second must not go back again, out of the board.
  await Promise.all([page.keyboard.press('Escape'), page.keyboard.press('Escape')]);
  await expect(page.locator('dialog.settings-dialog')).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(new URL(page.url()).pathname).toBe('/');
  await expect(page.locator(pinned('echo'))).toBeVisible();
});

test('the back gesture with the chat open closes the chat and leaves the board where it was; a second back does what it did before; a wide screen keeps no entry for the chat', async ({ world }) => {
  const { page } = await phone(world, { width: 390, height: 844 });
  // The board was reached from the gallery: one back from the board goes there.
  await page.goto('/gallery');
  await page.getByRole('link', { name: /^Back to the board/ }).click();
  await expect(page).toHaveURL(/\/$/);
  const panel = page.getByRole('complementary', { name: 'Chat' });
  const chatButton = page.getByRole('button', { name: 'Chat' });
  await page.locator(pinned('weather')).scrollIntoViewIfNeeded();
  const scrolled = await page.evaluate(() => window.scrollY);
  const entries = await page.evaluate(() => window.history.length);

  // The assistant's chat.
  await chatButton.click();
  await expect(panel).toBeVisible();
  await page.goBack();
  await expect(panel).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe('/');
  await expect(page.locator(pinned('echo'))).toBeAttached();
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);

  // A tile chat shown in it counts the same; the way back in the chat goes back over the same entry.
  await chatButton.click();
  await chooseChat(panel, 'Echo');
  await expect(page.getByLabel('Message in the chat of Echo')).toBeVisible();
  await page.goBack();
  await expect(panel).toHaveCount(0);
  await chatButton.click();
  // Two presses before the browser has gone back: the second must not go back again, out of the board.
  await Promise.all([page.keyboard.press('Escape'), page.keyboard.press('Escape')]);
  await expect(panel).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(new URL(page.url()).pathname).toBe('/');
  await chatButton.click();
  await panel.getByRole('button', { name: 'Back to the board' }).click();
  await expect(panel).toHaveCount(0);
  await expect(chatButton).toBeFocused();
  expect(await page.evaluate(() => window.history.length)).toBe(entries + 1);

  // The second back is the one there was before the chat: to the gallery.
  await page.goBack();
  await expect(page).toHaveURL(/\/gallery$/);

  // On a wide screen the chat is a panel beside the board and makes no entry.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  const wide = await page.evaluate(() => window.history.length);
  await chatButton.click();
  await expect(panel).toBeVisible();
  expect(await page.evaluate(() => window.history.length)).toBe(wide);
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await expect(panel).toHaveCount(0);
});

test('the First steps card keeps "Hide" inside its head, and every page ends below the dock', async ({ world }) => {
  const { page } = await phone(world, { width: 360, height: 740 });
  const dockTop = async () => (await box(page.locator('.board-dock'))).y;
  const toEnd = () => page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  for (const size of [
    { width: 360, height: 740 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    await page.goto('/');
    // The board's last tile ends above the dock once the board is scrolled to its end.
    // Tried again while the board still grows (its tiles load): scrolled to the end of what there was, a tile is below it.
    await expect(async () => {
      await toEnd();
      const last = await page.evaluate(() => Math.max(...[...document.querySelectorAll('.cell, .today')].map((el) => el.getBoundingClientRect().bottom)));
      expect(last, `the last tile at ${size.width}`).toBeLessThanOrEqual(await dockTop());
    }).toPass({ timeout: 5000 });

    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator('.account-button').click();
    await page.getByRole('menuitem', { name: 'First steps' }).click();
    const card = page.getByTestId('first-steps');
    await expect(card).toBeVisible();
    const c = await box(card);
    const hide = await box(card.getByRole('button', { name: 'Hide' }));
    expect(hide.x + hide.width, `Hide inside the card at ${size.width}`).toBeLessThanOrEqual(c.x + c.width - 2);
    const head = await box(card.getByRole('heading', { name: 'First steps' }));
    expect(head.x + head.width, `the card's title inside it at ${size.width}`).toBeLessThanOrEqual(hide.x + 0.5);

    // The pages around the board too: what they show, and their foot when the server has one, ends above the dock.
    for (const to of ['/shared', '/gallery']) {
      await page.goto(to);
      await expect(page.locator('main')).toBeVisible();
      await expect(async () => {
        await toEnd();
        const end = await page.evaluate(() => Math.max(...[...document.querySelectorAll('main, .page-foot')].map((el) => el.getBoundingClientRect().bottom)));
        expect(end, `${to} at ${size.width}`).toBeLessThanOrEqual(await dockTop());
      }).toPass({ timeout: 5000 });
    }
  }
});

test('on the board a tile from somebody else has their initials before its buttons, on one line with the title; a folder\'s window is as wide as the screen', async ({ world }) => {
  const other = await world.user('tess', { name: 'Tess Example' });
  await other.runner.connect();
  await other.page.goto('/');
  const origin = new URL(other.page.url()).origin;
  expect((await other.page.request.fetch('/api/shares/echo', { method: 'PUT', headers: { origin }, data: { lists: [], instance: 'view' } })).status()).toBe(200);
  const theirs = `@${other.handle}/echo`;
  const { page, runner } = await world.user('finn', {
    viewport: { width: 390, height: 844 },
    touch: true,
    files: () => ({
      ...boardFiles(1),
      'board.json': JSON.stringify({
        version: 1,
        title: 'Board',
        pinned: [
          { widget: theirs, x: 0, y: 0, w: 4, h: 3 },
          { widget: 'version', x: 4, y: 0, w: 4, h: 2 },
        ],
      }),
    }),
  });
  await runner.connect();
  await page.goto('/');
  const tile = page.locator(pinned(theirs));
  await expect(tile.locator('iframe')).toBeVisible();
  for (const width of [390, 340]) {
    await page.setViewportSize({ width, height: 844 });
    const [title, owner, only, menu, arrow] = await Promise.all(['.tile-title', '.tile-owner', '.tile-view-only', '.tile-menu button', '.tile-collapse'].map((part) => box(tile.locator(part))));
    const order = [title!, owner!, only!, menu!, arrow!];
    for (const [i, part] of order.slice(1).entries()) {
      expect(part.x, `${i + 1} after ${i} at ${width}`).toBeGreaterThanOrEqual(order[i]!.x + order[i]!.width - 1);
      expect(Math.abs(part.y + part.height / 2 - (title!.y + title!.height / 2)), `${i + 1} on the title's line at ${width}`).toBeLessThan(4);
    }
  }
  // Its page keeps off the line under the bar.
  const bar = await box(tile.locator('.tile-bar'));
  expect((await box(tile.locator('iframe'))).y - (bar.y + bar.height)).toBeGreaterThanOrEqual(6);

  await (await tileMenuEntry(page.locator(pinned('version')), 'Put into folder…')).tap();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect.poll(async () => (await box(dialog)).width).toBe(340);
});

test('on "Shared with me" a tile names its owner once, in the group\'s head, and "Put on my board" shows its words', async ({ world }) => {
  const other = await world.user('theo', { name: 'Theo Example' });
  await other.runner.connect();
  await other.page.goto('/');
  const origin = new URL(other.page.url()).origin;
  expect((await other.page.request.fetch('/api/shares/echo', { method: 'PUT', headers: { origin }, data: { lists: [], instance: 'view' } })).status()).toBe(200);
  const { page } = await phone(world, { width: 360, height: 740 });
  for (const size of [
    { width: 360, height: 740 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    await page.goto('/shared');
    const group = page.getByRole('region', { name: 'Shared by Theo Example' }).first();
    await expect(group.locator('.owner-name')).toHaveText('Theo Example');
    await expect(group.getByText('Theo Example', { exact: true }).filter({ visible: true })).toHaveCount(1);
    await expect(group.locator('.tile-owner')).toBeHidden();
    const put = group.getByRole('button', { name: 'Put Echo on my board' });
    await expect(put).toBeVisible();
    await expect(put.getByText('Put on my board', { exact: true })).toBeVisible();
    const tile = await box(group.locator('.tile').first());
    const p = await box(put);
    expect(p.x + p.width, `the button inside the tile at ${size.width}`).toBeLessThanOrEqual(tile.x + tile.width);
    await expectTappable(put, `Put on my board at ${size.width}`);
    expect(await sideways(page), `/shared at ${size.width}`).toBeLessThanOrEqual(0);
  }
});

test('the gallery\'s filter is one row that scrolls sideways without a scrollbar, with the chosen segment in view', async ({ world }) => {
  const { page } = await phone(world, { width: 360, height: 740 });
  for (const size of [
    { width: 360, height: 740 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    await page.goto('/gallery');
    const filter = page.getByRole('radiogroup', { name: 'Show' });
    await expect(filter).toBeVisible();
    const segments = filter.locator('label');
    const ys = new Set<number>();
    for (const segment of await segments.all()) ys.add(Math.round((await box(segment)).y));
    expect(ys.size, `one row at ${size.width}`).toBe(1);
    const f = await box(filter);
    expect(f.x + f.width).toBeLessThanOrEqual(size.width);
    // It scrolls sideways, and no scrollbar takes room under it.
    expect(await filter.evaluate((el) => el.scrollWidth > el.clientWidth), `scrolls at ${size.width}`).toBe(true);
    expect(await filter.evaluate((el) => (el as HTMLElement).offsetHeight - el.clientHeight - parseFloat(getComputedStyle(el).borderTopWidth) - parseFloat(getComputedStyle(el).borderBottomWidth))).toBe(0);
    // The last segment, chosen, is scrolled into view; the first again too.
    for (const name of ['Ideas', 'All']) {
      await filter.getByRole('radio', { name, exact: true }).check({ force: true });
      const s = await box(filter.locator('label').filter({ has: page.getByRole('radio', { name, exact: true }) }));
      expect(s.x, `${name} in view at ${size.width}`).toBeGreaterThanOrEqual(f.x - 0.5);
      expect(s.x + s.width, `${name} in view at ${size.width}`).toBeLessThanOrEqual(f.x + f.width + 0.5);
    }
    expect(await sideways(page), `the gallery at ${size.width}`).toBeLessThanOrEqual(0);
  }
});

test('the chat\'s focus ring goes around the composer, never on the field inside it, with a finger and with the keyboard on a wide screen', async ({ world }) => {
  const { page } = await phone(world, { width: 390, height: 844 });
  const ring = (selector: string) =>
    page.locator(selector).evaluate((el) => {
      const s = getComputedStyle(el);
      return { outline: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0, shadow: s.boxShadow !== 'none' };
    });
  await page.getByRole('button', { name: 'Chat' }).click();
  const input = page.getByLabel('Message to the assistant');
  await page.setViewportSize(KEYBOARD);
  await input.focus();
  expect((await ring('.chat-input')).outline, 'no ring on the field').toBe(false);
  // The ring comes with the focus, which the resize for the keyboard can take a moment to settle.
  await expect.poll(async () => ((c) => c.outline || c.shadow)(await ring('.chat-composer')), { message: 'a ring around the composer' }).toBe(true);
  await page.getByRole('button', { name: 'Back to the board' }).click();

  // A wide screen, by the keyboard.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('button', { name: 'Chat' }).click();
  await page.getByRole('button', { name: 'Attach files' }).focus();
  await page.keyboard.press('Tab');
  await expect(input).toBeFocused();
  expect(await input.evaluate((el) => el.matches(':focus-visible'))).toBe(true);
  expect((await ring('.chat-input')).outline, 'no ring on the field').toBe(false);
  const wide = await ring('.chat-composer');
  expect(wide.outline || wide.shadow, 'a ring around the composer').toBe(true);
});
