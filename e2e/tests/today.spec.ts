// Today's order (overdue, due today, then the rest), the way back of a line that was hidden, and what
// can be done with a line where it stands: finishing it with its tick, taking that back, and putting it
// off until tomorrow; with the pointer, the keyboard and a finger.

import type { Page } from '@playwright/test';
import { apiCall, boardFiles, claudeReady, expect, test, type World } from '../support/server.ts';

const HOUR = 3_600_000;
const day = (offset: number) => {
  const d = new Date(Date.now() + offset * 24 * HOUR);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const until = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();

async function ready(world: World, prefix: string) {
  const user = await claudeReady(world, prefix, { viewport: { width: 1440, height: 900 } });
  await expect(user.page.locator('section.today')).toBeVisible();
  return user;
}

const today = (page: Page) => page.locator('section.today');
const texts = (page: Page) => today(page).locator('.today-line-text');

test('Today shows what is overdue first, then what is due today, then the rest as before; the assistant\'s own line stays on top; with all shown a tile\'s lines stand together under its name', async ({ world, server }) => {
  const { page } = await ready(world, 'tdorder');
  const put = async (path: string, body: unknown) => expect(await apiCall(page, server, 'PUT', path, body)).toBe(200);
  await put('/api/now', { entries: [{ widget: 'weather', reason: 'placed', until: until(1) }] });
  await put('/api/now-lines', { widget: 'echo', lines: [{ text: 'soon over', until: until(1) }, { text: 'overdue', until: until(9), due: day(-1) }] });
  await put('/api/now-lines', { widget: 'version', lines: [{ text: 'long overdue', until: until(10), due: day(-9) }] });
  await put('/api/now-lines', { widget: 'linker', lines: [{ text: 'due today', until: until(8), due: day(0) }, { text: 'due tomorrow', until: until(7), due: day(1) }] });
  // The assistant writes its line in its runs only: here the board brings it.
  await page.route('**/api/board*', async (route) => {
    const response = await route.fetch();
    const nowNote = { text: 'Good morning', until: until(3), by: 'routine', at: new Date().toISOString() };
    await route.fulfill({ response, json: { ...((await response.json()) as object), nowNote } });
  });
  await page.reload();
  await expect(today(page).locator('[data-now-note]')).toBeVisible();
  await expect(texts(page)).toHaveText(['Good morning', 'long overdue', 'overdue', 'due today', 'placed']);
  const names = today(page).locator('.today-line-title').filter({ visible: true });
  await expect(names).toHaveText(['From the assistant', 'Version', 'Echo', 'Linker', 'Weather']);
  await today(page).getByRole('button', { name: 'Show all (6)' }).click();
  // Each tile keeps its place, with its name once over all it says.
  await expect(texts(page)).toHaveText(['Good morning', 'long overdue', 'overdue', 'soon over', 'due today', 'due tomorrow', 'placed']);
  await expect(names).toHaveText(['From the assistant', 'Version', 'Echo', 'Linker', 'Weather']);
  // What puts a further line away stands beside its text and covers none of it.
  const further = today(page).locator('[data-now-said="echo"]').nth(1);
  await further.hover();
  const [text, later] = [await further.locator('.today-line-text').evaluate((el) => el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight)), (await further.locator('.today-line-away').boundingBox())!];
  expect(later.x).toBeGreaterThanOrEqual(text - 1);
  await further.getByRole('button', { name: 'Hide this line of Echo' }).click();
  await expect(texts(page)).toHaveText(['Good morning', 'long overdue', 'overdue', 'due today', 'due tomorrow', 'placed']);
});

test('a line hidden by mistake comes back with Undo, and the hub never heard of it; leaving the page keeps it hidden', async ({ world, server }) => {
  const { page } = await ready(world, 'tdundo');
  expect(await apiCall(page, server, 'PUT', '/api/now-lines', { widget: 'echo', lines: [{ text: 'Passport: renew now', until: until(5) }] })).toBe(200);
  const told: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/api/now-lines/dismiss')) told.push(request.method());
  });
  const line = today(page).locator('[data-now-said="echo"]');
  await line.hover();
  await line.getByRole('button', { name: /^Hide this line of/ }).click();
  await expect(line).toHaveCount(0);
  const status = today(page).getByRole('status');
  await expect(status).toContainText('Hidden from Today.');
  await status.getByRole('button', { name: 'Undo' }).click();
  await expect(line).toBeVisible();
  expect(told).toEqual([]);

  await line.hover();
  await line.getByRole('button', { name: /^Hide this line of/ }).click();
  await expect(line).toHaveCount(0);
  await page.goto('about:blank');
  await page.goto('/');
  await expect(today(page)).toBeVisible();
  await expect(today(page).locator('[data-now-said="echo"]')).toHaveCount(0);
});

