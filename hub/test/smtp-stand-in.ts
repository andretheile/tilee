// A stand-in SMTP relay for the tests of mail, in the test's own process. It
// speaks enough SMTP to check what the hub's client does: STARTTLS on a plain connection or TLS from
// the first byte, AUTH PLAIN and LOGIN, the envelope and the message. It keeps every message it took,
// decoded, and can be made to fail in each way a relay fails. No test ever reaches a real relay.
//
// Its certificate is made here, for 127.0.0.1 and localhost (a self-signed one, valid for a month):
// the hub is given it as an authority it trusts (`mailCa`, or NODE_EXTRA_CA_CERTS for a hub in its
// own process), so that the client's checks of the certificate are the real ones.

import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';

// --- a certificate, in DER -------------------------------------------------------------------

function der(tag: number, content: Buffer): Buffer {
  const length = content.length;
  const head =
    length < 0x80
      ? Buffer.from([tag, length])
      : length < 0x100
        ? Buffer.from([tag, 0x81, length])
        : Buffer.from([tag, 0x82, length >> 8, length & 0xff]);
  return Buffer.concat([head, content]);
}
const seq = (...items: Buffer[]) => der(0x30, Buffer.concat(items));
const set = (...items: Buffer[]) => der(0x31, Buffer.concat(items));
function oid(dotted: string): Buffer {
  const [a = 0, b = 0, ...rest] = dotted.split('.').map(Number);
  const bytes = [a * 40 + b];
  for (const n of rest) {
    const part: number[] = [n & 0x7f];
    for (let v = n >> 7; v > 0; v >>= 7) part.unshift((v & 0x7f) | 0x80);
    bytes.push(...part);
  }
  return der(0x06, Buffer.from(bytes));
}
/**
 * A DER INTEGER of the unsigned big-endian `bytes`, in its shortest form: DER allows no leading 0x00
 * that the next byte does not need (OpenSSL refuses such a certificate: "illegal padding"), and needs
 * one where the top bit is set, which would make the number negative.
 */
export function derInteger(bytes: Buffer): Buffer {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start++;
  const value = bytes.subarray(start);
  return der(0x02, value[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), value]) : value);
}

/** A certificate's serial: 12 random bytes, the first of them 0x40 to 0x7f, so never 0 and never with the top bit set. */
export function serialNumber(): Buffer {
  const bytes = randomBytes(12);
  bytes[0] = (bytes[0]! & 0x3f) | 0x40;
  return bytes;
}
function time(at: Date): Buffer {
  const text = at.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z';
  return der(0x17, Buffer.from(text, 'ascii'));
}
function name(common: string): Buffer {
  return seq(set(seq(oid('2.5.4.3'), der(0x0c, Buffer.from(common, 'utf8')))));
}

export interface TestCertificate {
  cert: string;
  key: string;
}

/** A self-signed certificate for `names` (host names and IP addresses), EC P-256, valid for a month. */
export function makeCertificate(names: readonly string[] = ['localhost', '127.0.0.1'], options: { expired?: boolean } = {}): TestCertificate {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const algorithm = seq(oid('1.2.840.10045.4.3.2'));
  const now = Date.now();
  const notBefore = new Date(options.expired ? now - 40 * 86_400_000 : now - 86_400_000);
  const notAfter = new Date(options.expired ? now - 86_400_000 : now + 30 * 86_400_000);
  const alt = names.map((n) => (net.isIP(n) === 4 ? der(0x87, Buffer.from(n.split('.').map(Number))) : der(0x82, Buffer.from(n, 'ascii'))));
  const extensions = der(
    0xa3,
    seq(
      seq(oid('2.5.29.19'), der(0x01, Buffer.from([0xff])), der(0x04, seq(der(0x01, Buffer.from([0xff]))))),
      seq(oid('2.5.29.17'), der(0x04, seq(...alt))),
    ),
  );
  const subject = name(names[0] ?? 'localhost');
  const tbs = seq(
    der(0xa0, derInteger(Buffer.from([2]))),
    derInteger(serialNumber()),
    algorithm,
    subject,
    seq(time(notBefore), time(notAfter)),
    subject,
    publicKey.export({ type: 'spki', format: 'der' }),
    extensions,
  );
  const signature = sign('sha256', tbs, privateKey);
  const certificate = seq(tbs, algorithm, der(0x03, Buffer.concat([Buffer.from([0]), signature])));
  const pem = `-----BEGIN CERTIFICATE-----\n${certificate.toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n$/, '')}\n-----END CERTIFICATE-----\n`;
  return { cert: pem, key: (privateKey as KeyObject).export({ type: 'pkcs8', format: 'pem' }).toString() };
}

