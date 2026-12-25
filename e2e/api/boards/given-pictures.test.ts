// A picture that a workspace gives is decoded to its pixels and encoded anew before anybody sees it: a
// script in its metadata, a zip in a chunk, HTML in its pixel data, a bomb of a size, a header that lies.
// Here each is given as a tile's picture, which is refused with its reason when it is none.

import zlib from 'node:zlib';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { publish } from '../support/board.ts';
import { give, ownPicture } from '../support/given.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World;
beforeAll(async () => {
  world = await createWorld();
  await world.addUser('alice');
  await publish(world, 'alice');
});
afterAll(() => world.close());

/** What the server makes of a picture: what it says about it, and the one it shows. */
async function drawn(bytes: Buffer): Promise<{ outcome: any; out: Buffer | null }> {
  const { status, body } = await give(world, 'alice', bytes, { name: 'picture', widget: 'todo', key: 'one' });
  if (status !== 201) return { outcome: { status, ...body.error }, out: null };
  const shown = await world.widget((await ownPicture(world, 'alice', 'todo', 'one'))!, { headers: { 'sec-fetch-dest': 'image' } });
  expect(shown.headers.get('content-type')).toBe(body.type);
  return { outcome: body, out: Buffer.from(await shown.arrayBuffer()) };
}
const NO_PICTURE = { status: 400, code: 'invalid_image' };
const TOO_LARGE = { status: 400, code: 'image_too_large' };

// --- Pictures as their encoders make them, and the same with something hidden in them ----------------

const fill = { r: 200, g: 40, b: 40 };
async function picture(kind: 'png' | 'jpeg' | 'webp' | 'gif', width = 8, height = 8): Promise<Buffer> {
  const base = sharp({ create: { width, height, channels: 3, background: fill } });
  if (kind === 'png') return base.png().toBuffer();
  if (kind === 'jpeg') return base.jpeg().toBuffer();
  if (kind === 'webp') return base.webp().toBuffer();
  return base.gif().toBuffer();
}

function pngChunk(kind: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(kind, 4, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)) >>> 0, 8 + data.length);
  return out;
}
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function ihdr(width: number, height: number, colorType = 2): Buffer {
  const d = Buffer.alloc(13);
  d.writeUInt32BE(width, 0);
  d.writeUInt32BE(height, 4);
  d[8] = 8;
  d[9] = colorType;
  return pngChunk('IHDR', d);
}
/** A chunk put right after IHDR (8 + 25 bytes into the file). */
const withPngChunk = (png: Buffer, kind: string, data: Buffer) => Buffer.concat([png.subarray(0, 33), pngChunk(kind, data), png.subarray(33)]);
/** A COM segment right after SOI. */
function withJpegComment(jpeg: Buffer, text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const head = Buffer.from([0xff, 0xfe, 0, 0]);
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), head, payload, jpeg.subarray(2)]);
}
/** A comment extension right after the logical screen and its colour table. */
function withGifComment(gif: Buffer, text: string): Buffer {
  const flags = gif[10]!;
  const at = 13 + (flags & 0x80 ? 3 * (1 << ((flags & 0x07) + 1)) : 0);
  const c = Buffer.from(text, 'utf8');
  return Buffer.concat([gif.subarray(0, at), Buffer.from([0x21, 0xfe, c.length]), c, Buffer.from([0]), gif.subarray(at)]);
}
const SCRIPT = '<script>alert(document.domain)</script>';