/** What the tile echo holds in the tests of "Done", and the lines it says about it. */
const RENT = { text: 'Due today: Pay the rent', until: until(30), due: day(0), done: { list: 'items', id: 'rent', set: { done: true } } };
const items = (...changed: object[]) => ({ items: [{ id: 'rent', text: 'Pay the rent', done: false }, { id: 'ben', text: 'Ring Ben', done: false }].map((item, i) => ({ ...item, ...changed[i] })) });
const dataOf = async (page: Page, widget: string) => ((await (await page.request.get(`/api/data/${encodeURIComponent(widget)}`)).json()) as { data: unknown }).data;
const said = (page: Page, widget: string, text: string) => today(page).locator(`[data-now-said="${widget}"]`).filter({ hasText: text });

test('a press on the tick finishes the line in its tile and strikes it through; Undo puts back that value alone; no tile moves', async ({ world, server }) => {
  const { page, runner } = await ready(world, 'tddone');
  expect(await apiCall(page, server, 'PUT', '/api/data/echo', items())).toBe(200);
  expect(await apiCall(page, server, 'PUT', '/api/now-lines', { widget: 'echo', lines: [RENT, { text: 'Rain from 15:00', until: until(5) }] })).toBe(200);
  const line = said(page, 'echo', RENT.text);
  const tick = line.getByRole('checkbox', { name: `Done: ${RENT.text}` });
  await expect(tick).not.toBeChecked();
  // At rest: one line per tile, the one that is due.
  await expect(texts(page)).toHaveText([RENT.text]);
  const below = async () => (await page.locator('.tile[data-widget], .tile:not(.today)').first().boundingBox())!.y;
  const y = await below();
  await line.hover();
  expect(await below()).toBe(y);
  await tick.click();
  await expect(tick).toBeChecked();
  await expect(line).toHaveAttribute('data-finished', '');
  await expect(line.locator('.today-line-text')).toHaveCSS('text-decoration-line', 'line-through');
  const undo = line.getByRole('button', { name: 'Undo' });
  await expect(undo).toBeVisible();
  expect(await below()).toBe(y);
  expect(await dataOf(page, 'echo')).toEqual(items({ done: true }));

  // Something else changed in the tile meanwhile: it stays as it is now.
  await runner.putData('echo', items({ done: true, text: 'Pay the rent and the garage' }, { done: true }));
  await undo.click();
  await expect(tick).not.toBeChecked();
  await expect(tick).toBeFocused();
  expect(await dataOf(page, 'echo')).toEqual(items({ text: 'Pay the rent and the garage' }, { done: true }));

  // Left alone, it goes after a while, and the tile's next line has its place.
  await tick.click();
  await expect(undo).toBeVisible();
  await page.mouse.move(700, 850);
  await expect(line).toHaveCount(0, { timeout: 15_000 });
  await expect(texts(page)).toHaveText(['Rain from 15:00']);
});

