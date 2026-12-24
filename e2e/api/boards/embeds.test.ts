// Embed tiles: the widget kind, the account's allowed hosts, and the shell's
// policy, which lists exactly the embed hosts that the page being opened needs. From the attacker's
// side: an agent can write an embed and never allow its host; nobody but the owner sees an embed
// whose host is not allowed; the policy of one page never lists a host of an account that page does
// not show.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardFiles, publish } from '../support/board.ts';
import { builtPage } from '../support/built-page.ts';
import type { BoardResponse, PageResponse, SharedResponse } from '../support/types.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World;

const embed = (url: string, title = 'Budget') => JSON.stringify({ version: 1, title, kind: 'embed', embed: { url }, size: { w: 12, h: 8 } });

const aliceFiles = () =>
  boardFiles({
    'board.json': JSON.stringify({ version: 1, title: 'Alice', pinned: [{ widget: 'budget', x: 0, y: 0, w: 12, h: 8 }, { widget: 'todo', x: 0, y: 8, w: 4, h: 3 }] }),
    'widgets/budget/widget.json': embed('https://notes.example.org/sim?x=1'),
  });

beforeEach(async () => {
  world = await createWorld({ env: { SHELL_DIST_DIR: await builtPage({ 'index.html': '<!doctype html><html><head><meta name="robots" content="noindex, nofollow" /></head><body></body></html>' }) } });
  await world.addUsers('alice', 'bob', 'carol');
  await publish(world, 'alice', aliceFiles());
  await publish(world, 'bob', boardFiles({ 'widgets/maps/widget.json': embed('https://maps.example.net:8443/', 'Maps') }));
});
afterEach(() => world.close());

const hosts = (as: string, list: string[]) => world.api('PUT', '/api/me/embed-hosts', { as, body: { hosts: list } });
/** The frame sources of the shell's policy for one load of `pathname`. */
async function frameSources(pathname: string, as?: string): Promise<string[]> {
  const res = await world.request('GET', pathname, as ? { as } : {});
  expect(res.status).toBe(200);
  const csp = res.headers.get('content-security-policy') ?? '';
  const html = await res.text();
  const sources = /frame-src ([^;]+)/.exec(csp)?.[1]?.split(' ') ?? [];
  // The page knows what its policy allows.
  const meta = /<meta name="board-frame-hosts" content="([^"]*)"/.exec(html)?.[1] ?? '';
  expect(sources.slice(1)).toEqual(meta ? meta.split(' ').map((h) => `https://${h}`) : []);
  return sources;
}

