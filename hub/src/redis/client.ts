// The hub's client of the Redis server, on Node's own `net` (connection.ts,
// resp.ts): no library, so that the hub sends exactly the commands its ACL allows and nothing else,
// and so that what happens while the server is away is the hub's own choice, not a library's.
//
// - Two connections: one for commands, one that only listens (a connection that has subscribed takes
//   no other command). Each connects with the password read anew from its file, signs in as the
//   hub's user, and connects again after a loss with a growing wait (100 ms doubling to 5 s, a fifth
//   either way at random).
// - No queue while the server is away: a command then fails at once as `unavailable`, so the caller
//   answers 503 `busy` instead of waiting. A command that was written when its connection
//   ended may or may not have been carried out (`written`).
// - Every key and channel gets the prefix in front of it here, and only here; nothing the caller
//   gives can name a key outside it, and the server's ACL refuses one anyway.
// - The subscriber subscribes again to every channel after a new connection and then tells each
//   listener that messages may have been missed meanwhile (`gap`).
// - The health the hub reads: ready while both connections are signed in (and every subscription is
//   made again); `down` with the reason while either is not. Both connections send PING every 5
//   seconds, so a server that stopped answering is noticed without a request.
//
// Nothing of the rest of the hub imports this module: shared-state/redis.ts is its only user.

import { RedisConnection, RedisRefused, RedisUnavailable } from './connection.ts';
import type { Argument, Reply } from './resp.ts';
import { SCRIPTS, SCRIPT_COMMANDS, type RedisScript } from './scripts.ts';

export { RedisRefused, RedisUnavailable };

/** Every command this client sends itself, lower-case as the ACL names them. */
export const CLIENT_COMMANDS = ['ping', 'get', 'set', 'getdel', 'del', 'pexpire', 'pttl', 'hget', 'hgetall', 'hdel', 'publish', 'subscribe', 'unsubscribe', 'evalsha', 'script|load'] as const;
/** What the hub's ACL user must be allowed: the client's commands and its scripts' (docker/redis/users.acl). */
export const HUB_COMMANDS: readonly string[] = [...new Set([...CLIENT_COMMANDS, ...SCRIPT_COMMANDS])].sort();

export interface RedisClientOptions {
  host: string;
  port: number;
  user: string;
  /** Read at every connection, so that a new password needs no restart. */
  password: () => string;
  /** In front of every key and channel: `hub:`. */
  prefix: string;
  log?: (line: string) => void;
  connectTimeoutMs?: number;
  commandTimeoutMs?: number;
  pingEveryMs?: number;
  backoffFirstMs?: number;
  backoffMaxMs?: number;
  /** The largest answer taken from the server. */
  maxReplyBytes?: number;
}

export type LinkState = 'connecting' | 'ready' | 'down' | 'closed';

export interface RedisHealth {
  /** Both connections signed in and every subscription made. */
  ready: boolean;
  state: LinkState;
  /** Since when (`Date.now()`) it is in this state. */
  since: number;
  /** Why it is not ready: Node's code, WRONGPASS, timeout, password-file…; null while ready. */
  reason: string | null;
  commands: LinkState;
  subscriber: LinkState;
}

interface MessageListener {
  message(text: string): void;
  /** The connection was lost and is back: what was published meanwhile did not arrive. */
  gap?(): void;
}

interface ClientSubscription {
  /** Resolves when the server has the subscription (at once when it had it already). */
  readonly ready: Promise<void>;
  close(): void;
}

const KEY_MAX_BYTES = 1024;
const VALUE_MAX_BYTES = 16 * 1024 * 1024;
const TTL_MAX_MS = 30 * 24 * 3600 * 1000;
const PREFIX_PATTERN = /^[a-z][a-z0-9_-]{0,31}:$/;

/** One of the two connections, and its coming back. */
class Link {
  state: LinkState = 'connecting';
  reason: string | null = null;
  connection: RedisConnection | null = null;
  readonly #name: string;
  readonly #open: () => Promise<RedisConnection>;
  readonly #changed: () => void;
  readonly #first: number;
  readonly #max: number;
  #attempt = 0;
  #timer: NodeJS.Timeout | null = null;

  constructor(name: string, open: () => Promise<RedisConnection>, changed: () => void, first: number, max: number) {
    this.#name = name;
    this.#open = open;
    this.#changed = changed;
    this.#first = first;
    this.#max = max;
  }

