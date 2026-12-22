// The gallery for a visitor without an account, in the browser: on a hub open to anyone, the sign-in
// page's quiet link, /gallery with the starters and the followed galleries' ideas, each live with its
// made-up example, the word search filtered in the page (no request to the hub's search), and "Sign up
// to take it", which leads through the sign-up to the person's own gallery with that card marked; in
// German in German. On a hub of invitations /gallery is the sign-in page, without the link. "Try it"
// opens a tile whole, with its fields.

import { codeOf, newBrowserContext, nthMail, startMailHub } from '../support/mail.ts';
import { expect, PASSWORD, test, uniqueHandle } from '../support/server.ts';
import { G } from '../support/german.ts';
import { fitsWidth } from '../support/page.ts';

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
    await page.getByRole('link', { name: 'See what you can build' }).click();
    await expect(page).toHaveURL(`${mail.server.url}/gallery`);
    await expect(page.getByRole('heading', { name: 'Gallery', level: 1 })).toBeVisible();
    await expect(page.getByText(LEAD)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Sign up', exact: true })).toBeVisible();
    // The starters and the product gallery's ideas, and no section of people here or ideas in words.
    await expect(page.locator('section.gallery-section h2')).toHaveText(['Starters', 'From galleries']);
    await expect(page.locator('section[aria-labelledby="gallery-starters"] article.gallery-card')).toHaveCount(16);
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
