// Server-sent events: the page's, the public pages' and links' streams, and those on which a workspace, a
// connector and the provisioner wait for what the hub asks of them. LiveStreams is the one way to answer a
// request with a stream. Every connection is cleaned up when the client goes away, or when the hub shuts
// down.
//
// Who carries the bytes to the reader depends on how the request came (caller.ts). Behind the web front
// the front does: it has the connection, what waits for it and its signs of life, and the hub says each
// thing once, however many streams it goes to. A request on a connection of the hub's own (development,
// the provisioner's socket, the tests) is carried here.
//
// What waits to be sent is bounded either way. Here, the HTTP server takes the next event of a stream only
// when the connection has sent the one before; until then events wait in the stream's queue. A stream whose
// queue would grow past STREAM_BACKLOG_BYTES has fallen behind: its connection is cut, and the stream with
// it, which drops what waited, so nothing of it stays in the hub's memory. The page connects again by itself
// and loads the current state, as it does after a restart of the hub. The front does the same
// (crates/front/src/streams.rs).
//
// An event that goes to many streams at once (the same object from one publish) is encoded once,
// and every stream queues the same bytes. Events that the bus hands on together (events.ts) are
// queued as one piece, the same bytes as one after the other.

import type { Context } from 'hono';
import { connectionOf, throughFront } from './caller.ts';
import { MAX_DATA_BYTES } from './http.ts';

const KEEPALIVE_MS = 25_000;

/**
 * At most this much waits to be sent on one stream: two of the largest data changes (1 MB each) and
 * room for the small events around them. A slow reader that keeps up in the end (a phone on a bad
 * network) is never near it in normal use; a reader that stopped reaches it after a few large
 * changes.
 */
const STREAM_BACKLOG_BYTES = 2 * MAX_DATA_BYTES + 64 * 1024;

export interface SseEvent {
  event: string;
  data: unknown;
}

/** How a stream that the hub ends tells its client to come back. */
interface CloseOptions {
  /**
   * The client should wait this long before it connects again (an SSE `retry` field): one whose
   * user opened too many streams, or one of all that end at shutdown (endStreams).
   */
  retryMs?: number;
}

/** One open stream, for whoever has something to say on it. After its end each of these does nothing. */
export interface LiveStream {
  send(event: SseEvent): void;
  /** Several events at once, in their order. */
  sendMany(events: SseEvent[]): void;
  /** Ends the stream from the hub's side. */
  close(options?: CloseOptions): void;
}

/** What a page waits before it connects again: at least this, and on a server with few pages all of them exactly this. */
const COME_BACK_MS = 2000;
/**
 * How far apart many pages come back, on average. One that does sends about 25 requests (13, and one
 * for each tile's data), and the hub was measured to answer some 950 a second without its main loop
 * falling behind (eval/LOAD.md).
 */
const COME_BACK_EACH_MS = 25;
/** However many they are, the last one is back after this long when the hub ends them all. */
const COME_BACK_LATEST_MS = 2 * 60_000;
/**
 * And after this long when a stream breaks. Then nobody knows whether the hub died with all its
 * streams or one phone changed its network, and that one should not wait for the others.
 */
const COME_BACK_BROKEN_MS = 10_000;

/**
 * How long one of `open` pages waits before it connects again, so that they do not all come in the
 * same second: its own random time, over a span that grows with their number up to `latestMs`.
 */
export function comeBackMs(open: number, latestMs: number): number {
  return COME_BACK_MS + Math.random() * Math.max(0, Math.min(open * COME_BACK_EACH_MS, latestMs) - COME_BACK_MS);
}

interface StreamOptions {
  /** Begins what the stream is for; called once, while the request is answered. Returns its clean-up. */
  subscribe(stream: LiveStream): () => void;
  /** Called every 25 seconds while the stream is open. */
  onKeepalive?: () => void;
}

/** What brings a stream's bytes to its reader. */
interface Carrier {
  write(bytes: Uint8Array): void;
  /** Ends the answer whole, after what was written. */
  end(): void;
}

const SSE_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-store',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
};

const encoder = new TextEncoder();
const KEEPALIVE = encoder.encode(': keepalive\n\n');
/** The bytes of an event, and of events handed on together, made once however many streams send them. */
const encoded = new WeakMap<SseEvent | SseEvent[], Uint8Array>();

function encode(event: SseEvent): Uint8Array {
  let bytes = encoded.get(event);
  if (!bytes) {
    bytes = encoder.encode(`event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`);
    encoded.set(event, bytes);
  }
  return bytes;
}

/** The bytes of several events one after the other. */
function encodeMany(events: SseEvent[]): Uint8Array {
  let bytes = encoded.get(events);
  if (!bytes) {
    const parts = events.map(encode);
    bytes = new Uint8Array(parts.reduce((n, part) => n + part.byteLength, 0));
    let at = 0;
    for (const part of parts) {
      bytes.set(part, at);
      at += part.byteLength;
    }
    encoded.set(events, bytes);
  }
  return bytes;
}

/** The hub's open streams. */
export class LiveStreams {
  /** How to close each. */
  readonly #open = new Set<LiveStream['close']>();

