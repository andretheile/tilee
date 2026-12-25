// Requests as they go over the wire, with the Host they name whatever port they go to, and event streams.

import http from 'node:http';
import { Readable } from 'node:stream';
import { waitFor } from './wait.ts';

/** What fetch takes as its second argument. */
type FetchInit = ConstructorParameters<typeof Request>[1];

/** An open event stream, as far as it has been heard: the last mark of the trial's that came on it. */
export interface Live {
  mark: number;
  over: boolean;
}

export interface Wire {
  port: number;
  /** Where an answer that is an event stream is noted, until it ends. */
  lives: Set<Live>;
}

/** Sends a request to a port of this machine, and gives the answer as fetch does; a redirect is an answer. */
export async function send({ port, lives }: Wire, url: string, init: FetchInit = {}): Promise<Response> {
  const streamed = init.body instanceof ReadableStream;
  const request = new Request(url, streamed ? ({ ...init, duplex: 'half' } as FetchInit) : init);
  const { host, origin } = new URL(request.url);
  const headers: Record<string, string> = { host, ...Object.fromEntries(request.headers) };
  // A body that is there is sent with its length, one that comes bit by bit in chunks.
  const whole = request.body && !streamed ? Buffer.from(await request.arrayBuffer()) : null;
  if (whole) headers['content-length'] ??= String(whole.byteLength);
  else if (request.body && !headers['content-length']) headers['transfer-encoding'] = 'chunked';
  return new Promise((resolve, reject) => {
    const sent = http.request({ host: '127.0.0.1', port, method: request.method, path: request.url.slice(origin.length), headers, agent: false }, (answer) => {
      const status = answer.statusCode ?? 0;
      const given = new Headers();
      for (let i = 0; i < answer.rawHeaders.length; i += 2) given.append(answer.rawHeaders[i]!, answer.rawHeaders[i + 1]!);
      const empty = request.method === 'HEAD' || status === 204 || status === 304;
      if (empty) answer.resume();
      const body = empty ? null : (Readable.toWeb(answer) as ReadableStream<Uint8Array>);
      const live = body && given.get('content-type')?.startsWith('text/event-stream') ? { mark: 0, over: false } : null;
      if (live) {
        lives.add(live);
        answer.on('close', () => {
          live.over = true;
          lives.delete(live);
        });
      }
      resolve(new Response(live ? body!.pipeThrough(withoutMarks(live)) : body, { status, statusText: answer.statusMessage, headers: given }));
    });
    sent.on('error', reject);
    request.signal.addEventListener('abort', () => sent.destroy());
    if (whole) sent.end(whole);
    else if (request.body) {
      // The server hears of a body before its first byte.
      sent.flushHeaders();
      const body = Readable.fromWeb(request.body as never).on('error', () => sent.destroy());
      // A sender lets go when the server takes no more of it.
      sent.on('close', () => body.destroy());
      body.pipe(sent);
    } else sent.end();
  });
}

const MARK = /^event: trial\ndata: (\d+)$/;

/** Takes the trial's marks out of an event stream, and notes them. */
function withoutMarks(live: Live): TransformStream<Uint8Array, Uint8Array> {
  let rest = Buffer.alloc(0);
  return new TransformStream(
    {
      transform(bytes, to) {
        rest = Buffer.concat([rest, bytes]);
        const kept: Buffer[] = [];
        for (let end = rest.indexOf('\n\n'); end >= 0; end = rest.indexOf('\n\n')) {
          const block = rest.subarray(0, end);
          const mark = block.byteLength < 64 && MARK.exec(block.toString('utf8'));
          if (mark) live.mark = Number(mark[1]);
          else kept.push(rest.subarray(0, end + 2));
          rest = rest.subarray(end + 2);
        }
        if (kept.length > 0) to.enqueue(new Uint8Array(Buffer.concat(kept)));
      },
      flush(to) {
        if (rest.byteLength > 0) to.enqueue(new Uint8Array(rest));
      },
    },
    undefined,
    // It reads on when nobody reads it, so that a mark is noted on a stream that a test left alone.
    { highWaterMark: 1024 },
  );
}

export interface Received {
  event: string;
  data: unknown;
}

export interface EventStream {
  events: Received[];
  /** After how many milliseconds a browser is to come back when the stream ends, each time the server said it. */
  comesBackAfter: number[];
  /** Resolves when the stream ends, from either side. */
  ended: Promise<void>;
  close(): void;
  waitFor(predicate: (e: Received) => boolean, timeoutMs?: number): Promise<Received>;
}

/** Reads the event stream of an answer in the background; `controller`'s signal is that of its request. */
export async function readEvents(res: Response, controller: AbortController): Promise<EventStream> {
  if (!res.ok || !/^text\/event-stream/.test(res.headers.get('content-type') ?? '')) {
    throw new Error(`not an event stream: ${res.status} ${await res.text()}`);
  }
  const events: Received[] = [];
  const comesBackAfter: number[] = [];
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  const ended = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += value;
        let index: number;
        while ((index = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          let event = 'message';
          let data = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event: ')) event = line.slice(7);
            else if (line.startsWith('data: ')) data += line.slice(6);
            else if (line.startsWith('retry: ')) comesBackAfter.push(Number(line.slice(7)));
          }
          if (data) events.push({ event, data: JSON.parse(data) });
        }
      }
    } catch {
      // Aborted.
    }
  })();
  return {
    events,
    comesBackAfter,
    ended,
    close: () => controller.abort(),
    waitFor: (predicate, timeoutMs = 4000) => waitFor(() => events.find(predicate), timeoutMs),
  };
}

/** A body of which the server has the first part, and gets the rest at `end`; or never, when its sender goes away. */
export function heldBody(whole: string | Uint8Array, first = 20): { body: ReadableStream<Uint8Array>; end(): void; cut(): void } {
  const bytes = Buffer.from(whole);
  let held!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (controller) => void (held = controller) });
  held.enqueue(bytes.subarray(0, first));
  return {
    body,
    end() {
      held.enqueue(bytes.subarray(first));
      held.close();
    },
    cut: () => held.error(new Error('the sender went away')),
  };
}
