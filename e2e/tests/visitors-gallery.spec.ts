// The gallery for a visitor without an account, in the browser: on a hub open to anyone, the sign-in
// page's quiet link, /gallery with the starters and the followed galleries' ideas, each live with its
// made-up example, the word search filtered in the page (no request to the hub's search), and "Sign up
// to take it", which leads through the sign-up to the person's own gallery with that card marked; in
// German in German. On a hub of invitations /gallery is the sign-in page, without the link. "Try it"
// opens a tile whole, with its fields. And the three starters to try under the form of the sign-in page:
// nothing of them is asked for before their place is in sight, they never take the keyboard or stand
// beside a task, and without their list the page is as it was. On a large screen a small still board
// stands beside the form of the pages a person arrives on.

import type { Page } from '@playwright/test';
import { codeOf, newBrowserContext, nthMail, startMailHub } from '../support/mail.ts';
import { expect, PASSWORD, test, uniqueHandle } from '../support/server.ts';
import { G } from '../support/german.ts';
import { fitsWidth } from '../support/page.ts';

/** The visitor's list and the previews' documents a page asks for, from now on, by their paths. */
function tileRequests(page: Page): string[] {
  const asked: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (/^\/api\/visitors\/|^\/gallery\/[sg]\//.test(pathname)) asked.push(pathname);
  });
  return asked;
}

const LEAD = 'Ready-made tiles you can take onto your board once you have one. Each one shows made-up data, never anybody’s own.';

test('a visitor looks through the gallery of an open hub, searches it, and signs up to take a tile, which their gallery then shows marked', async ({ browser }) => {
  const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    // Nothing of the hub's search is asked for: the page filters what it loaded.
    const searches: string[] = [];
    page.on('request', (request) => {
      if (/\/api\/library\b|\/api\/embed|\/api\/widgets\/search/.test(request.url())) searches.push(request.url());
    });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    // The browser's title says what this is, for whoever finds the page in a search.
    await expect(page).toHaveTitle('Example · Small apps for you and the people around you, built by your own AI');
    await page.getByRole('link', { name: 'See what you can build' }).click();
    await expect(page).toHaveURL(`${mail.server.url}/gallery`);
    await expect(page).toHaveTitle('Gallery · Example');
    await expect(page.getByRole('heading', { name: 'Gallery', level: 1 })).toBeVisible();
    await expect(page.getByText(LEAD)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sign up', exact: true })).toBeVisible();
    // The starters and the product gallery's ideas, and no section of people here or ideas in words.
    await expect(page.locator('section.gallery-section h2')).toHaveText(['Starters', 'From galleries']);
    await expect(page.locator('section[aria-labelledby="gallery-starters"] article.gallery-card')).toHaveCount(18);
    await expect(page.locator('section[aria-labelledby="gallery-shared"] article.gallery-card').first()).toBeVisible();
    // A preview with its made-up content.
    const todo = page.locator('article.gallery-card[data-entry="st_todo"]');
    await expect(todo.locator('.gallery-card-title')).toHaveText('To-do');
    await todo.scrollIntoViewIfNeeded();
    await expect(todo.frameLocator('iframe').getByRole('checkbox', { name: 'Ring the landlord about the radiator' })).toBeVisible();
    await expect(todo.getByRole('button', { name: 'Sign up to take it' })).toBeVisible();
    await expect(todo.getByRole('button', { name: 'Add to my board' })).toHaveCount(0);
    await fitsWidth(page);

    // A word filters the loaded list.
    await page.getByRole('searchbox', { name: 'Search the gallery' }).fill('weather');
    await expect(page.getByRole('heading', { name: 'Tiles that fit' })).toBeVisible();
    await expect(page.locator('article.gallery-card[data-entry="st_weather"]')).toBeVisible();
    await expect(page.locator('article.gallery-card[data-entry="st_todo"]')).toHaveCount(0);
    expect(searches).toEqual([]);
    await page.getByRole('searchbox', { name: 'Search the gallery' }).fill('');

    // The one action: register, with the chosen tile kept in this browser.
    await todo.getByRole('button', { name: 'Sign up to take it' }).click();
    await expect(page).toHaveURL(`${mail.server.url}/signup`);
    await expect(page.getByRole('heading', { name: 'Create your board' })).toBeVisible();
    const address = `visitor-${Date.now()}@example.org`;
    const handle = uniqueHandle('vis');
    await page.getByLabel('Your e-mail address').fill(address);
    await page.getByRole('button', { name: 'Send me a code' }).click();
    await expect(page.getByLabel('Code from the e-mail')).toBeFocused();
    await page.keyboard.type(codeOf(await nthMail(mail.relay, address, 1)));
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Your name')).toBeFocused();
    await page.getByLabel('Your name').fill('Vera Visitor');
    await page.getByRole('textbox', { name: /^Your handle/ }).fill(handle);
    await expect(page.getByText(`@${handle} is free`)).toBeVisible();
    await page.getByLabel('Choose a password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create my board' }).click();

    // Their own gallery, with that card shown and marked, once; nothing was taken for them.
    await expect(page).toHaveURL(`${mail.server.url}/gallery`);
    const chosen = page.locator('article.gallery-card[data-entry="st_todo"]');
    await expect(chosen).toHaveAttribute('data-chosen', '');
    await expect(chosen.getByRole('status')).toHaveText('You chose this tile before you signed up. Add it to your board when you like.');
    await expect(chosen.getByRole('button', { name: 'Add to my board' })).toBeVisible();
    await expect(chosen).toBeInViewport();
    expect(await page.evaluate(() => window.sessionStorage.getItem('tilee.visitor-tile'))).toBeNull();
    await page.reload();
    await expect(page.locator('article.gallery-card[data-entry="st_todo"] .gallery-card-title')).toBeVisible();
    await expect(page.locator('article.gallery-card[data-chosen]')).toHaveCount(0);
  } finally {
    await context.close();
    await mail.stop();
  }
});

