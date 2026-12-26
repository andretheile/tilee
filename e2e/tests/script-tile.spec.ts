// The tile of a script the person wrote themselves (a widget.json of kind "script"), in the browser, for
// an account without an AI: it is written from its card in the gallery, its tile shows what the runs
// print, as text and nothing else, and it is changed in the same form; what somebody wrote is never lost
// by a press beside the window, nor by a change made meanwhile in the workspace; it is for its owner
// alone. In German and on a phone too.
//
// With SHOTS_DIR set, the tests also leave pictures there.

import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { TileScript } from '../../shell/src/rules/tile-script.ts';
import type { FakeRunner } from '../support/fake-runner.ts';
import { tileMenu, tileMenuEntry, workspaceOffline } from '../support/menu.ts';
import { fitsWidth } from '../support/page.ts';
import { boardFiles, expect, test, type World } from '../support/server.ts';
import { breakableStreams } from '../support/stream.ts';
import { scriptFiles } from '../support/tiles.ts';

const SHOTS = process.env.SHOTS_DIR;
const shot = async (page: Page, name: string) => void (SHOTS && (await page.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' })));

const DISK: TileScript = { title: 'Disk', language: 'shell', code: 'df -h /\n', every: '1h', whileAsleep: false, secrets: [] };

/** A board on which the tile Disk stands already. */
function withDisk(): Record<string, string> {
  const all = boardFiles(1) as Record<string, string>;
  const own = Object.fromEntries(scriptFiles(DISK).map((f) => [`widgets/disk/${f.path}`, f.content]));
  return { ...all, ...own, 'board.json': JSON.stringify({ ...(JSON.parse(all['board.json']!) as object), pinned: [{ widget: 'disk', x: 0, y: 0, w: 4, h: 3 }] }) };
}

const tile = (page: Page, name = 'disk'): Locator => page.locator(`.zone-pinned .tile[data-widget="${name}"]`);
const output = (page: Page, name = 'disk'): Locator => tile(page, name).getByTestId('script-output');
const form = (page: Page): Locator => page.getByTestId('script-dialog');
const code = (page: Page): Locator => form(page).locator('[name="code"]');

/** The runner reports a run of the tile. */
function ran(runner: FakeRunner, name: string, run: { ok: boolean; output?: string; message?: string; missingSecrets?: string[] }): Promise<void> {
  const now = new Date().toISOString();
  return runner.uploadRefreshStatus({ [name]: { message: '', lastRun: now, lastSuccess: run.ok ? now : null, nextRun: new Date(Date.now() + 3_600_000).toISOString(), ...run } });
}

async function board(world: World, handle: string, { width = 1440, language, files = withDisk }: { width?: number; language?: 'de'; files?: () => Record<string, string> } = {}) {
  const { runner, page } = await world.user(handle, { files, viewport: { width, height: width < 720 ? 844 : 900 }, touch: width < 720 });
  await runner.connect();
  await page.goto('/');
  if (language) {
    expect((await page.request.put('/api/me', { headers: { origin: new URL(page.url()).origin, 'content-type': 'application/json' }, data: { language } })).status()).toBe(200);
    await page.goto('/');
  }
  await workspaceOffline(page, false);
  return { runner, page };
}

test('without an AI a person writes a script in the gallery, and its tile shows what it prints', async ({ world }) => {
  const { runner, page } = await board(world, 'script-new', { files: () => boardFiles(1) as Record<string, string> });
  await page.goto('/gallery');
  await page.getByRole('searchbox').first().fill('python');
  const card = page.getByTestId('script-card');
  await expect(card.getByRole('heading', { name: 'A script of your own' })).toBeVisible();
  await shot(page, 'script-card-1440');
  await card.getByRole('button', { name: 'Write a script' }).click();
  await form(page).getByLabel('Title').fill('Free space');
  await form(page).locator('[name="every"]').selectOption({ label: 'Every 15 minutes' });
  await code(page).fill('import os\nprint(os.environ["DISK_TOKEN"])');
  await form(page).getByLabel('Also while nobody looks at the board').check();
  // A name that cannot be a secret's is said before anything is sent.
  await form(page).getByLabel('Keys it gets').fill('disk-token');
  await form(page).getByRole('button', { name: 'Add to my board' }).click();
  await expect(form(page).getByRole('alert')).toContainText('disk-token: The name of a key is');
  expect(runner.received.filter((trigger) => trigger.type === 'script-write')).toHaveLength(0);
  await form(page).getByLabel('Keys it gets').fill('DISK_TOKEN');
  await shot(page, 'script-form-1440');
  await form(page).getByRole('button', { name: 'Add to my board' }).click();
  await expect(form(page)).toHaveCount(0);
  await expect(card).toContainText('Added.');

  expect(JSON.parse(runner.draft['widgets/free-space/widget.json']!)).toMatchObject({ kind: 'script', title: 'Free space', refresh: { command: './refresh.py', every: '15m', whileAsleep: true, secrets: ['DISK_TOKEN'] } });
  expect(runner.draft['widgets/free-space/refresh.py']).toBe('#!/usr/bin/env python3\nimport os\nprint(os.environ["DISK_TOKEN"])\n');

  await card.getByRole('link', { name: 'Open my board' }).click();
  await expect(output(page, 'free-space')).toHaveText('It has not run yet. What it prints shows here.');
  // Text, whatever it looks like.
  await ran(runner, 'free-space', { ok: true, output: '61 % used\n<img src=x onerror="document.title=1"> <b>bold</b>' });
  await expect(output(page, 'free-space').locator('pre')).toHaveText('61 % used\n<img src=x onerror="document.title=1"> <b>bold</b>');
  await expect(output(page, 'free-space').locator('img, b')).toHaveCount(0);
  await shot(page, 'script-tile-1440');
  await ran(runner, 'free-space', { ok: true, output: '' });
  await expect(output(page, 'free-space')).toHaveText('It ran and printed nothing.');
  await ran(runner, 'free-space', { ok: false, output: 'Looking…', message: 'KeyError: DISK_TOKEN', missingSecrets: ['DISK_TOKEN'] });
  await expect(output(page, 'free-space').locator('pre')).toHaveText(['Looking…', 'KeyError: DISK_TOKEN']);
  await expect(tile(page, 'free-space').getByRole('note')).toContainText('needs a key');
});

test('it is changed in the same form, and only while it is the one the person saw', async ({ world }) => {
  const { runner, page } = await board(world, 'script-change');
  await (await tileMenuEntry(tile(page), 'Change the script…')).click();
  await expect(form(page).getByRole('heading')).toHaveText('Script of “Disk”');
  await expect(code(page)).toHaveValue('df -h /\n');
  await expect(form(page).getByLabel('Written in')).toHaveValue('shell');
  await code(page).fill('df -h /home');
  await form(page).getByRole('button', { name: 'Save' }).click();
  await expect(form(page)).toHaveCount(0);
  expect(runner.draft['widgets/disk/refresh.sh']).toBe('#!/usr/bin/env bash\ndf -h /home\n');

  // The script changes in the workspace while the form is open: neither one is lost.
  await (await tileMenuEntry(tile(page), 'Change the script…')).click();
  await expect(code(page)).toHaveValue('df -h /home\n');
  runner.draft = { ...runner.draft, 'widgets/disk/refresh.sh': '#!/usr/bin/env bash\ndf -h /srv\n' };
  await code(page).fill('df -h /tmp');
  await form(page).getByRole('button', { name: 'Save' }).click();
  await expect(form(page).getByRole('alert')).toContainText('The script changed since you opened it, so yours was not saved.');
  await expect(code(page)).toHaveValue('df -h /tmp');
  expect(runner.draft['widgets/disk/refresh.sh']).toContain('/srv');

  // Escape asks before it throws away what was written.
  await page.keyboard.press('Escape');
  await expect(form(page).getByText('What you wrote is not saved.')).toBeVisible();
  await form(page).getByRole('button', { name: 'Go on writing' }).click();
  await expect(code(page)).toHaveValue('df -h /tmp');
  await page.keyboard.press('Escape');
  await form(page).getByRole('button', { name: 'Discard' }).click();
  await expect(form(page)).toHaveCount(0);

  // One that somebody gave another form in the workspace is not shown wrongly.
  runner.draft = { ...runner.draft, 'widgets/disk/widget.json': runner.draft['widgets/disk/widget.json']!.replace('./refresh.sh', './run-all.sh') };
  await (await tileMenuEntry(tile(page), 'Change the script…')).click();
  await expect(form(page).getByRole('alert')).toContainText('into a form that this page cannot show');
  await expect(code(page)).toHaveCount(0);
});

test('a form opened before the page knows that the workspace is away shows the script once it is back', async ({ world }) => {
  const { runner, page } = await board(world, 'script-away');
  const streams = await breakableStreams(page.context());
  await page.reload();
  await workspaceOffline(page, false);
  await streams.cut();
  await runner.disconnect();
  await (await tileMenuEntry(tile(page), 'Change the script…')).click();
  await expect(form(page).getByRole('alert')).toBeVisible();
  await streams.mend();
  await runner.connect();
  await expect(code(page)).toHaveValue('df -h /\n');
  await expect(form(page).getByRole('alert')).toHaveCount(0);
});

test('it is for its owner alone: no way out of the board, and not on a wall', async ({ world }) => {
  const { runner, page } = await board(world, 'script-own');
  await ran(runner, 'disk', { ok: true, output: 'only mine' });
  await expect(output(page)).toHaveText('only mine');
  const menu = await tileMenu(tile(page));
  for (const entry of ['Share', 'Ask the others', 'phone', 'Change this tile']) await expect(menu.getByRole('menuitem', { name: new RegExp(entry, 'i') }), entry).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Run the refresh script now' })).toBeEnabled();
  await page.goto('/?wall=1');
  await expect(page.locator('body')).not.toContainText('only mine');
  await expect(tile(page)).toHaveCount(0);
});

test('on a phone, in German', async ({ world }) => {
  const { runner, page } = await board(world, 'script-phone', { width: 390, language: 'de' });
  await ran(runner, 'disk', { ok: true, output: `/dev/sda1   100G   61G   39G   61 %   /\n${'x'.repeat(200)}` });
  await expect(output(page)).toContainText('61 %');
  await fitsWidth(page);
  // As high as its three rows on a wide screen, less its bar, and not only as high as its text.
  expect(Math.round((await tile(page).locator('.tile-body').boundingBox())!.height)).toBe(3 * 88 + 2 * 16 - 46);
  await shot(page, 'script-tile-390-de');
  await (await tileMenuEntry(tile(page), 'Skript ändern …')).click();
  await expect(form(page).getByRole('heading')).toHaveText('Skript von „Disk“');
  await expect(form(page).locator('option:checked')).toHaveText(['Shell (Bash)', 'Jede Stunde']);
  await fitsWidth(page);
  await shot(page, 'script-form-390-de');
});
