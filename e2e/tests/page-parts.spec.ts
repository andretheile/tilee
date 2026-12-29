// The page's parts that load on their own: the German catalog (shell/src/i18n/de.ts) and the help's
// texts in each language (shell/src/i18n/help/). An English page asks for neither; a German page asks
// for its catalog beside the main script and draws nothing in English first; switching to German loads
// the catalog, and a file that does not come leaves the page as it was, usable and in one language,
// until the next try; the help opens in both languages, also when its first request fails. What an open
// chat needs, the settings, the gallery and nearly every other window come soon after the board; a chat opened
// before that has its head, the settings their frame, and all of them say when the rest did not come.
//
// The files are found by what they contain, since their names change with every build.

import fs from 'node:fs';
import path from 'node:path';
import type { Browser, BrowserContext, Page, Route } from '@playwright/test';
import { ROOT, type ServerHub } from '../support/hub.ts';
import { boardFiles, claudeReady, expect, test, type World } from '../support/server.ts';
import { G } from '../support/german.ts';
import { family } from '../support/known-pages.ts';
import { accountMenu, chooseToAdd, settingsWindow, tileMenuEntry, workspaceOffline } from '../support/menu.ts';
import { memoryManifest } from '../support/tiles.ts';
import { HELP_PARTS } from '../../shell/src/i18n/help/parts.ts';

const ASSETS = path.join(ROOT, 'shell', 'dist', 'assets');

/** The one script of the build that contains `marker`: something only that part has. */
function partWith(marker: string): string {
  const hits = fs.readdirSync(ASSETS).filter((name) => name.endsWith('.js') && fs.readFileSync(path.join(ASSETS, name), 'utf8').includes(marker));
  expect(hits, marker).toHaveLength(1);
  return hits[0]!;
}
const catalog = () => partWith('Die Hilfe konnte nicht geladen werden');
const helpEnglish = () => partWith('Each topic has a page of its own');
const helpGerman = () => partWith('Jedes Thema hat eine eigene Seite');
/** A class, as every sentence is in the German catalog too. */
const conversation = () => partWith('chat-topics-when');
const settings = () => partWith('settings-unfold');
const notesOpened = () => partWith('knows-wish');
/** Everything that comes soon after the board: also the windows of sharing, the workbench and the gallery, and a tile's history. */
const comesSoon = () => [conversation(), settings(), notesOpened(), ...['share-fold-body', 'connect-code-form', 'tile-update', 'history-built'].map(partWith)];

/** The scripts of the build that the part called `name` cannot run without: itself, what it imports, and what those import. */
function neededBy(name: string): Set<string> {
  const files = fs.readdirSync(ASSETS).filter((file) => file.endsWith('.js'));
  const needed = new Set<string>();
  const visit = (file: string) => {
    if (needed.has(file)) return;
    needed.add(file);
    for (const [, next] of fs.readFileSync(path.join(ASSETS, file), 'utf8').matchAll(/(?:from|import)\s*"\.\/([^"]+\.js)"/g)) visit(next!);
  };
  visit(files.find((file) => file.startsWith(`${name}-`))!);
  return needed;
}

/** The scripts of the build the page asks for, in the order of its requests and the ends of its answers. */
function watchScripts(page: Page): string[] {
  const events: string[] = [];
  const file = (url: string) => /\/assets\/([^/?]+\.js)$/.exec(new URL(url).pathname)?.[1];
  page.on('request', (request) => {
    const name = file(request.url());
    if (name) events.push(`ask ${name}`);
  });
  page.on('requestfinished', (request) => {
    const name = file(request.url());
    if (name) events.push(`done ${name}`);
  });
  return events;
}

async function germanBrowser(browser: Browser, server: ServerHub): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: server.url, locale: 'de-DE' });
  return { context, page: await context.newPage() };
}