  start(): void {
    void this.#connect();
  }

  close(): void {
    this.state = 'closed';
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.connection?.end('closing');
    this.connection = null;
  }

  async #connect(): Promise<void> {
    this.#timer = null;
    if (this.state === 'closed') return;
    let connection: RedisConnection;
    try {
      connection = await this.#open();
    } catch (error) {
      this.#lost(reasonOf(error));
      return;
    }
    // Closed while it connected (the state is read anew: the wait above may have changed it).
    if ((this.state as LinkState) === 'closed') {
      connection.end('closing');
      return;
    }
    if (connection.ended) {
      this.#lost(connection.ended);
      return;
    }
    this.connection = connection;
    this.#attempt = 0;
    this.state = 'ready';
    this.reason = null;
    connection.onEnd((reason) => {
      if (this.connection !== connection) return;
      this.connection = null;
      this.#lost(reason);
    });
    this.#changed();
  }

  #lost(reason: string): void {
    if (this.state === 'closed') return;
    this.state = 'down';
    this.reason = reason;
    this.#changed();
    const wait = Math.min(this.#max, this.#first * 2 ** this.#attempt) * (0.8 + Math.random() * 0.4);
    this.#attempt = Math.min(this.#attempt + 1, 30);
    this.#timer = setTimeout(() => void this.#connect(), wait);
  }

  get name(): string {
    return this.#name;
  }
}

function reasonOf(error: unknown): string {
  if (error instanceof RedisUnavailable) return error.reason;
  if (error instanceof RedisRefused) return error.code;
  return 'error';
}

interface Listening {
  listener: MessageListener;
  /** It may have missed messages: told so (`gap`) when its subscription is made again. */
  missed: boolean;
  settled: boolean;
  resolve: () => void;
}

interface Channel {
  listening: Set<Listening>;
  active: boolean;
}

export class RedisClient {
  readonly #options: Required<Omit<RedisClientOptions, 'log'>> & { log: (line: string) => void };
  readonly #commands: Link;
  readonly #subscriber: Link;
  readonly #channels = new Map<string, Channel>();
  /** SUBSCRIBE and UNSUBSCRIBE sent on the current subscriber connection and not yet confirmed, per channel. */
  readonly #unconfirmed = new Map<string, number>();
  readonly #healthListeners = new Set<(health: RedisHealth) => void>();
  #health: RedisHealth;
  #pings: NodeJS.Timeout | null = null;
  #pong: NodeJS.Timeout | null = null;
  #lastAnswer = 0;
  #closed = false;
  /** The subscriber's connection once it is signed in, until it ends: subscriptions go out on it. */
  #listening: RedisConnection | null = null;
  #resubscribed: (() => void) | null = null;
  #loggedDown = '';

