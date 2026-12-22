// The help, in the browser: /help and its German twin /hilfe, signed out and
// signed in, in both languages and in light and dark; the list at the top naming
// every part, and every part's address bringing that part into view; the parts that depend
// on the server, on servers with and without mail, Telegram, open registration, a workspace on one's
// own computer, passkeys, pages and a privacy notice, and on one whose answer the page could
// not get; no request that needs a session; the account menu's entry, and the "?" of the pages
// without that menu, on a wide screen and a phone (every page is checked in imprint.spec.ts); the imprint and the privacy notice where help ends; and the page read and
// its list used with the keyboard alone. The German comes from the catalogs themselves, so
// that these tests go on passing when the owner corrects the German.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { STAND_IN_TOKEN, TelegramStandIn } from '../../hub/test/telegram-stand-in.ts';
import { HELP_PARTS, type HelpPartId } from '../../shell/src/help.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { startMailHub } from '../support/mail.ts';
import { apiCall, createAccount, expect, signIn, test, uniqueHandle } from '../support/server.ts';
import { menuEntry } from '../support/menu.ts';
import { G } from '../support/german.ts';

/** The parts' headings, as the list names them. */
const EN: Record<HelpPartId, string> = {
  tiles: 'Tiles',
  gallery: 'The gallery',
  arranging: 'Arranging the board',
  folders: 'Folders',
  agent: 'Your agent',
  chats: 'The two chats',
  now: 'Today and routines',
  notices: 'Notices',
  sharing: 'Sharing',
  look: 'The look and the language',
  wall: 'A tablet on the wall',
  account: 'Your account',
  'own-computer': 'A workspace on your own computer',
  keyboard: 'The keyboard',
  'who-reads-what': 'Who can read what',
  'more-help': 'Where this help ends',
};

/** Every request the page makes to the hub's API, by path, from now on. */
function apiRequests(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/')) seen.push(url.pathname);
  });
  return seen;
}

/** The help's page, loaded, with its parts there. */
async function openHelp(page: Page, address = '/help'): Promise<void> {
  await page.goto(address);
  await expect(page.getByTestId('help')).toHaveAttribute('data-loaded', '');
}