test('the tick works with the keyboard, and stays while the keyboard is in Today', async ({ world, server }) => {
  const { page } = await ready(world, 'tdkeys');
  expect(await apiCall(page, server, 'PUT', '/api/data/echo', items())).toBe(200);
  expect(await apiCall(page, server, 'PUT', '/api/now-lines', { widget: 'echo', lines: [RENT] })).toBe(200);
  const line = said(page, 'echo', RENT.text);
  const tick = line.getByRole('checkbox');
  await tick.focus();
  // From the tick to the tile, "Tomorrow" and "Hide", in the order they stand in.
  await page.keyboard.press('Tab');
  await expect(line.getByRole('button', { name: `Open Echo: ${RENT.text}` })).toBeFocused();
  await page.keyboard.press('Tab');
  const later = line.getByRole('button', { name: `Tomorrow: ${RENT.text}` });
  await expect(later).toBeFocused();
  await expect(later).toHaveAttribute('title', 'Hides this line until tomorrow. Nothing changes in the tile.');
  await page.keyboard.press('Tab');
  await expect(line.getByRole('button', { name: 'Hide this line of Echo' })).toBeFocused();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+Tab');
  await expect(tick).toBeFocused();
  await page.keyboard.press('Space');
  await expect(tick).toBeChecked();
  await expect.poll(() => dataOf(page, 'echo')).toEqual(items({ done: true }));
  // Longer than a line stands for the pointer.
  await page.waitForTimeout(9_000);
  await expect(tick).toBeFocused();
  await page.keyboard.press('Space');
  await expect(tick).not.toBeChecked();
  await expect.poll(() => dataOf(page, 'echo')).toEqual(items());
  await expect(tick).toBeFocused();
});

test('Tomorrow hides a line for today alone and changes nothing in its tile; it is not offered where nothing is left to show then', async ({ world, server }) => {
  const { page } = await ready(world, 'tdlater');
  const tonight = new Date();
  tonight.setHours(23, 59, 30, 0);
  expect(await apiCall(page, server, 'PUT', '/api/data/echo', items())).toBe(200);
  expect(await apiCall(page, server, 'PUT', '/api/now-lines', { widget: 'echo', lines: [RENT] })).toBe(200);
  expect(await apiCall(page, server, 'PUT', '/api/now-lines', { widget: 'version', lines: [{ text: 'Rain tonight', until: tonight.toISOString() }] })).toBe(200);
  const rain = said(page, 'version', 'Rain tonight');
  await rain.hover();
  await expect(rain.getByRole('button', { name: 'Hide this line of Version' })).toBeVisible();
  await expect(rain.getByRole('button', { name: /^Tomorrow/ })).toHaveCount(0);

  const line = said(page, 'echo', RENT.text);
  const later = line.getByRole('button', { name: `Tomorrow: ${RENT.text}` });
  await line.hover();
  await later.click();
  await expect(line).toHaveCount(0);
  const status = today(page).getByRole('status');
  await expect(status).toContainText('Back tomorrow. Nothing changes in the tile.');
  await status.getByRole('button', { name: 'Undo' }).click();
  await expect(line).toBeVisible();

  await line.hover();
  await later.click();
  await expect(line).toHaveCount(0);
  await page.goto('about:blank');
  await page.goto('/');
  await expect(rain).toBeVisible();
  await expect(line).toHaveCount(0);
  expect(await dataOf(page, 'echo')).toEqual(items());
  // It is back once its time has come: the hub says until when.
  const { nowLines } = (await (await page.request.get('/api/board')).json()) as { nowLines: { text: string; later?: string }[] };
  const midnight = new Date();
  midnight.setHours(24, 0, 0, 0);
  expect(nowLines.find((one) => one.text === RENT.text)?.later).toBe(midnight.toISOString());
});

test('a line whose matter changed meanwhile says so and changes nothing', async ({ world, server }) => {
  const { page, runner } = await ready(world, 'tdgone');
  expect(await apiCall(page, server, 'PUT', '/api/data/echo', items())).toBe(200);
  expect(await apiCall(page, server, 'PUT', '/api/now-lines', { widget: 'echo', lines: [RENT] })).toBe(200);
  const line = said(page, 'echo', RENT.text);
  await expect(line.getByRole('checkbox')).toBeVisible();
  // The page still shows the tick when the task is deleted: the press comes before the board is asked again.
  await page.route('**/api/board*', (route) => route.abort());
  await runner.putData('echo', { items: [{ id: 'ben', text: 'Ring Ben', done: false }] });
  await line.getByRole('checkbox').click();
  await expect(today(page).getByRole('status')).toContainText('This has changed. Open the tile.');
  await expect(line.getByRole('checkbox')).not.toBeChecked();
  await page.unroute('**/api/board*');
  expect(await dataOf(page, 'echo')).toEqual({ items: [{ id: 'ben', text: 'Ring Ben', done: false }] });
});

