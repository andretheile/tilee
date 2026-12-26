// Fixtures for the server-mode end-to-end tests: one server-mode hub per worker, accounts made
// with the admin CLI, and a fake runner per user that uploads snapshots of a small test board.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { firstStepsKey } from '../../shell/src/entry/first-visit/marks.ts';
import { test as base } from './browser.ts';
import { FakeRunner, type AgentState, type FakeRunnerOptions, type Files } from './fake-runner.ts';
import { FIXTURE_WORKSPACE, startServerHub, type ServerHub } from './hub.ts';

export const PASSWORD = 'correct horse battery staple';

export interface UserOptions extends FakeRunnerOptions {
  /** Display name; the handle when left out. */
  name?: string;
  /** The first commit's files, given the new user's handle; boardFiles(1) when left out. */
  files?: (handle: string) => Files;
  /** Page size, for phone-width checks. */
  viewport?: { width: number; height: number };
  /** A phone: a touch screen (pointer: coarse, no hover) at the device's pixel ratio, with the viewport above. */
  touch?: boolean;
  /** The browser's time zone. */
  timezoneId?: string;
}

/** Per test: signed-in pages and fake runners, all closed when the test ends. */
export interface World {
  /** A new browser context and page, signed in as `handle`. */
  page(handle: string, viewport?: { width: number; height: number }, timezoneId?: string, touch?: boolean): Promise<Page>;
  /** A new browser context and page without any session, like a stranger with a link. */
  anonymous(): Promise<Page>;
  /** A fake runner with a fresh workspace token for `handle` (from the admin CLI). */
  runner(handle: string, options?: FakeRunnerOptions): FakeRunner;
  /** A new account with a committed board, signed in on a fresh page. */
  user(prefix: string, options?: UserOptions): Promise<{ handle: string; runner: FakeRunner; page: Page }>;
}

/**
 * People on one hub for the time of a test: what `use` gets, and what is closed after it. A hub with a
 * certificate of the tests' own (internet.ts) is https, and the browsers take the certificate as it is.
 */
export async function serverWorld(browser: Browser, server: ServerHub, use: (world: World) => Promise<void>, testInfo: TestInfo): Promise<void> {
  const secure = server.url.startsWith('https:');
  const contexts: BrowserContext[] = [];
  const runners: FakeRunner[] = [];
  // A worker runs its tests one after the other, so what the hub prints from here on is this test's.
  const outputFrom = server.output().length;
  const world: World = {
    async page(handle, viewport, timezoneId, touch) {
      const phone = touch ? { isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : {};
      const context = await browser.newContext({ baseURL: server.url, ignoreHTTPSErrors: secure, ...(viewport ? { viewport } : {}), ...(timezoneId ? { timezoneId } : {}), ...phone });
      contexts.push(context);
      await hideFirstSteps(context, server, handle);
      await signIn(context, server, handle);
      return context.newPage();
    },
    async anonymous() {
      const context = await browser.newContext({ baseURL: server.url, ignoreHTTPSErrors: secure });
      contexts.push(context);
      return context.newPage();
    },
    runner(handle, options = {}) {
      const runner = new FakeRunner(server.url, server.admin('workspace-token', handle), options);
      // A workspace that runs with separate users is one scripts/add-workspace started with such an
      // image, and the script marks it so with the admin CLI. One
      // that plays a runner without separate users keeps no mark.
      if (options.secretsProtected !== false) server.admin('separate-users', handle, 'on');
      runners.push(runner);
      return runner;
    },
    async user(prefix, options = {}) {
      const handle = uniqueHandle(prefix);
      await createAccount(server, handle, options.name ?? handle);
      const runner = world.runner(handle, options);
      await runner.commit('Initial board', options.files ? options.files(handle) : boardFiles(1));
      return { handle, runner, page: await world.page(handle, options.viewport, options.timezoneId, options.touch) };
    },
  };
  await use(world);
  if (testInfo.status !== testInfo.expectedStatus) {
    // For diagnosing a failure: what the hub printed, and what each fake runner received and answered.
    await testInfo.attach('hub output', { body: server.output().slice(outputFrom) || '(the hub printed nothing)', contentType: 'text/plain' });
    const runnersSeen = runners.map((runner) => ({
      received: runner.received.map((trigger) => {
        const shown: Record<string, unknown> = { ...trigger };
        for (const key of ['runToken', 'ciphertext', 'ephemeralKey', 'iv']) if (key in shown) shown[key] = '…';
        return shown;
      }),
      answered: runner.answered,
    }));
    await testInfo.attach('fake runners', { body: JSON.stringify(runnersSeen, null, 2), contentType: 'application/json' });
  }
  for (const runner of runners) await runner.disconnect();
  for (const context of contexts) await context.close();
}

export const test = base.extend<{ world: World }, { server: ServerHub }>({
  world: async ({ browser, server }, use, testInfo) => serverWorld(browser, server, use, testInfo),
  server: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const { hub, stop } = await startServerHub();
      await use(hub);
      await stop();
    },
    { scope: 'worker' },
  ],
  baseURL: async ({ server }, use) => {
    await use(server.url);
  },
});

