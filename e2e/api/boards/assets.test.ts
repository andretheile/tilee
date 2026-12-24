// The background picture: what is accepted, by its own bytes only; where and how it is served; and
// who may change it.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { builtPage } from '../support/built-page.ts';
import { idFor } from '../support/numbers.ts';
import { ENCODED } from '../support/pictures.ts';
import type { AssetsResponse } from '../support/types.ts';
import { createWorld, type RequestInit, type World } from '../support/world.ts';

const { png, jpeg, webp } = ENCODED;
const BACKGROUND_MAX_BYTES = 5 * 1024 * 1024;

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

let world: World;
beforeEach(async () => {
  world = await createWorld();
  await world.addUsers('alice', 'bob');
});
afterEach(() => world.close());

/** A picture as the page sends it: the bytes as the body. */
const put = (body: Buffer, init: RequestInit = { as: 'alice' }, type = 'image/png') => world.api('PUT', '/api/assets/background', { ...init, headers: { 'content-type': type, ...init.headers }, raw: body as never });
const backgroundOf = async (handle: string) => (await world.api<AssetsResponse>('GET', '/api/assets', { as: handle })).body.background;

/** What becomes of a picture: `kept`, or the code and the message of its refusal. */
async function judged(body: Buffer): Promise<{ status: number; code?: string; message?: string }> {
  const { status, body: answer } = await put(body);
  if (status !== 200) expect(await backgroundOf('alice')).toBeNull();
  return { status, ...answer.error };
}

