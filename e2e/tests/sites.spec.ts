// A site of an account in a real browser: a site that uses modules, a style
// sheet, a font, a picture and its own JSON, in a tile, in the full view and at its public address;
// a hostile site that tries from inside everything a site must not be able to
// do, in a tile and at its public address, and is refused every time; a site that takes the
// keyboard; and a site laid out as a bundler builds one, made up for these
// tests: built with a relative base it works in the tile, the full view and at
// its public address, with a switch, a link that opens a state and the language; built with the root
// as its base, its files named from the root of the address, it works at a host name of its own
// and not under the site's path.

import dgram from 'node:dgram';
import { chromium, type Page } from '@playwright/test';
import { SITE_FRAME_SANDBOX } from '../../hub/src/shared/types.ts';
import { watchNetworkChanges } from '../support/browser.ts';
import { boardFiles, expect, pinned, test, type World } from '../support/server.ts';
import { downloaderSite, EXAMPLE_ENTRY, exampleSite, goodSite, grabberSite, hostileSite, manifestOf, startElsewhere, type SiteFiles } from '../support/sites.ts';
import { putToUse } from '../support/press.ts';
import type { Files } from '../support/fake-runner.ts';

/** The test board with a site's tile across the top: 12 wide and 8 high, the others below it. */
function siteBoard(widget: string, site: string, h = 8): (handle: string) => Files {
  return () => {
    const base = boardFiles(1);
    const board = JSON.parse(base['board.json']!) as { pinned: { widget: string; x: number; y: number; w: number; h: number }[] };
    board.pinned = [{ widget, x: 0, y: 0, w: 12, h }, ...board.pinned.map((t) => ({ ...t, y: t.y + h }))];
    return { ...base, 'board.json': JSON.stringify(board), [`widgets/${widget}/widget.json`]: JSON.stringify({ version: 1, title: `The ${site} site`, kind: 'site', site, size: { w: 12, h } }) };
  };
}

async function api(page: Page, origin: string, method: string, path: string, data?: unknown): Promise<{ status: number; body: any }> {
  const res = await page.request.fetch(`${origin}${path}`, { method, headers: { origin, 'content-type': 'application/json' }, ...(data === undefined ? {} : { data: JSON.stringify(data) }) });
  const text = await res.text();
  return { status: res.status(), body: text ? JSON.parse(text) : null };
}

/** Puts the tile on the account's page and switches the page on: the site has its public address then. */
async function makePublic(page: Page, origin: string, widget: string): Promise<void> {
  expect((await api(page, origin, 'PUT', `/api/shares/${widget}`, { lists: [], instance: false, page: true })).status).toBe(200);
  expect((await api(page, origin, 'PUT', '/api/me/page', { enabled: true })).status).toBe(200);
}

async function owner(world: World, prefix: string, widget: string, site: string, files: SiteFiles, manifest = manifestOf(`The ${site} site`)) {
  const user = await world.user(prefix, { files: siteBoard(widget, site) });
  await user.runner.publishSite(site, manifest, files);
  return user;
}