/** What the page can be asked about its first draw: a record of the text in #root and the page's language at each change. */
async function recordDrawing(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen: { lang: string; text: string }[] = [];
    (window as unknown as { drawn: typeof seen }).drawn = seen;
    new MutationObserver(() => {
      const text = (document.getElementById('root')?.innerText ?? '').trim();
      if (text) seen.push({ lang: document.documentElement.lang, text: text.slice(0, 400) });
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
}

test('an English first visit asks for neither the German catalog nor the help, and opening the help asks for the English one only', async ({ world }) => {
  const page = await world.anonymous();
  const events = watchScripts(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.waitForLoadState('load');
  expect(events.filter((event) => event.startsWith('ask ')).length, 'the main script and its parts were asked for').toBeGreaterThan(1);
  for (const name of [catalog(), helpEnglish(), helpGerman()]) expect(events, name).not.toContain(`ask ${name}`);

  await page.getByTestId('help-mark').first().click();
  await expect(page.getByTestId('help')).toHaveAttribute('data-loaded', '');
  expect(events).toContain(`ask ${helpEnglish()}`);
  for (const name of [catalog(), helpGerman()]) expect(events, name).not.toContain(`ask ${name}`);
});

test('a German first visit asks for the catalog beside the main script and shows German from its first drawn text', async ({ browser, server }) => {
  const { context, page } = await germanBrowser(browser, server);
  try {
    // A slow line (1.6 Mbit/s, 150 ms), so that the main script is still on its way when the catalog is asked for.
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 });
    // The catalog comes late, after the main script has run: the page waits for it and draws nothing meanwhile.
    await page.route(`**/assets/${catalog()}`, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.continue();
    });
    await recordDrawing(page);
    const events = watchScripts(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: G('Sign in') })).toBeVisible();

    const drawn = await page.evaluate(() => (window as unknown as { drawn: { lang: string; text: string }[] }).drawn);
    expect(drawn.length, 'the page drew something').toBeGreaterThan(0);
    for (const step of drawn) {
      expect(step.lang, step.text).toBe('de');
      expect(step.text, 'no English text before the German').not.toMatch(/\bSign in\b|\bPassword\b|\bHandle\b/);
    }

    const main = events.find((event) => /^ask index-/.test(event))!.slice(4);
    expect(events.indexOf(`ask ${catalog()}`), 'the catalog was asked for').toBeGreaterThan(-1);
    expect(events.indexOf(`ask ${catalog()}`), 'before the main script was all there').toBeLessThan(events.indexOf(`done ${main}`));
    // The help is not asked for on the sign-in page.
    for (const name of [helpEnglish(), helpGerman()]) expect(events, name).not.toContain(`ask ${name}`);
  } finally {
    await context.close();
  }
});

test("a new account opened in a German browser gets German as its language, also when the German texts do not come at first", async ({ world }) => {
  const { page } = await world.user('teile');
  // This browser is German; the account has no language yet, and the page saves its own to it.
  await page.addInitScript(() => localStorage.setItem('board-language', 'de'));
  let blocked = true;
  await page.route(`**/assets/${catalog()}`, (route) => (blocked ? route.abort() : route.continue()));
  await page.route('**/api/me', async (route) => {
    // By the time the account's language is saved, the texts can be had again.
    if (route.request().method() === 'PUT') blocked = false;
    await route.continue();
  });
  const saved = page.waitForRequest((request) => new URL(request.url()).pathname === '/api/me' && request.method() === 'PUT' && request.postDataJSON()?.language !== undefined);
  await page.goto('/');
  expect((await saved).postDataJSON()).toEqual({ language: 'de', ifNone: true });
  // The hub answers with the account's language, and the page asks for the texts again and is in it.
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
});

test('switching to German loads the catalog; when its request fails the page stays as it was, usable and in English, and the next try works', async ({ world }) => {
  const page = await world.anonymous();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.locator('input[name="handle"]').fill('someone');

  // The first time the file does not come at all, the second time the hub's own answer for a name that is gone.
  const address = `**/assets/${catalog()}`;
  await page.route(address, (route) => route.abort());
  await page.getByRole('button', { name: 'Deutsch' }).click();
  await expect(page.getByTestId('language-trouble')).toHaveText('The German texts could not be loaded. Check your connection and try again, or reload the page.');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.locator('input[name="handle"]')).toHaveValue('someone');
  await expect(page.getByTestId('page-outdated'), 'the build is the same: no notice').toHaveCount(0);

  await page.unroute(address);
  await page.route(address, (route) => route.fulfill({ status: 404, contentType: 'text/plain; charset=utf-8', headers: { 'cache-control': 'no-store' }, body: 'Not found' }));
  await page.getByRole('button', { name: 'Deutsch' }).click();
  await expect(page.getByTestId('language-trouble')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  // Usable: the form takes what is typed and the page still switches nothing by itself.
  await page.locator('input[name="password"]').fill('secret');
  await expect(page.locator('input[name="password"]')).toHaveValue('secret');

  await page.unroute(address);
  await page.getByRole('button', { name: 'Deutsch' }).click();
  await expect(page.getByRole('heading', { name: G('Sign in') })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page.getByTestId('language-trouble')).toHaveCount(0);
  await expect(page.locator('input[name="handle"]')).toHaveValue('someone');

  // Back to English and to German again at once: the catalog is there.
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByRole('button', { name: 'Deutsch' }).click();
  await expect(page.getByRole('heading', { name: G('Sign in') })).toBeVisible();
});

