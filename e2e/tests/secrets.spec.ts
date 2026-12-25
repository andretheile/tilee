// Secrets, connecting a service and push addresses end to end. The
// fake runner (support/fake-runner.ts) keeps secrets with a key pair of its own and decrypts what
// the page sent with node:crypto, plays a widget's connect script, and reports `"protected": true`
// unless a test says it is a runner without separate users.

import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { apiCall, boardFiles, expect, frame, pinned, test, type UserOptions, type World } from '../support/server.ts';
import { breakableStreams } from '../support/stream.ts';
import { noticeOf, openNotices, openSetting, tileMenuEntry } from '../support/menu.ts';
import { openChat } from '../support/page.ts';

const WEATHER = JSON.stringify({ version: 1, title: 'Weather', size: { w: 4, h: 2 }, refresh: { command: './refresh.mjs', every: '15m', secrets: ['WEATHER_API_KEY'] } });
const STRAVA_HTML = '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><p>Strava</p></body></html>';
const STRAVA = JSON.stringify({
  version: 1,
  title: 'Strava',
  size: { w: 4, h: 2 },
  refresh: { command: './refresh.mjs', every: '1h', secrets: ['STRAVA_REFRESH_TOKEN'] },
  connect: { command: './connect.mjs', title: 'Connect Strava', secrets: ['STRAVA_CLIENT_ID', 'STRAVA_REFRESH_TOKEN'] },
});

/** The test board, with a widget whose script needs a key and one that connects a service. */
function files() {
  const base = boardFiles(1);
  const board = JSON.parse(base['board.json']!) as { pinned: unknown[] };
  board.pinned.push({ widget: 'strava', x: 6, y: 2, w: 6, h: 2 });
  return { ...base, 'board.json': JSON.stringify(board), 'widgets/weather/widget.json': WEATHER, 'widgets/strava/index.html': STRAVA_HTML, 'widgets/strava/widget.json': STRAVA };
}

/** A user whose workspace is online and has reported its secrets. */
async function ready(world: World, prefix: string, options: UserOptions = {}) {
  const user = await world.user(prefix, { name: 'Ada Example', files: files, ...options });
  await user.runner.connect();
  await user.runner.reportSecrets();
  return user;
}

async function openSecrets(page: Page) {
  await openSetting(page, 'Secrets');
  const dialog = page.locator('dialog.settings-dialog');
  await expect(dialog.getByRole('heading', { name: 'Secrets' })).toBeVisible();
  return dialog;
}

/** Every file under `dir`. */
function allFiles(dir: string): string[] {
  const all = fs.readdirSync(dir, { withFileTypes: true, recursive: true });
  // Beside them is the socket at which a running server is asked.
  return all.filter((entry) => entry.isFile()).map(({ parentPath, name }) => path.join(parentPath, name));
}

/** Records what the page sends and receives: request bodies, answers, and every event of its stream. */
async function recordTraffic(page: Page) {
  const requests: { method: string; url: string; body: string }[] = [];
  const responses: string[] = [];
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __events: string[] }).__events = seen;
    const Original = window.EventSource;
    window.EventSource = class extends Original {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        const add = this.addEventListener.bind(this);
        this.addEventListener = ((type: string, listener: (event: MessageEvent) => void, options?: boolean | AddEventListenerOptions) =>
          add(type, (event: Event) => {
            seen.push(`${type}:${(event as MessageEvent).data}`);
            listener(event as MessageEvent);
          }, options)) as typeof this.addEventListener;
      }
    } as typeof EventSource;
  });
  page.on('request', (request) => requests.push({ method: request.method(), url: request.url(), body: request.postData() ?? '' }));
  page.on('response', (response) => {
    if (/text\/event-stream/.test(response.headers()['content-type'] ?? '')) return;
    void response.text().then((text) => responses.push(text), () => {});
  });
  return { requests, responses, events: () => page.evaluate(() => (window as unknown as { __events: string[] }).__events) };
}