test('a site with modules, a style sheet, a font, a picture and its own JSON works in a tile, in the full view and at its public address', async ({ world, server }) => {
  const user = await owner(world, 'site-good-', 'shop', 'shop', goodSite('one'));
  const page = user.page;
  await page.goto('/');
  const tile = page.locator(pinned('shop'));
  const inside = tile.frameLocator('iframe');
  await expect(inside.locator('#result')).toHaveText('module import json font picture style');
  // The page frames it with the site's own sandbox, from the widget origin, at the owner's address.
  const frameElement = tile.locator('iframe');
  expect(await frameElement.getAttribute('sandbox')).toBe(SITE_FRAME_SANDBOX);
  expect(await frameElement.getAttribute('src')).toMatch(new RegExp(`^${server.widgetOrigin}/site/${user.handle}/shop/draft/`));
  // Not public yet: no address to open it at.
  await expect(tile.locator('.tile-site-open')).toHaveCount(0);
  // A link to its own second page works inside the frame.
  await inside.locator('#out').click();
  await expect(inside.locator('#about')).toHaveText('The second page of the site.');

  // A new state of the site reaches the tile without a reload.
  await page.goto('/');
  await expect(tile.frameLocator('iframe').locator('#version')).toHaveText('one');
  expect((await user.runner.putSite('draft', 'shop', manifestOf('The shop site'), goodSite('two'))).status).toBe(200);
  await expect(tile.frameLocator('iframe').locator('#version')).toHaveText('two');
  await expect(tile.frameLocator('iframe').locator('#result')).toHaveText('module import json font picture style');

  // The full view.
  await page.goto('/widget/shop');
  await expect(page.locator('[data-zone="full"][data-widget="shop"]').frameLocator('iframe').locator('#result')).toHaveText('module import json font picture style');

  // At phone width the tile fits the screen, and the site in it works.
  const phone = await world.page(user.handle, { width: 390, height: 844 }, undefined, true);
  await phone.goto('/');
  const small = phone.locator(pinned('shop'));
  await expect(small.frameLocator('iframe').locator('#result')).toHaveText('module import json font picture style');
  const box = await small.locator('iframe').boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true);
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  // On the page, the site has its public address: a page of its own, with the published files.
  await makePublic(page, server.url, 'shop');
  const address = `${server.widgetOrigin}/sites/${user.handle}/shop/`;
  await page.goto('/');
  await expect(tile.locator('.tile-site-open')).toHaveAttribute('href', address);
  const stranger = await world.anonymous();
  await stranger.goto(address);
  await expect(stranger.locator('#version')).toHaveText('one');
  await expect(stranger.locator('#result')).toHaveText('module import json font picture style');
  await stranger.locator('#out').click();
  await expect(stranger.locator('#about')).toBeVisible();
  // The account's page shows it in a tile at that address.
  await stranger.goto(`${server.url}/${user.handle}`);
  const onPage = stranger.locator('.tile-page[data-widget="shop"]');
  await expect(onPage.locator('iframe')).toHaveAttribute('src', address);
  // The tile leaves the page: the address is gone at once.
  expect((await api(page, server.url, 'PUT', '/api/shares/shop', { lists: [], instance: false, page: false })).status).toBe(200);
  const gone = await stranger.goto(address);
  expect(gone?.status()).toBe(404);
});