describe('the embed kind', () => {
  it('is a widget.json with an https address and no document', async () => {
    const board = (await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' })).body;
    expect(board.widgets.budget).toMatchObject({
      manifest: { kind: 'embed', embed: { url: 'https://notes.example.org/sim?x=1' }, title: 'Budget' },
      embed: { url: 'https://notes.example.org/sim?x=1', host: 'notes.example.org', allowed: false },
      // Until the host is allowed, there is nothing to frame.
      url: '',
    });
    expect(board.problems.filter((p) => p.file.startsWith('widgets/budget'))).toEqual([]);
    expect(board.frameHosts).toEqual([]);
  });

  it('refuses an address that is not https, and ignores a document next to it', async () => {
    for (const url of ['http://notes.example.org/', 'javascript:alert(1)', 'https://user:pw@notes.example.org/', 'data:text/html,hi', 'https://exa mple.org/']) {
      await publish(world, 'carol', boardFiles({ 'widgets/bad/widget.json': embed(url) }));
      const board = (await world.api<BoardResponse>('GET', '/api/board', { as: 'carol' })).body;
      expect(board.widgets.bad, url).toBeUndefined();
      expect(board.problems.some((p) => p.file === 'widgets/bad/widget.json' && /https address/.test(p.message)), url).toBe(true);
    }
    await publish(world, 'carol', boardFiles({ 'widgets/doc/widget.json': embed('https://ok.example.org/'), 'widgets/doc/index.html': '<script>steal()</script>' }));
    const board = (await world.api<BoardResponse>('GET', '/api/board', { as: 'carol' })).body;
    expect(board.widgets.doc?.manifest.kind).toBe('embed');
    expect(board.problems.some((p) => p.file === 'widgets/doc/index.html' && /ignored/.test(p.message))).toBe(true);
    // The document is never served, not even at a signed address.
    const signed = board.widgets.todo!.url.replace('/todo/', '/doc/');
    expect((await world.widget(signed)).status).not.toBe(200);
  });
});

describe('allowed hosts', () => {
  it('are changed only with a session, checked, and at most 20', async () => {
    expect((await world.api('PUT', '/api/me/embed-hosts', { token: 'alice', body: { hosts: ['notes.example.org'] } })).status).toBe(403);
    expect((await world.api('GET', '/api/me/embed-hosts', { token: 'alice' })).status).toBe(403);
    for (const bad of ['https://notes.example.org', 'notes.example.org/path', '*.example.org', 'exa mple.org', "a'; script-src *", 'x'.repeat(300)]) {
      expect((await hosts('alice', [bad])).status, bad).toBe(400);
    }
    expect((await hosts('alice', Array.from({ length: 21 }, (_, i) => `h${i}.example.org`))).status).toBe(400);
    expect((await hosts('alice', ['Notes.Example.org', 'notes.example.org:443', 'maps.example.net:8443'])).body).toEqual({ hosts: ['maps.example.net:8443', 'notes.example.org'] });
  });

  it('let the owner\'s board frame the embed, and nobody else\'s board sees an embed before that', async () => {
    const list = (await world.api('POST', '/api/lists', { as: 'alice', body: { name: 'Family' } })).body.id;
    await world.api('PUT', `/api/lists/${list}/members/bob`, { as: 'alice' });
    expect((await world.api('PUT', '/api/shares/budget', { as: 'alice', body: { lists: [{ id: list, access: 'view' }], instance: false, page: true } })).status).toBe(200);
    await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } });
    // Shared, but its host is not allowed: Bob, Carol and strangers get nothing of it.
    expect((await world.api('GET', '/api/shared', { as: 'bob' })).body.widgets).toEqual([]);
    expect(Object.keys((await world.api<PageResponse>('GET', '/api/pages/alice')).body.widgets)).toEqual([]);
    expect((await world.api('GET', '/api/shared/alice/budget/data', { as: 'bob' })).status).toBe(404);

    const shell = await world.shell('bob');
    await hosts('alice', ['notes.example.org']);
    await shell.waitFor((e) => e.event === 'shared');
    const board = (await world.api<BoardResponse>('GET', '/api/board', { as: 'alice' })).body;
    expect(board.widgets.budget).toMatchObject({ url: 'https://notes.example.org/sim?x=1', embed: { allowed: true } });
    expect(board.frameHosts).toEqual(['notes.example.org']);
    expect((await world.api('GET', '/api/shared', { as: 'bob' })).body.widgets).toEqual([
      expect.objectContaining({ ref: '@alice/budget', url: 'https://notes.example.org/sim?x=1' }),
    ]);
    const page = (await world.api<PageResponse>('GET', '/api/pages/alice')).body;
    expect(page.widgets.budget).toMatchObject({ url: 'https://notes.example.org/sim?x=1', embed: { host: 'notes.example.org', allowed: true } });
    expect(page.frameHosts).toEqual(['notes.example.org']);
    // Taking the host back ends it for everyone.
    await hosts('alice', []);
    expect(Object.keys((await world.api<PageResponse>('GET', '/api/pages/alice')).body.widgets)).toEqual([]);
    expect((await world.api('GET', '/api/shared', { as: 'bob' })).body.widgets).toEqual([]);
  });
});

