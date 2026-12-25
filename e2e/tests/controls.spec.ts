// The shape of the page's controls (DESIGN.md): every button is a pill, one of a few pages or choices
// stands on a slab, and a dialog's foot ends on the right with what closes it, also when that is alone.

import type { Locator, Page } from '@playwright/test';
import { boardFiles, expect, test } from '../support/server.ts';
import { openSetting, tileMenuEntry } from '../support/menu.ts';

/** The corner of each of these, as a share of its height: 0.5 and more is a pill. */
const roundness = (parts: Locator) =>
  parts.evaluateAll((elements) =>
    elements.filter((el) => el.getClientRects().length > 0).map((el) => {
      const corner = parseFloat(getComputedStyle(el).borderTopLeftRadius);
      return { what: el.textContent?.trim(), share: corner / el.getBoundingClientRect().height };
    }),
  );

async function pills(page: Page, parts: string): Promise<void> {
  const found = await roundness(page.locator(parts));
  expect(found.length).toBeGreaterThan(0);
  expect(found.filter((one) => one.share < 0.5)).toEqual([]);
}

test('buttons are pills on the sign-in page, in the gallery and among the lists, whose pages stand on a slab', async ({ world }) => {
  const visitor = await world.anonymous();
  await visitor.goto('/');
  await expect(visitor.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await pills(visitor, '.button');

  // The standard's look: a board that names an earlier style keeps that style's own corners.
  const { page, runner } = await world.user('shapes', { viewport: { width: 1280, height: 900 } });
  await runner.commit('Without a look', { ...boardFiles(1), 'theme.json': JSON.stringify({ version: 1 }) });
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