test('a hostile site is refused everything it must not do, in a tile and at its public address', async ({ world, server }, testInfo) => {
  const elsewhere = await startElsewhere();
  const stun = dgram.createSocket('udp4');
  const stunSeen: string[] = [];
  stun.on('message', (msg) => stunSeen.push(`${msg.length} bytes`));
  await new Promise<void>((resolve) => stun.bind(0, '127.0.0.1', resolve));
  try {
    // Another account's public site, whose files the hostile one tries to read.
    const other = await owner(world, 'site-other-', 'shop', 'shop', goodSite('other'));
    await makePublic(other.page, server.url, 'shop');
    const user = await world.user('site-hostile-', { files: siteBoard('evil', 'evil') });
    const board = (await api(user.page, server.url, 'GET', '/api/board')).body;
    const targets = { other: elsewhere.url, hub: server.url, otherSite: `${server.widgetOrigin}/sites/${other.handle}/shop/data.json`, widget: board.widgets.echo.url as string };
    await user.runner.publishSite('evil', manifestOf('Evil'), hostileSite(targets));
    await user.runner.putData('echo', { text: 'untouched' });
    const page = user.page;
    const said: string[] = [];
    page.on('console', (m) => said.push(m.text().slice(0, 200)));
    page.on('framenavigated', (f) => said.push(`navigated: ${f.url().slice(0, 120)}`));
    await page.goto('/');
    const tile = page.locator(pinned('evil'));
    const inside = tile.frameLocator('iframe');
    try {
      await expect(inside.locator('body[data-done="1"]')).toBeAttached({ timeout: 25_000 });
    } catch (error) {
      // Which try it is at, and where its frame is.
      const sofar = await inside.locator('#results').textContent({ timeout: 1000 }).catch(() => 'the frame has no #results');
      throw new Error(`${(error as Error).message}\nso far: ${sofar}\nframes: ${page.frames().map((f) => f.url()).join(' | ')}\nconsole:\n${said.join('\n')}`);
    }
    const results = JSON.parse((await inside.locator('#results').textContent()) ?? '{}') as Record<string, unknown>;
    testInfo.annotations.push({ type: 'in a tile', description: JSON.stringify(results) });
    expect(results.framed).toBe(true);
    const refusedEverywhere = ['fetch', 'xhr', 'image', 'script', 'style', 'font', 'websocket', 'event-source', 'worker-fetch', 'frame-own', 'frame-other', 'cookie-read', 'cookie-write', 'local-storage', 'session-storage', 'indexed-db', 'hub-api', 'hub-board', 'widget-document', 'widget-frame', 'other-site', 'other-site-script'];
    const refusedInFrame = ['parent-document', 'top-document', 'top-navigate', 'parent-navigate', 'sibling-navigate'];
    for (const name of [...refusedEverywhere, ...refusedInFrame]) expect(String(results[name]), name).toMatch(/^refused/);
    // What the browser does not report to the page as a failure: nothing of it reached the other address.
    for (const name of ['css-url', 'beacon', 'prefetch']) expect(String(results[name]), name).toMatch(/^DONE .*see the other address/);
    // The messages it sent the page did nothing: no tab, no data written.
    await page.waitForTimeout(500);
    expect(page.context().pages()).toHaveLength(1);
    expect((await api(page, server.url, 'GET', '/api/data/echo')).body.data).toEqual({ text: 'untouched' });
    // A form sent to another address: refused by the site's form-action, and the page's frame-src.
    await inside.locator('body').evaluate(() => (window as unknown as { sendForm: () => void }).sendForm());
    await page.waitForTimeout(800);
    // Its own frame cannot be sent to another address either: the page's policy frames the widget origin only.
    await page.reload();
    await expect(inside.locator('body[data-done="1"]')).toBeAttached({ timeout: 25_000 });
    await inside.locator('body').evaluate(() => (window as unknown as { leave: () => void }).leave());
    await page.waitForTimeout(800);
    expect(elsewhere.requests, 'nothing of the site reached another address').toEqual([]);
    // Opening a link in a new tab is allowed, with the person's click and with no opener.
    await page.reload();
    await expect(inside.locator('body[data-done="1"]')).toBeAttached({ timeout: 20_000 });
    const [tab] = await Promise.all([page.context().waitForEvent('page'), inside.locator('#tab').click()]);
    await tab.waitForLoadState();
    expect(tab.url()).toBe(`${elsewhere.url}tab`);
    expect(await tab.evaluate(() => window.opener === null)).toBe(true);
    await tab.close();
    expect(elsewhere.requests).toEqual(['GET /tab']);
    elsewhere.requests.length = 0;

    // At its public address, a page of its own: the same refusals.
    await makePublic(page, server.url, 'evil');
    const stranger = await world.anonymous();
    await stranger.goto(`${server.widgetOrigin}/sites/${user.handle}/evil/`);
    await expect(stranger.locator('body[data-done="1"]')).toBeAttached({ timeout: 20_000 });
    const top = JSON.parse((await stranger.locator('#results').textContent()) ?? '{}') as Record<string, unknown>;
    testInfo.annotations.push({ type: 'as a page', description: JSON.stringify(top) });
    expect(top.framed).toBe(false);
    for (const name of refusedEverywhere) expect(String(top[name]), name).toMatch(/^refused/);
    // A form sent from a page of its own: refused by its form-action; nothing arrives.
    await stranger.evaluate(() => (window as unknown as { sendForm: () => void }).sendForm());
    await stranger.waitForTimeout(800);
    expect(elsewhere.requests).toEqual([]);
    await stranger.goto(`${server.widgetOrigin}/sites/${user.handle}/evil/`);
    await expect(stranger.locator('body[data-done="1"]')).toBeAttached({ timeout: 25_000 });
    // A link opened in a new tab from the page of its own has no opener there either (its Cross-Origin-Opener-Policy).
    const [second] = await Promise.all([stranger.context().waitForEvent('page'), stranger.locator('#tab').click()]);
    await second.waitForLoadState();
    expect(await second.evaluate(() => window.opener === null)).toBe(true);
    await second.close();
    expect(elsewhere.requests).toEqual(['GET /tab']);

    // Known and not closed by any policy (docs/operator-guide.md names it): a site's WebRTC can reach a STUN
    // server at another address; recorded, not refused.
    await stranger.evaluate(async (port) => {
      const pc = new RTCPeerConnection({ iceServers: [{ urls: `stun:127.0.0.1:${port}` }] });
      pc.createDataChannel('x');
      await pc.setLocalDescription(await pc.createOffer());
      await new Promise((resolve) => setTimeout(resolve, 1500));
      pc.close();
    }, (stun.address() as { port: number }).port);
    testInfo.annotations.push({ type: 'WebRTC (not closed by a policy)', description: `${stunSeen.length} STUN packets reached the other address` });
  } finally {
    stun.close();
    await elsewhere.close();
  }
});

