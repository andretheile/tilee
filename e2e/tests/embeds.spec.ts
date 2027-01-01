// Embed tiles end to end, with a local https site as the embedded page: an
// embed waits for the owner's consent, is allowed and shown; it gets no referrer; a redirect to a
// host nobody allowed is blocked by the shell's policy; a page of one embed shows it edge to edge.

import type { Browser } from '@playwright/test';
import { boardFiles, expect, pinned, signIn, test } from '../support/server.ts';
import type { ServerHub } from '../support/hub.ts';
import { startTestSite, type TestSite } from '../support/test-site.ts';

let site: TestSite;
test.beforeAll(async () => {
  site = await startTestSite();
});
test.afterAll(async () => {
  await site.close();
});

const embed = (url: string, title: string, w = 12, h = 4) => JSON.stringify({ version: 1, title, kind: 'embed', embed: { url }, size: { w, h } });

/** A browser context that accepts the test site's own certificate, signed in as `handle` or not. */
async function context(browser: Browser, server: ServerHub, handle?: string) {
  const ctx = await browser.newContext({ baseURL: server.url, ignoreHTTPSErrors: true });
  if (handle) await signIn(ctx, server, handle);
  return ctx;
}

test('an embed waits for consent, is allowed, shown, and never framed for another host', async ({ world, server, browser }) => {
  const files = () => {
    const base = boardFiles(1);
    const board = JSON.parse(base['board.json']!) as { pinned: object[] };
    board.pinned.push({ widget: 'site', x: 0, y: 4, w: 8, h: 4 }, { widget: 'hop', x: 8, y: 4, w: 4, h: 4 });
    return {
      ...base,
      'board.json': JSON.stringify(board),
      'widgets/site/widget.json': embed(`${site.url}hello`, 'Test site', 8),
      'widgets/hop/widget.json': embed(`${site.url}redirect`, 'Redirect', 4),
    };
  };
  const alice = await world.user('alice', { name: 'Alice Example', files });
  await alice.runner.connect();
  const ctx = await context(browser, server, alice.handle);
  const page = await ctx.newPage();
  try {
    const first = await page.goto('/');
    // Nothing is allowed yet, so the policy frames no other site.
    expect(first?.headers()['content-security-policy']).not.toContain(site.host);
    const tile = page.locator(pinned('site'));
    await expect(tile.getByText('Waiting for your consent')).toBeVisible();
    await expect(tile.locator('iframe')).toHaveCount(0);
    expect(site.requests).toEqual([]);

    // The consent dialog says what the site will see; allowing it loads the page again.
    await tile.getByRole('button', { name: `Allow ${site.host}…` }).click();
    const dialog = page.getByRole('dialog', { name: `Show ${site.host} on your board?` });
    await expect(dialog).toContainText('can see the internet address of everyone who sees this tile');
    await expect(dialog.locator('.embed-address')).toHaveText(`${site.url}hello`);
    const reloaded = page.waitForEvent('load');
    await dialog.getByRole('button', { name: `Allow ${site.host}` }).click();
    await reloaded;
    await expect(page.locator(pinned('site')).locator('iframe')).toBeVisible();
    const frame = page.frameLocator(`${pinned('site')} iframe`);
    await expect(frame.locator('#site')).toHaveText('The embedded test site');
    await expect(frame.locator('#path')).toHaveText('/hello');
    // No referrer reaches the site.
    await expect(frame.locator('#referrer')).toHaveText('referrer:');
    const policy = (await page.request.get('/')).headers()['content-security-policy'] ?? '';
    expect(policy).toMatch(new RegExp(`frame-src ${server.widgetOrigin} https://${site.host.replace('.', '\\.')}(;|$)`));
    expect(await page.locator(`${pinned('site')} iframe`).getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-forms allow-popups');
    await expect(page.locator(`${pinned('site')} .tile-embed-note`)).toHaveAttribute('title', new RegExp(`doesn’t allow other pages to show it`));

    // The redirecting embed is on an allowed host, but it sends the frame to one that is not: the
    // browser never asks for it.
    await expect(page.locator(`${pinned('hop')} iframe`)).toBeVisible();
    await expect.poll(() => site.requests.some((r) => r.endsWith(' /redirect'))).toBe(true);
    await page.waitForTimeout(500);
    expect(site.requests.filter((r) => r.includes('/evil'))).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('a page of one embed shows it edge to edge, to strangers too', async ({ world, server, browser }) => {
  const files = () => ({
    ...boardFiles(1),
    'board.json': JSON.stringify({ version: 1, title: 'Budget board', pinned: [{ widget: 'echo', x: 0, y: 0, w: 4, h: 2 }], page: { pinned: [{ widget: 'budget', x: 0, y: 0, w: 12, h: 8 }] } }),
    'widgets/budget/widget.json': embed(`${site.url}budget`, 'Budget Simulator', 12, 8),
  });
  const owner = await world.user('fiscal', { name: 'Fiscal Office', files });
  const headers = { origin: server.url, 'content-type': 'application/json' };
  expect((await owner.page.request.put('/api/me/embed-hosts', { headers, data: { hosts: [site.host] } })).status()).toBe(200);
  expect((await owner.page.request.put('/api/me/page', { headers, data: { enabled: true, about: 'What the budget does' } })).status()).toBe(200);
  expect((await owner.page.request.put('/api/shares/budget', { headers, data: { lists: [], instance: false, page: true } })).status()).toBe(200);

  const ctx = await context(browser, server);
  const stranger = await ctx.newPage();
  try {
    const response = await stranger.goto(`/${owner.handle}`);
    expect(response?.headers()['content-security-policy']).toContain(`https://${site.host}`);
    await expect(stranger.locator('.page-view[data-full]')).toBeVisible();
    // The header is one line: the name, no about line, no footnote.
    await expect(stranger.locator('.page-name')).toContainText('Fiscal Office');
    await expect(stranger.locator('.page-about-line, .page-made')).toHaveCount(0);
    const frame = stranger.frameLocator('.tile-page[data-widget="budget"] iframe');
    await expect(frame.locator('#path')).toHaveText('/budget');
    const box = await stranger.locator('.tile-page[data-widget="budget"] iframe').boundingBox();
    const viewport = stranger.viewportSize();
    expect(box?.width).toBeGreaterThan((viewport?.width ?? 0) - 4);
    // Another account's page frames none of this host.
    const other = await world.user('other');
    expect((await other.page.request.put('/api/me/page', { headers, data: { enabled: true } })).status()).toBe(200);
    expect((await stranger.goto(`/${other.handle}`))?.headers()['content-security-policy']).not.toContain(site.host);
  } finally {
    await ctx.close();
  }
});
