// CBOR (RFC 8949) as far as a passkey needs it: whole numbers, texts, bytes, lists and maps, each length
// in its shortest form.

function head(kind: number, size: number): Buffer {
  if (size < 24) return Buffer.from([(kind << 5) | size]);
  if (size < 0x100) return Buffer.from([(kind << 5) | 24, size]);
  const long = size >= 0x10000;
  const bytes = Buffer.alloc(long ? 5 : 3);
  bytes[0] = (kind << 5) | (long ? 26 : 25);
  if (long) bytes.writeUInt32BE(size, 1);
  else bytes.writeUInt16BE(size, 1);
  return bytes;
}

export function cbor(value: unknown): Buffer {
  if (typeof value === 'number' && Number.isInteger(value)) return value < 0 ? head(1, -1 - value) : head(0, value);
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (value instanceof Uint8Array) return Buffer.concat([head(2, value.byteLength), value]);
  if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...value.map(cbor)]);
  if (value instanceof Map) return Buffer.concat([head(5, value.size), ...[...value].flatMap((pair) => pair.map(cbor))]);
  throw new Error(`no CBOR for ${typeof value}`);
}