test('the visitor\'s gallery in German, at a phone\'s width', async ({ browser }) => {
  const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
  const context = await newBrowserContext(browser, mail.server, { locale: 'de-DE' });
  try {
    const page = await context.newPage();
    await page.goto('/');
    await page.getByRole('link', { name: G('See what you can build') }).click();
    await expect(page.getByRole('heading', { name: G('Gallery'), level: 1 })).toBeVisible();
    await expect(page.getByText(G(LEAD))).toBeVisible();
    await expect(page.locator('section.gallery-section h2')).toHaveText([G('Starters'), G('From galleries')]);
    const todo = page.locator('article.gallery-card[data-entry="st_todo"]');
    await expect(todo.locator('.gallery-card-title')).toHaveText('Aufgaben');
    await todo.scrollIntoViewIfNeeded();
    await expect(todo.frameLocator('iframe').getByRole('checkbox', { name: 'Vermieterin wegen der Heizung anrufen' })).toBeVisible();
    await expect(todo.getByRole('button', { name: G('Sign up to take it') })).toBeVisible();
    await expect(page.getByRole('link', { name: G('Sign up'), exact: true })).toBeVisible();
    await fitsWidth(page);
  } finally {
    await context.close();
    await mail.stop();
  }
});

test('on a hub of invitations /gallery is the sign-in page, and the sign-in page has no link to it', async ({ world }) => {
  const page = await world.anonymous();
  await page.goto('/gallery');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'See what you can build' })).toHaveCount(0);
  await expect(page.locator('article.gallery-card')).toHaveCount(0);
  // Nor are there tiles to try under its form, or a request for them.
  const asked = tileRequests(page);
  await page.goto('/');
  await expect(page.getByText('There is no sign-up here.')).toBeVisible();
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(400);
  await expect(page.getByTestId('starters-to-try')).toHaveCount(0);
  expect(asked).toEqual([]);
  const list = await page.evaluate(async () => (await fetch('/api/visitors/gallery')).status);
  expect(list).toBe(404);
});

