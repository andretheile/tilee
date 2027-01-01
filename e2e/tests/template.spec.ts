// Integration check: the real workspace-template/ against the real hub and shell: its board starts
// empty, and its reference tiles under examples/ work as tiles of a board.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { APIRequestContext } from '@playwright/test';
import { expect, TEMPLATE_WORKSPACE, test } from '../support/hub.ts';

test.use({ workspaceSource: TEMPLATE_WORKSPACE });

const pinned = (name: string) => `[data-zone="pinned"][data-widget="${name}"]`;

async function check(request: APIRequestContext) {
  return (await (await request.get('/api/check')).json()) as {
    ok: boolean;
    problems: unknown[];
    runtimeErrors: unknown[];
    viewers: number;
  };
}

test('the template board starts empty: no widget, nothing pinned, and the page shows it without a fault', async ({ page, request }) => {
  expect(JSON.parse(fs.readFileSync(path.join(TEMPLATE_WORKSPACE, 'board.json'), 'utf8')).pinned).toEqual([]);
  expect(fs.existsSync(path.join(TEMPLATE_WORKSPACE, 'widgets'))).toBe(false);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');
  await expect(page.locator('[data-zone="pinned"][data-widget]')).toHaveCount(0);
  await expect(page.getByTestId('notices-button')).not.toHaveAttribute('data-dot', 'problem');
  expect(errors).toEqual([]);
  expect((await request.get('/api/board')).ok()).toBe(true);
});

/**
 * The builder's two reference tiles, examples/todo and examples/weather, copied to the board as a
 * builder would copy them, and pinned. Nothing is stored for either.
 */
function placeExamples(workspace: string): void {
  for (const name of ['todo', 'weather']) fs.cpSync(path.join(workspace, 'examples', name), path.join(workspace, 'widgets', name), { recursive: true });
  const board = { version: 1, title: 'My board', pinned: [{ widget: 'todo', x: 0, y: 0, w: 3, h: 3 }, { widget: 'weather', x: 3, y: 0, w: 4, h: 3 }] };
  fs.writeFileSync(path.join(workspace, 'board.json'), `${JSON.stringify(board, null, 2)}\n`);
}

// A local board does not collapse a tile by itself; it is the page's own signal, is-empty on its body,
// that the hub's boards collapse to a bar saying "Nothing yet" (tile-collapse.spec.ts).
test('the reference tiles on a board: a fresh to-do list invites and is not empty; the weather, which its script fills, is empty until its first refresh', async ({ page, hub }) => {
  placeExamples(hub.workspace);
  await page.goto('/');
  const cover = page.frameLocator(`${pinned('todo')} iframe`);
  await expect(cover.getByText('What must not be forgotten?')).toBeVisible();
  await expect(cover.getByRole('button', { name: 'Add a task' })).toBeVisible();
  await expect(cover.locator('body')).not.toHaveClass(/\bis-empty\b/);
  const weather = page.frameLocator(`${pinned('weather')} iframe`);
  await expect(weather.getByText('No forecast yet')).toBeVisible();
  await expect(weather.locator('body')).toHaveClass(/\bis-empty\b/);
});

test('the reference to-do tile, opened by its title, adds and ticks an item that survives a reload; emptied, it says it is empty', async ({ page, request, hub }) => {
  placeExamples(hub.workspace);
  await page.goto('/');
  // At rest the tile is its cover: no field to add; its title opens it, at its address.
  const cover = page.frameLocator(`${pinned('todo')} iframe`);
  await expect(cover.getByText('What must not be forgotten?')).toBeVisible();
  await expect(cover.getByRole('textbox', { name: 'New task' })).toBeHidden();
  await page.locator(pinned('todo')).getByRole('button', { name: 'Open Todo', exact: true }).click();
  await expect(page).toHaveURL(/\/widget\/todo$/);
  const todo = page.frameLocator(`.tile-sheet [data-zone="full"][data-widget="todo"] iframe`);

  // A person clicks into a tile's field before typing.
  await todo.getByRole('textbox', { name: 'New task' }).click();
  await todo.getByRole('textbox', { name: 'New task' }).fill('Buy milk');
  await todo.getByRole('textbox', { name: 'New task' }).press('Enter');
  const item = todo.getByRole('checkbox', { name: 'Buy milk' });
  await expect(item).toHaveAttribute('aria-checked', 'false');
  await item.click();
  await expect(item).toHaveAttribute('aria-checked', 'true');

  await expect
    .poll(async () => (await (await request.get('/api/data/todo')).json()).data)
    .toMatchObject({ items: [{ text: 'Buy milk', done: true }] });

  // A reload at the tile's address opens it again, with the item ticked.
  await page.reload();
  const again = page.frameLocator(`.tile-sheet [data-zone="full"][data-widget="todo"] iframe`);
  await expect(again.getByRole('checkbox', { name: 'Buy milk' })).toHaveAttribute('aria-checked', 'true');

  // Used and emptied, the list says it is empty: "Nothing to do", and is-empty on its body.
  await expect(again.locator('body')).not.toHaveClass(/\bis-empty\b/);
  await again.getByRole('button', { name: 'Clear 1 done' }).click();
  await expect(again.getByText('Nothing to do')).toBeVisible();
  await expect(again.locator('body')).toHaveClass(/\bis-empty\b/);
  await expect.poll(async () => (await (await request.get('/api/data/todo')).json()).data).toEqual({ items: [] });
});

test('the template workspace with its reference tiles on the board checks clean, in the API and with bin/board', async ({ page, request, hub }) => {
  placeExamples(hub.workspace);
  // Load the board so any runtime error in a reference tile gets reported.
  await page.goto('/');
  for (const name of ['weather', 'todo']) await expect(page.locator(pinned(name))).toHaveAttribute('data-state', 'ok');
  await page.waitForTimeout(1000);

  const report = await check(request);
  // The open page is the one viewer.
  expect(report).toEqual({ ok: true, problems: [], runtimeErrors: [], viewers: 1 });

  const cli = spawnSync(process.execPath, [path.join(hub.workspace, 'bin', 'board'), 'check'], {
    cwd: hub.workspace,
    env: { ...process.env, BOARD_HUB_URL: hub.url },
    encoding: 'utf8',
  });
  expect(cli.status, `${cli.stdout}\n${cli.stderr}`).toBe(0);
});
