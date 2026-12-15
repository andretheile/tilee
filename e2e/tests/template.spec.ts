// Integration check: the real workspace-template/ against the real hub and shell.

import { spawnSync } from 'node:child_process';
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

test('the template board renders welcome, weather and todo', async ({ page, request }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');
  // Content is the template's business; this checks that each widget draws visible text.
  for (const name of ['welcome', 'weather', 'todo']) {
    await expect(page.locator(pinned(name))).toHaveAttribute('data-state', 'ok');
    const body = page.frameLocator(`${pinned(name)} iframe`).locator('body');
    await expect(body).toHaveText(/\S/);
  }
  await expect(page.getByTestId('notices-button')).not.toHaveAttribute('data-dot', 'problem');
  expect(errors).toEqual([]);
  expect((await request.get('/api/board')).ok()).toBe(true);
});

test('the template todo tile, opened by its title, adds and ticks an item that survives a reload', async ({ page, request }) => {
  await page.goto('/');
  // At rest the tile is its cover: no field to add; its title opens it, at its address.
  const cover = page.frameLocator(`${pinned('todo')} iframe`);
  await expect(cover.getByText('Nothing to do')).toBeVisible();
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
  await expect(page.frameLocator(`.tile-sheet [data-zone="full"][data-widget="todo"] iframe`).getByRole('checkbox', { name: 'Buy milk' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
});

test('the template workspace checks clean, in the API and with bin/board', async ({ page, request, hub }) => {
  // Load the board so any runtime error in a template widget gets reported.
  await page.goto('/');
  for (const name of ['welcome', 'weather', 'todo']) {
    await expect(page.frameLocator(`${pinned(name)} iframe`).locator('body')).toHaveText(/\S/);
  }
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
