// The home connector on the page: a tile whose widget.json names `"runsAt": "home"` runs its
// refresh script at the person's connector, and nothing of it runs there before the person said yes
// to its files on the board, with an address for each place it wants to reach. The hub is the real
// one; the workspace's runner and the connector are played by the test (support/fake-runner.ts,
// support/fake-connector.ts). Making a connector and seeing its token once; the tile's line while it
// has no connector and no files; the yes card with its files, a refused address and the yes; the
// changed state with the last addresses; the tile's menu; a secret entered for the connector,
// encrypted, on the connector's route; a connector that is not connected; a board on the hub; German.

import type { Page } from '@playwright/test';
import { de } from '../../shell/src/i18n/de.ts';
import { FakeConnector, sendTileFiles } from '../support/fake-connector.ts';
import type { FakeRunner } from '../support/fake-runner.ts';
import { openSetting, tileMenuEntry } from '../support/menu.ts';
import { boardFiles, expect, PASSWORD, pinned, test, type World } from '../support/server.ts';

const PLUG = {
  version: 1,
  title: 'Smart plug',
  size: { w: 6, h: 5 },
  refresh: { command: 'python3 refresh.py', every: '5m', secrets: ['PLUG_KEY'] },
  runsAt: 'home',
  reaches: [{ name: 'plug', label: 'The plug’s address' }],
};
const PLUG_HTML = '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><p>Plug</p></body></html>';
const REFRESH = 'import os\nprint(os.environ["BOARD_REACH_PLUG"])\n';

function files(manifest: Record<string, unknown> = PLUG) {
  const base = boardFiles(1);
  return {
    ...base,
    'board.json': JSON.stringify({ version: 1, title: 'Home', pinned: [{ widget: 'plug', x: 0, y: 0, w: 6, h: 5 }, { widget: 'echo', x: 6, y: 0, w: 4, h: 2 }] }),
    'widgets/plug/index.html': PLUG_HTML,
    'widgets/plug/widget.json': JSON.stringify(manifest),
  };
}

/** The tile's files as the workspace sends them for the connector. */
const tileFiles = (refresh = REFRESH, manifest: Record<string, unknown> = PLUG) => ({ 'widget.json': JSON.stringify(manifest), 'refresh.py': refresh, 'requirements.txt': 'requests==2.32.3\n' });

const tile = (page: Page) => page.locator(pinned('plug'));
const card = (page: Page) => tile(page).getByTestId('tile-run');
const line = (page: Page) => tile(page).getByTestId('tile-run-line');

type Hub = { url: string };

async function owner(world: World, server: Hub, prefix: string, language?: 'de') {
  const user = await world.user(prefix, { name: 'Ada Example', files: () => files() });
  await user.runner.connect();
  if (language) expect((await apiFetch(user.page, server, 'PUT', '/api/me', { language })).status).toBe(200);
  return user;
}

/** A request with the page's session, as the shell makes it (with Origin), and its answer. */
async function apiFetch(page: Page, server: Hub, method: string, path: string, data?: unknown): Promise<{ status: number; body: any }> {
  const res = await page.request.fetch(`${server.url}${path}`, { method, headers: { origin: server.url, 'content-type': 'application/json' }, data: data === undefined ? undefined : JSON.stringify(data) });
  return { status: res.status(), body: await res.json().catch(() => null) };
}

/** Makes the connector "home" with the person's password, as Settings does; its id and a fake connector with its token. */
async function makeConnector(page: Page, hubUrl: string): Promise<{ id: string; connector: FakeConnector }> {
  const made = await page.request.post(`${hubUrl}/api/connectors`, { headers: { origin: hubUrl, 'content-type': 'application/json' }, data: { name: 'home', password: PASSWORD } });
  expect(made.status()).toBe(201);
  const body = (await made.json()) as { id: string; token: string };
  return { id: body.id, connector: new FakeConnector(hubUrl, body.token) };
}

const send = (server: { url: string }, runner: FakeRunner, files: Record<string, string>) => sendTileFiles(server.url, runner.token, 'plug', files);