test.describe('secrets', () => {
  test('a wanted value goes encrypted to the runner, which reads what was typed; nothing else carries it anywhere', async ({ world, server }) => {
    const VALUE = 'TEST-ONLY-made-up-api-key-5b91d0e7c4a2';
    const { runner, page } = await ready(world, 'sec');
    const traffic = await recordTraffic(page);
    await page.goto('/');
    const dialog = await openSecrets(page);
    await expect(dialog.locator('.secret-note')).toHaveText(/The value goes encrypted from this page to your workspace\. The hub passes it on and cannot read it/);
    const wanted = dialog.locator('[data-state="wanted"][data-name="WEATHER_API_KEY"]');
    await expect(wanted).toContainText('Not set yet. Weather needs it: enter it here.');
    await expect(dialog.locator('[data-state="wanted"][data-name="STRAVA_CLIENT_ID"]')).toContainText('Strava needs it');
    const field = wanted.getByLabel('Value of WEATHER_API_KEY');
    await expect(field).toHaveAttribute('type', 'password');
    await field.fill(`  ${VALUE}  `);
    await wanted.getByRole('button', { name: 'Set' }).click();

    const set = dialog.locator('[data-state="set"][data-name="WEATHER_API_KEY"]');
    await expect(set).toContainText(/Set just now, used by Weather/);
    await expect(dialog.locator('[data-state="wanted"][data-name="WEATHER_API_KEY"]')).toHaveCount(0);
    // The runner decrypted exactly what was typed, without the spaces around it.
    expect(runner.secrets.get('WEATHER_API_KEY')?.value).toBe(VALUE);
    // A stored value is never shown again: replacing it starts from an empty field.
    await set.getByRole('button', { name: 'Replace' }).click();
    await expect(set.getByLabel('Value of WEATHER_API_KEY')).toHaveValue('');
    await set.getByRole('button', { name: 'Keep the stored one' }).click();

    // One request carried anything of it, encrypted; no request, answer or event carried the value.
    const carrying = traffic.requests.filter((r) => r.body.includes('ciphertext'));
    expect(carrying.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual(['PUT /api/secrets/WEATHER_API_KEY']);
    expect(Object.keys(JSON.parse(carrying[0]!.body)).sort()).toEqual(['ciphertext', 'ephemeralKey', 'iv']);
    const ciphertext = (JSON.parse(carrying[0]!.body) as { ciphertext: string }).ciphertext;
    const events = await traffic.events();
    expect(events.some((e) => e.startsWith('secrets:'))).toBe(true);
    for (const text of [...traffic.requests.map((r) => `${r.url} ${r.body}`), ...traffic.responses, ...events]) expect(text).not.toContain(VALUE);
    for (const text of [...traffic.responses, ...events]) expect(text).not.toContain(ciphertext);
    // Nor does the hub: not its output, not any file of its data folder.
    expect(server.output()).not.toContain(VALUE);
    expect(server.output()).not.toContain(ciphertext);
    for (const file of allFiles(server.dataDir)) {
      const bytes = fs.readFileSync(file);
      expect(bytes.includes(Buffer.from(VALUE)), file).toBe(false);
      expect(bytes.includes(Buffer.from(ciphertext)), file).toBe(false);
    }
  });

  test('adds, refuses with the workspace’s reason, and deletes; a name that could change how a tool runs is refused here', async ({ world }) => {
    const { runner, page } = await ready(world, 'add', {
      onSecret: async (name) => (name === 'HUGE_TOKEN' ? { ok: false, message: 'The value of HUGE_TOKEN was not stored: the value is larger than 8 KB.' } : undefined),
    });
    await page.goto('/');
    const dialog = await openSecrets(page);
    await expect(dialog.getByText('0 of 50')).toBeVisible();
    await dialog.getByRole('button', { name: 'Add a secret' }).click();
    await dialog.getByLabel('Name').fill('node options');
    await expect(dialog.getByLabel('Name')).toHaveValue('NODE_OPTIONS');
    await dialog.getByLabel('Value', { exact: true }).fill('--require /tmp/x.js');
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(dialog.getByRole('alert')).toHaveText(/may not start with NODE_/);
    expect(runner.received.filter((t) => t.type === 'secret-set')).toEqual([]);

    await dialog.getByLabel('Name').fill('HUGE_TOKEN');
    await dialog.getByLabel('Value', { exact: true }).fill('pretend-this-is-large');
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(dialog.getByRole('alert')).toHaveText('Not stored: The value of HUGE_TOKEN was not stored: the value is larger than 8 KB.');
    expect(runner.secrets.has('HUGE_TOKEN')).toBe(false);

    await dialog.getByLabel('Name').fill('CALENDAR_URL');
    await dialog.getByLabel('Value', { exact: true }).fill('https://calendar.example/private-made-up.ics');
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(dialog.getByRole('status').filter({ hasText: 'CALENDAR_URL is stored in your workspace.' })).toBeVisible();
    const row = dialog.locator('[data-state="set"][data-name="CALENDAR_URL"]');
    await expect(row).toContainText('used by no tile');
    await expect(dialog.getByText('1 of 50')).toBeVisible();

    await row.getByRole('button', { name: 'Delete CALENDAR_URL' }).click();
    await row.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(row).toHaveCount(0);
    expect(runner.secrets.has('CALENDAR_URL')).toBe(false);
  });

  test('a workspace that is not protected: the page says it needs an update, offers no field, and the hub refuses a value sent anyway', async ({ world, server }) => {
    const { runner, page } = await ready(world, 'old', { secretsProtected: false });
    await page.goto('/');
    const dialog = await openSecrets(page);
    await expect(dialog.getByTestId('secrets-notice')).toHaveText(/needs an update before it can keep secrets/);
    await expect(dialog.locator('[data-name="WEATHER_API_KEY"]')).toContainText('Not set yet. Weather needs it.');
    await expect(dialog.locator('.settings-content input')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Add a secret' })).toHaveCount(0);
    const body = { ephemeralKey: { kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'A'.repeat(43) }, iv: 'A'.repeat(16), ciphertext: 'A'.repeat(60) };
    expect(await apiCall(page, server, 'PUT', '/api/secrets/WEATHER_API_KEY', body)).toBe(409);
    expect(runner.received.filter((t) => t.type === 'secret-set')).toEqual([]);
    // Connect is not offered either.
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await (await tileMenuEntry(page.locator(pinned('strava')), 'Connect Strava')).click();
    const connect = page.getByRole('dialog', { name: 'Connect Strava' });
    await expect(connect.getByRole('alert')).toContainText('needs an update before a tile can connect a service');
    expect(runner.received.filter((t) => t.type === 'connect-start')).toEqual([]);
  });

  test('a workspace that is offline: the list shows what it last reported, and says to start it', async ({ world }) => {
    const { runner, page } = await ready(world, 'off');
    runner.secrets.set('WEATHER_API_KEY', { value: 'TEST-ONLY-offline-value', updatedAt: new Date().toISOString() });
    await runner.reportSecrets();
    await page.goto('/');
    const dialog = await openSecrets(page);
    await expect(dialog.locator('[data-state="set"][data-name="WEATHER_API_KEY"]').getByRole('button', { name: 'Replace' })).toBeVisible();
    await runner.disconnect();
    await expect(dialog.getByTestId('secrets-notice')).toHaveText('Your workspace is offline. The list shows what it last reported; to set or delete a secret, start it.');
    await expect(dialog.locator('[data-state="set"][data-name="WEATHER_API_KEY"]')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Replace' })).toHaveCount(0);
    await expect(dialog.locator('.settings-content input')).toHaveCount(0);
  });

  test('a tile whose script ran without a secret it declares says which in one strip, and leads to Secrets', async ({ world }) => {
    const { runner, page } = await ready(world, 'mis');
    await page.goto('/');
    // The page hears of the status through its stream: the upload comes once that is live.
    await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');
    // The script failed for want of it: the one strip is the missing secret's, the script's own words are not on the tile.
    await runner.uploadRefreshStatus({ weather: { ok: false, lastRun: new Date().toISOString(), lastSuccess: null, nextRun: null, message: 'WEATHER_API_KEY is not set', missingSecrets: ['WEATHER_API_KEY'] } });
    const tile = page.locator(pinned('weather'));
    await expect(tile.getByRole('note').locator('p')).toHaveText('Weather needs a key to load its data.');
    await expect(tile.locator('.tile-refresh-error')).toHaveCount(1);
    await expect(tile.locator('pre')).toHaveCount(0);
    await expect(tile).not.toContainText('is not set');
    // Said once: no mark in its bar, no "Refresh failed" beside it, and no notice while the strip is there to press.
    await expect(tile.locator('.tile-mark')).toHaveCount(0);
    await expect(tile.locator('.tile-refresh-label')).toHaveText('Not refreshed yet');
    const notice = async () => noticeOf(await openNotices(page), 'refresh-failed');
    await expect(page.getByTestId('notices-button')).not.toHaveAttribute('data-dot');
    await expect(await notice()).toHaveCount(0);
    await page.keyboard.press('Escape');
    // Collapsed, or on another page, the tile cannot ask: the mark and the notice do.
    await tile.hover();
    await tile.getByRole('button', { name: 'Collapse Weather' }).click();
    await expect(tile.locator('.tile-mark')).toBeVisible();
    await expect((await notice()).locator('.notice-title')).toHaveText('Weather cannot load: a key is missing');
    await page.keyboard.press('Escape');
    await tile.getByRole('button', { name: 'Expand Weather' }).click();
    await expect(tile.locator('.tile-mark')).toHaveCount(0);
    await page.goto('/gallery');
    await expect((await notice()).locator('.notice-title')).toHaveText('Weather cannot load: a key is missing');
    await page.goto('/');
    await tile.getByRole('button', { name: 'Enter it' }).click();
    await expect(page.locator('dialog.settings-dialog [data-state="wanted"][data-name="WEATHER_API_KEY"]')).toBeVisible();
  });

  test('while a key the person entered is tried, the strip says so without a button, and goes once the run ends well', async ({ world }) => {
    const { runner, page } = await ready(world, 'try');
    await page.goto('/');
    await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');
    const missing = { ok: false, lastRun: new Date().toISOString(), lastSuccess: null, nextRun: null, message: 'WEATHER_API_KEY is not set', missingSecrets: ['WEATHER_API_KEY'] };
    await runner.uploadRefreshStatus({ weather: { ...missing, retrying: true } });
    const tile = page.locator(pinned('weather'));
    const strip = tile.locator('.tile-refresh-error');
    await expect(strip).toHaveText('Trying again…');
    await expect(strip).toHaveAttribute('role', 'status');
    await expect(strip.getByRole('button')).toHaveCount(0);
    // It ended and did not help: the strip asks again.
    await runner.uploadRefreshStatus({ weather: missing });
    await expect(strip.locator('p')).toHaveText('Weather needs a key to load its data.');
    await runner.uploadRefreshStatus({ weather: { ...missing, retrying: true } });
    await expect(strip).toHaveText('Trying again…');
    await runner.uploadRefreshStatus({ weather: { ok: true, lastRun: new Date().toISOString(), lastSuccess: new Date().toISOString(), nextRun: null, message: '' } });
    await expect(strip).toHaveCount(0);
    // Nobody tries anything while the workspace is away: the strip asks for the key.
    await runner.uploadRefreshStatus({ weather: { ...missing, retrying: true } });
    await expect(strip).toHaveText('Trying again…');
    await runner.disconnect();
    await expect(strip.getByRole('button', { name: 'Enter it' })).toBeVisible();
  });

  test('in a tile two columns wide, at 1024 and beside the open chat, the strip stays inside the tile', async ({ world }) => {
    const narrow = () => {
      const base = files();
      const board = JSON.parse(base['board.json']!) as { pinned: { widget: string; x: number; y: number; w: number; h: number }[] };
      board.pinned = board.pinned.map((entry) => (entry.widget === 'weather' ? { ...entry, w: 2, h: 3 } : entry));
      return { ...base, 'board.json': JSON.stringify(board) };
    };
    const { runner, page } = await ready(world, 'nar', { files: narrow, viewport: { width: 1024, height: 768 } });
    await page.goto('/');
    await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');
    await runner.uploadRefreshStatus({ weather: { ok: false, lastRun: new Date().toISOString(), lastSuccess: null, nextRun: null, message: 'WEATHER_API_KEY is not set', missingSecrets: ['WEATHER_API_KEY'] } });
    const tile = page.locator(pinned('weather'));
    const strip = tile.locator('.tile-refresh-error');
    await expect(strip).toHaveCount(1);
    const inside = async () => {
      const box = (await tile.boundingBox())!;
      for (const part of [strip, strip.getByRole('button', { name: 'Enter it' })]) {
        const at = (await part.boundingBox())!;
        expect(at.x, 'starts inside the tile').toBeGreaterThanOrEqual(box.x);
        expect(at.x + at.width, 'ends inside the tile').toBeLessThanOrEqual(box.x + box.width + 0.5);
        expect(at.y + at.height, 'ends above the tile\'s foot').toBeLessThanOrEqual(box.y + box.height + 0.5);
      }
    };
    await inside();
    // Beside the open chat the tile is narrower still: the strip is its mark and its button, the sentence its tooltip.
    await page.setViewportSize({ width: 1280, height: 800 });
    await openChat(page);
    await inside();
    await expect(strip).toHaveAttribute('title', 'Not entered yet: WEATHER_API_KEY');
    await expect(strip.getByRole('button', { name: 'Enter it' })).toBeVisible();
  });
});

test.describe('connecting a service', () => {
  test('the dialog shows the host large, says the link is the widget’s own, opens it without an opener, and sends the pasted value encrypted', async ({ world }) => {
    const LINK = 'https://www.strava.com/oauth/authorize?client_id=4711&response_type=code&redirect_uri=http://localhost/exchange_token&scope=read';
    const { runner, page } = await ready(world, 'con', {
      async onConnect(connect, r) {
        await r.connectStep(connect.id, { step: 'link', url: LINK, note: 'Sign in and allow access, then copy the address of the page you land on.' });
        await r.askForConnectCode(connect.id, 'The address you landed on');
      },
      async onConnectCode(_value, _connect, r) {
        r.secrets.set('STRAVA_REFRESH_TOKEN', { value: 'TEST-ONLY-refresh', updatedAt: new Date().toISOString() });
        await r.reportSecrets();
        return true;
      },
    });
    await page.context().route('https://www.strava.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Strava</title><p>authorize</p>' }));
    const sent: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && /\/api\/connects\/[^/]+\/code$/.test(request.url())) sent.push(request.postData() ?? '');
    });
    await page.goto('/');
    await (await tileMenuEntry(page.locator(pinned('strava')), 'Connect Strava')).click();
    const dialog = page.getByRole('dialog', { name: 'Connect Strava' });
    await expect(dialog.getByTestId('connect-host')).toHaveText('www.strava.com');
    await expect(dialog.getByTestId('connect-host')).toHaveCSS('font-size', '22px');
    await expect(dialog.locator('.connect-origin')).toHaveText(/This link comes from your own tile “Strava”, not from the board\./);
    await expect(dialog.locator('.connect-note')).toHaveText('The script says: Sign in and allow access, then copy the address of the page you land on.');
    const link = dialog.getByRole('link', { name: 'Open www.strava.com' });
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', /noopener/);
    await expect(link).toHaveAttribute('href', LINK);
    const popup = page.context().waitForEvent('page');
    await link.click();
    const tab = await popup;
    await tab.waitForURL(/www\.strava\.com/);
    expect(await tab.evaluate(() => window.opener)).toBeNull();
    await tab.close();

    const field = dialog.getByLabel('The address you landed on');
    await field.fill('http://localhost/exchange_token?state=&code=TEST-ONLY-code-0c0ffee&scope=read');
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect(dialog.getByText('“Strava” is connected')).toBeVisible();
    expect(runner.connectCodes).toEqual(['http://localhost/exchange_token?state=&code=TEST-ONLY-code-0c0ffee&scope=read']);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain('TEST-ONLY-code');
    expect(Object.keys(JSON.parse(sent[0]!)).sort()).toEqual(['ciphertext', 'ephemeralKey', 'iv']);
    const start = await runner.waitForTrigger('connect-start');
    expect(start).toMatchObject({ widget: 'strava', connect: expect.stringMatching(/^cn_/) });
    await dialog.getByRole('button', { name: 'Done' }).click();
    // What the script stored is listed.
    const secrets = await openSecrets(page);
    await expect(secrets.locator('[data-state="set"][data-name="STRAVA_REFRESH_TOKEN"]')).toContainText('used by Strava');
  });

  test('a connection that ended while the page had no stream shows its end once it has one', async ({ world, server }) => {
    const before = server.output().length;
    let streams!: Awaited<ReturnType<typeof breakableStreams>>;
    const { page } = await ready(world, 'cend', {
      async onConnect(connect, r) {
        await r.askForConnectCode(connect.id, 'The address you landed on');
      },
      async onConnectCode() {
        await streams.cut();
        return true;
      },
    });
    streams = await breakableStreams(page.context());
    await page.goto('/');
    await (await tileMenuEntry(page.locator(pinned('strava')), 'Connect Strava')).click();
    const dialog = page.getByRole('dialog', { name: 'Connect Strava' });
    await dialog.getByLabel('The address you landed on').fill('http://localhost/exchange_token?code=TEST-ONLY');
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await expect.poll(() => server.output().slice(before)).toMatch(/connection id=cn_\S+ how="?connected/);
    await expect(dialog.getByText('“Strava” is connected')).toHaveCount(0);
    await streams.mend();
    await expect(dialog.getByText('“Strava” is connected')).toBeVisible({ timeout: 15_000 });
  });

  test('a link that is not https is never shown: the connection ends and says why', async ({ world }) => {
    let status = 0;
    const { page } = await ready(world, 'nolink', {
      async onConnect(connect, r) {
        status = await r.tryConnectStep(connect.id, { step: 'link', url: 'http://www.strava.com/oauth/authorize', note: null });
      },
    });
    await page.goto('/');
    await (await tileMenuEntry(page.locator(pinned('strava')), 'Connect Strava')).click();
    const dialog = page.getByRole('dialog', { name: 'Connect Strava' });
    await expect(dialog.getByText('The connection did not finish')).toBeVisible();
    await expect(dialog).toContainText('not a plain https address');
    await expect(dialog.getByRole('link')).toHaveCount(0);
    expect(status).toBe(403);
  });

  test('cancel stops it in the workspace', async ({ world }) => {
    const { runner, page } = await ready(world, 'ccl', {
      async onConnect(connect, r) {
        await r.connectStep(connect.id, { step: 'link', url: 'https://www.strava.com/oauth/authorize', note: null });
      },
    });
    await page.goto('/');
    await (await tileMenuEntry(page.locator(pinned('strava')), 'Connect Strava')).click();
    const dialog = page.getByRole('dialog', { name: 'Connect Strava' });
    await expect(dialog.getByTestId('connect-host')).toHaveText('www.strava.com');
    await dialog.locator('.dialog-foot').getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    const start = await runner.waitForTrigger('connect-start');
    expect((await runner.waitForTrigger('connect-cancel')).connect).toBe(start.connect);
  });
});