/** The relative luminance of a CSS colour "rgb(r, g, b)". */
function luminance(color: string): number {
  const [r, g, b] = (color.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => {
    const c = Number(v) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The page's look: the card's background and the parts' text, and how far apart they are. */
async function look(page: Page): Promise<{ background: number; contrast: number }> {
  const [background, text] = await page.evaluate(() => {
    const card = document.querySelector('.help-card')!;
    const paragraph = document.querySelector('.help-part .md-p')!;
    return [getComputedStyle(card).backgroundColor, getComputedStyle(paragraph).color];
  });
  const [lighter, darker] = [luminance(background), luminance(text)].sort((a, b) => b - a) as [number, number];
  return { background: luminance(background), contrast: (lighter + 0.05) / (darker + 0.05) };
}

/** The list at the top names every part, in order, each linking its address; each address is there. */
async function expectEveryPart(page: Page, titles: Record<HelpPartId, string>): Promise<void> {
  const list = page.getByTestId('help-contents');
  const links = list.getByRole('link');
  await expect(links).toHaveText(HELP_PARTS.map((id) => titles[id]));
  for (const [index, id] of HELP_PARTS.entries()) {
    await expect(links.nth(index)).toHaveAttribute('href', `#${id}`);
    await expect(page.locator(`[data-part="${id}"]`).getByRole('heading', { level: 2 })).toHaveText(titles[id]);
  }
}

/** German headings, read from the page itself: the same parts, none of them in English. */
async function germanTitles(page: Page): Promise<Record<HelpPartId, string>> {
  // The German catalog and the German help are files of their own, loaded when the page switches.
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page.getByTestId('help')).toHaveAttribute('data-loaded', '');
  const titles = {} as Record<HelpPartId, string>;
  for (const id of HELP_PARTS) {
    titles[id] = (await page.locator(`[data-part="${id}"] h2`).textContent())!.trim();
    expect(titles[id], id).not.toBe(EN[id]);
  }
  return titles;
}

test('signed out, in both languages, in light and dark, at /help and /hilfe: every part listed and at its address, and no request that needs a session', async ({ world }) => {
  const page = await world.anonymous();
  const requests = apiRequests(page);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate(() => localStorage.removeItem('board-language')).catch(() => {});
    await openHelp(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Help');
    await expect(page).toHaveTitle(/^Help/);
    await expectEveryPart(page, EN);
    // Opened directly, it shows the standard look, which is light on a light and on a dark system.
    const seen = await look(page);
    expect(seen.background).toBeGreaterThan(0.7);
    expect(seen.contrast).toBeGreaterThan(7);

    // German, at once, from the link at the foot, and kept for /hilfe.
    await page.getByTestId('language-link').click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(G('Help'));
    const german = await germanTitles(page);
    await expectEveryPart(page, german);
    await openHelp(page, '/hilfe');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(G('Help'));
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expectEveryPart(page, german);
    expect((await look(page)).contrast).toBeGreaterThan(7);
    // Back to English for the next round.
    await page.getByTestId('language-link').click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Help');
  }
  // Every part's address, loaded as it is: the part in view and its heading focused.
  for (const id of HELP_PARTS) {
    await openHelp(page, `/hilfe#${id}`);
    const heading = page.locator(`#help-${id}`);
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
  }
  expect([...new Set(requests)]).toEqual(['/api/signin/options']);
});

test('signed in, in both languages and in light and dark: the same page, and still nothing asked that needs a session', async ({ world, server }) => {
  const { handle, page } = await world.user('helper');
  expect(handle).toBeTruthy();
  const requests = apiRequests(page);
  for (const scheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await openHelp(page);
    await expectEveryPart(page, EN);
    await expect(page.getByTestId('help')).not.toContainText(handle);
    // Opened directly, the standard look, light on either system.
    expect((await look(page)).background).toBeGreaterThan(0.7);
    await page.getByTestId('language-link').click();
    await expectEveryPart(page, await germanTitles(page));
    await page.getByTestId('language-link').click();
  }
  expect([...new Set(requests)]).toEqual(['/api/signin/options']);
  // The account menu's entry, in the account's language; the page then starts no board.
  expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  await page.goto('/');
  await page.locator('.account-button').click();
  const entry = (await menuEntry(page, G('Help')));
  await expect(entry).toHaveAttribute('href', '/help');
  await entry.click();
  await expect(page).toHaveURL(/\/help$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(G('Help'));
  await expect(page.getByTestId('help')).toHaveAttribute('data-loaded', '');
  const after = apiRequests(page);
  await page.waitForTimeout(500);
  expect(after.filter((p) => p !== '/api/signin/options')).toEqual([]);
  // "Back", at the top above the title, leads to the board again.
  const back = page.getByRole('link', { name: G('Back') });
  expect((await back.boundingBox())!.y).toBeLessThan((await page.getByRole('heading', { level: 1 }).boundingBox())!.y);
  await back.click();
  await expect(page.locator('.account-button')).toBeVisible();
  // Another page has no link at its foot; its account menu leads there too, and the page stays in the account's language.
  await page.goto('/lists');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page.getByTestId('foot-help')).toHaveCount(0);
  await page.locator('.account-button').click();
  await (await menuEntry(page, G('Help'))).click();
  await expect(page).toHaveURL(/\/help$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(G('Help'));
  await expect(page.getByTestId('help')).toHaveAttribute('data-loaded', '');
  await expectEveryPart(page, await germanTitles(page));
});

test('a page without the account menu leads to the help by its "?": the sign-in page wide and on a phone, a public link, a person\'s page, the first visit', async ({ world, browser, server }) => {
  const { page: owner, handle } = await world.user('helpo');
  expect(await apiCall(owner, server, 'PUT', '/api/me/page', { enabled: true })).toBe(200);
  const link = await owner.request.fetch('/api/shares/echo/public-link', { method: 'POST', headers: { origin: server.url } });
  expect(link.status()).toBe(201);
  const publicPath = new URL(((await link.json()) as { url: string }).url).pathname;
  for (const phone of [false, true]) {
    const context = await browser.newContext({ baseURL: server.url, ...(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } }) });
    try {
      const page = await context.newPage();
      for (const to of ['/', publicPath, `/${handle}`]) {
        await page.goto(to);
        const mark = page.getByTestId('help-mark').filter({ visible: true });
        await expect(mark, to).toHaveCount(1);
        await expect(mark, to).toHaveAccessibleName('Help');
        // In view, and wholly on the screen.
        const box = (await mark.boundingBox())!;
        expect(box.x >= 0 && box.x + box.width <= page.viewportSize()!.width && box.y >= 0, to).toBe(true);
        if (phone) expect(box.width, to).toBeGreaterThanOrEqual(44);
      }
      await page.goto('/');
      await page.getByTestId('help-mark').filter({ visible: true }).click();
      await expect(page).toHaveURL(/\/help$/);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Help');
    } finally {
      await context.close();
    }
  }
  // The first visit has no account menu either.
  const newcomer = uniqueHandle('helpn');
  await createAccount(server, newcomer, 'Nele Newcomer', { firstVisit: true });
  const context = await browser.newContext({ baseURL: server.url });
  try {
    await signIn(context, server, newcomer);
    const page = await context.newPage();
    await page.goto('/');
    await expect(page).toHaveURL(/\/welcome$/);
    await expect(page.getByTestId('help-mark')).toHaveAttribute('href', '/help');
  } finally {
    await context.close();
  }
});

test('the page read and its list used with the keyboard alone', async ({ world }) => {
  const page = await world.anonymous();
  await openHelp(page);
  const list = page.getByTestId('help-contents');
  // Tab reaches the way back at the top first, as the gallery has it, then the list's first part.
  const back = page.getByTestId('help').getByRole('link', { name: 'Back' });
  for (let i = 0; i < 6 && !(await back.evaluate((link) => link === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(back).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(list.getByRole('link', { name: EN.tiles })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(list.getByRole('link', { name: EN.arranging })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/help#arranging$/);
  const heading = page.locator('#help-arranging');
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  // Tab goes on inside the part: its links, then the way back to the list.
  await page.keyboard.press('Tab');
  await expect(page.locator('section#arranging').getByRole('link', { name: EN.folders })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('section#arranging').getByRole('link', { name: EN.keyboard })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('section#arranging').getByRole('link', { name: 'To the contents' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/help#contents$/);
  await expect(page.getByRole('heading', { name: 'Contents' })).toBeFocused();
  // And from the list again to another part, by its own link.
  for (let i = 0; i < HELP_PARTS.indexOf('who-reads-what') + 1; i++) await page.keyboard.press('Tab');
  await expect(list.getByRole('link', { name: EN['who-reads-what'] })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#help-who-reads-what')).toBeFocused();
  await expect(page.locator('#help-who-reads-what')).toBeInViewport();
});

test('on a phone the help reads in one column, nothing wider than the screen', async ({ browser, server }) => {
  const context = await browser.newContext({ baseURL: server.url, viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  try {
    for (const address of ['/help', '/hilfe']) {
      await openHelp(page, address);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    }
  } finally {
    await context.close();
  }
});

/** The text of the parts that depend on the server. */
async function parts(page: Page): Promise<Record<'account' | 'own' | 'sharing' | 'more' | 'all', string>> {
  const text = async (id: string) => (await page.locator(`[data-part="${id}"]`).textContent()) ?? '';
  return { account: await text('account'), own: await text('own-computer'), sharing: await text('sharing'), more: await text('more-help'), all: (await page.getByTestId('help').textContent()) ?? '' };
}

test('the worker’s server (no mail, no Telegram, invitations, workspaces made by the server, no passkeys, pages): the parts say so', async ({ world }) => {
  const page = await world.anonymous();
  await openHelp(page);
  const seen = await parts(page);
  expect(seen.all).not.toMatch(/telegram|e-mail|passkey|if your server/i);
  expect(seen.account).toContain('A board on');
  expect(seen.account).toContain('starts with an invitation');
  expect(seen.account).toContain('ask the person who runs');
  expect(seen.own).toContain('a workspace on your own computer is not offered here');
  expect(seen.own).not.toContain('Connect your own workspace');
  expect(seen.sharing).toContain('Show my page');
  // Neither of the operator's texts: none linked where help ends, nor at the foot, which has the language switch alone.
  expect(seen.more).not.toMatch(/imprint|privacy/i);
  await expect(page.getByTestId('help-privacy')).toHaveCount(0);
  await expect(page.getByTestId('help-imprint')).toHaveCount(0);
  await expect(page.locator('footer.page-foot').getByRole('link')).toHaveCount(0);
});

test('a server open to anyone, with mail, passkeys, a privacy notice and workspaces of people’s own: the parts say so, and the notice is linked', async ({ browser }) => {
  const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo', PASSKEYS: 'on', PAGES: 'off' } });
  const context = await browser.newContext({ baseURL: mail.server.url });
  try {
    const page = await context.newPage();
    await openHelp(page);
    const seen = await parts(page);
    expect(seen.all).not.toMatch(/telegram|if your server/i);
    expect(seen.account).toContain('Anyone can open a board on Example');
    expect(seen.account).toContain('Create a board');
    expect(seen.account).toContain('Forgot your password?');
    expect(seen.account).toContain('Add a passkey');
    expect(seen.account).toContain('E-mail address');
    expect(seen.own).toContain('Connect your own workspace');
    expect(seen.own).not.toContain('Get a workspace on this server');
    expect(seen.sharing).not.toContain('Show my page');
    expect(seen.more).not.toContain('invite someone new');
    expect(seen.more).toContain('Their privacy notice is linked below.');
    expect(seen.more).not.toMatch(/imprint/i);
    await expect(page.getByTestId('help-imprint')).toHaveCount(0);
    await expect(page.getByTestId('help-privacy')).toHaveText('Privacy');
    await expect(page.getByTestId('help-privacy')).toHaveAttribute('href', '/privacy');
    await expect(page.locator('footer.page-foot').getByRole('link')).toHaveText(['Privacy']);
    await page.getByTestId('help-privacy').click();
    await expect(page.getByText('We keep your e-mail address to sign you in')).toBeVisible();
  } finally {
    await context.close();
    await mail.stop();
  }
});

test('a server with Telegram, workspaces on request, registration closed and an imprint: the parts say so, and the imprint is where help ends', async ({ browser }) => {
  const telegram = await TelegramStandIn.start();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-e2e-help-'));
  const tokenFile = path.join(dir, 'telegram-token');
  fs.writeFileSync(tokenFile, STAND_IN_TOKEN, { mode: 0o600 });
  const imprintFile = path.join(dir, 'imprint.md');
  fs.writeFileSync(imprintFile, '# Imprint of this test server\n\nRun by nobody in particular.\n');
  let hub: { hub: ServerHub; stop: () => Promise<void> } | null = null;
  try {
    hub = await startServerHub({ APP_NAME: 'Example', TELEGRAM_TOKEN_FILE: tokenFile, TELEGRAM_API_URL: telegram.url, WORKSPACE_MODE: 'hybrid', REGISTRATION: 'closed', IMPRINT_FILE: imprintFile });
    const context = await browser.newContext({ baseURL: hub.hub.url });
    const page = await context.newPage();
    await openHelp(page);
    const seen = await parts(page);
    expect(seen.all).not.toMatch(/e-mail|passkey|if your server/i);
    expect(seen.account).toContain('Pair with Telegram');
    expect(seen.account).toContain('No new boards are being made on Example');
    expect(seen.own).toContain('Connect your own workspace');
    expect(seen.own).toContain('Get a workspace on this server');
    expect(seen.more).not.toContain('invite someone new');
    // The way to the people who run it is their imprint; there is no privacy notice to link.
    expect(seen.more).toContain('Who they are is in their imprint, linked below.');
    expect(seen.more).not.toMatch(/privacy/i);
    await expect(page.getByTestId('help-privacy')).toHaveCount(0);
    await expect(page.locator('footer.page-foot').getByRole('link')).toHaveText(['Imprint']);
    // In German, by the names the foot gives them.
    await page.getByTestId('language-link').click();
    await expect(page.getByTestId('help-imprint')).toHaveText(G('Imprint'));
    await expect(page.locator('[data-part="more-help"]')).toContainText('Impressum');
    await page.getByTestId('language-link').click();
    await expect(page.getByTestId('help-imprint')).toHaveText('Imprint');
    await expect(page.getByTestId('help-imprint')).toHaveAttribute('href', '/imprint');
    await page.getByTestId('help-imprint').click();
    await expect(page).toHaveURL(/\/imprint$/);
    await expect(page.getByTestId('notice-text').getByRole('heading', { name: 'Imprint of this test server' })).toBeVisible();
    await context.close();
  } finally {
    await hub?.stop();
    await telegram.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('when the page cannot learn what the server offers, the parts that depend on it say "if your server offers it"', async ({ world }) => {
  const page = await world.anonymous();
  // As a hub in local mode answers: it has no sign-in options.
  await page.route('**/api/signin/options', (route) =>
    route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: { code: 'not_found', message: 'not found' } }) }),
  );
  await openHelp(page);
  const seen = await parts(page);
  expect(seen.account).toContain('If your server offers it');
  expect(seen.own).toContain('depends on your server');
  await expectEveryPart(page, EN);
});

test('no account can take the help’s German address as its handle, so /hilfe is never a page', async ({ server }) => {
  await expect(createAccount(server, 'hilfe')).rejects.toThrow(/reserved_handle/);
  await expect(createAccount(server, uniqueHandle('hilf'))).resolves.toBeUndefined();
});
