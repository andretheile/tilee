// Zip archives without a dependency: the format's local headers, the central directory and its end,
// each file with its CRC-32 (node:zlib's). Names are UTF-8 (flag bit 11). No ZIP64: at most 65,535
// files and 4 GB, which neither use comes near.
//
// - `storedZip` (a contribution's folder as one download): every file
//   stored as it is, with the same fixed time, so that the same files make the same bytes.
// - `zipPart` and `zipEnd` (a person's tiles as one download): an archive made in parts,
//   each part's files deflated where that makes them smaller (beside the main loop, in a worker),
//   its records placed after the parts before it; the end names them all. A file keeps
//   whether it may be run (a tile's script), as the Unix mode of its central record.
// - `readZip` reads both kinds back, checking each file's CRC-32, and `readStoredZip` the first, for
//   the tests.

import zlib from 'node:zlib';

function crc32(bytes: Uint8Array): number {
  return zlib.crc32(bytes) >>> 0;
}

/** 1 January 1980, 00:00, the first time the format can say: the same for every file. */
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
const UTF8_NAMES = 1 << 11;

interface ZipFile {
  path: string;
  bytes: Uint8Array;
}

/** The archive of `files`, in their order, each stored. */
export function storedZip(files: readonly ZipFile[]): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(encoder.encode(file.path));
    const data = Buffer.from(file.bytes);
    const crc = crc32(file.bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed: 2.0
    local.writeUInt16LE(UTF8_NAMES, 6);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // made by: 2.0
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(UTF8_NAMES, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk
    central.writeUInt16LE(0, 36); // internal attributes
    central.writeUInt32LE(0, 38); // external attributes
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

/** The files of an archive storedZip made (or any stored one without ZIP64), by its central directory; throws on anything else. */
export function readStoredZip(archive: Uint8Array): ZipFile[] {
  const buf = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength);
  const endAt = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (endAt < 0) throw new Error('not a zip archive');
  const count = buf.readUInt16LE(endAt + 10);
  let at = buf.readUInt32LE(endAt + 16);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const out: ZipFile[] = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('a broken central directory');
    const method = buf.readUInt16LE(at + 10);
    const crc = buf.readUInt32LE(at + 16);
    const size = buf.readUInt32LE(at + 20);
    const nameLength = buf.readUInt16LE(at + 28);
    const extra = buf.readUInt16LE(at + 30);
    const comment = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const path = decoder.decode(buf.subarray(at + 46, at + 46 + nameLength));
    if (method !== 0) throw new Error(`${path} is compressed`);
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error('a broken local header');
    const dataAt = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const bytes = new Uint8Array(buf.subarray(dataAt, dataAt + size));
    if (crc32(bytes) !== crc) throw new Error(`${path}: its CRC does not match`);
    out.push({ path, bytes });
    at += 46 + nameLength + extra + comment;
  }
  return out;
}

/** A file of an archive made in parts: `executable` for a file that may be run (mode 755). */
export interface ZipEntry {
  path: string;
  bytes: Uint8Array;
  executable?: boolean;
}

/** One part of an archive (zipPart): its files' local records, and their records for the central directory. */
export interface ZipPart {
  records: Uint8Array;
  central: Uint8Array;
  count: number;
}

/** The most an archive without ZIP64 can say of an offset or a size. */
const ZIP32_MAX = 0xffffffff;
/** Version 2.0, made on Unix (3), so that unzip reads the mode in the external attributes. */
const MADE_ON_UNIX = (3 << 8) | 20;
const DEFLATED = 8;
const STORED = 0;

/** A day ("YYYY-MM-DD") at 00:00, as the format says a file's time. */
export function dosDay(day: string): { time: number; date: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const year = Number(match?.[1] ?? 1980);
  const month = Number(match?.[2] ?? 1);
  const date = Number(match?.[3] ?? 1);
  if (!match || year < 1980 || year > 2107) return { time: DOS_TIME, date: DOS_DATE };
  return { time: 0, date: ((year - 1980) << 9) | (month << 5) | date };
}

