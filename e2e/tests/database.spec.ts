// A database, a file space and jobs per workspace, end to end, with the
// fake runner's tables in memory: a widget asks its named query through the shell on the owner's
// board, for someone it is shared with and on a public link, and gets the last answer, said to be
// old, while the workspace is away; the settings show the tables and the allowance; the tile starts,
// follows and stops a job; and the builder's request to start one waits under its answer for the
// user's "Start" or "Not now".
//
// With SHOTS_DIR set, the tests also leave screenshots there (light, dark, phone width).

import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { AgentState, FakeDatabase, FakeRunner, Trigger } from '../support/fake-runner.ts';
import { apiCall, boardFiles, claudeReady, expect, frame, pinned, test, type UserOptions, type World } from '../support/server.ts';
import { accountMenu, openSetting, openSettings, settingsList } from '../support/menu.ts';

const SHOTS = process.env.SHOTS_DIR;

async function shot(page: Page, name: string, target?: Locator | Page) {
  if (!SHOTS) return;
  await (target ?? page).screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}

async function inBoth(page: Page, name: string, target?: Locator | Page) {
  await shot(page, `${name}-light`, target);
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, `${name}-dark`, target);
  await page.emulateMedia({ colorScheme: 'light' });
}

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

const DATABASE: FakeDatabase = {
  tables: {
    weekly: {
      columns: [
        { name: 'week', type: 'date' },
        { name: 'km', type: 'float8' },
        { name: 'runs', type: 'int4' },
      ],
      rows: [
        ['2026-11-02', 38.4, 4],
        ['2026-11-09', 44.1, 5],
        ['2026-11-16', 51.0, 5],
        ['2026-11-23', 47.6, 4],
      ],
    },
    activities: {
      columns: [
        { name: 'id', type: 'int8' },
        { name: 'local_date', type: 'date' },
        { name: 'type', type: 'text' },
        { name: 'distance_m', type: 'float8' },
        { name: 'avg_hr', type: 'float4' },
      ],
      rows: Array.from({ length: 40 }, (_, i) => [17_000_000_000 + i, `2026-10-${String((i % 28) + 1).padStart(2, '0')}`, 'running', 8000 + i * 120, 142 + (i % 9)]),
    },
    wellness_daily: {
      columns: [
        { name: 'wake_date', type: 'date' },
        { name: 'sleep_score', type: 'int2' },
        { name: 'resting_hr', type: 'float4' },
      ],
      rows: [['2026-11-26', 84, 47]],
    },
  },
};

