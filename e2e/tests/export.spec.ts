// Taking one's tiles along in the browser: the first part of the settings'
// Account tab, above the deletion of the account, which points to it; its button, the state while the
// file is made, the download itself opened and compared file by file
// (the fake runner gives the workspace's files, a script with its mode, a secret's file left out),
// a workspace that is not connected, and one that cannot give its files, where the page offers
// what the server holds; in both languages, light and dark, at a phone's width. What the archive may
// hold, the bounds and the refusals are hub/test/export.test.ts's.
//
// With SHOTS_DIR set, the tests also leave screenshots there.

import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { readZip } from '../../hub/test/read-zip.ts';
import type { Files } from '../support/fake-runner.ts';
import { readHint } from '../support/menu.ts';
import { apiCall, boardFiles, expect, test } from '../support/server.ts';
import { G } from '../support/german.ts';

const SHOTS = process.env.SHOTS_DIR;

/** A made-up key of a tile's script, as the workspace keeps it. */
const KEY = 'made-up-export-key-1f7a93c2';

async function shot(page: Page, name: string, target?: Locator | Page) {
  if (!SHOTS) return;
  await (target ?? page).screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}

/** The whole Account tab in one picture: for the picture only, the dialog as tall as what it holds. */
async function shotWhole(page: Page, name: string) {
  if (!SHOTS) return;
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: 2000 });
  const tall = await page.addStyleTag({
    content: '.settings-dialog, .settings-shell { height: auto !important; max-height: none !important; } .settings-content { overflow: visible !important; }',
  });
  await page.getByRole('dialog').screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
  await tall.evaluate((element) => element.parentNode?.removeChild(element));
  await page.setViewportSize(size);
}

/** The test board, with what only a workspace has: a script, a helper, a name with a dot, a file with a key, a note of the assistant. */
const FILES = (): Files => ({
  ...boardFiles(1),
  'widgets/version/refresh.mjs': '#!/usr/bin/env node\nconsole.log(1)\n',
  'widgets/version/lib/helper.mjs': 'export const helper = 1;\n',
  'widgets/echo/.env': `KEY=${KEY}\n`,
  'widgets/weather/config.txt': `key=${KEY}\n`,
  'notes/assistant.md': 'what the assistant noted\n',
});

/** Waits for the download that `click` starts, and opens it. */
async function opened(download: Promise<import('@playwright/test').Download>) {
  const saved = await download;
  const file = await saved.path();
  return { name: saved.suggestedFilename(), entries: readZip(new Uint8Array(fs.readFileSync(file))) };
}

const contents = (entries: ReturnType<typeof readZip>) => Buffer.concat(entries.map((e) => Buffer.from(e.bytes))).toString('utf8');

test('Download my tiles: one zip of the workspace’s files, made while the page says so, without a secret; a workspace not connected is said', async ({ world, server }) => {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const { handle, runner, page } = await world.user('ex', {
    files: FILES,
    viewport: { width: 1280, height: 900 },
    onExport: async (id, fake) => {
      await held;
      await fake.answerExport(id);
    },
  });
  runner.secrets.set('WEATHER_KEY', { value: KEY, updatedAt: new Date().toISOString() });
  await runner.connect();
  expect((await page.request.put('/api/data/weather', { headers: { origin: server.url, 'content-type': 'application/json' }, data: JSON.stringify({ temp: 21 }) })).status()).toBe(200);

  // `/settings/account` opens the entry whose first part is the download; the deletion is below it.
  await page.goto('/settings/account');
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('nav.settings-nav').getByRole('link', { name: 'Download and delete' })).toHaveAttribute('aria-current', 'page');
  await expect(dialog.locator('nav.settings-nav').getByRole('link', { name: 'Download', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('heading', { name: 'Download your tiles' })).toBeVisible();
  expect(await readHint(dialog, 'Download your tiles')).toBe('One zip file with each of your tiles, all its files and its data, and your board’s layout and look; no secret, no sign-in, no history, and nothing that others share with you.');
  const part = dialog.getByTestId('export-settings');
  const deletion = dialog.getByTestId('delete-account');
  await expect(deletion.getByRole('heading', { name: 'Delete your account' })).toBeAttached();
  expect((await part.boundingBox())!.y).toBeLessThan((await deletion.boundingBox())!.y);
  // Before an account is deleted, "What goes" points to it: the link moves to the part above and its button.
  await deletion.getByRole('button', { name: 'Delete account' }).click();
  const first = deletion.getByTestId('download-first');
  await expect(first).toHaveText('You can download your tiles first.');
  await first.getByRole('link', { name: 'download your tiles' }).click();
  await expect(dialog.getByRole('button', { name: 'Download my tiles' })).toBeFocused();
  await expect(dialog.locator('nav.settings-nav').getByRole('link', { name: 'Download and delete' })).toHaveAttribute('aria-current', 'page');
  await shotWhole(page, 'account-tab-light');
  await shot(page, 'export-settings-light', dialog);
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, 'export-settings-dark', dialog);
  await page.emulateMedia({ colorScheme: 'light' });

  // While the workspace gathers the files, the button says so and cannot be pressed again.
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download my tiles' }).click();
  await expect(dialog.getByRole('button', { name: 'Making the file…' })).toBeDisabled();
  await expect(dialog.getByText('Your workspace gathers the files. This can take up to a minute.')).toBeVisible();
  await shot(page, 'export-making', dialog);
  release();
  const { name, entries } = await opened(download);
  expect(name).toMatch(new RegExp(`^${handle}-tiles-\\d{4}-\\d{2}-\\d{2}\\.zip$`));
  const top = name.replace(/\.zip$/, '');
  await expect(dialog.getByText('Downloaded. 1 file was left out; README.txt in the file says which and why.')).toBeVisible();

  // File by file: the workspace's newest commit within the tiles' folders, and each tile's data.
  const files = FILES();
  const expected = Object.keys(files)
    .filter((p) => p === 'board.json' || p === 'theme.json' || p.startsWith('widgets/'))
    .filter((p) => !p.split('/').some((part) => part.startsWith('.')) && !files[p]!.includes(KEY));
  const byPath = new Map(entries.map((e) => [e.path.slice(top.length + 1), e]));
  expect(entries.every((e) => e.path.startsWith(`${top}/`))).toBe(true);
  expect([...byPath.keys()].sort()).toEqual([...expected, 'README.txt', 'data/weather.json'].sort());
  for (const p of expected) expect(Buffer.from(byPath.get(p)!.bytes).toString('utf8'), p).toBe(files[p]);
  expect(byPath.get('widgets/version/refresh.mjs')!.mode).toBe(0o100755);
  expect(byPath.get('widgets/version/index.html')!.mode).toBe(0o100644);
  expect(JSON.parse(Buffer.from(byPath.get('data/weather.json')!.bytes).toString('utf8'))).toEqual({ temp: 21 });
  // Looked for by content: no key, nothing of the assistant's notes; the file with the key is named.
  const all = contents(entries);
  expect(all).not.toContain(KEY);
  expect(all).not.toContain('what the assistant noted');
  const readme = Buffer.from(byPath.get('README.txt')!.bytes).toString('utf8');
  expect(readme).toContain('widgets/weather/config.txt: it holds the value of a secret');
  expect(readme).toContain('Die Kacheln von @');

  // The workspace goes away: the page says why, and offers what the server holds.
  await runner.disconnect();
  await expect.poll(async () => (await (await page.request.get('/api/board')).json()).workspace?.online).toBe(false);
  await dialog.getByRole('button', { name: 'Download my tiles' }).click();
  await expect(part.getByRole('alert')).toContainText('Your workspace is not connected, so it cannot gather its files now.');
  await expect(dialog.getByRole('button', { name: 'Download what the server holds' })).toBeVisible();
  await shot(page, 'export-offline', dialog);
});