/** A stored zip of one file, at `offset` in the file it will be part of; its comment covers `trailing` bytes after it. */
function zipAt(name: string, content: Buffer, offset: number, trailing: number): Buffer {
  const crc = zlib.crc32(content) >>> 0;
  const nameBuf = Buffer.from(name, 'latin1');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(10, 4);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(content.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const localAll = Buffer.concat([local, nameBuf, content]);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(10, 6);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(content.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt32LE(offset, 42);
  const centralAll = Buffer.concat([central, nameBuf]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralAll.length, 12);
  eocd.writeUInt32LE(offset + localAll.length, 16);
  eocd.writeUInt16LE(trailing, 20);
  return Buffer.concat([localAll, centralAll, eocd]);
}

/** The names a zip reader finds in `bytes`, as `unzip -l` reads them (the end of the central directory, from the back). */
function zipNames(bytes: Buffer): string[] {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) return [];
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  const names: string[] = [];
  for (let i = 0; i < count && at + 46 <= bytes.length && bytes.readUInt32LE(at) === 0x02014b50; i++) {
    const length = bytes.readUInt16LE(at + 28);
    names.push(bytes.toString('latin1', at + 46, at + 46 + length));
    at += 46 + length + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return names;
}

describe('a picture is decoded and encoded anew', () => {
  it('each of the four kinds, with a script in its metadata, comes out as fresh bytes of its kind with no metadata', async () => {
    const cases: [string, Buffer, string][] = [
      ['png', withPngChunk(await picture('png', 10, 10), 'tEXt', Buffer.from(`Comment\0${SCRIPT}`)), 'image/png'],
      ['jpeg', withJpegComment(await picture('jpeg', 10, 10), SCRIPT), 'image/jpeg'],
      ['webp', await sharp({ create: { width: 10, height: 10, channels: 3, background: fill } }).webp().withXmp(`<x:xmpmeta xmlns:x="adobe:ns:meta/">${SCRIPT}</x:xmpmeta>`).toBuffer(), 'image/webp'],
      ['gif', withGifComment(await picture('gif', 10, 10), SCRIPT), 'image/gif'],
    ];
    for (const [kind, input, type] of cases) {
      expect(input.toString('latin1'), kind).toContain('<script>');
      const { outcome, out } = await drawn(input);
      expect(outcome, kind).toMatchObject({ picture: true, type, width: 10, height: 10, frames: 1 });
      expect(out, kind).not.toBeNull();
      expect(out!.equals(input), kind).toBe(false);
      expect(out!.toString('latin1'), kind).not.toContain('<script>');
      const meta = await sharp(out!).metadata();
      expect(meta.format).toBe(kind);
      expect([meta.exif, meta.xmp, meta.icc, meta.iptc, meta.comments], kind).toEqual([undefined, undefined, undefined, undefined, undefined]);
    }
  });

  it('a PNG whose pixel data is HTML is no picture', async () => {
    const html = Buffer.from(`<!doctype html><html><body>${SCRIPT}</body></html>`);
    const input = Buffer.concat([PNG_SIG, ihdr(4, 4), pngChunk('IDAT', html), pngChunk('IEND', Buffer.alloc(0))]);
    expect((await drawn(input)).outcome).toMatchObject(NO_PICTURE);
  });

  it('a PNG that is also a zip: one whose image data is the zip comes out as no picture, and a valid PNG with a zip in a chunk of its own loses it', async () => {
    const head = Buffer.concat([PNG_SIG, ihdr(4, 4)]);
    const theirs = Buffer.concat([head, pngChunk('IDAT', zipAt('payload.html', Buffer.from(SCRIPT), head.length + 8, 16)), pngChunk('IEND', Buffer.alloc(0))]);
    expect((await drawn(theirs)).outcome).toMatchObject(NO_PICTURE);

    const valid = await picture('png', 4, 4);
    const zip = zipAt('payload.html', Buffer.from(SCRIPT), 33 + 8, valid.length - 33 + 4);
    const polyglot = withPngChunk(valid, 'zIPp', zip);
    // A zip reader finds the file in it: the end of its central directory, the directory, the name.
    expect(zipNames(polyglot)).toEqual(['payload.html']);
    const { outcome, out } = await drawn(polyglot);
    expect(outcome).toMatchObject({ picture: true, type: 'image/png' });
    expect(zipNames(out!)).toEqual([]);
    expect(out!.includes(Buffer.from('PK\x03\x04', 'latin1'))).toBe(false);
    expect(out!.toString('latin1')).not.toContain('payload.html');
  });

  it('a JPEG whose scan is HTML, a WebP whose bitstream is noise: no picture', async () => {
    const sof = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x10, 0x01, 0x01, 0x11, 0x00]);
    const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), sof, sos, Buffer.from(`<html>${SCRIPT}</html>`), Buffer.from([0xff, 0xd9])]);
    expect((await drawn(jpeg)).outcome).toMatchObject(NO_PICTURE);

    const vp8l = Buffer.alloc(5 + 4000);
    vp8l[0] = 0x2f;
    for (let i = 5; i < vp8l.length; i++) vp8l[i] = (i * 2654435761) >>> 24;
    const chunk = Buffer.alloc(8 + vp8l.length);
    chunk.write('VP8L', 0, 4, 'latin1');
    chunk.writeUInt32LE(vp8l.length, 4);
    vp8l.copy(chunk, 8);
    const riff = Buffer.alloc(12);
    riff.write('RIFF', 0, 4, 'latin1');
    riff.writeUInt32LE(4 + chunk.length, 4);
    riff.write('WEBP', 8, 4, 'latin1');
    expect((await drawn(Buffer.concat([riff, chunk]))).outcome).toMatchObject(NO_PICTURE);
  });

  it('SVG, TIFF, HEIF and PDF are never pictures, whatever they are called', async () => {
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" onload="alert(1)"><rect width="10" height="10"/></svg>`);
    const base = sharp({ create: { width: 8, height: 8, channels: 3, background: fill } });
    const tiff = await base.clone().tiff().toBuffer();
    const heif = await base.clone().avif().toBuffer();
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
    for (const [kind, bytes] of [['svg', svg], ['tiff', tiff], ['heif', heif], ['pdf', pdf]] as const) {
      expect((await drawn(bytes)).outcome, kind).toMatchObject({ status: 400, code: 'unsupported_image' });
    }
  });

  it('a still picture is turned as its EXIF says, in sRGB, and keeps nothing of EXIF', async () => {
    const turned = await sharp({ create: { width: 4, height: 2, channels: 3, background: fill } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    expect((await sharp(turned).metadata()).orientation).toBe(6);
    const { outcome, out } = await drawn(turned);
    expect(outcome).toMatchObject({ picture: true, width: 2, height: 4 });
    expect((await sharp(out!).metadata()).orientation).toBeUndefined();
    const described = await sharp({ create: { width: 4, height: 2, channels: 3, background: fill } }).jpeg().withExif({ IFD0: { ImageDescription: SCRIPT } }).toBuffer();
    expect(described.toString('latin1')).toContain('<script>');
    const plain = await drawn(described);
    expect(plain.out!.toString('latin1')).not.toContain('<script>');
    expect((await sharp(plain.out!).metadata()).exif).toBeUndefined();
    const cmyk = await sharp({ create: { width: 4, height: 4, channels: 3, background: fill } }).toColourspace('cmyk').jpeg().toBuffer();
    expect((await sharp(cmyk).metadata()).space).toBe('cmyk');
    const fromCmyk = await drawn(cmyk);
    expect(fromCmyk.outcome).toMatchObject({ picture: true });
    expect((await sharp(fromCmyk.out!).metadata()).space).toBe('srgb');
  });

  it('the bounds, from what is decoded and not from a header alone', async () => {
    // A GIF whose screen is 1 x 1 and whose frame says 60,000 x 60,000.
    const desc = Buffer.alloc(10);
    desc[0] = 0x2c;
    desc.writeUInt16LE(60000, 5);
    desc.writeUInt16LE(60000, 7);
    const liar = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([1, 0, 1, 0, 0, 0, 0]), desc, Buffer.from([0x02, 0x02, 0x4c, 0x01, 0x00, 0x3b])]);
    expect((await drawn(liar)).outcome).toMatchObject(NO_PICTURE);
    // A grey PNG of 50 megapixels in about 50 KB.
    const bomb = Buffer.concat([PNG_SIG, ihdr(16_384, 3_051, 0), pngChunk('IDAT', zlib.deflateSync(Buffer.alloc(16_385 * 3_051), { level: 9 })), pngChunk('IEND', Buffer.alloc(0))]);
    expect(bomb.length).toBeLessThan(100_000);
    expect((await drawn(bomb)).outcome).toMatchObject({ ...TOO_LARGE, message: expect.stringContaining('50.0 megapixels') });
    // 100,000 frames, and 201: counted before one is decoded.
    const colours = Buffer.from([0, 0, 0, 255, 255, 255]);
    const screen = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([8, 0, 8, 0, 0x80, 0, 0]), colours]);
    const frame = Buffer.from([0x21, 0xf9, 4, 0, 1, 0, 0, 0, 0x2c, 0, 0, 0, 0, 8, 0, 8, 0, 0, 0x02, 0x02, 0x4c, 0x01, 0x00]);
    const gif = (n: number) => Buffer.concat([screen, Buffer.concat(Array.from({ length: n }, () => frame)), Buffer.from([0x3b])]);
    expect((await drawn(gif(100_000))).outcome).toMatchObject({ ...TOO_LARGE, message: expect.stringMatching(/at most 200/) });
    expect((await drawn(gif(201))).outcome).toMatchObject({ ...TOO_LARGE, message: expect.stringMatching(/at most 200/) });
    const three = Buffer.concat([1, 2, 3].map((n) => Buffer.alloc(8 * 8 * 3, n * 60)));
    const moving = await sharp(three, { raw: { width: 8, height: 24, channels: 3, pageHeight: 8 } }).gif().toBuffer();
    expect((await drawn(moving)).outcome).toMatchObject({ picture: true, type: 'image/gif', width: 8, height: 8, frames: 3 });
    // An animation within each frame's bound and the frames' count, but beyond 100 megapixels together:
    // a screen of 1,000 x 700 and 150 frames of one pixel each, of which each is shown on the whole screen.
    const wide = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([0xe8, 0x03, 0xbc, 0x02, 0x80, 0, 0]), colours]);
    const many = Buffer.concat([wide, Buffer.concat(Array.from({ length: 150 }, () => Buffer.from([0x21, 0xf9, 4, 0, 1, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0x02, 0x02, 0x44, 0x01, 0x00]))), Buffer.from([0x3b])]);
    expect((await drawn(many)).outcome).toMatchObject({ ...TOO_LARGE, message: expect.stringContaining('105.0 megapixels') });
  }, 60_000);
});

