// The help, in the browser: /help and its German twin /hilfe, signed out and
// signed in, in both languages and in light and dark; every part in its group in a few lines, with
// the way to its own page, and every part's address bringing that part into view; the pages of the
// parts, their list of all parts, their headings, the ways between them and the search; the parts that depend
// on the server, on servers with and without mail, Telegram, open registration, a workspace on one's
// own computer, passkeys, pages and a privacy notice, and on one whose answer the page could
// not get; no request that needs a session; the account menu's entry, and the "?" of the pages
// without that menu, on a wide screen and a phone (every page is checked in imprint.spec.ts); the imprint and the privacy notice where help ends; and the pages read
// with the keyboard alone. The German comes from the catalogs themselves, so
// that these tests go on passing when the owner corrects the German.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { STAND_IN_TOKEN, TelegramStandIn } from '../api/support/telegram-stand-in.ts';
import { HELP_GROUPS, HELP_PARTS, type HelpPartId } from '../../shell/src/help.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { startMailHub } from '../support/mail.ts';
import { apiCall, createAccount, expect, signIn, test, uniqueHandle } from '../support/server.ts';
import { menuEntry } from '../support/menu.ts';
import { G } from '../support/german.ts';

/** The parts' headings. */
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

/** A page of the help, loaded, with its text there. */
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
    const paragraph = document.querySelector('.help-part .md li')!;
    return [getComputedStyle(card).backgroundColor, getComputedStyle(paragraph).color];
  });
  const [lighter, darker] = [luminance(background), luminance(text)].sort((a, b) => b - a) as [number, number];
  return { background: luminance(background), contrast: (lighter + 0.05) / (darker + 0.05) };
}

/** Every part stands in its group, in order, in a few lines, with the way to its own page. */
async function expectEveryPart(page: Page, titles: Record<HelpPartId, string>, base: '/help' | '/hilfe' = '/help', more = 'Read more'): Promise<void> {
  await expect(page.locator('.help-part h3')).toHaveText(HELP_PARTS.map((id) => titles[id]));
  for (const group of HELP_GROUPS) await expect(page.locator(`[data-group="${group.id}"] h3`)).toHaveText(group.parts.map((id) => titles[id]));
  for (const id of HELP_PARTS) {
    const part = page.locator(`[data-part="${id}"]`);
    expect(await part.getByRole('listitem').count(), id).toBeGreaterThan(0);
    const link = part.getByTestId('help-more');
    await expect(link).toHaveText(more);
    await expect(link).toHaveAccessibleName(`${more}: ${titles[id]}`);
    await expect(link).toHaveAttribute('href', `${base}/${id}`);
  }
}

/** German headings, read from the page itself: the same parts, none of them in English. */
async function germanTitles(page: Page): Promise<Record<HelpPartId, string>> {
  // The German catalog and the German help are files of their own, loaded when the page switches.
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page.getByTestId('help')).toHaveAttribute('data-loaded', '');
  const titles = {} as Record<HelpPartId, string>;
  for (const id of HELP_PARTS) {
    titles[id] = (await page.locator(`[data-part="${id}"] h3`).textContent())!.trim();
    expect(titles[id], id).not.toBe(EN[id]);
  }
  return titles;
}

