// Publishing into an account from outside in a real browser, with the fake
// runner taking what the hub sends as the real runner does: a source made in Settings, "What may
// publish here", its token shown once and kept nowhere by the page; a widget published with that token
// (as `curl` would send it), shown on the board and on the account's public page, its data published
// alone afterwards, and the tile's menu saying who published it; a site published,
// shown in its tile, published again changed, and the tile showing the new one; and the same in German.

import type { Page } from '@playwright/test';
import { de } from '../../shell/src/i18n/de.ts';
import { expect, pinned, test } from '../support/server.ts';
import { openSetting } from '../support/menu.ts';

function G(key: keyof typeof de, values: Record<string, string> = {}): string {
  return String(de[key]).replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);
}

async function api(page: Page, origin: string, method: string, path: string, data?: unknown): Promise<{ status: number; body: any }> {
  const res = await page.request.fetch(`${origin}${path}`, { method, headers: { origin, 'content-type': 'application/json' }, ...(data === undefined ? {} : { data: JSON.stringify(data) }) });
  const text = await res.text();
  return { status: res.status(), body: text ? JSON.parse(text) : null };
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%}body{background:var(--board-surface);color:var(--board-fg);font:14px var(--board-font)}</style></head>
<body><p id="balance">–</p><script>board.onData((d) => { document.getElementById('balance').textContent = d ? String(d.balance) : '–'; });</script></body></html>`;
const MANIFEST = JSON.stringify({ version: 1, title: 'Balance', size: { w: 4, h: 3 } });

/** What a project's pipeline sends: the two files, the data, its own word for the state. */
function publishWidget(origin: string, token: string, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${origin}/api/publish/widgets/balance`, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

/** A site's upload form with the source's word: one line of JSON, then the files' bytes. */
function siteBody(version: string, text: string): Buffer {
  const files: [string, Buffer][] = [
    ['index.html', Buffer.from(`<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="./style.css"><p id="v">${text}</p>`)],
    ['style.css', Buffer.from('body { font: 16px sans-serif; }')],
  ];
  const line = JSON.stringify({ version, site: JSON.stringify({ version: 1, title: 'Budget simulator', entry: 'index.html' }), files: files.map(([path, bytes]) => ({ path, size: bytes.length })) });
  return Buffer.concat([Buffer.from(`${line}\n`), ...files.map(([, bytes]) => bytes)]);
}

