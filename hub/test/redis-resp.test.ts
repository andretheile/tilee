// The Redis protocol as the hub's own client reads and writes it (hub/src/redis/resp.ts): commands
// as the server reads them, every kind of answer, answers in pieces of any size, and what is not the
// protocol refused, with nothing more read after it.

import { describe, expect, it } from 'vitest';
import { encodeCommand, ProtocolError, ReplyError, ReplyReader, type Reply } from '../src/redis/resp.ts';

const MB = 1024 * 1024;

function readAll(bytes: Buffer, cut: number[] = [], maxBytes = MB): Reply[] {
  const reader = new ReplyReader(maxBytes);
  const out: Reply[] = [];
  let at = 0;
  for (const end of [...cut, bytes.length]) {
    out.push(...reader.push(bytes.subarray(at, end)));
    at = end;
  }
  return out;
}

describe('the Redis protocol of the hub’s client', () => {
  it('writes a command as an array of bulk strings, UTF-8 counted in bytes', () => {
    expect(encodeCommand(['SET', 'hub:k', 'Grüße', 'PX', 1000]).toString('utf8')).toBe('*5\r\n$3\r\nSET\r\n$5\r\nhub:k\r\n$7\r\nGrüße\r\n$2\r\nPX\r\n$4\r\n1000\r\n');
    expect(encodeCommand(['GET', '']).toString()).toBe('*2\r\n$3\r\nGET\r\n$0\r\n\r\n');
    // A value with CR, LF and the protocol's own signs in it is only bytes of its bulk string.
    expect(encodeCommand(['SET', 'k', '\r\n*1\r\n$4\r\nPING\r\n']).toString()).toBe('*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$16\r\n\r\n*1\r\n$4\r\nPING\r\n\r\n');
  });

  it('reads every kind of answer', () => {
    const stream = Buffer.from(
      '+OK\r\n-NOPERM User hub has no permissions\r\n:42\r\n:-7\r\n$5\r\nhello\r\n$0\r\n\r\n$-1\r\n*-1\r\n*0\r\n' +
        '*3\r\n$7\r\nmessage\r\n$6\r\nhub:ch\r\n$3\r\nä!\r\n*2\r\n*2\r\n:1\r\n:2\r\n$-1\r\n',
    );
    const replies = readAll(stream);
    expect(replies).toHaveLength(11);
    expect(replies[0]).toBe('OK');
    expect(replies[1]).toBeInstanceOf(ReplyError);
    expect((replies[1] as ReplyError).code).toBe('NOPERM');
    expect(replies.slice(2)).toEqual([42, -7, 'hello', '', null, null, [], ['message', 'hub:ch', 'ä!'], [[1, 2], null]]);
  });

  it('gives the same answers however the stream is cut, at every byte', () => {
    const stream = Buffer.from('*3\r\n$7\r\nmessage\r\n$6\r\nhub:ch\r\n$12\r\n{"a":"\r\nü"}\r\n+PONG\r\n:-12\r\n$-1\r\n-ERR x\r\n');
    const whole = readAll(stream);
    expect(whole).toHaveLength(5);
    for (let a = 1; a < stream.length; a++) {
      expect(readAll(stream, [a]), `cut at ${a}`).toEqual(whole);
      for (let b = a + 1; b < stream.length; b += 7) expect(readAll(stream, [a, b]), `cut at ${a} and ${b}`).toEqual(whole);
    }
    // One byte at a time.
    expect(readAll(stream, [...Array(stream.length - 1).keys()].map((i) => i + 1))).toEqual(whole);
  });

  it('takes a large bulk string arriving in many pieces without joining them again for every piece', () => {
    const value = 'x'.repeat(4 * MB);
    const stream = Buffer.concat([Buffer.from(`$${value.length}\r\n`), Buffer.from(value), Buffer.from('\r\n')]);
    const cut: number[] = [];
    for (let at = 1000; at < stream.length; at += 1000) cut.push(at);
    const started = performance.now();
    expect(readAll(stream, cut, 8 * MB)).toEqual([value]);
    // 4,000 pieces: joined once when the last arrives, not 4,000 times (which takes seconds).
    expect(performance.now() - started).toBeLessThan(1000);
  });

  const refused: [string, string][] = [
    ['an unknown type', '%1\r\n'],
    ['a CR without LF', '+OK\rX\n'],
    ['an LF without CR', '+OK\n'],
    ['an integer that is none', ':12a\r\n'],
    ['an integer beyond 2^53', ':9007199254740993\r\n'],
    ['a negative length', '$-2\r\n'],
    ['a bulk string without its CRLF', '$2\r\nabXY'],
    ['arrays nested more than 8 deep', '*1\r\n'.repeat(9) + ':1\r\n'],
  ];
  for (const [what, text] of refused) {
    it(`refuses ${what}, and reads nothing more after it`, () => {
      const reader = new ReplyReader(MB);
      expect(() => reader.push(Buffer.from(text))).toThrow(ProtocolError);
      expect(() => reader.push(Buffer.from('+OK\r\n'))).toThrow(ProtocolError);
    });
  }

  it('refuses an answer larger than its limit as soon as its length says so, and a line without end', () => {
    expect(() => new ReplyReader(1000).push(Buffer.from('$1001\r\n'))).toThrow(/more than 1000 bytes/);
    expect(() => new ReplyReader(1000).push(Buffer.from('*2\r\n$600\r\n' + 'x'.repeat(600) + '\r\n$600\r\n' + 'y'.repeat(500)))).toThrow(/more than 1000 bytes/);
    expect(() => new ReplyReader(MB).push(Buffer.from('+' + 'a'.repeat(70 * 1024)))).toThrow(/line of more than/);
    expect(() => new ReplyReader(MB).push(Buffer.from('*1000001\r\n'))).toThrow(/more than 1000000 elements/);
  });
});
