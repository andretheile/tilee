// Files and pictures from a workspace to its person. A picture is decoded to its pixels and encoded
// anew: a script in its metadata, a zip in a chunk, HTML in its pixel data, a bomb of a size, a
// header that lies; a file is a download, never shown inline and never in a frame; the chat's files
// for the session that signs in, a widget's pictures for its owner, a person it is shared with, a
// page and a public link, and for nobody else; every limit; the 30 days; and a picture from a run's
// answer to the chat, end to end.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { cleanGivenName, contentDispositionAttachment } from '../src/given-files.ts';
import { PictureLane } from '../src/picture-lane.ts';
import { PICTURE_BOUNDS, sniffPicture } from '../src/picture-rules.ts';
import type { ChatResponse, GivenFileRef } from '../src/shared/types.ts';
import { widgetCsp } from '../src/widget-server.ts';
import { boardFiles, idFor, PICTURE_PROGRAM, removeTempDirs, tempDir, waitFor, type EventStream } from './helpers.ts';
import { createWorld, REPORT, type World } from './world.ts';

const WIDGETS = 'http://localhost:4401';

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

/** Has a picture drawn anew as the hub does, from a file to a file. */
async function reencode(bytes: Buffer) {
  const kind = sniffPicture(bytes);
  if (!kind) return { outcome: 'not a picture', out: null };
  const dir = await tempDir('given-pic-');
  const input = path.join(dir, 'in');
  const output = path.join(dir, 'out');
  fs.writeFileSync(input, bytes);
  const outcome = await new PictureLane({ program: PICTURE_PROGRAM, log: () => {} }).draw('alice', { input, output, kind, maxBytes: 20 * 1024 * 1024 });
  return { outcome, out: fs.existsSync(output) ? fs.readFileSync(output) : null };
}

let world: World | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
});
afterAll(removeTempDirs);

async function uploadSnapshot(w: World, handle: string, files: Record<string, string>, kinds: readonly ('draft' | 'published')[] = ['published', 'draft']): Promise<void> {
  for (const kind of kinds) {
    const res = await w.api('PUT', `/api/workspace/snapshot/${kind}`, { token: handle, body: { commit: 'abc1234', files } });
    expect(res.status, res.text).toBe(200);
  }
}

/** What the runner sends: the body with its length, the name, and for a widget its name and key. */
export async function giveFile(w: World, handle: string, bytes: Buffer, opts: { name: string; widget?: string; key?: string }) {
  const headers: Record<string, string> = {
    'content-type': 'application/octet-stream',
    'content-length': String(bytes.length),
    'x-file-name': encodeURIComponent(opts.name),
  };
  if (opts.widget) headers['x-file-widget'] = opts.widget;
  if (opts.key) headers['x-file-key'] = opts.key;
  return w.api('POST', '/api/workspace/files', { token: handle, raw: bytes, headers });
}

function pictureUrl(html: string, key: string): string | null {
  const match = /"pictures":(\{[^}]*\})/.exec(html);
  if (!match) return null;
  return (JSON.parse(match[1]!) as Record<string, string>)[key] ?? null;
}