describe('a picture, by its own bytes', () => {
  it('is a PNG, JPEG or WebP from a real encoder', async () => {
    for (const [type, bytes] of [['image/png', png], ['image/jpeg', jpeg], ['image/webp', webp]] as const) {
      // Whatever it is said to be.
      expect((await put(bytes, { as: 'alice' }, 'application/octet-stream')).status).toBe(200);
      const served = await world.widget((await backgroundOf('alice'))!.url);
      expect(served.headers.get('content-type')).toBe(type);
      expect(Buffer.from(await served.arrayBuffer()).equals(bytes)).toBe(true);
    }
  });

  it('refuses SVG, also renamed, and other types', async () => {
    const svg = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="10" height="10"/></svg>');
    expect(await judged(svg)).toMatchObject({ code: 'unsupported_image' });
    expect(await judged(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toMatchObject({ code: 'unsupported_image' });
    expect(await judged(Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1'))).toMatchObject({ code: 'unsupported_image' });
    expect(await judged(Buffer.from(HTML))).toMatchObject({ code: 'unsupported_image' });
    expect(await judged(Buffer.alloc(0))).toMatchObject({ status: 400, code: 'invalid_image' });
  });

  it('refuses a polyglot that starts like a PNG and carries HTML', async () => {
    // HTML after the end of the picture.
    expect(await judged(Buffer.concat([png, Buffer.from(HTML)]))).toMatchObject({ code: 'invalid_image', message: expect.stringMatching(/after the end/) });
    // HTML in a text chunk with a correct checksum: a valid PNG, and still refused.
    const withText = pngWith(chunk('tEXt', Buffer.from(`Comment\0${HTML}`, 'latin1')));
    expect(await judged(withText)).toMatchObject({ code: 'invalid_image', message: expect.stringMatching(/markup/) });
    // Only a PNG signature, then a page.
    expect(await judged(Buffer.concat([png.subarray(0, 8), Buffer.from(HTML)]))).toMatchObject({ code: 'invalid_image' });
    // The same in a JPEG comment, and after a JPEG.
    const comment = Buffer.concat([Buffer.from([0xff, 0xfe, 0, HTML.length + 2]), Buffer.from(HTML)]);
    expect(await judged(Buffer.concat([jpeg.subarray(0, 2), comment, jpeg.subarray(2)]))).toMatchObject({ code: 'invalid_image', message: expect.stringMatching(/markup/) });
    expect(await judged(Buffer.concat([jpeg, Buffer.from(HTML)]))).toMatchObject({ code: 'invalid_image', message: expect.stringMatching(/after the end/) });
  });

  it('refuses damaged pictures', async () => {
    const broken = Buffer.from(png);
    const inData = png.length - 20; // inside the last IDAT, before its checksum and IEND
    broken[inData] = (broken[inData] ?? 0) ^ 0xff;
    expect(await judged(broken)).toMatchObject({ code: 'invalid_image', message: expect.stringMatching(/checksum/) });
    expect(await judged(png.subarray(0, png.length - 12))).toMatchObject({ code: 'invalid_image' });
    expect(await judged(jpeg.subarray(0, jpeg.length - 2))).toMatchObject({ code: 'invalid_image' });
    expect(await judged(webp.subarray(0, webp.length - 4))).toMatchObject({ code: 'invalid_image' });
  });

  it('refuses a picture too large to show, by bytes or by pixels', async () => {
    expect(await judged(Buffer.concat([png, Buffer.alloc(BACKGROUND_MAX_BYTES)]))).toMatchObject({ code: 'image_too_large' });
    // A header that claims 20000 × 20000 pixels.
    const huge = Buffer.from(png);
    huge.writeUInt32BE(20_000, 16);
    huge.writeUInt32BE(20_000, 20);
    huge.writeUInt32BE(zlib.crc32(huge.subarray(12, 29)), 29);
    expect(await judged(huge)).toMatchObject({ code: 'image_too_large', message: expect.stringMatching(/20000 × 20000/) });
  });
});

describe('the background picture through the API', () => {
  it('stores a picture by its bytes, whatever its name or declared type, and serves it from the widget origin only', async () => {
    const shell = await world.shell('alice');
    expect(await backgroundOf('alice')).toBeNull();
    // Declared as SVG, and still a JPEG: the bytes decide.
    const res = await put(jpeg, { as: 'alice' }, 'image/svg+xml');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ updatedAt: expect.any(String) });
    await shell.waitFor((e) => e.event === 'assets');

    const background = (await backgroundOf('alice'))!;
    expect(background).toMatchObject({ bytes: jpeg.length, updatedAt: expect.any(String) });
    const url = new URL(background.url);
    expect(url.origin).toBe(world.widgetOrigin);
    expect(url.pathname).toBe(`/a/${idFor('alice')}/background`);

    const served = await world.widget(url.href);
    expect(served.status).toBe(200);
    expect(Buffer.from(await served.arrayBuffer()).equals(jpeg)).toBe(true);
    expect(served.headers.get('content-type')).toBe('image/jpeg');
    expect(served.headers.get('x-content-type-options')).toBe('nosniff');
    expect(served.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(served.headers.get('cache-control')).toBe('private, max-age=3600');
    // Never from the shell origin.
    expect((await world.request('GET', `${url.pathname}${url.search}`)).status).not.toBe(200);

    // A wrong or borrowed token: forbidden. Bob's address does not open Alice's picture.
    const tampered = new URL(url);
    tampered.searchParams.set('t', `${url.searchParams.get('t')!.split('.')[0]}.${'A'.repeat(43)}`);
    expect((await world.widget(tampered.href)).status).toBe(403);
    expect((await world.widget(url.href.replace(`/a/${idFor('alice')}/`, `/a/${idFor('bob')}/`))).status).toBe(403);
    expect((await world.widget(url.href.replace('/background?', '/index.html?'))).status).toBe(403);

    // Replaced: a new address; the old one is gone.
    expect((await put(png)).status).toBe(200);
    const after = (await backgroundOf('alice'))!;
    expect(after.url).not.toBe(url.href);
    expect((await world.widget(url.href)).status).toBe(404);
    expect((await world.widget(after.url)).headers.get('content-type')).toBe('image/png');

    // Removed.
    expect((await world.api('DELETE', '/api/assets/background', { as: 'alice' })).status).toBe(200);
    expect(await backgroundOf('alice')).toBeNull();
    expect((await world.widget(after.url)).status).toBe(404);
    // Never in the repo: the files are under the data folder.
    expect(fs.existsSync(path.join(world.dataDir, 'users', idFor('alice'), 'assets'))).toBe(true);
  });

  it('answers a refusal by its kind, and keeps nothing of it', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(await judged(svg)).toMatchObject({ status: 415, code: 'unsupported_image' });
    expect(await judged(Buffer.concat([png, Buffer.alloc(BACKGROUND_MAX_BYTES)]))).toMatchObject({ status: 413 });
    expect(await judged(Buffer.concat([png, Buffer.from(HTML)]))).toMatchObject({ status: 400, code: 'invalid_image' });
  });

  it('is the user’s alone: no token, no other origin, no other user', async () => {
    expect((await put(png, { token: 'alice' })).status).toBe(403);
    expect((await world.api('GET', '/api/assets', { token: 'alice' })).status).toBe(403);
    expect((await put(png, { as: 'alice', headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect((await world.api('GET', '/api/assets')).status).toBe(401);
    // Bob uploads his own; Alice still has none.
    expect((await put(webp, { as: 'bob' }, 'application/octet-stream')).status).toBe(200);
    expect(await backgroundOf('alice')).toBeNull();
    expect(await backgroundOf('bob')).not.toBeNull();
  });

  it('lets the page load pictures from the widget origin only', async () => {
    await world.restart(undefined, { SHELL_DIST_DIR: await builtPage() });
    const policy = (await world.request('GET', '/')).headers.get('content-security-policy');
    expect(policy).toContain(`img-src 'self' data: ${world.widgetOrigin}`);
  });
});