test('a workspace that cannot give its files: the page says why and gives what the server holds; in German, dark, at a phone’s width', async ({ world, server }) => {
  // A runner that cannot read its files says so instead of giving them.
  const { handle, runner, page } = await world.user('ey', {
    files: FILES,
    viewport: { width: 390, height: 844 },
    touch: true,
    onExport: async (id, fake) => void (await fake.answerExport(id, { error: 'git cat-file failed (exit 128)' })),
  });
  await runner.connect();
  expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  await page.goto('/settings/account');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toHaveAccessibleName(G('Download and delete'));
  await expect(dialog.getByRole('heading', { name: G('Download your tiles') })).toBeVisible();
  // Both parts at a phone's width: nothing of either runs out of the screen.
  const deletion = dialog.getByTestId('delete-account');
  const fits = async (shown: Locator) => {
    await shown.scrollIntoViewIfNeeded();
    const box = (await shown.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  };
  await fits(dialog.getByRole('button', { name: G('Download my tiles') }));
  await fits(deletion.getByRole('button', { name: G('Delete account') }));
  await deletion.getByRole('button', { name: G('Delete account') }).click();
  await expect(deletion.getByTestId('download-first')).toHaveText(`${G('You can {download} first.', { download: G('download your tiles') })}`);
  await fits(deletion.getByTestId('download-first'));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await shotWhole(page, 'account-tab-phone-light-de');
  await page.emulateMedia({ colorScheme: 'dark' });
  const button = dialog.getByRole('button', { name: G('Download my tiles') });
  await button.click();
  await expect(dialog.getByTestId('export-settings').getByRole('alert')).toContainText(G('Your workspace could not give its files.'));
  const instead = dialog.getByRole('button', { name: G('Download what the server holds') });
  await expect(instead).toBeVisible();
  await expect(dialog.getByText(G('That has each tile’s page and widget.json, your layout and look, and the data, but not the scripts and other files that only your workspace has.'))).toBeVisible();
  // At a phone's width, nothing runs out of the screen.
  for (const shown of [button, instead]) {
    const box = (await shown.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await shot(page, 'export-failed-phone-dark-de', page);

  const download = page.waitForEvent('download');
  await instead.click();
  const { name, entries } = await opened(download);
  expect(name).toMatch(new RegExp(`^${handle}-tiles-\\d{4}-\\d{2}-\\d{2}\\.zip$`));
  await expect(dialog.getByText(G('Downloaded what the server holds, without the scripts and other files that only your workspace has.'))).toBeVisible();
  const top = name.replace(/\.zip$/, '');
  const shown = entries.map((e) => e.path.slice(top.length + 1));
  // What the hub holds: each tile's page and manifest, the board and its look; no script, nothing else.
  expect(shown).toContain('widgets/version/index.html');
  expect(shown).toContain('board.json');
  expect(shown).not.toContain('widgets/version/refresh.mjs');
  expect(shown.filter((p) => p.startsWith('widgets/')).every((p) => /\/(index\.html|widget\.json)$/.test(p))).toBe(true);
  const readme = Buffer.from(entries.find((e) => e.path === `${top}/README.txt`)!.bytes).toString('utf8');
  expect(readme).toContain('Made from what the server holds, because your workspace could not be reached');
  expect(readme).toContain('Aus dem gemacht, was der Server hat');
  expect(contents(entries)).not.toContain(KEY);
});