const fetchWidget = (w: World, url: string, headers: Record<string, string> = {}) => w.hub.widgetApp.request(url, { headers });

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
      const { outcome, out } = await reencode(input);
      expect(outcome, kind).toMatchObject({ ok: true, type, width: 10, height: 10, frames: 1 });
      expect(out, kind).not.toBeNull();
      expect(out!.equals(input), kind).toBe(false);
      expect(out!.toString('latin1'), kind).not.toContain('<script>');
      expect(sniffPicture(out!), kind).toBe(kind);
      const meta = await sharp(out!).metadata();
      expect([meta.exif, meta.xmp, meta.icc, meta.iptc, meta.comments], kind).toEqual([undefined, undefined, undefined, undefined, undefined]);
    }
  });

  it('a PNG whose pixel data is HTML is no picture', async () => {
    const html = Buffer.from(`<!doctype html><html><body>${SCRIPT}</body></html>`);
    const input = Buffer.concat([PNG_SIG, ihdr(4, 4), pngChunk('IDAT', html), pngChunk('IEND', Buffer.alloc(0))]);
    expect((await reencode(input)).outcome).toEqual({ ok: false, refusal: 'invalid' });
  });

  it('a PNG that is also a zip: one whose image data is the zip comes out as no picture, and a valid PNG with a zip in a chunk of its own loses it', async () => {
    const head = Buffer.concat([PNG_SIG, ihdr(4, 4)]);
    const theirs = Buffer.concat([head, pngChunk('IDAT', zipAt('payload.html', Buffer.from(SCRIPT), head.length + 8, 16)), pngChunk('IEND', Buffer.alloc(0))]);
    expect((await reencode(theirs)).outcome).toEqual({ ok: false, refusal: 'invalid' });

    const valid = await picture('png', 4, 4);
    const zip = zipAt('payload.html', Buffer.from(SCRIPT), 33 + 8, valid.length - 33 + 4);
    const polyglot = withPngChunk(valid, 'zIPp', zip);
    // A zip reader finds the file in it: the end of its central directory, the directory, the name.
    expect(zipNames(polyglot)).toEqual(['payload.html']);
    const { outcome, out } = await reencode(polyglot);
    expect(outcome).toMatchObject({ ok: true, type: 'image/png' });
    expect(zipNames(out!)).toEqual([]);
    expect(out!.includes(Buffer.from('PK\x03\x04', 'latin1'))).toBe(false);
    expect(out!.toString('latin1')).not.toContain('payload.html');
  });

  it('a JPEG whose scan is HTML, a WebP whose bitstream is noise: no picture', async () => {
    const sof = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x10, 0x01, 0x01, 0x11, 0x00]);
    const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), sof, sos, Buffer.from(`<html>${SCRIPT}</html>`), Buffer.from([0xff, 0xd9])]);
    expect((await reencode(jpeg)).outcome).toEqual({ ok: false, refusal: 'invalid' });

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
    expect((await reencode(Buffer.concat([riff, chunk]))).outcome).toEqual({ ok: false, refusal: 'invalid' });
  });

  it('SVG, TIFF, HEIF and PDF are never pictures, whatever they are called', async () => {
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" onload="alert(1)"><rect width="10" height="10"/></svg>`);
    const base = sharp({ create: { width: 8, height: 8, channels: 3, background: fill } });
    const tiff = await base.clone().tiff().toBuffer();
    const heif = await base.clone().avif().toBuffer();
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
    for (const [kind, bytes] of [['svg', svg], ['tiff', tiff], ['heif', heif], ['pdf', pdf]] as const) {
      expect((await reencode(bytes)).outcome, kind).toBe('not a picture');
    }
  });

  it('a still picture is turned as its EXIF says, in sRGB, and keeps nothing of EXIF', async () => {
    const turned = await sharp({ create: { width: 4, height: 2, channels: 3, background: fill } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    expect((await sharp(turned).metadata()).orientation).toBe(6);
    const { outcome, out } = await reencode(turned);
    expect(outcome).toMatchObject({ ok: true, width: 2, height: 4 });
    expect((await sharp(out!).metadata()).orientation).toBeUndefined();
    const described = await sharp({ create: { width: 4, height: 2, channels: 3, background: fill } }).jpeg().withExif({ IFD0: { ImageDescription: SCRIPT } }).toBuffer();
    expect(described.toString('latin1')).toContain('<script>');
    const plain = await reencode(described);
    expect(plain.out!.toString('latin1')).not.toContain('<script>');
    expect((await sharp(plain.out!).metadata()).exif).toBeUndefined();
    const cmyk = await sharp({ create: { width: 4, height: 4, channels: 3, background: fill } }).toColourspace('cmyk').jpeg().toBuffer();
    expect((await sharp(cmyk).metadata()).space).toBe('cmyk');
    const fromCmyk = await reencode(cmyk);
    expect(fromCmyk.outcome).toMatchObject({ ok: true });
    expect((await sharp(fromCmyk.out!).metadata()).space).toBe('srgb');
  });

  it('the bounds, from what is decoded and not from a header alone', async () => {
    // A GIF whose screen is 1 x 1 and whose frame says 60,000 x 60,000.
    const desc = Buffer.alloc(10);
    desc[0] = 0x2c;
    desc.writeUInt16LE(60000, 5);
    desc.writeUInt16LE(60000, 7);
    const liar = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([1, 0, 1, 0, 0, 0, 0]), desc, Buffer.from([0x02, 0x02, 0x4c, 0x01, 0x00, 0x3b])]);
    expect((await reencode(liar)).outcome).toEqual({ ok: false, refusal: 'invalid' });
    // A grey PNG of 50 megapixels in about 50 KB.
    const bomb = Buffer.concat([PNG_SIG, ihdr(16_384, 3_051, 0), pngChunk('IDAT', zlib.deflateSync(Buffer.alloc(16_385 * 3_051), { level: 9 })), pngChunk('IEND', Buffer.alloc(0))]);
    expect(bomb.length).toBeLessThan(100_000);
    expect((await reencode(bomb)).outcome).toMatchObject({ ok: false, refusal: 'frame_pixels', found: 16_384 * 3_051 });
    // 100,000 frames, and 201: counted before one is decoded.
    const colours = Buffer.from([0, 0, 0, 255, 255, 255]);
    const screen = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([8, 0, 8, 0, 0x80, 0, 0]), colours]);
    const frame = Buffer.from([0x21, 0xf9, 4, 0, 1, 0, 0, 0, 0x2c, 0, 0, 0, 0, 8, 0, 8, 0, 0, 0x02, 0x02, 0x4c, 0x01, 0x00]);
    const gif = (n: number) => Buffer.concat([screen, Buffer.concat(Array.from({ length: n }, () => frame)), Buffer.from([0x3b])]);
    expect((await reencode(gif(100_000))).outcome).toMatchObject({ ok: false, refusal: 'frames' });
    expect((await reencode(gif(PICTURE_BOUNDS.frames + 1))).outcome).toMatchObject({ ok: false, refusal: 'frames' });
    const three = Buffer.concat([1, 2, 3].map((n) => Buffer.alloc(8 * 8 * 3, n * 60)));
    const moving = await sharp(three, { raw: { width: 8, height: 24, channels: 3, pageHeight: 8 } }).gif().toBuffer();
    expect((await reencode(moving)).outcome).toMatchObject({ ok: true, type: 'image/gif', width: 8, height: 8, frames: 3 });
    // An animation within each frame's bound and the frames' count, but beyond 100 megapixels together:
    // a screen of 1,000 x 700 and 150 frames of one pixel each, of which each is shown on the whole screen.
    const wide = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([0xe8, 0x03, 0xbc, 0x02, 0x80, 0, 0]), colours]);
    const many = Buffer.concat([wide, Buffer.concat(Array.from({ length: 150 }, () => Buffer.from([0x21, 0xf9, 4, 0, 1, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0x02, 0x02, 0x44, 0x01, 0x00]))), Buffer.from([0x3b])]);
    expect((await reencode(many)).outcome).toMatchObject({ ok: false, refusal: 'total_pixels', found: 105_000_000 });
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
    for (const [label, bytes, refusal] of [['png', png, null], ['jpeg', jpeg, 'invalid'], ['webp of ALPH', webp, 'invalid'], ['webp of EXIF', webpExif, 'invalid'], ['gif', gif, 'frames']] as const) {
      expect(bytes.length, label).toBeLessThanOrEqual(MB20);
      const started = performance.now();
      const { outcome } = await reencode(bytes);
      expect(outcome, label).toMatchObject(refusal ? { ok: false, refusal } : { ok: true, width: 4, height: 4 });
      expect(performance.now() - started, label).toBeLessThan(5000);
    }
  }, 60_000);
});