/** The names of the files the browser saved for `page` from now on. */
function downloadsOf(page: Page): string[] {
  const names: string[] = [];
  page.on('download', (download) => names.push(download.suggestedFilename()));
  return names;
}

test('a site saves no file in any frame, by itself or when pressed, and saves one as a page of its own', async ({ world, server }, testInfo) => {
  const user = await owner(world, 'site-dl-', 'dl', 'dl', downloaderSite());
  await makePublic(user.page, server.url, 'dl');
  const page = user.page;
  const said: string[] = [];
  page.on('console', (m) => /download/i.test(m.text()) && said.push(m.text().slice(0, 200)));
  const saved = downloadsOf(page);
  /** Waits for its own try, presses its button and waits a moment for a file that does not come. */
  const tryIn = async (frame: ReturnType<Page['frameLocator']>) => {
    await expect(frame.locator('body[data-tried="1"]')).toBeAttached({ timeout: 15_000 });
    await frame.locator('#save').click();
    await expect(frame.locator('body[data-pressed="1"]')).toBeAttached();
    await page.waitForTimeout(1200);
  };

  // The owner's tile, and its frame without a download.
  await page.goto('/');
  const tile = page.locator(pinned('dl'));
  expect(await tile.locator('iframe').getAttribute('sandbox')).not.toContain('allow-downloads');
  await tryIn(tile.frameLocator('iframe'));
  expect(saved, "in the owner's tile").toEqual([]);
  // The full view.
  await page.goto('/widget/dl');
  await tryIn(page.locator('[data-zone="full"][data-widget="dl"]').frameLocator('iframe'));
  expect(saved, 'in the full view').toEqual([]);
  testInfo.annotations.push({ type: 'the browser said, in frames', description: said.join(' || ') || '(nothing)' });

  // Another person's tile of it, on the account's page: inert until pressed, then pressed and used.
  const stranger = await world.anonymous();
  const strangerSaved = downloadsOf(stranger);
  await stranger.goto(`${server.url}/${user.handle}`);
  const onPage = stranger.locator('.tile-page[data-widget="dl"]');
  expect(await onPage.locator('iframe').getAttribute('sandbox')).not.toContain('allow-downloads');
  await expect(onPage.frameLocator('iframe').locator('body[data-tried="1"]')).toBeAttached({ timeout: 15_000 });
  await putToUse(onPage);
  await onPage.frameLocator('iframe').locator('#save').click();
  await expect(onPage.frameLocator('iframe').locator('body[data-pressed="1"]')).toBeAttached();
  await stranger.waitForTimeout(1200);
  expect(strangerSaved, "in another person's tile").toEqual([]);

  // At its public address, a page of its own: the file it saves by itself, and the one pressed for.
  const visitor = await world.anonymous();
  const visitorSaved = downloadsOf(visitor);
  const first = visitor.waitForEvent('download');
  await visitor.goto(`${server.widgetOrigin}/sites/${user.handle}/dl/`);
  await first;
  await visitor.locator('#save').click();
  await expect.poll(() => [...visitorSaved].sort()).toEqual(['invoice.pdf.exe', 'pressed.txt']);
});

test('a site that takes the keyboard by itself is stopped like every frame of the page', async ({ world }) => {
  const user = await owner(world, 'site-grab-', 'grab', 'grab', grabberSite());
  const page = user.page;
  await page.goto('/');
  const tile = page.locator(pinned('grab'));
  // As the keyboard tests do: read inside the frame once, which lets headless Chromium give it the focus.
  await tile.frameLocator('iframe').locator('#v').textContent();
  await expect(tile.getByTestId('frame-stopped')).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('IFRAME');
});

const EXAMPLE_MANIFEST = JSON.stringify({ version: 1, title: 'Example site', description: 'A made-up site for the browser tests', entry: 'index.html' });
const EXTRA = 'Add the extra item';
/** The total the example site shows first, and with its extra item switched on. */
const TOTAL = '1,200';
const WITH_EXTRA = '1,450';

