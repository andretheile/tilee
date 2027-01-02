// What search engines may show of the server itself: with SEARCH_ENGINES=on on an open one the page on which a visitor
// arrives, what Tilee is, the gallery, how to have a Tilee of one's own and the help, each with its title, its description and its one
// address, and a list of them. From the other side: without the setting, without open registration, for somebody signed
// in and at every other address it asks them to stay away, in the header and in the document.

import fs from 'node:fs';
import { afterEach, expect, it } from 'vitest';
import { publish } from '../support/board.ts';
import { builtPage } from '../support/built-page.ts';
import { createMailWorld } from '../support/mail-world.ts';
import { closeWorlds, type World } from '../support/world.ts';

const file = (at: string) => fs.readFileSync(new URL(`../../../${at}`, import.meta.url), 'utf8');
const { pages: HELP } = JSON.parse(file('docs/test-vectors/help-pages.json')) as { pages: string[] };
const FOUND = ['/', '/about', '/gallery', '/selfhost', '/help', ...HELP.map((part) => `/help/${part}`)];

let world: World;
afterEach(closeWorlds);

/** An open server that is to be found, with the page's own document, so that a change to its lines is noticed here. */
async function start(env: Record<string, string> = {}): Promise<void> {
  const page = await builtPage({ 'index.html': file('shell/index.html') });
  world = await createMailWorld({ env: { SHELL_DIST_DIR: page, REGISTRATION: 'open', WORKSPACE_MODE: 'byo', SEARCH_ENGINES: 'on', ...env } });
}

async function load(at: string, as?: string): Promise<{ robots: string | null; html: string }> {
  const { status, headers, text } = await world.api('GET', at, { as });
  expect(status, at).toBe(200);
  return { robots: headers.get('x-robots-tag'), html: text };
}

/** Search engines are asked to stay away, and nothing is said of the page for them. */
async function staysOut(at: string, as?: string): Promise<void> {
  const { robots, html } = await load(at, as);
  expect(robots, at).toBe('noindex, nofollow');
  expect(html.match(/<meta name="robots"[^>]*>/g), at).toEqual(['<meta name="robots" content="noindex, nofollow" />']);
  expect(html, at).not.toMatch(/rel="canonical"|og:|<noscript>/);
  expect(html, at).toContain('<title>Tilee</title>');
}

it('shows the pages for visitors, each at one address', async () => {
  await start();
  const others = [['/gallery/', '/gallery'], ['/hilfe', '/help'], ['/help/', '/help'], ['/hilfe/tiles', '/help/tiles'], ['/help/tiles/', '/help/tiles'], ['/?from=chat', '/']];
  for (const [at, one] of [...FOUND.map((at) => [at, at]), ...others] as [string, string][]) {
    const { robots, html } = await load(at);
    expect(robots, at).toBeNull();
    expect(html.match(/<meta name="robots"[^>]*>/g), at).toEqual(['<meta name="robots" content="all" />']);
    expect(html.match(/<link rel="canonical"[^>]*>/g), at).toEqual([`<link rel="canonical" href="${world.origin}${one}" />`]);
    expect(html, at).toContain(`<meta property="og:url" content="${world.origin}${one}" />`);
  }
});

it('lists exactly these pages for them, and keeps nobody from reading', async () => {
  await start();
  const robots = await world.api('GET', '/robots.txt');
  expect([robots.status, robots.headers.get('content-type'), robots.text]).toEqual([200, 'text/plain; charset=utf-8', `User-agent: *\nAllow: /\n\nSitemap: ${world.origin}/sitemap.xml\n`]);
  const sitemap = await world.api('GET', '/sitemap.xml');
  expect([sitemap.status, sitemap.headers.get('content-type')]).toEqual([200, 'application/xml']);
  expect([...sitemap.text.matchAll(/<url><loc>([^<]+)<\/loc><\/url>/g)].map(([, at]) => at)).toEqual(FOUND.map((at) => `${world.origin}${at}`));
});

