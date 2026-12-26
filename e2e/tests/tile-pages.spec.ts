// An opened tile with pages of its own (the base's t-app, `data-page` and board.onPage): its menu with submenus, its tabs
// and switches, a menu at a button with one in it, a window with a form and a short word. The tile is the builder's worked
// example, examples/bookshelf, on a real board; a second one has tabs that are pages below pages.

import fs from 'node:fs';
import path from 'node:path';
import type { Browser, FrameLocator, Page } from '@playwright/test';
import { expect, TEMPLATE_WORKSPACE, test } from '../support/hub.ts';

test.use({ workspaceSource: TEMPLATE_WORKSPACE });

const YEAR = new Date().getFullYear();
const book = (id: string, title: string, author: string, pages: number | null, shelf: string, read: string | null = null) => ({ id, title, author, pages, shelf, read });
const BOOKS = {
  books: [
    book('a', 'The Winter Garden', 'Mira Stone', 312, 'reading'),
    book('b', 'Salt and Bread', 'Jonas Falk', 240, 'reading'),
    book('c', 'A Short Walk', 'Lea Brand', 188, 'want'),
    book('d', 'Night Trains', 'Ida North', 402, 'read', `${YEAR}-01-14`),
    book('e', 'The Lighthouse Log', 'Tom Reed', 276, 'read', `${YEAR}-01-30`),
    book('f', 'Paper Boats', 'Nora Lind', 150, 'read', `${YEAR - 1}-06-02`),
  ],
};
const DEEP = `<!doctype html><html lang="en"><body><div class="t-app"><nav class="t-menu" id="menu"></nav><main>
<section data-page="runs">runs</section>
<section data-page="body"><div class="t-tabs"><button data-page="body/heart">Heart</button><button data-page="body/sleep">Sleep</button></div>
<section data-page="body/heart"><div class="t-switch"><button data-page="body/heart/weeks">Weeks</button><button data-page="body/heart/years">Years</button></div>
<section data-page="body/heart/weeks">heart by weeks</section><section data-page="body/heart/years">heart by years<div style="height: 2000px"></div></section></section>
<section data-page="body/sleep">sleep</section></section>
</main></div><p id="heard"></p><script>
var heard = [];
board.onPage(function (page) { heard.push(page); document.getElementById('heard').textContent = heard.join(' '); });
// A menu that is drawn once the tile has its data.
board.onData(function () { document.getElementById('menu').innerHTML = '<button data-page="runs">Runs</button><button data-page="body">Body</button>'; });
</script></body></html>`;

function place(workspace: string): void {
  fs.cpSync(path.join(workspace, 'examples/bookshelf'), path.join(workspace, 'widgets/bookshelf'), { recursive: true });
  fs.mkdirSync(path.join(workspace, 'widgets/deep'), { recursive: true });
  fs.writeFileSync(path.join(workspace, 'widgets/deep/index.html'), DEEP);
  fs.writeFileSync(path.join(workspace, 'widgets/deep/widget.json'), JSON.stringify({ version: 1, title: 'Deep' }));
  const pinned = [{ widget: 'bookshelf', x: 0, y: 0, w: 4, h: 3 }, { widget: 'deep', x: 4, y: 0, w: 3, h: 3 }];
  fs.writeFileSync(path.join(workspace, 'board.json'), JSON.stringify({ version: 1, title: 'My board', pinned }));
}

const sheet = (page: Page) => page.locator('dialog.tile-sheet');
const tile = (page: Page): FrameLocator => page.frameLocator('.tile-sheet iframe');
const menu = (at: FrameLocator) => at.locator('.t-menu');
const press = (at: FrameLocator, name: string) => at.getByRole('button', { name }).click();

