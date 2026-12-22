// Which build of the page the hub serves: the id is a hash of the index.html it serves, it is written
// into the page, it changes with the page's files, and the event streams say it when they open.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { boardFiles, readEvents, removeTempDirs } from './helpers.ts';
import { BASE, createWorld, type World } from './world.ts';

let world: World;

const INDEX = '<!doctype html><html><head><meta charset="UTF-8" /><script type="module" src="/assets/index-AAAA.js"></script></head><body><div id="root"></div></body></html>';

function writeIndex(html: string): string {
  fs.mkdirSync(world.hub.config.shellDistDir, { recursive: true });
  fs.writeFileSync(path.join(world.hub.config.shellDistDir, 'index.html'), html);
  return createHash('sha256').update(html).digest('base64url').slice(0, 16);
}

async function servedMeta(pathname = '/'): Promise<string | undefined> {
  const res = await world.request('GET', pathname, { as: 'alice' });
  expect(res.status).toBe(200);
  return /<meta name="page-build" content="([^"]*)"/.exec(await res.text())?.[1];
}

beforeEach(async () => {
  world = await createWorld({ routineTickMs: 0, config: { pages: true } });
  world.addUser('alice');
});
afterEach(async () => {
  await world.close();
});
afterAll(removeTempDirs);

describe('the id of the page', () => {
  it('is the hash of the index.html the hub serves, written into the page, and changes with it', async () => {
    const first = writeIndex(INDEX);
    expect(await servedMeta()).toBe(first);
    // Another build names other files.
    const second = writeIndex(INDEX.replace('index-AAAA.js', 'index-BBBB.js'));
    expect(second).not.toBe(first);
    expect(await servedMeta()).toBe(second);
    // A page of a handle is the same build.
    expect(await servedMeta('/alice')).toBe(second);
  });

  it('is said on the event stream when it opens, as it is then', async () => {
    const first = writeIndex(INDEX);
    const before = await world.shell('alice');
    expect((await before.waitFor((e) => e.event === 'build')).data).toEqual({ id: first });
    before.close();
    // The hub serves another build: a stream that opens now hears its id.
    const second = writeIndex(INDEX.replace('index-AAAA.js', 'index-BBBB.js'));
    const after = await world.shell('alice');
    expect((await after.waitFor((e) => e.event === 'build')).data).toEqual({ id: second });
  });

  it('is said on the stream of a page and of a public link too', async () => {
    const id = writeIndex(INDEX);
    for (const kind of ['published', 'draft']) {
      const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles() } });
      expect(res.status, res.text).toBe(200);
    }
    const token = ((await world.api('POST', '/api/shares/todo/public-link', { as: 'alice' })).body.url as string).split('/p/')[1]!;
    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: 'view', page: true } })).status).toBe(200);
    for (const url of ['/api/pages/alice/events', `/api/public/${token}/events`]) {
      const controller = new AbortController();
      const res = await world.hub.shellApp.request(`${BASE}${url}`, { signal: controller.signal });
      const stream = await readEvents(res, controller);
      expect((await stream.waitFor((e) => e.event === 'build')).data).toEqual({ id });
      stream.close();
    }
  });

  it('is not said while there is no page to serve', async () => {
    const stream = await world.shell('alice');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(stream.events.filter((e) => e.event === 'build')).toEqual([]);
  });
});

