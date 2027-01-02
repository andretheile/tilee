// The document the page is opened with: which build of the page it is, which the event streams say as well, and what a
// phone needs to keep it on its home screen.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardFiles } from '../support/board.ts';
import { builtPage } from '../support/built-page.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
let folder: string;

beforeEach(async () => {
  folder = await builtPage();
  world = await createWorld({ env: { SHELL_DIST_DIR: folder } });
  await world.addUser('alice');
});
afterEach(closeWorlds);

/** Alice has a page of her own, and the tile "todo" is on it and has a public link. */
async function shows(): Promise<{ link: string }> {
  for (const view of ['published', 'draft']) {
    expect((await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles() } })).status).toBe(200);
  }
  const { url } = (await world.api('POST', '/api/shares/todo/public-link', { as: 'alice' })).body as { url: string };
  expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
  expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'view', page: true } })).status).toBe(200);
  return { link: url.split('/p/')[1]! };
}

describe('the build of the page', () => {
  /** Another build names other files. Its id. */
  function build(script: string): string {
    const index = `<!doctype html><html><head><meta charset="UTF-8" /><script type="module" src="/assets/${script}"></script></head><body><div id="root"></div></body></html>`;
    fs.writeFileSync(path.join(folder, 'index.html'), index);
    return createHash('sha256').update(index).digest('base64url').slice(0, 16);
  }
  const written = async (at: string) => /<meta name="page-build" content="([^"]*)"/.exec((await world.api('GET', at, { as: 'alice' })).text)?.[1];
  /** What a stream says of it as it opens. */
  const said = async (at: string, as?: string) => {
    const stream = await world.events(at, { as });
    const { data } = await stream.waitFor((event) => event.event === 'build');
    stream.close();
    return data;
  };

  it('is the hash of its index.html, written into the page and said on every event stream, as it is at that moment', async () => {
    const { link } = await shows();
    for (const script of ['index-AAAA.js', 'index-BBBB.js']) {
      const id = build(script);
      expect([await written('/'), await written('/alice')]).toEqual([id, id]);
      expect(await said('/api/events', 'alice')).toEqual({ id });
      expect(await said('/api/pages/alice/events')).toEqual({ id });
      expect(await said(`/api/public/${link}/events`)).toEqual({ id });
    }
  });

  it('is not said while there is no page to serve', async () => {
    fs.rmSync(path.join(folder, 'index.html'));
    const stream = await world.shell('alice');
    await world.settled();
    expect(stream.events.filter((event) => event.event === 'build')).toEqual([]);
  });
});

describe("the page on a phone's home screen", () => {
  const SHELL = path.resolve(import.meta.dirname, '..', '..', '..', 'shell');
  const ICONS = ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png'];
  const ICON = '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />';
  const MANIFEST = '<link rel="manifest" href="/manifest.webmanifest" />';

  beforeEach(() => {
    fs.copyFileSync(path.join(SHELL, 'index.html'), path.join(folder, 'index.html'));
    for (const icon of ICONS) fs.copyFileSync(path.join(SHELL, 'public', icon), path.join(folder, icon));
  });

  async function documentAt(at: string, as?: string): Promise<{ text: string; name: string | undefined }> {
    const { status, text, headers } = await world.api('GET', at, { as });
    expect(status, at).toBe(200);
    expect(headers.get('set-cookie'), at).toBeNull();
    return { text, name: /<meta name="apple-mobile-web-app-title" content="([^"]*)"/.exec(text)?.[1] };
  }

  it("has the icon, the app's name and the manifest wherever the app is opened, signed in or not", async () => {
    for (const [at, as] of [['/', 'alice'], ['/', undefined], ['/help', undefined], ['/settings', 'alice']] as const) {
      const { text, name } = await documentAt(at, as);
      expect(text, at).toContain(ICON);
      expect(text, at).toContain(MANIFEST);
      expect(name, at).toBe('Tilee');
    }
  });

  it('has the name an operator gave the app, as text', async () => {
    await world.restart(undefined, { APP_NAME: 'Kachel & "Co"' });
    expect((await documentAt('/')).name).toBe('Kachel &amp; &quot;Co&quot;');
    expect((await world.api('GET', '/manifest.webmanifest')).body).toMatchObject({ name: 'Kachel & "Co"', short_name: 'Kachel & "Co"' });
  });

  it("has the icon alone where a person's page or a public link is opened, whether there is one or not", async () => {
    const { link } = await shows();
    for (const at of ['/alice', '/alice/', `/p/${link}`, '/nobody', '/p/unknown-token']) {
      const { text, name } = await documentAt(at);
      expect(text, at).toContain(ICON);
      expect(text, at).not.toContain('rel="manifest"');
      expect(name, at).toBeUndefined();
    }
  });

  it('gets a manifest and icons that are the same for everybody, and are asked for again by their ETag', async () => {
    await world.restart();
    const shows = (size: number) => createHash('sha256').update(fs.readFileSync(path.join(SHELL, 'public', `icon-${size}.png`))).digest('hex').slice(0, 8);
    const manifest = await world.api('GET', '/manifest.webmanifest');
    expect(manifest.status).toBe(200);
    expect(manifest.body).toEqual({
      name: 'Tilee',
      short_name: 'Tilee',
      id: '/',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      background_color: '#e4e8eb',
      theme_color: '#e4e8eb',
      icons: [192, 512].flatMap((size) => ['any', 'maskable'].map((purpose) => ({ src: `/icon-${size}.png?${shows(size)}`, sizes: `${size}x${size}`, type: 'image/png', purpose }))),
    });
    const plain = (headers: Headers) => ['content-type', 'cache-control', 'set-cookie'].map((name) => headers.get(name));
    expect(plain(manifest.headers)).toEqual(['application/manifest+json', 'no-cache', null]);
    const signedIn = await world.api('GET', '/manifest.webmanifest', { as: 'alice' });
    expect([signedIn.text, plain(signedIn.headers)]).toEqual([manifest.text, plain(manifest.headers)]);
    expect((await world.request('GET', '/manifest.webmanifest', { headers: { 'if-none-match': manifest.headers.get('etag')! } })).status).toBe(304);
    for (const icon of [...ICONS, `icon-512.png?${shows(512)}`]) {
      const file = await world.request('GET', `/${icon}`);
      expect([file.status, ...plain(file.headers)], icon).toEqual([200, 'image/png', 'no-cache', null]);
      expect(Buffer.from(await file.arrayBuffer()).equals(fs.readFileSync(path.join(SHELL, 'public', icon.split('?')[0]!))), icon).toBe(true);
    }
  });
});
