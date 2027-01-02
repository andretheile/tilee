// A tile's set-up card: a tile whose widget.json names `setup` shows its steps in the place of its
// page on its owner's board, while one is not done. Which are done comes from the tile's data (and,
// for a secret's step, from the workspace's list of secrets); data that is not as described is
// nothing done. Each step's button starts the tile's own connect script, job or secret field, only
// on a click; a step that sets the project's settings is done only as the hub knows it. "Show the
// tile" and "Set-up" in the tile's menu; a tile that names a project that is
// still being set up, and one whose setting-up failed; a small tile; German; a public link without it.
//
// With SHOTS_DIR set, the tests also leave screenshots there (light and dark).

import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { FakeRunner } from '../support/fake-runner.ts';
import { tileMenu, tileMenuEntry } from '../support/menu.ts';
import { apiCall, boardFiles, expect, frame, pinned, test, type UserOptions, type World } from '../support/server.ts';
import { G } from '../support/german.ts';

const SHOTS = process.env.SHOTS_DIR;

async function inBoth(page: Page, name: string, target: Locator) {
  if (!SHOTS) return;
  await target.screenshot({ path: path.join(SHOTS, `${name}-light.png`), animations: 'disabled' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await target.screenshot({ path: path.join(SHOTS, `${name}-dark.png`), animations: 'disabled' });
  await page.emulateMedia({ colorScheme: 'light' });
}
const H = (c: string) => c.repeat(64);

const PAGE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>html,body{margin:0}body{padding:10px 14px;font:13px/1.4 var(--board-font);color:var(--board-fg)}</style></head>
<body><p id="page">Nothing imported yet.</p><script>
board.onData(function (data) { document.getElementById('page').textContent = data && Array.isArray(data.days) ? data.days.length + ' days' : 'Nothing imported yet.'; });
</script></body></html>`;

const MANIFEST = {
  version: 1,
  title: 'Example Sync',
  size: { w: 6, h: 5 },
  connect: { command: './connect.py', title: 'Connect Example' },
  jobs: { import: { command: './job.py import', title: 'Import your history', limit: '2h' } },
  setup: [
    { id: 'signin', title: 'Connect Example', does: 'connect' },
    { id: 'import', title: 'Import your history', does: 'job:import' },
  ],
};

function files(manifest: Record<string, unknown> = MANIFEST, size: { w: number; h: number } = { w: 6, h: 5 }) {
  const base = boardFiles(1);
  return {
    ...base,
    'board.json': JSON.stringify({ version: 1, title: 'Running', pinned: [{ widget: 'sync', x: 0, y: 0, ...size }, { widget: 'echo', x: 6, y: 0, w: 4, h: 2 }] }),
    'widgets/sync/index.html': PAGE_HTML,
    'widgets/sync/widget.json': JSON.stringify(manifest),
  };
}

async function ready(world: World, prefix: string, options: UserOptions = {}) {
  const user = await world.user(prefix, { name: 'Ada Example', files: () => files(), ...options });
  await user.runner.connect();
  await user.runner.reportSecrets(true);
  return user;
}

const tile = (page: Page) => page.locator(pinned('sync'));
const card = (page: Page) => tile(page).getByTestId('tile-setup');
const steps = (where: Locator) => where.getByRole('list', { name: 'Steps' }).getByRole('listitem');
const started = (runner: FakeRunner) => runner.received.filter((t) => t.type === 'job-start' || t.type === 'connect-start' || t.type === 'secret-set');

test('two steps: data that is not as described is nothing done; the first done through the data; the second started by its button; then the tile', async ({ world }) => {
  const { page, runner } = await ready(world, 'setup');
  // Not an object of ids to true: nothing is done, and the board shows no error.
  await runner.putData('sync', { setup: { signin: 'yes' } });
  await page.goto('/');
  await expect(card(page)).toBeVisible();
  await expect(card(page).getByRole('heading', { name: /^Set-up/ })).toContainText('0 of 2 done');
  await expect(tile(page)).toHaveAttribute('data-state', 'ok');
  await expect(tile(page).locator('iframe')).toHaveCount(0);
  await expect(steps(card(page))).toHaveCount(2);
  await expect(steps(card(page)).nth(0)).toHaveAttribute('data-next', '');
  await expect(steps(card(page)).nth(0)).toContainText('Next step');
  await expect(steps(card(page)).nth(1)).toHaveAttribute('data-state', 'blocked');
  await expect(steps(card(page)).nth(1)).toContainText('Possible after the previous step.');
  await expect(steps(card(page)).nth(1).getByRole('button')).toHaveCount(0);
  for (const bad of ['setup', [{ signin: true }], { setup: ['signin'] }, { setup: { signin: true, import: 1 } }]) {
    await runner.putData('sync', bad);
    await expect(steps(card(page)).nth(0)).toHaveAttribute('data-next', '');
  }
  // Nothing started without a click.
  expect(started(runner)).toEqual([]);

  // The first step's button is the tile's Connect: its dialog, and the start in the workspace.
  await steps(card(page)).nth(0).getByRole('button', { name: 'Connect' }).click();
  const dialog = page.getByRole('dialog', { name: 'Connect Example' });
  await expect(dialog).toBeVisible();
  expect(await runner.waitForTrigger('connect-start')).toMatchObject({ widget: 'sync' });
  await expect(dialog.getByText('The connection didn’t finish')).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();

  // The connect script wrote that the sign-in is done.
  await runner.putData('sync', { setup: { signin: true } });
  await expect(steps(card(page)).nth(0)).toHaveAttribute('data-state', 'done');
  await expect(steps(card(page)).nth(0)).toContainText('Done');
  const second = steps(card(page)).nth(1);
  await expect(second).toHaveAttribute('data-next', '');
  // What the job runs, as the Jobs list shows it.
  await expect(second.getByTestId('job-definition')).toContainText('./job.py import');
  await inBoth(page, 'setup-next', tile(page));
  expect(started(runner).filter((t) => t.type === 'job-start')).toEqual([]);

  // "Show the tile": its page; "Set-up" in its menu brings the card back, its heading focused.
  await card(page).getByRole('button', { name: 'Show the tile' }).click();
  await expect(card(page)).toHaveCount(0);
  await expect(frame(page, 'sync').locator('#page')).toHaveText('Nothing imported yet.');
  await page.reload();
  await expect(frame(page, 'sync').locator('#page')).toHaveText('Nothing imported yet.');
  await (await tileMenuEntry(tile(page), 'Set-up')).click();
  await expect(card(page)).toBeVisible();
  await expect(card(page).getByRole('heading', { name: /^Set-up/ })).toBeFocused();

  // The second step's button starts the job, as its Start in the Jobs list does; the tile shows its progress.
  await second.getByRole('button', { name: 'Start' }).click();
  const job = await runner.waitForTrigger('job-start');
  expect(job).toMatchObject({ widget: 'sync', job: 'import' });
  expect(await runner.jobEvent(job.id, { progress: 0.5, note: 'Up to 2025' })).toBe(200);
  await expect(tile(page).getByTestId('tile-job').locator('.tile-job-percent')).toHaveText('50%');
  await expect(second).toHaveAttribute('data-state', 'going');
  await expect(second).toContainText('In progress');
  await inBoth(page, 'setup-running', tile(page));
  expect(await runner.jobEvent(job.id, { done: true, ok: true, message: 'Imported 812 days.' })).toBe(200);
  // The job wrote that the import is done, beside the tile's own data: the card goes, the page shows.
  await runner.putData('sync', { setup: { signin: true, import: true }, days: [1, 2, 3] });
  await expect(card(page)).toHaveCount(0);
  await expect(frame(page, 'sync').locator('#page')).toHaveText('3 days');
  const menu = await tileMenu(tile(page));
  await expect(menu.locator('[data-entry="share"]')).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Set-up' })).toHaveCount(0);
  await expect(await tileMenuEntry(tile(page), 'History')).toBeVisible();
  // Exactly the two starts the clicks made.
  expect(started(runner).map((t) => t.type)).toEqual(['connect-start', 'job-start']);
});

test('a secret\'s step: the settings\' field, done once the workspace says the secret is set', async ({ world }) => {
  const manifest = {
    ...MANIFEST,
    refresh: { command: './refresh.py', every: '30m', secrets: ['EXAMPLE_EMAIL'] },
    setup: [{ id: 'email', title: 'Enter the address you sign in with', does: 'secret:EXAMPLE_EMAIL' }, ...MANIFEST.setup],
  };
  const { page, runner } = await ready(world, 'secret', { files: () => files(manifest) });
  await page.goto('/');
  const first = steps(card(page)).nth(0);
  await expect(first).toHaveAttribute('data-next', '');
  await expect(first).toContainText('EXAMPLE_EMAIL');
  await inBoth(page, 'setup-secret', tile(page));
  const field = first.getByLabel('Value of EXAMPLE_EMAIL');
  await expect(field).toHaveAttribute('type', 'password');
  await field.fill('ada@example.org');
  await first.getByRole('button', { name: 'Set' }).click();
  await expect(first).toHaveAttribute('data-state', 'done');
  expect(runner.secrets.get('EXAMPLE_EMAIL')?.value).toBe('ada@example.org');
  await expect(steps(card(page)).nth(1)).toHaveAttribute('data-next', '');
  // Nothing of the value is on the page.
  expect(await page.content()).not.toContain('ada@example.org');
});

test('a step that waits for an iPhone: the address, what the iPhone does with it, and what it sent goes to the script, which says the step is done', async ({ world }) => {
  const manifest = {
    ...MANIFEST,
    refresh: { command: './refresh.py', every: '6h', receives: 'apple-health' },
    setup: [{ id: 'phone', title: 'Send your health data from the iPhone', does: 'receive' }],
  };
  const { page } = await ready(world, 'phone', {
    files: () => files(manifest),
    async onRefresh(widget, runner, sent) {
      if (sent !== undefined) await runner.putData(widget, { setup: { phone: true }, days: JSON.parse(sent).days });
      return { ok: true };
    },
  });
  await page.goto('/');
  const step = steps(card(page)).nth(0);
  await expect(step).toContainText('Anyone who knows this address can change what the tile shows');
  // What one agrees to stands there before the address is made.
  await expect(step.getByTestId('health-consent')).toContainText('By pressing “Create address” you agree to that.');
  await inBoth(page, 'setup-phone-consent', tile(page));
  await step.getByRole('button', { name: 'Create address' }).click();
  await expect(step.getByTestId('health-consent')).toHaveCount(0);
  const url = await step.getByLabel('Push address').inputValue();
  expect(url).toMatch(/\/api\/push\/[A-Za-z0-9_-]{43}$/);
  // On a computer it says where to go on, and on the iPhone there is what sets its app up.
  await expect(step).toContainText('Open your board on the iPhone that has the health data.');
  await expect(step.getByRole('link')).toHaveCount(0);
  await inBoth(page, 'setup-phone-computer', tile(page));
  await page.addInitScript(() => Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15' }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(step.getByRole('link', { name: 'Get the app' })).toHaveAttribute('href', 'https://apps.apple.com/app/id1115567069');
  for (const [name, kind] of [['Send health values', 'healthmetrics'], ['Send workouts', 'workouts']] as const) {
    const link = new URL((await step.getByRole('link', { name }).getAttribute('href'))!);
    expect([link.protocol, link.host, link.searchParams.get('url'), link.searchParams.get('datatype'), link.searchParams.get('enabled')]).toEqual(['com.healthexport:', 'automation', url, kind, 'true']);
  }
  expect(await step.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await inBoth(page, 'setup-phone-iphone', tile(page));

  expect((await fetch(url, { method: 'POST', body: JSON.stringify({ days: [1, 2] }) })).status).toBe(204);
  await expect(card(page)).toHaveCount(0);
  await expect(frame(page, 'sync').locator('#page')).toHaveText('2 days');
  // For another iPhone, or to end the address: it all stands in the tile's own window too.
  await (await tileMenuEntry(tile(page), 'History')).click();
  await page.getByRole('button', { name: 'Push address' }).click();
  const dialog = page.getByRole('dialog', { name: 'Push address of “Example Sync”' });
  await expect(dialog.getByRole('link', { name: 'Send workouts' })).toBeVisible();
  await expect(dialog.getByTestId('push-used')).toContainText('Last used');
  await inBoth(page, 'push-address-iphone', dialog);
  // Whoever ended the address is asked anew before the next one.
  await expect(dialog.getByTestId('health-consent')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Revoke' }).click();
  await dialog.getByRole('group', { name: 'Revoke the push address?' }).getByRole('button', { name: 'Revoke' }).click();
  await expect(dialog.getByTestId('health-consent')).toContainText('Health data is specially protected.');
});

test('a tile that names a project: being set up, failed with the runner\'s sentence and the way to the settings, then ready', async ({ world, server }) => {
  const manifest = { ...MANIFEST, project: 'example_sync' };
  const { page, runner } = await ready(world, 'proj', { files: () => files(manifest) });
  const call = (method: string, path: string, body: unknown) =>
    fetch(`${runner.hubUrl}${path}`, { method, headers: { authorization: `Bearer ${runner.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const lock = `example-sync==1.0.0 --hash=sha256:${H('a')}\n`;
  const asked = await call('POST', '/api/workspace/projects/requests', { kind: 'add', source: 'packages', name: 'example_sync', package: 'example-sync', lock, hosts: ['connect.example.org'], purpose: 'Syncs Example' });
  expect(asked.status).toBe(201);
  const { id } = (await asked.json()) as { id: string };
  await page.goto('/');
  expect(await apiCall(page, server, 'POST', `/api/projects/requests/${id}/approve`)).toBe(202);
  expect((await call('POST', `/api/workspace/projects/requests/${id}/done`, { ok: true })).status).toBe(200);
  const report = (state: string, message: string | null) => call('PUT', '/api/workspace/projects/state', { projects: [{ name: 'example_sync', state, commit: null, lock: null, env: 'python', message }] });
  expect((await report('building', null)).status).toBe(200);

  await page.reload();
  const line = card(page).locator('.tile-setup-project');
  await expect(line).toHaveText(/The packages for this tile are being installed\./);
  await expect(steps(card(page)).nth(0)).toHaveAttribute('data-state', 'blocked');
  await expect(steps(card(page)).nth(0)).toContainText('Possible once the program for this tile is ready.');
  await expect(steps(card(page)).nth(0).getByRole('button')).toHaveCount(0);

  expect((await report('failed', 'pip could not install example-sync 1.0.0')).status).toBe(200);
  await expect(line).toHaveText(/The program for this tile couldn’t be set up: pip could not install example-sync 1\.0\.0/);
  await inBoth(page, 'setup-project-failed', tile(page));
  await line.getByRole('button', { name: 'Open projects in the settings' }).click();
  const settings = page.locator('dialog.settings-dialog');
  await expect(settings.locator('nav.settings-nav').getByRole('link', { name: 'Projects' })).toHaveAttribute('aria-current', 'page');
  await settings.getByRole('button', { name: 'Close' }).first().click();

  expect((await report('ready', null)).status).toBe(200);
  await expect(line).toHaveText(/The packages for this tile are ready\./);
  await expect(steps(card(page)).nth(0).getByRole('button', { name: 'Connect' })).toBeVisible();
  expect(started(runner)).toEqual([]);
});

test('a step that sets the project\'s settings: the form in the card, the required one first; done as the hub knows it, never by the tile\'s data; a new required setting opens it again', async ({ world, server }) => {
  test.setTimeout(90_000);
  const manifest = { ...MANIFEST, project: 'example_sync', setup: [{ id: 'choose', title: 'Choose your sports and where you train', does: 'settings' }, ...MANIFEST.setup] };
  const { page, runner } = await ready(world, 'sets', { files: () => files(manifest) });
  const call = (method: string, path: string, body: unknown) =>
    fetch(`${runner.hubUrl}${path}`, { method, headers: { authorization: `Bearer ${runner.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const lock1 = `example-sync==1.0.0 --hash=sha256:${H('a')}\n`;
  const lock2 = `example-sync==1.1.0 --hash=sha256:${H('b')}\n`;
  const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
  const agree = async (lock: string, from: string | null) => {
    const asked = await call('POST', '/api/workspace/projects/requests', { kind: from ? 'update' : 'add', source: 'packages', name: 'example_sync', package: 'example-sync', lock, hosts: ['connect.example.org'], purpose: 'Syncs Example', ...(from ? { fromLock: sha(from) } : {}) });
    expect(asked.status).toBe(201);
    const { id } = (await asked.json()) as { id: string };
    expect(await apiCall(page, server, 'POST', `/api/projects/requests/${id}/approve`)).toBe(202);
    expect((await call('POST', `/api/workspace/projects/requests/${id}/done`, { ok: true })).status).toBe(200);
  };
  const sports = { env: 'EXAMPLE_SPORTS', type: 'choices', default: 'run', label: 'Sports', choices: [{ value: 'run', label: 'Running' }, { value: 'ride', label: 'Cycling' }] };
  const home = { env: 'EXAMPLE_HOME', type: 'text', label: 'Where you usually train', help: 'A place name.' };
  const more = { env: 'EXAMPLE_PER_PASS', type: 'number', default: 10, min: 0, max: 50, advanced: true, label: 'Feeds per pass' };
  const read = async (lock: string, optional: unknown[]) =>
    expect(
      (await call('PUT', '/api/workspace/projects/state', { projects: [{ name: 'example_sync', state: 'ready', commit: null, lock: sha(lock), env: 'python', message: null, contract: { lock: sha(lock), found: true, problem: null, settings: { optional }, settingsProblem: null, commands: null, commandsProblem: null } }] })).status,
    ).toBe(200);
  await page.goto('/');
  await agree(lock1, null);
  await read(lock1, [sports, home, more]);
  // The tile's data says the step is done: it is not, for the hub knows nothing set.
  await runner.putData('sync', { setup: { choose: true } });
  await page.reload();
  const first = steps(card(page)).nth(0);
  await expect(card(page).getByRole('heading', { name: /^Set-up/ })).toContainText('0 of 3 done');
  await expect(first).toHaveAttribute('data-next', '');
  const form = first.getByTestId('project-settings-form');
  // The required one first, then the rest, "More settings" folded.
  await expect(form.locator('.project-settings-rows').first().locator('[data-setting]')).toHaveCount(2);
  await expect(form.locator('.project-settings-rows').first().locator('[data-setting]').first()).toHaveAttribute('data-setting', 'EXAMPLE_HOME');
  await expect(form.getByLabel('Feeds per pass')).toBeHidden();
  await expect(form.getByText('More settings')).toBeVisible();
  if (SHOTS) await tile(page).screenshot({ path: path.join(SHOTS, 'settings3-setup-step-desktop.png'), animations: 'disabled' });
  // Saved without the required value: refused under its field, the step stays open.
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.locator('[data-setting="EXAMPLE_HOME"] .project-setting-problem')).toHaveText('Enter something here.');
  await expect(first).toHaveAttribute('data-next', '');
  await form.getByLabel('Where you usually train').fill('Lisbon');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(first).toHaveAttribute('data-state', 'done');
  await expect(steps(card(page)).nth(1)).toHaveAttribute('data-next', '');
  await expect(card(page).getByRole('heading', { name: /^Set-up/ })).toContainText('1 of 3 done');

  // An update declares a new required setting: the step opens again.
  await agree(lock2, lock1);
  await read(lock2, [sports, home, more, { env: 'EXAMPLE_GOAL', type: 'text', label: 'Your goal' }]);
  await expect(first).toHaveAttribute('data-next', '');
  await expect(first.getByLabel('Your goal')).toHaveValue('');
  await first.getByLabel('Your goal').fill('A marathon');
  await first.getByRole('button', { name: 'Save' }).click();
  await expect(first).toHaveAttribute('data-state', 'done');

  // A phone's width: the card's form fits.
  await agree(lock1, lock2);
  await read(lock1, [sports, home, more, { env: 'EXAMPLE_LEVEL', type: 'choice', label: 'Level', choices: [{ value: 'easy', label: 'Easy' }, { value: 'hard', label: 'Hard' }] }]);
  await expect(first).toHaveAttribute('data-next', '');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(first.getByLabel('Level')).toBeVisible();
  expect(await first.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  if (SHOTS) await tile(page).screenshot({ path: path.join(SHOTS, 'settings3-setup-step-390.png'), animations: 'disabled' });
  expect(started(runner)).toEqual([]);
});

test('a small tile: one line with the count, and the steps in a dialog', async ({ world }) => {
  const { page, runner } = await ready(world, 'small', { files: () => files(MANIFEST, { w: 3, h: 2 }) });
  await runner.putData('sync', { setup: { signin: true } });
  await page.goto('/');
  await expect(card(page)).toHaveText(/Set-up: 1 of 2 done/);
  await expect(steps(card(page))).toHaveCount(0);
  await card(page).getByRole('button', { name: 'Show the steps' }).click();
  const dialog = page.getByRole('dialog', { name: 'Set-up of Example Sync' });
  await expect(steps(dialog)).toHaveCount(2);
  await expect(steps(dialog).nth(1)).toHaveAttribute('data-next', '');
  await expect(steps(dialog).nth(1).getByRole('button', { name: 'Start' })).toBeVisible();
  await inBoth(page, 'setup-small', tile(page));
  await inBoth(page, 'setup-dialog', dialog);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(card(page).getByRole('button', { name: 'Show the steps' })).toBeFocused();
});

test('a set-up of one step is that step alone: no count, and its button says what it does', async ({ world }) => {
  const manifest = { ...MANIFEST, connect: { command: './connect.py', title: 'Connect Example' }, setup: [{ id: 'signin', title: 'Your runs come from Example', does: 'connect' }] };
  const { page } = await ready(world, 'one', { files: () => files(manifest) });
  await page.goto('/');
  await expect(card(page).getByRole('heading')).toHaveText(['Your runs come from Example']);
  await expect(card(page).getByRole('button', { name: 'Connect Example' })).toBeVisible();
  await expect(card(page)).not.toContainText(/done|a few steps|Next step/);
  // It has the whole width, where a step of several has its number beside it.
  expect(await card(page).locator('.first-step').evaluate((step) => step.querySelector('.first-step-main')!.clientWidth / step.clientWidth)).toBeGreaterThan(0.95);
  await inBoth(page, 'setup-one', tile(page));
});

test('in German', async ({ world, server }) => {
  const { page, runner } = await ready(world, 'deu');
  await runner.putData('sync', { setup: { signin: true } });
  await page.goto('/');
  // A new account has no language, and the first page that learns so saves the browser's: German is
  // chosen after that, or the page's own save could come second and win.
  await expect.poll(async () => ((await (await page.request.get(`${server.url}/api/me`)).json()) as { language: string | null }).language).toBe('en');
  expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  await page.reload();
  const german = card(page);
  await expect(german.getByRole('heading', { name: new RegExp(`^${G('Set-up')}`) })).toContainText(G('{done} of {n} done', { done: '1', n: '2' }));
  await expect(german).toContainText(G('This tile needs a few steps from you. Each one starts only when you press its button.'));
  const list = german.getByRole('list', { name: G('Steps') }).getByRole('listitem');
  await expect(list.nth(0)).toContainText(G('Done#step'));
  await expect(list.nth(1)).toContainText(G('Next step'));
  await expect(list.nth(1).getByRole('button', { name: G('Start') })).toBeVisible();
  await expect(german.getByRole('button', { name: G('Show the tile') })).toBeVisible();
});

test('a public link shows the tile\'s page, never its set-up', async ({ world }) => {
  const { page, runner } = await ready(world, 'pub');
  await runner.putData('sync', { setup: {} });
  await page.goto('/');
  await expect(card(page)).toBeVisible();
  const made = await page.request.fetch('/api/shares/sync/public-link', { method: 'POST', headers: { origin: runner.hubUrl } });
  expect(made.status()).toBe(201);
  const { url } = (await made.json()) as { url: string };
  const stranger = await world.anonymous();
  await stranger.goto(url);
  await expect(stranger.locator('.public-title')).toHaveText('Example Sync');
  await expect(stranger.frameLocator('.tile-public iframe').locator('#page')).toHaveText('Nothing imported yet.');
  await expect(stranger.getByTestId('tile-setup')).toHaveCount(0);
  await expect(stranger.getByText('Set-up')).toHaveCount(0);
});