// --- the relay -------------------------------------------------------------------------------

/** One way a relay fails. */
export type RelayFailure =
  | 'greeting' // 554 instead of 220
  | 'close' // closes right after its greeting
  | 'hang' // never says anything
  | 'no-starttls' // does not offer STARTTLS
  | 'starttls' // answers STARTTLS with 454
  | 'inject' // sends a reply in plain after its 220 to STARTTLS, before TLS begins
  | 'auth' // 535 5.7.8 to the login
  | 'no-auth' // offers no AUTH method the client knows
  | 'mail' // 550 to MAIL FROM
  | 'rcpt' // 550 5.1.1 to RCPT TO: the recipient is refused
  | 'rcpt-later' // 450 4.2.1 to RCPT TO
  | 'message' // 554 5.7.1 after the data
  | 'message-later' // 451 4.3.0 after the data
  | 'message-silent'; // takes the message and never answers it

export interface ReceivedMail {
  /** The envelope. */
  from: string;
  to: string[];
  /** Who logged in, and with which method. */
  user: string;
  method: string;
  /** The EHLO name the client gave. */
  ehlo: string;
  /** The message as it arrived, without the dot-stuffing. */
  raw: string;
  headers: Record<string, string>;
  /** The subject, decoded. */
  subject: string;
  /** The text, decoded from quoted-printable. */
  text: string;
}

export interface StandInRelayOptions {
  /** `starttls`: plain until STARTTLS (port 587); `tls`: TLS from the first byte (port 465). */
  mode?: 'starttls' | 'tls';
  user?: string;
  password?: string;
  /** The AUTH methods it offers, PLAIN and LOGIN by default. */
  auth?: readonly string[];
  /** Its certificate; one for 127.0.0.1 and localhost when left out. */
  certificate?: TestCertificate;
}

export const RELAY_USER = 'relay-user@example.org';
export const RELAY_PASSWORD = 'stand-in relay password';

/** RFC 2047 encoded words, decoded. */
function decodeWords(text: string): string {
  return text.replace(/\r\n\s/g, '').replace(/=\?UTF-8\?B\?([^?]*)\?=/gi, (_, b64: string) => Buffer.from(b64, 'base64').toString('utf8'));
}