/**
 * The records of `entries`, the first at `offset` bytes into the archive: each file deflated where
 * that makes it smaller, stored otherwise. Throws when a size or an offset would need ZIP64.
 */
export function zipPart(entries: readonly ZipEntry[], offset: number, stamp: { time: number; date: number } = { time: DOS_TIME, date: DOS_DATE }): ZipPart {
  const encoder = new TextEncoder();
  const records: Buffer[] = [];
  const centrals: Buffer[] = [];
  let at = offset;
  for (const entry of entries) {
    const name = Buffer.from(encoder.encode(entry.path));
    const crc = crc32(entry.bytes);
    const deflated = entry.bytes.byteLength > 0 ? zlib.deflateRawSync(entry.bytes, { level: 6 }) : null;
    const method = deflated && deflated.byteLength < entry.bytes.byteLength ? DEFLATED : STORED;
    const data = method === DEFLATED ? deflated! : Buffer.from(entry.bytes.buffer, entry.bytes.byteOffset, entry.bytes.byteLength);
    if (entry.bytes.byteLength >= ZIP32_MAX || at + 30 + name.length + data.length >= ZIP32_MAX) throw new Error('the archive would need ZIP64, which this writer does not make');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(UTF8_NAMES, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(stamp.time, 10);
    local.writeUInt16LE(stamp.date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(entry.bytes.byteLength, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    records.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(MADE_ON_UNIX, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(UTF8_NAMES, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(stamp.time, 12);
    central.writeUInt16LE(stamp.date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(entry.bytes.byteLength, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    // A regular file, 644, or 755 for one that may be run.
    central.writeUInt32LE(((entry.executable ? 0o100755 : 0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(at, 42);
    centrals.push(central, name);
    at += local.length + name.length + data.length;
  }
  return { records: new Uint8Array(Buffer.concat(records)), central: new Uint8Array(Buffer.concat(centrals)), count: entries.length };
}

/** The end of an archive whose `count` files' central records, `centralBytes` long, begin at `centralOffset`. */
export function zipEnd(count: number, centralBytes: number, centralOffset: number): Uint8Array {
  if (count > 0xffff || centralOffset + centralBytes >= ZIP32_MAX) throw new Error('the archive would need ZIP64, which this writer does not make');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(centralBytes, 12);
  end.writeUInt32LE(centralOffset, 16);
  end.writeUInt16LE(0, 20);
  return new Uint8Array(end);
}

/** The files of an archive without ZIP64, stored or deflated, by its central directory, with each one's mode; throws on anything else. */
export function readZip(archive: Uint8Array): (ZipFile & { mode: number })[] {
  const buf = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength);
  const endAt = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (endAt < 0) throw new Error('not a zip archive');
  const count = buf.readUInt16LE(endAt + 10);
  let at = buf.readUInt32LE(endAt + 16);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const out: (ZipFile & { mode: number })[] = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('a broken central directory');
    const method = buf.readUInt16LE(at + 10);
    const crc = buf.readUInt32LE(at + 16);
    const compressed = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLength = buf.readUInt16LE(at + 28);
    const extra = buf.readUInt16LE(at + 30);
    const comment = buf.readUInt16LE(at + 32);
    const mode = buf.readUInt32LE(at + 38) >>> 16;
    const local = buf.readUInt32LE(at + 42);
    const path = decoder.decode(buf.subarray(at + 46, at + 46 + nameLength));
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error('a broken local header');
    const dataAt = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(dataAt, dataAt + compressed);
    const bytes = method === STORED ? new Uint8Array(data) : method === DEFLATED ? new Uint8Array(zlib.inflateRawSync(data)) : null;
    if (!bytes) throw new Error(`${path}: method ${method} is neither stored nor deflated`);
    if (bytes.byteLength !== size) throw new Error(`${path}: its size does not match`);
    if (crc32(bytes) !== crc) throw new Error(`${path}: its CRC does not match`);
    out.push({ path, bytes, mode });
    at += 46 + nameLength + extra + comment;
  }
  return out;
}