test('"Try it" in the visitor\'s gallery opens the tile whole: milk is added to the shopping list and ticked, and nothing is sent', async ({ browser }) => {
  const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
  const context = await newBrowserContext(browser, mail.server);
  try {
    const page = await context.newPage();
    await page.goto('/gallery');
    const shopping = page.locator('article.gallery-card[data-entry="st_shopping"]');
    await shopping.scrollIntoViewIfNeeded();
    const tile = shopping.frameLocator('iframe');
    // At rest its cover, as on a board: no field.
    await expect(tile.getByRole('checkbox').first()).toBeVisible();
    await expect(tile.getByRole('textbox', { name: 'New item' })).toBeHidden();
    const writes: string[] = [];
    page.on('request', (request) => {
      if (request.method() !== 'GET') writes.push(request.url());
    });
    await shopping.getByRole('button', { name: 'Try it: Shopping list' }).click();
    await tile.getByRole('textbox', { name: 'New item' }).click();
    await page.keyboard.type('Milk');
    await page.keyboard.press('Enter');
    const milk = tile.getByRole('checkbox', { name: 'Milk', exact: true });
    await milk.click();
    await expect(milk).toHaveAttribute('aria-checked', 'true');
    // Done, it stays open with what was tried in it.
    await shopping.getByRole('button', { name: 'Done trying: Shopping list' }).click();
    await expect(shopping.locator('iframe')).toHaveAttribute('inert', '');
    await expect(milk).toHaveAttribute('aria-checked', 'true');
    await fitsWidth(page);
    expect(writes).toEqual([]);
  } finally {
    await context.close();
    await mail.stop();
  }
});

test('the sign-in page of an open hub has three starters to try under its form, loaded once their place is in sight; one leads to the sign-up', async ({ browser }) => {
  const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
  const context = await newBrowserContext(browser, mail.server);
  try {
    const page = await context.newPage();
    const asked = tileRequests(page);
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'See what you can build' })).toBeAttached();
    await expect(page.getByText('Small apps for you and the people around you, built by your own AI.')).toBeInViewport();
    // A phone has the sentence alone, without the small board of a large screen.
    await expect(page.getByTestId('sample-board')).toBeHidden();
    await expect(page.getByLabel('Handle')).toBeFocused();
    // The whole form is on the first screen, and the heading below it says that there is more.
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('heading', { name: 'Try a few tiles' })).toBeInViewport({ ratio: 1 });
    await page.waitForTimeout(500);
    expect(asked).toEqual([]);

    // Scrolled to: the list, then only the tiles in sight.
    await page.mouse.move(195, 400);
    await page.mouse.wheel(0, 300);
    const part = page.getByRole('region', { name: 'Try a few tiles' });
    await expect(part.locator('.gallery-card-title')).toHaveText(['Shopping list', 'Shared costs', 'Chores']);
    await expect(part.getByText('This is only for trying out: the data is made up, and nothing is saved.')).toBeVisible();
    await expect(part.getByText('Using tiles needs no AI. To build your own, you need your own AI and a workspace for it to work in; a new board here starts without one.')).toBeVisible();
    await expect(part.getByRole('link', { name: 'See the whole gallery' })).toHaveAttribute('href', '/gallery');
    expect(asked.filter((path) => path === '/api/visitors/gallery')).toHaveLength(1);
    expect(asked.some((path) => path.startsWith('/gallery/s/chores/'))).toBe(false);
    // The form has the keyboard still: no frame took it.
    await expect(page.getByLabel('Handle')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByLabel('Password')).toBeFocused();

    const shopping = part.locator('article[data-entry="st_shopping"]');
    await shopping.getByRole('button', { name: 'Try it: Shopping list' }).click();
    const tile = shopping.frameLocator('iframe');
    await tile.getByRole('textbox', { name: 'New item' }).click();
    await page.keyboard.type('Milk');
    await page.keyboard.press('Enter');
    await expect(tile.getByRole('checkbox', { name: 'Milk', exact: true })).toBeVisible();
    // Down to the last one and back: what was tried is there still.
    const chores = part.locator('article[data-entry="st_chores"]');
    await chores.locator('.gallery-preview').scrollIntoViewIfNeeded();
    await expect(chores.locator('iframe')).toHaveCount(1);
    await shopping.locator('.gallery-preview').scrollIntoViewIfNeeded();
    await expect(tile.getByRole('checkbox', { name: 'Milk', exact: true })).toBeVisible();
    await fitsWidth(page);

    await chores.getByRole('button', { name: 'Sign up to take it' }).click();
    await expect(page).toHaveURL(`${mail.server.url}/signup`);
    await expect(page.getByRole('heading', { name: 'Create your board' })).toBeVisible();
    await expect(page.locator('article.gallery-card')).toHaveCount(0);
    expect(await page.evaluate(() => window.sessionStorage.getItem('tilee.visitor-tile'))).toBe('st_chores');
  } finally {
    await context.close();
    await mail.stop();
  }
});