describe('chat files: shown, downloaded, never inline or framed', () => {
  it('a picture is shown, a file downloads under its name, HTML named .png is a download, and signing out ends the addresses', async () => {
    world = await createWorld({ routineTickMs: 0, givenSweepMs: 0 });
    world.addUser('alice');
    await uploadSnapshot(world, 'alice', boardFiles());

    const png = withPngChunk(await picture('png'), 'tEXt', Buffer.from(`k\0${SCRIPT}`));
    const gpx = Buffer.from('<?xml version="1.0"?><gpx><trk><name>Sunday</name></trk></gpx>\n');
    const fake = Buffer.from(`<html>${SCRIPT}</html>`);

    const givenPic = await giveFile(world, 'alice', png, { name: 'plot.png' });
    expect(givenPic.status, givenPic.text).toBe(201);
    expect(givenPic.body).toMatchObject({ picture: true, type: 'image/png', name: 'plot.png', width: 8, height: 8, frames: 1 });
    expect(givenPic.body.ref).toMatch(/^file:[0-9a-f]{24}$/);
    const givenGpx = await giveFile(world, 'alice', gpx, { name: '../dir/route 2026.gpx' });
    expect(givenGpx.body).toMatchObject({ picture: false, type: 'application/octet-stream', name: 'route 2026.gpx' });
    expect(givenGpx.body.notPicture).toBeUndefined();
    const givenFake = await giveFile(world, 'alice', fake, { name: 'evil.png' });
    expect(givenFake.body).toMatchObject({ picture: false, type: 'application/octet-stream', name: 'evil.png' });
    // A file that starts as a picture but is none is a download, and the giver is told why.
    const broken = Buffer.concat([PNG_SIG, ihdr(4, 4), pngChunk('IDAT', fake), pngChunk('IEND', Buffer.alloc(0))]);
    const givenBroken = await giveFile(world, 'alice', broken, { name: 'broken.png' });
    expect(givenBroken.body).toMatchObject({ picture: false, notPicture: expect.stringContaining('could not be read') });

    world.hub.context
      .server!.db.prepare('INSERT INTO chat_messages (id, user_id, conversation, role, text, at, run) VALUES (?, ?, ?, ?, ?, ?, NULL)')
      .run('msg1', idFor('alice'), 'assistant', 'agent', `Here: ${givenPic.body.ref}, ${givenGpx.body.ref}, ${givenFake.body.ref}`, new Date().toISOString());
    const msg = (await world.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as: 'alice' })).body.messages.find((m) => m.id === 'msg1')!;
    const [picRef, gpxRef, fakeRef] = msg.files as GivenFileRef[];
    expect(picRef).toMatchObject({ picture: true, url: expect.stringMatching(new RegExp(`^${WIDGETS}/f/`)) });
    expect([gpxRef!.picture, fakeRef!.picture]).toEqual([false, false]);

    const pic = await fetchWidget(world, picRef!.url!, { 'sec-fetch-dest': 'image' });
    expect(pic.status).toBe(200);
    expect(pic.headers.get('content-type')).toBe('image/png');
    expect(pic.headers.get('x-content-type-options')).toBe('nosniff');
    expect(pic.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    const served = Buffer.from(await pic.arrayBuffer());
    expect(served.equals(png)).toBe(false);
    expect(served.toString('latin1')).not.toContain('<script>');
    // A picture is never a page of its own.
    expect((await fetchWidget(world, picRef!.url!, { 'sec-fetch-dest': 'document' })).status).toBe(403);

    // A download is a top-level navigation, with its name, and never shown.
    const down = await fetchWidget(world, gpxRef!.url!, { 'sec-fetch-dest': 'document' });
    expect(down.status).toBe(200);
    expect(down.headers.get('content-type')).toBe('application/octet-stream');
    expect(down.headers.get('content-disposition')).toBe(`attachment; filename="route 2026.gpx"; filename*=UTF-8''route%202026.gpx`);
    expect(down.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(Buffer.from(await down.arrayBuffer()).equals(gpx)).toBe(true);
    for (const dest of ['iframe', 'frame', 'object', 'embed']) expect((await fetchWidget(world, fakeRef!.url!, { 'sec-fetch-dest': dest })).status, dest).toBe(403);
    const fakeDown = await fetchWidget(world, fakeRef!.url!, { 'sec-fetch-dest': 'document' });
    expect([fakeDown.status, fakeDown.headers.get('content-type'), fakeDown.headers.get('content-disposition')?.startsWith('attachment')]).toEqual([200, 'application/octet-stream', true]);

    expect((await world.api('DELETE', '/api/session', { as: 'alice' })).status).toBe(200);
    expect((await fetchWidget(world, picRef!.url!)).status).toBe(403);
    expect((await fetchWidget(world, gpxRef!.url!)).status).toBe(403);
  });

  it('a run\'s answer that names a picture shows it under the answer, end to end', async () => {
    world = await createWorld({ routineTickMs: 0, givenSweepMs: 0, triggerTimeoutMs: 2000 });
    world.addUser('alice');
    expect((await world.api('PUT', '/api/workspace/agents', { token: 'alice', body: REPORT })).status).toBe(200);
    expect((await world.api('PUT', '/api/agents/active', { as: 'alice', body: { agent: 'claude' } })).status).toBe(200);
    const runner: EventStream = await world.runner('alice');
    const page = await world.shell('alice');
    const sent = await world.api('POST', '/api/chat/messages', { as: 'alice', body: { text: 'Plot my week', conversation: 'assistant' } });
    expect(sent.status).toBe(202);
    const trigger = (await runner.waitFor((e) => e.event === 'trigger' && (e.data as { run?: string }).run === sent.body.run.id)).data as Record<string, string>;
    await world.answer('alice', trigger.id!, true);
    // The run gives its plot (the runner's upload) and names it in its answer.
    const given = await giveFile(world, 'alice', await picture('png', 40, 20), { name: 'week.png' });
    expect(given.status).toBe(201);
    const answer = `Here is your week:\n\n${given.body.ref}`;
    expect((await world.api('POST', `/api/workspace/runs/${trigger.run}/events`, { token: 'alice', body: { events: [{ type: 'end', ok: true, text: answer, error: null, commit: null }] } })).status).toBe(200);

    // The page's stream carries the answer with its picture's address, sealed for this session.
    const live = await waitFor(() => {
      for (const e of page.events) {
        const m = e.event === 'chat' ? (e.data as { message?: { role: string; files?: GivenFileRef[] } }).message : undefined;
        if (m?.role === 'agent' && m.files?.length) return m;
      }
      return undefined;
    });
    expect(live.files![0]).toMatchObject({ id: given.body.id, name: 'week.png', picture: true, type: 'image/png' });
    const stored = (await world.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as: 'alice' })).body.messages.find((m) => m.role === 'agent')!;
    expect(stored.text).toBe(answer);
    const res = await fetchWidget(world, stored.files![0]!.url!, { 'sec-fetch-dest': 'image' });
    expect([res.status, res.headers.get('content-type')]).toEqual([200, 'image/png']);
    expect(await sharp(Buffer.from(await res.arrayBuffer())).metadata()).toMatchObject({ format: 'png', width: 40, height: 20 });
  });
});