  constructor(options: RedisClientOptions) {
    if (!PREFIX_PATTERN.test(options.prefix)) throw new Error(`a prefix is a short lower-case word and a colon, such as "hub:"; got "${options.prefix}"`);
    this.#options = {
      connectTimeoutMs: 2000,
      commandTimeoutMs: 2000,
      pingEveryMs: 5000,
      backoffFirstMs: 100,
      backoffMaxMs: 5000,
      maxReplyBytes: 64 * 1024 * 1024,
      ...options,
      log: options.log ?? ((line) => console.error(line)),
    };
    const o = this.#options;
    this.#health = { ready: false, state: 'connecting', since: Date.now(), reason: null, commands: 'connecting', subscriber: 'connecting' };
    this.#commands = new Link('commands', () => this.#openCommands(), () => this.#update(), o.backoffFirstMs, o.backoffMaxMs);
    this.#subscriber = new Link('subscriber', () => this.#openSubscriber(), () => this.#subscriberChanged(), o.backoffFirstMs, o.backoffMaxMs);
  }

  /** Starts connecting; does not wait for the server (the hub starts without it). */
  start(): void {
    this.#commands.start();
    this.#subscriber.start();
    this.#pings = setInterval(() => this.#ping(), this.#options.pingEveryMs);
    this.#pings.unref();
  }

  health(): RedisHealth {
    return { ...this.#health };
  }

  /** Called at every change of the health; returns how to stop listening. */
  onHealth(listener: (health: RedisHealth) => void): () => void {
    this.#healthListeners.add(listener);
    return () => this.#healthListeners.delete(listener);
  }

  /** Resolves true once ready, or false after `timeoutMs`. */
  whenReady(timeoutMs: number): Promise<boolean> {
    if (this.#health.ready) return Promise.resolve(true);
    return new Promise((resolve) => {
      const stop = this.onHealth((health) => {
        if (!health.ready) return;
        clearTimeout(timer);
        stop();
        resolve(true);
      });
      const timer = setTimeout(() => {
        stop();
        resolve(false);
      }, timeoutMs);
    });
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (this.#pings) clearInterval(this.#pings);
    if (this.#pong) clearTimeout(this.#pong);
    this.#commands.close();
    this.#subscriber.close();
    this.#update();
  }

  // --------------------------------------------------------------------- commands

  ping(): Promise<Reply> {
    return this.#command(['PING']);
  }

  async get(key: string): Promise<string | null> {
    return asText(await this.#command(['GET', this.#key(key)]));
  }

  /** SET with an end; `onlyIfAbsent` (NX): false when the key was there. */
  async set(key: string, value: string, ttlMs: number, onlyIfAbsent = false): Promise<boolean> {
    const args: Argument[] = ['SET', this.#key(key), this.#value(value), 'PX', ttl(ttlMs)];
    if (onlyIfAbsent) args.push('NX');
    return (await this.#command(args)) === 'OK';
  }

  async getDel(key: string): Promise<string | null> {
    return asText(await this.#command(['GETDEL', this.#key(key)]));
  }

  async del(key: string): Promise<boolean> {
    return (await this.#command(['DEL', this.#key(key)])) === 1;
  }

  async pexpire(key: string, ttlMs: number): Promise<boolean> {
    return (await this.#command(['PEXPIRE', this.#key(key), ttl(ttlMs)])) === 1;
  }

  /** The ms left, or null when the key is not there (-1, a key without an end, never happens: every write gives one). */
  async pttl(key: string): Promise<number | null> {
    const left = await this.#command(['PTTL', this.#key(key)]);
    return typeof left === 'number' && left >= 0 ? left : null;
  }

  async hget(key: string, field: string): Promise<string | null> {
    return asText(await this.#command(['HGET', this.#key(key), field]));
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    const reply = await this.#command(['HGETALL', this.#key(key)]);
    const out: Record<string, string> = Object.create(null);
    if (!Array.isArray(reply)) return out;
    for (let i = 0; i + 1 < reply.length; i += 2) out[String(reply[i])] = String(reply[i + 1]);
    return out;
  }

  async hdel(key: string, field: string): Promise<boolean> {
    return (await this.#command(['HDEL', this.#key(key), field])) === 1;
  }

  /** How many listeners of all processes got it. */
  async publish(channel: string, message: string): Promise<number> {
    const n = await this.#command(['PUBLISH', this.#key(channel), this.#value(message)]);
    return typeof n === 'number' ? n : 0;
  }

  /**
   * Runs one of scripts.ts's scripts by its hash; one the server does not have (it restarted, and the
   * load at the new connection raced with this call) is loaded and run once more.
   */
  async run(script: RedisScript, keys: readonly string[], args: readonly Argument[]): Promise<Reply> {
    const call: Argument[] = ['EVALSHA', script.sha, keys.length, ...keys.map((key) => this.#key(key)), ...args];
    try {
      return await this.#command(call);
    } catch (error) {
      if (!(error instanceof RedisRefused) || error.code !== 'NOSCRIPT') throw error;
      await this.#command(['SCRIPT', 'LOAD', script.source]);
      return this.#command(call);
    }
  }

  // --------------------------------------------------------------------- subscriptions

  /** Listens to `channel` (without the prefix) on the subscriber's connection, until `close()`. */
  subscribe(channel: string, listener: MessageListener): ClientSubscription {
    const name = this.#key(channel);
    let entry = this.#channels.get(name);
    const fresh = !entry;
    if (!entry) {
      entry = { listening: new Set(), active: false };
      this.#channels.set(name, entry);
    }
    let resolve!: () => void;
    const ready = new Promise<void>((r) => (resolve = r));
    // Made while the subscriber is away: what is published until it is back does not arrive.
    const listening: Listening = { listener, missed: !this.#listening, settled: false, resolve };
    entry.listening.add(listening);
    if (entry.active) {
      listening.settled = true;
      listening.missed = false;
      resolve();
    } else if (fresh) {
      this.#sendSubscription('SUBSCRIBE', name);
    }
    const channels = this.#channels;
    return {
      ready,
      close: () => {
        const current = channels.get(name);
        if (!current || !current.listening.delete(listening)) return;
        if (current.listening.size > 0) return;
        channels.delete(name);
        this.#sendSubscription('UNSUBSCRIBE', name);
      },
    };
  }

  /** How many channels this process listens to (for the load report and the tests). */
  get channels(): number {
    return this.#channels.size;
  }

  // --------------------------------------------------------------------- inside

  #key(key: string): string {
    if (typeof key !== 'string' || key.length === 0) throw new TypeError('a key or channel is a string that is not empty');
    const full = this.#options.prefix + key;
    if (Buffer.byteLength(full) > KEY_MAX_BYTES) throw new RangeError(`a key or channel has at most ${KEY_MAX_BYTES} bytes`);
    return full;
  }

  #value(value: string): string {
    if (typeof value !== 'string') throw new TypeError('a value is a string');
    if (value.length > VALUE_MAX_BYTES || Buffer.byteLength(value) > VALUE_MAX_BYTES) throw new RangeError(`a value has at most ${VALUE_MAX_BYTES} bytes`);
    return value;
  }

  #command(args: readonly Argument[]): Promise<Reply> {
    const connection = this.#commands.connection;
    if (!connection || this.#commands.state !== 'ready') return Promise.reject(new RedisUnavailable(this.#closed ? 'closing' : 'not-connected', false));
    return connection.command(args).then((reply) => {
      this.#lastAnswer = performance.now();
      return reply;
    });
  }

  #connectionOptions(onPush?: (reply: Reply[]) => void) {
    const o = this.#options;
    let password: string;
    try {
      password = o.password();
    } catch {
      throw new RedisUnavailable('password-file', false);
    }
    return { host: o.host, port: o.port, user: o.user, password, connectTimeoutMs: o.connectTimeoutMs, commandTimeoutMs: o.commandTimeoutMs, maxReplyBytes: o.maxReplyBytes, onPush };
  }

  async #openCommands(): Promise<RedisConnection> {
    const connection = await RedisConnection.open(this.#connectionOptions());
    try {
      // Every script once per connection: a server that restarted has none.
      const loaded = await Promise.all(SCRIPTS.map((script) => connection.command(['SCRIPT', 'LOAD', script.source])));
      loaded.forEach((sha, i) => {
        if (sha !== SCRIPTS[i]!.sha) throw new RedisUnavailable('protocol', false);
      });
    } catch (error) {
      connection.end('closing');
      throw error;
    }
    this.#lastAnswer = performance.now();
    return connection;
  }

  async #openSubscriber(): Promise<RedisConnection> {
    this.#unconfirmed.clear();
    const connection = await RedisConnection.open(this.#connectionOptions((reply) => this.#pushed(reply)));
    if (this.#closed) return connection;
    // From here on a new subscription goes out at once; the ones there are now, together below.
    this.#listening = connection;
    const names = [...this.#channels.keys()];
    if (names.length === 0) return connection;
    // Every channel again, before the connection counts as ready.
    const done = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#resubscribed = null;
        connection.end('timeout');
        reject(new RedisUnavailable('timeout', true));
      }, this.#options.commandTimeoutMs);
      this.#resubscribed = () => {
        clearTimeout(timer);
        this.#resubscribed = null;
        resolve();
      };
      connection.onEnd((reason) => {
        clearTimeout(timer);
        this.#resubscribed = null;
        reject(new RedisUnavailable(reason, true));
      });
    });
    for (const name of names) this.#unconfirmed.set(name, 1);
    connection.send(['SUBSCRIBE', ...names]);
    await done;
    return connection;
  }

  #sendSubscription(command: 'SUBSCRIBE' | 'UNSUBSCRIBE', name: string): void {
    const connection = this.#listening;
    if (!connection || connection.ended) return;
    this.#unconfirmed.set(name, (this.#unconfirmed.get(name) ?? 0) + 1);
    connection.send([command, name]);
  }

  /** What the server pushed to the subscriber's connection. */
  #pushed(reply: Reply[]): void {
    const [kind, channel, payload] = reply;
    if (kind === 'message' && typeof channel === 'string' && typeof payload === 'string') {
      const entry = this.#channels.get(channel);
      if (!entry) return;
      for (const listening of [...entry.listening]) {
        try {
          listening.listener.message(payload);
        } catch (error) {
          this.#options.log(`redis.listener-failed ${(error as Error).name}`);
        }
      }
      return;
    }
    if (kind === 'pong') {
      if (this.#pong) clearTimeout(this.#pong);
      this.#pong = null;
      return;
    }
    if ((kind === 'subscribe' || kind === 'unsubscribe') && typeof channel === 'string') {
      const left = Math.max(0, (this.#unconfirmed.get(channel) ?? 0) - 1);
      if (left > 0) this.#unconfirmed.set(channel, left);
      else this.#unconfirmed.delete(channel);
      const entry = this.#channels.get(channel);
      if (left === 0 && entry && !entry.active) this.#activate(entry);
      if (this.#resubscribed && this.#unconfirmed.size === 0) this.#resubscribed();
    }
  }

  #activate(entry: Channel): void {
    entry.active = true;
    for (const listening of [...entry.listening]) {
      if (!listening.settled) {
        listening.settled = true;
        listening.resolve();
      }
      if (listening.missed) {
        listening.missed = false;
        try {
          listening.listener.gap?.();
        } catch (error) {
          this.#options.log(`redis.listener-failed ${(error as Error).name}`);
        }
      }
    }
  }

  #subscriberChanged(): void {
    const ready = this.#subscriber.state === 'ready';
    if (!ready) {
      this.#listening = null;
      if (this.#pong) clearTimeout(this.#pong);
      this.#pong = null;
      // Every listener may miss what comes until the subscription is made again.
      for (const entry of this.#channels.values()) {
        entry.active = false;
        for (const listening of entry.listening) listening.missed = true;
      }
    }
    this.#update();
  }

  #ping(): void {
    if (this.#closed) return;
    const commands = this.#commands.connection;
    if (commands && this.#commands.state === 'ready' && performance.now() - this.#lastAnswer >= this.#options.pingEveryMs / 2) {
      // Its time limit ends the connection when the server does not answer.
      this.#command(['PING']).catch(() => {});
    }
    const subscriber = this.#subscriber.connection;
    if (subscriber && this.#subscriber.state === 'ready' && !this.#pong) {
      subscriber.send(['PING']);
      this.#pong = setTimeout(() => {
        this.#pong = null;
        subscriber.end('timeout');
      }, this.#options.commandTimeoutMs);
    }
  }

  #update(): void {
    const commands = this.#commands.state;
    const subscriber = this.#subscriber.state;
    const ready = commands === 'ready' && subscriber === 'ready' && !this.#closed;
    const reason = ready ? null : (this.#commands.reason ?? this.#subscriber.reason);
    // Connecting until a connection has failed; down from then on until both are ready.
    const state: LinkState = this.#closed ? 'closed' : ready ? 'ready' : reason === null ? 'connecting' : 'down';
    const before = this.#health;
    if (before.state === state && before.reason === reason && before.commands === commands && before.subscriber === subscriber) return;
    this.#health = { ready, state, since: before.state === state ? before.since : Date.now(), reason, commands, subscriber };
    const o = this.#options;
    if (ready && before.state !== 'ready') {
      o.log(`redis.ready ${o.host}:${o.port}`);
      this.#loggedDown = '';
    } else if (state === 'down' && reason && this.#loggedDown !== reason) {
      // Once per reason while it stays away; never the password, never a key.
      o.log(`redis.down ${o.host}:${o.port} reason=${reason}`);
      this.#loggedDown = reason;
    }
    for (const listener of [...this.#healthListeners]) listener(this.health());
  }
}

function ttl(ms: number): number {
  if (!Number.isInteger(ms) || ms < 1 || ms > TTL_MAX_MS) throw new RangeError(`an end is a whole number of ms from 1 to ${TTL_MAX_MS}; got ${ms}`);
  return ms;
}

function asText(reply: Reply): string | null {
  return typeof reply === 'string' ? reply : null;
}