test('a part that is gone because the hub was updated shows the notice for an outdated page, and the page stays as it is', async ({ world }) => {
  const page = await world.anonymous();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  // The hub serves another build now: its page says another id, and the old name of the file is a plain 404.
  await page.route(`**/assets/${catalog()}`, (route) => route.fulfill({ status: 404, contentType: 'text/plain; charset=utf-8', body: 'Not found' }));
  await page.route('**/', async (route) => {
    if (route.request().resourceType() === 'document') return route.continue();
    const real = await route.fetch();
    await route.fulfill({ response: real, body: (await real.text()).replace(/(<meta name="page-build" content=")[^"]+/, '$1another-build') });
  });
  await page.getByRole('button', { name: 'Deutsch' }).click();
  await expect(page.getByTestId('page-outdated')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

for (const language of ['en', 'de'] as const) {
  test(`the help opens in ${language === 'en' ? 'English' : 'German'}, also when its first request fails, and the card does not jump while it loads`, async ({ browser, server }) => {
    const context = await browser.newContext({ baseURL: server.url, locale: language === 'de' ? 'de-DE' : 'en-US' });
    try {
      const page = await context.newPage();
      const helpWord = language === 'de' ? G('Help') : 'Help';
      const file = language === 'de' ? helpGerman() : helpEnglish();

      // The file comes late and then not at all, for every request of it: the card stands with its
      // heading and a line that it loads, and then says it did not come.
      let blocked = true;
      await page.route(`**/assets/${file}`, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 400));
        return blocked ? route.abort() : route.continue();
      });
      await page.goto(language === 'de' ? '/hilfe' : '/help');
      const heading = page.getByRole('heading', { level: 1, name: helpWord });
      await expect(heading).toBeVisible();
      const before = await heading.boundingBox();
      await expect(page.getByTestId('help-retry')).toBeVisible();
      await expect(page.getByTestId('help')).not.toHaveAttribute('data-loaded', '');
      await expect(page.getByTestId('help').getByRole('alert')).toBeVisible();
      expect(await heading.boundingBox(), 'the heading did not move').toEqual(before);

      // The next try works: every part is there, in the page's language.
      blocked = false;
      await page.getByTestId('help-retry').click();
      await expect(page.getByTestId('help')).toHaveAttribute('data-loaded', '');
      await expect(page.getByTestId('help-more')).toHaveCount(HELP_PARTS.length);
      expect(await heading.boundingBox(), 'the heading did not move').toEqual(before);
      await expect(page.locator('html')).toHaveAttribute('lang', language);
      await expect(page.getByTestId('help').getByRole('alert')).toHaveCount(0);

      // From the sign-in page, by the help's link.
      await page.goto('/');
      await page.getByTestId('help-mark').first().click();
      await expect(page.getByTestId('help')).toHaveAttribute('data-loaded', '');
    } finally {
      await context.close();
    }
  });
}

test('the page of somebody signed in comes in few files, as a phone waits for each of them', () => {
  const needed = new Set(['index', 'BoardApp', 'SignedIn'].flatMap((part) => [...neededBy(part)]));
  expect([...needed].length, [...needed].join(', ')).toBeLessThanOrEqual(16);
});

test("neither the board nor the plain chat brings the other's session, which says how a page asks the hub as soon as its file is there", () => {
  // Each session is known by the stream that it opens.
  const [board, chat] = ['/api/events', '/api/talks/events'].map(partWith);
  const ofBoard = new Set(['index', 'BoardApp', 'SignedIn'].flatMap((part) => [...neededBy(part)]));
  expect(ofBoard).toContain(board);
  expect(ofBoard).not.toContain(chat);
  const ofChat = new Set(['index', 'TalkApp'].flatMap((part) => [...neededBy(part)]));
  expect(ofChat).toContain(chat);
  expect(ofChat).not.toContain(board);
});