test.describe('push addresses', () => {
  test('made from the tile’s history, copied, used by another system, shown as last used, and revoked', async ({ world, server }) => {
    const { page } = await ready(world, 'psh');
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/');
    const tile = page.locator(pinned('weather'));
    await tile.hover();
    // In the tile's history, at its foot.
    await (await tileMenuEntry(tile, 'History')).click();
    await page.getByRole('dialog', { name: /^History of / }).getByRole('button', { name: 'Push address' }).click();
    const dialog = page.getByRole('dialog', { name: 'Push address of “Weather”' });
    await expect(dialog.getByText('This tile has no push address.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Make a push address' }).click();
    const field = dialog.getByLabel('Push address');
    await expect(field).toHaveValue(new RegExp(`^${server.url}/api/push/[A-Za-z0-9_-]{43}$`));
    const url = await field.inputValue();
    await dialog.getByRole('button', { name: 'Copy' }).click();
    await expect(dialog.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
    await expect(dialog.getByTestId('push-used')).toHaveText(/^Not used yet\. Made just now\.$/);

    // Another system pushes: no cookie, no Origin. The tile shows it at once.
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ temp: 21 }) });
    expect(res.status).toBe(204);
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    await expect(frame(page, 'weather').locator('#temp')).toHaveText('21');
    await dialog.getByRole('button', { name: 'Done' }).click();
    await tile.hover();
    // In the tile's history, at its foot.
    await (await tileMenuEntry(tile, 'History')).click();
    await page.getByRole('dialog', { name: /^History of / }).getByRole('button', { name: 'Push address' }).click();
    await expect(dialog.getByTestId('push-used')).toHaveText(/^Last used just now\. Made just now\.$/);

    await dialog.getByRole('button', { name: 'Revoke' }).click();
    await dialog.getByRole('group', { name: 'Revoke the push address?' }).getByRole('button', { name: 'Revoke' }).click();
    await expect(dialog.getByText('This tile has no push address.')).toBeVisible();
    expect((await fetch(url, { method: 'POST', body: '{"temp":30}' })).status).toBe(404);
    await expect(frame(page, 'weather').locator('#temp')).toHaveText('21');
  });

  test('a widget that is not committed yet gets none, and the dialog says why', async ({ world }) => {
    const { runner, page } = await ready(world, 'unp');
    await runner.edit({ ...runner.draft, 'widgets/fresh/index.html': '<!doctype html><p>fresh</p>', 'widgets/fresh/widget.json': JSON.stringify({ version: 1, title: 'Fresh' }), 'board.json': JSON.stringify({ version: 1, title: 'B', pinned: [{ widget: 'fresh', x: 0, y: 0, w: 4, h: 2 }] }) });
    await page.goto('/');
    const tile = page.locator(pinned('fresh'));
    await tile.hover();
    // In the tile's history, at its foot.
    await (await tileMenuEntry(tile, 'History')).click();
    await page.getByRole('dialog', { name: /^History of / }).getByRole('button', { name: 'Push address' }).click();
    const dialog = page.getByRole('dialog', { name: 'Push address of “Fresh”' });
    await dialog.getByRole('button', { name: 'Make a push address' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('“Fresh” is not in your published board yet. A push address can be made once your agent has committed the tile.');
  });
});
