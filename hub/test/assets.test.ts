// The background picture: what is accepted, by its own bytes only; where and how it is served; and
// who may change it. The PNG, JPEG and WebP in fixtures/images were written by Chrome's own encoders.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BACKGROUND_MAX_BYTES, checkImage } from '../src/assets.ts';
import { shellCsp } from '../src/static.ts';
import type { AssetsResponse } from '../src/shared/types.ts';
import { idFor, removeTempDirs } from './helpers.ts';
import { BASE, createWorld, type World } from './world.ts';

const IMAGES = path.join(import.meta.dirname, 'fixtures', 'images');
const png = fs.readFileSync(path.join(IMAGES, 'small.png'));
const jpeg = fs.readFileSync(path.join(IMAGES, 'small.jpg'));
const webp = fs.readFileSync(path.join(IMAGES, 'small.webp'));

/** A PNG chunk with a correct CRC, as an encoder would write it. */
function chunk(kind: string, data: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(kind, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([head, body, crc]);
}

/** `png` with a chunk put in before IEND. */
function pngWith(extra: Buffer): Buffer {
  const iend = png.length - 12;
  return Buffer.concat([png.subarray(0, iend), extra, png.subarray(iend)]);
}

const HTML = '<html><body><script>parent.postMessage(document.cookie, "*")</script></body></html>';

describe('checkImage, by the file’s own bytes', () => {
  it('accepts PNG, JPEG and WebP from a real encoder, with their size', () => {
    expect(checkImage(png)).toEqual({ ok: true, type: 'image/png', width: 64, height: 48 });
    expect(checkImage(jpeg)).toEqual({ ok: true, type: 'image/jpeg', width: 64, height: 48 });
    expect(checkImage(webp)).toEqual({ ok: true, type: 'image/webp', width: 64, height: 48 });
  });

  it('refuses SVG, also renamed, and other types', () => {
    const svg = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="10" height="10"/></svg>');
    expect(checkImage(svg)).toMatchObject({ ok: false, code: 'unsupported_image' });
    expect(checkImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toMatchObject({ ok: false, code: 'unsupported_image' });
    expect(checkImage(Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1'))).toMatchObject({ ok: false, code: 'unsupported_image' });
    expect(checkImage(Buffer.from(HTML))).toMatchObject({ ok: false, code: 'unsupported_image' });
    expect(checkImage(Buffer.alloc(0))).toMatchObject({ ok: false, code: 'unsupported_image' });
  });

  it('refuses a polyglot that starts like a PNG and carries HTML', () => {
    // HTML after the end of the picture.
    expect(checkImage(Buffer.concat([png, Buffer.from(HTML)]))).toMatchObject({ ok: false, code: 'invalid_image', message: expect.stringMatching(/after the end/) });
    // HTML in a text chunk with a correct checksum: a valid PNG, and still refused.
    const withText = pngWith(chunk('tEXt', Buffer.from(`Comment\0${HTML}`, 'latin1')));
    expect(checkImage(withText)).toMatchObject({ ok: false, code: 'invalid_image', message: expect.stringMatching(/markup/) });
    // Only a PNG signature, then a page.
    expect(checkImage(Buffer.concat([png.subarray(0, 8), Buffer.from(HTML)]))).toMatchObject({ ok: false, code: 'invalid_image' });
    // The same in a JPEG comment, and after a JPEG.
    const comment = Buffer.concat([Buffer.from([0xff, 0xfe, 0, HTML.length + 2]), Buffer.from(HTML)]);
    expect(checkImage(Buffer.concat([jpeg.subarray(0, 2), comment, jpeg.subarray(2)]))).toMatchObject({ ok: false, code: 'invalid_image', message: expect.stringMatching(/markup/) });
    expect(checkImage(Buffer.concat([jpeg, Buffer.from(HTML)]))).toMatchObject({ ok: false, code: 'invalid_image', message: expect.stringMatching(/after the end/) });
  });

  it('refuses damaged pictures', () => {
    const broken = Buffer.from(png);
    const inData = png.length - 20; // inside the last IDAT, before its checksum and IEND
    broken[inData] = (broken[inData] ?? 0) ^ 0xff;
    expect(checkImage(broken)).toMatchObject({ ok: false, code: 'invalid_image', message: expect.stringMatching(/checksum/) });
    expect(checkImage(png.subarray(0, png.length - 12))).toMatchObject({ ok: false, code: 'invalid_image' });
    expect(checkImage(jpeg.subarray(0, jpeg.length - 2))).toMatchObject({ ok: false, code: 'invalid_image' });
    expect(checkImage(webp.subarray(0, webp.length - 4))).toMatchObject({ ok: false, code: 'invalid_image' });
  });

  it('refuses a picture too large to show, by bytes or by pixels', () => {
    expect(checkImage(Buffer.concat([png, Buffer.alloc(BACKGROUND_MAX_BYTES)]))).toMatchObject({ ok: false, code: 'image_too_large' });
    // A header that claims 20000 × 20000 pixels.
    const huge = Buffer.from(png);
    huge.writeUInt32BE(20_000, 16);
    huge.writeUInt32BE(20_000, 20);
    huge.writeUInt32BE(zlib.crc32(huge.subarray(12, 29)), 29);
    expect(checkImage(huge)).toMatchObject({ ok: false, code: 'image_too_large', message: expect.stringMatching(/20000 × 20000/) });
  });
});

describe('the background picture through the API', () => {
  let world: World;
  beforeEach(async () => {
    world = await createWorld();
    world.addUser('alice');
    world.addUser('bob');
  });
  afterEach(() => world.close());
  afterAll(removeTempDirs);

  /** A picture as the page sends it: the bytes as the body, with the session and the shell's Origin. */
  async function put(who: string, body: Buffer, type = 'image/png') {
    return world.hub.shellApp.request(`${BASE}/api/assets/background`, {
      method: 'PUT',
      headers: { cookie: await cookieOf(world, who), origin: BASE, 'content-type': type },
      body,
    });
  }

  it('stores a picture by its bytes, whatever its name or declared type, and serves it from the widget origin only', async () => {
    const shell = await world.shell('alice');
    expect((await world.api<AssetsResponse>('GET', '/api/assets', { as: 'alice' })).body).toEqual({ background: null });
    // Declared as SVG, and still a JPEG: the bytes decide.
    const res = await put('alice', jpeg, 'image/svg+xml');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ updatedAt: expect.any(String) });
    await shell.waitFor((e) => e.event === 'assets');

    const { body } = await world.api<AssetsResponse>('GET', '/api/assets', { as: 'alice' });
    expect(body.background).toMatchObject({ bytes: jpeg.length, updatedAt: expect.any(String) });
    const url = new URL(body.background!.url);
    expect(url.origin).toBe('http://localhost:4401');
    expect(url.pathname).toBe(`/a/${idFor('alice')}/background`);

    const served = await world.hub.widgetApp.request(url.href);
    expect(served.status).toBe(200);
    expect(Buffer.from(await served.arrayBuffer()).equals(jpeg)).toBe(true);
    expect(served.headers.get('content-type')).toBe('image/jpeg');
    expect(served.headers.get('x-content-type-options')).toBe('nosniff');
    expect(served.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(served.headers.get('cache-control')).toBe('private, max-age=3600');
    // Never from the shell origin.
    expect((await world.hub.shellApp.request(`${BASE}${url.pathname}${url.search}`)).status).not.toBe(200);

    // A wrong or borrowed token: forbidden. Bob's address does not open Alice's picture.
    const tampered = new URL(url);
    tampered.searchParams.set('t', `${url.searchParams.get('t')!.split('.')[0]}.${'A'.repeat(43)}`);
    expect((await world.hub.widgetApp.request(tampered.href)).status).toBe(403);
    expect((await world.hub.widgetApp.request(url.href.replace(`/a/${idFor('alice')}/`, `/a/${idFor('bob')}/`))).status).toBe(403);
    expect((await world.hub.widgetApp.request(url.href.replace('/background?', '/index.html?'))).status).toBe(403);

    // Replaced: a new address; the old one is gone.
    expect((await put('alice', png)).status).toBe(200);
    const after = (await world.api<AssetsResponse>('GET', '/api/assets', { as: 'alice' })).body.background!;
    expect(after.url).not.toBe(url.href);
    expect((await world.hub.widgetApp.request(url.href)).status).toBe(404);
    expect((await world.hub.widgetApp.request(after.url)).headers.get('content-type')).toBe('image/png');

    // Removed.
    expect((await world.api('DELETE', '/api/assets/background', { as: 'alice' })).status).toBe(200);
    expect((await world.api<AssetsResponse>('GET', '/api/assets', { as: 'alice' })).body).toEqual({ background: null });
    expect((await world.hub.widgetApp.request(after.url)).status).toBe(404);
    // Never in the repo: the files are under the data folder.
    expect(fs.existsSync(path.join(world.dataDir, 'users', idFor('alice'), 'assets'))).toBe(true);
  });

  it('refuses a renamed SVG, an oversized file and a polyglot, and keeps nothing of them', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const refused = await put('alice', svg, 'image/png');
    expect(refused.status).toBe(415);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('unsupported_image');

    const big = await put('alice', Buffer.concat([png, Buffer.alloc(BACKGROUND_MAX_BYTES)]));
    expect(big.status).toBe(413);

    const polyglot = await put('alice', Buffer.concat([png, Buffer.from(HTML)]));
    expect(polyglot.status).toBe(400);
    expect(((await polyglot.json()) as { error: { code: string } }).error.code).toBe('invalid_image');
    expect((await world.api<AssetsResponse>('GET', '/api/assets', { as: 'alice' })).body).toEqual({ background: null });
  });

  it('is the user’s alone: no token, no other origin, no other user', async () => {
    const token = await world.hub.shellApp.request(`${BASE}/api/assets/background`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${world.tokenFor('alice')}` },
      body: png,
    });
    expect(token.status).toBe(403);
    expect((await world.api('GET', '/api/assets', { token: 'alice' })).status).toBe(403);
    const foreign = await world.hub.shellApp.request(`${BASE}/api/assets/background`, {
      method: 'PUT',
      headers: { cookie: await cookieOf(world, 'alice'), origin: 'https://evil.example' },
      body: png,
    });
    expect(foreign.status).toBe(403);
    expect((await world.api('GET', '/api/assets')).status).toBe(401);
    // Bob uploads his own; Alice still has none.
    expect((await put('bob', webp, 'application/octet-stream')).status).toBe(200);
    expect((await world.api<AssetsResponse>('GET', '/api/assets', { as: 'alice' })).body.background).toBeNull();
    expect((await world.api<AssetsResponse>('GET', '/api/assets', { as: 'bob' })).body.background).not.toBeNull();
  });

  it('lets the shell load pictures from the widget origin only', () => {
    const csp = shellCsp(world.hub.config);
    expect(csp).toContain("img-src 'self' data: http://localhost:4401");
  });
});

/** The session cookie the world made for a user. */
async function cookieOf(world: World, handle: string): Promise<string> {
  // World keeps cookies private; a fresh session for the same user works the same.
  return `board_session=${world.hub.context.server!.accounts.createSession(idFor(handle))}`;
}