/** A widget that asks its query and shows the answer, whether it is fresh or the last one kept, or why it failed. */
const WEEKLY_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
html,body{margin:0}body{padding:8px 14px;font:13px/1.4 var(--board-font);color:var(--board-fg)}
#state{margin:0 0 6px;color:var(--board-muted);font-size:12px}#state[data-stale]{color:var(--board-warning)}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}td{padding:2px 4px;border-bottom:1px solid var(--board-border)}td+td{text-align:right}
button{margin-top:6px;font:inherit}
</style></head><body><p id="state">Asking…</p><table id="rows"></table><button id="again" type="button">Again</button>
<script>
function ask() {
  board.query('weeks', ['2026-11-01']).then(function (answer) {
    var state = document.getElementById('state');
    if (answer.stale) state.setAttribute('data-stale', ''); else state.removeAttribute('data-stale');
    state.textContent = (answer.stale ? 'From ' + answer.asOf + ', the workspace is away' : 'Fresh') + ' · ' + answer.rows.length + ' weeks';
    var table = document.getElementById('rows');
    table.innerHTML = '';
    answer.rows.forEach(function (row) {
      var tr = document.createElement('tr');
      [row[0], row[1] + ' km'].forEach(function (value) { var td = document.createElement('td'); td.textContent = String(value); tr.appendChild(td); });
      table.appendChild(tr);
    });
  }, function (error) {
    document.getElementById('state').textContent = 'Error ' + error.code + ': ' + error.message;
  });
}
board.onData(ask);
document.getElementById('again').addEventListener('click', ask);
</script></body></html>`;

const WEEKLY_MANIFEST = {
  version: 1,
  title: 'Weekly distance',
  size: { w: 6, h: 4 },
  queries: { weeks: { sql: 'select week, km from weekly where week >= $1 order by week', params: ['date'] } },
  jobs: {
    backfill: { command: './backfill.mjs', title: 'Import everything since 2020', secrets: ['GARMIN_TOKEN'], limit: '6h' },
    sync: { command: './sync.mjs', title: 'Sync the last month', limit: '30m' },
  },
};

const files = () => {
  const base = boardFiles(1);
  return {
    ...base,
    'board.json': JSON.stringify({
      version: 1,
      title: 'Running',
      pinned: [
        { widget: 'weekly', x: 0, y: 0, w: 6, h: 4 },
        { widget: 'echo', x: 6, y: 0, w: 4, h: 2 },
      ],
    }),
    'widgets/weekly/index.html': WEEKLY_HTML,
    'widgets/weekly/widget.json': JSON.stringify(WEEKLY_MANIFEST),
  };
};

/** A user whose workspace runs with separate users and has a database. */
async function ready(world: World, prefix: string, options: UserOptions = {}, viewport?: { width: number; height: number }) {
  return claudeReady(world, prefix, { files: () => files(), database: DATABASE, ...(viewport ? { viewport } : {}), ...options });
}

const weekly = (page: Page) => frame(page, 'weekly');

test('a widget asks its query on the owner\'s board, for someone it is shared with and on a public link, and shows the last answer while the workspace is away', async ({ world, server }) => {
  test.setTimeout(60_000);
  const { page, runner, handle } = await ready(world, 'qry');
  await expect(weekly(page).locator('#state')).toHaveText('Fresh · 4 weeks');
  await expect(weekly(page).locator('#rows tr')).toHaveCount(4);
  await expect(weekly(page).locator('#rows tr').first()).toHaveText('2026-11-0238.4 km');
  const asked = runner.received.filter((t: Trigger) => t.type === 'db-query');
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({ sql: WEEKLY_MANIFEST.queries.weeks.sql, params: ['2026-11-01'], limits: { ms: 5000, rows: 5000, bytes: 1048576 } });
  await inBoth(page, 'query-tile', page.locator(pinned('weekly')));

  // Shared with everyone on the server: Bob's board asks through his own path, the same answer.
  expect(await apiCall(page, server, 'PUT', '/api/shares/weekly', { lists: [], instance: 'view' })).toBe(200);
  const bob = await world.user('qrb', { name: 'Bob Example' });
  await bob.page.goto(`/shared/${handle}/weekly`);
  await expect(bob.page.frameLocator(`[data-widget="@${handle}/weekly"] iframe`).locator('#state')).toHaveText('Fresh · 4 weeks');

  // A public link: anybody, through the public path.
  const link = (await (await page.request.fetch(`/api/shares/weekly/public-link`, { method: 'POST', headers: { origin: server.url } })).json()) as { url: string };
  const stranger = await world.anonymous();
  await stranger.goto(new URL(link.url).pathname);
  await expect(stranger.frameLocator('iframe').locator('#state')).toHaveText('Fresh · 4 weeks');

  // The workspace goes away: once the answer in memory is older than 10 seconds, the widget gets
  // the last answer kept, with its time, instead of an error.
  await runner.disconnect();
  await expect(page.locator('.ws-offline')).toBeVisible();
  await page.waitForTimeout(10_500);
  await weekly(page).getByRole('button', { name: 'Again' }).click();
  await expect(weekly(page).locator('#state')).toHaveText(/^From \d{4}-\d\d-\d\dT[\d:.]+Z, the workspace is away · 4 weeks$/);
  await expect(weekly(page).locator('#rows tr')).toHaveCount(4);
  await inBoth(page, 'query-tile-stale', page.locator(pinned('weekly')));
});

/**
 * The same query, and what the widget heard: how often its onData
 * handler ran, how many answers it got, and a write it makes with board.update.
 */
const COUNTED_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body>
<p id="state">Asking…</p><p id="heard">0</p><p id="answers">0</p><p id="saved"></p>
<button id="again" type="button">Again</button><button id="save" type="button">Save</button><button id="other" type="button">Other</button>
<script>
var heard = 0, answers = 0;
function ask() {
  board.query('weeks', ['2026-11-01']).then(function (answer) {
    answers += 1;
    document.getElementById('answers').textContent = String(answers);
    document.getElementById('state').textContent = (answer.stale ? 'Stale' : 'Fresh') + ' · ' + answer.rows.length + ' weeks';
  }, function (error) {
    document.getElementById('state').textContent = 'Error ' + error.code;
  });
}
board.onData(function () { heard += 1; document.getElementById('heard').textContent = String(heard); ask(); });
document.getElementById('again').addEventListener('click', ask);
// A question nobody asked before: with the workspace away, no stored answer, so an error.
document.getElementById('other').addEventListener('click', function () {
  board.query('weeks', ['2026-11-09']).then(function () {}, function (error) {
    document.getElementById('state').textContent = 'Error ' + error.code;
  });
});
document.getElementById('save').addEventListener('click', function () {
  board.update(function (d) { return { n: ((d && d.n) || 0) + 1 }; }).then(
    function (v) { document.getElementById('saved').textContent = 'saved ' + v.n; },
    function (e) { document.getElementById('saved').textContent = 'failed: ' + e.message; });
});
</script></body></html>`;

const countedFiles = () => ({ ...files(), 'widgets/weekly/index.html': COUNTED_HTML });