test('a source made in Settings publishes a widget and its data; the board and the public page show it, with its source on the menu', async ({ world, server }) => {
  const user = await world.user('pub-', { name: 'Ada Example' });
  await user.runner.connect();
  const page = user.page;
  await page.goto('/');
  await openSetting(page, 'Publishing');
  const dialog = page.locator('dialog.settings-dialog');
  await expect(dialog.getByRole('heading', { name: 'Publishing' })).toBeVisible();
  await expect(dialog.getByText('Nothing may publish here yet.')).toBeVisible();

  await dialog.getByRole('button', { name: 'Make a source' }).click();
  await dialog.getByLabel('Name').fill('budget-repo');
  await dialog.getByLabel('Tiles it may publish').fill('balance');
  await dialog.getByRole('button', { name: 'Make the source' }).click();
  const shown = dialog.getByTestId('source-token');
  const token = await shown.locator('input').inputValue();
  expect(token).toMatch(/^bs_[A-Za-z0-9_-]{43}$/);
  const row = dialog.locator('.source-row[data-name="budget-repo"]');
  await expect(row).toContainText('Tiles: balance');
  await expect(row.getByTestId('source-last')).toHaveText('Nothing published yet.');
  // Shown once: gone once kept, never in the list, the browser's storage or a reload.
  await shown.getByRole('button', { name: 'I have kept it' }).click();
  await expect(dialog.getByTestId('source-token')).toHaveCount(0);
  expect(await page.content()).not.toContain(token.slice(3));
  const stored = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
  expect(stored).not.toContain(token.slice(3));
  const listed = await api(page, server.url, 'GET', '/api/sources');
  expect(JSON.stringify(listed.body)).not.toContain(token.slice(3));

  // The project publishes, as `curl` would: the workspace takes it, and Settings follows.
  const published = await publishWidget(server.url, token, { files: { 'index.html': PAGE, 'widget.json': MANIFEST }, data: { balance: 1234 }, version: 'abc1234' });
  expect(published.status).toBe(200);
  expect(await published.json()).toMatchObject({ widget: 'balance', commit: expect.stringMatching(/^[0-9a-f]{40}$/) });
  await expect(row.getByTestId('source-last')).toContainText('the tile balance, abc1234. The workspace took it.');
  expect(user.runner.commits[0]!.message).toBe('Publish balance from budget-repo (abc1234)');
  await dialog.getByRole('button', { name: 'Done' }).click();

  // On the board, with its data, placed the first time.
  const tile = page.locator(pinned('balance'));
  await expect(tile.frameLocator('iframe').locator('#balance')).toHaveText('1234');
  await tile.getByRole('button', { name: 'More for Balance' }).click();
  await expect(page.getByTestId('tile-published')).toHaveText('Published by budget-repo, abc1234');
  await page.keyboard.press('Escape');

  // Its data alone, as a push address takes it.
  const data = await fetch(`${server.url}/api/publish/widgets/balance/data`, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ balance: 99 }) });
  expect(data.status).toBe(204);
  await expect(tile.frameLocator('iframe').locator('#balance')).toHaveText('99');

  // A source reads nothing, and publishes nothing it was not given.
  expect((await fetch(`${server.url}/api/board`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(403);
  expect((await fetch(`${server.url}/api/publish/widgets/other`, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' })).status).toBe(403);

  // On the account's public page, as every widget the person puts there.
  expect((await api(page, server.url, 'PUT', '/api/shares/balance', { lists: [], instance: false, page: true })).status).toBe(200);
  expect((await api(page, server.url, 'PUT', '/api/me/page', { enabled: true })).status).toBe(200);
  const stranger = await world.anonymous();
  await stranger.goto(`/${user.handle}`);
  await expect(stranger.locator('.tile-page[data-widget="balance"]').frameLocator('iframe').locator('#balance')).toHaveText('99');
});

test('a source publishes a site: its tile shows it, the next publish replaces it, and the menu says so, in German too', async ({ world, server }) => {
  const user = await world.user('pubsite-', { name: 'Ada Example' });
  await user.runner.connect();
  const page = user.page;
  const made = await api(page, server.url, 'POST', '/api/sources', { name: 'budget-repo', sites: ['simulator'], place: true, ends: null });
  expect(made.status).toBe(201);
  const token = made.body.token as string;

  const send = (body: Buffer) => fetch(`${server.url}/api/publish/sites/simulator`, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' }, body: new Uint8Array(body) });
  const first = await send(siteBody('build-17', 'one'));
  expect(first.status).toBe(200);
  expect(user.runner.commits[0]!.message).toBe('Publish site simulator from budget-repo (build-17)');
  await page.goto('/');
  const tile = page.locator(pinned('simulator'));
  await expect(tile.frameLocator('iframe').locator('#v')).toHaveText('one');

  // Published again, changed: the tile shows the new one without a reload.
  expect((await send(siteBody('build-18', 'two'))).status).toBe(200);
  await expect(tile.frameLocator('iframe').locator('#v')).toHaveText('two');
  await tile.getByRole('button', { name: 'More for Budget simulator' }).click();
  await expect(page.getByTestId('tile-published')).toHaveText('Published by budget-repo, build-18');
  await page.keyboard.press('Escape');

  // A body cut short changes nothing.
  const whole = siteBody('build-19', 'three');
  const cut = await send(whole.subarray(0, whole.length - 4));
  expect(cut.status).toBe(400);
  await page.reload();
  await expect(tile.frameLocator('iframe').locator('#v')).toHaveText('two');

  // In German: the menu's line and Settings.
  expect((await api(page, server.url, 'PUT', '/api/me', { language: 'de' })).status).toBe(200);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await tile.getByRole('button', { name: G('More for {title}', { title: 'Budget simulator' }) }).click();
  await expect(page.getByTestId('tile-published')).toHaveText(G('Published by {source}, {version}', { source: 'budget-repo', version: 'build-18' }));
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /Ada Example/ }).click();
  await openSetting(page, G('Publishing'));
  const dialog = page.locator('dialog.settings-dialog');
  await expect(dialog.getByRole('heading', { name: G('Publishing') })).toBeVisible();
  await expect(dialog.locator('.source-row[data-name="budget-repo"]').getByTestId('source-last')).toContainText(G('The workspace took it.'));
  expect((await api(page, server.url, 'PUT', '/api/me', { language: 'en' })).status).toBe(200);
});
