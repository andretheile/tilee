// A stand-in Redis server for the tests of the hub's client, in the test's own
// process: it speaks enough of the protocol (RESP2) to check what the client does with connections,
// sign-ins, subscriptions and answers, and can be made to fail in the ways a server or a network
// fails: refuse the password, stop answering, send what is not the protocol, send answers one byte at
// a time, drop every connection. The behaviour of the real server is tested against the real server
// (redis-server.test.ts, on the test machine); no test reaches a server elsewhere.

import { createHash } from 'node:crypto';
import net from 'node:net';
import { ReplyReader, type Reply } from '../src/redis/resp.ts';

export type StandInMode = 'normal' | 'silent' | 'garbage' | 'trickle';

const simple = (text: string) => Buffer.from(`+${text}\r\n`);
const error = (text: string) => Buffer.from(`-${text}\r\n`);
const integer = (n: number) => Buffer.from(`:${n}\r\n`);
function bulk(text: string | null): Buffer {
  if (text === null) return Buffer.from('$-1\r\n');
  const bytes = Buffer.from(text, 'utf8');
  return Buffer.concat([Buffer.from(`$${bytes.length}\r\n`), bytes, Buffer.from('\r\n')]);
}
const array = (items: Buffer[]) => Buffer.concat([Buffer.from(`*${items.length}\r\n`), ...items]);

interface Client {
  socket: net.Socket;
  user: string | null;
  channels: Set<string>;
}

export class RedisStandIn {
  readonly user: string;
  password: string;
  mode: StandInMode = 'normal';
  /** Every command each connection sent, as text (the tests look at what the client sent). */
  readonly commands: string[][] = [];
  readonly #data = new Map<string, string>();
  readonly #clients = new Set<Client>();
  readonly #server: net.Server;
  port = 0;

  private constructor(user: string, password: string) {
    this.user = user;
    this.password = password;
    this.#server = net.createServer((socket) => this.#accept(socket));
  }

  static async start(options: { user?: string; password?: string; port?: number } = {}): Promise<RedisStandIn> {
    const standIn = new RedisStandIn(options.user ?? 'hub', options.password ?? 'p'.repeat(32));
    await standIn.listen(options.port ?? 0);
    return standIn;
  }

  listen(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      this.#server.once('error', reject);
      this.#server.listen(port, '127.0.0.1', () => {
        this.#server.off('error', reject);
        this.port = (this.#server.address() as net.AddressInfo).port;
        resolve();
      });
    });
  }

  /** How many connections are open. */
  get connections(): number {
    return this.#clients.size;
  }

  /** Ends every connection, as a server that restarted (what it kept stays, unlike a real restart). */
  dropAll(): void {
    for (const client of this.#clients) client.socket.destroy();
    this.#clients.clear();
  }

  /** Stops listening and ends every connection. */
  async close(): Promise<void> {
    this.dropAll();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  #accept(socket: net.Socket): void {
    const client: Client = { socket, user: null, channels: new Set() };
    this.#clients.add(client);
    const reader = new ReplyReader(1 << 26);
    socket.on('data', (chunk: Buffer) => {
      let commands: Reply[];
      try {
        commands = reader.push(chunk);
      } catch {
        socket.destroy();
        return;
      }
      for (const command of commands) {
        if (!Array.isArray(command)) {
          socket.destroy();
          return;
        }
        const args = command.map((part) => String(part));
        this.commands.push(args);
        if (this.mode === 'silent') continue;
        if (this.mode === 'garbage') {
          socket.write('?not the protocol\r\n');
          continue;
        }
        const answer = this.#answer(client, args);
        if (!answer) continue;
        if (this.mode === 'trickle') {
          for (let i = 0; i < answer.length; i++) socket.write(answer.subarray(i, i + 1));
        } else {
          socket.write(answer);
        }
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => this.#clients.delete(client));
  }

  #answer(client: Client, args: string[]): Buffer | null {
    const name = (args[0] ?? '').toUpperCase();
    if (name === 'AUTH') {
      if (args[1] === this.user && args[2] === this.password) {
        client.user = args[1];
        return simple('OK');
      }
      return error('WRONGPASS invalid username-password pair or user is disabled.');
    }
    if (!client.user) return error('NOAUTH Authentication required.');
    if (client.channels.size > 0 && !['SUBSCRIBE', 'UNSUBSCRIBE', 'PING'].includes(name)) return error(`ERR Can't execute '${name.toLowerCase()}'`);
    switch (name) {
      case 'PING':
        return client.channels.size > 0 ? array([bulk('pong'), bulk('')]) : simple('PONG');
      case 'SCRIPT':
        return bulk(createHash('sha1').update(args[2] ?? '').digest('hex'));
      case 'GET':
        return bulk(this.#data.get(args[1]!) ?? null);
      case 'SET': {
        const nx = args.slice(3).some((a) => a.toUpperCase() === 'NX');
        if (nx && this.#data.has(args[1]!)) return bulk(null);
        this.#data.set(args[1]!, args[2]!);
        return simple('OK');
      }
      case 'DEL':
        return integer(this.#data.delete(args[1]!) ? 1 : 0);
      case 'PUBLISH': {
        let n = 0;
        for (const other of this.#clients) {
          if (!other.channels.has(args[1]!)) continue;
          other.socket.write(array([bulk('message'), bulk(args[1]!), bulk(args[2]!)]));
          n++;
        }
        return integer(n);
      }
      case 'SUBSCRIBE':
      case 'UNSUBSCRIBE': {
        const out: Buffer[] = [];
        for (const channel of args.slice(1)) {
          if (name === 'SUBSCRIBE') client.channels.add(channel);
          else client.channels.delete(channel);
          out.push(array([bulk(name.toLowerCase()), bulk(channel), integer(client.channels.size)]));
        }
        return Buffer.concat(out);
      }
      default:
        return error(`ERR unknown command '${name.toLowerCase()}'`);
    }
  }
}