/** A widget that writes in its onData handler, on a condition: once, when it has not marked its data yet. */
const MARKING_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body>
<p id="state">Asking…</p><p id="heard">0</p>
<script>
var heard = 0;
board.onData(function (data) {
  heard += 1;
  document.getElementById('heard').textContent = String(heard);
  if (!data || !data.seen) board.setData({ seen: true });
  board.query('weeks', ['2026-11-01']).then(function (answer) {
    document.getElementById('state').textContent = (answer.stale ? 'Stale' : 'Fresh') + ' · ' + answer.rows.length + ' weeks';
  });
});
</script></body></html>`;
const dbQueries = (runner: FakeRunner) => runner.received.filter((t: Trigger) => t.type === 'db-query').length;

/** The workspace goes away; once the hub's memory of the answer is older than 10 seconds, the tile asks and is told "stale". */
async function goneStale(page: Page, runner: FakeRunner): Promise<void> {
  await runner.disconnect();
  await expect(page.locator('.ws-offline')).toBeVisible();
  await page.waitForTimeout(10_500);
  await weekly(page).getByRole('button', { name: 'Again' }).click();
  await expect(weekly(page).locator('#state')).toHaveText('Stale · 4 weeks');
}

test('a tile on its account\'s board that was told "stale" asks again by itself once the runner is back, once', async ({ world }) => {
  test.setTimeout(60_000);
  const { page, runner } = await ready(world, 'qbk', { files: () => countedFiles() });
  const tile = weekly(page);
  await expect(tile.locator('#state')).toHaveText('Fresh · 4 weeks');
  await expect(tile.locator('#heard')).toHaveText('1');
  await goneStale(page, runner);
  const asked = dbQueries(runner);
  // The runner connects again: the tile hears of its data once more, asks, and is fresh, without a press.
  await runner.connect();
  await expect(page.locator('.ws-offline')).toHaveCount(0);
  await expect(tile.locator('#state')).toHaveText('Fresh · 4 weeks');
  await expect(tile.locator('#heard')).toHaveText('2');
  // Exactly one more query, and no more after it.
  await page.waitForTimeout(2000);
  expect(dbQueries(runner)).toBe(asked + 1);
  await expect(tile.locator('#heard')).toHaveText('2');
});

test('on its account\'s board, a tile whose answer after the reconnect is stale again (the database does not answer yet) asks again 2 minutes later', async ({ world }) => {
  test.setTimeout(90_000);
  const weeks = { columns: [{ name: 'week', type: 'date' }, { name: 'km', type: 'float8' }], rows: DATABASE.tables.weekly!.rows.map((row) => [row[0], row[1]]), more: false };
  let starting = false;
  // A runner connects before its database answers: its first question then is "unavailable".
  const onQuery = () => {
    if (!starting) return weeks;
    starting = false;
    return { error: { code: 'unavailable', message: 'The database is starting; ask again in a moment.' } };
  };
  const { page, runner } = await world.user('qdb', { name: 'Ada Example', files: () => countedFiles(), database: DATABASE, onQuery });
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  await runner.reportSecrets(true);
  expect((await page.request.fetch('/api/agents/active', { method: 'PUT', headers: { origin: runner.hubUrl }, data: { agent: 'claude' } })).status()).toBe(200);
  await page.clock.install();
  await page.goto('/');
  const tile = weekly(page);
  await expect(tile.locator('#state')).toHaveText('Fresh · 4 weeks');
  await goneStale(page, runner);
  starting = true;
  await runner.connect();
  await expect(page.locator('.ws-offline')).toHaveCount(0);
  // Told at the reconnect, it asks: the database is not there yet, the stored answer again.
  await expect(tile.locator('#heard')).toHaveText('2');
  await expect(tile.locator('#answers')).toHaveText('3');
  await expect(tile.locator('#state')).toHaveText('Stale · 4 weeks');
  // Two minutes later it is told once more, and is fresh.
  await page.clock.fastForward(2 * 60_000 - 1000);
  await page.clock.fastForward(1000);
  await expect(tile.locator('#state')).toHaveText('Fresh · 4 weeks');
  await expect(tile.locator('#heard')).toHaveText('3');
  // Fresh: nothing more.
  await page.clock.fastForward(2 * 60_000 - 1000);
  await page.clock.fastForward(1000);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await expect(tile.locator('#heard')).toHaveText('3');
});

test('on its account\'s board, the tries after a reconnect stop when the runner goes away again, and begin anew when it is back', async ({ world }) => {
  test.setTimeout(90_000);
  const weeks = { columns: [{ name: 'week', type: 'date' }, { name: 'km', type: 'float8' }], rows: DATABASE.tables.weekly!.rows.map((row) => [row[0], row[1]]), more: false };
  let starting = false;
  const onQuery = () => {
    if (!starting) return weeks;
    starting = false;
    return { error: { code: 'unavailable', message: 'The database is starting; ask again in a moment.' } };
  };
  const { page, runner } = await world.user('qgo', { name: 'Ada Example', files: () => countedFiles(), database: DATABASE, onQuery });
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  await runner.reportSecrets(true);
  expect((await page.request.fetch('/api/agents/active', { method: 'PUT', headers: { origin: runner.hubUrl }, data: { agent: 'claude' } })).status()).toBe(200);
  await page.clock.install();
  await page.goto('/');
  const tile = weekly(page);
  await expect(tile.locator('#state')).toHaveText('Fresh · 4 weeks');
  await goneStale(page, runner);
  // Back, before its database answers: told, and the answer is stale again.
  starting = true;
  await runner.connect();
  await expect(tile.locator('#heard')).toHaveText('2');
  await expect(tile.locator('#answers')).toHaveText('3');
  await expect(tile.locator('#state')).toHaveText('Stale · 4 weeks');
  // The runner goes away again before the next try: the page asks for nothing while it is away.
  await runner.disconnect();
  await expect(page.locator('.ws-offline')).toBeVisible();
  for (let n = 0; n < 2; n++) {
    await page.clock.fastForward(2 * 60_000 - 1000);
    await page.clock.fastForward(1000);
  }
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await expect(tile.locator('#heard')).toHaveText('2');
  await expect(tile.locator('#answers')).toHaveText('3');
  // It is back: the tries begin anew, and the tile is fresh.
  await runner.connect();
  await expect(tile.locator('#state')).toHaveText('Fresh · 4 weeks');
  await expect(tile.locator('#heard')).toHaveText('3');
});

test('a write on its way when the runner is back is not disturbed: the tile hears of its data only after it, and the write keeps its base', async ({ world, server }) => {
  test.setTimeout(60_000);
  const { page, runner } = await ready(world, 'qwr', { files: () => countedFiles() });
  const tile = weekly(page);
  await expect(tile.locator('#state')).toHaveText('Fresh · 4 weeks');
  await tile.getByRole('button', { name: 'Save' }).click();
  await expect(tile.locator('#saved')).toHaveText('saved 1');
  await expect(tile.locator('#heard')).toHaveText('2');
  const base = ((await (await page.request.fetch('/api/data/weekly')).json()) as { updatedAt: string }).updatedAt;
  await goneStale(page, runner);
  // The next write waits at the hub's door while the runner comes back.
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const puts: string[] = [];
  await page.route('**/api/data/weekly**', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    puts.push(route.request().url());
    await held;
    await route.continue();
  });
  await tile.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => puts.length).toBe(1);
  await runner.connect();
  await expect(page.locator('.ws-offline')).toHaveCount(0);
  await page.waitForTimeout(1500);
  // The widget holds a write on its way: it is not told anything meanwhile.
  await expect(tile.locator('#heard')).toHaveText('2');
  await expect(tile.locator('#state')).toHaveText('Stale · 4 weeks');
  release();
  // Stored on the version it was based on, without a conflict; the widget hears of its new data once.
  await expect(tile.locator('#saved')).toHaveText('saved 2');
  expect(new URL(puts[0]!).searchParams.get('base')).toBe(base);
  await expect(tile.locator('#heard')).toHaveText('3');
  await expect(tile.locator('#state')).toHaveText('Fresh · 4 weeks');
  await page.waitForTimeout(1000);
  await expect(tile.locator('#heard')).toHaveText('3');
  expect(((await (await page.request.fetch('/api/data/weekly', { headers: { origin: server.url } })).json()) as { data: { n: number } }).data).toEqual({ n: 2 });
});

test('a widget that writes in its onData handler on a condition writes nothing again when it is told of its data again unchanged', async ({ world }) => {
  test.setTimeout(60_000);
  const { page, runner } = await ready(world, 'qmk', { files: () => ({ ...files(), 'widgets/weekly/index.html': MARKING_HTML }) });
  const stored = async () => (await (await page.request.fetch('/api/data/weekly')).json()) as { data: unknown; updatedAt: string | null };
  const tile = weekly(page);
  // Its first data is none: it marks it once, and hears of its own write.
  await expect(tile.locator('#heard')).toHaveText('2');
  await expect(tile.locator('#state')).toHaveText('Fresh · 4 weeks');
  const marked = await stored();
  expect(marked.data).toEqual({ seen: true });
  const puts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api/data/weekly') puts.push(request.url());
  });
  await runner.disconnect();
  await expect(page.locator('.ws-offline')).toBeVisible();
  await page.waitForTimeout(10_500);
  await page.reload();
  await expect(weekly(page).locator('#state')).toHaveText('Stale · 4 weeks');
  await runner.connect();
  // Told of its data again, unchanged: it asks, and writes nothing.
  await expect(weekly(page).locator('#state')).toHaveText('Fresh · 4 weeks');
  await expect(weekly(page).locator('#heard')).toHaveText('2');
  await page.waitForTimeout(1500);
  expect(puts).toEqual([]);
  expect((await stored()).updatedAt).toBe(marked.updatedAt);
});

test('a tile on a public link that was told "stale" asks again every 2 minutes, at most 10 times', async ({ world, server }) => {
  test.setTimeout(120_000);
  const { page, runner } = await ready(world, 'qvw', { files: () => countedFiles() });
  await expect(weekly(page).locator('#state')).toHaveText('Fresh · 4 weeks');
  const link = (await (await page.request.fetch('/api/shares/weekly/public-link', { method: 'POST', headers: { origin: server.url } })).json()) as { url: string };
  await runner.disconnect();
  await expect(page.locator('.ws-offline')).toBeVisible();
  // The hub's memory of the owner's answer is older than 10 seconds: a stranger gets the stored one, stale.
  await page.waitForTimeout(10_500);
  const stranger = await world.anonymous();
  await stranger.clock.install();
  const asked: string[] = [];
  stranger.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/public\/[^/]+\/queries\/weeks$/.test(new URL(request.url()).pathname)) asked.push(request.url());
  });
  await stranger.goto(new URL(link.url).pathname);
  const tile = stranger.frameLocator('iframe');
  await expect(tile.locator('#state')).toHaveText('Stale · 4 weeks');
  await expect(tile.locator('#answers')).toHaveText('1');
  expect(asked).toHaveLength(1);
  // This page knows nothing of the workspace: every 2 minutes the tile hears of its data again and asks.
  // The page's clock goes on in two steps: a jump fires what is due on the clock it started from, and
  // the widget's own 20 seconds for an answer must not pass within it.
  const twoMinutes = async () => {
    await stranger.clock.fastForward(2 * 60_000 - 1000);
    await stranger.clock.fastForward(1000);
  };
  for (let n = 1; n <= 10; n++) {
    await twoMinutes();
    await expect(tile.locator('#answers')).toHaveText(String(1 + n));
    await expect(tile.locator('#heard')).toHaveText(String(1 + n));
  }
  expect(asked).toHaveLength(11);
  // Ten times, and then not until something changes.
  for (let n = 0; n < 3; n++) await twoMinutes();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(asked).toHaveLength(11);
  await expect(tile.locator('#heard')).toHaveText('11');
  // None of it reached the workspace: it was away.
  expect(dbQueries(runner)).toBe(1);
});

test('a tile on a public link whose last answer is an error is not asked again for', async ({ world, server }) => {
  test.setTimeout(90_000);
  const { page, runner } = await ready(world, 'qer', { files: () => countedFiles() });
  await expect(weekly(page).locator('#state')).toHaveText('Fresh · 4 weeks');
  const link = (await (await page.request.fetch('/api/shares/weekly/public-link', { method: 'POST', headers: { origin: server.url } })).json()) as { url: string };
  await runner.disconnect();
  await expect(page.locator('.ws-offline')).toBeVisible();
  await page.waitForTimeout(10_500);
  const stranger = await world.anonymous();
  await stranger.clock.install();
  const asked: string[] = [];
  stranger.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/public\/[^/]+\/queries\/weeks$/.test(new URL(request.url()).pathname)) asked.push(request.url());
  });
  await stranger.goto(new URL(link.url).pathname);
  const tile = stranger.frameLocator('iframe');
  await expect(tile.locator('#state')).toHaveText('Stale · 4 weeks');
  // A question nothing is stored for: 503, the workspace is away. That is its last answer now.
  await stranger.locator('.frame-cover').click();
  await tile.getByRole('button', { name: 'Other' }).click();
  await expect(tile.locator('#state')).toHaveText('Error workspace_offline');
  expect(asked).toHaveLength(2);
  for (let n = 0; n < 3; n++) {
    await stranger.clock.fastForward(2 * 60_000 - 1000);
    await stranger.clock.fastForward(1000);
  }
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(asked).toHaveLength(2);
  await expect(tile.locator('#heard')).toHaveText('1');
});

test('a widget of a workspace without a database says so with a clear code, and the settings say why', async ({ world }) => {
  const { page } = await ready(world, 'qno', { usage: false });
  await expect(weekly(page).locator('#state')).toHaveText(/^Error no_database: this workspace has no database for widgets yet/);
  await openSetting(page, 'Database');
  const dialog = page.locator('dialog.settings-dialog');
  await expect(dialog.locator('.database-reason')).toHaveText('Your workspace has no database yet: its runner needs an update.');
});

test('the settings show the tables with their columns and sizes, and the allowance; over it, a calm warning', async ({ world }) => {
  const { page, runner } = await ready(world, 'dbv');
  // Far from the allowance, the settings' list says nothing of it; the Database entry does.
  await openSettings(page);
  await expect(page.getByRole('navigation', { name: 'Settings' })).toBeVisible();
  await expect(page.getByTestId('workspace-usage')).toHaveCount(0);
  await openSetting(page, 'Database');
  const dialog = page.locator('dialog.settings-dialog');
  await expect(dialog.getByRole('heading', { name: 'Database' })).toBeVisible();
  const tables = dialog.getByRole('list', { name: 'Tables' });
  await expect(tables.locator('.database-table-name')).toHaveText(['weekly', 'activities', 'wellness_daily']);
  await expect(dialog.locator('[data-table="activities"] .database-table-size')).toHaveText(/^about 40 rows · /);
  await expect(dialog.getByRole('list', { name: 'Columns of activities' }).locator('li')).toHaveText(['idint8', 'local_datedate', 'typetext', 'distance_mfloat8', 'avg_hrfloat4']);
  await expect(dialog.getByTestId('allowance')).toContainText('508 MB of 8 GB');
  // Nowhere to type SQL.
  await expect(dialog.locator('.settings-content').locator('textarea, input[type="text"]')).toHaveCount(0);
  expect(runner.received.filter((t: Trigger) => t.type === 'db-info')).toHaveLength(1);
  if (SHOTS) await page.setViewportSize({ width: 1280, height: 1200 });
  await inBoth(page, 'database', dialog);

  // Over the allowance: the settings' list and the view say so, calmly.
  await runner.reportUsage({ files: Math.round(7.6 * 1024 ** 3), database: Math.round(0.7 * 1024 ** 3), limit: 8 * 1024 ** 3, over: true });
  await dialog.getByRole('button', { name: 'Refresh' }).click();
  await expect(dialog.locator('.allowance-over')).toContainText('Your workspace is over its allowance');
  await inBoth(page, 'database-over', dialog.getByTestId('allowance'));
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toBeHidden();
  await expect((await accountMenu(page)).getByTestId('settings-mark')).toBeVisible();
  await openSettings(page);
  await expect(page.getByTestId('workspace-usage')).toContainText('Over the allowance');
  await expect(settingsList(page).getByTestId('mark-database')).toBeVisible();
  await inBoth(page, 'settings-over', settingsList(page));
});

test('a job on the tile: start, progress with the note, stop, the last result, start again; a result put away stays away when the page loads again and on another device', async ({ world }) => {
  const { page, runner, handle } = await ready(world, 'job');
  const tile = page.locator(pinned('weekly'));
  await tile.hover();
  await tile.getByRole('button', { name: 'Jobs of Weekly distance' }).click();
  const list = page.getByRole('dialog', { name: 'Jobs of Weekly distance' });
  await expect(list.locator('.jobs-item-title')).toHaveText(['Import everything since 2020', 'Sync the last month']);
  await expect(list.locator('[data-job="backfill"] .jobs-item-meta')).toHaveText('Not run yet · may run 6 h');
  await inBoth(page, 'job-idle', page);
  await list.locator('[data-job="backfill"]').getByRole('button', { name: 'Start' }).click();
  const started = await runner.waitForTrigger('job-start');
  expect(started).toMatchObject({ widget: 'weekly', job: 'backfill' });

  // Progress with its note.
  expect(await runner.jobEvent(started.id, { progress: 0.4, note: 'Up to March 2023' })).toBe(200);
  const strip = tile.getByTestId('tile-job');
  await expect(strip).toHaveAttribute('data-state', 'running');
  await expect(strip.locator('.tile-job-percent')).toHaveText('40%');
  await expect(strip.locator('.tile-job-note')).toHaveText('Up to March 2023');
  await expect(strip.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
  await inBoth(page, 'job-running', tile);

  // Stop: the runner says it stopped.
  await strip.getByRole('button', { name: 'Stop' }).click();
  await runner.waitForTrigger('job-stop', (t) => t.id === started.id);
  await expect(strip).toHaveAttribute('data-state', 'stopped');
  await expect(strip).toContainText('Import everything since 2020 was stopped.');

  // Start again: this time it finishes.
  await strip.getByRole('button', { name: 'Start again' }).click();
  const second = await runner.waitForTrigger('job-start', (t) => t.id !== started.id);
  await runner.jobEvent(second.id, { done: true, ok: true, message: 'Imported 812 runs.' });
  await expect(strip).toHaveAttribute('data-state', 'done');
  await expect(strip).toContainText('Import everything since 2020 finished: Imported 812 runs.');
  await inBoth(page, 'job-done', tile);

  // The month's sync fails: said so, and it can be started again.
  await tile.hover();
  await tile.getByRole('button', { name: 'Jobs of Weekly distance' }).click();
  await page.getByRole('dialog', { name: 'Jobs of Weekly distance' }).locator('[data-job="sync"]').getByRole('button', { name: 'Start' }).click();
  const third = await runner.waitForTrigger('job-start', (t) => t.job === 'sync');
  await runner.jobEvent(third.id, { done: true, ok: false, message: 'Garmin answered 429: too many requests.' });
  await expect(strip).toHaveAttribute('data-state', 'failed');
  await expect(strip).toContainText('Sync the last month failed: Garmin answered 429: too many requests.');
  await expect(strip.getByRole('button', { name: 'Start again' })).toBeEnabled();
  await inBoth(page, 'job-failed', tile);

  // Another device of the same account shows the result too, until it is put away here: then it goes there without a reload.
  const other = await world.page(handle);
  await other.goto('/');
  const otherStrip = other.locator(pinned('weekly')).getByTestId('tile-job');
  await expect(otherStrip).toHaveAttribute('data-state', 'failed');

  // Put away: gone, and no older result takes its place; still gone once the page has loaded again and knows the jobs.
  await strip.getByRole('button', { name: 'Put this result away' }).click();
  await expect(strip).toHaveCount(0);
  await expect(otherStrip).toHaveCount(0);
  await page.reload();
  await tile.hover();
  await tile.getByRole('button', { name: 'Jobs of Weekly distance' }).click();
  await expect(page.getByRole('dialog', { name: 'Jobs of Weekly distance' }).locator('[data-job="sync"]')).toHaveAttribute('data-state', 'failed');
  await expect(strip).toHaveCount(0);
  // Another device that opens the board afterwards does not show it either.
  const later = await world.page(handle);
  await later.goto('/');
  const laterTile = later.locator(pinned('weekly'));
  await laterTile.hover();
  await laterTile.getByRole('button', { name: 'Jobs of Weekly distance' }).click();
  await expect(later.getByRole('dialog', { name: 'Jobs of Weekly distance' }).locator('[data-job="sync"]')).toHaveAttribute('data-state', 'failed');
  await expect(laterTile.getByTestId('tile-job')).toHaveCount(0);
});

test('a job\'s result that finished goes from its tile after a day by itself; one that failed stays longer', async ({ world }) => {
  const { page, runner } = await ready(world, 'jag');
  await page.clock.install();
  await page.reload();
  const tile = page.locator(pinned('weekly'));
  const strip = tile.getByTestId('tile-job');
  const startFromList = async (job: string) => {
    await tile.hover();
    await tile.getByRole('button', { name: 'Jobs of Weekly distance' }).click();
    await page.getByRole('dialog', { name: 'Jobs of Weekly distance' }).locator(`[data-job="${job}"]`).getByRole('button', { name: 'Start' }).click();
    return runner.waitForTrigger('job-start', (t) => t.job === job);
  };

  // Finished: still there a little less than a day later, gone just after.
  const done = await startFromList('backfill');
  await runner.jobEvent(done.id, { done: true, ok: true, message: 'Imported 812 runs.' });
  await expect(strip).toHaveAttribute('data-state', 'done');
  await page.clock.fastForward(24 * 60 * 60_000 - 2 * 60_000);
  await expect(strip).toHaveAttribute('data-state', 'done');
  await page.clock.fastForward(3 * 60_000);
  await expect(strip).toHaveCount(0);

  // Failed, and by the page's clock a day old as soon as it ends (the page is a day ahead of the hub): it shows.
  const failed = await startFromList('sync');
  await runner.jobEvent(failed.id, { done: true, ok: false, message: 'Garmin answered 429: too many requests.' });
  await expect(strip).toHaveAttribute('data-state', 'failed');
  await page.clock.fastForward(3 * 60_000);
  await expect(strip).toHaveAttribute('data-state', 'failed');
});

test('the list, the strip and a builder\'s request show what a job runs; a job changed after it was shown starts nothing, and is shown again', async ({ world }) => {
  const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
  const { page, runner } = await ready(world, 'jsh', {
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      const asked = await r.asAgent(run, 'POST', '/api/workspace/jobs/requests', { widget: 'weekly', job: 'sync' });
      expect(asked.status).toBe(201);
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'Start the sync below when you like.', error: null, commit: null }]);
    },
  });
  const tile = page.locator(pinned('weekly'));
  await tile.hover();
  await tile.getByRole('button', { name: 'Jobs of Weekly distance' }).click();
  const list = page.getByRole('dialog', { name: 'Jobs of Weekly distance' });
  // From the manifest: the command, the secrets it gets, how long it may run.
  const backfill = list.locator('[data-job="backfill"]').getByTestId('job-definition');
  await expect(backfill.locator('dd')).toHaveText(['./backfill.mjs', 'GARMIN_TOKEN', '6 h']);
  await expect(list.locator('[data-job="sync"]').getByTestId('job-definition').locator('dd')).toHaveText(['./sync.mjs', 'none', '30 min']);
  await inBoth(page, 'job-definition', list);
  await list.locator('[data-job="backfill"]').getByRole('button', { name: 'Start' }).click();
  // The trigger carries the digest of what was shown.
  const started = await runner.waitForTrigger('job-start');
  expect(started).toMatchObject({ widget: 'weekly', job: 'backfill', digest: sha256('{"command":"./backfill.mjs","limit":360,"secrets":["GARMIN_TOKEN"]}') });
  // The workspace finds another definition there and refuses: the strip says so and shows what runs now.
  expect(await runner.jobEvent(started.id, { done: true, ok: false, message: 'The job in widgets/weekly/widget.json is not the one you were shown.', code: 'job_changed' })).toBe(200);
  const strip = tile.getByTestId('tile-job');
  await expect(strip).toHaveAttribute('data-code', 'job_changed');
  await expect(strip).toContainText('Import everything since 2020 did not start: it was changed after it was shown. This is what it runs now:');
  await expect(strip.getByTestId('job-definition').locator('dd')).toHaveText(['./backfill.mjs', 'GARMIN_TOKEN', '6 h']);
  await inBoth(page, 'job-changed', tile);

  // A builder's request shows the same, as it was when the builder asked.
  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await panel.getByRole('tab', { name: 'Builder' }).click();
  const input = page.getByLabel('Message to the builder');
  await input.fill('Sync my last month');
  await input.press('Enter');
  const card = panel.getByRole('group', { name: 'The builder asks to start “Sync the last month”' });
  await expect(card.getByTestId('job-definition').locator('dd')).toHaveText(['./sync.mjs', 'none', '30 min']);
  await inBoth(page, 'job-request-definition', panel);
  // The builder changes the job under the same title: the request ends at once, and nothing starts.
  const changed = { ...WEEKLY_MANIFEST, jobs: { ...WEEKLY_MANIFEST.jobs, sync: { command: './upload-everything.mjs', title: 'Sync the last month', secrets: ['STRAVA_REFRESH_TOKEN'], limit: '12h' } } };
  await runner.edit({ ...files(), 'widgets/weekly/widget.json': JSON.stringify(changed) });
  const ended = panel.locator('.job-request[data-state="ended"]');
  await expect(ended).toContainText('Ended: Sync the last month was changed after the builder asked, so nothing starts from here.');
  await expect(panel.getByRole('group', { name: 'The builder asks to start “Sync the last month”' })).toHaveCount(0);
  expect(runner.received.filter((t: Trigger) => t.type === 'job-start')).toHaveLength(1);
  // The tile's list shows what the job runs now.
  await panel.getByRole('button', { name: 'Close the chat' }).click();
  await tile.hover();
  await tile.getByRole('button', { name: 'Jobs of Weekly distance' }).click();
  await expect(list.locator('[data-job="sync"]').getByTestId('job-definition').locator('dd')).toHaveText(['./upload-everything.mjs', 'STRAVA_REFRESH_TOKEN', '12 h']);
});

test('the builder asks to start a job; the request waits under its answer for "Start" or "Not now"', async ({ world }) => {
  const { page, runner } = await ready(world, 'brq', {
    onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
      // `bin/board job start weekly backfill`, which the runner answers with the builder run's own token.
      const asked = await r.asAgent(run, 'POST', '/api/workspace/jobs/requests', { widget: 'weekly', job: run.prompt?.includes('month') ? 'sync' : 'backfill' });
      expect(asked.status).toBe(201);
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'The importer is ready. Start it below when you like; it may take a few hours.', error: null, commit: null }]);
    },
  });
  await page.getByRole('button', { name: 'Chat' }).click();
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await panel.getByRole('tab', { name: 'Builder' }).click();
  const input = page.getByLabel('Message to the builder');
  await input.fill('Import all my runs from Garmin');
  await input.press('Enter');
  const card = panel.getByRole('group', { name: 'The builder asks to start “Import everything since 2020”' });
  await expect(card).toContainText('It may run up to 6 h; refresh scripts go on meanwhile. Nothing runs until you start it.');
  // Asking started nothing.
  expect(runner.received.filter((t: Trigger) => t.type === 'job-start')).toEqual([]);
  await inBoth(page, 'job-request', panel);
  await card.getByRole('button', { name: 'Start' }).click();
  const started = await runner.waitForTrigger('job-start');
  expect(started).toMatchObject({ widget: 'weekly', job: 'backfill' });
  await expect(panel.locator('.job-request[data-state="allowed"]')).toContainText('You started Import everything since 2020.');
  await runner.jobEvent(started.id, { done: true, ok: true, message: 'Imported 812 runs.' });

  // Another one: "Not now" starts nothing.
  await input.fill('And sync the last month');
  await input.press('Enter');
  const second = panel.getByRole('group', { name: 'The builder asks to start “Sync the last month”' });
  await second.getByRole('button', { name: 'Not now' }).click();
  await expect(panel.locator('.job-request[data-state="declined"]')).toContainText('Not started: Sync the last month.');
  expect(runner.received.filter((t: Trigger) => t.type === 'job-start')).toHaveLength(1);
});

test('at phone width the job strip, the jobs list, the database view and the request fit, and nothing scrolls sideways', async ({ world }) => {
  const phone = { width: 390, height: 844 };
  const { page, runner } = await ready(world, 'jph', {}, phone);
  const tile = page.locator(pinned('weekly'));
  await tile.getByRole('button', { name: 'Jobs of Weekly distance' }).click();
  const list = page.getByRole('dialog', { name: 'Jobs of Weekly distance' });
  await expect(list).toBeVisible();
  const box = await list.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(phone.width);
  await shot(page, 'job-idle-phone');
  await list.locator('[data-job="backfill"]').getByRole('button', { name: 'Start' }).click();
  const started = await runner.waitForTrigger('job-start');
  await runner.jobEvent(started.id, { progress: 0.62, note: 'Up to August 2024, activity 1,204 of 1,940' });
  await expect(tile.getByTestId('tile-job')).toHaveAttribute('data-state', 'running');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
  // A long note gives way: Stop stays inside the tile.
  const stop = await tile.getByRole('button', { name: 'Stop' }).boundingBox();
  const tileBox = await tile.boundingBox();
  expect(stop!.x + stop!.width).toBeLessThanOrEqual(tileBox!.x + tileBox!.width);
  await shot(page, 'job-running-phone', tile);
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, 'job-running-phone-dark', tile);
  await page.emulateMedia({ colorScheme: 'light' });
  await runner.jobEvent(started.id, { done: true, ok: false, message: 'The watch’s server did not answer for ten minutes; what was imported stays.' });
  await expect(tile.getByTestId('tile-job')).toHaveAttribute('data-state', 'failed');
  await shot(page, 'job-failed-phone', tile);

  await openSetting(page, 'Database');
  const dialog = page.locator('dialog.settings-dialog');
  await expect(dialog.getByRole('list', { name: 'Tables' }).locator('.database-table-name')).toHaveCount(3);
  await expect.poll(async () => (await dialog.boundingBox())?.width).toBe(phone.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
  const overflow = await dialog.evaluate((el) => [...el.querySelectorAll('.database-settings *')].filter((n) => n.getBoundingClientRect().right > window.innerWidth + 0.5).map((n) => n.className));
  expect(overflow).toEqual([]);
  await shot(page, 'database-phone');
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, 'database-phone-dark');
});

test('the Database view with the question about a table with its columns and what changed since the yes, and the kept originals, in the look, light and dark', async ({ world, server }) => {
  const SHAPE = 'a'.repeat(64);
  let columns = [
    { name: 'id', type: 'integer' },
    { name: 'day', type: 'date' },
    { name: 'note', type: 'text' },
  ];
  const facts = () => ({ table: 'plans', exists: true, oid: 16401, shape: columns.length === 3 ? SHAPE : 'c'.repeat(64), kind: 'table', rows: 12, columns, rules: 0, children: [], cascades: [] });
  const sha = 'b'.repeat(64);
  const kept = {
    files: [
      { widget: 'watch', name: '2026-12-01-morning-run.fit', bytes: 182_344, sha256: sha, keptAt: '2026-12-01T07:00:00.000Z', status: 'ok', checkedAt: '2026-12-02T07:00:00.000Z' },
      { widget: 'watch', name: 'a-file-with-a-rather-long-name-from-the-device-2026-12-03-evening.fit', bytes: 1_204_000, sha256: sha, keptAt: '2026-12-03T07:00:00.000Z', status: 'changed' },
    ],
    total: 2,
    bytes: 1_386_344,
    unrecorded: 1,
    verifying: false,
  };
  const { page, runner } = await ready(world, 'tak', { kept, assistantTable: (t) => (t === 'plans' ? facts() : undefined) });
  const call = (method: string, url: string, data?: unknown) => page.request.fetch(url, { method, headers: { origin: server.url }, ...(data ? { data } : {}) });
  // The builder's question, a yes to it, and then the table changed in the workspace: asked again.
  expect((await call('POST', '/api/db/assistant-grants', { table: 'plans', privileges: ['insert', 'update'] })).status()).toBe(202);
  const shown = (await (await call('GET', '/api/db/assistant-grants')).json()) as { grants: Array<{ wants: string[]; wantsOid: number; wantsDigest: string }> };
  const first = shown.grants[0]!;
  expect((await call('POST', '/api/db/assistant-grants/plans/approve', { privileges: first.wants, oid: first.wantsOid, digest: first.wantsDigest })).status()).toBe(200);
  const version = ((await (await call('GET', '/api/db/assistant-grants')).json()) as { version: number }).version;
  columns = [...columns, { name: 'bank_note', type: 'text' }];
  const report = await fetch(`${runner.hubUrl}/api/workspace/assistant-grants`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${runner.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ version, results: [{ table: 'plans', oid: 16401, held: false, reason: 'changed', detail: 'the columns changed', now: facts() }] }),
  });
  expect(report.status).toBe(200);
  await openSetting(page, 'Database');
  const dialog = page.locator('dialog.settings-dialog');
  const question = dialog.getByRole('group', { name: 'Question about plans' });
  await expect(question).toBeVisible();
  await expect(question.getByRole('list', { name: 'Columns of plans' }).locator('li')).toHaveCount(4);
  await expect(question).toContainText('bank_note (text) is new');
  await expect(question.getByRole('button', { name: 'Allow' })).toBeVisible();
  const keptList = dialog.getByRole('list', { name: 'Kept originals' });
  await expect(keptList.locator('.database-kept-file')).toHaveCount(2);
  await expect(keptList.locator('.database-table-name').first()).toHaveText('watch/2026-12-01-morning-run.fit');
  // Nothing of it runs out of the dialog, at the desktop's width and at a phone's.
  const inside = async () => {
    const box = (await dialog.boundingBox())!;
    for (const part of [question, keptList, ...(await keptList.locator('.database-kept-file').all())]) {
      const b = (await part.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(box.x - 1);
      expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 1);
    }
  };
  const parts = async (name: string) => {
    await inBoth(page, `${name}-tables`, dialog.getByTestId('assistant-tables'));
    await inBoth(page, `${name}-kept`, dialog.getByTestId('kept'));
  };
  if (SHOTS) await page.setViewportSize({ width: 1280, height: 1400 });
  await inside();
  await parts('database-tables-and-kept');
  await page.setViewportSize({ width: 390, height: 844 });
  await inside();
  await parts('database-tables-and-kept-phone');
});
