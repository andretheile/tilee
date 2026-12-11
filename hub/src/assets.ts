// The user's background picture. An uploaded picture is untrusted: it is accepted only as PNG, JPEG or
// WebP, recognised by its first bytes and never by a name or a declared type, and only when its whole
// structure is that of a picture: every PNG chunk with a valid CRC and nothing after IEND, every JPEG
// segment in place and nothing after EOI, a WebP whose RIFF size is the file's. Markup anywhere in the
// file is refused too, so a file that is also an HTML page (a polyglot) is not stored. SVG and every
// other type are refused. On top of that the widget origin serves it with its own type, `nosniff` and
// `default-src 'none'`, never from the shell origin.
//
// It lives in {DATA_DIR}/users/<user>/assets/, never in the repo, so replacing or removing it is not
// part of the board's history.

import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { AccountGone, assertAccountStands } from './account-stands.ts';
import { USER_ID_PATTERN } from './config.ts';
import { randomSecret } from './secrets.ts';

export const BACKGROUND_MAX_BYTES = 5 * 1024 * 1024;
/** Each side at most this long, and at most this many pixels: a picture the browser can decode. */
const IMAGE_MAX_SIDE = 16_384;
const IMAGE_MAX_PIXELS = 50_000_000;

type ImageType = 'image/png' | 'image/jpeg' | 'image/webp';

type ImageCheck =
  | { ok: true; type: ImageType; width: number; height: number }
  | { ok: false; code: 'unsupported_image' | 'invalid_image' | 'image_too_large'; message: string };

const unsupported = (): ImageCheck => ({
  ok: false,
  code: 'unsupported_image',
  message: 'the picture must be a PNG, JPEG or WebP file; other types, SVG among them, are not accepted',
});
const invalid = (why: string): ImageCheck => ({ ok: false, code: 'invalid_image', message: `this is not a valid picture: ${why}` });

/** Markup that has no business in a picture. Six characters or more, so compressed data never matches by chance. */
const MARKUP = /<(?:script|html|body|iframe|object|embed|meta|link|style|base|form)[\s/>]|<!doctype|<\?xml-stylesheet|javascript:/i;

