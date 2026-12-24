// What search engines may show of the hub itself (search-engines.ts): with SEARCH_ENGINES=on on an open hub
// the page a visitor arrives on, the gallery and the help, each with its title, its description and its one
// address. From the other side: without the setting, without open registration, for somebody signed in and at
// every other address the hub asks them to stay away, in the header and in the document.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HubConfig } from '../src/config.ts';
import { loadConfig } from '../src/config.ts';
import { HELP_PAGES } from '../src/search-engines.ts';
import { boardFiles, removeTempDirs } from './helpers.ts';
import { BASE, createWorld, type World } from './world.ts';

// The page's own document, so that a change to its lines that the hub looks for is noticed here.
const INDEX = fs.readFileSync(path.resolve(import.meta.dirname, '../../shell/index.html'), 'utf8');
const OPEN: Partial<HubConfig> = { registration: 'open', workspaceMode: 'byo', searchEngines: true };
const FOUND = ['/', '/gallery', '/help', ...HELP_PAGES.map((part) => `/help/${part}`)];

let world: World;

async function start(config: Partial<HubConfig>): Promise<void> {
  world = await createWorld({ routineTickMs: 0, config });
  world.addUser('alice');
  fs.mkdirSync(world.hub.config.shellDistDir, { recursive: true });
  fs.writeFileSync(path.join(world.hub.config.shellDistDir, 'index.html'), INDEX);
}

async function load(pathname: string, as?: string): Promise<{ robots: string | null; html: string }> {
  const res = await world.request('GET', pathname, as ? { as } : {});
  expect(res.status, pathname).toBe(200);
  return { robots: res.headers.get('x-robots-tag'), html: await res.text() };
}

/** The hub asks search engines to stay away, and says nothing of the page for them. */
async function staysOut(pathname: string, as?: string): Promise<void> {
  const { robots, html } = await load(pathname, as);
  expect(robots, pathname).toBe('noindex, nofollow');
  expect(html.match(/<meta name="robots"[^>]*>/g), pathname).toEqual(['<meta name="robots" content="noindex, nofollow" />']);
  expect(html, pathname).not.toMatch(/rel="canonical"|og:|<noscript>/);
  expect(html, pathname).toContain('<title>Tilee</title>');
}

beforeEach(() => start(OPEN));
afterEach(() => world.close());
afterAll(removeTempDirs);

describe('an open hub with SEARCH_ENGINES=on', () => {
  it('lets its own pages for visitors be found, each at one address', async () => {
    for (const pathname of FOUND) {
      const { robots, html } = await load(pathname);
      expect(robots, pathname).toBeNull();
      expect(html.match(/<meta name="robots"[^>]*>/g), pathname).toEqual(['<meta name="robots" content="all" />']);
      expect(html.match(/<link rel="canonical"[^>]*>/g), pathname).toEqual([`<link rel="canonical" href="${BASE}${pathname}" />`]);
      expect(html, pathname).toContain(`<meta property="og:url" content="${BASE}${pathname}" />`);
    }
    // The same pages at their other addresses.
    for (const [other, one] of [['/gallery/', '/gallery'], ['/hilfe', '/help'], ['/help/', '/help'], ['/hilfe/tiles', '/help/tiles'], ['/help/tiles/', '/help/tiles'], ['/?from=chat', '/']] as const) {
      const { robots, html } = await load(other);
      expect(robots, other).toBeNull();
      expect(html, other).toContain(`<link rel="canonical" href="${BASE}${one}" />`);
    }
  });

  it('gives them a title, a description and words that need no script', async () => {
    const titles = new Set<string>();
    for (const pathname of ['/', '/gallery', '/help']) {
      const { html } = await load(pathname);
      const title = /<title>([^<]+)<\/title>/.exec(html)![1]!;
      const description = /<meta name="description" content="([^"]+)" \/>/.exec(html)![1]!;
      titles.add(title);
      expect(html, pathname).toContain(`<meta property="og:title" content="${title}" />`);
      expect(html, pathname).toContain(`<meta property="og:description" content="${description}" />`);
      expect(html, pathname).toMatch(/<noscript><h1>[^<]+<\/h1><p>[^<]+<\/p><p><a href="\/gallery">Gallery<\/a> · <a href="\/help">Help<\/a><\/p><\/noscript>/);
    }
    expect(titles.size).toBe(3);
    // A part of the help has no description: a search engine takes one from its text.
    expect((await load('/help/tiles')).html).not.toContain('name="description"');
  });

  it('asks them to stay away from everything else', async () => {
    await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } });
    for (const pathname of ['/alice', '/nobody', '/p/pl_0123456789abcdef', '/shared', '/settings', '/signup', '/forgot', '/explore', '/invite/abc', '/reset/abc', '/imprint', '/impressum', '/privacy', '/terms', '/help/none', '/help/tiles/more', '/gallery/none', '//gallery', '/Gallery']) {
      await staysOut(pathname);
    }
  });

  it('shows somebody signed in no page to be found: `/` is their board', async () => {
    for (const kind of ['published', 'draft']) await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles() } });
    for (const pathname of ['/', '/gallery', '/help']) await staysOut(pathname, 'alice');
  });

  it("writes the server's own name so that it stays a text", async () => {
    await world.close();
    await start({ ...OPEN, appName: '$& "Ann\'s" <board>' });
    const { html } = await load('/gallery');
    expect(html).toContain('<title>Gallery · $&amp; &quot;Ann\'s&quot; &lt;board&gt;</title>');
    expect(html).not.toContain('<board>');
  });
});

describe('every other hub', () => {
  it.each<[string, Partial<HubConfig>]>([
    ['an open one without the setting', { ...OPEN, searchEngines: false }],
    ['one where the setting is left out', { registration: 'open', workspaceMode: 'byo' }],
    ['one of invitations', { ...OPEN, registration: 'invite' }],
    ['a closed one', { ...OPEN, registration: 'closed' }],
  ])('asks search engines to stay away from all of it: %s', async (_, config) => {
    await world.close();
    await start(config);
    for (const pathname of FOUND) await staysOut(pathname);
  });

  it('has the setting off unless it is switched on, and never in local mode', () => {
    expect(loadConfig({ MODE: 'server' }, []).searchEngines).toBe(false);
    expect(loadConfig({ MODE: 'server', SEARCH_ENGINES: 'on' }, []).searchEngines).toBe(true);
    expect(loadConfig({ SEARCH_ENGINES: 'on' }, []).searchEngines).toBe(false);
    expect(() => loadConfig({ MODE: 'server', SEARCH_ENGINES: 'yes' }, [])).toThrow(/SEARCH_ENGINES must be "on" or "off"/);
  });
});