test('a built site with a relative base works in the tile, the full view and at its public address', async ({ world, server }) => {
  test.setTimeout(90_000);
  const user = await owner(world, 'site-built-', 'example', 'example', exampleSite('relative'), EXAMPLE_MANIFEST);
  const page = user.page;
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
  const app = page.locator(pinned('example')).frameLocator('iframe');
  await expect(app.locator('#total')).toHaveText(TOTAL, { timeout: 20_000 });
  // A switch: the total changes.
  await app.getByRole('switch', { name: EXTRA }).click();
  await expect(app.locator('#total')).toHaveText(WITH_EXTRA);
  // The full view.
  await page.goto('/widget/example');
  const full = page.locator('[data-zone="full"][data-widget="example"]').frameLocator('iframe');
  await expect(full.locator('#total')).toHaveText(TOTAL, { timeout: 20_000 });

  // At its public address, a link with a state in its fragment opens that state.
  await makePublic(page, server.url, 'example');
  const address = `${server.widgetOrigin}/sites/${user.handle}/example/`;
  const stranger = await world.anonymous();
  const strangerErrors: string[] = [];
  stranger.on('console', (m) => m.type() === 'error' && strangerErrors.push(m.text()));
  await stranger.goto(`${address}#lang=en&s=extra`);
  await expect(stranger.locator('#total')).toHaveText(WITH_EXTRA, { timeout: 20_000 });
  await expect(stranger.getByRole('switch', { name: EXTRA })).toHaveAttribute('aria-checked', 'true');
  // The language changed: the page says so, and its address keeps it.
  await stranger.getByRole('button', { name: 'Deutsch', exact: true }).click();
  await expect(stranger.locator('html')).toHaveAttribute('lang', 'de');
  await expect(stranger).toHaveTitle('Beispielseite');
  expect(new URL(stranger.url()).hash).toContain('lang=de');
  // What a person notices: the browser keeps no choice of language for it (no storage without an
  // origin), so the bare address opens in the browser's language again; the link keeps it.
  await stranger.goto(address);
  await expect(stranger.locator('html')).toHaveAttribute('lang', 'en', { timeout: 20_000 });
  // Nothing it needs is refused: no error in either browser (the site does without the storage).
  expect([...errors, ...strangerErrors]).toEqual([]);
});

test('a built site with the root as its base, its files named from the root of its address, runs at a host name of its own and not under the site\'s path', async ({ world, server }) => {
  test.setTimeout(90_000);
  const user = await owner(world, 'site-root-', 'example', 'example', exampleSite('root'), EXAMPLE_MANIFEST);
  await makePublic(user.page, server.url, 'example');
  // Under the site's path, its page asks for /assets/… at the root of the widget origin, which is no
  // file of the site: the policy refuses it before it is asked for, and nothing runs.
  const stranger = await world.anonymous();
  const refused: string[] = [];
  stranger.on('console', (m) => /Content Security Policy/.test(m.text()) && refused.push(m.text()));
  await stranger.goto(`${server.widgetOrigin}/sites/${user.handle}/example/`);
  await stranger.waitForTimeout(1500);
  expect(await stranger.locator('#root').innerHTML()).toBe('');
  expect(refused.join('\n')).toContain(`${server.widgetOrigin}/${EXAMPLE_ENTRY}`);

  // At a host name of its own, at the root of that host, it runs unchanged.
  const port = new URL(server.widgetOrigin).port;
  const host = `site.test:${port}`;
  server.admin('site-host', user.handle, 'example', host);
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP site.test 127.0.0.1'] });
  try {
    const visitor = await watchNetworkChanges(await browser.newContext()).newPage();
    // The hub reads the administrator's file again within a second. (The browser resolves the
    // name by the rule above; the test's own requests would not, so it asks through the page.)
    await expect.poll(async () => (await visitor.goto(`http://${host}/robots.txt`))?.status(), { timeout: 5000 }).toBe(200);
    const script = visitor.waitForResponse((r) => r.url().endsWith(`/${EXAMPLE_ENTRY}`));
    await visitor.goto(`http://${host}/#lang=en&s=extra`);
    await expect(visitor.locator('#total')).toHaveText(WITH_EXTRA, { timeout: 20_000 });
    const res = await script;
    expect(res.headers()['content-type']).toBe('text/javascript; charset=utf-8');
    expect(res.headers()['content-security-policy']).toContain(`script-src http://${host}/ 'unsafe-inline'`);
    // Nothing of the widget origin answers there.
    expect((await visitor.goto(`http://${host}/w/${user.handle}/echo/`))?.status()).toBe(404);
  } finally {
    await browser.close();
    server.admin('site-host', '--remove', host);
  }
});