export { expect } from '@playwright/test';

let handles = 0;

/** A handle no other test in this worker uses. */
export function uniqueHandle(prefix: string): string {
  handles += 1;
  return `${prefix}${handles}`;
}

let clients = 0;

/**
 * An address of its own for each account and sign-in the helpers make, sent as X-Forwarded-For
 * (the test hub believes it from loopback; support/hub.ts), so that the limit of 30 sign-in
 * attempts per address counts what a test does, not the whole suite.
 */
function clientAddress(): string {
  clients += 1;
  return `198.18.${(clients >> 8) & 255}.${clients & 255}`;
}

/** A password check refused because two others are running (429 `busy`) is tried again after Retry-After. */
async function retryWhileBusy<T extends { status: number; retryAfter: string | null }>(send: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await send();
    // Only `busy` asks to come back in a second; a limit per address or handle asks for minutes.
    if (res.status !== 429 || attempt >= 20 || res.retryAfter === null || Number(res.retryAfter) > 2) return res;
    await new Promise((resolve) => setTimeout(resolve, Number(res.retryAfter) * 1000));
  }
}

/**
 * Makes an account an invitation made behave as one without an onboarding record: no first visit
 * ahead, so the page shows its board at once. The tests of other things use it; the tests of the
 * first visit (welcome.spec.ts) keep the record. A hub whose database is elsewhere, such as one in a
 * container, says how in its own skipFirstVisit; without one, its `dataDir` must be a folder on
 * this machine that holds the hub's hub.sqlite. It never opens (and so makes) a database anywhere
 * else, such as in the working directory for an empty `dataDir`.
 */
export function skipFirstVisit(hub: Pick<ServerHub, 'dataDir' | 'skipFirstVisit'>, handle: string): void {
  if (hub.skipFirstVisit) {
    hub.skipFirstVisit(handle);
    return;
  }
  const file = hub.dataDir ? path.join(hub.dataDir, 'hub.sqlite') : '';
  if (!hub.dataDir || !path.isAbsolute(hub.dataDir) || !fs.existsSync(file)) {
    throw new Error(
      `cannot make ${handle} an account without a first visit: this hub's data folder (dataDir ${JSON.stringify(hub.dataDir)}) ` +
        'is not an absolute path to a folder with its hub.sqlite, and its ServerHub gives no skipFirstVisit of its own ' +
        '(a hub in a container needs one, as containers.spec.ts gives)',
    );
  }
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.prepare('DELETE FROM onboarding WHERE user_id = (SELECT id FROM users WHERE handle = ?)').run(handle);
  } finally {
    db.close();
  }
}

/**
 * Creates an account from an admin CLI invite, through the API. Unless `firstVisit` is set, it is an
 * account without an onboarding record (skipFirstVisit).
 */