test('what only an opened chat or window shows comes soon after the board, before anybody opens it, and not to who signs in', async ({ world }) => {
  const visitor = await world.anonymous();
  const events = watchScripts(visitor);
  await visitor.goto('/');
  await expect(visitor.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await visitor.waitForLoadState('load');
  for (const name of comesSoon()) expect(events, name).not.toContain(`ask ${name}`);

  const { page } = await claudeReady(world, 'soon');
  const own = watchScripts(page);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Chat' })).toBeVisible();
  for (const name of comesSoon()) await expect.poll(() => own, name).toContain(`done ${name}`);
  // They are there: the chat, the settings and the gallery open whole, also without the server's files.
  await page.route('**/assets/*.js', (route) => route.abort());
  await page.getByRole('button', { name: 'Chat' }).click();
  await expect(page.getByLabel('Message to the assistant')).toBeFocused();
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await (await accountMenu(page)).getByRole('menuitem', { name: 'Settings' }).click();
  await expect(settingsWindow(page).getByRole('searchbox', { name: 'Search the settings' })).toBeVisible();
  await page.keyboard.press('Escape');
  await chooseToAdd(page, 'gallery');
  await expect(page.getByRole('heading', { name: 'Gallery', level: 1 })).toBeVisible();
});

test('a chat opened before what it needs has come shows its head at once, then says that it did not come, and the next try brings it', async ({ world }) => {
  const { page } = await claudeReady(world, 'late');
  let blocked = true;
  await page.route(`**/assets/${conversation()}`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    return blocked ? route.abort() : route.continue();
  });
  await page.reload();
  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await expect(panel.getByRole('tab', { name: 'Assistant' })).toBeVisible();
  await expect(panel.getByRole('alert')).toHaveText('The chat could not be loaded. Check your connection, or reload the page.Try again');
  // The page is as it was: the chat closes, and opens again.
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await page.getByRole('button', { name: 'Chat' }).click();
  await expect(panel.getByRole('alert')).toBeVisible();
  await expect(page.getByTestId('page-outdated'), 'the build is the same: no notice').toHaveCount(0);

  blocked = false;
  await panel.getByRole('button', { name: 'Try again' }).click();
  const field = panel.getByLabel('Message to the assistant');
  await expect(field).toBeEnabled();
  // As in a chat that opens whole, the next conversation has the cursor at once.
  await panel.getByRole('tab', { name: 'Builder' }).click();
  await expect(panel.getByLabel('Message to the builder')).toBeFocused();
});

test('a chat that comes late takes the cursor only from whoever has gone nowhere else', async ({ world }) => {
  const { page } = await claudeReady(world, 'cursor');
  const waiting: (() => void)[] = [];
  await page.route(`**/assets/${conversation()}`, async (route) => {
    await new Promise<void>((resolve) => waiting.push(resolve));
    await route.continue();
  });
  const field = page.getByLabel('Message to the assistant');
  await page.reload();
  await page.getByRole('button', { name: 'Chat' }).click();
  await expect.poll(() => waiting.length).toBe(1);
  waiting.shift()!();
  await expect(field).toBeFocused();

  await page.getByRole('button', { name: 'Close the chat' }).click();
  await page.reload();
  await page.getByRole('button', { name: 'Chat' }).click();
  await expect.poll(() => waiting.length).toBe(1);
  const elsewhere = page.getByRole('tab', { name: 'Assistant' });
  await elsewhere.focus();
  waiting.shift()!();
  await expect(field).toBeEnabled();
  await expect(elsewhere).toBeFocused();
});