test('on a phone the tick, the menu with Tomorrow and Hide, and Undo take 44 px each, also at 360 px, and nothing goes past the screen', async ({ world, server }) => {
  for (const width of [390, 360]) {
    const { page } = await claudeReady(world, 'tdphone', { viewport: { width, height: 800 }, touch: true });
    const long = { ...RENT, text: 'Due today: Pay the rent for the flat and for the garage in the yard' };
    expect(await apiCall(page, server, 'PUT', '/api/data/echo', items())).toBe(200);
    expect(await apiCall(page, server, 'PUT', '/api/now-lines', { widget: 'echo', lines: [long] })).toBe(200);
    const line = said(page, 'echo', long.text);
    const tick = line.getByRole('checkbox');
    const more = line.getByRole('button', { name: 'More for this line of Echo' });
    const large = async (control: typeof tick) => {
      const box = (await control.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    };
    await expect(tick).toBeVisible();
    await large(tick);
    await large(more);
    await expect(line.getByRole('button', { name: /^Hide|^Tomorrow/ })).toHaveCount(0);
    const height = (await line.boundingBox())!.height;
    await more.tap();
    const menu = page.getByRole('menu', { name: 'More for Echo' });
    await expect(menu).toContainText('Hides this line until tomorrow. Nothing changes in the tile.');
    await large(menu.getByRole('menuitem', { name: 'Tomorrow' }));
    await large(menu.getByRole('menuitem', { name: 'Hide' }));
    await menu.getByRole('menuitem', { name: 'Tomorrow' }).tap();
    await expect(line).toHaveCount(0);
    await today(page).getByRole('status').getByRole('button', { name: 'Undo' }).tap();
    await tick.tap();
    const undo = line.getByRole('button', { name: 'Undo' });
    await expect(undo).toBeVisible();
    await large(undo);
    expect((await line.boundingBox())!.height).toBe(height);
    await undo.tap();
    await expect(tick).not.toBeChecked();
    await expect.poll(() => dataOf(page, 'echo')).toEqual(items());
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test('a shared tile in a folder nobody opened: who may change it finishes the line for everyone, who may only look has no tick', async ({ world, server }) => {
  const ann = await ready(world, 'tdann');
  expect(await apiCall(ann.page, server, 'PUT', '/api/data/echo', items())).toBe(200);
  const ref = `@${ann.handle}/echo`;
  const files = () => ({
    ...boardFiles(1),
    'board.json': JSON.stringify({
      version: 1,
      title: 'Ours',
      pinned: [{ folder: 'home', groupTitle: 'Home', x: 0, y: 0, w: 4, h: 3, subTiles: [{ widget: 'version', x: 0, y: 0, w: 4, h: 2 }, { widget: ref, x: 4, y: 0, w: 4, h: 2 }] }],
    }),
  });
  const bob = await world.user('tdbob', { name: 'Bob Example', files, viewport: { width: 1440, height: 900 } });
  const say = (page: Page, widget: string) => apiCall(page, server, 'PUT', '/api/now-lines', { widget, lines: [RENT] });
  expect(await apiCall(ann.page, server, 'PUT', '/api/shares/echo', { lists: [], instance: 'view' })).toBe(200);
  await bob.page.goto('/');
  await expect(today(bob.page)).toBeVisible();
  expect(await say(ann.page, 'echo')).toBe(200);
  expect(await say(bob.page, ref)).toBe(200);
  const annLine = said(ann.page, 'echo', RENT.text);
  const bobLine = said(bob.page, ref, RENT.text);
  await expect(annLine.getByRole('checkbox')).toBeVisible();
  await expect(bobLine).toBeVisible();
  await expect(bobLine.getByRole('checkbox')).toHaveCount(0);

  expect(await apiCall(ann.page, server, 'PUT', '/api/shares/echo', { lists: [], instance: 'edit' })).toBe(200);
  await bobLine.getByRole('checkbox').click();
  await expect(bobLine.getByRole('button', { name: 'Undo' })).toBeVisible();
  expect(await dataOf(ann.page, 'echo')).toEqual(items({ done: true }));
  // For Ann it is done, whoever did it; and back once Bob takes it back.
  await expect(annLine).toHaveCount(0);
  await bobLine.getByRole('button', { name: 'Undo' }).click();
  await expect(annLine.getByRole('checkbox')).not.toBeChecked();
  expect(await dataOf(ann.page, 'echo')).toEqual(items());
});
