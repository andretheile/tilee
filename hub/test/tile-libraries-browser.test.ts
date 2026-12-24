// A tile's page that names a classic script, a module, a module that
// names another by a path of its host, and a script with an integrity value, shown in a browser that
// is refused every host but the hub's, working. The hub listens for real; a stand-in serves both code
// hosts (in code, never the real ones); the page around the frame is a stand-in for the shell, served
// at the hub's public origin by the browser's own route. Without Playwright's Chromium it is skipped.

import { createHash } from 'node:crypto';
import { chromium, type Browser } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sessionCookieName } from '../src/auth.ts';
import { allowOnly, galleryStandIn, testLookup, type GalleryStandIn } from './gallery-stand-in.ts';
import { boardFiles, freePort, idFor, removeTempDirs } from './helpers.ts';
import { createWorld, type World } from './world.ts';

const CLASSIC = '/npm/chart.js@4.4.1/dist/chart.umd.min.js';
const MODULE = '/npm/d3@7.9.0/+esm';
const PART = '/npm/d3-array@3.2.4/+esm';
const HASHED = '/ajax/libs/three.js/r128/three.min.js';
const HASHED_TEXT = 'window.THREE = { ok: "hashed" };\n';

let browser: Browser | null = null;
let standIn: GalleryStandIn;
let world: World;
let publicOrigin = '';
let widgetOrigin = '';

beforeAll(async () => {
  // The page around the frame comes from the browser's own route, which Chromium counts as a public
  // address framing this machine's: its checks of local addresses would refuse the frame for that alone.
  browser = await chromium.launch({ args: ['--disable-features=LocalNetworkAccessChecks'] }).catch(() => null);
  if (!browser) return;
  standIn = await galleryStandIn(['jsdelivr.test', 'cdnjs.test']);
  standIn.answers.set(CLASSIC, 'window.Chart = { ok: "classic" };\n');
  standIn.answers.set(MODULE, `import { a } from "${PART}";\nexport const d3 = { ok: "module and " + a };\n`);
  standIn.answers.set(PART, 'export const a = "its part";\n');
  standIn.answers.set(HASHED, HASHED_TEXT);
  const [port, widgetPort] = [await freePort(), await freePort()];
  publicOrigin = `http://localhost:${port}`;
  widgetOrigin = `http://localhost:${widgetPort}`;
  world = await createWorld({
    config: { port, widgetPort, publicOrigin, widgetOrigin },
    libraryFetch: {
      bases: { jsdelivr: `https://jsdelivr.test:${standIn.port}`, cdnjs: `https://cdnjs.test:${standIn.port}` },
      policy: allowOnly('127.0.0.1'),
      lookup: testLookup({ 'jsdelivr.test': ['127.0.0.1'], 'cdnjs.test': ['127.0.0.1'] }),
      ca: standIn.ca,
    },
  });
  await world.hub.start();
  world.addUser('alice');
}, 30_000);

afterAll(async () => {
  await browser?.close();
  await world?.close();
  await standIn?.close();
  await removeTempDirs();
});

describe('a tile\'s libraries in a browser that reaches the hub alone', () => {
  it('a classic script, a module and its part, a script with an integrity value: each works, and nothing is asked of a code host', async (ctx) => {
    if (!browser) return ctx.skip();
    const integrity = `sha384-${createHash('sha384').update(HASHED_TEXT).digest('base64')}`;
    const page = `<!doctype html><html><head>
<script src="https://cdn.jsdelivr.net${CLASSIC}"></script>
<script src="https://cdnjs.cloudflare.com${HASHED}" integrity="${integrity}" crossorigin="anonymous"></script>
</head><body><p id="classic">-</p><p id="hashed">-</p><p id="module">-</p><p id="built">-</p>
<script>
document.getElementById('classic').textContent = window.Chart ? window.Chart.ok : 'missing';
document.getElementById('hashed').textContent = window.THREE ? window.THREE.ok : 'missing';
const built = document.createElement('script');
built.src = 'https://' + 'cdn.jsdelivr.net/npm/other@1.0.0/x.js';
built.onerror = () => { document.getElementById('built').textContent = 'refused'; };
built.onload = () => { document.getElementById('built').textContent = 'loaded'; };
document.head.append(built);
</script>
<script type="module">
import { d3 } from 'https://cdn.jsdelivr.net${MODULE}';
document.getElementById('module').textContent = d3.ok;
</script>
</body></html>`;
    // The hub's listener, as a runner and the page reach it.
    const put = await fetch(`${publicOrigin}/api/workspace/snapshot/draft`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${world.tokenFor('alice')}`, 'content-type': 'application/json', origin: publicOrigin },
      body: JSON.stringify({ commit: 'abc1234', files: boardFiles({ 'widgets/todo/index.html': page }) }),
    });
    expect(put.status, await put.text()).toBe(200);
    await world.hub.context.libraries.settled();
    const cookie = `${sessionCookieName(world.hub.config)}=${world.hub.context.server!.accounts.createSession(idFor('alice'))}`;
    const board = (await (await fetch(`${publicOrigin}/api/board`, { headers: { cookie } })).json()) as { widgets: Record<string, { url: string }> };
    const url = board.widgets.todo!.url;
    expect(url.startsWith(widgetOrigin)).toBe(true);

    const context = await browser.newContext();
    const outside: string[] = [];
    await context.route('**/*', async (route) => {
      const at = new URL(route.request().url());
      if (at.origin === publicOrigin && at.pathname === '/frame') {
        return route.fulfill({ contentType: 'text/html', body: `<!doctype html><iframe sandbox="allow-scripts allow-forms" src="${url}" width="400" height="300"></iframe>` });
      }
      if (at.origin === widgetOrigin) return route.continue();
      outside.push(at.href);
      return route.abort();
    });
    const tab = await context.newPage();
    await tab.goto(`${publicOrigin}/frame`);
    const frame = tab.frameLocator('iframe');
    await expect.poll(async () => frame.locator('#module').textContent(), { timeout: 10_000 }).toBe('module and its part');
    expect(await frame.locator('#classic').textContent()).toBe('classic');
    expect(await frame.locator('#hashed').textContent()).toBe('hashed');
    // An address put together while the page runs is refused by the page's policy, before any request.
    await expect.poll(async () => frame.locator('#built').textContent(), { timeout: 5_000 }).toBe('refused');
    expect(outside).toEqual([]);
    expect(standIn.requests.map((r) => r.path).sort()).toEqual([CLASSIC, HASHED, MODULE, PART].sort());
    await context.close();
  }, 30_000);
});
