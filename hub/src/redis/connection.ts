// One connection to the Redis server, on Node's own `net`: it signs in as the
// hub's user with its password and then carries commands, each answered in the order it was sent.
//
// What keeps an answer from ever being taken for another's:
// - Commands are written at once, one after another (pipelining), and their answers are taken from
//   the front of one queue, in the order the server sends them.
// - A command whose answer does not come within the time limit ends the connection, and with it every
//   command still waiting, which fail as `unavailable`: the client never waits on a stream that may
//   carry a late answer, and never tries to find its place again in one it does not understand.
// - Anything that is not the protocol, or an answer nobody waits for, ends the connection too.
//
// A connection that only listens (the subscriber's) hands what the server pushes (`message`,
// `subscribe`, `unsubscribe`, `pong`) to `onPush`; its sign-in is answered through the queue as
// any command's.

import net from 'node:net';
import { encodeCommand, ProtocolError, ReplyError, ReplyReader, type Argument, type Reply } from './resp.ts';

/** The server could not be used: no connection, or one that ended or stopped answering. */
export class RedisUnavailable extends Error {
  /** Node's code (ECONNREFUSED, ETIMEDOUT, ENOTFOUND…) or this client's (closed, timeout, protocol, not-connected, closing). */
  readonly reason: string;
  /** The command was written before the connection ended: the server may have carried it out. */
  readonly written: boolean;
  constructor(reason: string, written: boolean) {
    super(`redis unavailable: ${reason}`);
    this.reason = reason;
    this.written = written;
  }
}

/** The server answered with an error (WRONGPASS, NOPERM, OOM, NOSCRIPT, WRONGTYPE, ERR…). */
export class RedisRefused extends Error {
  readonly code: string;
  /** The server's own words, which may name a key: for tests, never for a log. */
  readonly detail: string;
  constructor(reply: ReplyError) {
    super(`redis refused: ${reply.code}`);
    this.code = reply.code;
    this.detail = reply.text;
  }
}

interface ConnectionOptions {
  host: string;
  port: number;
  user: string;
  password: string;
  connectTimeoutMs: number;
  commandTimeoutMs: number;
  maxReplyBytes: number;
  /** Only for the subscriber's connection: what the server pushes. */
  onPush?: (reply: Reply[]) => void;
}

const PUSHED = new Set(['message', 'subscribe', 'unsubscribe', 'pong']);

interface Waiting {
  resolve: (reply: Reply) => void;
  reject: (error: Error) => void;
  /** On the monotonic clock (`performance.now`), so that a change of the wall clock times nothing out. */
  deadline: number;
}

export class RedisConnection {
  readonly #socket: net.Socket;
  readonly #reader: ReplyReader;
  readonly #options: ConnectionOptions;
  readonly #waiting: Waiting[] = [];
  #timer: NodeJS.Timeout | null = null;
  #corked = false;
  #ended: string | null = null;
  #onEnd: ((reason: string) => void) | null = null;

