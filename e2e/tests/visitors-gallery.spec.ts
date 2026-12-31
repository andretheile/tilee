// The gallery for a visitor without an account, in the browser: on a hub open to anyone, the front
// page's link, /gallery with the starters and the followed galleries' ideas, each live with its
// made-up example, the word search filtered in the page (no request to the hub's search), and "Sign up
// to take it", which leads through the sign-up to the person's own gallery with that card marked; in
// German in German. On a hub of invitations /gallery is the sign-in page, without the link. "Try it"
// opens a tile whole, with its fields. And the front page itself, which a stranger sees at `/` of such a
// hub: the way to a board, to the sign-in and to the three starters to try, of which nothing is asked for before
// their place is in sight; it never stands before a task, and without their list it is as it was. Its picture
// stands beside the form of the pages a person arrives on too, on a large screen.

import type { Page } from '@playwright/test';
import { codeOf, newBrowserContext, nthMail, opened, startMailHub } from '../support/mail.ts';
import { expect, PASSWORD, skipFirstVisit, test, uniqueHandle } from '../support/server.ts';
import { closeOpened, openCard } from '../support/gallery.ts';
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

const LEAD = 'All tiles here show example data.';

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
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Personal apps you can change until they fit.');
    // The browser's title says what this is, for whoever finds the page in a search.
    await expect(page).toHaveTitle('Example · Personal apps you can change until they fit');
    await page.getByRole('link', { name: 'Gallery', exact: true }).click();
    await expect(page).toHaveURL(`${mail.server.url}/gallery`);
    await expect(page).toHaveTitle('Gallery · Example');
    await expect(page.getByRole('heading', { name: 'Gallery', level: 1 })).toBeVisible();
    await expect(page.getByText(LEAD)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
    await expect(page.getByRole('link', { name: 'Sign up', exact: true })).toBeVisible();
    // The starters and the product gallery's ideas, and no section of people here or ideas in words.
    await expect(page.locator('section.gallery-section h2')).toHaveText(['Starters', 'From galleries']);
    await expect(page.locator('section[aria-labelledby="gallery-starters"] article.gallery-card')).toHaveCount(20);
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
    await page.goto('/login');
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
  // Nor is there a front page before the form, or a request for tiles to try.
  const asked = tileRequests(page);
  await page.goto('/');
  await expect(page.getByLabel('Handle')).toBeFocused();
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
    const opened = await openCard(shopping);
    const whole = opened.frameLocator('iframe');
    await whole.getByRole('textbox', { name: 'New item' }).click();
    await page.keyboard.type('Milk');
    await page.keyboard.press('Enter');
    const milk = whole.getByRole('checkbox', { name: 'Milk', exact: true });
    await milk.click();
    await expect(milk).toHaveAttribute('aria-checked', 'true');
    await fitsWidth(page);
    expect(writes).toEqual([]);
    // Closed, nothing of it is kept; opened again, it leads to the sign-up as the card does.
    await closeOpened(opened);
    await openCard(shopping);
    await expect(whole.getByRole('textbox', { name: 'New item' })).toBeVisible();
    await expect(milk).toHaveCount(0);
    await opened.getByRole('button', { name: 'Sign up to take it' }).click();
    await expect(page).toHaveURL(`${mail.server.url}/signup`);
    await expect(opened).toHaveCount(0);
  } finally {
    await context.close();
    await mail.stop();
  }
});

