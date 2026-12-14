// The operator's imprint in a real browser: without a
// file no link on any page, and /imprint says that this server has none; with one the link on every
// page a person can open, signed out and signed in, in English and German, at the foot of each page, the
// board's included (and not in its account's menu, which has the help's; a page without that menu has
// the help's "?" instead, and no foot has the help's link), on a wide screen and a phone in view at the board's
// end, clear of its dock and "Back to the top", and the privacy notice's link beside it where there is a notice and
// absent where there is none; the text as written, with markup in it shown as text and a link in it
// opening apart from the page, at /imprint and at /impressum; and no link inside a tile's frame or a
// site. The hub's side (the setting, the start, the reserved handles) is hub/test/imprint.test.ts.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { de } from '../../shell/src/i18n/de.ts';
import { FakeRunner, type Files } from '../support/fake-runner.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { apiCall, boardFiles, createAccount, expect, pinned, signIn, test, uniqueHandle } from '../support/server.ts';
import { manifestOf } from '../support/sites.ts';

type Lang = 'en' | 'de';
/** Which of the operator's texts the server has. */
type Has = { imprint: boolean; privacy: boolean };

const catalog: Record<string, string> = de;
const APP = 'Example board';

/** A sentence of the page in `lang`, with its values, as the page shows it. */
function L(lang: Lang, key: string, values: Record<string, string> = {}): string {
  const text = lang === 'de' ? catalog[key] : key;
  if (text === undefined) throw new Error(`no German for ${JSON.stringify(key)}`);
  return text.replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? `{${name}}`);
}

/** An imprint as an operator might write one, with markup a page must never run or draw, and a link. */
const IMPRINT_TEXT = [
  '# Imprint of this test server',
  '',
  'Your name',
  'Street and number',
  '',
  '<b>not bold</b> <script>window.imprinted = true</script>',
  '',
  '[Write to us](https://example.org/contact)',
  '',
].join('\n');
const PRIVACY_TEXT = '# Privacy on this test server\n\nWe keep your handle to sign you in, and nothing else.\n';

let addresses = 0;
/** An address of its own for X-Forwarded-For, so that the limits per client address count one test's requests. */
const clientAddress = () => `198.20.${(++addresses >> 8) & 255}.${addresses & 255}`;