export async function createAccount(server: ServerHub, handle: string, name = handle, options: { firstVisit?: boolean; terms?: boolean } = {}): Promise<void> {
  const code = server.admin('invite').split('/').at(-1);
  const forwarded = clientAddress();
  // `terms`: the box of the terms of use, for a hub that has them: the hash of the text it has.
  const terms = options.terms ? ((await (await fetch(`${server.url}/api/terms`)).json()) as { hash: string }).hash : null;
  const res = await retryWhileBusy(async () => {
    const r = await fetch(`${server.url}/api/invites/${code}/accept`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.url, 'x-forwarded-for': forwarded },
      body: JSON.stringify({ handle, name, password: PASSWORD, ...(terms ? { terms } : {}) }),
    });
    return { status: r.status, retryAfter: r.headers.get('retry-after'), text: await r.text() };
  });
  if (res.status !== 201) throw new Error(`could not create ${handle}: ${res.status} ${res.text}`);
  if (!options.firstVisit) skipFirstVisit(server, handle);
}

/**
 * The First steps card stays put away in this context for `handle`, as for a person who hid it, so that
 * the tests of everything else see the board as it was without it; first-steps.spec.ts shows it.
 */
async function hideFirstSteps(context: BrowserContext, server: ServerHub, handle: string): Promise<void> {
  await context.addInitScript(
    ({ origin, key }) => {
      if (window.location.origin === origin && window.localStorage.getItem(key) === null) window.localStorage.setItem(key, 'hidden');
    },
    { origin: new URL(server.url).origin, key: firstStepsKey(handle) },
  );
}

/** Signs a browser context in without touching the page, so the page has no user activation. */
export async function signIn(context: BrowserContext, server: ServerHub, handle: string): Promise<void> {
  const forwarded = clientAddress();
  const res = await retryWhileBusy(async () => {
    const r = await context.request.post(`${server.url}/api/session`, { data: { login: handle, password: PASSWORD }, headers: { 'x-forwarded-for': forwarded } });
    return { status: r.status(), retryAfter: r.headers()['retry-after'] ?? null };
  });
  if (res.status !== 200) throw new Error(`could not sign in ${handle}: ${res.status}`);
}

export const pinned = (name: string) => `[data-zone="pinned"][data-widget="${name}"]`;
export const frame = (page: Page, name: string) => page.frameLocator(`${pinned(name)} iframe`);

/** Marks the page so a later check can prove it was not reloaded. */
export async function markPage(page: Page): Promise<void> {
  await page.evaluate(() => ((window as unknown as { __marker: number }).__marker = 42));
}

export async function isSamePage(page: Page): Promise<boolean> {
  return (await page.evaluate(() => (window as unknown as { __marker?: number }).__marker)) === 42;
}

/** A state-changing API call with the page's session, as the shell makes it (with Origin). */
export async function apiCall(page: Page, server: ServerHub, method: string, path: string, data?: unknown): Promise<number> {
  const res = await page.request.fetch(`${server.url}${path}`, {
    method,
    headers: { origin: server.url, 'content-type': 'application/json' },
    data: data === undefined ? undefined : JSON.stringify(data),
  });
  return res.status();
}

/** Claude Code as a runner reports it: installed, and signed in with a subscription. */
const CLAUDE: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

/**
 * A user "Ada Example" whose workspace is connected with separate users and has reported Claude Code
 * signed in, made the active agent (`PUT /api/agents/active`), with the board open.
 */
export async function claudeReady(world: World, prefix: string, options: UserOptions = {}): Promise<{ handle: string; runner: FakeRunner; page: Page }> {
  const user = await world.user(prefix, { name: 'Ada Example', ...options });
  await user.runner.connect();
  await user.runner.reportAgents({ claude: CLAUDE });
  await user.runner.reportSecrets(true);
  const res = await user.page.request.fetch('/api/agents/active', { method: 'PUT', headers: { origin: user.runner.hubUrl }, data: { agent: 'claude' } });
  expect(res.status()).toBe(200);
  await user.page.goto('/');
  await user.page.getByRole('button', { name: 'Account: Ada Example' }).waitFor();
  return user;
}