test('making a connector: what it is, its token shown once with the server’s address; the tile says it has none, then that its files have not come', async ({ world, server }) => {
  const { page } = await owner(world, server, 'conn-make');
  await page.goto('/');
  await expect(line(page)).toHaveText('This tile’s script runs at your connector “home”, which you do not have yet, so it does not run. Make it in Settings, Connectors.');
  await expect(card(page)).toHaveCount(0);

  const dialog = await openSetting(page, 'Connectors');
  await expect(dialog).toHaveAccessibleName('Connectors');
  await expect(dialog.getByTestId('connector-settings')).toContainText('A connector is a small program on a computer in your home');
  await expect(dialog.getByLabel('Its name')).toHaveValue('home');
  await dialog.getByLabel('Current password').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Make the connector' }).click();

  const shown = dialog.getByTestId('connector-token');
  await expect(shown).toContainText('This token is shown only once.');
  await expect(shown.getByLabel('The connector’s token', { exact: true })).toHaveValue(/^bc_/);
  await expect(shown.getByLabel('Start command', { exact: true })).toHaveValue(`BOARD_HUB_URL=${new URL(page.url()).origin} docker compose -f compose.connector.yaml up -d --build`);
  await expect(shown).toContainText('save the token in the file connector-token beside compose.connector.yaml');
  await expect(shown).toContainText('docker/README.md, section “A connector at home”, says each step.');
  const made = dialog.getByTestId('connector');
  await expect(made).toHaveAttribute('data-connector', 'home');
  await expect(made.getByTestId('connector-status')).toHaveText('Not connected yet');
  await expect(made).toContainText('Smart plug');
  await expect(made.locator('[data-widget="plug"]')).toContainText('Its files have not come yet');
  // One connector an account: no second form.
  await expect(dialog.getByRole('button', { name: 'Make the connector' })).toHaveCount(0);
  await shown.getByRole('button', { name: 'I have kept it' }).click();
  await expect(dialog.getByTestId('connector-token')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Done' }).click();

  // The board: the connector is there, the workspace has not sent the files yet.
  await expect(line(page)).toHaveText('This tile’s script runs at your connector “home”. Your workspace has not sent its files yet; you can allow it once they are here.');
  // A reload shows the token nowhere.
  await page.reload();
  const again = await openSetting(page, 'Connectors');
  await expect(again.getByTestId('connector')).toBeVisible();
  await expect(again.getByTestId('connector-token')).toHaveCount(0);
});

test('the yes card: its files to read, the place’s field, an address outside the home network refused, the yes; then it waits for the connector', async ({ world, server }) => {
  const { page, runner } = await owner(world, server, 'conn-yes');
  await page.goto('/');
  const { connector } = await makeConnector(page, server.url);
  await send(server, runner, tileFiles());

  await expect(card(page)).toBeVisible();
  await expect(card(page)).toHaveAttribute('data-state', 'waits');
  await expect(card(page).getByRole('heading', { name: 'Runs at home: waits for your yes' })).toBeVisible();
  await expect(card(page)).toContainText('This tile’s script runs on your connector “home”, in your home network. Nothing of it runs there before you allow it here.');
  await expect(card(page).getByTestId('tile-run-command')).toContainText('python3 refresh.py');
  await expect(card(page).getByTestId('tile-run-command')).toContainText('every 5 minutes');
  await expect(card(page).getByTestId('tile-run-command')).toContainText('PLUG_KEY');
  await expect(tile(page).locator('iframe')).toHaveCount(0);
  // Each file opens as text.
  for (const path of ['refresh.py', 'requirements.txt', 'widget.json']) await expect(card(page).locator(`details[data-path="${path}"]`)).toBeVisible();
  await card(page).locator('details[data-path="refresh.py"] summary').click();
  await expect(card(page).getByLabel('refresh.py', { exact: true })).toHaveText(REFRESH.trimEnd());

  const field = card(page).getByLabel('The plug’s address');
  await expect(card(page)).toContainText('The script can reach exactly these addresses and nothing else in your home network.');
  await field.fill('8.8.8.8');
  await card(page).getByRole('button', { name: 'Allow at home' }).click();
  await expect(card(page).getByRole('alert')).toHaveText('That is not an address in a home network. Enter one address such as 192.168.1.20, or a network such as 192.168.1.0/24.');
  await expect(field).toHaveAttribute('aria-invalid', 'true');

  await field.fill('192.168.1.20');
  await card(page).getByRole('button', { name: 'Allow at home' }).click();
  // The yes: the card goes, and the tile says that the connector is not connected.
  await expect(card(page)).toHaveCount(0);
  await expect(line(page)).toHaveText('Your connector “home” is not connected, so this tile’s script does not run. The tile shows what it last had.');
  await expect(await tileMenuEntry(tile(page), 'Run the refresh script now')).toBeDisabled();
  await page.keyboard.press('Escape');

  // The connector connects: the line goes, and the refresh may run.
  await connector.connect();
  await expect(line(page)).toHaveCount(0);
  await expect(await tileMenuEntry(tile(page), 'Run the refresh script now')).toBeEnabled();
  await page.keyboard.press('Escape');

  // The tile's menu shows what runs, with the address of the yes; the yes can be taken back.
  await tile(page).getByRole('button', { name: 'More for Smart plug' }).click();
  await page.getByRole('menuitem', { name: 'At home' }).click();
  const shown = page.getByTestId('tile-run-dialog');
  await expect(shown).toBeVisible();
  await expect(shown.getByLabel('The plug’s address')).toHaveValue('192.168.1.20');
  await expect(shown).toContainText('You allowed it');
  await shown.getByRole('button', { name: 'Take back the yes' }).click();
  await shown.getByRole('button', { name: 'Take it back' }).click();
  await expect(shown).toHaveCount(0);
  await expect(card(page)).toBeVisible();
  await connector.disconnect();
});

test('changed files: the card says so, with the address of the last yes; a not-connected connector in the settings', async ({ world, server }) => {
  const { page, runner } = await owner(world, server, 'conn-changed');
  await page.goto('/');
  const { id } = await makeConnector(page, server.url);
  await send(server, runner, tileFiles());
  const first = await apiFetch(page, server, 'GET', `/api/connectors/${id}/tiles/plug`);
  expect((await apiFetch(page, server, 'POST', `/api/connectors/${id}/tiles/plug/approval`, { digest: first.body.digest, reaches: { plug: '192.168.1.20' } })).status).toBe(200);
  await expect(line(page)).toBeVisible();

  await send(server, runner, tileFiles('import os\nprint("changed")\n'));
  await expect(card(page)).toHaveAttribute('data-state', 'changed');
  await expect(card(page).getByRole('heading', { name: 'Changed: allow it at home again' })).toBeVisible();
  await expect(card(page).getByTestId('tile-run-changed')).toHaveText('Its files changed since you allowed it. The script stands still until you allow these files.');
  await expect(card(page).getByLabel('The plug’s address')).toHaveValue('192.168.1.20');

  // "Not now" shows the tile; the menu brings the yes back.
  await card(page).getByRole('button', { name: 'Not now' }).click();
  await expect(card(page)).toHaveCount(0);
  await expect(tile(page).locator('iframe')).toHaveCount(1);

  const dialog = await openSetting(page, 'Connectors');
  const view = dialog.getByTestId('connector');
  await expect(view.getByTestId('connector-status')).toHaveText('Not connected yet');
  await expect(view.locator('[data-widget="plug"]')).toContainText('Changed: waits for your yes');
  await view.locator('[data-widget="plug"]').getByRole('button', { name: 'Look and allow' }).click();
  const yes = page.getByTestId('tile-run-dialog');
  await expect(yes.getByRole('heading', { name: 'Smart plug at home' })).toBeVisible();
  await yes.getByRole('button', { name: 'Allow at home' }).click();
  await expect(view.locator('[data-widget="plug"]')).toContainText('Allowed');
});

test('a secret for the connector: under its own heading, encrypted for its key, on its route; not while it is not connected', async ({ world, server }) => {
  const VALUE = 'TEST-ONLY-made-up-plug-key-77c1';
  const { page, runner } = await owner(world, server, 'conn-secret');
  const requests: { method: string; path: string; body: string }[] = [];
  page.on('request', (request) => requests.push({ method: request.method(), path: new URL(request.url()).pathname, body: request.postData() ?? '' }));
  await page.goto('/');
  const { id, connector } = await makeConnector(page, server.url);
  await send(server, runner, tileFiles());

  // Not connected: the connector's part says when its secrets can be entered.
  let dialog = await openSetting(page, 'Secrets');
  const part = dialog.getByTestId('connector-secrets');
  await expect(part.getByRole('heading', { name: /^At home: home/ })).toBeVisible();
  await expect(part.getByRole('status')).toHaveText('Your connector “home” is not connected. Its secrets can be entered once it is.');
  await expect(part.locator('[data-state="wanted"][data-name="PLUG_KEY"]')).toContainText('Not set yet. Smart plug needs it.');
  await expect(part.getByLabel('Value of PLUG_KEY')).toHaveCount(0);
  // The workspace's own list does not want it.
  await expect(dialog.locator('.secrets-settings > section:not([data-testid="connector-secrets"]) [data-name="PLUG_KEY"]')).toHaveCount(0);

  await connector.connect();
  await expect(part).toHaveAttribute('data-state', 'ready');
  await expect(part.locator('.secret-note')).toHaveText(/The value goes encrypted from this page to your connector “home”\./);
  await part.getByLabel('Value of PLUG_KEY').fill(VALUE);
  await part.locator('[data-name="PLUG_KEY"]').getByRole('button', { name: 'Set' }).click();
  await expect(part.locator('[data-state="set"][data-name="PLUG_KEY"]')).toContainText(/Set just now, used by Smart plug/);
  expect(connector.secrets.get('PLUG_KEY')?.value).toBe(VALUE);
  expect(runner.received.filter((t) => t.type === 'secret-set')).toEqual([]);
  const carrying = requests.filter((r) => r.body.includes('ciphertext'));
  expect(carrying.map((r) => `${r.method} ${r.path}`)).toEqual([`PUT /api/connectors/${id}/secrets/PLUG_KEY`]);
  expect(Object.keys(JSON.parse(carrying[0]!.body)).sort()).toEqual(['ciphertext', 'ephemeralKey', 'iv']);
  for (const r of requests) expect(`${r.path} ${r.body}`).not.toContain(VALUE);

  // It goes away: nothing can be set or deleted, and the page says so.
  await connector.disconnect();
  await expect(part).toHaveAttribute('data-state', 'offline');
  await expect(part.getByRole('button', { name: 'Replace' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Done' }).click();
  dialog = await openSetting(page, 'Connectors');
  await expect(dialog.getByTestId('connector').getByTestId('connector-status')).toHaveText(/^Not connected · last seen/);
});

test('a tile’s set-up card enters its secret at the connector without the person having to know where it runs', async ({ world, server }) => {
  const VALUE = 'TEST-ONLY-made-up-setup-key-3a90';
  const manifest = { ...PLUG, setup: [{ id: 'key', title: 'Enter the plug’s key', does: 'secret:PLUG_KEY' }] };
  const user = await world.user('conn-setup', { name: 'Ada Example', files: () => files(manifest) });
  await user.runner.connect();
  await user.runner.reportSecrets(true);
  const { page, runner } = user;
  await page.goto('/');
  const { id, connector } = await makeConnector(page, server.url);
  await send(server, runner, tileFiles(REFRESH, manifest));
  const run = await apiFetch(page, server, 'GET', `/api/connectors/${id}/tiles/plug`);
  expect((await apiFetch(page, server, 'POST', `/api/connectors/${id}/tiles/plug/approval`, { digest: run.body.digest, reaches: { plug: '192.168.1.0/24' } })).status).toBe(200);
  const setup = tile(page).getByTestId('tile-setup');
  await expect(setup).toBeVisible();
  await expect(setup).toContainText('Your connector “home” is not connected. Its secrets can be entered once it is.');
  await connector.connect();
  await setup.getByLabel('Value of PLUG_KEY').fill(VALUE);
  await setup.getByRole('button', { name: 'Set' }).click();
  // Done: the card goes, the tile shows.
  await expect(setup).toHaveCount(0);
  expect(connector.secrets.get('PLUG_KEY')?.value).toBe(VALUE);
  expect(runner.secrets.has('PLUG_KEY')).toBe(false);
  await connector.disconnect();
});

test('a tile that cannot run at the connector says why, in the hub’s words', async ({ world, server }) => {
  const manifest = { ...PLUG, connect: { command: './connect.py', title: 'Sign in' } };
  const user = await world.user('conn-refused', { name: 'Ada Example', files: () => files(manifest) });
  await user.runner.connect();
  const { page } = user;
  await page.goto('/');
  await makeConnector(page, server.url);
  await expect(line(page)).toHaveText(
    'This tile’s script does not run: a connector runs refresh scripts only, so a tile that runs there cannot have a connect script yet; its script runs nowhere until that goes',
  );
  await expect(card(page)).toHaveCount(0);
  const dialog = await openSetting(page, 'Connectors');
  await expect(dialog.getByTestId('connector').locator('[data-widget="plug"]')).toContainText('Cannot run there: a connector runs refresh scripts only');
});

test('at a phone’s width: no sideways scroll, and the address field and “Allow at home” within reach', async ({ world, server }) => {
  const user = await world.user('conn-phone', { name: 'Ada Example', files: () => files(), viewport: { width: 390, height: 844 } });
  await user.runner.connect();
  const { page, runner } = user;
  await page.goto('/');
  await makeConnector(page, server.url);
  await send(server, runner, tileFiles());
  await expect(card(page)).toBeVisible();
  // A small tile opens the card in a dialog; a large one holds it.
  const opener = card(page).getByRole('button', { name: 'Look and allow' });
  const where = (await opener.count()) > 0 ? (await opener.click(), page.getByTestId('tile-run-dialog')) : card(page);
  const field = where.getByLabel('The plug’s address');
  await field.scrollIntoViewIfNeeded();
  await expect(field).toBeInViewport();
  await field.fill('192.168.1.20');
  const allow = where.getByRole('button', { name: 'Allow at home' });
  await allow.scrollIntoViewIfNeeded();
  await expect(allow).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await allow.click();
  await expect(card(page)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('a board on the hub has no connector, and Settings says so', async ({ world, server }) => {
  const { page } = await owner(world, server, 'conn-hub');
  await page.route('**/api/connectors', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({ json: { connectors: [], max: 1, maxTiles: 4, unavailable: 'hub_board' } });
  });
  await page.goto('/');
  const dialog = await openSetting(page, 'Connectors');
  await expect(dialog.getByTestId('connector-unavailable')).toContainText('Your board runs on the hub, which runs no scripts, so it has no connector');
  await expect(dialog.getByRole('button', { name: 'Make the connector' })).toHaveCount(0);
});

test('in German: the entry, the line on the tile and the yes card', async ({ world, server }) => {
  const { page, runner } = await owner(world, server, 'conn-de', 'de');
  await page.goto('/');
  await expect(line(page)).toHaveText(
    de['This tile’s script runs at your connector “{name}”, which you do not have yet, so it does not run. Make it in {place}.'].replace('{name}', 'home').replace('{place}', 'Einstellungen, Verbindungen'),
  );
  const dialog = await openSetting(page, de.Connectors);
  await expect(dialog).toHaveAccessibleName('Verbindungen');
  await expect(dialog.getByRole('button', { name: de['Make the connector'] })).toBeVisible();
  await dialog.getByRole('button', { name: de.Done }).click();
  await makeConnector(page, server.url);
  await send(server, runner, tileFiles());
  await expect(card(page).getByRole('heading', { name: de['Runs at home: waits for your yes'] })).toBeVisible();
  await expect(card(page).getByTestId('tile-run-command')).toContainText('alle 5 Minuten');
  await expect(card(page).getByRole('button', { name: de['Allow at home'] })).toBeVisible();
});
