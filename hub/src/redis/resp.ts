// The Redis protocol, version 2 (RESP2), as the hub's own client speaks it: a
// command is an array of bulk strings, and a reply is a simple string, an error, an integer, a bulk
// string, an array of these, or nothing. RESP3 is never asked for (the client sends no HELLO), so a
// reply of any other type is a fault of the stream and ends the connection.
//
// The reader takes the bytes as they come, in pieces of any size, and gives back every reply that is
// complete. It never takes more than `maxBytes` for one reply, nests arrays at most `MAX_DEPTH` deep,
// reads a line of at most `MAX_LINE` bytes, and refuses anything that is not the protocol: after a
// fault nothing more is read, and the connection that fed it is ended (the client never tries to
// find its place again in a stream it does not understand).

/** An error reply of the server (`-NOPERM …`): its code is the first word, its text the rest. */
export class ReplyError {
  readonly code: string;
  readonly text: string;
  constructor(line: string) {
    const space = line.indexOf(' ');
    this.code = space === -1 ? line : line.slice(0, space);
    this.text = line;
  }
}

export type Reply = string | number | null | ReplyError | Reply[];

/** The stream is not the protocol, or too large: the connection that carries it is ended. */
export class ProtocolError extends Error {}

const MAX_DEPTH = 8;
/** The longest line of a simple string, an error or a header. */
const MAX_LINE = 64 * 1024;
/** The most elements of one array. */
const MAX_ELEMENTS = 1_000_000;

export type Argument = string | number;

/** A command as the server reads it: `*<n>`, then `$<length>` and the bytes of each argument. */
export function encodeCommand(args: readonly Argument[]): Buffer {
  const parts = args.map((arg) => (typeof arg === 'number' ? String(arg) : arg));
  let size = 1 + String(parts.length).length + 2;
  const lengths = parts.map((part) => Buffer.byteLength(part, 'utf8'));
  for (const length of lengths) size += 1 + String(length).length + 2 + length + 2;
  const out = Buffer.allocUnsafe(size);
  let at = out.write(`*${parts.length}\r\n`, 0, 'latin1');
  for (let i = 0; i < parts.length; i++) {
    at += out.write(`$${lengths[i]}\r\n`, at, 'latin1');
    at += out.write(parts[i]!, at, 'utf8');
    at += out.write('\r\n', at, 'latin1');
  }
  return out;
}

/** What a parse found: a reply and where it ended, or how many bytes it needs at least. */
type Parsed = { value: Reply; end: number } | { need: number };

const CR = 13;
const LF = 10;

export class ReplyReader {
  readonly #maxBytes: number;
  /** Pieces not yet joined, and their length together. */
  #pieces: Buffer[] = [];
  #length = 0;
  /** The fewest bytes the next reply needs, as the last try found: no new try before they are there. */
  #need = 1;
  #failed: ProtocolError | null = null;

  constructor(maxBytes: number) {
    this.#maxBytes = maxBytes;
  }

  /** Takes the next piece of the stream; returns the replies it completed, in order. */
  push(chunk: Buffer): Reply[] {
    if (this.#failed) throw this.#failed;
    if (chunk.length === 0) return [];
    this.#pieces.push(chunk);
    this.#length += chunk.length;
    const out: Reply[] = [];
    while (this.#length >= this.#need) {
      const buffer = this.#pieces.length === 1 ? this.#pieces[0]! : Buffer.concat(this.#pieces, this.#length);
      this.#pieces = [buffer];
      let parsed: Parsed;
      try {
        parsed = this.#parse(buffer, 0, 0);
      } catch (error) {
        this.#failed = error instanceof ProtocolError ? error : new ProtocolError(String(error));
        throw this.#failed;
      }
      if ('need' in parsed) {
        if (parsed.need > this.#maxBytes) this.#fail(`a reply of more than ${this.#maxBytes} bytes`);
        this.#need = parsed.need;
        break;
      }
      out.push(parsed.value);
      const rest = buffer.subarray(parsed.end);
      this.#pieces = rest.length ? [rest] : [];
      this.#length = rest.length;
      this.#need = 1;
    }
    if (this.#length > this.#maxBytes) this.#fail(`a reply of more than ${this.#maxBytes} bytes`);
    return out;
  }

  /** Bytes taken that are not yet part of a whole reply. */
  get buffered(): number {
    return this.#length;
  }

  #fail(why: string): never {
    this.#failed = new ProtocolError(why);
    throw this.#failed;
  }

  /** The line from `at` to its CRLF, or the bytes it needs at least. */
  #line(buffer: Buffer, at: number): { text: string; end: number } | { need: number } {
    const limit = Math.min(buffer.length, at + MAX_LINE + 2);
    for (let i = at; i < limit; i++) {
      if (buffer[i] === CR) {
        if (i + 1 >= buffer.length) return { need: i + 2 };
        if (buffer[i + 1] !== LF) this.#fail('a CR without LF');
        return { text: buffer.toString('utf8', at, i), end: i + 2 };
      }
      if (buffer[i] === LF) this.#fail('an LF without CR');
    }
    if (limit - at > MAX_LINE + 1) this.#fail(`a line of more than ${MAX_LINE} bytes`);
    return { need: buffer.length + 1 };
  }

  #integer(text: string): number {
    if (!/^-?\d{1,16}$/.test(text)) this.#fail('not an integer');
    const n = Number(text);
    if (!Number.isSafeInteger(n)) this.#fail('an integer beyond 2^53');
    return n;
  }

  #parse(buffer: Buffer, at: number, depth: number): Parsed {
    if (at >= buffer.length) return { need: at + 1 };
    const type = buffer[at]!;
    const line = this.#line(buffer, at + 1);
    if ('need' in line) return line;
    switch (type) {
      case 0x2b: // +
        return { value: line.text, end: line.end };
      case 0x2d: // -
        return { value: new ReplyError(line.text), end: line.end };
      case 0x3a: // :
        return { value: this.#integer(line.text), end: line.end };
      case 0x24: {
        // $
        const length = this.#integer(line.text);
        if (length === -1) return { value: null, end: line.end };
        if (length < 0) this.#fail('a negative length');
        if (length > this.#maxBytes) this.#fail(`a bulk string of more than ${this.#maxBytes} bytes`);
        const end = line.end + length + 2;
        if (buffer.length < end) return { need: end };
        if (buffer[end - 2] !== CR || buffer[end - 1] !== LF) this.#fail('a bulk string without its CRLF');
        return { value: buffer.toString('utf8', line.end, end - 2), end };
      }
      case 0x2a: {
        // *
        const count = this.#integer(line.text);
        if (count === -1) return { value: null, end: line.end };
        if (count < 0) this.#fail('a negative count');
        if (count > MAX_ELEMENTS) this.#fail(`an array of more than ${MAX_ELEMENTS} elements`);
        if (depth + 1 > MAX_DEPTH) this.#fail(`arrays nested more than ${MAX_DEPTH} deep`);
        const items: Reply[] = [];
        let next = line.end;
        for (let i = 0; i < count; i++) {
          const item = this.#parse(buffer, next, depth + 1);
          if ('need' in item) return item;
          items.push(item.value);
          next = item.end;
        }
        return { value: items, end: next };
      }
      default:
        this.#fail(`a reply of type 0x${type.toString(16)}`);
    }
  }
}
