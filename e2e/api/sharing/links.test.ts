// Public links: one tile, shown to whoever has the link, without an account and without telling whose it is
// beyond the name. What they show, that they end at once, and how much one address may ask of them.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardFiles, boardOf, publish } from '../support/board.ts';
import { Sharing } from '../support/shares.ts';
import { createLocalWorld } from '../support/local-world.ts';
import type { PublicResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
let sharing: Sharing;
beforeEach(async () => {
  world = await createWorld();
  sharing = new Sharing(world);
  await world.addUsers('alice', 'bob');
  await publish(world, 'alice');
});
afterEach(closeWorlds);

const NO_ROBOTS = 'noindex, nofollow';
const at = (link: string, from?: string) => world.api<PublicResponse>('GET', `/api/public/${link}`, { from });
/** The open page of a link, each from an address of its own unless one is given. */
let addresses = 0;
const open = (link: string, from = `198.18.${++addresses >> 8}.${addresses & 255}`): Promise<EventStream> => world.events(`/api/public/${link}/events`, { from });
const tryOpen = (link: string, from: string) => world.api('GET', `/api/public/${link}/events`, { from });
const without = (tile: string) => {
  const { [`widgets/${tile}/index.html`]: _, [`widgets/${tile}/widget.json`]: __, ...files } = boardFiles();
  return files;
};

it('there is one for a tile, which can be copied again, replaced and revoked', async () => {
  const make = () => world.api('POST', '/api/shares/todo/public-link', { as: 'alice' });
  const first = await make();
  expect(first.status).toBe(201);
  expect(first.body.url.startsWith(`${world.origin}/p/`)).toBe(true);
  const token = (url: string) => url.split('/p/')[1]!;
  expect(token(first.body.url)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(await sharing.audiences('alice')).toEqual({ todo: { lists: [], instance: false, public: { url: first.body.url, createdAt: expect.any(String) }, page: false } });

  const second = await make();
  expect((await at(token(first.body.url))).status).toBe(404);
  expect((await at(token(second.body.url))).status).toBe(200);

  // Revoking it twice is fine.
  for (let i = 0; i < 2; i++) expect((await world.api('DELETE', '/api/shares/todo/public-link', { as: 'alice' })).status).toBe(200);
  expect((await at(token(second.body.url))).status).toBe(404);
  expect(await sharing.audiences('alice')).toEqual({});
  expect((await sharing.log('alice')).map(({ change }) => change)).toEqual(['Revoked the public link', 'Replaced the public link with a new one; the old link stopped working', 'Created a public link']);
});

describe('whoever has the link', () => {
  it('sees one tile without an account and without the handle of its owner, and no search engine is let in', async () => {
    await sharing.put('alice', { items: ['milk'] });
    const link = await sharing.link('alice');
    const { status, body, text, headers } = await at(link);
    expect(status).toBe(200);
    expect(headers.get('x-robots-tag')).toBe(NO_ROBOTS);
    expect(headers.get('cache-control')).toBe('no-store');
    expect(body).toEqual({
      appName: 'Tilee',
      owner: { name: 'Alice Example' },
      manifest: expect.objectContaining({ title: 'Todo' }),
      revision: expect.any(String),
      url: expect.stringMatching(/\/p\/[A-Za-z0-9_-]+\/$/),
      theme: expect.objectContaining({ mode: 'dark' }),
      data: { items: ['milk'] },
      updatedAt: expect.any(String),
      by: null,
    });
    expect(text).not.toContain('alice');

    const document = await world.widget(body.url);
    expect(document.status).toBe(200);
    expect(document.headers.get('x-robots-tag')).toBe(NO_ROBOTS);
    const html = await document.text();
    expect(html).toContain('todo v1');
    expect(html).toContain('"mode":"dark"');
    expect(html).not.toContain('alice');

    for (const wrong of ['x'.repeat(43), 'short', `${link}x`]) {
      const missing = await at(wrong);
      expect([missing.status, missing.headers.get('x-robots-tag')], wrong).toEqual([404, NO_ROBOTS]);
    }
    expect((await world.request('GET', `/p/${link}`)).headers.get('x-robots-tag')).toBe(NO_ROBOTS);
  });

  it('hears of that tile as it changes, until the link is revoked', async () => {
    const link = await sharing.link('alice');
    const page = await open(link);
    const { updatedAt } = await sharing.put('alice', { items: ['eggs'] });
    await publish(world, 'alice', boardFiles({ 'widgets/todo/index.html': '<p>todo v2</p>' }));
    await sharing.put('alice', { secret: true }, 'notes');
    const { revision, url } = (await at(link)).body;
    expect(page.events).toEqual([
      { event: 'data', data: { data: { items: ['eggs'] }, updatedAt, by: null } },
      { event: 'widget', data: { revision } },
    ]);

    await world.api('DELETE', '/api/shares/todo/public-link', { as: 'alice' });
    await page.ended;
    expect(page.events).toHaveLength(2);
    for (const path of [`/api/public/${link}`, `/api/public/${link}/events`]) expect((await world.api('GET', path)).status, path).toBe(404);
    expect((await world.widget(url)).status).toBe(404);
  });

  it('is sent away when the link is replaced, and when the tile leaves the published board', async () => {
    const first = await sharing.link('alice');
    const before = await open(first);
    const second = await sharing.link('alice');
    await before.ended;
    expect((await at(first)).status).toBe(404);
    const after = await open(second);
    await boardOf(world, 'alice', without('todo'), 'published');
    await after.ended;
    expect((await at(second)).status).toBe(404);
  });
});

describe('open pages', () => {
  it('are at most 200 for a link', async () => {
    const link = await sharing.link('alice');
    const pages: EventStream[] = [];
    for (let i = 0; i < 200; i++) pages.push(await open(link));
    const refused = await tryOpen(link, '203.0.113.1');
    expect([refused.status, refused.body.error.code]).toEqual([429, 'too_many_streams']);
    // One that is closed makes room.
    pages.pop()!.close();
    await waitFor(() => open(link).then(() => true, () => false));
  });

  it('are at most 10 for a link and an address', async () => {
    const [link, other] = [await sharing.link('alice'), await sharing.link('alice', 'notes')];
    const pages: EventStream[] = [];
    for (let i = 0; i < 10; i++) pages.push(await open(link, '192.0.2.10'));
    const refused = await tryOpen(link, '192.0.2.10');
    expect([refused.status, refused.body.error.code]).toEqual([429, 'too_many_streams']);
    await open(other, '192.0.2.10');
    await open(link, '192.0.2.11');
    pages.pop()!.close();
    await waitFor(() => open(link, '192.0.2.10').then(() => true, () => false));
  });

  it('are not counted for a question that wants only the head of the answer', async () => {
    const link = await sharing.link('alice');
    for (let i = 0; i < 25; i++) {
      const res = await world.request('HEAD', `/api/public/${link}/events`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/);
      expect(res.headers.get('x-robots-tag')).toBe(NO_ROBOTS);
    }
    for (let i = 0; i < 10; i++) await open(link, '192.0.2.10');
    expect((await world.request('HEAD', `/api/public/${'x'.repeat(43)}/events`)).status).toBe(404);
    // The same for a board and for a workspace, which is not connected by it.
    expect((await world.request('HEAD', '/api/events', { as: 'bob' })).status).toBe(200);
    expect((await world.request('HEAD', '/api/workspace/triggers', { token: 'alice' })).status).toBe(200);
    expect(await world.online('alice')).toBe(false);
  });
});

describe('requests', () => {
  const proxied = (link: string, from: string) => at(link, from).then(({ status }) => status);

  it('are at most 120 a minute from one address, for the page and what it asks together', async () => {
    const link = await sharing.link('alice');
    for (let i = 0; i < 120; i++) expect((await world.request('GET', i % 2 ? `/api/public/${link}` : `/p/${link}`, { from: '198.51.100.1' })).status, String(i)).not.toBe(429);
    const limited = await at(link, '198.51.100.1');
    expect([limited.status, limited.headers.get('retry-after'), limited.headers.get('x-robots-tag')]).toEqual([429, '60', NO_ROBOTS]);
    expect((await world.request('GET', `/p/${link}`, { from: '198.51.100.1' })).status).toBe(429);
    expect(await proxied(link, '198.51.100.2')).toBe(200);
    // Somebody signed in goes on from there.
    expect((await world.api('GET', '/api/lists', { as: 'alice', from: '198.51.100.1' })).status).toBe(200);
  });

  it('are at most 120 a minute for the document too', async () => {
    const { url } = (await at(await sharing.link('alice'))).body;
    const document = async (from: string) => {
      const res = await world.widget(url, { from });
      await res.arrayBuffer();
      return res;
    };
    for (let i = 0; i < 120; i++) expect((await document('198.51.100.7')).status).toBe(200);
    const limited = await document('198.51.100.7');
    expect([limited.status, limited.headers.get('x-robots-tag')]).toEqual([429, NO_ROBOTS]);
    expect((await document('198.51.100.8')).status).toBe(200);
  });

  it('that name an address of their own are counted under the one they come from', async () => {
    await world.restart(undefined, { TRUSTED_PROXIES: '10.1.0.1' });
    const link = await sharing.link('alice');
    for (let i = 0; i < 120; i++) expect(await proxied(link, `198.51.100.${i}`)).toBe(200);
    expect(await proxied(link, '198.51.100.200')).toBe(429);
  });
});

it('a server without accounts has no links, and nothing that others share', async () => {
  const { world: local } = await createLocalWorld();
  expect((await local.api('GET', `/api/public/${'x'.repeat(43)}`)).status).toBe(404);
  expect((await local.api('GET', '/api/shared')).status).toBe(404);
  expect((await local.widget(`/s/${'x'.repeat(60)}/`)).status).toBe(404);
});