/** Quoted-printable, decoded. */
function decodeQuotedPrintable(text: string): string {
  const soft = text.replace(/=\r\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < soft.length; i++) {
    if (soft[i] === '=' && /^[0-9A-F]{2}$/.test(soft.slice(i + 1, i + 3))) {
      bytes.push(parseInt(soft.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(soft.charCodeAt(i));
  }
  return Buffer.from(bytes).toString('utf8').replace(/\r\n/g, '\n');
}

function parseMessage(raw: string): { headers: Record<string, string>; subject: string; text: string } {
  const split = raw.indexOf('\r\n\r\n');
  const head = raw.slice(0, split).replace(/\r\n[ \t]/g, '\r\n ');
  const headers: Record<string, string> = {};
  let last = '';
  for (const line of head.split('\r\n')) {
    if (/^\s/.test(line) && last) headers[last] += `\r\n${line}`;
    else {
      const colon = line.indexOf(':');
      last = line.slice(0, colon).toLowerCase();
      headers[last] = line.slice(colon + 1).trim();
    }
  }
  return { headers, subject: decodeWords(headers.subject ?? ''), text: decodeQuotedPrintable(raw.slice(split + 4)) };
}

export class StandInRelay {
  readonly mode: 'starttls' | 'tls';
  readonly certificate: TestCertificate;
  readonly mails: ReceivedMail[] = [];
  /** Connections it accepted, and how many logged in. */
  connections = 0;
  logins = 0;
  /** Logins tried before TLS: must stay 0. */
  plainLogins = 0;
  /** What it has been told to do wrong, and for how many more connections. */
  #failure: RelayFailure | null = null;
  #failuresLeft = 0;
  readonly #server: net.Server;
  readonly #sockets = new Set<net.Socket>();
  readonly #user: string;
  readonly #password: string;
  readonly #auth: readonly string[];
  readonly #waiters: (() => void)[] = [];
  port = 0;
  readonly host = '127.0.0.1';

  private constructor(options: StandInRelayOptions) {
    this.mode = options.mode ?? 'starttls';
    this.certificate = options.certificate ?? makeCertificate();
    this.#user = options.user ?? RELAY_USER;
    this.#password = options.password ?? RELAY_PASSWORD;
    this.#auth = options.auth ?? ['PLAIN', 'LOGIN'];
    const secure = { key: this.certificate.key, cert: this.certificate.cert };
    this.#server =
      this.mode === 'tls'
        ? tls.createServer(secure, (socket) => this.#session(socket, true))
        : net.createServer((socket) => this.#session(socket, false));
  }

  static async start(options: StandInRelayOptions = {}): Promise<StandInRelay> {
    const relay = new StandInRelay(options);
    await new Promise<void>((resolve) => relay.#server.listen(0, relay.host, resolve));
    relay.port = (relay.#server.address() as net.AddressInfo).port;
    return relay;
  }

  /** The next `times` connections fail this way (every one while `times` is left out). */
  fail(failure: RelayFailure | null, times = Infinity): void {
    this.#failure = failure;
    this.#failuresLeft = failure ? times : 0;
  }

  /** Resolves once it has taken `count` messages in all. */
  async waitForMails(count: number, timeoutMs = 4000): Promise<ReceivedMail[]> {
    const deadline = Date.now() + timeoutMs;
    while (this.mails.length < count) {
      if (Date.now() > deadline) throw new Error(`the stand-in relay took ${this.mails.length} of ${count} mails`);
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
    return this.mails.slice(0, count);
  }

  /** The mails that went to `address`, in any case. */
  to(address: string): ReceivedMail[] {
    return this.mails.filter((mail) => mail.to.some((to) => to.toLowerCase() === address.toLowerCase()));
  }

  async close(): Promise<void> {
    for (const socket of this.#sockets) socket.destroy();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  #session(first: net.Socket, secureFromStart: boolean): void {
    this.connections += 1;
    const failure = this.#failuresLeft > 0 ? this.#failure : null;
    if (failure) this.#failuresLeft -= 1;
    let socket: net.Socket = first;
    this.#sockets.add(first);
    first.on('close', () => this.#sockets.delete(first));
    first.on('error', () => {});
    let secure = secureFromStart;
    let buffer = '';
    let user: string | null = null;
    let method = '';
    let ehlo = '';
    let from: string | null = null;
    let to: string[] = [];
    let state: 'command' | 'data' | 'auth-plain' | 'auth-user' | 'auth-pass' = 'command';
    let pendingUser = '';

    const say = (line: string) => socket.write(`${line}\r\n`);
    const login = (name: string, password: string, how: string) => {
      if (!secure) this.plainLogins += 1;
      if (failure === 'auth' || name !== this.#user || password !== this.#password) return say('535 5.7.8 Authentication credentials invalid');
      user = name;
      method = how;
      this.logins += 1;
      say('235 2.7.0 Authentication successful');
    };

    const command = (line: string) => {
      const verb = line.slice(0, 4).toUpperCase();
      const upper = line.toUpperCase();
      if (verb === 'EHLO' || verb === 'HELO') {
        ehlo = line.slice(5).trim();
        const lines = ['250-stand-in.example.org'];
        if (!secure && failure !== 'no-starttls') lines.push('250-STARTTLS');
        if (failure !== 'no-auth') lines.push(`250-AUTH ${this.#auth.join(' ')}`);
        else lines.push('250-AUTH CRAM-MD5');
        lines.push('250 8BITMIME');
        return socket.write(`${lines.join('\r\n')}\r\n`);
      }
      if (upper === 'STARTTLS') {
        if (secure) return say('503 5.5.1 TLS already active');
        if (failure === 'starttls') return say('454 4.7.0 TLS not available');
        // Someone in between who adds a reply in plain sends it with the 220, in one piece.
        socket.write(failure === 'inject' ? '220 2.0.0 Ready to start TLS\r\n250 injected before TLS\r\n' : '220 2.0.0 Ready to start TLS\r\n');
        const plain = socket;
        plain.removeAllListeners('data');
        const upgraded = new tls.TLSSocket(plain, { isServer: true, key: this.certificate.key, cert: this.certificate.cert });
        upgraded.on('error', () => {});
        upgraded.on('data', onData);
        socket = upgraded;
        secure = true;
        buffer = '';
        ehlo = '';
        return;
      }
      if (upper.startsWith('AUTH PLAIN')) {
        const initial = line.slice(10).trim();
        if (!initial) {
          state = 'auth-plain';
          return say('334 ');
        }
        const [, name = '', password = ''] = Buffer.from(initial, 'base64').toString('utf8').split('\0');
        return login(name, password, 'PLAIN');
      }
      if (upper === 'AUTH LOGIN') {
        state = 'auth-user';
        return say('334 VXNlcm5hbWU6');
      }
      if (upper.startsWith('MAIL FROM:')) {
        if (!user) return say('530 5.7.0 Authentication required');
        if (failure === 'mail') return say('550 5.7.1 Sender not allowed');
        from = /<([^>]*)>/.exec(line)?.[1] ?? '';
        to = [];
        return say('250 2.1.0 Ok');
      }
      if (upper.startsWith('RCPT TO:')) {
        if (!from) return say('503 5.5.1 MAIL first');
        const address = /<([^>]*)>/.exec(line)?.[1] ?? '';
        if (failure === 'rcpt') return say(`550 5.1.1 <${address}>: Recipient address rejected`);
        if (failure === 'rcpt-later') return say('450 4.2.1 Mailbox busy, try later');
        to.push(address);
        return say('250 2.1.5 Ok');
      }
      if (upper === 'DATA') {
        if (to.length === 0) return say('554 5.5.1 No valid recipients');
        state = 'data';
        return say('354 End data with <CR><LF>.<CR><LF>');
      }
      if (upper === 'QUIT') {
        say('221 2.0.0 Bye');
        socket.end();
        return;
      }
      if (upper === 'RSET' || upper === 'NOOP') return say('250 2.0.0 Ok');
      return say('502 5.5.2 Command not recognised');
    };

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('latin1');
      for (;;) {
        if (state === 'data') {
          // The data ends with a line that is only a dot; the client's last line ends before it.
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          const data = buffer.slice(0, end + 2);
          buffer = buffer.slice(end + 5);
          state = 'command';
          if (failure === 'message') {
            say('554 5.7.1 Message refused');
            continue;
          }
          if (failure === 'message-later') {
            say('451 4.3.0 Try again later');
            continue;
          }
          const raw = data.replace(/^\.\./gm, '.').replace(/\r\n$/, '');
          this.mails.push({ from: from ?? '', to, user: user ?? '', method, ehlo, raw, ...parseMessage(raw) });
          for (const resolve of this.#waiters.splice(0)) resolve();
          if (failure === 'message-silent') return;
          say(`250 2.0.0 Ok: queued as ${randomBytes(4).toString('hex').toUpperCase()}`);
          from = null;
          to = [];
          continue;
        }
        const end = buffer.indexOf('\r\n');
        if (end === -1) return;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (state === 'auth-plain') {
          state = 'command';
          const [, name = '', password = ''] = Buffer.from(line, 'base64').toString('utf8').split('\0');
          login(name, password, 'PLAIN');
        } else if (state === 'auth-user') {
          pendingUser = Buffer.from(line, 'base64').toString('utf8');
          state = 'auth-pass';
          say('334 UGFzc3dvcmQ6');
        } else if (state === 'auth-pass') {
          state = 'command';
          login(pendingUser, Buffer.from(line, 'base64').toString('utf8'), 'LOGIN');
        } else command(line);
      }
    };

    if (failure === 'hang') return;
    if (failure === 'greeting') {
      say('554 5.3.2 Service not available');
      socket.end();
      return;
    }
    say('220 stand-in.example.org ESMTP');
    if (failure === 'close') {
      socket.destroy();
      return;
    }
    socket.on('data', onData);
  }
}
