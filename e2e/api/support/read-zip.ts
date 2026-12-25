// Reads a zip archive back, checking each file's CRC-32.

import zlib from 'node:zlib';

const STORED = 0;
const DEFLATED = 8;

interface ZipFile {
  path: string;
  bytes: Uint8Array;
  mode: number;
}

/** The files of an archive without ZIP64, stored or deflated, by its central directory, with each one's mode; throws on anything else. */
export function readZip(archive: Uint8Array): ZipFile[] {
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
    if (zlib.crc32(bytes) !== crc) throw new Error(`${path}: its CRC does not match`);
    out.push({ path, bytes, mode });
    at += 46 + nameLength + extra + comment;
  }
  return out;
}