test('on a large screen the starters arrive in German without moving the form; without their list, and beside a task, there are none', async ({ browser }) => {
  const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo', MCP: 'on' } });
  const context = await newBrowserContext(browser, mail.server, { locale: 'de-DE', viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route('**/api/visitors/gallery*', async (route) => {
      await held;
      await route.continue();
    });
    const button = page.getByRole('button', { name: G('Sign in'), exact: true });
    const early = tileRequests(page);
    await page.goto('/');
    const part = page.getByRole('region', { name: G('Try a few tiles') });
    await expect(part.getByRole('heading', { level: 2 })).toBeInViewport({ ratio: 1 });
    // The small board beside the form: a picture in the page's language, which a screen reader passes by.
    const sample = page.getByTestId('sample-board');
    await expect(sample).toBeInViewport({ ratio: 1 });
    await expect(sample).toHaveAttribute('aria-hidden', 'true');
    await expect(sample.locator('.sample-name')).toHaveText([G('To-do'), G('Weather'), G('Trip to Lisbon')]);
    await expect(sample.locator('button, a, input, iframe')).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(early).toEqual([]);
    const asking = page.waitForRequest('**/api/visitors/gallery*');
    await page.mouse.move(640, 400);
    await page.mouse.wheel(0, 200);
    await asking;
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(200);
    const before = await button.boundingBox();
    answer();
    await expect(part.locator('.gallery-card-title')).toHaveText(['Einkaufsliste', 'Geteilte Kosten', 'Putzplan']);
    expect(await button.boundingBox()).toEqual(before);
    await fitsWidth(page);

    // A list that fails: the sign-in as it was, and the link to the gallery.
    await page.unroute('**/api/visitors/gallery*');
    await page.route('**/api/visitors/gallery*', (route) => route.fulfill({ status: 429, json: { error: { code: 'too_many_requests', message: 'too many requests' } } }));
    const failed = page.waitForResponse('**/api/visitors/gallery*');
    await page.goto('/');
    await expect(part).toBeVisible();
    await page.mouse.wheel(0, 200);
    await failed;
    await expect(page.getByRole('link', { name: G('See what you can build') })).toBeVisible();
    await expect(page.getByTestId('starters-to-try')).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(800);
    await page.unroute('**/api/visitors/gallery*');

    // One that does not answer, the same after eight seconds; the form is there to type into all the while.
    await page.route('**/api/visitors/gallery*', () => {});
    await page.goto('/');
    await expect(part).toBeVisible();
    await page.mouse.wheel(0, 200);
    await page.keyboard.type('vera');
    await expect(page.getByLabel(G('Handle'))).toHaveValue('vera');
    await expect(page.getByTestId('starters-to-try')).toHaveCount(0, { timeout: 12_000 });
    await expect(page.getByLabel(G('Handle'))).toHaveValue('vera');
    await page.unroute('**/api/visitors/gallery*');

    // Addresses that come with a task show the form alone, and ask for nothing.
    early.length = 0;
    for (const path of ['/widget/shopping', '/shared', '/oauth/authorize?client_id=x', '/forgot', '/signup', '/invite/none', '/reset/none']) {
      await page.goto(path);
      await expect(page.locator('.auth-card .auth-title')).toBeVisible();
      await page.mouse.wheel(0, 400);
      await page.waitForTimeout(400);
      await expect(page.getByTestId('starters-to-try')).toHaveCount(0);
      // The small board stands where a person arrives, at the sign-in and the sign-up, and not beside a new password or a link that does not work.
      await expect(page.getByTestId('sample-board')).toHaveCount(/^\/(forgot|invite|reset)/.test(path) ? 0 : 1);
    }
    // The app's request waits in this browser: a failed sign-in elsewhere comes back to `/`, still on its way there.
    await page.goto('/');
    await expect(page.locator('.auth-card .auth-title')).toBeVisible();
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(400);
    await expect(page.getByTestId('starters-to-try')).toHaveCount(0);
    expect(early).toEqual([]);
  } finally {
    await context.close();
    await mail.stop();
  }
});
