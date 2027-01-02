// The looks of a person's own (looks/<name>.json), which the builder makes: chosen, adjusted and
// removed in the Look settings, and what a visitor of the public page sees of one.

import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Page } from '@playwright/test';
import { DEFAULT_THEME, themeBase } from '../../shell/src/shared/theme.ts';
import { ownLook } from '../looks/board.ts';
import { startRestartableHub } from '../support/hub.ts';
import { adjustLook, openSetting, tapArea } from '../support/menu.ts';
import { apiCall, boardFiles, createAccount, expect, frame, signIn, test } from '../support/server.ts';

const COOKBOOK = { light: '#f3e9d7', dark: '#1c130d', tile: '#fffaf0' };

/** A board with two looks of the person's own; it wears Calm, or what `worn` says. */
const files = (worn: object = {}) => ({ ...boardFiles(1), ...ownLook('cookbook').files, ...ownLook('kiosk').files, 'theme.json': JSON.stringify({ ...DEFAULT_THEME, ...worn }) });

const variable = (page: Page, name: string) => page.evaluate((key) => getComputedStyle(document.documentElement).getPropertyValue(key).trim(), name);
const inTile = (page: Page, name: string) =>
  frame(page, 'echo')
    .locator('html')
    .evaluate((html, key) => getComputedStyle(html).getPropertyValue(key).trim(), name);

test('a look of the person\'s own is chosen like the others, adjusted and given back, and removed after a question: the board then has the look below it', async ({ world }) => {
  const { page, runner } = await world.user('ownlook', { files: () => files(), viewport: { width: 1440, height: 900 } });
  await runner.connect();
  await page.goto('/');
  const dialog = await openSetting(page, 'Look');
  const cards = dialog.getByRole('list', { name: 'Your looks' }).getByRole('radio');
  const names = dialog.getByRole('list', { name: 'Your looks' }).locator('.style-name');
  await expect(names).toHaveText(['Old cookbook', 'Kiosk']);
  // At once, on the board and in a tile, to look at; Tilee's gradient makes room for the look's own page.
  const before = await variable(page, '--board-bg');
  await cards.filter({ hasText: 'Old cookbook' }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => variable(page, '--board-bg')).toBe(COOKBOOK.light);
  await expect.poll(() => inTile(page, '--board-surface')).toBe(COOKBOOK.tile);
  await expect(page.locator('.board-backdrop')).toHaveCount(0);
  // "Back" gives the old look back and leads to the looks again; nothing was saved.
  const strip = page.locator('.trying-look');
  await strip.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(cards.filter({ hasText: 'Old cookbook' })).not.toBeChecked();
  await expect.poll(() => variable(page, '--board-bg')).toBe(before);
  expect(JSON.parse(runner.draft['theme.json'] ?? '{}')).not.toHaveProperty('look');
  // Kept, it is the board's.
  await cards.filter({ hasText: 'Old cookbook' }).click();
  await strip.getByRole('button', { name: 'Use this look' }).click();
  await openSetting(page, 'Look');
  await expect(cards.filter({ hasText: 'Old cookbook' })).toBeChecked();
  await expect(dialog.getByRole('radiogroup', { name: 'Choose a look' }).getByRole('radio', { checked: true })).toHaveCount(0);
  // The file names the look and what it is laid over, and nothing of its colours.
  const chosen = await runner.waitForTrigger('board-edit', (t) => t.theme?.look === 'cookbook');
  expect(chosen.theme).toEqual({ ...themeBase('day'), mode: 'light', look: 'cookbook', background: { kind: 'none' } });

  // What a look leaves open is open here too; there are no other versions of it.
  const adjust = await adjustLook(dialog, 'Old cookbook');
  await expect(adjust.getByRole('radiogroup', { name: 'Version' })).toHaveCount(0);
  await expect(adjust.getByRole('button', { name: 'Undo the adjustments' })).toBeDisabled();
  await adjust.getByRole('radio', { name: 'Accent #1d5a3b' }).click();
  await adjust.getByText('Floating', { exact: true }).click();
  const adjusted = await runner.waitForTrigger('board-edit', (t) => t.theme?.chat === 'float');
  expect(adjusted.theme).toEqual({ ...chosen.theme, accent: '#1d5a3b', chat: 'float' });
  await expect.poll(() => variable(page, '--board-bg')).toBe(COOKBOOK.light);
  await adjust.getByRole('button', { name: 'Undo the adjustments' }).click();
  await expect.poll(() => JSON.parse(runner.draft['theme.json'] ?? '{}')).toEqual(chosen.theme);

  // It is the board's look from now on, on a dark system in its dark colours.
  await page.reload();
  await expect.poll(() => variable(page, '--board-bg')).toBe(COOKBOOK.light);
  const again = await openSetting(page, 'Look');
  await again.getByText('Dark', { exact: true }).click();
  await expect.poll(() => variable(page, '--board-bg')).toBe(COOKBOOK.dark);
  await runner.waitForTrigger('board-edit', (t) => t.theme?.mode === 'dark');

  // Removing asks, and leaves everything when the answer is no.
  await again.getByRole('button', { name: 'Remove Old cookbook' }).click();
  const question = again.getByRole('group', { name: 'Remove Old cookbook' });
  await expect(question).toContainText('Your board then gets the look Calm. You can get yours back in the history.');
  await question.getByRole('button', { name: 'Keep it' }).click();
  await expect(question).toHaveCount(0);
  await again.getByRole('button', { name: 'Remove Kiosk' }).click();
  await expect(again.getByRole('group', { name: 'Remove Kiosk' })).toContainText('Remove “Kiosk”? You can get it back in the history.');
  await again.getByRole('button', { name: 'Remove Old cookbook' }).click();
  await question.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(names).toHaveText(['Kiosk']);
  await expect(again.getByRole('radio', { name: /^Calm:/ })).toBeChecked();
  await expect.poll(() => variable(page, '--board-bg')).not.toBe(COOKBOOK.dark);
  expect(Object.keys(runner.draft).filter((path) => path.startsWith('looks/'))).toEqual(['looks/kiosk.json']);
  expect(JSON.parse(runner.draft['theme.json']!)).toEqual({ ...themeBase('day'), mode: 'dark', background: { kind: 'none' } });

  // Without any, the section says how to get one.
  await again.getByRole('button', { name: 'Remove Kiosk' }).click();
  await again.getByRole('group', { name: 'Remove Kiosk' }).getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(again.getByRole('list', { name: 'Your looks' })).toHaveCount(0);
  await expect(again.getByRole('button', { name: 'Make a look with the builder' })).toBeVisible();
});

