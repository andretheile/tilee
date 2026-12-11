// A bounded server-sent events parser for the hub's job stream. The stream is data from another
// program: a line longer than the bound is thrown away up to its end, an event whose data grows
// beyond the bound is dropped whole, and nothing makes the buffer grow without limit. Comments (the
// hub's keep-alive every 25 seconds) are passed on as such, so that the reader knows the connection
// lives.

export interface SseEvent {
  event: string;
  data: string;
}

interface SseLimits {
  /** The longest line kept, in characters. A job is a few hundred. */
  maxLine: number;
  /** The most data one event may carry, in characters. */
  maxData: number;
}

const SSE_LIMITS: SseLimits = { maxLine: 8192, maxData: 4096 };

export type SseItem = { kind: 'event'; event: SseEvent } | { kind: 'comment' } | { kind: 'dropped'; reason: string };

export class SseParser {
  private buffer = '';
  /** True while the rest of an over-long line is skipped. */
  private skipping = false;
  private event = '';
  private data: string[] = [];
  private dataLength = 0;
  /** True when the event being read was spoiled (a line or its data too long) and is dropped at its end. */
  private spoiled: string | null = null;

  private readonly limits: SseLimits;

  constructor(limits: SseLimits = SSE_LIMITS) {
    this.limits = limits;
  }

  /** Feeds a chunk of text and returns what it completed. */
  push(chunk: string): SseItem[] {
    const out: SseItem[] = [];
    this.buffer += chunk;
    for (;;) {
      const match = /\r\n|\r|\n/.exec(this.buffer);
      if (!match) {
        if (this.buffer.length > this.limits.maxLine) {
          // No end of line in sight: whatever follows up to the next one is thrown away.
          if (!this.skipping) this.spoil('a line longer than the bound');
          this.skipping = true;
          this.buffer = '';
        }
        break;
      }
      // A lone \r at the very end may be the first half of \r\n: wait for more.
      if (match[0] === '\r' && match.index === this.buffer.length - 1) break;
      const line = this.buffer.slice(0, match.index);
      this.buffer = this.buffer.slice(match.index + match[0].length);
      if (this.skipping) {
        this.skipping = false;
        continue;
      }
      if (line.length > this.limits.maxLine) {
        this.spoil('a line longer than the bound');
        continue;
      }
      const item = this.line(line);
      if (item) out.push(item);
    }
    return out;
  }

  private spoil(reason: string): void {
    this.spoiled ??= reason;
  }

  private line(line: string): SseItem | null {
    if (line === '') {
      const spoiled = this.spoiled;
      const had = this.data.length > 0;
      const event: SseEvent = { event: this.event || 'message', data: this.data.join('\n') };
      this.event = '';
      this.data = [];
      this.dataLength = 0;
      this.spoiled = null;
      if (spoiled) return { kind: 'dropped', reason: spoiled };
      return had ? { kind: 'event', event } : null;
    }
    if (line.startsWith(':')) return { kind: 'comment' };
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') this.event = value;
    else if (field === 'data') {
      this.dataLength += value.length + 1;
      if (this.dataLength > this.limits.maxData) {
        this.spoil('an event with more data than the bound');
        this.data = [];
      } else if (!this.spoiled) this.data.push(value);
    }
    // id, retry and every other field: not used.
    return null;
  }
}
