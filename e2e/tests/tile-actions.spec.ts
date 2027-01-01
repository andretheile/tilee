// A tile whose buttons do something at a service (`actions` in widget.json), as its person meets it: they wait for one yes,
// which says what they may do; a press then reaches the tile's script and its answer the tile; what changes something
// goes on after a press alone; they can be switched off, and are asked for again when they want more. Nobody else has
// them, neither one it is shared with nor a stranger with a link. And a tile's own buttons for its refresh and its jobs.
//
// The tile is the builder's example, examples/remote. With SHOTS_DIR set, the tests also leave screenshots there.

import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { ActionAnswer, FakeRunner, Trigger } from '../support/fake-runner.ts';
import { G } from '../support/german.ts';
import { TEMPLATE_WORKSPACE } from '../support/hub.ts';
import { tileMenuEntry, workspaceOffline } from '../support/menu.ts';
import { apiCall, boardFiles, claudeReady, expect, frame, pinned, test, type UserOptions, type World } from '../support/server.ts';

const SHOTS = process.env.SHOTS_DIR;

async function inBoth(page: Page, name: string, target: Locator | Page) {
  if (!SHOTS) return;
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await target.screenshot({ path: path.join(SHOTS, `${name}-${scheme}.png`), animations: 'disabled' });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

const example = (file: string) => fs.readFileSync(path.join(TEMPLATE_WORKSPACE, 'examples', 'remote', file), 'utf8');
const MANIFEST = JSON.parse(example('widget.json'));

const files = (manifest: Record<string, unknown> = MANIFEST, html = example('index.html')) => ({
  ...boardFiles(1),
  'board.json': JSON.stringify({ version: 1, title: 'Kitchen', pinned: [{ widget: 'music', x: 0, y: 0, w: 4, h: 2 }, { widget: 'echo', x: 4, y: 0, w: 4, h: 2 }] }),
  'widgets/music/index.html': html,
  'widgets/music/widget.json': JSON.stringify(manifest),
});

/** What the service has, as the tile's script would tell of it and change it. */
function service() {
  const player = { playing: true, title: 'Blue in green', by: 'The Examples', volume: 30, speaker: 'kitchen' };
  const onAction = (action: string, input: Record<string, unknown>): ActionAnswer => {
    if (action === 'now') return { answer: player };
    if (action === 'speakers') return { answer: [{ id: 'kitchen', name: 'Kitchen' }, { id: 'bath', name: 'Bath' }] };
    if (action === 'speaker' && input.id === 'bath') return { error: { code: 'failed', message: 'Example Music answered 404 (exited with code 1)' } };
    if (action === 'play') player.playing = input.what === 'play';
    if (action === 'volume') player.volume = input.percent as number;
    return { answer: null };
  };
  return { player, onAction };
}

const ready = (world: World, prefix: string, options: UserOptions = {}) => claudeReady(world, prefix, { files: () => files(), onAction: service().onAction, ...options });

const tile = (page: Page) => page.locator(pinned('music'));
const music = (page: Page) => frame(page, 'music');
const waits = (page: Page) => tile(page).getByTestId('tile-actions-wait');
const asked = (page: Page) => page.getByTestId('actions-dialog');
const ran = (runner: FakeRunner, action?: string) => runner.received.filter((t: Trigger) => t.type === 'action-run' && (action === undefined || t.action === action));

async function allow(page: Page) {
  await waits(page).getByRole('button', { name: 'Look and allow' }).click();
  await asked(page).getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(asked(page)).toHaveCount(0);
  await expect(music(page).locator('#title')).toHaveText('Blue in green');
}

test('its buttons wait for one yes that says what they may do; then a press does it, and the answer comes back to the tile', async ({ world }) => {
  const { page, runner } = await ready(world, 'act');
  await expect(waits(page)).toContainText('The buttons of this tile work once you allow them.');
  await expect(music(page).locator('#title')).toHaveText('Not switched on yet');
  await inBoth(page, 'actions-wait', tile(page));
  // A press on a button brings the question up too, and does nothing else.
  await music(page).getByRole('button', { name: 'Next song' }).click();
  const dialog = page.getByRole('dialog', { name: 'What the buttons of “Music” may do' });
  await expect(dialog.getByRole('list', { name: 'They may do this' }).getByRole('listitem')).toHaveText([
    /^See what is playing.*also by itself, while you look at the tile$/,
    /^See your speakers.*also by itself/,
    'Play, pause and skip',
    'Change the volume',
    'Move the music to another speaker',
  ]);
  await expect(dialog).toContainText('api.example.com');
  await expect(dialog).toContainText('Your keys that go along: EXAMPLE_CLIENT_ID, EXAMPLE_REFRESH_TOKEN, EXAMPLE_ACCESS_TOKEN');
  // Not with the second half of a double press.
  await expect(dialog.getByRole('button', { name: 'Allow', exact: true })).toBeEnabled();
  await inBoth(page, 'actions-dialog', dialog);
  await dialog.getByRole('button', { name: 'Not now' }).click();
  expect(ran(runner)).toEqual([]);

  await allow(page);
  await expect(waits(page)).toHaveCount(0);
  await inBoth(page, 'actions-ready', tile(page));
  expect(ran(runner)[0]).toMatchObject({ widget: 'music', action: 'now', input: {}, ms: 10_000, agreed: { hosts: MANIFEST.actions.hosts, secrets: [...MANIFEST.actions.secrets].sort(), actions: { now: true, play: false, volume: false } } });
  await music(page).getByRole('button', { name: 'Pause' }).click();
  await expect(music(page).getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  await expect.poll(() => ran(runner, 'play').map((t) => t.input)).toEqual([{ what: 'pause' }]);
  // It looks once more, and it is so.
  await expect.poll(() => ran(runner, 'now').length).toBe(2);
  await expect(music(page).getByRole('button', { name: 'Play', exact: true })).toBeVisible();
});

test('opened: the volume goes once, when the finger lets go; one that fails is taken back, and the builder finds why', async ({ world }) => {
  const { page, runner } = await ready(world, 'aop');
  await allow(page);
  await tile(page).getByRole('button', { name: 'Open Music', exact: true }).click();
  const opened = page.frameLocator('.tile-sheet [data-widget="music"] iframe');
  const kitchen = opened.getByRole('button', { name: 'Kitchen' });
  await expect(kitchen).toHaveAttribute('aria-pressed', 'true');
  const volume = opened.getByRole('slider', { name: 'Volume' });
  await expect(volume).toHaveValue('30');
  // Nobody is quicker, and the press that opened it is none in it.
  await page.waitForTimeout(700);
  const box = (await volume.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => ran(runner, 'volume').length).toBe(1);
  expect((ran(runner, 'volume')[0]!.input as { percent: number }).percent).toBeGreaterThan(70);
  await opened.getByRole('button', { name: 'Bath' }).click();
  await expect(opened.locator('#said')).toHaveText('That did not work. Try again.');
  await expect(kitchen).toHaveAttribute('aria-pressed', 'true');
  await inBoth(page, 'actions-opened', page);
  const check = await (await page.request.get('/api/check')).json();
  expect(JSON.stringify(check.runtimeErrors)).toContain('Action “speaker” failed: Example Music answered 404');
});

/** Tries once what a page may not: to change something by itself. */
const EAGER = `<!doctype html><html><head><meta charset="utf-8"></head><body><button type="button" id="b">Louder</button><p id="said"></p><script>
  const louder = () => board.run('volume', { percent: 90 }).then(() => 'done', (error) => error.code).then((how) => { document.getElementById('said').textContent += how + ' '; });
  document.getElementById('b').onclick = louder;
  let tried = false;
  board.onActions((state) => { if (state === 'ready' && !tried) { tried = true; louder(); } });
</script></body></html>`;

test('what changes something is done after a press alone, never by the tile itself, and not while the workspace is away', async ({ world, server }) => {
  const { page, runner } = await ready(world, 'apr', { files: () => files(MANIFEST, EAGER) });
  const { digest } = (await (await page.request.get('/api/actions')).json()).tiles[0];
  expect(await apiCall(page, server, 'POST', '/api/widgets/music/actions/allow', { digest })).toBe(200);
  await expect(music(page).locator('#said')).toHaveText('no_press ');
  expect(ran(runner)).toEqual([]);
  await music(page).getByRole('button', { name: 'Louder' }).click();
  await expect(music(page).locator('#said')).toHaveText('no_press done ');
  await runner.disconnect();
  await workspaceOffline(page, true);
  await music(page).getByRole('button', { name: 'Louder' }).click();
  await expect(music(page).locator('#said')).toHaveText('no_press done workspace_away ');
  // Nothing of it is done later.
  await runner.connect();
  await workspaceOffline(page, false);
  await page.waitForTimeout(1500);
  expect(ran(runner)).toHaveLength(1);
});

test('switched off in the tile\'s menu, and on again; asked for once more when it wants more, with what is new marked', async ({ world }) => {
  const { page, runner } = await ready(world, 'aof');
  await allow(page);
  const works = await tileMenuEntry(tile(page), 'Its buttons work', { role: 'menuitemcheckbox' });
  await expect(works).toHaveAttribute('aria-checked', 'true');
  await works.click();
  await expect(music(page).locator('#title')).toHaveText('Switched off');
  await expect(music(page).getByRole('button', { name: 'Pause' })).toBeHidden();
  await (await tileMenuEntry(tile(page), 'What its buttons may do…')).click();
  await expect(asked(page)).toHaveAttribute('data-stand', 'off');
  await asked(page).getByRole('button', { name: 'Switch on' }).click();
  await expect(music(page).locator('#title')).toHaveText('Blue in green');

  // Another look and another script are no question; another address and an action are.
  const upload = (manifest: Record<string, unknown>, html?: string) => runner.uploadSnapshot('draft', files(manifest, html));
  await upload({ ...MANIFEST, title: 'My music' });
  await expect(tile(page).locator('.tile-title')).toHaveText('My music');
  await expect(waits(page)).toHaveCount(0);
  await upload({ ...MANIFEST, actions: { ...MANIFEST.actions, hosts: [...MANIFEST.actions.hosts, 'other.example.net'], can: { ...MANIFEST.actions.can, buy: { title: 'Buy the song' } } } });
  await expect(waits(page)).toContainText('This tile asks for more than you allowed. Its buttons work again once you allow it.');
  await waits(page).getByRole('button', { name: 'Look and allow' }).click();
  await expect(asked(page).locator('[data-action="buy"] .tile-does-new')).toBeVisible();
  await expect(asked(page).locator('.tile-does-new')).toHaveCount(1);
  await expect(asked(page)).toContainText('other.example.net');
  await inBoth(page, 'actions-more', asked(page));
});

test('nobody it is shared with and no stranger has its buttons or what they tell', async ({ world, server }) => {
  const { page, runner, handle } = await ready(world, 'ash');
  await allow(page);
  expect(await apiCall(page, server, 'PUT', '/api/shares/music', { lists: [], instance: 'view' })).toBe(200);
  const link = (await (await page.request.fetch('/api/shares/music/public-link', { method: 'POST', headers: { origin: server.url } })).json()) as { url: string };
  const before = ran(runner).length;

  const bob = await world.user('asb', { name: 'Bob Example' });
  await bob.page.goto(`/shared/${handle}/music`);
  const theirs = bob.page.frameLocator(`.tile-sheet [data-widget="@${handle}/music"] iframe`);
  await expect(theirs.getByText('Only the owner of this tile sees what plays.')).toBeVisible();
  await expect(theirs.getByRole('button')).toHaveCount(0);
  const stranger = await world.anonymous();
  await stranger.goto(new URL(link.url).pathname);
  await expect(stranger.frameLocator('iframe').getByText('Only the owner of this tile sees what plays.')).toBeVisible();
  // Asked for by hand, there is no such thing for them either.
  expect(await apiCall(bob.page, server, 'POST', '/api/widgets/music/actions/play/run', { input: { what: 'pause' } })).toBe(404);
  expect(ran(runner).filter((t) => t.action !== 'now')).toHaveLength(0);
  expect(before).toBeGreaterThan(0);
});

test('on a wall they work once allowed; the question itself is for another screen', async ({ world }) => {
  const { page, runner } = await ready(world, 'awa', { viewport: { width: 1024, height: 768 } });
  await page.goto('/?wall=1');
  await expect(waits(page)).toBeVisible();
  await expect(waits(page).getByRole('button')).toHaveCount(0);
  await music(page).getByRole('button', { name: 'Next song' }).click();
  await page.waitForTimeout(500);
  await expect(asked(page)).toHaveCount(0);
  await page.goto('/?wall=0');
  await allow(page);
  await page.goto('/?wall=1');
  await expect(music(page).locator('#title')).toHaveText('Blue in green');
  await inBoth(page, 'actions-wall', page);
  await music(page).getByRole('button', { name: 'Pause' }).click();
  await expect.poll(() => ran(runner, 'play').length).toBe(1);
});

const SYNC = `<!doctype html><html><head><meta charset="utf-8"></head><body><button type="button" id="sync" hidden>Sync now</button><button type="button" id="import" hidden>Import</button><p id="said"></p><script>
  const $ = (id) => document.getElementById(id);
  const start = (what) => board.start(what).then(() => 'begun', (error) => error.code).then((how) => { $('said').textContent += how + ' '; });
  board.onData(() => { $('sync').hidden = !board.canStart('refresh'); $('import').hidden = !board.canStart('job:import'); if (!$('said').textContent) start('refresh'); });
  $('sync').onclick = () => start('refresh');
  $('import').onclick = () => start('job:import');
</script></body></html>`;

test('a tile\'s own buttons start its refresh and open the window with its job, at a press alone and without a question', async ({ world, server }) => {
  const manifest = { version: 1, title: 'Runs', size: { w: 4, h: 3 }, refresh: { command: './refresh.mjs', every: '1h' }, jobs: { import: { command: './import.mjs', title: 'Import everything' } } };
  const { page, runner, handle } = await ready(world, 'asy', { files: () => files(manifest, SYNC) });
  const refreshes = () => runner.received.filter((t) => t.type === 'refresh').length;
  await expect(waits(page)).toHaveCount(0);
  await expect(music(page).locator('#said')).toHaveText('no_press ');
  const before = refreshes();
  await music(page).getByRole('button', { name: 'Sync now' }).click();
  await expect(music(page).locator('#said')).toHaveText('no_press begun ');
  await expect.poll(refreshes).toBe(before + 1);
  await music(page).getByRole('button', { name: 'Import' }).click();
  const jobs = page.getByRole('dialog', { name: 'Jobs of Runs' });
  await expect(jobs.locator('[data-job="import"]')).toBeVisible();
  expect(runner.received.filter((t) => t.type === 'job-start')).toHaveLength(0);
  await jobs.getByRole('button', { name: 'Start' }).click();
  expect(await runner.waitForTrigger('job-start')).toMatchObject({ widget: 'music', job: 'import' });

  // Whoever it is shared with has neither.
  expect(await apiCall(page, server, 'PUT', '/api/shares/music', { lists: [], instance: 'view' })).toBe(200);
  const bob = await world.user('asz', { name: 'Bob Example' });
  await bob.page.goto(`/shared/${handle}/music`);
  const theirs = bob.page.frameLocator(`.tile-sheet [data-widget="@${handle}/music"] iframe`);
  await expect(theirs.locator('#said')).toHaveText('not_here ');
  await expect(theirs.getByRole('button')).toHaveCount(0);
});

test('in German, on a phone', async ({ world, server }) => {
  const { page } = await ready(world, 'ade', { viewport: { width: 390, height: 844 }, touch: true });
  expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'de' })).toBeLessThan(300);
  await page.reload();
  await waits(page).getByRole('button', { name: G('Look and allow') }).tap();
  await expect(asked(page)).toContainText(G('They may do this'));
  await inBoth(page, 'actions-phone-de', page);
  await asked(page).getByRole('button', { name: G('Allow'), exact: true }).tap();
  await expect(music(page).locator('#title')).toHaveText('Blue in green');
  await inBoth(page, 'actions-phone-ready-de', page);
  await music(page).getByRole('button', { name: 'Pause' }).tap();
  await expect(music(page).getByRole('button', { name: 'Play', exact: true })).toBeVisible();
});