async function phone(browser: Browser, url: string): Promise<Page> {
  const context = await browser.newContext({ baseURL: url, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  return context.newPage();
}

test.beforeEach(async ({ hub, request }) => {
  place(hub.workspace);
  expect((await request.put('/api/data/bookshelf', { data: BOOKS })).ok()).toBe(true);
});

test('a menu with a submenu: an item with others below it leads to the first, later to the one last seen, and only the open one shows them', async ({ page }) => {
  await page.goto('/widget/bookshelf');
  const at = tile(page);
  await expect(at.locator('main h2').first()).toHaveText('Reading');
  await expect(menu(at).locator('[aria-current]')).toHaveText('Reading');
  await expect(menu(at).getByText('To read')).toBeHidden();

  await menu(at).getByText('Books').click();
  await expect(menu(at).locator('[aria-current]')).toHaveText('To read1');
  await expect(at.getByText('A Short Walk')).toBeVisible();
  await menu(at).getByRole('button', { name: /^Read \d/ }).click();
  await expect(at.getByText('Night Trains')).toBeVisible();
  await menu(at).getByText('Your year').click();
  await expect(menu(at).getByText('To read')).toBeHidden();
  await menu(at).getByText('Books').click();
  await expect(menu(at).locator('[aria-current]')).toHaveText('Read3');
  await expect(sheet(page)).toHaveJSProperty('offsetWidth', 1180);
});

test('tabs are pages of the page, a switch turns what they show', async ({ page }) => {
  await page.goto('/widget/bookshelf');
  const at = tile(page);
  await press(at, 'Your year');
  await expect(at.locator('.t-tabs [aria-current]')).toHaveText('Books');
  await expect(at.locator('#total')).toHaveText('2');
  await press(at, 'Pages');
  await expect(at.locator('#total')).toHaveText('678');
  await press(at, 'Years');
  await expect(at.locator('#total')).toHaveText('828');
});

test('pages below pages, in a menu drawn from the data: each level keeps where one was, and a page its place', async ({ page }) => {
  await page.goto('/widget/deep');
  const at = tile(page);
  await expect(at.locator('section[data-page="runs"]')).toBeVisible();
  await press(at, 'Body');
  await expect(at.getByText('heart by weeks')).toBeVisible();
  await expect(at.getByText('heart by years')).toBeHidden();
  await press(at, 'Years');
  await expect(at.getByText('heart by years')).toBeVisible();
  await at.locator('main').evaluate((main) => main.scrollTo(0, 500));
  await press(at, 'Runs');
  await press(at, 'Body');
  await expect(at.getByText('heart by years')).toBeVisible();
  expect(await at.locator('main').evaluate((main) => main.scrollTop)).toBe(500);
  await at.locator('main').evaluate((main) => main.scrollTo(0, 0));
  await press(at, 'Sleep');
  await press(at, 'Heart');
  await expect(at.getByText('heart by years')).toBeVisible();
  await expect(at.locator('#heard')).toHaveText('runs body/heart/weeks body/heart/years runs body/heart/years body/sleep body/heart/years');
});

test('a menu at a button, and one in it: by mouse and by keyboard; a choice closes both, says what it did and is undone', async ({ page, request }) => {
  const shelves = async () => Object.fromEntries((await (await request.get('/api/data/bookshelf')).json()).data.books.map((one: { id: string; shelf: string }) => [one.id, one.shelf]));
  await page.goto('/widget/bookshelf');
  const at = tile(page);
  const actions = at.locator('#actions');
  const move = at.locator('#move');
  await press(at, 'More for Salt and Bread');
  await expect(actions).toBeVisible();
  await expect(move).toBeHidden();
  // The mouse on the item opens the one beside it; a press on it leaves it open.
  await actions.getByText('Move to').hover();
  await expect(move).toBeVisible();
  await actions.getByText('Move to').click();
  await expect(move).toBeVisible();
  await move.getByText('To read').click();
  await expect(actions).toBeHidden();
  await expect(at.getByRole('status')).toContainText('Moved Salt and Bread');
  await expect.poll(shelves).toMatchObject({ a: 'reading', b: 'want' });
  await press(at, 'Undo');
  await expect(at.getByRole('status')).toBeHidden();
  await expect.poll(shelves).toMatchObject({ a: 'reading', b: 'reading' });

  await at.getByRole('button', { name: 'More for The Winter Garden' }).focus();
  await page.keyboard.press('Enter');
  await expect(actions.getByText('Change…')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await expect(move.getByText('To read')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(move).toBeHidden();
  await expect(actions.getByText('Move to')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('End');
  await expect(move.getByText('Read', { exact: true })).toBeFocused();
  // Escape closes one after the other, and only then the tile.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(actions).toBeHidden();
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toBeHidden();
});

test('a window with a form adds a book, and Escape closes the window before the tile', async ({ page }) => {
  await page.goto('/widget/bookshelf');
  const at = tile(page);
  await press(at, 'Add a book');
  await expect(at.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(at.getByRole('dialog')).toBeHidden();
  await expect(sheet(page)).toBeVisible();
  await press(at, 'Add a book');
  await at.getByLabel('Title').fill('Low Tide');
  await page.keyboard.press('Enter');
  await expect(at.getByRole('dialog')).toBeHidden();
  await expect(at.locator('main').getByText('Low Tide')).toBeVisible();
});

test('on a phone the page’s name opens the whole menu, and a choice closes it', async ({ hub, browser }) => {
  const page = await phone(browser, hub.url);
  await page.goto('/widget/bookshelf');
  const at = tile(page);
  const where = at.locator('.t-where');
  await expect(where).toHaveText('Reading');
  await expect(menu(at)).toBeHidden();
  await where.tap();
  await expect(menu(at).getByText('To read')).toBeVisible();
  await expect(where).toHaveAttribute('aria-expanded', 'true');
  await menu(at).getByRole('button', { name: /^Read \d/ }).tap();
  await expect(menu(at)).toBeHidden();
  await expect(where).toHaveText('Read');
  await expect(at.getByText('Night Trains')).toBeVisible();
  await at.getByRole('button', { name: 'More for Night Trains' }).tap();
  await at.getByText('Move to').tap();
  await expect(at.locator('#move')).toBeInViewport({ ratio: 1 });
  expect(await at.locator('html').evaluate((html) => html.scrollWidth <= html.clientWidth)).toBe(true);
  await page.close();
});

test('at rest the tile is its cover alone: no menu, and no page', async ({ page }) => {
  await page.goto('/');
  const cover = page.frameLocator('[data-widget="bookshelf"] iframe');
  await expect(cover.getByText('The Winter Garden')).toBeVisible();
  await expect(cover.locator('.t-app')).toBeHidden();
  expect(await cover.locator('body').evaluate(() => (window as unknown as { board: { page: string | null } }).board.page)).toBeNull();
});