it('gives them a title, a description and words that need no script', async () => {
  await start();
  const titles = new Set<string>();
  for (const at of ['/', '/about', '/gallery', '/selfhost', '/help']) {
    const { html } = await load(at);
    const [, title] = /<title>([^<]+)<\/title>/.exec(html)!;
    const [, description] = /<meta name="description" content="([^"]+)" \/>/.exec(html)!;
    titles.add(title!);
    expect(html, at).toContain(`<meta property="og:title" content="${title}" />`);
    expect(html, at).toContain(`<meta property="og:description" content="${description}" />`);
    expect(html, at).toContain(`<body>\n    <noscript><h1>${title}</h1><p>${description}</p><p><a href="/gallery">Gallery</a> · <a href="/help">Help</a></p></noscript>`);
  }
  expect([...titles]).toEqual(['Example · Personal apps you can change until they fit', 'What is Example?', 'Gallery · Example', 'A Tilee of your own · Example', 'Help · Example']);
  // A part of the help has no description: a search engine takes one from its text.
  expect((await load('/help/tiles')).html).not.toContain('name="description"');
});

it('shows a large picture beside a link, and the icon where the server has a name of its own', async () => {
  const picture = fs.readFileSync(new URL('../../../shell/public/link-picture.png', import.meta.url));
  const page = await builtPage({ 'index.html': file('shell/index.html'), 'link-picture.png': picture });
  await start({ SHELL_DIST_DIR: page, APP_NAME: 'Tilee' });
  const { html } = await load('/');
  const said = (name: string) => new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)" />`).exec(html)?.[1];
  expect([said('og:image'), said('twitter:card')]).toEqual([`${world.origin}/link-picture.png`, 'summary_large_image']);
  const { status, headers } = await world.api('GET', '/link-picture.png');
  expect([status, headers.get('content-type')]).toEqual([200, 'image/png']);
  // A PNG says its size at the bytes 16 and 20.
  expect([picture.readUInt32BE(16), picture.readUInt32BE(20)].map(String)).toEqual([said('og:image:width'), said('og:image:height')]);
  // WhatsApp shows none from 600 KB on.
  expect(picture.length).toBeLessThan(600_000);

  await world.restart(undefined, { APP_NAME: 'Example' });
  expect((await load('/')).html).toContain(`<meta property="og:image" content="${world.origin}/icon-512.png" />\n    <meta name="twitter:card" content="summary" />`);
});

it('keeps them away from everything else, and from all that somebody signed in sees', async () => {
  await start({ PAGES: 'on' });
  await world.addUser('alice');
  await publish(world, 'alice');
  expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
  const others = ['/alice', '/nobody', '/p/pl_0123456789abcdef', '/shared', '/settings', '/signup', '/forgot', '/explore', '/invite/abc', '/reset/abc'];
  const texts = ['/imprint', '/impressum', '/privacy', '/terms'];
  for (const at of [...others, ...texts, '/help/none', '/help/tiles/more', '/gallery/none', '//gallery', '/Gallery']) await staysOut(at);
  for (const at of ['/', '/gallery', '/help']) await staysOut(at, 'alice');
});

it("writes the server's own name so that it stays a text", async () => {
  await start({ APP_NAME: '$& "Ann\'s" <board>' });
  const { html } = await load('/gallery');
  expect(html).toContain("<title>Gallery · $&amp; &quot;Ann's&quot; &lt;board&gt;</title>");
  expect(html).not.toContain('<board>');
});

it.each([
  ['an open one without the setting', { SEARCH_ENGINES: '' }],
  ['one of invitations', { REGISTRATION: 'invite' }],
  ['a closed one', { REGISTRATION: 'closed' }],
])('shows nothing of any other server: %s', async (_, env) => {
  await start(env);
  for (const at of FOUND) await staysOut(at);
  for (const at of ['/robots.txt', '/sitemap.xml']) expect((await world.api('GET', at)).status, at).toBe(404);
});
