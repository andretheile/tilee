// Files and pictures from a workspace to its person, in a real browser: a
// picture a run names in its answer is shown under it, from the widget origin, and a file is a line
// that downloads it; a widget shows the picture kept for it with board.picture(key) under the
// widget's policy, which admits the widget origin's path of given files and refuses its other paths;
// a picture replaced under its key reaches the open widget; Settings, Database lists what was
// given and deletes it; and a removed tile that is brought back has its picture again.

import type { Page } from '@playwright/test';
import type { Trigger } from '../support/fake-runner.ts';
import { boardFiles, claudeReady, expect, frame, pinned, test, type World } from '../support/server.ts';
import { boardHistory, openSetting } from '../support/menu.ts';

const PNG_1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWO4q6QEAAMBASIn2HkbAAAAAElFTkSuQmCC', 'base64');
const PNG_2 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWNQWpWmtCqNAUIBACB2BMlh+Ye5AAAAAElFTkSuQmCC', 'base64');
const PNG_3 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVQImWMwTjsDQQxwFgBQKghfoSWggQAAAABJRU5ErkJggg==', 'base64');

/** A widget that shows its picture `chart`, and tries another path of the widget origin as a picture. */
const CHART_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body>
<img id="chart" alt="chart"><img id="other" alt="other"><p id="state">waiting</p><p id="other-state">waiting</p><p id="violation"></p>
<script>
document.addEventListener('securitypolicyviolation', function (e) { document.getElementById('violation').textContent = e.violatedDirective + ' ' + e.blockedURI; });
var address = board.picture('chart');
var img = document.getElementById('chart');
img.onload = function () { document.getElementById('state').textContent = 'shown ' + img.naturalWidth + 'x' + img.naturalHeight; };
img.onerror = function () { document.getElementById('state').textContent = 'error'; };
if (address) img.src = address; else document.getElementById('state').textContent = 'none';
var other = document.getElementById('other');
other.onload = function () { document.getElementById('other-state').textContent = 'loaded'; };
other.onerror = function () { document.getElementById('other-state').textContent = 'refused'; };
// The same origin and host as the picture's, another path: a widget document's.
other.src = address ? address.replace('/f/', '/w/') : 'about:blank';
</script></body></html>`;

const files = () => {
  const base = boardFiles(1);
  return {
    ...base,
    'board.json': JSON.stringify({ version: 1, title: 'Pictures', pinned: [{ widget: 'chart', x: 0, y: 0, w: 4, h: 3 }] }),
    'widgets/chart/index.html': CHART_HTML,
    'widgets/chart/widget.json': JSON.stringify({ version: 1, title: 'Chart', size: { w: 4, h: 3 } }),
  };
};

async function ready(world: World, prefix: string) {
  return claudeReady(world, prefix, { files: () => files() });
}

const chart = (page: Page) => frame(page, 'chart');

test('a run\'s answer shows the picture it names and a file to download; a widget shows its picture, and only from the path of given files', async ({ world }) => {
  test.setTimeout(60_000);
  const { page, runner } = await ready(world, 'gvf');

  // The widget: no picture yet, then one kept for it; the open frame is made anew with it.
  await expect(chart(page).locator('#state')).toHaveText('none');
  expect((await runner.giveFile(PNG_2, 'chart.png', { widget: 'chart', key: 'chart' })).status).toBe(201);
  await expect(chart(page).locator('#state')).toHaveText('shown 2x2');
  // The widget's policy: another path of the widget origin is refused as a picture, by the policy itself.
  await expect(chart(page).locator('#other-state')).toHaveText('refused');
  await expect(chart(page).locator('#violation')).toContainText('img-src');
  // Replaced under its key: the open widget shows the new one.
  expect((await runner.giveFile(PNG_3, 'chart.png', { widget: 'chart', key: 'chart' })).status).toBe(201);
  await expect(chart(page).locator('#state')).toHaveText('shown 3x2');

  // The chat: a run gives a picture and a file and names them in its answer.
  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await page.getByLabel('Message to the assistant').fill('Plot my week');
  await panel.getByRole('button', { name: 'Send' }).click();
  const run = (await runner.waitForTrigger('agent-run')) as Trigger & { run: string };
  const picture = await runner.giveFile(PNG_1, 'week.png');
  const csv = await runner.giveFile(Buffer.from('day,km\n2026-12-01,8.2\n'), 'week.csv');
  expect([picture.status, csv.status]).toEqual([201, 201]);
  await runner.runEvents(run.run, [{ type: 'end', ok: true, text: `Your week: ${picture.body.ref}, and the numbers: ${csv.body.ref}`, error: null, commit: null }]);
  const shown = panel.locator('img.chat-given-picture');
  await expect(shown).toHaveAttribute('alt', 'week.png');
  await expect.poll(() => shown.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(1);
  await expect(panel.locator('a.chat-given-download')).toContainText('week.csv');
  // The references read as the files' names in the answer's text.
  await expect(panel.getByText('Your week: “week.png”, and the numbers: “week.csv”')).toBeVisible();

  // Settings, Database: what was given, and deleting the file of the chat.
  const listed = await page.request.fetch('/api/files');
  expect(((await listed.json()) as { files: unknown[] }).files).toHaveLength(3);
  await openSetting(page, 'Database');
  const given = page.locator('dialog.settings-dialog').getByTestId('given-files');
  await expect(given.locator('.given-file')).toHaveCount(3);
  await expect(given).toContainText('picture "chart" of the tile chart');
  await given.getByRole('button', { name: 'Delete week.csv' }).click();
  await expect(given.locator('.given-file')).toHaveCount(2);
});

test('a removed tile keeps its picture for 30 days: Settings says until when, and bringing the tile back shows it again', async ({ world }) => {
  const { page, runner } = await ready(world, 'gvr');
  expect((await runner.giveFile(PNG_2, 'chart.png', { widget: 'chart', key: 'chart' })).status).toBe(201);
  await expect(chart(page).locator('#state')).toHaveText('shown 2x2');

  await runner.commit('Remove the chart', boardFiles(1));
  await expect(page.locator(pinned('chart'))).toHaveCount(0);
  await openSetting(page, 'Database');
  const settings = page.locator('dialog.settings-dialog');
  await expect(settings.getByTestId('given-files')).toContainText(/picture "chart" of the removed tile chart, until \d+\/\d+\/\d{4}/);
  // The place and the size stand beside each other, not one over the other.
  const [place, size] = await settings.locator('.given-file-where > span').evaluateAll((all) => all.map((one) => one.getBoundingClientRect()));
  expect(size!.left >= place!.right || size!.top >= place!.bottom).toBe(true);
  await page.keyboard.press('Escape');

  const panel = await boardHistory(page);
  await panel.getByRole('button', { name: 'Bring back “Chart”' }).click();
  await expect(panel.getByText('“Chart” is back on your board.')).toBeVisible();
  await expect(chart(page).locator('#state')).toHaveText('shown 2x2');
  expect(((await (await page.request.fetch('/api/files')).json()) as { files: unknown[] }).files).toMatchObject([{ key: 'chart', expiresAt: null }]);
});
