// Today's order (overdue, due today, then the rest), and the way back of a line that was hidden.

import type { Page } from '@playwright/test';
import { apiCall, claudeReady, expect, test, type World } from '../support/server.ts';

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

test('Today shows what is overdue first, then what is due today, then the rest as before; the assistant\'s own line stays on top', async ({ world, server }) => {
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
  const all = today(page).getByRole('button', { name: /^Show all/ });
  if (await all.count()) await all.click();
  await expect(texts(page)).toHaveText(['Good morning', 'long overdue', 'overdue', 'due today', 'placed', 'soon over', 'due tomorrow']);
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