function dimensions(width: number, height: number, type: ImageType): ImageCheck {
  if (width < 1 || height < 1) return invalid('it has no size');
  if (width > IMAGE_MAX_SIDE || height > IMAGE_MAX_SIDE || width * height > IMAGE_MAX_PIXELS) {
    return {
      ok: false,
      code: 'image_too_large',
      message: `the picture is ${width} × ${height} pixels; at most ${IMAGE_MAX_SIDE} on a side and ${IMAGE_MAX_PIXELS / 1e6} million pixels`,
    };
  }
  return { ok: true, type, width, height };
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function checkPng(bytes: Buffer): ImageCheck {
  let pos = 8;
  let size: { width: number; height: number } | null = null;
  let sawData = false;
  for (let index = 0; ; index++) {
    if (pos + 12 > bytes.length) return invalid('the PNG ends in the middle of a chunk');
    const length = bytes.readUInt32BE(pos);
    const kind = bytes.toString('latin1', pos + 4, pos + 8);
    if (!/^[A-Za-z]{4}$/.test(kind)) return invalid('a PNG chunk has no proper name');
    if (length > bytes.length - pos - 12) return invalid('a PNG chunk is longer than the file');
    const data = bytes.subarray(pos + 8, pos + 8 + length);
    const crc = bytes.readUInt32BE(pos + 8 + length);
    if (zlib.crc32(bytes.subarray(pos + 4, pos + 8 + length)) !== crc) return invalid('a PNG chunk is damaged (its checksum does not match)');
    if (index === 0) {
      if (kind !== 'IHDR' || length !== 13) return invalid('a PNG starts with its header');
      size = { width: data.readUInt32BE(0), height: data.readUInt32BE(4) };
    }
    if (kind === 'IDAT') sawData = true;
    pos += 12 + length;
    if (kind === 'IEND') break;
  }
  if (pos !== bytes.length) return invalid('there is something after the end of the PNG');
  if (!size || !sawData) return invalid('the PNG has no image data');
  return dimensions(size.width, size.height, 'image/png');
}

const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function checkJpeg(bytes: Buffer): ImageCheck {
  let pos = 2;
  let size: { width: number; height: number } | null = null;
  let scans = 0;
  for (;;) {
    if (pos + 2 > bytes.length) return invalid('the JPEG ends before its end marker');
    if (bytes[pos] !== 0xff) return invalid('a JPEG segment is out of place');
    let marker = bytes[pos + 1] ?? 0;
    // Fill bytes before a marker are allowed.
    while (marker === 0xff && pos + 2 < bytes.length) {
      pos += 1;
      marker = bytes[pos + 1] ?? 0;
    }
    if (marker === 0xd9) {
      pos += 2;
      break;
    }
    if (marker === 0xd8 || marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) return invalid('a JPEG marker is out of place');
    if (pos + 4 > bytes.length) return invalid('the JPEG ends in the middle of a segment');
    const length = bytes.readUInt16BE(pos + 2);
    if (length < 2 || pos + 2 + length > bytes.length) return invalid('a JPEG segment is longer than the file');
    if (SOF.has(marker)) {
      if (length < 8) return invalid('the JPEG frame header is too short');
      size = { height: bytes.readUInt16BE(pos + 5), width: bytes.readUInt16BE(pos + 7) };
    }
    pos += 2 + length;
    if (marker === 0xda) {
      scans += 1;
      // Entropy-coded data: runs until a marker other than a stuffed 0xFF00 or a restart marker.
      for (;;) {
        if (pos + 1 >= bytes.length) return invalid('the JPEG ends before its end marker');
        if (bytes[pos] === 0xff) {
          const next = bytes[pos + 1] ?? 0;
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7) || next === 0xff) {
            pos += next === 0xff ? 1 : 2;
            continue;
          }
          break;
        }
        pos += 1;
      }
    }
  }
  if (pos !== bytes.length) return invalid('there is something after the end of the JPEG (save it again as a plain JPEG)');
  if (!size || scans === 0) return invalid('the JPEG has no image data');
  return dimensions(size.width, size.height, 'image/jpeg');
}