describe('a widget\'s pictures, for whoever may see the widget and for nobody else', () => {
  it('the owner, a person it is shared with, a page and a public link see it; carol does not; each ends when its access ends', async () => {
    world = await createWorld({ config: { pages: true }, routineTickMs: 0, givenSweepMs: 0 });
    for (const handle of ['alice', 'bob', 'carol']) world.addUser(handle);
    await uploadSnapshot(world, 'alice', boardFiles());

    // Each wrong thing given as a picture is refused, with which.
    expect((await giveFile(world, 'alice', Buffer.from('<html></html>'), { name: 'a.png', widget: 'todo', key: 'bad1' })).body.error.code).toBe('unsupported_image');
    expect((await giveFile(world, 'alice', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), { name: 'a.svg', widget: 'todo', key: 'bad2' })).body.error.code).toBe('unsupported_image');
    const huge = await giveFile(world, 'alice', Buffer.concat([PNG_SIG, ihdr(20_000, 20_000), pngChunk('IDAT', zlib.deflateSync(Buffer.alloc(100))), pngChunk('IEND', Buffer.alloc(0))]), { name: 'huge.png', widget: 'todo', key: 'bad3' });
    expect(huge.body.error).toMatchObject({ code: 'image_too_large', message: expect.stringContaining('400.0 megapixels') });
    expect((await giveFile(world, 'alice', await picture('png'), { name: 'x.png', widget: 'nope', key: 'k' })).body.error.code).toBe('unknown_widget');

    const kept = await giveFile(world, 'alice', await picture('png', 6, 6), { name: 'hero.png', widget: 'todo', key: 'hero' });
    expect(kept.status, kept.text).toBe(201);
    expect(kept.body).toMatchObject({ ref: null, widget: 'todo', key: 'hero', picture: true, type: 'image/png' });
    expect(widgetCsp('http://localhost:4400', WIDGETS)).toContain(`img-src data: blob: ${WIDGETS}/f/;`);

    const board = await world.api('GET', '/api/board?view=published', { as: 'alice' });
    const ownerUrl = pictureUrl(await (await fetchWidget(world, board.body.widgets.todo.url)).text(), 'hero')!;
    expect(ownerUrl).toMatch(new RegExp(`^${WIDGETS}/f/`));
    expect((await fetchWidget(world, ownerUrl, { 'sec-fetch-dest': 'image' })).status).toBe(200);

    const list = (await world.api('POST', '/api/lists', { as: 'alice', body: { name: 'Friends' } })).body.id as string;
    expect((await world.api('PUT', `/api/lists/${list}/members/bob`, { as: 'alice' })).status).toBe(200);
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [{ id: list, access: 'view' }], instance: false } })).status).toBe(200);
    const bobWidget = (await world.api('GET', '/api/shared', { as: 'bob' })).body.widgets.find((w: { name: string }) => w.name === 'todo');
    const bobUrl = pictureUrl(await (await fetchWidget(world, bobWidget.url)).text(), 'hero')!;
    expect((await fetchWidget(world, bobUrl)).status).toBe(200);

    const link = await world.api('POST', '/api/shares/todo/public-link', { as: 'alice' });
    const pub = await world.api('GET', `/api/public/${new URL(link.body.url).pathname.split('/').pop()}`);
    const pubUrl = pictureUrl(await (await fetchWidget(world, pub.body.url)).text(), 'hero')!;
    expect((await fetchWidget(world, pubUrl)).status).toBe(200);

    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [{ id: list, access: 'view' }], instance: false, page: true } })).status).toBe(200);
    const pageRes = await world.api('GET', '/api/pages/alice');
    const pageUrl = pictureUrl(await (await fetchWidget(world, pageRes.body.widgets.todo.url)).text(), 'hero')!;
    expect((await fetchWidget(world, pageUrl)).status).toBe(200);

    // Nobody else: carol is shared nothing and gets no address; what she could try is refused.
    expect((await world.api('GET', '/api/shared', { as: 'carol' })).body.widgets).toEqual([]);
    expect((await world.api('GET', '/api/files', { as: 'carol' })).body.files).toEqual([]);
    const sealed = new URL(ownerUrl).pathname.slice(3);
    const tampered = `${WIDGETS}/f/${sealed.slice(0, -2)}${sealed.at(-2) === 'A' ? 'B' : 'A'}${sealed.slice(-1)}`;
    expect((await fetchWidget(world, tampered)).status).toBe(403);
    expect((await fetchWidget(world, `${WIDGETS}/f/${'A'.repeat(80)}`)).status).toBe(403);
    // A preview address or a document address of the widget origin is no file address.
    expect((await fetchWidget(world, `${WIDGETS}/f/${new URL(bobWidget.url).pathname.split('/')[2]}`)).status).toBe(403);

    // Each address ends with its access, at the next request.
    expect((await world.api('DELETE', '/api/shares/todo/public-link', { as: 'alice' })).status).toBe(200);
    expect((await fetchWidget(world, pubUrl)).status).toBe(404);
    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: false } })).status).toBe(200);
    expect((await fetchWidget(world, pageUrl)).status).toBe(404);
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: false, page: false } })).status).toBe(200);
    expect((await fetchWidget(world, bobUrl)).status).toBe(404);

    // The widget leaves both snapshots: its pictures go with it.
    const empty = {
      'board.json': JSON.stringify({ version: 1, title: 'Alice', pinned: [] }),
      'theme.json': JSON.stringify({ version: 1, mode: 'light', style: 'clean', fontSize: 'medium', density: 'comfortable', background: { kind: 'none' }, tileOpacity: 1 }),
    };
    await uploadSnapshot(world, 'alice', empty);
    expect((await fetchWidget(world, ownerUrl)).status).toBe(404);
    expect((await world.api('GET', '/api/files', { as: 'alice' })).body.files).toEqual([]);
  });

  it('an address of the widget origin that only looks like a file\'s never reaches a widget document, and nothing under /f/ redirects', async () => {
    world = await createWorld({ routineTickMs: 0, givenSweepMs: 0 });
    world.addUser('alice');
    await uploadSnapshot(world, 'alice', boardFiles());
    const doc = new URL((await world.api('GET', '/api/board?view=draft', { as: 'alice' })).body.widgets.todo.url);
    const rest = `${doc.pathname.slice(1)}${doc.search}`.replace(/\//g, '%2f');
    for (const tried of [`/f/..%2f${rest}`, `/f/%2e%2e/${rest}`, `/%66/..%2f${rest}`, `/f/x/..%2f..%2f${rest}`, `/f/`, `/f`, `/f/x/`, `/f/${'A'.repeat(700)}`]) {
      const res = await world.hub.widgetApp.request(`${WIDGETS}${tried}`);
      expect(res.status, tried).toBeGreaterThanOrEqual(400);
      expect(res.headers.get('location'), tried).toBeNull();
      expect(await res.text(), tried).not.toContain('window.board');
    }
  });
});

