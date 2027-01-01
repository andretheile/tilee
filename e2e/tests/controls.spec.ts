// The shape of the page's controls (DESIGN.md): every button of a look has the same corners, one of a few pages or choices
// stands on a slab, and a dialog's foot ends on the right with what closes it, also when that is alone.

import type { Locator, Page } from '@playwright/test';
import { boardFiles, expect, test } from '../support/server.ts';
import { openSetting, tileMenuEntry } from '../support/menu.ts';
import { DEFAULT_THEME, themeBase } from '../../shell/src/shared/theme.ts';

/** The corner of each of these, as a share of its height: 0.5 and more is a pill. */
const roundness = (parts: Locator) =>
  parts.evaluateAll((elements) =>
    elements.filter((el) => el.getClientRects().length > 0).map((el) => {
      const corner = parseFloat(getComputedStyle(el).borderTopLeftRadius);
      return { what: el.textContent?.trim(), corner, share: corner / el.getBoundingClientRect().height };
    }),
  );

async function pills(page: Page, parts: string): Promise<void> {
  const found = await roundness(page.locator(parts));
  expect(found.length).toBeGreaterThan(0);
  expect(found.filter((one) => one.share < 0.5)).toEqual([]);
}

test('buttons have the corners of the tiles in the standard look, as on the sign-in page, and are pills in Calm; the pages of the lists stand on a slab', async ({ world }) => {
  const visitor = await world.anonymous();
  await visitor.goto('/');
  await expect(visitor.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(visitor.locator('html')).toHaveAttribute('data-style', DEFAULT_THEME.style);
  const standard = await roundness(visitor.locator('.button'));
  const tiles = await visitor.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--board-radius')));
  expect(new Set(standard.map((one) => one.corner))).toEqual(new Set([tiles]));

  const { page, runner } = await world.user('shapes', { viewport: { width: 1280, height: 900 } });
  await runner.commit('In Calm', { ...boardFiles(1), 'theme.json': JSON.stringify(themeBase('day')) });
  await page.goto('/gallery');
  await expect(page.locator('article.gallery-card').first()).toBeVisible();
  await pills(page, '.button, .back-link');
  await page.goto('/lists');
  await expect(page.locator('.tabs')).toBeVisible();
  await pills(page, '.button, .back-link');
  const tabs = await roundness(page.locator('.tab'));
  expect(tabs.length).toBeGreaterThan(1);
  expect(tabs.filter((tab) => tab.share >= 0.5)).toEqual([]);
});

test('the settings and the share dialog save at once: neither has a Done, and the × closes them', async ({ world }) => {
  const { page } = await world.user('done', { viewport: { width: 1280, height: 900 } });
  await page.goto('/');
  const open = page.locator('dialog[open]');
  await openSetting(page, 'Look');
  await expect(open.getByRole('button', { name: 'Done' })).toHaveCount(0);
  await expect(open.locator('.dialog-foot')).toBeHidden();
  await open.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(open).toHaveCount(0);
  await (await tileMenuEntry(page.locator('[data-zone="pinned"][data-widget="echo"]'), 'Share')).click();
  await expect(open).toHaveAccessibleName('Share “Echo”');
  await expect(open.getByRole('button', { name: 'Done' })).toHaveCount(0);
  await open.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(open).toHaveCount(0);
});