for (const phone of [false, true]) {
  test(`${phone ? 'on a phone, ' : ''}settings opened before their window has come show its frame, then say that it did not come, and the next try brings it`, async ({ world }) => {
    const { page } = await claudeReady(world, phone ? 'latephone' : 'lateset', phone ? { viewport: { width: 390, height: 844 }, touch: true } : {});
    let blocked = true;
    await page.route(`**/assets/${settings()}`, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 600));
      return blocked ? route.abort() : route.continue();
    });
    // Its own address opens the window by itself.
    await page.goto('/settings/time-zone');
    const window = settingsWindow(page);
    await expect(window.getByRole('heading', { name: 'Settings' })).toBeVisible();
    await expect(window.getByRole('alert')).toHaveText('The settings could not be loaded. Check your connection, or reload the page.Try again');
    const frame = (await window.boundingBox())!;
    // It closes as the window does, by its button and by Escape, and opens again from the menu.
    await window.getByRole('button', { name: 'Close' }).click();
    await expect(window).toHaveCount(0);
    await expect(page).toHaveURL((url) => url.pathname === '/');
    await (await accountMenu(page)).getByRole('menuitem', { name: 'Settings' }).click();
    await expect(window.getByRole('alert')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(window).toHaveCount(0);

    await page.goto('/settings/time-zone');
    await expect(window.getByRole('alert')).toBeVisible();
    blocked = false;
    await window.getByRole('button', { name: 'Try again' }).click();
    await expect(window.getByRole('heading', { name: 'Time zone' })).toBeVisible();
    expect(await window.boundingBox(), 'the window stands where its frame stood').toEqual(frame);
    await page.keyboard.press('Escape');
    if (phone) await page.keyboard.press('Escape');
    await expect(window).toHaveCount(0);
    // The keyboard goes on at the button that leads here.
    await expect(page.locator('.account > button')).toBeFocused();
  });
}

/** A person with the tile of what their assistant knows, and something in it; `route` stands before the page asks for its parts. */
async function memoryBoard(world: World, handle: string, notesPart: (route: Route) => Promise<void>) {
  const files = () => {
    const { 'board.json': board, ...rest } = boardFiles(1) as Record<string, string>;
    const pinned = [{ widget: 'memory', x: 0, y: 0, w: 4, h: 4 }];
    return { ...rest, 'board.json': JSON.stringify({ ...(JSON.parse(board!) as object), pinned }), 'widgets/memory/widget.json': memoryManifest() };
  };
  const { runner, page } = await world.user(handle, { files, notes: family() });
  await page.route(`**/assets/${notesOpened()}`, notesPart);
  await runner.connect();
  await page.goto('/');
  await workspaceOffline(page, false);
  return { page, tile: page.locator('.zone-pinned .tile[data-widget="memory"]') };
}

test('notes opened when their part did not come say so, in the tile and in a window of their own, and the next try brings them', async ({ world }) => {
  let blocked = true;
  const { page, tile } = await memoryBoard(world, 'latenotes', (route) => (blocked ? route.abort() : route.continue()));
  await tile.getByTestId('memory-rest').click();
  const sheet = page.locator('dialog[open]');
  const failure = 'It could not be loaded. Check your connection, or reload the page.Try again';
  await expect(sheet.getByRole('alert')).toHaveText(failure);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);

  await (await tileMenuEntry(tile, 'What your assistant knows')).click();
  const waits = page.getByRole('dialog', { name: 'That did not load' });
  await expect(waits.getByRole('alert')).toHaveText(failure);
  await page.keyboard.press('Escape');
  await expect(waits).toHaveCount(0);
  await expect(page.getByTestId('page-outdated'), 'the build is the same: no notice').toHaveCount(0);

  await (await tileMenuEntry(tile, 'What your assistant knows')).click();
  blocked = false;
  await waits.getByRole('button', { name: 'Try again' }).click();
  const window = page.getByRole('dialog', { name: 'What your assistant knows' });
  await expect(window.locator('[data-path="emil.md"]')).toBeVisible();
  await expect(page.locator('dialog[open]')).toHaveCount(1);
  await window.getByRole('button', { name: 'Close' }).click();
  // From then on the tile opens whole.
  await tile.getByTestId('memory-rest').click();
  await expect(sheet.getByTestId('memory')).toBeVisible();
});

test('a window that is on its way for longer than a moment says so, and gives way to the window itself', async ({ world }) => {
  const waiting: (() => void)[] = [];
  const { page, tile } = await memoryBoard(world, 'slownotes', async (route) => {
    await new Promise<void>((resolve) => waiting.push(resolve));
    await route.continue();
  });
  await (await tileMenuEntry(tile, 'What your assistant knows')).click();
  const waits = page.getByRole('dialog', { name: 'Loading…' });
  await expect(waits).toBeVisible();
  expect(waiting).toHaveLength(1);
  waiting.shift()!();
  await expect(page.getByRole('dialog', { name: 'What your assistant knows' })).toBeVisible();
  await expect(waits).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
});
