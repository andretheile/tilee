// A tile's instructions for the assistant (its playbook, playbooks/<widget>.md) in the browser:
// under "Instructions from your builder" in the window with what the tile's assistant knows, opened from
// the tile's menu, for the tile that has them and for no other, the text exactly as written, the
// switch that turns them off and on again through the workspace, and the list of all of them in
// Settings. Once at phone width. A fake runner (support/fake-runner.ts) plays
// the workspace as the real runner switches them (crates/runner/src/board/changes/playbook.rs).
//
// With SHOTS_DIR set, the tests also leave pictures there.

import path from 'node:path';
import type { Page } from '@playwright/test';
import { boardFiles, expect, pinned, test } from '../support/server.ts';
import { openSetting, readHint, tileMenuEntry, workspaceOffline } from '../support/menu.ts';

const SHOTS = process.env.SHOTS_DIR;

const TEXT = [
  '# Reading log',
  '',
  'The tile shows the books read this year, one row per book.',
  '',
  '- `pages` is the number of pages, `finished` the day the book was finished.',
  '- Compare a month with the same month of last year, never with the month before.',
  '- Name a book by its title, as the tile shows it.',
  '',
].join('\n');

/** The board of boardFiles in the standard look, with instructions for the echo tile. */
const files = () => ({
  ...boardFiles(1),
  'theme.json': JSON.stringify({ version: 1, mode: 'light', style: 'calm' }),
  'playbooks/echo.md': TEXT,
});

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished)));
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}

test('a tile’s instructions for the assistant: the window with what its assistant knows shows them as written, the switch turns them off and on through the workspace, and Settings lists them', async ({ world }) => {
  const { runner, page } = await world.user('pb', { files });
  await page.goto('/');
  await runner.connect();
  await workspaceOffline(page, false);

  // A tile without instructions says so.
  await (await tileMenuEntry(page.locator(pinned('version')), 'What “Version” knows')).click();
  const none = page.getByRole('dialog', { name: 'What “Version” knows' });
  await expect(none.getByTestId('knows-instructions')).toContainText('None. Your builder writes them when a tile needs them.');
  await expect(none.getByTestId('playbook')).toHaveCount(0);
  await none.getByRole('button', { name: 'Close' }).click();
  const entry = await tileMenuEntry(page.locator(pinned('echo')), 'What “Echo” knows');
  await expect(entry).toBeVisible();
  await shot(page, 'playbooks-menu-light');
  await entry.click();

  const dialog = page.getByRole('dialog', { name: 'What “Echo” knows' });
  await expect(dialog.getByTestId('knows-instructions').getByRole('heading', { name: 'Instructions from your builder' })).toBeVisible();
  // Exactly as written: the Markdown is not drawn.
  expect(await dialog.getByTestId('playbook-text').textContent()).toBe(TEXT);
  const toggle = dialog.getByRole('switch', { name: 'The assistant follows the instructions for “Echo”' });
  await expect(toggle).toBeChecked();
  await expect(dialog.locator('.page-switch-name')).toHaveText('Followed');
  await shot(page, 'playbooks-text-light');

  // Off: the workspace takes them out in a commit of its own, and the text stays to read.
  await toggle.click();
  await expect(dialog.getByTestId('playbook')).toHaveAttribute('data-pending', 'false');
  await expect(dialog.getByTestId('playbook')).toHaveAttribute('data-state', 'off');
  await expect(toggle).not.toBeChecked();
  await expect(dialog.locator('.page-switch-name')).toHaveText('Off');
  expect(await readHint(dialog, 'Off')).toMatch(/^Off since .+\. Your assistant does not read them; the text stays here, so you can switch them on again\.$/);
  expect(await dialog.getByTestId('playbook-text').textContent()).toBe(TEXT);
  expect(runner.received.filter((t) => t.type === 'playbook-set')).toEqual([{ id: expect.any(String), type: 'playbook-set', widget: 'echo', on: false }]);
  expect(runner.head!.message).toBe("Switch off the assistant's instructions for widgets/echo/");
  expect(runner.head!.files['playbooks/echo.md']).toBeUndefined();

  // On again: the text shown goes back, by its SHA-256.
  await toggle.click();
  await expect(dialog.getByTestId('playbook')).toHaveAttribute('data-state', 'on');
  await expect(dialog.getByTestId('playbook')).toHaveAttribute('data-pending', 'false');
  await expect(toggle).toBeChecked();
  const on = runner.received.filter((t) => t.type === 'playbook-set').at(-1)!;
  expect(on).toMatchObject({ widget: 'echo', on: true, text: TEXT, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
  expect(runner.head!.message).toBe("Switch on the assistant's instructions for widgets/echo/");
  expect(runner.head!.files['playbooks/echo.md']).toBe(TEXT);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();

  // Settings, under the assistant: every tile's, with its state and the same switch.
  const settings = await openSetting(page, 'Instructions for the assistant');
  await expect(settings).toHaveAccessibleName('Instructions for the assistant');
  const rows = settings.locator('.playbook-row');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAttribute('data-widget', 'echo');
  await expect(rows.first().locator('.secret-name')).toHaveText('Echo');
  // The switch says its state; no word beside it says it again.
  await expect(rows.first().locator('.secret-meta')).toHaveCount(0);
  await expect(rows.first()).toHaveAttribute('data-state', 'on');
  await shot(page, 'playbooks-settings-light');
  await rows.first().getByRole('switch', { name: 'The assistant follows the instructions for “Echo”' }).click();
  await expect(rows.first()).toHaveAttribute('data-state', 'off');
  await rows.first().getByRole('button', { name: 'Read the instructions for “Echo”' }).click();
  const read = page.getByTestId('playbook-dialog');
  await expect(read).toHaveAccessibleName('Instructions for the assistant');
  expect(await readHint(read, 'Instructions for the assistant')).toBe('What your assistant follows when it works with “Echo”. Your builder writes them with the tile.');
  expect(await read.getByTestId('playbook-text').textContent()).toBe(TEXT);
});

test('at phone width: the menu entry, the text and the Settings list', async ({ world }) => {
  const { runner, page } = await world.user('pb-phone', { files, viewport: { width: 390, height: 844 } });
  await page.goto('/');
  await runner.connect();
  await workspaceOffline(page, false);

  const entry = await tileMenuEntry(page.locator(pinned('echo')), 'What “Echo” knows');
  await expect(entry).toBeVisible();
  await shot(page, 'playbooks-menu-390');
  await entry.click();
  const dialog = page.getByRole('dialog', { name: 'What “Echo” knows' });
  expect(await dialog.getByTestId('playbook-text').textContent()).toBe(TEXT);
  // Long lines wrap: nothing to scroll sideways.
  const text = dialog.getByTestId('playbook-text');
  expect(await text.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await shot(page, 'playbooks-text-390');
  await dialog.getByRole('button', { name: 'Close' }).click();

  const settings = await openSetting(page, 'Instructions for the assistant');
  await expect(settings.locator('.playbook-row')).toHaveCount(1);
  await shot(page, 'playbooks-settings-390');
});