test('a stranger on a phone sees the front page of an open hub: what it is, a picture, and three starters to try, loaded once their place is in sight; one leads to the sign-up', async ({ browser }) => {
  const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
  const context = await newBrowserContext(browser, mail.server);
  try {
    const page = await context.newPage();
    const asked = tileRequests(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Personal apps you can change until they fit.');
    await expect(page.getByText('They run on Example, so there is nothing to host. Share them with your family, team or club, and they just use them.')).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('link', { name: 'Create a board' })).toHaveAttribute('href', '/signup');
    await expect(page.getByRole('link', { name: 'Create a board' })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('link', { name: 'Help' })).toBeInViewport({ ratio: 1 });
    // The picture is one thing for a screen reader, and nothing in it can be reached or loads anything.
    const picture = page.getByRole('img', { name: /^An example: from Kim’s shifts and Alex’s calendar/ });
    await expect(picture).toBeInViewport();
    await expect(picture.getByText('Thursday needs Grandma.')).toBeVisible();
    await expect(picture.getByText('Can you collect Emil on Thursday at 16:00?')).toBeVisible();
    await expect(picture.locator('button, a, input, iframe, img')).toHaveCount(0);
    // No form here, so nothing has the keyboard.
    await expect(page.getByLabel('Handle')).toHaveCount(0);
    await fitsWidth(page);
    await page.waitForTimeout(500);
    expect(asked).toEqual([]);

    // "Try the tiles" goes down to them: the list, then only the tiles in sight.
    await page.getByRole('link', { name: 'Try the tiles' }).click();
    await expect(page).toHaveURL(`${mail.server.url}/`);
    const part = page.getByRole('region', { name: 'Try a few tiles' });
    await expect(part.getByRole('heading', { name: 'Try a few tiles' })).toBeInViewport({ ratio: 1 });
    await expect(part.locator('.gallery-card-title')).toHaveText(['Shopping list', 'Shared costs', 'Chores']);
    await expect(part.getByText('Using tiles needs no AI. To build your own, you connect an AI of yours; a new board here starts without one.')).toBeVisible();
    await expect(part.getByRole('link', { name: 'See the whole gallery' })).toHaveAttribute('href', '/gallery');
    expect(asked.filter((path) => path === '/api/visitors/gallery')).toHaveLength(1);
    expect(asked.some((path) => path.startsWith('/gallery/s/chores/'))).toBe(false);

    const shopping = part.locator('article[data-entry="st_shopping"]');
    const opened = await openCard(shopping);
    await expect(page).toHaveURL(`${mail.server.url}/?try=st_shopping`);
    const tile = opened.frameLocator('iframe');
    await tile.getByRole('textbox', { name: 'New item' }).click();
    await page.keyboard.type('Milk');
    await page.keyboard.press('Enter');
    await expect(tile.getByRole('checkbox', { name: 'Milk', exact: true })).toBeVisible();
    // A reload shows the same tile, with its example as it was.
    await page.reload();
    await expect(tile.getByRole('textbox', { name: 'New item' })).toBeVisible();
    await expect(tile.getByRole('checkbox', { name: 'Milk', exact: true })).toHaveCount(0);
    await closeOpened(opened);
    await expect(page).toHaveURL(`${mail.server.url}/`);
    const chores = part.locator('article[data-entry="st_chores"]');
    await chores.locator('.gallery-preview').scrollIntoViewIfNeeded();
    await expect(chores.locator('iframe')).toHaveCount(1);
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

test('somebody with a board signs in from the front page, by the keyboard alone, and lands on the board; signed in, the sign-in page is the board', async ({ browser }) => {
  const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 800 } });
  try {
    const handle = uniqueHandle('front');
    await opened(browser, mail, handle);
    skipFirstVisit(mail.server, handle);
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Personal apps you can change until they fit.');
    // The bar's links in their order, then the two steps.
    for (const name of ['Gallery', 'Help', 'Source on GitHub', 'Sign in', 'Create a board', 'Try the tiles']) {
      await page.keyboard.press('Tab');
      await expect(page.getByRole('link', { name, exact: true })).toBeFocused();
    }
    await page.getByRole('link', { name: 'Sign in' }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(`${mail.server.url}/login`);
    await expect(page).toHaveTitle('Sign in');
    await expect(page.getByLabel(/^(E-mail address or handle|Handle)$/)).toBeFocused();
    await page.keyboard.type(handle);
    await page.keyboard.press('Tab');
    await page.keyboard.type(PASSWORD);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: /^Account: / })).toBeVisible();
    await expect(page).toHaveURL(`${mail.server.url}/`);
    await page.goto('/login');
    await expect(page.getByRole('button', { name: /^Account: / })).toBeVisible();
    await expect(page).toHaveURL(`${mail.server.url}/`);
  } finally {
    await context.close();
    await mail.stop();
  }
});

