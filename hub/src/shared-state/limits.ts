// What both implementations of the shared state refuse alike, so that a caller
// that works in memory does not fail on the server: the sizes of keys and values, and ends.

/** A key, channel, kind or name: at most this many bytes (the prefix and the kind's word come on top). */
const KEY_MAX_BYTES = 512;
/** A value or message. */
const VALUE_MAX_BYTES = 16 * 1024 * 1024;
/** The longest end of anything kept (every key has an end). */
const TTL_MAX_MS = 30 * 24 * 3600 * 1000;

export function checkKey(key: string): string {
  if (typeof key !== 'string' || key.length === 0) throw new TypeError('a key, channel, kind or name is a string that is not empty');
  if (key.length > KEY_MAX_BYTES || Buffer.byteLength(key) > KEY_MAX_BYTES) throw new RangeError(`a key, channel, kind or name has at most ${KEY_MAX_BYTES} bytes`);
  return key;
}

export function checkValue(value: string): string {
  if (typeof value !== 'string') throw new TypeError('a value is a string');
  if (value.length > VALUE_MAX_BYTES || Buffer.byteLength(value) > VALUE_MAX_BYTES) throw new RangeError(`a value has at most ${VALUE_MAX_BYTES} bytes`);
  return value;
}

export function checkTtl(ms: number): number {
  if (!Number.isInteger(ms) || ms < 1 || ms > TTL_MAX_MS) throw new RangeError(`an end is a whole number of ms from 1 to ${TTL_MAX_MS}; got ${ms}`);
  return ms;
}

export function checkWindow(window: { limit: number; windowMs: number }): void {
  if (!Number.isInteger(window.limit) || window.limit < 1 || window.limit > 100_000) throw new RangeError('a window holds 1 to 100000 times');
  checkTtl(window.windowMs);
}