/** A hub with the operator's files given, and the list of pages on. */
async function hubWith(files: { imprint?: string; privacy?: string }): Promise<{ server: ServerHub; stop: () => Promise<void> }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-e2e-imprint-'));
  const env: Record<string, string> = { APP_NAME: APP, EXPLORE: 'on' };
  if (files.imprint !== undefined) {
    env.IMPRINT_FILE = path.join(dir, 'imprint.md');
    fs.writeFileSync(env.IMPRINT_FILE, files.imprint);
  }
  if (files.privacy !== undefined) {
    env.PRIVACY_FILE = path.join(dir, 'privacy.md');
    fs.writeFileSync(env.PRIVACY_FILE, files.privacy);
  }
  const { hub, stop } = await startServerHub(env);
  return {
    server: hub,
    stop: async () => {
      await stop();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Loads `to` with a full load, and waits until the page was told what the server has. */
async function open(page: Page, to: string): Promise<Has> {
  const told = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/signin/options');
  await page.goto(to);
  return (await (await told).json()) as Has;
}

/**
 * The foot of a page: each link by its name in the page's language, readable without opening
 * anything, or none; never the help's. The way to the help is the account's menu where the page has
 * it, else a "?" in view; the help itself has neither.
 */
async function expectFoot(page: Page, has: Has, lang: Lang, where: string): Promise<void> {
  await expect(page.getByTestId('foot-help'), where).toHaveCount(0);
  if (!/^\/(help|hilfe)$/.test(new URL(page.url()).pathname) && (await page.locator('.account-button').count()) === 0) {
    const mark = page.getByTestId('help-mark').filter({ visible: true });
    await expect(mark, where).toHaveCount(1);
    await expect(mark, where).toHaveAttribute('href', '/help');
    await expect(mark, where).toHaveAccessibleName(L(lang, 'Help'));
  }
  for (const [id, name] of [['imprint', 'Imprint'], ['privacy', 'Privacy']] as const) {
    const link = page.getByTestId(`foot-${id}`);
    if (has[id]) {
      await expect(link, where).toHaveText(L(lang, name));
      await expect(link, where).toBeVisible();
      await expect(link, where).toHaveAttribute('href', `/${id}`);
      await expect(page.locator('footer.page-foot').getByRole('link', { name: L(lang, name), exact: true }), where).toBeVisible();
    } else {
      await expect(link, where).toHaveCount(0);
    }
  }
}

/** The board: the links in its foot as on every page, and the help's in the account's menu, never theirs. */
async function expectBoard(page: Page, has: Has, lang: Lang, name: string): Promise<void> {
  await expectFoot(page, has, lang, 'the board');
  await page.getByRole('button', { name: L(lang, 'Account: {name}', { name }) }).click();
  const menu = page.getByRole('menu', { name: L(lang, 'Account') });
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId('menu-help')).toHaveText(L(lang, 'Help'));
  await expect(menu.getByTestId('menu-help')).toHaveAttribute('href', '/help');
  for (const label of ['Imprint', 'Privacy', 'Terms of use']) {
    await expect(menu.getByRole('menuitem', { name: L(lang, label), exact: true })).toHaveCount(0);
  }
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
}

/** The test board with a site's tile below the others. */
function ownerBoard(): Files {
  const base = boardFiles(1);
  const board = JSON.parse(base['board.json']!) as { pinned: { widget: string; x: number; y: number; w: number; h: number }[] };
  board.pinned.push({ widget: 'plain', x: 0, y: 4, w: 6, h: 3 });
  return {
    ...base,
    'board.json': JSON.stringify(board),
    'widgets/plain/widget.json': JSON.stringify({ version: 1, title: 'The plain site', kind: 'site', site: 'plain', size: { w: 6, h: 3 } }),
  };
}
const PLAIN_SITE = { 'index.html': '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Plain site</title></head><body><p id="site">A site of the account</p></body></html>' };

interface Owner {
  handle: string;
  runner: FakeRunner;
}

/** An account with the test board and a site, without a first visit ahead (so its board shows at once). */
async function owner(server: ServerHub, prefix: string): Promise<Owner> {
  const handle = uniqueHandle(prefix);
  await createAccount(server, handle, 'Olga Owner');
  const runner = new FakeRunner(server.url, server.admin('workspace-token', handle));
  server.admin('separate-users', handle, 'on');
  await runner.commit('Initial board', ownerBoard());
  await runner.publishSite('plain', manifestOf('The plain site'), PLAIN_SITE);
  return { handle, runner };
}

async function newContext(browser: Browser, server: ServerHub, lang: Lang, desktop = false): Promise<BrowserContext> {
  return browser.newContext({
    baseURL: server.url,
    locale: lang === 'de' ? 'de-DE' : 'en-GB',
    viewport: desktop ? { width: 1280, height: 860 } : { width: 390, height: 844 },
    extraHTTPHeaders: { 'x-forwarded-for': clientAddress() },
  });
}

/**
 * Every page a person can open, signed in and signed out, in `lang`: the foot of every page, the board's
 * included, and nothing at all where the server has neither text.
 */
async function everyPage(browser: Browser, server: ServerHub, lang: Lang, has: Has): Promise<void> {
  const olga = await owner(server, `imp${lang}`);
  let publicPath = '';
  const inside = await newContext(browser, server, lang, true);
  try {
    await signIn(inside, server, olga.handle);
    const page = await inside.newPage();
    expect(await open(page, '/')).toMatchObject(has);
    await expect(page.locator(pinned('echo'))).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expectBoard(page, has, lang, 'Olga Owner');
    // The owner's page, and a public link to one of the tiles, for the pages without a session below.
    expect(await apiCall(page, server, 'PUT', '/api/me/page', { enabled: true })).toBe(200);
    const link = await page.request.fetch('/api/shares/echo/public-link', { method: 'POST', headers: { origin: server.url } });
    expect(link.status()).toBe(201);
    publicPath = new URL(((await link.json()) as { url: string }).url).pathname;
    for (const to of ['/lists', '/shared', '/gallery', '/widget/echo', `/${olga.handle}`, '/explore', '/imprint', '/impressum', '/privacy', '/help', '/hilfe']) {
      expect(await open(page, to), to).toMatchObject(has);
      await expectFoot(page, has, lang, `signed in, ${to}`);
    }
  } finally {
    await inside.close();
    await olga.runner.disconnect();
  }

  // The first visit's page of a new account.
  const newcomer = uniqueHandle(`new${lang}`);
  await createAccount(server, newcomer, 'Nele Newcomer', { firstVisit: true });
  const fresh = await newContext(browser, server, lang);
  try {
    await signIn(fresh, server, newcomer);
    const page = await fresh.newPage();
    await open(page, '/');
    await expect(page).toHaveURL(/\/welcome$/);
    await expect(page.locator('#welcome-title')).toBeVisible();
    await expectFoot(page, has, lang, 'the first visit');
  } finally {
    await fresh.close();
  }

  // The pages without a session: the links beside the language switch.
  const outside = await newContext(browser, server, lang);
  try {
    const page = await outside.newPage();
    const invite = new URL(server.admin('invite')).pathname;
    const reset = new URL(server.admin('reset-password', olga.handle)).pathname;
    for (const to of ['/', '/signup', '/forgot', invite, reset, `/${olga.handle}`, publicPath, '/explore', '/imprint', '/impressum', '/privacy', '/help', '/hilfe']) {
      expect(await open(page, to), to).toMatchObject(has);
      await expect(page.locator('html'), to).toHaveAttribute('lang', lang);
      await expectFoot(page, has, lang, `signed out, ${to}`);
      await expect(page.locator('footer.page-foot').getByTestId('language-link'), to).toHaveText(lang === 'de' ? 'English' : 'Deutsch');
    }
  } finally {
    await outside.close();
  }
}

test('without a file: no link to an imprint on any page, and the addresses say that this server has no imprint', async ({ browser, server }) => {
  test.setTimeout(120_000);
  await everyPage(browser, server, 'en', { imprint: false, privacy: false });
  const context = await newContext(browser, server, 'en');
  try {
    const page = await context.newPage();
    for (const to of ['/imprint', '/impressum']) {
      await open(page, to);
      await expect(page.getByRole('heading', { level: 1, name: 'Imprint' })).toBeVisible();
      await expect(page.getByTestId('notice-none')).toHaveText('This server has no imprint.');
      await expect(page.getByTestId('notice-text')).toHaveCount(0);
    }
    expect((await page.request.get('/api/imprint')).status()).toBe(404);
  } finally {
    await context.close();
  }
});

test.describe('with an imprint and a privacy notice', () => {
  let hub: { server: ServerHub; stop: () => Promise<void> };
  test.beforeAll(async () => {
    hub = await hubWith({ imprint: IMPRINT_TEXT, privacy: PRIVACY_TEXT });
  });
  test.afterAll(async () => {
    await hub?.stop();
  });

  for (const lang of ['en', 'de'] as const) {
    test(`both links on every page, signed out and signed in, in ${lang === 'en' ? 'English' : 'German'}`, async ({ browser }) => {
      test.setTimeout(150_000);
      await everyPage(browser, hub.server, lang, { imprint: true, privacy: true });
    });
  }

  test('the imprint as written: markup shown as text, a link opening apart, the German address, the server named, and the way on', async ({ browser }) => {
    const { server } = hub;
    const host = new URL(server.url).host;
    const context = await newContext(browser, server, 'en');
    // The link in the text leads elsewhere: answered here, so that nothing outside is reached.
    await context.route('https://example.org/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><p id="elsewhere">elsewhere</p>' }));
    try {
      const page = await context.newPage();
      await open(page, '/imprint');
      await expect(page.getByRole('heading', { level: 1, name: 'Imprint' })).toBeVisible();
      await expect(page).toHaveTitle('Imprint');
      // Which server it belongs to.
      await expect(page.getByText(`The imprint of ${APP} at ${host}.`)).toBeVisible();
      const text = page.getByTestId('notice-text');
      await expect(text.getByRole('heading', { name: 'Imprint of this test server' })).toBeVisible();
      await expect(text).toContainText('Your name\nStreet and number', { useInnerText: true });
      // Markup in the file is text: shown, never drawn and never run.
      await expect(text).toContainText('<b>not bold</b> <script>window.imprinted = true</script>');
      await expect(text.locator('b, script')).toHaveCount(0);
      expect(await page.evaluate(() => (window as { imprinted?: boolean }).imprinted)).toBeUndefined();
      // A link in it opens apart from the page, which stays.
      const link = text.getByRole('link', { name: /Write to us/ });
      await expect(link).toHaveAttribute('href', 'https://example.org/contact');
      await expect(link).toHaveAttribute('target', '_blank');
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      const opened = context.waitForEvent('page');
      await link.click();
      const apart = await opened;
      await expect(apart.locator('#elsewhere')).toHaveText('elsewhere');
      expect(apart.url()).toBe('https://example.org/contact');
      await apart.close();
      expect(new URL(page.url()).pathname).toBe('/imprint');
      // The other text is linked from its foot, and it opens as a page of its own.
      await page.getByTestId('foot-privacy').click();
      await expect(page).toHaveURL(`${server.url}/privacy`);
      await expect(page.getByRole('heading', { level: 1, name: 'Privacy' })).toBeVisible();
      await expect(page.getByText(`The privacy notice of ${APP} at ${host}.`)).toBeVisible();
      await expect(page.getByTestId('notice-text').getByRole('heading', { name: 'Privacy on this test server' })).toBeVisible();
      await page.getByTestId('foot-imprint').click();
      await expect(page).toHaveURL(`${server.url}/imprint`);
      // And a way to the server's first page.
      await page.getByRole('link', { name: `Go to ${APP}` }).click();
      await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
      expect(new URL(page.url()).pathname).toBe('/');
    } finally {
      await context.close();
    }

    // The German address shows the same text, in a German page around it.
    const german = await newContext(browser, server, 'de');
    try {
      const page = await german.newPage();
      await open(page, '/impressum');
      await expect(page.getByRole('heading', { level: 1, name: 'Impressum' })).toBeVisible();
      await expect(page.getByText(L('de', 'The imprint of {app} at {host}.', { app: APP, host }))).toBeVisible();
      await expect(page.getByTestId('notice-text').getByRole('heading', { name: 'Imprint of this test server' })).toBeVisible();
      await expect(page.getByTestId('notice-text')).toContainText('<b>not bold</b>');
      await expect(page.getByRole('link', { name: L('de', 'Go to {app}', { app: APP }) })).toBeVisible();
      expect(new URL(page.url()).pathname).toBe('/impressum');
    } finally {
      await german.close();
    }
  });

  test('the board\'s foot: in view at the board\'s end, clear of the dock and "Back to the top", on a wide screen and a phone; the imprint\'s link opens it', async ({ browser }) => {
    const { server } = hub;
    const olga = await owner(server, 'foot');
    // A board taller than the screen, so that "Back to the top" shows at its end.
    const files = ownerBoard();
    const board = JSON.parse(files['board.json']!) as { pinned: { widget: string; x: number; y: number; w: number; h: number }[] };
    board.pinned.push({ widget: 'tall', x: 0, y: 7, w: 12, h: 10 });
    await olga.runner.commit('A tall board', {
      ...files,
      'board.json': JSON.stringify(board),
      'widgets/tall/index.html': '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><p>A tall tile</p></body></html>',
      'widgets/tall/widget.json': JSON.stringify({ version: 1, title: 'Tall', size: { w: 12, h: 10 } }),
    });
    try {
      for (const viewport of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ]) {
        const where = `${viewport.width}x${viewport.height}`;
        const context = await browser.newContext({ baseURL: server.url, locale: 'en-GB', viewport, extraHTTPHeaders: { 'x-forwarded-for': clientAddress() } });
        try {
          await signIn(context, server, olga.handle);
          const page = await context.newPage();
          await open(page, '/');
          await expect(page.locator(pinned('tall'))).toBeVisible();
          const foot = page.locator('footer.page-foot');
          await expect(foot.getByTestId('foot-imprint')).toBeAttached();
          // Tried again while the board still grows (its tiles load).
          await expect(async () => {
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            await expect(page.locator('.to-top[data-shown]'), where).toBeVisible({ timeout: 1000 });
            const floating = [(await page.locator('.board-dock').boundingBox())!, (await page.locator('.to-top').boundingBox())!];
            for (const link of await foot.getByRole('link').all()) {
              const box = (await link.boundingBox())!;
              const name = `${await link.textContent()} at ${where}`;
              // In view, and under neither of the two that float over the page's end.
              expect(box.y, name).toBeGreaterThanOrEqual(0);
              expect(box.y + box.height, name).toBeLessThanOrEqual(viewport.height);
              for (const over of floating) {
                const apart = box.x + box.width <= over.x || over.x + over.width <= box.x || box.y + box.height <= over.y || over.y + over.height <= box.y;
                expect(apart, `${name}: not under a floating control`).toBe(true);
              }
            }
          }).toPass({ timeout: 8000 });
          await foot.getByTestId('foot-imprint').click();
          await expect(page).toHaveURL(`${server.url}/imprint`);
          await expect(page.getByRole('heading', { level: 1, name: 'Imprint' })).toBeVisible();
        } finally {
          await context.close();
        }
      }
    } finally {
      await olga.runner.disconnect();
    }
  });

  test('no link inside a tile\'s frame or a site: they are their authors\'', async ({ browser }) => {
    const { server } = hub;
    const olga = await owner(server, 'frames');
    const context = await newContext(browser, server, 'en', true);
    try {
      await signIn(context, server, olga.handle);
      const page = await context.newPage();
      await open(page, '/');
      const tile = page.frameLocator(`${pinned('version')} iframe`);
      await expect(tile.locator('#version')).toHaveText('version 1');
      const site = page.frameLocator(`${pinned('plain')} iframe`);
      await expect(site.locator('#site')).toHaveText('A site of the account');
      // The site at its public address, as a page of its own.
      expect(await apiCall(page, server, 'PUT', '/api/shares/plain', { lists: [], instance: false, page: true })).toBe(200);
      expect(await apiCall(page, server, 'PUT', '/api/me/page', { enabled: true })).toBe(200);
      const stranger = await (await newContext(browser, server, 'en')).newPage();
      try {
        await stranger.goto(`${server.widgetOrigin}/sites/${olga.handle}/plain/`);
        await expect(stranger.locator('#site')).toHaveText('A site of the account');
        for (const [where, inside] of [['a tile', tile.locator('html')], ['a site in a tile', site.locator('html')], ['a site at its address', stranger.locator('html')]] as const) {
          await expect(inside.locator('a[href*="imprint"], a[href*="impressum"], a[href*="privacy"], footer, [data-testid^="foot-"]'), where).toHaveCount(0);
          await expect(inside, where).not.toContainText(/Imprint|Impressum|Privacy|Datenschutz/);
        }
      } finally {
        await stranger.context().close();
      }
      // The board around them has the links in its foot.
      await expectBoard(page, { imprint: true, privacy: true }, 'en', 'Olga Owner');
    } finally {
      await context.close();
      await olga.runner.disconnect();
    }
  });
});

test.describe('with an imprint and no privacy notice', () => {
  let hub: { server: ServerHub; stop: () => Promise<void> };
  test.beforeAll(async () => {
    hub = await hubWith({ imprint: IMPRINT_TEXT });
  });
  test.afterAll(async () => {
    await hub?.stop();
  });

  test('the imprint\'s link on every page, and none to a privacy notice', async ({ browser }) => {
    test.setTimeout(150_000);
    await everyPage(browser, hub.server, 'en', { imprint: true, privacy: false });
  });
});