  get size(): number {
    return this.#open.size;
  }

  /**
   * Answers a request with a stream. HEAD gets the headers and no subscription: Hono runs the GET handler
   * for HEAD and drops the body without reading or cancelling it, so a stream opened there would never be
   * cleaned up, would count against the stream limits and would keep a workspace "online" for good.
   */
  answer(c: Context, options: StreamOptions): Response {
    if (c.req.method === 'HEAD') return new Response(null, { headers: SSE_HEADERS });
    const front = throughFront(c);
    if (!front) return this.#carryHere(c, options);
    const { headers, ...carrier } = front.streams.open(() => ended());
    const ended = this.#begin(options, carrier);
    // The caller left before the hub came to answer: nobody would ever read this one.
    if (c.req.raw.signal.aborted) {
      ended();
      carrier.end();
    }
    return new Response(null, { headers: { ...SSE_HEADERS, ...headers } });
  }

  /**
   * Ends every open stream, for the hub's shutdown; each client is told its own time to come back.
   * Resolves once that is written, and only then may the connections be cut: when an answer breaks off
   * in the middle, a proxy in front of the hub may keep its own side open, and the page never knows.
   */
  async endAll(): Promise<void> {
    const count = this.#open.size;
    for (const close of [...this.#open]) close({ retryMs: comeBackMs(count, COME_BACK_LATEST_MS) });
    // The server writes what a stream queued last, and its end, within this turn of the main loop.
    await new Promise((resolve) => setImmediate(resolve));
  }

  /** Runs a stream over `carrier`. The function it returns ends the stream when its reader is gone. */
  #begin({ subscribe, onKeepalive }: StreamOptions, carrier: Carrier): () => void {
    let closed = false;
    let unsubscribe: (() => void) | null = null;
    let alive: NodeJS.Timeout | undefined;
    const write = (bytes: Uint8Array): void => {
      if (!closed) carrier.write(bytes);
    };
    const over = (): void => {
      closed = true;
      clearInterval(alive);
      this.#open.delete(close);
      // The stream's own clean-up runs whatever the subscriber's does.
      try {
        unsubscribe?.();
      } catch {
        // Logged by nobody: the subscriber's clean-up is its own to make safe.
      }
    };
    const close: LiveStream['close'] = (how = {}) => {
      if (closed) return;
      if (how.retryMs !== undefined) write(encoder.encode(`retry: ${Math.round(how.retryMs)}\n\n`));
      // With its last word it fell behind.
      if (closed) return;
      over();
      carrier.end();
    };
    const gone = (): void => {
      if (!closed) over();
    };
    this.#open.add(close);
    // Tell the client how soon to reconnect should the stream break, and flush the headers right away.
    write(encoder.encode(`retry: ${Math.round(comeBackMs(this.#open.size, COME_BACK_BROKEN_MS))}\n: connected\n\n`));
    const left = subscribe({ send: (event) => write(encode(event)), sendMany: (events) => write(encodeMany(events)), close });
    unsubscribe = left;
    // Closed by its own subscriber, before there was anything to clean up.
    if (closed) left();
    else if (onKeepalive) {
      alive = setInterval(() => {
        // It runs in a timer, where a throw would end the process; what it records is worth less than
        // the process.
        try {
          onKeepalive();
        } catch {
          // Its account went meanwhile; the stream ends at its next check.
        }
      }, KEEPALIVE_MS);
    }
    return gone;
  }

  /** Carries a stream on the hub's own connection. */
  #carryHere(c: Context, options: StreamOptions): Response {
    const { signal } = c.req.raw;
    let gone = (): void => {};
    let keepalive: NodeJS.Timeout | undefined;
    let open = true;
    /** Nothing is written any more, whoever ended it. */
    const stop = (): void => {
      open = false;
      clearInterval(keepalive);
      signal.removeEventListener('abort', leave);
    };
    const leave = (): void => {
      stop();
      gone();
    };
    const start = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
      const write = (bytes: Uint8Array): void => {
        if (!open) return;
        // desiredSize is the room left in the queue; an event that goes straight to a waiting
        // reader takes none.
        if (bytes.byteLength <= (controller.desiredSize ?? 0)) return controller.enqueue(bytes);
        leave();
        // The connection goes, with the event it was sending; the server then cancels the stream, which
        // drops what waited. Without a connection (a test's request), the stream ends in an error, which
        // drops it too.
        if (!connectionOf(c)()) controller.error(new Error('the reader fell behind'));
      };
      const end = (): void => {
        stop();
        controller.close();
      };
      gone = this.#begin(options, { write, end });
      if (!open) return gone();
      keepalive = setInterval(() => write(KEEPALIVE), KEEPALIVE_MS);
      signal.addEventListener('abort', leave);
      if (signal.aborted) leave();
    };
    const body = new ReadableStream<Uint8Array>({ start, cancel: leave }, { highWaterMark: STREAM_BACKLOG_BYTES, size: (chunk) => chunk.byteLength });
    return new Response(body, { headers: SSE_HEADERS });
  }
}