describe('limits and the 30 days', () => {
  it('a file\'s size, the account\'s room with what makes it (one limit with its snapshots), and the 30 days', async () => {
    let clock = Date.parse('2026-06-01T12:00:00Z');
    const limit = 64 * 1024;
    world = await createWorld({ routineTickMs: 0, givenSweepMs: 0, now: () => clock, givenFileMaxBytes: 32 * 1024, config: { uploadsLimitBytes: limit } });
    world.addUser('alice');
    await uploadSnapshot(world, 'alice', boardFiles());
    // One limit for all the workspace keeps on the hub; its snapshots take part of it.
    const others = (await world.hub.context.server!.runnerUploads.usage(idFor('alice'))).total;
    expect(others).toBeGreaterThan(0);
    const half = Math.floor((limit - others) / 2) - 100;

    expect((await giveFile(world, 'alice', Buffer.alloc(32 * 1024 + 1, 65), { name: 'big.bin' })).body.error.code).toBe('file_too_large');
    const f1 = await giveFile(world, 'alice', Buffer.alloc(half, 65), { name: 'one.txt' });
    const f2 = await giveFile(world, 'alice', Buffer.alloc(half, 66), { name: 'two.txt' });
    expect([f1.status, f2.status]).toEqual([201, 201]);
    const full = await giveFile(world, 'alice', Buffer.alloc(600, 67), { name: 'three.txt' });
    expect(full.status).toBe(413);
    expect(full.body.error.code).toBe('workspace_uploads_full');
    // What makes room names what really does.
    expect(full.body.error.message).toContain('bin/board file remove');
    expect(full.body.error.message).toContain('"Files given to you"');
    expect(full.body.error.message).toContain('its snapshots, sites and history');

    const listed = await world.api('GET', '/api/files', { as: 'alice' });
    expect(listed.body).toMatchObject({ used: 2 * half, kept: others + 2 * half, limit });
    expect((await world.api('DELETE', `/api/files/${f1.body.id}`, { as: 'alice' })).status).toBe(200);
    expect((await giveFile(world, 'alice', Buffer.alloc(600, 67), { name: 'three.txt' })).status).toBe(201);

    world.hub.context
      .server!.db.prepare('INSERT INTO chat_messages (id, user_id, conversation, role, text, at, run) VALUES (?, ?, ?, ?, ?, ?, NULL)')
      .run('msg-exp', idFor('alice'), 'assistant', 'agent', `Download: ${f2.body.ref}`, new Date(clock).toISOString());
    const before = (await world.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as: 'alice' })).body.messages.find((m) => m.id === 'msg-exp')!.files![0]!;
    expect(before.expired).toBeUndefined();
    expect((await fetchWidget(world, before.url!)).status).toBe(200);
    clock += 31 * 24 * 60 * 60 * 1000;
    expect(world.hub.context.server!.givenFiles.sweep()).toBeGreaterThanOrEqual(1);
    expect((await fetchWidget(world, before.url!)).status).toBe(404);
    const after = (await world.api<ChatResponse>('GET', '/api/chat?conversation=assistant', { as: 'alice' })).body.messages.find((m) => m.id === 'msg-exp')!.files![0]!;
    expect(after).toMatchObject({ id: f2.body.id, name: 'two.txt', expired: true, url: null });
  });

  it('20 pictures a widget, replaced under their key', async () => {
    world = await createWorld({ routineTickMs: 0, givenSweepMs: 0 });
    world.addUser('alice');
    await uploadSnapshot(world, 'alice', boardFiles());
    const tiny = await picture('png', 2, 2);
    for (let i = 0; i < 20; i++) expect((await giveFile(world, 'alice', tiny, { name: `p${i}.png`, widget: 'todo', key: `k${i}` })).status).toBe(201);
    const over = await giveFile(world, 'alice', tiny, { name: 'p20.png', widget: 'todo', key: 'k20' });
    expect([over.status, over.body.error.code]).toEqual([400, 'too_many_pictures']);
    const replaced = await giveFile(world, 'alice', await picture('png', 4, 4), { name: 'new-k0.png', widget: 'todo', key: 'k0' });
    expect([replaced.status, replaced.body.key, replaced.body.width]).toEqual([201, 'k0', 4]);
    // 21 pictures, each drawn by a process of its own: room for a busy test machine.
  }, 90_000);
});

