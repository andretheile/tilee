// A page's event stream (GET /api/events) on a socket of its own, without fetch: light enough to
// hold thousands in one process. It sends the request with a session cookie and the address behind
// the trusted proxy, takes the answer apart (its chunks), and notes when a text it waits for first
// came. With `read: false` it never reads from its socket after the request is out: a page whose
// network or tab stalled, whose unread bytes pile up first in the machine's buffers and then in the hub.

import net from 'node:net';

export class RawStream {
  /**
   * @param {{ port: number, cookie: string, address: string, read?: boolean }} options
   */
  constructor({ port, cookie, address, read = true }) {
    this.port = port;
    this.cookie = cookie;
    this.address = address;
    this.read = read;
    this.socket = null;
    this.status = null;
    this.closed = false;
    this.ended = false;
    /** text → when it first came (performance.now()) */
    this.seen = new Map();
    this.waiting = new Set();
    this.head = '';
    this.body = '';
    this.chunkLeft = 0;
    this.pending = Buffer.alloc(0);
  }

  /** Opens it; resolves with the answer's status once its head arrived (or 0 for a socket that failed; for a stream that does not read, once the request is out). */
  open() {
    return new Promise((resolve) => {
      const socket = net.connect({ host: '127.0.0.1', port: this.port });
      this.socket = socket;
      let settled = false;
      const settle = (status) => {
        if (settled) return;
        settled = true;
        this.status = status;
        resolve(status);
      };
      socket.on('error', () => settle(0));
      socket.on('close', () => {
        this.ended = true;
        settle(0);
      });
      socket.on('connect', () => {
        socket.write(`GET /api/events HTTP/1.1\r\nHost: 127.0.0.1:${this.port}\r\nAccept: text/event-stream\r\nCookie: ${this.cookie}\r\nX-Forwarded-For: ${this.address}\r\nConnection: keep-alive\r\n\r\n`, () => {
          if (!this.read) {
            socket.pause();
            settle(null);
          }
        });
      });
      if (this.read) socket.on('data', (chunk) => this.#take(chunk, settle));
    });
  }

  /** Notes when `text` first comes. */
  watch(text) {
    this.waiting.add(text);
  }

  #take(chunk, settle) {
    if (this.status === null && !this.head.includes('\r\n\r\n')) {
      this.head += chunk.toString('latin1');
      const end = this.head.indexOf('\r\n\r\n');
      if (end < 0) return;
      settle(Number(this.head.slice(9, 12)));
      chunk = Buffer.from(this.head.slice(end + 4), 'latin1');
      this.head = this.head.slice(0, end + 4);
    }
    this.#dechunk(chunk);
  }

  /** The body of a chunked answer: sizes in hex on lines of their own, then that many bytes. */
  #dechunk(chunk) {
    let buffer = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    for (;;) {
      if (this.chunkLeft > 0) {
        const take = Math.min(this.chunkLeft, buffer.length);
        this.#text(buffer.subarray(0, take).toString('utf8'));
        this.chunkLeft -= take;
        buffer = buffer.subarray(take);
        if (this.chunkLeft > 0) break;
        // The line end after the chunk.
        this.chunkLeft = -2;
      }
      if (this.chunkLeft < 0) {
        const skip = Math.min(-this.chunkLeft, buffer.length);
        buffer = buffer.subarray(skip);
        this.chunkLeft += skip;
        if (this.chunkLeft < 0) break;
      }
      const line = buffer.indexOf('\r\n');
      if (line < 0) break;
      const size = parseInt(buffer.subarray(0, line).toString('latin1'), 16);
      buffer = buffer.subarray(line + 2);
      if (!Number.isFinite(size) || size === 0) break;
      this.chunkLeft = size;
    }
    this.pending = Buffer.from(buffer);
  }

  #text(text) {
    if (this.waiting.size === 0) return;
    // A watched text can be cut between two pieces: the end of the last piece is kept with the next.
    this.body = (this.body + text).slice(-64 * 1024);
    const now = performance.now();
    for (const wanted of this.waiting) {
      if (this.body.includes(wanted)) {
        this.seen.set(wanted, now);
        this.waiting.delete(wanted);
      }
    }
  }

  /**
   * A stream that does not read learns that the hub cut it only when it reads again: this reads what
   * waited and throws it away, and resolves after `ms` with whether the stream has ended.
   */
  async drain(ms = 2000) {
    this.socket?.resume();
    await new Promise((resolve) => setTimeout(resolve, ms));
    return this.ended;
  }

  close() {
    this.closed = true;
    this.socket?.destroy();
  }
}

/**
 * Whether a process of this Node may hold `count` open files and sockets: a child opens that many
 * and says how many it got. Node raises its soft limit to the hard one at its start, so this is what
 * the hub and the benchmark get.
 */
export async function canOpen(count) {
  const { execFileSync } = await import('node:child_process');
  const script = `const fs=require('fs');let n=0;try{for(;n<${count};n++)fs.openSync('/dev/null','r')}catch{}process.stdout.write(String(n))`;
  return Number(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }));
}
