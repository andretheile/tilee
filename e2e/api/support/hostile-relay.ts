// A relay for the mail tests that misbehaves in ways the tests' stand-in
// (e2e/api/support/smtp-stand-in.ts) does not: a reply to RCPT TO chosen per recipient, a TCP reset once
// TLS is up or during the data, plain text after the 220 to STARTTLS in a later segment, a greeting
// dripped byte by byte, and replies without end. It also records when each message arrived and how
// many connections were open at most, and makes a call at each login.

import net from 'node:net';
import tls from 'node:tls';
import { moment, type Moment } from './wait.ts';
import { makeCertificate, type TestCertificate } from './smtp-stand-in.ts';

export interface HostileOptions {
  /** The reply line to RCPT TO for an address; 250 when left out. */
  rcpt?: (address: string) => string;
  /** The reply line to MAIL FROM; 250 when left out. */
  mail?: () => string;
  /** The reply line to AUTH; 235 when left out. */
  auth?: () => string;
  /** Once TLS is up: reset the TCP connection at the next command (`ehlo`), or after DATA's 354 (`data`). */
  reset?: 'ehlo' | 'data' | null;
  /** Plain text written `delayMs` after the 220 to STARTTLS, before the relay's side of TLS starts. */
  injectAfter220?: { text: string; delayMs: number } | null;
  /** The greeting, one byte every this many milliseconds. */
  dripGreetingMs?: number | null;
  /** After the first EHLO: continuation lines without end. */
  endlessEhlo?: boolean;
  /** After the first EHLO: one line of this many bytes and no line end. */
  hugeLine?: number | null;
  /** Each command, and the end of the data, is answered this much later (a relay far away, or busy). */
  latencyMs?: number;
  /** Called as the relay answers a login with 235: for a test that times what follows a login. */
  loggedIn?: () => void;
}

export class HostileRelay {
  readonly certificate: TestCertificate = makeCertificate();
  readonly host = '127.0.0.1';
  port = 0;
  /** `at` by the wall clock; `moment` with how long this thread had waited for a processor until then (helpers.ts). */
  readonly received: { from: string; to: string; data: string; at: number; moment: Moment }[] = [];
  /** Connections open now, and the most that were open at once. One that was told goodbye is over, whenever its other side closes it. */
  open = 0;
  maxOpen = 0;
  /** Connections that logged in. */
  logins = 0;
  readonly #server: net.Server;
  readonly #sockets = new Set<net.Socket>();
  options: HostileOptions;

  private constructor(options: HostileOptions) {
    this.options = options;
    this.#server = net.createServer((socket) => this.#session(socket));
  }

  static async start(options: HostileOptions = {}): Promise<HostileRelay> {
    const relay = new HostileRelay(options);
    await new Promise<void>((resolve) => relay.#server.listen(0, relay.host, resolve));
    relay.port = (relay.#server.address() as net.AddressInfo).port;
    return relay;
  }

  async close(): Promise<void> {
    for (const socket of this.#sockets) socket.destroy();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  #session(plain: net.Socket): void {
    const o = this.options;
    this.#sockets.add(plain);
    this.open += 1;
    this.maxOpen = Math.max(this.maxOpen, this.open);
    let isOpen = true;
    const ends = () => {
      if (isOpen) this.open -= 1;
      isOpen = false;
    };
    plain.on('close', () => {
      this.#sockets.delete(plain);
      ends();
    });
    plain.on('error', () => {});
    let socket: net.Socket = plain;
    let secure = false;
    let buffer = '';
    let inData = false;
    let from = '';
    let to = '';
    let timer: NodeJS.Timeout | undefined;
    const say = (line: string) => socket.write(`${line}\r\n`);
    const later = (task: () => void) => (o.latencyMs ? void setTimeout(task, o.latencyMs) : task());

    const command = (line: string) => {
      const upper = line.toUpperCase();
      if (upper.startsWith('EHLO')) {
        if (secure && o.reset === 'ehlo') {
          plain.resetAndDestroy();
          return;
        }
        if (o.endlessEhlo) {
          timer = setInterval(() => socket.write('250-and one more extension\r\n'), 1);
          return;
        }
        if (o.hugeLine) {
          socket.write(`250-${'x'.repeat(o.hugeLine)}`);
          return;
        }
        return socket.write(`250-hostile.example.org\r\n${secure ? '' : '250-STARTTLS\r\n'}250 AUTH PLAIN LOGIN\r\n`);
      }
      if (upper === 'STARTTLS') {
        say('220 2.0.0 Ready to start TLS');
        plain.removeAllListeners('data');
        const startTls = () => {
          const upgraded = new tls.TLSSocket(plain, { isServer: true, key: this.certificate.key, cert: this.certificate.cert });
          upgraded.on('error', () => {});
          upgraded.on('data', onData);
          socket = upgraded;
          secure = true;
          buffer = '';
        };
        if (o.injectAfter220) {
          setTimeout(() => {
            plain.write(o.injectAfter220!.text);
            startTls();
          }, o.injectAfter220.delayMs);
        } else startTls();
        return;
      }
      if (upper.startsWith('AUTH PLAIN')) {
        if (o.auth) return say(o.auth());
        this.logins += 1;
        o.loggedIn?.();
        return say('235 2.7.0 Authentication successful');
      }
      if (upper.startsWith('MAIL FROM:')) {
        from = /<([^>]*)>/.exec(line)?.[1] ?? '';
        return say(o.mail ? o.mail() : '250 2.1.0 Ok');
      }
      if (upper.startsWith('RCPT TO:')) {
        to = /<([^>]*)>/.exec(line)?.[1] ?? '';
        return say(o.rcpt ? o.rcpt(to) : '250 2.1.5 Ok');
      }
      if (upper === 'DATA') {
        say('354 End data with <CR><LF>.<CR><LF>');
        inData = true;
        return;
      }
      if (upper === 'QUIT') {
        say('221 2.0.0 Bye');
        socket.end();
        ends();
        return;
      }
      say('502 5.5.2 Command not recognised');
    };

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('latin1');
      for (;;) {
        if (inData) {
          // The first bytes of the message: reset before anything is answered.
          if (o.reset === 'data') {
            plain.resetAndDestroy();
            return;
          }
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          this.received.push({ from, to, data: buffer.slice(0, end), at: Date.now(), moment: moment() });
          buffer = buffer.slice(end + 5);
          inData = false;
          later(() => say('250 2.0.0 Ok: queued'));
          continue;
        }
        const end = buffer.indexOf('\r\n');
        if (end === -1) return;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        later(() => command(line));
      }
    };

    plain.on('close', () => clearInterval(timer));
    if (o.dripGreetingMs) {
      const greeting = '220 hostile.example.org ESMTP\r\n';
      let i = 0;
      timer = setInterval(() => {
        if (i < greeting.length) plain.write(greeting[i++]!);
      }, o.dripGreetingMs);
    } else later(() => say('220 hostile.example.org ESMTP'));
    plain.on('data', onData);
  }
}