describe('names', () => {
  it('path parts, control and format characters, letters that show nothing, and length are taken out; the header stays one line', () => {
    expect(cleanGivenName('../../secret/\u202ereport\x00.csv')).toBe('report.csv');
    expect(cleanGivenName('...hidden.txt')).toBe('hidden.txt');
    expect(cleanGivenName('')).toBe('file');
    const invisible = ['\u061c', '\u2060', '\u2061', '\u2062', '\u2063', '\u2064', '\u{E0041}', '\u{E0042}', '\u3164', '\u00ad', '\u2800', '\u200b', '\ufeff'];
    for (const ch of invisible) {
      const cleaned = cleanGivenName(`report${ch}${ch}.pdf`);
      expect(cleaned, `U+${ch.codePointAt(0)!.toString(16)}`).not.toContain(ch);
      expect(contentDispositionAttachment(cleaned)).not.toMatch(/[\r\n]/);
    }
    expect(cleanGivenName('a\r\nContent-Type: text\r\n\r\n.txt')).toBe('a Content-Type: text .txt');
    const long = cleanGivenName(`${'x'.repeat(1000)}.csv`);
    expect([[...long].length, long.endsWith('.csv')]).toEqual([120, true]);
    expect(cleanGivenName('\u201cquoted\u201d.txt')).toBe('"quoted".txt');
  });
});