function checkWebp(bytes: Buffer): ImageCheck {
  const riffSize = bytes.readUInt32LE(4);
  if (riffSize + 8 !== bytes.length) return invalid('the WebP file is not as long as it says');
  let pos = 12;
  let size: { width: number; height: number } | null = null;
  let first = true;
  while (pos < bytes.length) {
    if (pos + 8 > bytes.length) return invalid('the WebP ends in the middle of a chunk');
    const kind = bytes.toString('latin1', pos, pos + 4);
    const length = bytes.readUInt32LE(pos + 4);
    if (!/^[A-Z0-9 ]{4}$/i.test(kind)) return invalid('a WebP chunk has no proper name');
    if (length > bytes.length - pos - 8) return invalid('a WebP chunk is longer than the file');
    const data = bytes.subarray(pos + 8, pos + 8 + length);
    if (first) {
      first = false;
      if (kind === 'VP8X' && length >= 10) {
        size = { width: (data.readUIntLE(4, 3) & 0xffffff) + 1, height: (data.readUIntLE(7, 3) & 0xffffff) + 1 };
      } else if (kind === 'VP8L' && length >= 5 && data[0] === 0x2f) {
        const bits = data.readUInt32LE(1);
        size = { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      } else if (kind === 'VP8 ' && length >= 10 && data[3] === 0x9d && data[4] === 0x01 && data[5] === 0x2a) {
        size = { width: data.readUInt16LE(6) & 0x3fff, height: data.readUInt16LE(8) & 0x3fff };
      } else {
        return invalid('a WebP starts with VP8, VP8L or VP8X');
      }
    }
    pos += 8 + length + (length % 2);
  }
  if (pos !== bytes.length) return invalid('there is something after the end of the WebP');
  if (!size) return invalid('the WebP has no image data');
  return dimensions(size.width, size.height, 'image/webp');
}

/** What a file is, by its own bytes only. */
export function checkImage(input: Uint8Array): ImageCheck {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (bytes.length > BACKGROUND_MAX_BYTES) {
    return { ok: false, code: 'image_too_large', message: `the picture may have at most ${BACKGROUND_MAX_BYTES / 1024 / 1024} MB` };
  }
  let result: ImageCheck;
  if (bytes.length >= 8 && PNG_SIGNATURE.every((b, i) => bytes[i] === b)) result = checkPng(bytes);
  else if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) result = checkJpeg(bytes);
  else if (bytes.length >= 16 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') result = checkWebp(bytes);
  else return unsupported();
  if (!result.ok) return result;
  // A picture never holds markup; a file that does could be read as a page somewhere else.
  if (MARKUP.test(bytes.toString('latin1'))) return invalid('it contains markup, like a web page');
  return result;
}

interface AssetInfo {
  type: ImageType;
  bytes: number;
  updatedAt: string;
  /** Changes with every upload, so that a new picture gets a new address. */
  version: string;
}

/** Pictures per user, as plain files the hub writes itself. */
export class AssetStore {
  readonly #root: string;
  readonly #dataDir: string;

  constructor(dataDir: string) {
    this.#dataDir = dataDir;
    this.#root = path.join(dataDir, 'users');
  }

  #dir(user: string): string {
    if (!USER_ID_PATTERN.test(user)) throw new Error(`invalid user "${user}"`);
    return path.join(this.#root, user, 'assets');
  }

  async info(user: string, name: 'background'): Promise<AssetInfo | null> {
    try {
      const meta = JSON.parse(await fs.readFile(path.join(this.#dir(user), `${name}.json`), 'utf8')) as AssetInfo;
      return meta;
    } catch {
      return null;
    }
  }

  async read(user: string, name: 'background'): Promise<{ info: AssetInfo; bytes: Buffer } | null> {
    const info = await this.info(user, name);
    if (!info) return null;
    try {
      return { info, bytes: await fs.readFile(path.join(this.#dir(user), name)) };
    } catch {
      return null;
    }
  }

  /** Replaces the picture: file first, then its description, each written aside and renamed. */
  async put(user: string, name: 'background', bytes: Uint8Array, type: ImageType, now = new Date()): Promise<AssetInfo> {
    const dir = this.#dir(user);
    // Never for an account that is deleted or being deleted, checked before the folder is made and again
    // right before each rename.
    assertAccountStands(this.#dataDir, user);
    await fs.mkdir(dir, { recursive: true });
    const info: AssetInfo = { type, bytes: bytes.byteLength, updatedAt: now.toISOString(), version: randomSecret().slice(0, 12) };
    const temp = path.join(dir, `.${name}.${randomSecret().slice(0, 8)}`);
    const metaTemp = `${temp}.json`;
    try {
      await fs.writeFile(temp, bytes, { mode: 0o600 });
      assertAccountStands(this.#dataDir, user);
      await fs.rename(temp, path.join(dir, name));
      await fs.writeFile(metaTemp, JSON.stringify(info), { mode: 0o600 });
      assertAccountStands(this.#dataDir, user);
      await fs.rename(metaTemp, path.join(dir, `${name}.json`));
    } catch (error) {
      if (error instanceof AccountGone) await fs.rm(path.join(this.#root, user), { recursive: true, force: true }).catch(() => {});
      throw error;
    }
    return info;
  }

  /** Removes it; false when there was none. */
  async remove(user: string, name: 'background'): Promise<boolean> {
    const dir = this.#dir(user);
    const had = (await this.info(user, name)) !== null;
    await fs.rm(path.join(dir, `${name}.json`), { force: true });
    await fs.rm(path.join(dir, name), { force: true });
    return had;
  }
}