  private constructor(socket: net.Socket, options: ConnectionOptions) {
    this.#socket = socket;
    this.#options = options;
    this.#reader = new ReplyReader(options.maxReplyBytes);
    socket.on('data', (chunk: Buffer) => this.#data(chunk));
    socket.on('error', (error: NodeJS.ErrnoException) => this.end(error.code ?? 'error'));
    socket.on('end', () => this.end('closed'));
    socket.on('close', () => this.end('closed'));
  }

  /**
   * Connects and signs in (`AUTH <user> <password>`). Fails with `RedisUnavailable` when the server
   * cannot be reached in time, and with `RedisRefused` (WRONGPASS) when it refuses the sign-in.
   */
  static open(options: ConnectionOptions): Promise<RedisConnection> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const socket = net.connect({ host: options.host, port: options.port });
      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        reject(error);
      };
      const timer = setTimeout(() => fail(new RedisUnavailable('ETIMEDOUT', false)), options.connectTimeoutMs);
      socket.once('error', (error: NodeJS.ErrnoException) => fail(new RedisUnavailable(error.code ?? 'error', false)));
      socket.once('close', () => fail(new RedisUnavailable('closed', false)));
      socket.once('connect', () => {
        if (settled) return;
        clearTimeout(timer);
        socket.setNoDelay(true);
        socket.setKeepAlive(true, 10_000);
        const connection = new RedisConnection(socket, options);
        socket.removeAllListeners('connect');
        connection.command(['AUTH', options.user, options.password]).then(
          () => {
            if (settled) return;
            settled = true;
            resolve(connection);
          },
          (error: Error) => {
            connection.end('closing');
            fail(error);
          },
        );
      });
    });
  }

  /** Why it ended, or null while it is open. */
  get ended(): string | null {
    return this.#ended;
  }

  /** Called once, when the connection ends for whatever reason. */
  onEnd(listener: (reason: string) => void): void {
    if (this.#ended) listener(this.#ended);
    else this.#onEnd = listener;
  }

  /** Sends a command and gives its answer; an error answer rejects with `RedisRefused`. */
  command(args: readonly Argument[]): Promise<Reply> {
    if (this.#ended) return Promise.reject(new RedisUnavailable(this.#ended === 'closing' ? 'closing' : 'not-connected', false));
    return new Promise<Reply>((resolve, reject) => {
      this.#waiting.push({
        resolve,
        reject,
        deadline: performance.now() + this.#options.commandTimeoutMs,
      });
      this.#write(args);
      if (this.#waiting.length === 1) this.#arm();
    }).then((reply) => {
      if (reply instanceof ReplyError) throw new RedisRefused(reply);
      return reply;
    });
  }

  /** Writes a command whose answer the server pushes (the subscriber's SUBSCRIBE, UNSUBSCRIBE, PING). */
  send(args: readonly Argument[]): void {
    if (this.#ended) return;
    this.#write(args);
  }

  /** Ends the connection; every command still waiting fails as `unavailable`, written. */
  end(reason: string): void {
    if (this.#ended) return;
    this.#ended = reason;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#socket.destroy();
    const waiting = this.#waiting.splice(0);
    for (const w of waiting) w.reject(new RedisUnavailable(reason, true));
    const listener = this.#onEnd;
    this.#onEnd = null;
    listener?.(reason);
  }

  #write(args: readonly Argument[]): void {
    // Commands of one turn of the loop go out together.
    if (!this.#corked) {
      this.#corked = true;
      this.#socket.cork();
      process.nextTick(() => {
        this.#corked = false;
        this.#socket.uncork();
      });
    }
    this.#socket.write(encodeCommand(args));
  }

  /** The timer of the oldest command still waiting. */
  #arm(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    const head = this.#waiting[0];
    if (!head) return;
    this.#timer = setTimeout(() => this.end('timeout'), Math.max(1, head.deadline - performance.now()));
  }

  #data(chunk: Buffer): void {
    if (this.#ended) return;
    let replies: Reply[];
    try {
      replies = this.#reader.push(chunk);
    } catch (error) {
      this.end(error instanceof ProtocolError ? 'protocol' : 'error');
      return;
    }
    for (const reply of replies) {
      if (this.#ended) return;
      if (this.#options.onPush && Array.isArray(reply) && typeof reply[0] === 'string' && PUSHED.has(reply[0])) {
        this.#options.onPush(reply);
        continue;
      }
      // A connection that has no subscription (yet, or any more) answers PING as any other.
      if (this.#options.onPush && reply === 'PONG' && this.#waiting.length === 0) {
        this.#options.onPush(['pong', '']);
        continue;
      }
      const head = this.#waiting.shift();
      if (!head) {
        // An answer nobody asked for (or an error the server pushed to the subscriber): the stream
        // cannot be trusted any more.
        this.end(reply instanceof ReplyError ? `refused-${reply.code}` : 'protocol');
        return;
      }
      head.resolve(reply);
      this.#arm();
    }
  }
}
