// A job that asks the person one thing when it is started (`ask` in widget.json): the question shows
// beside every "Start", a choice as a group to pick from and a day as the browser's date field, with
// the default picked; the answer goes with the start, the tile shows it while the job runs, and
// "Start again" in the notices starts with the same answer. The tile's Start, a set-up step, the
// builder's request with the answer it proposed (picked, and changed by the person), the keyboard,
// German and the phone.
//
// With SHOTS_DIR set, the tests also leave screenshots there (light and dark).

import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { FakeRunner, Trigger } from '../support/fake-runner.ts';
import { apiCall, boardFiles, claudeReady, expect, pinned, test, type UserOptions, type World } from '../support/server.ts';
import { G } from '../support/german.ts';
import { noticeOf, openNotices, tileMenuEntry } from '../support/menu.ts';

const SHOTS = process.env.SHOTS_DIR;

async function inBoth(page: Page, name: string, target: Locator) {
  if (!SHOTS) return;
  await target.screenshot({ path: path.join(SHOTS, `${name}-light.png`), animations: 'disabled' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await target.screenshot({ path: path.join(SHOTS, `${name}-dark.png`), animations: 'disabled' });
  await page.emulateMedia({ colorScheme: 'light' });
}

const HOW_FAR = {
  label: 'How far back',
  type: 'choice',
  default: '730',
  choices: [
    { value: '365', label: 'The last year' },
    { value: '730', label: 'The last two years' },
    { value: '1825', label: 'The last five years' },
  ],
};

const MANIFEST = {
  version: 1,
  title: 'Example Sync',
  size: { w: 6, h: 5 },
  jobs: {
    import: { command: './job.py import', title: 'Import your history', limit: '6h', ask: HOW_FAR },
    since: { command: './job.py since', title: 'Import from a day', limit: '2h', ask: { label: 'From which day', type: 'date', min: '2010-01-01', max: 'today' } },
  },
};

const PAGE_HTML = '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><p id="page">Your runs</p></body></html>';

function files(manifest: Record<string, unknown> = MANIFEST) {
  return {
    ...boardFiles(1),
    'board.json': JSON.stringify({ version: 1, title: 'Running', pinned: [{ widget: 'sync', x: 0, y: 0, w: 6, h: 5 }, { widget: 'echo', x: 6, y: 0, w: 4, h: 2 }] }),
    'widgets/sync/index.html': PAGE_HTML,
    'widgets/sync/widget.json': JSON.stringify(manifest),
  };
}

async function ready(world: World, prefix: string, options: UserOptions = {}) {
  return claudeReady(world, prefix, { files: () => files(), ...options });
}

const tile = (page: Page) => page.locator(pinned('sync'));
const starts = (runner: FakeRunner) => runner.received.filter((t: Trigger) => t.type === 'job-start');

/** The tile's list of jobs, from its menu's entry `entry`; `name` is the list's. */
async function openJobs(page: Page, name = 'Jobs of Example Sync', entry = 'Jobs') {
  await (await tileMenuEntry(tile(page), entry)).click();
  return page.getByRole('dialog', { name });
}

test('the tile\'s Start: a choice with its default picked, then another; the strip shows what was chosen while it runs; "Start again" in the notices starts with the same answer', async ({ world }) => {
  const { page, runner } = await ready(world, 'ach');
  const list = await openJobs(page);
  const item = list.locator('[data-job="import"]');
  const group = item.getByRole('group', { name: 'How far back' });
  await expect(group.getByRole('radio')).toHaveCount(3);
  await expect(group.getByRole('radio', { name: 'The last two years' })).toBeChecked();
  await inBoth(page, 'job-ask-choice', list);
  await group.getByText('The last five years').click();
  await expect(group.getByRole('radio', { name: 'The last five years' })).toBeChecked();
  await item.getByRole('button', { name: 'Start' }).click();
  const started = await runner.waitForTrigger('job-start');
  expect(started).toMatchObject({ widget: 'sync', job: 'import', input: '1825' });
  expect(await runner.jobEvent(started.id, { progress: 0.3, note: '2023' })).toBe(200);
  const strip = tile(page).getByTestId('tile-job');
  await expect(strip.locator('.tile-job-title')).toHaveText('Import your history (The last five years)');
  await inBoth(page, 'job-ask-running', tile(page));
  expect(await runner.jobEvent(started.id, { done: true, ok: false, message: 'The service did not answer.' })).toBe(200);
  await expect(strip).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('notices-button')).toHaveAttribute('data-dot', 'problem', { timeout: 10_000 });
  const failed = noticeOf(await openNotices(page), 'job-failed');
  await expect(failed.locator('.notice-title')).toHaveText('Import your history failed');
  await expect(failed.locator('.notice-sentence')).toHaveText('The service did not answer.');
  // "Start again" there starts it with the answer of the run before.
  await failed.getByRole('button', { name: 'Start again' }).click();
  const second = await runner.waitForTrigger('job-start', (t) => t.id !== started.id);
  expect(second).toMatchObject({ job: 'import', input: '1825' });
  expect(await runner.jobEvent(second.id, { done: true, ok: false, message: 'The service did not answer.' })).toBe(200);
  // Another answer is the list's: it asks again, with the answer of the run before picked.
  await page.keyboard.press('Escape');
  const again = (await openJobs(page)).locator('[data-job="import"]');
  await expect(again.getByRole('radio', { name: 'The last five years' })).toBeChecked();
  await again.getByText('The last year', { exact: true }).click();
  await again.getByRole('button', { name: 'Start again' }).click();
  const third = await runner.waitForTrigger('job-start', (t) => t.id !== started.id && t.id !== second.id);
  expect(third).toMatchObject({ job: 'import', input: '365' });
  expect(starts(runner)).toHaveLength(3);
});

test('the tile\'s Start: a day in the browser\'s date field, within its span; the strip shows the day in the person\'s format', async ({ world }) => {
  const { page, runner } = await ready(world, 'adt');
  const list = await openJobs(page);
  const item = list.locator('[data-job="since"]');
  const field = item.getByLabel('From which day');
  await expect(field).toHaveAttribute('type', 'date');
  await expect(field).toHaveAttribute('min', '2010-01-01');
  await expect(field).toHaveAttribute('max', /^\d{4}-\d\d-\d\d$/);
  // No default: nothing starts until a day is picked.
  await expect(item.getByRole('button', { name: 'Start' })).toBeDisabled();
  await field.fill('2009-12-31');
  await expect(item.getByText('The job does not take this day. Pick another one.')).toBeVisible();
  await expect(item.getByRole('button', { name: 'Start' })).toBeDisabled();
  await field.fill('2024-03-15');
  await expect(item.getByRole('button', { name: 'Start' })).toBeEnabled();
  await inBoth(page, 'job-ask-date', list);
  await item.getByRole('button', { name: 'Start' }).click();
  const started = await runner.waitForTrigger('job-start');
  expect(started).toMatchObject({ job: 'since', input: '2024-03-15' });
  expect(await runner.jobEvent(started.id, { progress: 0.5 })).toBe(200);
  await expect(tile(page).getByTestId('tile-job').locator('.tile-job-title')).toHaveText('Import from a day (Mar 15, 2024)');
  expect(await runner.jobEvent(started.id, { done: true, ok: true, message: 'Imported 40 runs.' })).toBe(200);
  await expect(tile(page).getByTestId('tile-job')).toHaveCount(0);
  await expect(noticeOf(await openNotices(page), 'job-done').locator('.notice-sentence')).toHaveText('Imported 40 runs.');
});

test('a set-up step that starts a job asks too', async ({ world }) => {
  const manifest = { ...MANIFEST, setup: [{ id: 'import', title: 'Import your history', does: 'job:import' }] };
  const { page, runner } = await ready(world, 'ast', { files: () => files(manifest) });
  const step = tile(page).getByTestId('tile-setup').getByRole('list', { name: 'Steps' }).getByRole('listitem').nth(0);
  const group = step.getByRole('group', { name: 'How far back' });
  await expect(group.getByRole('radio', { name: 'The last two years' })).toBeChecked();
  await inBoth(page, 'job-ask-setup', tile(page));
  await step.getByRole('button', { name: 'Start' }).click();
  expect(await runner.waitForTrigger('job-start')).toMatchObject({ job: 'import', input: '730' });
});

test('the builder proposes an answer: shown picked under its answer, the person changes it, and Start starts with theirs', async ({ world }) => {
  const { page, runner } = await ready(world, 'apr', {
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      // `bin/board job start sync import --input 1825`: the person said "five years" in the chat.
      const asked = await r.asAgent(run, 'POST', '/api/workspace/jobs/requests', { widget: 'sync', job: 'import', input: '1825' });
      expect(asked.status).toBe(201);
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'Start the import below when you like.', error: null, commit: null }]);
    },
  });
  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await panel.getByRole('tab', { name: 'Builder' }).click();
  const input = page.getByLabel('Message to the builder');
  await input.fill('Import the last five years of my runs');
  await input.press('Enter');
  const card = panel.getByRole('group', { name: 'The builder asks to start “Import your history”' });
  const group = card.getByRole('group', { name: 'How far back' });
  await expect(group.getByRole('radio', { name: 'The last five years' })).toBeChecked();
  await inBoth(page, 'job-ask-request', panel);
  expect(starts(runner)).toEqual([]);
  await group.getByText('The last two years').click();
  await card.getByRole('button', { name: 'Start' }).click();
  expect(await runner.waitForTrigger('job-start')).toMatchObject({ job: 'import', input: '730' });
  await expect(panel.locator('.job-request[data-state="allowed"]')).toContainText('You started Import your history.');
});