describe('files of 20 MB of empty parts do not keep the program busy', () => {
  const MB20 = 20 * 1024 * 1024;
  it('a PNG of 1.7 million empty chunks, a JPEG of 5 million empty segments, a WebP of 2.6 million empty chunks, a GIF of 1.4 million frames: each done with at once', async () => {
    const one = pngChunk('pHYs', Buffer.alloc(0));
    const chunks = Buffer.alloc(Math.floor((MB20 - 200) / one.length) * one.length);
    for (let i = 0; i < chunks.length; i += one.length) one.copy(chunks, i);
    const png = Buffer.concat([PNG_SIG, ihdr(4, 4), chunks, pngChunk('IDAT', zlib.deflateSync(Buffer.alloc(13 * 4))), pngChunk('IEND', Buffer.alloc(0))]);
    const segments = Buffer.alloc(Math.floor((MB20 - 64) / 4) * 4);
    for (let i = 0; i < segments.length; i += 4) segments.writeUInt32BE(0xffdb0002, i);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), segments, Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x10, 0x01, 0x01, 0x11, 0x00, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0x01, 0xff, 0xd9])]);
    const first = Buffer.alloc(14);
    first.write('VP8L', 0, 4, 'latin1');
    first.writeUInt32LE(5, 4);
    first[8] = 0x2f;
    const alph = Buffer.alloc(Math.floor((MB20 - 64) / 8) * 8);
    for (let i = 0; i < alph.length; i += 8) alph.write('ALPH', i, 4, 'latin1');
    const riff = Buffer.alloc(12);
    riff.write('RIFF', 0, 4, 'latin1');
    riff.writeUInt32LE(4 + first.length + alph.length, 4);
    riff.write('WEBP', 8, 4, 'latin1');
    const webp = Buffer.concat([riff, first, alph]);
    const exif = Buffer.alloc(Math.floor((MB20 - 64) / 8) * 8);
    for (let i = 0; i < exif.length; i += 8) exif.write('EXIF', i, 4, 'latin1');
    const webpExif = Buffer.concat([riff, first, exif]);
    const frame = Buffer.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0x02, 0x01, 0x44, 0x00]);
    const frames = Buffer.alloc(Math.floor((MB20 - 64) / frame.length) * frame.length);
    for (let i = 0; i < frames.length; i += frame.length) frame.copy(frames, i);
    const gif = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([1, 0, 1, 0, 0x80, 0, 0]), Buffer.from([0, 0, 0, 255, 255, 255]), frames, Buffer.from([0x3b])]);
    for (const [label, bytes, refusal] of [['png', png, null], ['jpeg', jpeg, NO_PICTURE], ['webp of ALPH', webp, NO_PICTURE], ['webp of EXIF', webpExif, NO_PICTURE], ['gif', gif, TOO_LARGE]] as const) {
      expect(bytes.length, label).toBeLessThanOrEqual(MB20);
      const started = performance.now();
      const { outcome } = await drawn(bytes);
      expect(outcome, label).toMatchObject(refusal ?? { picture: true, width: 4, height: 4 });
      expect(performance.now() - started, label).toBeLessThan(5000);
    }
  }, 60_000);
});