test('signed out, in both languages, in light and dark, at /help and /hilfe: every part in its group and at its address, and no request that needs a session', async ({ world }) => {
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
    await expectEveryPart(page, german, '/help', G('Read more'));
    await openHelp(page, '/hilfe');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(G('Help'));
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expectEveryPart(page, german, '/hilfe', G('Read more'));
    expect((await look(page)).contrast).toBeGreaterThan(7);
    // Back to English for the next round.
    await page.getByTestId('language-link').click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Help');
  }
  // Every part's address, loaded as it is: the part in view and its heading focused.
  for (const id of HELP_PARTS) {
    await openHelp(page, `/hilfe#${id}`);
    const heading = page.locator(`#${id}`);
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
    await expectEveryPart(page, await germanTitles(page), '/help', G('Read more'));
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
  await expectEveryPart(page, await germanTitles(page), '/help', G('Read more'));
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

test('a part’s page holds everything about it, at an address of its own, with the list of all parts beside it and the ways back and on', async ({ world }) => {
  const page = await world.anonymous();
  const requests = apiRequests(page);
  const title = page.getByRole('heading', { level: 1 });
  const menu = page.getByTestId('help-menu');
  const headings = page.getByTestId('help-headings');
  // Every part's page, opened by its address, in both languages: its heading, its text, and its place in the list.
  for (const base of ['/help', '/hilfe'] as const) {
    if (base === '/hilfe') await page.getByTestId('language-link').click();
    await openHelp(page, base);
    const titles = base === '/help' ? EN : await germanTitles(page);
    for (const id of HELP_PARTS) {
      await openHelp(page, `${base}/${id}`);
      await expect(title).toHaveText(titles[id]);
      await expect(page).toHaveTitle(new RegExp(`^${titles[id]} · ${base === '/help' ? 'Documentation' : G('Documentation')} · `));
      expect((await page.locator(`[data-topic="${id}"]`).textContent())!.length, id).toBeGreaterThan(100);
      await expect(menu.getByRole('link')).toHaveText(HELP_PARTS.map((other) => titles[other]));
      await expect(menu.locator('[aria-current="page"]')).toHaveText(titles[id]);
      await expect(menu.locator('[aria-current="page"]')).toHaveAttribute('href', `${base}/${id}`);
    }
  }
  await page.getByTestId('language-link').click();

  // From the short help to a part's page, at its top, and back to the part's place in the short help.
  await openHelp(page);
  await page.locator('[data-part="account"]').getByTestId('help-more').click();
  await expect(page).toHaveURL(/\/help\/account$/);
  await expect(title).toHaveText(EN.account);
  await expect(title).toBeFocused();
  await expect(title).toBeInViewport();
  await page.getByRole('banner').getByRole('link', { name: 'Help', exact: true }).click();
  await expect(page).toHaveURL(/\/help#account$/);
  await expect(page.locator('#account')).toBeFocused();
  await expect(page.locator('#account')).toBeInViewport();

  // The page's headings beside it, each leading to its place and having an address to send to someone.
  await openHelp(page, '/help/sharing');
  const listed = await headings.getByRole('link').allTextContents();
  expect(listed.length).toBeGreaterThan(3);
  await expect(page.locator('[data-topic="sharing"]').getByRole('heading', { level: 2 })).toHaveText(listed);
  await headings.getByRole('link', { name: 'Asking the others' }).click();
  await expect(page).toHaveURL(/\/help\/sharing#asking$/);
  await expect(page.getByRole('heading', { name: 'Asking the others' })).toBeFocused();
  await openHelp(page, '/hilfe/account#leaving');
  await expect(page.locator('#leaving')).toBeFocused();
  await expect(page.locator('#leaving')).toBeInViewport();

  // The same heading again, after reading on: the address stays, and the page goes there once more.
  await openHelp(page, '/help/tiles');
  const files = headings.getByRole('link', { name: 'Files', exact: true });
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.locator('#files')).not.toBeInViewport();
    await files.click();
    await expect(page).toHaveURL(/\/help\/tiles#files$/);
    await expect(page.locator('#files')).toBeInViewport();
    await expect(page.locator('#files')).toBeFocused();
  }
  // The page's own link in the list leads to its top, under its own address, and Back to the place again.
  await menu.getByRole('link', { name: EN.tiles, exact: true }).click();
  await expect(page).toHaveURL(/\/help\/tiles$/);
  await expect(title).toBeFocused();
  await expect(title).toBeInViewport();
  await page.goBack();
  await expect(page).toHaveURL(/\/help\/tiles#files$/);
  await expect(page.locator('#files')).toBeInViewport();

  // On: by the list, by what says more, and to the parts before and after; the first and the last have one of them.
  await openHelp(page, '/help/arranging');
  await menu.getByRole('link', { name: EN.chats }).click();
  await expect(title).toHaveText(EN.chats);
  await page.locator('.help-see').getByRole('link', { name: EN.agent }).click();
  await expect(page).toHaveURL(/\/help\/agent$/);
  await expect(title).toHaveText(EN.agent);
  await page.getByRole('link', { name: `Next topic ${EN['own-computer']}` }).click();
  await expect(title).toHaveText(EN['own-computer']);
  await expect(title).toBeFocused();
  await page.getByRole('link', { name: `Previous topic ${EN.agent}` }).click();
  await expect(title).toHaveText(EN.agent);
  await page.goBack();
  await expect(title).toHaveText(EN['own-computer']);
  const steps = page.getByRole('navigation', { name: 'More topics' }).getByRole('link');
  await openHelp(page, `/help/${HELP_PARTS[0]!}`);
  await expect(steps).toHaveText([`Next topic ${EN[HELP_PARTS[1]!]}`]);
  await openHelp(page, `/help/${HELP_PARTS.at(-1)!}`);
  await expect(steps).toHaveText([`Previous topic ${EN[HELP_PARTS.at(-2)!]}`]);

  // An address below the help's that names no part shows the short help.
  await openHelp(page, '/help/nothing-here');
  await expectEveryPart(page, EN);
  expect([...new Set(requests)]).toEqual(['/api/signin/options']);
});

test('the clips stand under their headings on the parts’ pages, in both languages and on a phone, say what they show, and are loaded only when played', async ({ browser, server }) => {
  for (const viewport of [{ width: 1280, height: 800 }, { width: 360, height: 740 }]) {
    const context = await browser.newContext({ baseURL: server.url, viewport });
    const page = await context.newPage();
    const films: string[] = [];
    page.on('request', (request) => request.url().includes('.mp4') && films.push(request.url()));
    try {
      for (const [address, clip] of [['tiles#files', 'file'], ['gallery#start', 'start']] as const) {
        const [part, heading] = address.split('#') as [string, string];
        for (const [base, says] of [['/help', /^A clip without sound: /], ['/hilfe', /^Ein Clip auf Englisch, ohne Ton: /]] as const) {
          await openHelp(page, `${base}/${part}`);
          const german = (await page.locator('html').getAttribute('lang')) === 'de';
          if (german !== (base === '/hilfe')) await page.getByTestId('language-link').click();
          const figure = page.locator(`section[aria-labelledby="${heading}"] [data-clip="${clip}"]`);
          await expect(figure.locator('figcaption')).toHaveText(says);
          await expect(page.locator('.help-clip')).toHaveCount(1);
          const film = figure.locator('video');
          await expect(film).toHaveAccessibleName(says);
          await expect(film).toHaveAttribute('controls', '');
          await expect(film).toHaveAttribute('preload', 'none');
          // Its place is held before anything of it is there, as wide as the text and in the clip's shape.
          const box = (await film.boundingBox())!;
          expect(box.width).toBeLessThanOrEqual(viewport.width);
          expect(box.width / box.height).toBeCloseTo(16 / 9, 1);
          expect(films).toEqual([]);
          // The server sends the film as one, in pieces, and its first picture.
          const [src, poster] = await film.evaluate((el) => [(el as HTMLVideoElement).src, (el as HTMLVideoElement).poster]);
          const piece = await context.request.get(src!, { headers: { range: 'bytes=0-1' } });
          expect(piece.status()).toBe(206);
          expect(piece.headers()['content-type']).toBe('video/mp4');
          const picture = await context.request.get(poster!);
          expect(picture.headers()['content-type']).toBe('image/jpeg');
        }
      }
      // The short help has none.
      await openHelp(page, '/help');
      await expect(page.locator('.help-clip')).toHaveCount(0);
    } finally {
      await context.close();
    }
  }
});

test('the search goes over the text of every page, in both languages, with a press and with the keyboard, and leads to the place it found', async ({ world }) => {
  const page = await world.anonymous();
  const requests = apiRequests(page);
  const title = page.getByRole('heading', { level: 1 });
  const field = page.getByRole('searchbox', { name: 'Search the help' });
  const hits = page.getByTestId('help-search').getByRole('link');
  await openHelp(page);
  await expect(hits).toHaveCount(0);
  await field.fill('public link');
  await expect(hits.first()).toContainText(`${EN.sharing} › A public link`);
  await expect(hits.first().locator('mark')).toHaveText(/public/i);
  await hits.first().click();
  await expect(page).toHaveURL(/\/help\/sharing#public-link$/);
  await expect(title).toHaveText(EN.sharing);
  await expect(page.locator('#public-link')).toBeFocused();
  await expect(page.locator('#public-link')).toBeInViewport();
  await expect(hits).toHaveCount(0);

  // On the same page: to another of its places, and to its top.
  await field.fill('ask the others');
  await hits.filter({ hasText: 'Asking the others' }).click();
  await expect(page).toHaveURL(/\/help\/sharing#asking$/);
  await expect(page.locator('#asking')).toBeFocused();
  await field.fill(EN.sharing);
  await hits.filter({ hasText: /^Sharing(?! ›)/ }).click();
  await expect(page).toHaveURL(/\/help\/sharing$/);
  await expect(title).toBeFocused();
  await expect(title).toBeInViewport();

  // A place whose address is the page's already, after reading on: there once more.
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.locator('#asking')).not.toBeInViewport();
    await field.fill('ask the others');
    await hits.filter({ hasText: 'Asking the others' }).click();
    await expect(page.locator('#asking')).toBeInViewport();
    await expect(page.locator('#asking')).toBeFocused();
  }
  // Back from a hit on the same page: at the heading of the address again.
  await field.fill('public link');
  await hits.filter({ hasText: 'A public link' }).first().click();
  await expect(page).toHaveURL(/\/help\/sharing#public-link$/);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.locator('#asking')).not.toBeInViewport();
  await page.goBack();
  await expect(page).toHaveURL(/\/help\/sharing#asking$/);
  await expect(page.locator('#asking')).toBeInViewport();
  // Back from a hit on another page: where the reader left this one, a little after its heading.
  const left = await page.evaluate(() => {
    window.scrollBy(0, 40);
    return window.scrollY;
  });
  await field.fill('cover');
  await hits.filter({ hasText: 'The cover and the opened tile' }).first().click();
  await expect(page).toHaveURL(/\/help\/tiles#cover$/);
  await expect(page.locator('#cover')).toBeInViewport();
  await page.goBack();
  await expect(page).toHaveURL(/\/help\/sharing#asking$/);
  await expect(title).toHaveText(EN.sharing);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(left);

  // The keyboard: the arrow keys go through what was found and back to the field, Escape empties it, Enter opens the first.
  await field.fill('folder');
  await expect(hits.first()).toBeVisible();
  await field.press('ArrowDown');
  await expect(hits.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(hits.nth(1)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(field).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(field).toHaveValue('');
  await expect(hits).toHaveCount(0);
  await field.fill('folders');
  await field.press('Enter');
  await expect(title).toHaveText(EN.folders);

  // A press elsewhere closes the list; words the help does not have are said to be none of its.
  await field.fill('undo');
  await expect(hits.first()).toBeVisible();
  await title.click();
  await expect(hits).toHaveCount(0);
  await field.fill('xyzzy');
  await expect(page.getByTestId('help-search').getByRole('status')).toHaveText('Nothing in the help has these words.');

  // In German, without its marks.
  await page.getByTestId('language-link').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await openHelp(page, '/hilfe');
  const german = page.getByRole('searchbox', { name: G('Search the help') });
  await german.fill('schlussel');
  await expect(hits.first().locator('mark')).toHaveText(/schlüssel/i);
  await german.fill('offentlicher');
  await expect(hits.first()).toContainText('öffentlicher');
  await hits.first().click();
  await expect(page).toHaveURL(/\/hilfe\/sharing#public-link$/);
  expect([...new Set(requests)]).toEqual(['/api/signin/options']);
});

test('the help read with the keyboard alone', async ({ world }) => {
  const page = await world.anonymous();
  await openHelp(page);
  // Tab reaches the way back at the top first, as the gallery has it, then the search and each part's way to its page.
  const back = page.getByTestId('help').getByRole('link', { name: 'Back' });
  for (let i = 0; i < 6 && !(await back.evaluate((link) => link === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(back).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('searchbox', { name: 'Search the help' })).toBeFocused();
  for (const id of HELP_PARTS.slice(0, 3)) {
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: `Read more: ${EN[id]}` })).toBeFocused();
  }
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/help\/arranging$/);
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  // Tab goes on inside the page: the parts that say more, then the ones before and after.
  await page.keyboard.press('Tab');
  await expect(page.locator('.help-see').getByRole('link', { name: EN.folders })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('.help-see').getByRole('link', { name: EN.keyboard })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: `Previous topic ${EN.gallery}` })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: `Next topic ${EN.folders}` })).toBeFocused();
  // Back over them, the list of all parts stands before the text, and before it the search and the way to the short help.
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+Tab');
  await expect(page.getByTestId('help-menu').getByRole('link').last()).toBeFocused();
  for (let i = 0; i < HELP_PARTS.length; i++) await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('searchbox', { name: 'Search the help' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('banner').getByRole('link', { name: 'Help', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/help#arranging$/);
  await expect(page.locator('#arranging')).toBeFocused();
  // Tab goes on at that part.
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: `Read more: ${EN.arranging}` })).toBeFocused();
});

test('on a phone the help reads in one column, nothing wider than the screen, with the groups to jump to at its top', async ({ browser, server }) => {
  const context = await browser.newContext({ baseURL: server.url, viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  try {
    for (const address of ['/help', '/hilfe', ...HELP_PARTS.map((id) => `/help/${id}`)]) {
      await openHelp(page, address);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), address).toBeLessThanOrEqual(360);
    }
    // The list of all parts and the page's headings are folded over the text, and folded again on the next page.
    await openHelp(page, '/help/sharing');
    const menu = page.getByTestId('help-menu');
    await expect(menu).toBeHidden();
    await expect(page.getByTestId('help-headings')).toBeHidden();
    await page.getByText('On this page', { exact: true }).tap();
    await page.getByTestId('help-headings').getByRole('link', { name: 'Lists' }).tap();
    await expect(page).toHaveURL(/\/help\/sharing#lists$/);
    await expect(page.locator('#lists')).toBeInViewport();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByText('All topics', { exact: true }).tap();
    for (const link of await menu.getByRole('link').all()) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await menu.getByRole('link', { name: EN.notices }).tap();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(EN.notices);
    await expect(menu).toBeHidden();
    // What the search finds stands in the screen's width.
    await page.getByRole('searchbox', { name: 'Search the help' }).fill('undo');
    await expect(page.getByTestId('help-search').getByRole('link').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

    await openHelp(page);
    const jumps = page.getByTestId('help-jump').getByRole('link');
    await expect(jumps).toHaveCount(HELP_GROUPS.length);
    for (const link of [...(await jumps.all()), page.getByTestId('help-more').first()]) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await jumps.last().tap();
    await expect(page.locator('#help-group-account')).toBeInViewport();
    await expect(page.locator('#tiles')).not.toBeInViewport();
  } finally {
    await context.close();
  }
});

/** The text of the parts that depend on the server, each from its own page, and with them the short help's; ends on the last part's page. */
async function parts(page: Page): Promise<Record<'short' | 'account' | 'own' | 'sharing' | 'more' | 'all', string>> {
  const text = async (address: string) => {
    await openHelp(page, address);
    return (await page.getByTestId('help').textContent()) ?? '';
  };
  const seen = { short: await text('/help'), account: await text('/help/account'), own: await text('/help/own-computer'), sharing: await text('/help/sharing'), more: await text('/help/more-help') };
  return { ...seen, all: Object.values(seen).join('\n') };
}

test('the worker’s server (no mail, no Telegram, invitations, workspaces made by the server, no passkeys, pages): the parts say so', async ({ world }) => {
  const page = await world.anonymous();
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
  // How Tilee is built is not for this help: a link leads to its description in the source.
  await expect(page.getByTestId('help-architecture')).toHaveText('How Tilee is built, for developers');
  await expect(page.getByTestId('help-architecture')).toHaveAttribute('href', /\/docs\/architecture\/README\.md$/);
});

test('a server open to anyone, with mail, passkeys, a privacy notice and workspaces of people’s own: the parts say so, and the notice is linked', async ({ browser }) => {
  const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo', PASSKEYS: 'on', PAGES: 'off' } });
  const context = await browser.newContext({ baseURL: mail.server.url });
  try {
    const page = await context.newPage();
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
    await expect(page.locator('[data-topic="more-help"]')).toContainText('Impressum');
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
  const seen = await parts(page);
  expect(seen.account).toContain('If your server offers it');
  expect(seen.own).toContain('depends on your server');
  expect(seen.short).toContain('depends on your server');
  await openHelp(page);
  await expectEveryPart(page, EN);
});

test('no account can take the help’s German address as its handle, so /hilfe is never a page', async ({ server }) => {
  await expect(createAccount(server, 'hilfe')).rejects.toThrow(/reserved_handle/);
  await expect(createAccount(server, uniqueHandle('hilf'))).resolves.toBeUndefined();
});