test('with the keyboard: the choices are one group the arrow keys move through, and Start follows', async ({ world }) => {
  const { page, runner } = await ready(world, 'akb');
  const list = await openJobs(page);
  const group = list.locator('[data-job="import"]').getByRole('group', { name: 'How far back' });
  await group.getByRole('radio', { name: 'The last two years' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(group.getByRole('radio', { name: 'The last five years' })).toBeChecked();
  await expect(group.getByRole('radio', { name: 'The last five years' })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(group.getByRole('radio', { name: 'The last year' })).toBeChecked();
  await page.keyboard.press('Tab');
  await expect(list.locator('[data-job="import"]').getByRole('button', { name: 'Start' })).toBeFocused();
  await page.keyboard.press('Enter');
  expect(await runner.waitForTrigger('job-start')).toMatchObject({ job: 'import', input: '365' });
});

test('in German: the page\'s words in German, the tile author\'s as they are, and the day in the German format', async ({ world, server }) => {
  const { page, runner } = await ready(world, 'ade');
  expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  await page.reload();
  const list = await openJobs(page, G('Jobs of {title}', { title: 'Example Sync' }), G('Jobs'));
  const item = list.locator('[data-job="since"]');
  await item.getByLabel('From which day').fill('2024-03-15');
  await item.getByRole('button', { name: G('Start') }).click();
  const started = await runner.waitForTrigger('job-start');
  expect(started).toMatchObject({ job: 'since', input: '2024-03-15' });
  expect(await runner.jobEvent(started.id, { progress: 0.5 })).toBe(200);
  await expect(tile(page).getByTestId('tile-job').locator('.tile-job-title')).toHaveText('Import from a day (15.03.2024)');
  await inBoth(page, 'job-ask-german', tile(page));
});

test('at phone width the question fits in the list, a failed job in the notices, and nothing scrolls sideways', async ({ world }) => {
  const phone = { width: 390, height: 844 };
  const { page, runner } = await ready(world, 'aph', { viewport: phone });
  await (await tileMenuEntry(tile(page), 'Jobs')).click();
  const list = page.getByRole('dialog', { name: 'Jobs of Example Sync' });
  const group = list.locator('[data-job="import"]').getByRole('group', { name: 'How far back' });
  await expect(group).toBeVisible();
  for (const box of [await list.boundingBox(), await group.boundingBox()]) {
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(phone.width);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
  await inBoth(page, 'job-ask-phone', list);
  await list.locator('[data-job="import"]').getByRole('button', { name: 'Start' }).click();
  const started = await runner.waitForTrigger('job-start');
  await runner.jobEvent(started.id, { done: true, ok: false, message: 'The service did not answer.' });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('notices-button')).toHaveAttribute('data-dot', 'problem', { timeout: 10_000 });
  const panel = await openNotices(page);
  const failed = noticeOf(panel, 'job-failed');
  await expect(failed.getByRole('button', { name: 'Start again' })).toBeVisible();
  const failedBox = await failed.boundingBox();
  expect(failedBox!.x + failedBox!.width).toBeLessThanOrEqual(phone.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
  await inBoth(page, 'job-ask-phone-notices', panel);
});