describe('the page on a phone\'s home screen', () => {
  const SHELL = path.join(import.meta.dirname, '..', '..', 'shell');
  const ICONS = ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png'];

  /** The real document of the page and its icons, as the build puts them in the hub's dist. */
  function writeShell(): void {
    writeIndex(fs.readFileSync(path.join(SHELL, 'index.html'), 'utf8'));
    for (const icon of ICONS) fs.copyFileSync(path.join(SHELL, 'public', icon), path.join(world.hub.config.shellDistDir, icon));
  }

  const ICON_LINK = '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />';
  const MANIFEST_LINK = '<link rel="manifest" href="/manifest.webmanifest" />';
  const NAME = /<meta name="apple-mobile-web-app-title" content="([^"]*)"/;

  async function documentAt(pathname: string, as?: string): Promise<string> {
    const res = await world.request('GET', pathname, as ? { as } : {});
    expect(res.status, pathname).toBe(200);
    expect(res.headers.get('set-cookie'), pathname).toBeNull();
    return res.text();
  }

  it('has the icon, the app\'s name and the manifest on the app\'s documents, signed in or not', async () => {
    writeShell();
    for (const [pathname, as] of [['/', 'alice'], ['/', undefined], ['/help', undefined], ['/settings', 'alice']] as const) {
      const html = await documentAt(pathname, as);
      expect(html, pathname).toContain(ICON_LINK);
      expect(html, pathname).toContain(MANIFEST_LINK);
      expect(NAME.exec(html)?.[1], pathname).toBe('Tilee');
    }
  });

  it('carries the operator\'s own app name, escaped, in the document and the manifest', async () => {
    await world.close();
    world = await createWorld({ routineTickMs: 0, config: { pages: true, appName: 'Kachel & "Co"' } });
    world.addUser('alice');
    writeShell();
    expect(NAME.exec(await documentAt('/', 'alice'))?.[1]).toBe('Kachel &amp; &quot;Co&quot;');
    const manifest = (await (await world.request('GET', '/manifest.webmanifest')).json()) as { name: string; short_name: string };
    expect([manifest.name, manifest.short_name]).toEqual(['Kachel & "Co"', 'Kachel & "Co"']);
  });

  it('keeps a person\'s page and a public link what they are: the icon, but neither the manifest nor the name', async () => {
    writeShell();
    for (const kind of ['published', 'draft']) {
      const res = await world.api('PUT', `/api/workspace/snapshot/${kind}`, { token: 'alice', body: { commit: 'abc1234', files: boardFiles() } });
      expect(res.status, res.text).toBe(200);
    }
    const token = ((await world.api('POST', '/api/shares/todo/public-link', { as: 'alice' })).body.url as string).split('/p/')[1]!;
    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
    // A page and a link that do not exist are served the same document.
    for (const pathname of ['/alice', '/alice/', `/p/${token}`, '/nobody', '/p/unknown-token']) {
      const html = await documentAt(pathname);
      expect(html, pathname).toContain(ICON_LINK);
      expect(html, pathname).not.toContain('rel="manifest"');
      expect(html, pathname).not.toContain('apple-mobile-web-app-title');
    }
  });

  it('answers the manifest and the icons without a session, the same for everyone, checked again by their ETag', async () => {
    writeShell();
    const res = await world.request('GET', '/manifest.webmanifest');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/manifest+json');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(res.headers.get('set-cookie')).toBeNull();
    const body = await res.text();
    expect(JSON.parse(body)).toEqual({
      name: 'Tilee',
      short_name: 'Tilee',
      id: '/',
      start_url: '/',
      display: 'standalone',
      background_color: '#f4f5f7',
      theme_color: '#f4f5f7',
      icons: [192, 512].flatMap((size) =>
        ['any', 'maskable'].map((purpose) => ({ src: `/icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose })),
      ),
    });
    // A signed-in person gets the same file.
    const signedIn = await world.request('GET', '/manifest.webmanifest', { as: 'alice' });
    expect(await signedIn.text()).toBe(body);
    expect(signedIn.headers.get('set-cookie')).toBeNull();
    const etag = res.headers.get('etag')!;
    const again = await world.request('GET', '/manifest.webmanifest', { headers: { 'if-none-match': etag } });
    expect(again.status).toBe(304);

    for (const icon of ICONS) {
      const file = await world.request('GET', `/${icon}`);
      expect(file.status, icon).toBe(200);
      expect(file.headers.get('content-type'), icon).toBe('image/png');
      expect(file.headers.get('cache-control'), icon).toBe('no-cache');
      expect(file.headers.get('set-cookie'), icon).toBeNull();
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array(fs.readFileSync(path.join(SHELL, 'public', icon))));
    }
  });
});