test('on a phone the looks of the person\'s own fit, in German too, and text on a gradient of Tilee\'s gets a plate over one', async ({ world, server }) => {
  const { page, runner } = await world.user('ownphone', { files: () => files({ look: 'cookbook', background: { kind: 'gradient', preset: 'ember' } }), viewport: { width: 360, height: 780 }, touch: true });
  await runner.connect();
  expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  await page.goto('/');
  await expect.poll(() => variable(page, '--board-bg')).toBe(COOKBOOK.light);
  const heading = page.locator('.board-bar .topbar-heading');
  await expect.poll(() => heading.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(255, 250, 240)');

  await page.goto('/settings/look');
  const looks = page.getByRole('list', { name: 'Deine Looks' });
  await expect(looks.locator('.style-name')).toHaveText(['Altes Kochbuch', 'Kiosk']);
  await expect(page.locator('details.look-adjust > summary')).toHaveText('„Altes Kochbuch“ anpassen');
  const remove = looks.getByRole('button', { name: 'Altes Kochbuch entfernen' });
  const { width, height } = await tapArea(remove);
  expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
  const builder = await tapArea(page.getByRole('button', { name: 'Look vom Builder machen lassen' }));
  expect(Math.min(builder.width, builder.height)).toBeGreaterThanOrEqual(44);
  await remove.tap();
  await expect(page.getByRole('group', { name: 'Altes Kochbuch entfernen' })).toContainText('Dein Board bekommt dann den Look Ruhig.');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

test('a visitor sees the look and is not told its name', async ({ world, server }) => {
  const { page, runner, handle } = await world.user('ownpage', { files: () => files({ look: 'cookbook', mode: 'light' }) });
  await runner.connect();
  expect(await apiCall(page, server, 'PUT', '/api/me/page', { enabled: true })).toBe(200);
  const visitor = await world.anonymous();
  const sent = visitor.waitForResponse((response) => response.url().includes(`/api/pages/${handle}`));
  await visitor.goto(`/${handle}`);
  expect(await (await sent).text()).not.toContain('cookbook');
  await expect.poll(() => variable(visitor, '--board-bg')).toBe(COOKBOOK.light);
});

test('an update gives every board the standard look once, and a press brings back the one it had', async ({ browser }, testInfo) => {
  const hub = await startRestartableHub({ WORKSPACE_MODE: 'byo' });
  const context = await browser.newContext({ baseURL: hub.url, viewport: { width: 1280, height: 900 } });
  try {
    await createAccount(hub, 'lea', 'Lea Example');
    await signIn(context, hub, 'lea');
    const theme = async () => ((await (await context.request.get('/api/board')).json()) as { theme: object }).theme;
    const had = { ...themeBase('leaf'), mode: 'dark', fontSize: 'large', accent: '#1d5a3b', background: { kind: 'gradient', preset: 'mist' } };
    expect((await context.request.put('/api/theme', { data: had, headers: { origin: hub.url } })).status()).toBe(202);
    expect(await theme()).toEqual(had);
    await hub.kill();
    // As the update from a version before the look leaves it.
    const db = new DatabaseSync(path.join(hub.dataDir, 'hub.sqlite'));
    db.exec('INSERT INTO looks_before (user_id) SELECT id FROM users');
    db.close();
    await hub.restart();
    await expect.poll(theme).toEqual({ ...DEFAULT_THEME, mode: 'dark', fontSize: 'large' });

    const page = await context.newPage();
    await page.goto('/settings/look');
    await expect(page.locator('html')).toHaveAttribute('data-style', 'tilee');
    const dialog = page.getByRole('dialog', { name: 'Look' });
    await expect(dialog.getByRole('radio', { name: /^Coloured tiles:/ })).toBeChecked();
    await dialog.getByRole('radiogroup', { name: 'Text size' }).locator('label', { has: page.getByRole('radio', { name: 'Medium' }) }).click();
    const back = dialog.getByRole('button', { name: 'Back to “Tear-off calendar”' });
    await back.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('back.png') });
    await back.click();
    await expect(back).toHaveCount(0);
    await expect(dialog.getByRole('radio', { name: /^Tear-off calendar:/ })).toBeChecked();
    await expect(page.locator('html')).toHaveAttribute('data-style', 'leaf');
    // The size of the text is no part of a look, and stays as it was set since.
    await expect.poll(theme).toEqual({ ...had, fontSize: 'medium' });
    await hub.kill();
    await hub.restart();
    expect(await theme()).toEqual({ ...had, fontSize: 'medium' });
  } finally {
    await context.close();
    await hub.stop();
  }
});
