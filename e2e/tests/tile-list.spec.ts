// The list of all tiles behind the board's name and the key "/": what it holds, its search, and where a press on a tile leads.

import type { Page } from '@playwright/test';
import type { AgentState, PinnedEntry } from '../support/fake-runner.ts';
import { boardFiles, expect, test, type World } from '../support/server.ts';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

/** Echo and Weather on the board, Version and Linker in the folder "Plan". */
function files(): Record<string, string> {
  const base = boardFiles(1);
  const board = JSON.parse(base['board.json']!) as { title: string; pinned: PinnedEntry[] };
  board.title = 'Home';
  board.pinned = [
    { widget: 'weather', x: 0, y: 0, w: 4, h: 2 },
    { widget: 'echo', x: 4, y: 0, w: 4, h: 2 },
    { folder: 'plan', groupTitle: 'Plan', cover: 'version', x: 8, y: 0, w: 4, h: 2, subTiles: [{ widget: 'version', x: 0, y: 0, w: 4, h: 2 }, { widget: 'linker', x: 4, y: 0, w: 4, h: 2 }] },
  ];
  return { ...base, 'board.json': JSON.stringify(board) };
}

async function open(world: World, phone = false): Promise<Page> {
  const { page, runner } = await world.user('list', { name: 'Ada Example', files, ...(phone ? { viewport: { width: 390, height: 844 }, touch: true } : {}) });
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  await page.goto('/');
  await expect(page.locator('.grid > .cell')).toHaveCount(3);
  return page;
}

const list = (page: Page) => page.getByRole('dialog', { name: 'All tiles' });
const rows = (page: Page) => list(page).getByRole('link');
const search = (page: Page) => list(page).getByRole('searchbox', { name: 'Search the tiles' });
const name = (page: Page) => page.getByRole('button', { name: 'Home', exact: true });

test('the board\'s name opens all tiles by their names, those in folders too, and a tile opens from there', async ({ world }) => {
  const page = await open(world);
  await name(page).click();
  await expect(rows(page)).toHaveText(['Echo', /Linker\s*Plan/, /Plan\s*Folder/, /Version\s*Plan/, 'Weather']);
  await expect(search(page)).toBeFocused();
  // A search finds a tile by its folder too; Enter opens the first, and closing it leads back to the board.
  await page.keyboard.type('plan');
  await expect(rows(page)).toHaveText([/^Plan/, /^Linker/, /^Version/]);
  await page.keyboard.type(' lin');
  await expect(rows(page)).toHaveText([/^Linker/]);
  await page.keyboard.press('Enter');
  await expect(list(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/folder\/plan\/linker$/);
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/:\d+\/$/);
  // The folder itself opens as its page.
  await name(page).click();
  await rows(page).filter({ hasText: /^Plan/ }).click();
  await expect(page).toHaveURL(/\/folder\/plan$/);
});

test('"/" opens the list on the board and in a folder, the arrow keys go through it, and Escape empties the search first', async ({ world }) => {
  const page = await open(world);
  await page.keyboard.press('/');
  await expect(search(page)).toBeFocused();
  await expect(search(page)).toHaveValue('');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(rows(page).nth(1)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(search(page)).toBeFocused();
  await page.keyboard.type('zebra');
  await expect(list(page).getByText('No tile on your board matches “zebra”.')).toBeVisible();
  await expect(list(page).getByRole('link', { name: 'Search the gallery' })).toHaveAttribute('href', '/gallery?q=zebra');
  await page.keyboard.press('Escape');
  await expect(search(page)).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(list(page)).toHaveCount(0);
  // In a folder's page a tile of the board opens over the board; Back leads to the folder.
  await page.goto('/folder/plan');
  await expect(page.locator('h1.board-title')).toHaveText('Plan');
  await page.keyboard.press('/');
  await page.keyboard.type('echo');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/widget\/echo$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/folder\/plan$/);
});

test('"/" stays a letter where one types, and the name is only a name while the board is arranged', async ({ world }) => {
  const page = await open(world);
  await page.locator('.chat-button').first().click();
  const field = page.getByRole('complementary', { name: 'Chat' }).getByRole('textbox').first();
  await expect(field).toBeFocused();
  await page.keyboard.type('a/b');
  await expect(field).toHaveText('a/b');
  await expect(list(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await page.locator('.account-button').click();
  await page.getByRole('menuitem', { name: 'Arrange' }).click();
  await expect(name(page)).toBeDisabled();
  await page.keyboard.press('/');
  await expect(list(page)).toHaveCount(0);
});

test('on a phone the list is as wide as the screen, its rows are as high as a finger, and no keyboard covers it', async ({ world }) => {
  const page = await open(world, true);
  const button = (await name(page).boundingBox())!;
  expect(button.height).toBeGreaterThanOrEqual(44);
  await name(page).tap();
  await expect(rows(page)).toHaveCount(5);
  await expect(search(page)).not.toBeFocused();
  await list(page).evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));
  expect((await list(page).boundingBox())!.width).toBe(390);
  for (const row of await rows(page).all()) expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await rows(page).first().tap();
  await expect(page).toHaveURL(/\/widget\/echo$/);
});
