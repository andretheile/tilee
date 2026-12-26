// The wall mode (shell/src/parts/wall.ts, page/Wall.tsx): a tablet that shows the board all day. Only
// the tiles, kept in this browser by `?wall=1`; the way out by a touch and two presses, or the
// keyboard; the start and the times in the settings; black at night, and the touch that ends it
// reaches no tile; the state's age while the hub is away, for hours, and the way back; the reload
// after an update once nobody touches it, never in a circle; the word about a session that ended; a
// screen lock asked for again; and a board larger than the screen. Hours pass on Playwright's clock.

import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { G } from '../support/german.ts';
import { ROOT, startRestartableHub, type ServerHub } from '../support/hub.ts';
import { openSetting, readHint } from '../support/menu.ts';
import { tempFolder } from '../support/temp.ts';
import { apiCall, boardFiles, createAccount, expect, frame, isSamePage, markPage, pinned, signIn, test, uniqueHandle } from '../support/server.ts';

const TABLET = { width: 1024, height: 768 };
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const wallButton = (page: Page) => page.locator('.wall-button');
const night = (page: Page) => page.locator('dialog.wall-night');
const old = (page: Page) => page.getByTestId('wall-old');

/** A tile that counts the presses it gets. */
const COUNTER = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>html,body{margin:0;height:100%}button{width:100%;height:100%}</style></head><body>
<button type="button" id="tick">0</button>
<script>var n = 0; document.getElementById('tick').onclick = function () { n += 1; this.textContent = String(n); };</script></body></html>`;

/** The test board with the counter over the whole first row, where a press lands in the middle of the screen. */
function counterFiles() {
  return {
    ...boardFiles(1),
    'board.json': JSON.stringify({ version: 1, title: 'Kitchen', pinned: [{ widget: 'counter', x: 0, y: 0, w: 12, h: 7 }, { widget: 'echo', x: 0, y: 7, w: 12, h: 2 }] }),
    'widgets/counter/index.html': COUNTER,
    'widgets/counter/widget.json': JSON.stringify({ version: 1, title: 'Counter', size: { w: 12, h: 7 } }),
  };
}

/**
 * The board as a wall's, loaded. Whatever Playwright asks of a page counts as the person's action there
 * (`userActivation`), so a test that only looks would touch the wall all the time: unless `frames`,
 * the page is told of none, and knows only the presses on itself.
 */
async function wall(page: Page, address = '/?wall=1', tile = 'echo', frames = false): Promise<void> {
  if (!frames) await page.addInitScript(() => Object.defineProperty(UserActivation.prototype, 'isActive', { get: () => '__pressed' in window }));
  await page.goto(address);
  await expect(page.locator('.board-page')).toHaveAttribute('data-wall', '');
  await expect(frame(page, tile).locator('body')).toBeAttached();
}

/** What the browser tells the page about a press in a tile's frame, for the next look the page takes. */
async function pressInTile(page: Page): Promise<void> {
  await page.evaluate(() => Object.assign(window, { __pressed: true }));
  await page.clock.fastForward(1000);
  await page.evaluate(() => Reflect.deleteProperty(window, '__pressed'));
}

test('?wall=1 leaves only the tiles, in this browser until it ends; a touch shows the way out, which needs two more presses', async ({ world }) => {
  const { page, runner } = await world.user('wall', { name: 'Ada Example', viewport: TABLET });
  await runner.uploadRefreshStatus({ weather: { ok: false, lastRun: new Date().toISOString(), lastSuccess: null, nextRun: null, message: 'The service answered 503.' } });
  await wall(page, '/?wall=1&lite=1');
  // It stays for a load without the parameter, with lite beside it.
  await wall(page, '/');
  await expect(page.locator('html')).toHaveAttribute('data-lite', '');
  for (const gone of ['.topbar', '.board-dock', '.chat-panel', '.page-foot', '.today', '.tile-actions', '.tile-collapse', '.to-top:not(.wall-button)']) await expect(page.locator(gone), gone).toHaveCount(0);
  // A tile that could not refresh says so, without the button that opens the notices elsewhere.
  await expect(page.locator(pinned('weather')).locator('.tile-refresh-error')).toBeVisible();
  await expect(page.locator(pinned('weather')).getByRole('button', { name: 'Details' })).toHaveCount(0);
  // The first tile stands at the screen's edge.
  expect((await page.locator(pinned('echo')).boundingBox())!.y).toBeLessThanOrEqual(24);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Snapshot board 1');

  // The way out goes after some seconds, and comes back with a touch.
  await expect(wallButton(page)).not.toHaveAttribute('data-shown', { timeout: 10_000 });
  await page.mouse.click(4, 700);
  await expect(wallButton(page)).toHaveAttribute('data-shown', '');
  await wallButton(page).click();
  const dialog = page.getByRole('dialog', { name: 'Wall mode' });
  await dialog.getByRole('button', { name: 'Leave the wall mode' }).click();
  await expect(page.locator('.topbar')).toBeVisible();
  await expect(page).toHaveURL(/\?wall=0$/);
  await page.goto('/');
  await expect(page.locator('.board-dock')).toBeVisible();
});

test('a touch inside a tile’s frame, which the page does not see, shows the way out too', async ({ world }) => {
  const { page } = await world.user('wallf', { viewport: TABLET });
  await wall(page, '/?wall=1', 'version', true);
  const box = (await page.locator(`${pinned('version')} iframe`).boundingBox())!;
  // The page notes by itself when the button shows and goes; nothing is asked of it until the end.
  await page.evaluate(() => {
    const seen: { shown: boolean; at: number }[] = [];
    Object.assign(window, { __seen: seen });
    const button = document.querySelector<HTMLElement>('.wall-button')!;
    new MutationObserver(() => seen.push({ shown: 'shown' in button.dataset, at: Date.now() })).observe(button, { attributeFilter: ['data-shown'] });
  });
  await page.waitForTimeout(14_000);
  const pressedAt = Date.now();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(2_000);
  const askedAt = Date.now();
  const seen = await page.evaluate(() => (window as unknown as { __seen: { shown: boolean; at: number }[] }).__seen);
  expect(seen.map((change) => change.shown)).toEqual([false, true]);
  expect(seen[0]!.at).toBeLessThan(pressedAt);
  expect(seen[1]!.at).toBeLessThan(askedAt);
});

test('with the keyboard the way out is the first thing Tab reaches; an opened tile has its close button and nothing else', async ({ world }) => {
  const { page } = await world.user('wallk', { viewport: TABLET });
  await wall(page);
  await page.locator(pinned('echo')).getByRole('button', { name: 'Open Echo' }).click();
  const sheet = page.locator('dialog.tile-sheet');
  await expect(sheet.getByRole('button')).toHaveCount(1);
  await expect(page.locator('.board-dock')).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Close Echo' }).click();
  await expect(sheet).toHaveCount(0);

  await wall(page, '/');
  await page.keyboard.press('Tab');
  await expect(wallButton(page)).toBeFocused();
  await expect(wallButton(page)).toHaveCSS('opacity', '1');
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Wall mode' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(wallButton(page)).toBeFocused();
});

test('on an Apple system Cmd+K opens no chat, which a wall does not have', async ({ world }) => {
  const { page } = await world.user('wallmac', { viewport: TABLET });
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
  await page.addInitScript(() => Object.defineProperty(navigator, 'userAgentData', { get: () => undefined }));
  await wall(page);
  await page.keyboard.press('Meta+k');
  await page.waitForTimeout(300);
  await expect(page.locator('.board-page')).not.toHaveAttribute('data-chat-open');
  await expect(page.locator('.chat-panel')).toHaveCount(0);
  // Off the wall the same key opens it.
  await page.goto('/?wall=0');
  await expect(page.locator('.board-dock')).toBeVisible();
  await page.keyboard.press('Meta+k');
  await expect(page.locator('.chat-panel')).toBeVisible();
});

test('the settings start it, keep the night’s times in this browser, and say what this browser cannot do; German in German', async ({ world }) => {
  const { page } = await world.user('walls', { name: 'Ada Example', viewport: { width: 390, height: 844 } });
  await page.addInitScript(() => delete (Navigator.prototype as { wakeLock?: unknown }).wakeLock);
  await page.goto('/');
  let section = (await openSetting(page, 'Look')).getByTestId('wall-choice');
  await expect(section.getByLabel('From')).toHaveValue('22:00');
  await expect(section.getByLabel('To')).toHaveValue('06:00');
  expect(await readHint(section, 'Black at night')).toContain('the light behind the screen stays on');
  await expect(section).toContainText('This browser cannot keep the screen awake: switch off the automatic lock');
  await section.getByLabel('From').fill('21:30');
  await section.locator('.page-switch').getByText('Black at night').click();
  await expect(section.getByLabel('From')).toHaveCount(0);
  await section.locator('.page-switch').getByText('Black at night').click();

  await (await openSetting(page, 'Language')).getByTestId('language-choice').getByText('Deutsch').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await page.reload();
  section = (await openSetting(page, G('Look'))).getByTestId('wall-choice');
  await expect(section.getByLabel(G('From#night'))).toHaveValue('21:30');
  await section.getByRole('button', { name: G('Start the wall mode') }).click();
  await expect(page.locator('.board-page')).toHaveAttribute('data-wall', '');
  await expect(page.locator('dialog.settings-dialog')).toHaveCount(0);
  await wallButton(page).click();
  await expect(page.getByRole('dialog', { name: G('Wall mode') })).toContainText(G('This browser cannot keep the screen awake: switch off the automatic lock in the device’s own settings.'));
});

test('at night the page is black; a touch shows the board for a minute and reaches no tile, a second quick one neither', async ({ world }) => {
  const { page } = await world.user('walln', { viewport: TABLET, timezoneId: 'Europe/Berlin', files: counterFiles });
  // 21:58 in Berlin.
  await page.clock.install({ time: new Date('2026-12-21T20:58:00Z') });
  await wall(page, '/?wall=1', 'counter');
  const tick = frame(page, 'counter').locator('#tick');
  await tick.click();
  await expect(tick).toHaveText('1');
  await expect(night(page)).toHaveCount(0);

  await page.clock.fastForward(3 * MINUTE);
  await expect(night(page)).toHaveAttribute('data-black', '');
  await expect(night(page)).toHaveCSS('background-color', 'rgb(0, 0, 0)');
  expect(await night(page).boundingBox()).toEqual({ x: 0, y: 0, ...TABLET });

  await page.mouse.dblclick(512, 300);
  await expect(night(page)).toHaveCount(0);
  await expect(tick).toHaveText('1');
  // A minute later it is black again; a key ends it as well, Escape too.
  await page.clock.fastForward(MINUTE);
  await expect(night(page)).toHaveAttribute('data-black', '');
  await page.keyboard.press('Escape');
  await expect(night(page)).toHaveCount(0);
  // Whoever goes on touching goes on seeing the board.
  await page.clock.fastForward(40_000);
  await tick.click();
  await expect(tick).toHaveText('2');
  await pressInTile(page);
  await page.clock.fastForward(40_000);
  await expect(night(page)).toHaveCount(0);

  // It ends in the morning by itself.
  await page.clock.fastForward(MINUTE);
  await expect(night(page)).toHaveAttribute('data-black', '');
  await page.clock.fastForward(8 * HOUR);
  await expect(night(page)).toHaveCount(0);
  await expect(tick).toHaveText('2');
});

test('the screen lock is asked for again when the page shows again', async ({ world }) => {
  const { page } = await world.user('walla', { viewport: TABLET });
  await page.addInitScript(() => {
    const locks: { released: boolean; release: () => Promise<void> }[] = [];
    Object.assign(window, { __locks: locks });
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request: async () => {
          const lock = { released: false, release: async () => void (lock.released = true) };
          locks.push(lock);
          return lock;
        },
      },
    });
  });
  await wall(page);
  const held = () => page.evaluate(() => (window as unknown as { __locks: { released: boolean }[] }).__locks.filter((lock) => !lock.released).length);
  await expect.poll(held).toBe(1);
  await page.evaluate(() => {
    // As the browser does when the page is hidden.
    for (const lock of (window as unknown as { __locks: { released: boolean }[] }).__locks) lock.released = true;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(held).toBe(1);
  await wallButton(page).click();
  await expect(page.getByRole('dialog', { name: 'Wall mode' })).not.toContainText('cannot keep the screen awake');
});

/** An account on a hub of its own that can go away and be updated, its board as a wall's, at noon in Berlin. */
async function wallOnOwnHub(browser: import('@playwright/test').Browser) {
  const hub = await startRestartableHub();
  const handle = uniqueHandle('wallh');
  const server = hub as unknown as ServerHub;
  await createAccount(server, handle);
  const { FakeRunner } = await import('../support/fake-runner.ts');
  const runner = new FakeRunner(hub.direct, hub.admin('workspace-token', handle));
  await runner.commit('Initial board', boardFiles(1));
  const context = await browser.newContext({ baseURL: hub.url, viewport: TABLET, timezoneId: 'Europe/Berlin' });
  await signIn(context, server, handle);
  const page = await context.newPage();
  await page.clock.install({ time: new Date('2026-12-21T11:00:00Z') });
  /** Every opening of the board's event stream. */
  const streams: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/events') streams.push(request.url());
  });
  await wall(page);
  await expect.poll(() => streams.length).toBe(1);
  const close = async () => {
    await runner.disconnect();
    await context.close();
    await hub.stop();
  };
  return { hub, page, context, runner, streams, close };
}

test('while the hub is away for hours the screen says since when it is old, and it finds back by itself', async ({ browser }) => {
  test.setTimeout(90_000);
  const { hub, page, runner, close } = await wallOnOwnHub(browser);
  try {
    await expect(old(page)).toHaveCount(0);
    hub.down();
    hub.cutStreams();
    await page.clock.fastForward(3 * MINUTE);
    await expect(old(page)).toHaveText(/^As of 12:0\d PM. Waiting for the connection…$/);
    const since = await old(page).textContent();
    // Only that line, not the page's usual banner; the tiles stay.
    await expect(page.locator('.reach-banner')).toHaveCount(1);
    await expect(frame(page, 'echo').locator('body')).toBeAttached();
    for (let hour = 0; hour < 5; hour++) await page.clock.fastForward(HOUR);
    await expect(old(page)).toHaveText(since!);

    hub.up();
    await runner.commit('While it was away', boardFiles(2));
    // The browser's own retry of the stream, or the wall's next question.
    await expect(async () => {
      await page.clock.fastForward(30_000);
      await expect(frame(page, 'version').locator('#version')).toHaveText('version 2', { timeout: 1000 });
    }).toPass({ timeout: 40_000 });
    await expect(old(page)).toHaveCount(0);
  } finally {
    await close();
  }
});

test('an outage that the browser did not notice, its event stream looking alive, still ends with a fresh stream', async ({ browser }) => {
  test.setTimeout(60_000);
  const { hub, page, streams, close } = await wallOnOwnHub(browser);
  try {
    // The hub does not answer, but nothing tells the browser that its stream is dead.
    hub.down();
    await page.clock.fastForward(3 * MINUTE);
    await expect(old(page)).toHaveCount(1);
    expect(streams).toHaveLength(1);
    hub.up();
    await expect(async () => {
      await page.clock.fastForward(30_000);
      await expect(old(page)).toHaveCount(0, { timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    expect(streams).toHaveLength(2);
    // And only then: the hours after are quiet.
    for (let hour = 0; hour < 3; hour++) await page.clock.fastForward(HOUR);
    await expect(old(page)).toHaveCount(0);
    expect(streams).toHaveLength(2);
  } finally {
    await close();
  }
});

test('after the session ended the wall says that somebody has to sign in, and shows the board after it', async ({ browser }) => {
  const { page, context, close } = await wallOnOwnHub(browser);
  try {
    await context.clearCookies();
    // The page asks for its board again once an hour.
    await page.clock.fastForward(HOUR);
    await expect(page.getByText('This screen is not signed in. Somebody has to sign in here, then it shows the board again.')).toBeVisible();
    await expect(page.getByLabel('Password')).toBeVisible();
    await expect(old(page)).toHaveCount(0);
  } finally {
    await close();
  }
});

/** Another build of the page: the built one, with an index.html that differs. */
function anotherBuild(name: string): string {
  const dist = path.join(tempFolder('pa-e2e-wall-'), name);
  fs.cpSync(path.join(ROOT, 'shell', 'dist'), dist, { recursive: true });
  const index = path.join(dist, 'index.html');
  fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace('</head>', `  <!-- ${name} -->\n  </head>`));
  return dist;
}

const build = (page: Page) => page.locator('meta[name="page-build"]').getAttribute('content');

test('after an update the wall loads the new page by itself, once nobody touched it for a while and no tile is open', async ({ browser }) => {
  test.setTimeout(90_000);
  const { hub, page, streams, close } = await wallOnOwnHub(browser);
  try {
    const before = await build(page);
    await markPage(page);
    await hub.kill();
    await hub.restart({ SHELL_DIST_DIR: anotherBuild('wall-two') });
    await expect.poll(() => streams.length, { timeout: 15_000 }).toBeGreaterThan(1);
    // No notice on a wall.
    await page.clock.fastForward(1000);
    await expect(page.getByTestId('page-outdated')).toHaveCount(0);

    // A tile somebody opened: it waits, however long.
    await page.locator(pinned('echo')).getByRole('button', { name: 'Open Echo' }).click();
    await page.clock.fastForward(HOUR);
    await page.waitForTimeout(500);
    expect(await isSamePage(page)).toBe(true);
    // Closed: that was a touch, so not yet.
    await page.locator('dialog.tile-sheet').getByRole('button', { name: 'Close Echo' }).click();
    await page.clock.fastForward(2 * MINUTE);
    await page.waitForTimeout(500);
    expect(await isSamePage(page)).toBe(true);
    await page.clock.fastForward(20 * MINUTE);
    await expect.poll(() => isSamePage(page).catch(() => false)).toBe(false);
    await expect(page.locator('.board-page')).toHaveAttribute('data-wall', '');
    expect(await build(page)).not.toBe(before);
  } finally {
    await close();
  }
});

test('when the new page does not come, the wall does not reload in a circle', async ({ browser }) => {
  test.setTimeout(90_000);
  const { hub, page, streams, close } = await wallOnOwnHub(browser);
  try {
    // Something between keeps the old page: first for everything, then for the loads of the tab alone.
    const kept = await (await page.request.get('/')).text();
    let everything = true;
    let loads = 0;
    await page.route(`${hub.url}/`, async (route) => {
      if (route.request().isNavigationRequest()) loads += 1;
      else if (!everything) return route.fallback();
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: kept });
    });
    await page.route(`${hub.url}/?wall=1`, async (route) => {
      loads += 1;
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: kept });
    });
    await hub.kill();
    await hub.restart({ SHELL_DIST_DIR: anotherBuild('wall-three') });
    await expect.poll(() => streams.length, { timeout: 15_000 }).toBeGreaterThan(1);
    const hours = async () => {
      for (let i = 0; i < 12; i++) {
        await page.clock.fastForward(15 * MINUTE);
        await page.waitForTimeout(150);
      }
    };
    await hours();
    expect(loads).toBe(0);
    everything = false;
    await hours();
    expect(loads).toBe(1);
  } finally {
    await close();
  }
});

test('a board with more tiles than the screen holds scrolls to its last one, across and upright; another account’s tile still asks for its press', async ({ world, server }) => {
  const owner = await world.user('wallo', { name: 'Ada Example' });
  await owner.page.goto('/');
  const heights = [2, 4, 3, 5, 2, 4];
  const { page, handle } = await world.user('wallw', {
    viewport: TABLET,
    files: () => ({
      ...boardFiles(1),
      ...Object.fromEntries(
        heights.flatMap((h, i) => [
          [`widgets/tall${i}/index.html`, COUNTER],
          [`widgets/tall${i}/widget.json`, JSON.stringify({ version: 1, title: `Tall ${i}`, size: { w: 4, h } })],
        ]),
      ),
      'board.json': JSON.stringify({ version: 1, title: 'Kitchen', pinned: [...heights.map((h, i) => ({ widget: `tall${i}`, x: (i % 3) * 4, y: Math.floor(i / 3) * 5, w: 4, h })), { widget: `@${owner.handle}/echo`, x: 0, y: 12, w: 12, h: 3 }] }),
    }),
  });
  expect(handle).toBeTruthy();
  expect(await apiCall(owner.page, server, 'PUT', '/api/shares/echo', { lists: [], instance: 'edit' })).toBe(200);
  await wall(page, '/?wall=1', 'tall0');
  const last = page.locator(pinned(`@${owner.handle}/echo`));
  for (const size of [TABLET, { width: 1280, height: 800 }, { width: 768, height: 1024 }]) {
    await page.setViewportSize(size);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const box = (await last.boundingBox())!;
    expect(box.y + box.height, `${size.width}`).toBeLessThanOrEqual(size.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${size.width}`).toBeLessThanOrEqual(size.width);
  }
  const cover = last.locator('.frame-cover');
  await expect(cover).toHaveAttribute('aria-pressed', 'false');
  await cover.click();
  await expect(cover).toHaveAttribute('aria-pressed', 'true');
});
