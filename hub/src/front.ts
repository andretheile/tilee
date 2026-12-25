// The web front, a program in Rust (crates/front) that answers on the hub's two ports: the hub's side.
//
// The hub starts it with a private folder of three sockets the hub listens on: `page.sock` and
// `tiles.sock` take the requests the front passes on, and `link.sock` is where the two tell each other
// the rest (crates/front/src/link.rs has the frames). Requests reach the hub's apps as ever, with what
// the front knows of the caller beside them (caller.ts). A live connection is only named in the hub's
// answer; the front holds it, and the hub says on the link what goes to which of them. What one turn of
// the hub's loop sends to many streams goes out as one frame.
//
// The front ends with the link, so none is left over from a hub that died. Should the front end by itself,
// every stream ends with it, as when connections break, and the hub starts it again.

import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import type http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { getRequestListener } from '@hono/node-server';
import type { CarriedStream, StreamCarrier, ThroughFront } from './caller.ts';

/** From the hub to the front. */
const LISTEN = 1;
const OPEN = 2;
const SEND = 3;
const END = 4;
const STOP = 5;
const FORGET = 6;
/** From the front to the hub. */
const LISTENING = 1;
const REFUSED = 2;
const GONE = 3;

/** The front's headers (crates/front/src/pass.rs). */
const PEER_HEADER = 'tilee-peer';
const STREAM_HEADER = 'tilee-stream';

/** How long the front has to start, and to end when the hub stops. */
const START_MS = 10_000;
const STOP_MS = 2000;
/** How long the hub waits before it starts a front that ended by itself again: twice as long each time, up to the longest. */
const AGAIN_MS = 100;
const AGAIN_LONGEST_MS = 5000;
/** A front that ran this long starts with the shortest wait again. */
const STEADY_MS = 60_000;
/** The front takes what it is sent at once; one with this much waiting hangs, and is replaced. */
const LINK_BACKLOG_BYTES = 256 * 1024 * 1024;

/** The files of the page's build, which the front answers by itself (crates/front/src/files.rs). */
export interface ShellFiles {
  folder: string;
  /** The Host headers they are answered on. */
  hosts: string[];
  /** What every answer carries. */
  headers: [name: string, value: string][];
}

interface FrontOptions {
  /** The program's file. */
  program: string;
  host: string;
  /** The port of the page and the API, and that of the tiles' documents. */
  page: number;
  tiles: number;
  /** How long a request's headers may take. */
  headersMs: number;
  shell: ShellFiles | null;
  log: (line: string) => void;
}

/** One of the hub's two apps. */
interface App {
  fetch(request: Request, env: object): Response | Promise<Response>;
}

/** One front that runs. */
interface Running {
  child: ChildProcess;
  link: net.Socket;
}

export class Front {
  readonly #options: FrontOptions;
  readonly #folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tilee-front-'));
  readonly #linkServer = net.createServer();
  readonly #streams: StreamCarrier = { open: (gone) => this.#openStream(gone) };
  /** What to do when a stream's reader is gone, for each open one. */
  readonly #open = new Map<number, () => void>();
  #lastStream = 0;
  /** What this turn of the loop sends, in order: the same bytes to several streams one after the other are one entry. */
  #turn: { frame: Buffer[]; bytes?: Uint8Array; ids: number[] }[] = [];
  #running: Running | null = null;
  #again: NodeJS.Timeout | null = null;
  #wait = AGAIN_MS;
  #closed = false;

  constructor(options: FrontOptions) {
    this.#options = options;
  }