describe('the shell\'s policy', () => {
  it('lists exactly the hosts the page being opened needs, and never a host of another account', async () => {
    await hosts('alice', ['notes.example.org', 'unused.example.org']);
    await hosts('bob', ['maps.example.net:8443']);
    const widgetOrigin = world.widgetOrigin;
    // Alice's board: her own allowed embed, not the allowed host she uses for nothing, not Bob's.
    expect(await frameSources('/', 'alice')).toEqual([widgetOrigin, 'https://notes.example.org']);
    expect(await frameSources('/widget/budget', 'alice')).toEqual([widgetOrigin, 'https://notes.example.org']);
    expect(await frameSources('/', 'bob')).toEqual([widgetOrigin, 'https://maps.example.net:8443']);
    expect(await frameSources('/', 'carol')).toEqual([widgetOrigin]);
    expect(await frameSources('/')).toEqual([widgetOrigin]);

    // Alice's page, which shows budget to the public: only her host, for anyone.
    await world.api('PUT', '/api/shares/budget', { as: 'alice', body: { lists: [], instance: false, page: true } });
    await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } });
    for (const as of [undefined, 'bob', 'carol']) expect(await frameSources('/alice', as)).toEqual([widgetOrigin, 'https://notes.example.org']);
    // Bob's page is off; his host is in nobody's policy but his own board's.
    expect(await frameSources('/bob')).toEqual([widgetOrigin]);
    expect(await frameSources('/nobody')).toEqual(await frameSources('/bob'));
    // A shared embed is on Carol's board once shared with her, with its owner's host only.
    await world.api('PUT', '/api/shares/maps', { as: 'bob', body: { lists: [], instance: 'view' } });
    expect(await frameSources('/shared', 'carol')).toEqual([widgetOrigin, 'https://maps.example.net:8443']);
    // A public link to the embed: its host.
    const link = (await world.api('POST', '/api/shares/budget/public-link', { as: 'alice' })).body.url as string;
    expect(await frameSources(new URL(link).pathname)).toEqual([widgetOrigin, 'https://notes.example.org']);
  });

  it('lists the hosts of what others share in every way, of those only who allow the host', async () => {
    // Each owner shares an embed, and a plain tile beside it, in one way; `site` shares on a page only.
    const owners = { person: ['good'], list: ['good'], everyone: ['good', 'other'], other: ['other'], none: [], unshared: ['good'], suspended: ['good'], site: ['good'] };
    for (const [owner, allowed] of Object.entries(owners)) {
      await world.addUser(owner);
      await publish(world, owner, boardFiles({ 'widgets/tool/widget.json': embed(`https://${owner}.good.example.org/`) }));
      expect((await hosts(owner, allowed.map((name) => `${owner}.${name}.example.org`))).status).toBe(200);
    }
    const share = async (owner: string, widget: string, body: Record<string, unknown>) =>
      expect((await world.api('PUT', `/api/shares/${widget}`, { as: owner, body: { lists: [], instance: false, ...body } })).status).toBe(200);
    const { id } = (await world.api('POST', '/api/lists', { as: 'list', body: { name: 'Family' } })).body;
    expect((await world.api('PUT', `/api/lists/${id}/members/carol`, { as: 'list' })).status).toBe(200);
    for (const widget of ['tool', 'todo']) {
      expect((await world.api('PUT', `/api/shares/${widget}/people/carol`, { as: 'person', body: { access: 'view' } })).status).toBe(200);
      await share('list', widget, { lists: [{ id, access: 'view' }] });
      for (const owner of ['everyone', 'other', 'none', 'suspended']) await share(owner, widget, { instance: 'view' });
      await share('site', widget, { page: true });
    }
    await world.api('PUT', '/api/me/page', { as: 'site', body: { enabled: true } });
    await world.admin('suspend', 'suspended');
    // The tile of a page is only for who put it on their board.
    const pinned = ['@site/tool', '@unshared/tool', '@none/tool'].map((widget, i) => ({ widget, x: i * 4, y: 0, w: 4, h: 3 }));
    await publish(world, 'bob', boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'Bob', pinned }) }));

    const framed = async (as: string) => (await frameSources('/', as)).slice(1).map((source) => new URL(source).host);
    expect(await framed('carol')).toEqual(['everyone.good.example.org', 'list.good.example.org', 'person.good.example.org']);
    expect(await framed('bob')).toEqual(['everyone.good.example.org', 'site.good.example.org']);
    // As many as the list of what is shared with somebody shows them, and their own.
    for (const as of ['alice', 'carol', 'person', 'none']) {
      const shared = (await world.api<SharedResponse>('GET', '/api/shared', { as })).body.widgets.flatMap(({ manifest }) => (manifest.embed ? [new URL(manifest.embed.url).host] : []));
      const own = as === 'person' ? ['person.good.example.org'] : [];
      expect(await framed(as), as).toEqual([...new Set([...shared, ...own])].sort());
    }
  });

  it('lets a page that chose indexing be indexed, and no other', async () => {
    await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true, indexing: true } });
    const indexed = await world.request('GET', '/alice');
    expect(indexed.headers.get('x-robots-tag')).toBeNull();
    expect(await indexed.text()).toContain('<meta name="robots" content="all" />');
    for (const pathname of ['/bob', '/nobody', '/', '/shared']) {
      const res = await world.request('GET', pathname);
      expect(res.headers.get('x-robots-tag'), pathname).toBe('noindex, nofollow');
      expect(await res.text()).toContain('content="noindex, nofollow"');
    }
  });
});