test('on a large screen the front page is there in German without its tiles\' list; beside a task there is the form alone, and the picture where a person arrives', async ({ browser }) => {
  const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo', MCP: 'on' } });
  const context = await newBrowserContext(browser, mail.server, { locale: 'de-DE', viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    const asked = tileRequests(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(G('Personal apps you can change until they fit.'));
    const picture = page.getByTestId('family-week');
    await expect(picture).toBeInViewport({ ratio: 1 });
    await expect(picture.getByText(G('Thursday needs Grandma.'))).toBeVisible();
    await expect(picture.locator('.week-days').first()).toHaveText('MoDiMiDoFr');
    await page.waitForTimeout(500);
    expect(asked).toEqual([]);
    const part = page.getByRole('region', { name: G('Try a few tiles') });
    await page.mouse.move(640, 400);
    await page.mouse.wheel(0, 300);
    await expect(part.locator('.gallery-card-title')).toHaveText(['Einkaufsliste', 'Geteilte Kosten', 'Putzplan']);
    await fitsWidth(page);

    // A list that fails: the page without the tiles, and "Try the tiles" leads to the gallery.
    await page.route('**/api/visitors/gallery*', (route) => route.fulfill({ status: 429, json: { error: { code: 'too_many_requests', message: 'too many requests' } } }));
    const failed = page.waitForResponse('**/api/visitors/gallery*');
    await page.goto('/');
    await expect(part).toBeVisible();
    await page.mouse.wheel(0, 300);
    await failed;
    await expect(page.getByTestId('starters-to-try')).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.getByRole('link', { name: G('Try the tiles') }).click();
    await expect(page).toHaveURL(`${mail.server.url}/gallery`);
    await page.unroute('**/api/visitors/gallery*');

    // One that does not answer, the same after eight seconds.
    await page.route('**/api/visitors/gallery*', () => {});
    await page.goto('/');
    await expect(part).toBeVisible();
    await page.mouse.wheel(0, 300);
    await expect(page.getByTestId('starters-to-try')).toHaveCount(0, { timeout: 12_000 });
    await expect(page.getByRole('link', { name: G('Create a board') })).toBeVisible();
    await page.unroute('**/api/visitors/gallery*');

    // A hub that does not say what it offers: the form, as ever.
    await page.route('**/api/signin/options', (route) => route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'internal' } } }));
    await page.goto('/');
    await expect(page.getByLabel(G('Handle'))).toBeFocused();
    await page.unroute('**/api/signin/options');

    // Addresses that come with a task show the form alone, and ask for nothing.
    asked.length = 0;
    for (const path of ['/login', '/widget/shopping', '/shared', '/oauth/authorize?client_id=x', '/forgot', '/signup', '/invite/none', '/reset/none']) {
      await page.goto(path);
      await expect(page.locator('.auth-card .auth-title')).toBeVisible();
      await page.mouse.wheel(0, 400);
      await page.waitForTimeout(400);
      await expect(page.locator('.front-page')).toHaveCount(0);
      // The picture stands where a person arrives, at the sign-in and the sign-up, and not beside a new password or a link that does not work.
      await expect(page.getByTestId('family-week')).toHaveCount(/^\/(forgot|invite|reset)/.test(path) ? 0 : 1);
    }
    // The app's request waits in this browser: a failed sign-in elsewhere comes back to `/`, still on its way there.
    await page.goto('/');
    await expect(page.locator('.auth-card .auth-title')).toBeVisible();
    await expect(page.locator('.front-page')).toHaveCount(0);
    expect(asked).toEqual([]);
  } finally {
    await context.close();
    await mail.stop();
  }
});