  /** An app as the listener of one of the hub's two servers, with what the front says of each request it passed on. */
  listener(app: App): ReturnType<typeof getRequestListener> {
    return getRequestListener((request, env) => {
      const peer = (env as { incoming: http.IncomingMessage }).incoming.headers[PEER_HEADER];
      const front: ThroughFront = { peer: typeof peer === 'string' ? peer : '', streams: this.#streams };
      return app.fetch(request, { ...env, front });
    });
  }

  /** Listens for the front with the hub's two servers and starts it; resolves once it answers on both ports. */
  async start(page: http.Server, tiles: http.Server): Promise<void> {
    // The front closes what it no longer needs; were it the hub, a request could meet a closing connection.
    for (const server of [page, tiles]) server.keepAliveTimeout = 0;
    await Promise.all(([[page, 'page.sock'], [tiles, 'tiles.sock'], [this.#linkServer, 'link.sock']] as const).map(([server, name]) => listenAt(server, path.join(this.#folder, name))));
    await this.#run();
  }

  /** Ends the front, after the requests that are under way or a moment. The hub's streams have ended before. */
  async close(): Promise<void> {
    this.#closed = true;
    if (this.#again) clearTimeout(this.#again);
    const running = this.#running;
    if (running) {
      const ended = exited(running.child);
      this.#queue([frame(STOP)]);
      this.#flush();
      const late = setTimeout(() => running.child.kill('SIGKILL'), STOP_MS);
      await ended;
      clearTimeout(late);
    }
    await new Promise<void>((resolve) => this.#linkServer.close(() => resolve()));
    fs.rmSync(this.#folder, { recursive: true, force: true });
  }

  /** A deleted account's documents, which the front keeps compressed, go. */
  forget(account: string): void {
    this.#queue([frame(FORGET, Buffer.from(account))]);
  }

  #openStream(gone: () => void): CarriedStream {
    const id = ++this.#lastStream;
    this.#open.set(id, gone);
    this.#queue([frame(OPEN, number(id))]);
    return {
      headers: { [STREAM_HEADER]: String(id) },
      write: (bytes) => {
        const last = this.#turn.at(-1);
        if (last?.bytes === bytes) last.ids.push(id);
        else this.#queue([], bytes, id);
      },
      end: () => {
        if (this.#open.delete(id)) this.#queue([frame(END, number(id))]);
      },
    };
  }

  #queue(buffers: Buffer[], bytes?: Uint8Array, id?: number): void {
    if (this.#turn.length === 0) queueMicrotask(() => this.#flush());
    this.#turn.push({ frame: buffers, bytes, ids: id === undefined ? [] : [id] });
  }

  /** Writes what this turn queued. */
  #flush(): void {
    const turn = this.#turn;
    this.#turn = [];
    const link = this.#running?.link;
    if (!link || turn.length === 0) return;
    link.cork();
    for (const { frame: whole, bytes, ids } of turn) {
      for (const buffer of whole) link.write(buffer);
      if (!bytes) continue;
      link.write(sendHead(ids, bytes.byteLength));
      link.write(bytes);
    }
    link.uncork();
    if (link.writableLength > LINK_BACKLOG_BYTES) {
      this.#options.log('front.hangs: it takes nothing any more and is replaced');
      this.#running?.child.kill('SIGKILL');
    }
  }

  /** Starts the program and waits until it answers on both ports. */
  async #run(): Promise<void> {
    const { program, host, page, tiles, headersMs, shell, log } = this.#options;
    const began = Date.now();
    const connected = new Promise<net.Socket>((resolve) => this.#linkServer.once('connection', resolve));
    // Nothing of the hub's settings is the program's business.
    const child = spawn(program, [this.#folder], { env: {}, stdio: ['ignore', 'inherit', 'inherit'] });
    const ended = exited(child);
    let said: Promise<unknown> | undefined;
    const start = async (): Promise<void> => {
      const link = await connected;
      link.on('error', () => {});
      said = new Promise((resolve) => link.once('close', resolve));
      link.write(frame(LISTEN, Buffer.from(JSON.stringify({ host, page, tiles, headersMs, shell }))));
      const answered = new Promise<void>((resolve, reject) => {
        readFrames(link, (kind, body) => {
          if (kind === GONE) this.#gone(body.readUInt32BE(0));
          else if (kind === LISTENING) resolve();
          else if (kind === REFUSED) {
            const { code, message } = JSON.parse(body.toString()) as { code: string; message: string };
            reject(Object.assign(new Error(`the web front cannot listen: ${message}`), code ? { code } : {}));
          }
        });
      });
      await answered;
      this.#running = { child, link };
    };
    let late: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        start(),
        ended.then(async (why) => {
          // Its answer that it cannot listen may still be on its way when it has ended.
          await said;
          throw new Error(`the web front ${program} did not start: ${why} ("pnpm native" builds it)`);
        }),
        new Promise((_, reject) => (late = setTimeout(() => reject(new Error(`the web front ${program} did not start in ${START_MS / 1000} seconds`)), START_MS))),
      ]);
    } catch (error) {
      child.kill('SIGKILL');
      throw error;
    } finally {
      clearTimeout(late);
    }
    void ended.then((why) => {
      this.#running?.link.destroy();
      this.#running = null;
      if (this.#closed) return;
      if (Date.now() - began >= STEADY_MS) this.#wait = AGAIN_MS;
      log(`front.ended: ${why}; it starts again`);
      for (const id of [...this.#open.keys()]) this.#gone(id);
      this.#startAgain();
    });
  }

  #startAgain(): void {
    this.#again = setTimeout(() => {
      this.#run().catch((error: Error) => {
        if (this.#closed) return;
        this.#options.log(`front.failed: ${error.message}`);
        this.#startAgain();
      });
    }, this.#wait);
    this.#wait = Math.min(this.#wait * 2, AGAIN_LONGEST_MS);
  }

  #gone(id: number): void {
    const gone = this.#open.get(id);
    this.#open.delete(id);
    gone?.();
  }
}

/** Resolves with why the program ended, also when it could not be started. */
function exited(child: ChildProcess): Promise<string> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve('it had ended');
    child.once('error', (error) => resolve(error.message));
    child.once('exit', (code, signal) => resolve(signal ? `ended by ${signal}` : `exit code ${code}`));
  });
}

function listenAt(server: net.Server, file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(file, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

function number(value: number): Buffer {
  const bytes = Buffer.allocUnsafe(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

function frame(kind: number, body: Buffer = Buffer.alloc(0)): Buffer {
  return Buffer.concat([number(1 + body.byteLength), Buffer.from([kind]), body]);
}

/** What comes before the bytes in a frame that sends them to `ids`. */
function sendHead(ids: readonly number[], length: number): Buffer {
  const head = Buffer.allocUnsafe(9 + 4 * ids.length);
  head.writeUInt32BE(5 + 4 * ids.length + length, 0);
  head[4] = SEND;
  head.writeUInt32BE(ids.length, 5);
  ids.forEach((id, i) => head.writeUInt32BE(id, 9 + 4 * i));
  return head;
}

/** Hands on each whole frame that arrives on `link`. */
function readFrames(link: net.Socket, take: (kind: number, body: Buffer) => void): void {
  let rest: Buffer = Buffer.alloc(0);
  link.on('data', (chunk: Buffer) => {
    rest = rest.byteLength ? Buffer.concat([rest, chunk]) : chunk;
    while (rest.byteLength >= 5 && rest.byteLength >= 4 + rest.readUInt32BE(0)) {
      const end = 4 + rest.readUInt32BE(0);
      take(rest[4]!, rest.subarray(5, end));
      rest = rest.subarray(end);
    }
  });
}
