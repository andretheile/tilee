// Server-sent events for `GET /api/events`, the page and public link streams and the runner's
// `GET /api/workspace/triggers`. Every connection is cleaned up when the client goes away, when the
// stream is cancelled, or when the hub shuts down.
//
// What waits to be sent is bounded. The HTTP server takes the next
// event of a stream only when the connection has sent the one before; until then events wait in the
// stream's queue. A stream whose queue would grow past STREAM_BACKLOG_BYTES has fallen behind: its
// connection is cut, and the stream with it, which drops what waited, so nothing of it stays in the
// hub's memory. The page connects again by itself and loads the current state, as it does
// after a restart of the hub.
//
// An event that goes to many streams at once (the same object from one publish) is encoded once,
// and every stream queues the same bytes. Events that the bus hands on together (events.ts) are
// queued as one piece, the same bytes as one after the other.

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

/** The hub's open connections: how to close each. sseResponse adds and removes them. */
export type OpenStreams = Set<(options?: CloseOptions) => void>;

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

/**
 * Ends every open stream, for the hub's shutdown; each client is told its own time to come back.
 * Resolves once that is written, and only then may the connections be cut: when an answer breaks off
 * in the middle, a proxy in front of the hub may keep its own side open, and the page never knows.
 */
export async function endStreams(open: OpenStreams): Promise<void> {
  const count = open.size;
  for (const close of [...open]) close({ retryMs: comeBackMs(count, COME_BACK_LATEST_MS) });
  // The server writes what a stream queued last, and its end, within this turn of the main loop.
  await new Promise((resolve) => setImmediate(resolve));
}

interface SseOptions {
  /** Aborts when the client disconnects. */
  signal: AbortSignal;
  /**
   * Registers a sender and returns its unsubscribe function. `close` ends the stream from the
   * server side; `sendMany` sends several events at once, in their order.
   */
  subscribe(send: (event: SseEvent) => void, close: (options?: CloseOptions) => void, sendMany: (events: SseEvent[]) => void): () => void;
  /** Where the connection is kept while it is open, so that shutdown can close it. */
  open: OpenStreams;
  keepaliveMs?: number;
  /** Called with every keepalive comment. */
  onKeepalive?: () => void;
  /**
   * Cuts the connection under the stream, for one that fell behind (connectionOf); false when there
   * is no connection to cut. Without it, a reader that stopped would keep the last event in the
   * connection's buffer for good.
   */
  cut?: () => boolean;
  /** What may wait before the stream counts as fallen behind (tests shorten it). */
  backlogBytes?: number;
}

const SSE_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-store',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
};

const encoder = new TextEncoder();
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

/**
 * How to cut the connection of a request served by @hono/node-server (its `outgoing` response), for
 * `cut`. Nothing for a request made in a test without a connection.
 */
export function connectionOf(c: { env: unknown }): () => boolean {
  return () => {
    const outgoing = (c.env as { outgoing?: { destroy(): void } } | undefined)?.outgoing;
    outgoing?.destroy();
    return outgoing !== undefined;
  };
}

/**
 * The answer to HEAD on a stream: the headers, and no subscription. Hono runs the GET handler for
 * HEAD and drops the body without reading or cancelling it, so a stream opened there would never be
 * cleaned up, and would count against the stream limits for good. Every stream handler checks
 * `c.req.method === 'HEAD'` first and answers with this.
 */
export function sseHead(): Response {
  return new Response(null, { headers: SSE_HEADERS });
}

export function sseResponse(options: SseOptions): Response {
  const backlog = options.backlogBytes ?? STREAM_BACKLOG_BYTES;
  let close: (how?: CloseOptions & { behind?: boolean }) => void = () => {};

  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        let closed = false;
        const write = (bytes: Uint8Array): void => {
          if (closed) return;
          // desiredSize is the room left in the queue; an event that goes straight to a waiting
          // reader takes none.
          if (bytes.byteLength > (controller.desiredSize ?? 0)) {
            close({ behind: true });
            return;
          }
          try {
            controller.enqueue(bytes);
          } catch {
            close();
          }
        };
        const unsubscribe = options.subscribe(
          (event) => write(encode(event)),
          (how) => close(how),
          (events) => write(encodeMany(events)),
        );
        const keepalive = setInterval(() => {
          write(encoder.encode(': keepalive\n\n'));
          // It runs in a timer, where a throw
          // would end the process; what it records is worth less than the process.
          try {
            options.onKeepalive?.();
          } catch {
            // Its account went meanwhile; the stream ends at its next check.
          }
        }, options.keepaliveMs ?? KEEPALIVE_MS);
        const onAbort = (): void => close();

        close = (how = {}) => {
          if (closed) return;
          if (how.retryMs !== undefined && !how.behind) write(encoder.encode(`retry: ${Math.round(how.retryMs)}\n\n`));
          closed = true;
          // The stream's own clean-up runs whatever the subscriber's does (a throw from it would leave
          // the keepalive running, which would throw again every 25 seconds, from a timer).
          try {
            unsubscribe();
          } catch {
            // Logged by nobody: the subscriber's clean-up is its own to make safe.
          }
          clearInterval(keepalive);
          options.signal.removeEventListener('abort', onAbort);
          options.open.delete(close);
          try {
            if (how.behind) {
              // The connection goes, with the event it was sending; the server then cancels the
              // stream, which drops what waited. Without a connection (a test's request), the
              // stream ends in an error, which drops it too.
              if (!options.cut?.()) controller.error(new Error('the reader fell behind'));
            } else {
              controller.close();
            }
          } catch {
            // Already closed or errored.
          }
        };

        options.open.add(close);
        if (options.signal.aborted) close();
        else options.signal.addEventListener('abort', onAbort);
        // Tell the client how soon to reconnect should the stream break, and flush the headers right away.
        write(encoder.encode(`retry: ${Math.round(comeBackMs(options.open.size, COME_BACK_BROKEN_MS))}\n: connected\n\n`));
      },
      cancel() {
        close();
      },
    },
    { highWaterMark: backlog, size: (chunk) => chunk.byteLength },
  );

  return new Response(body, { headers: SSE_HEADERS });
}