const ECHO_HTML = fs.readFileSync(path.join(FIXTURE_WORKSPACE, 'widgets', 'echo', 'index.html'), 'utf8');

const STYLE = '<style>html,body{margin:0}body{padding:10px 14px;font:14px/1.4 var(--board-font);color:var(--board-fg)}a{color:var(--board-accent)}</style>';

const VERSION_HTML = (version: number) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body><p id="version">version ${version}</p></body></html>`;

const WEATHER_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body>
<p>Temperature: <span id="temp">none</span></p>
<script>
  board.onData(function (data) {
    document.getElementById('temp').textContent = data && data.temp != null ? String(data.temp) : 'none';
  });
</script>
</body></html>`;

// A link a person clicks, and, when its data says so, two attempts to open a tab by script alone.
const LINKER_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body>
<p><a id="out" href="https://example.com/from-widget">Open example.com</a></p>
<p><a id="inside" href="#below">Jump inside the widget</a></p>
<p id="sent">idle</p>
<p id="below">below</p>
<script>
  var done = false;
  board.onData(function (data) {
    if (done || !data || !data.auto) return;
    done = true;
    window.parent.postMessage({ type: 'board:open-link', url: 'https://example.com/scripted-message' }, '*');
    var link = document.getElementById('out');
    link.href = 'https://example.com/scripted-click';
    link.click();
    document.getElementById('sent').textContent = 'sent';
  });
</script>
</body></html>`;

/**
 * Tries to write its data twice when its button is clicked: through the SDK, and with a raw
 * message to the shell that skips the SDK's own read-only check.
 */
export const WRITER_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body>
<p>read-only: <span id="readonly">unknown</span>, value: <span id="value">none</span></p>
<button id="write" type="button">Write</button>
<p id="sdk">idle</p>
<p id="raw">idle</p>
<script>
  board.onData(function (data) {
    document.getElementById('readonly').textContent = String(board.readOnly);
    document.getElementById('value').textContent = data && data.n != null ? String(data.n) : 'none';
  });
  window.addEventListener('message', function (event) {
    var m = event.data;
    if (m && m.type === 'board:set-data-result' && m.id === 'raw') {
      document.getElementById('raw').textContent = m.ok ? 'written' : 'refused: ' + m.error;
    }
  });
  document.getElementById('write').addEventListener('click', function () {
    board.setData({ n: 42 }).then(
      function () { document.getElementById('sdk').textContent = 'written'; },
      function (e) { document.getElementById('sdk').textContent = 'refused: ' + e.message; }
    );
    window.parent.postMessage({ type: 'board:set-data', id: 'raw', data: { n: 43 } }, '*');
  });
</script>
</body></html>`;

/** The test board. `version` changes the text of the version widget and the board title. */
export function boardFiles(version: number): Files {
  const manifest = (title: string, extra: object = {}) => JSON.stringify({ version: 1, title, size: { w: 4, h: 2 }, ...extra });
  return {
    'board.json': JSON.stringify({
      version: 1,
      title: `Snapshot board ${version}`,
      pinned: [
        { widget: 'echo', x: 0, y: 0, w: 4, h: 2 },
        { widget: 'version', x: 4, y: 0, w: 4, h: 2 },
        { widget: 'weather', x: 8, y: 0, w: 4, h: 2 },
        { widget: 'linker', x: 0, y: 2, w: 6, h: 2 },
      ],
    }),
    'theme.json': JSON.stringify({ version: 1, mode: 'auto', style: 'atelier', accent: '#4f7cff' }),
    'widgets/echo/index.html': ECHO_HTML,
    'widgets/echo/widget.json': manifest('Echo'),
    'widgets/version/index.html': VERSION_HTML(version),
    'widgets/version/widget.json': manifest('Version'),
    'widgets/weather/index.html': WEATHER_HTML,
    'widgets/weather/widget.json': manifest('Weather', { refresh: { command: './refresh.mjs', every: '15m' } }),
    'widgets/linker/index.html': LINKER_HTML,
    'widgets/linker/widget.json': manifest('Linker'),
  };
}
