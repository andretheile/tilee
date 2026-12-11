// A small SMTP client of the hub's own: one relay, always over TLS, always
// with a login, one message per connection. It does EHLO, STARTTLS (port 587) or TLS from the first
// byte (port 465), AUTH PLAIN or LOGIN, MAIL FROM, RCPT TO, DATA and QUIT, and nothing else, with
// Node's own `net` and `tls`: no library, so that nothing the hub does not use can be reached.
//
// - Plain connections are never used: with `starttls`, a relay that does not offer STARTTLS, or
//   answers it with anything but 220, ends the connection before the login. Whatever the relay sent
//   after its 220 and before TLS began is a sign of someone in between and ends it too.
// - The certificate is checked against the system's authorities and SMTP_HOST (rejectUnauthorized
//   and the name check of `tls`), with TLS 1.2 at least.
// - Replies are read with limits (a line of 2,000 bytes, 100 lines, every step within the time
//   limit), so that a relay cannot keep the hub busy or fill its memory.
// - An error says the step, the relay's reply code and Node's error code; it never carries the
//   relay's text, which may hold the address, so that a log line made from it never does either.
//   Only `mail-test` (admin-commands) prints the text, to the administrator who typed the address.

import net from 'node:net';
import tls from 'node:tls';

export type SmtpTls = 'starttls' | 'tls';

export interface SmtpSettings {
  host: string;
  port: number;
  tls: SmtpTls;
  user: string;
  /** Read at every connection, so that a new password needs no restart. */
  password: () => string;
  /** The name the hub gives itself in EHLO: PUBLIC_ORIGIN's host. */
  clientName: string;
  /** Further authorities to trust, for the tests' stand-in relay; none on a server. */
  ca?: string | Buffer | (string | Buffer)[];
  /** How long each step may take, from connecting to the last reply. */
  timeoutMs?: number;
}

/** A reply of the relay: its code, its enhanced status code (`5.7.8`) if any, and its lines. */
export interface SmtpReply {
  code: number;
  enhanced: string | null;
  lines: string[];
}

type SmtpStage = 'connect' | 'greeting' | 'ehlo' | 'starttls' | 'tls' | 'auth' | 'mail' | 'rcpt' | 'data' | 'message';

/** A step that failed: where, the relay's reply if it gave one, and Node's error code if any. */
export class SmtpError extends Error {
  readonly stage: SmtpStage;
  readonly reply: SmtpReply | null;
  /** Node's code (ECONNREFUSED, ETIMEDOUT, ERR_TLS_CERT_ALTNAME_INVALID…) or one of this file's. */
  readonly reason: string;

  constructor(stage: SmtpStage, reason: string, reply: SmtpReply | null = null) {
    super(`smtp ${stage}: ${reply ? `${reply.code}${reply.enhanced ? ` ${reply.enhanced}` : ''}` : reason}`);
    this.stage = stage;
    this.reply = reply;
    this.reason = reason;
  }

  /** What a log may say: the step and the code, never the relay's text. */
  get short(): string {
    return this.reply ? `${this.stage} ${this.reply.code}${this.reply.enhanced ? ` ${this.reply.enhanced}` : ''}` : `${this.stage} ${this.reason}`;
  }
}

export const SMTP_TIMEOUT_MS = 20_000;
const MAX_LINE = 2000;
const MAX_LINES = 100;

/** One connection to the relay, with a reader of replies. */
class Connection {
  #socket: net.Socket;
  #buffer = '';
  #waiting: ((error: Error | null) => void) | null = null;
  #failed: Error | null = null;
  readonly #timeoutMs: number;

  constructor(socket: net.Socket, timeoutMs: number) {
    this.#socket = socket;
    this.#timeoutMs = timeoutMs;
    this.#attach(socket);
  }

  #attach(socket: net.Socket): void {
    // Decoded here rather than with setEncoding, which would stay on the plain socket under TLS.
    socket.on('data', (chunk: Buffer) => {
      this.#buffer += chunk.toString('latin1');
      if (this.#buffer.length > MAX_LINE * MAX_LINES) this.#fail(new Error('reply_too_long'));
      this.#wake(null);
    });
    socket.on('error', (error) => this.#fail(error));
    socket.on('close', () => this.#fail(Object.assign(new Error('the relay closed the connection'), { code: 'ECONNRESET' })));
  }

  #fail(error: Error): void {
    this.#failed ??= error;
    this.#wake(this.#failed);
  }

  #wake(error: Error | null): void {
    const waiting = this.#waiting;
    this.#waiting = null;
    waiting?.(error);
  }

  /** Waits for more data, an error or the time limit. */
  #more(deadline: number): Promise<void> {
    if (this.#failed) return Promise.reject(this.#failed);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting = null;
        reject(Object.assign(new Error('the relay did not answer in time'), { code: 'ETIMEDOUT' }));
      }, Math.max(1, deadline - Date.now()));
      this.#waiting = (error) => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
    });
  }

  /** The next complete reply: lines `250-…` up to `250 …`. */
  async reply(stage: SmtpStage): Promise<SmtpReply> {
    const deadline = Date.now() + this.#timeoutMs;
    const lines: string[] = [];
    for (;;) {
      const end = this.#buffer.indexOf('\n');
      if (end === -1) {
        if (this.#buffer.length > MAX_LINE) throw new SmtpError(stage, 'reply_too_long');
        try {
          await this.#more(deadline);
        } catch (error) {
          throw new SmtpError(stage, codeOf(error));
        }
        continue;
      }
      const line = this.#buffer.slice(0, end).replace(/\r$/, '');
      this.#buffer = this.#buffer.slice(end + 1);
      if (line.length > MAX_LINE) throw new SmtpError(stage, 'reply_too_long');
      const match = /^(\d{3})([ -]|$)(.*)$/.exec(line);
      if (!match) throw new SmtpError(stage, 'not_smtp');
      lines.push(line);
      if (lines.length > MAX_LINES) throw new SmtpError(stage, 'reply_too_long');
      if (match[2] !== '-') {
        const code = Number(match[1]);
        if (lines.some((l) => l.slice(0, 3) !== match[1])) throw new SmtpError(stage, 'not_smtp');
        const enhanced = /^([245]\.\d{1,3}\.\d{1,3})\b/.exec(match[3] ?? '')?.[1] ?? null;
        return { code, enhanced, lines };
      }
    }
  }

  /** Whether anything arrived that no command asked for. */
  get unread(): boolean {
    return this.#buffer.length > 0;
  }

  write(text: string): void {
    this.#socket.write(text, 'latin1');
  }

  writeBytes(bytes: Buffer): void {
    this.#socket.write(bytes);
  }

  /** Sends a command and reads its reply, which must have one of `expect`'s codes. */
  async command(stage: SmtpStage, line: string, expect: readonly number[]): Promise<SmtpReply> {
    this.write(`${line}\r\n`);
    const reply = await this.reply(stage);
    if (!expect.includes(reply.code)) throw new SmtpError(stage, 'refused', reply);
    return reply;
  }

  /** Starts TLS on this connection (STARTTLS) and reads on with the encrypted socket. */
  async upgrade(settings: SmtpSettings, signal?: AbortSignal): Promise<void> {
    const plain = this.#socket;
    plain.removeAllListeners('data');
    plain.removeAllListeners('error');
    plain.removeAllListeners('close');
    const secure = await secureSocket(settings, plain, this.#timeoutMs, signal);
    this.#socket = secure;
    this.#buffer = '';
    this.#attach(secure);
  }

  /** Ends the connection; resolves once it is closed (at most a second later), so that a place counts until then. */
  end(): Promise<void> {
    const socket = this.#socket;
    return new Promise((resolve) => {
      if (socket.destroyed) return resolve();
      const timer = setTimeout(() => {
        socket.destroy();
        resolve();
      }, 1000);
      timer.unref();
      socket.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.end();
    });
  }

  destroy(): void {
    this.#socket.destroy();
  }
}

function codeOf(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (typeof code === 'string' && /^[A-Z0-9_]{2,60}$/.test(code)) return code;
  const message = (error as Error | undefined)?.message ?? '';
  return message === 'reply_too_long' ? 'reply_too_long' : 'error';
}

/** TLS on `socket` (STARTTLS) or a new TLS connection (port 465), with the certificate checked. */
function secureSocket(settings: SmtpSettings, socket: net.Socket | null, timeoutMs: number, signal?: AbortSignal): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const options: tls.ConnectionOptions = {
      host: settings.host,
      port: settings.port,
      // SNI only for a name; the certificate's name is checked against the host either way.
      servername: net.isIP(settings.host) ? undefined : settings.host,
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
      ...(settings.ca ? { ca: settings.ca } : {}),
      ...(socket ? { socket } : {}),
    };
    const secure = tls.connect(options);
    const timer = setTimeout(() => {
      secure.destroy();
      reject(new SmtpError('tls', 'ETIMEDOUT'));
    }, timeoutMs);
    const aborted = () => {
      clearTimeout(timer);
      secure.destroy();
      reject(new SmtpError(socket ? 'tls' : 'connect', 'aborted'));
    };
    signal?.addEventListener('abort', aborted, { once: true });
    secure.once('secureConnect', () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', aborted);
      if (!secure.authorized) {
        secure.destroy();
        reject(new SmtpError('tls', String(secure.authorizationError ?? 'unauthorized')));
        return;
      }
      resolve(secure);
    });
    secure.once('error', (error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', aborted);
      secure.destroy();
      reject(new SmtpError(socket ? 'tls' : 'connect', codeOf(error)));
    });
  });
}

function plainSocket(settings: SmtpSettings, timeoutMs: number, signal?: AbortSignal): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: settings.host, port: settings.port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new SmtpError('connect', 'ETIMEDOUT'));
    }, timeoutMs);
    const aborted = () => {
      clearTimeout(timer);
      socket.destroy();
      reject(new SmtpError('connect', 'aborted'));
    };
    signal?.addEventListener('abort', aborted, { once: true });
    socket.once('connect', () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', aborted);
      socket.removeAllListeners('error');
      resolve(socket);
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', aborted);
      socket.destroy();
      reject(new SmtpError('connect', codeOf(error)));
    });
  });
}

/** The extensions of an EHLO reply, upper case: `AUTH PLAIN LOGIN`, `STARTTLS`, `SIZE 1000`. */
function extensions(reply: SmtpReply): string[] {
  return reply.lines.slice(1).map((line) => line.slice(4).trim().toUpperCase());
}

function authMethods(reply: SmtpReply): Set<string> {
  const methods = new Set<string>();
  for (const extension of extensions(reply)) {
    const match = /^AUTH[ =](.*)$/.exec(extension);
    if (match) for (const method of match[1]!.split(/\s+/)) if (method) methods.add(method);
  }
  return methods;
}

/**
 * Connects, starts TLS, says EHLO and logs in. The open connection, for a message or for QUIT.
 * Every failure ends the connection and throws an SmtpError.
 */
/** What a caller hears of a connection's course, and how it ends it early. */
interface SmtpHooks {
  /** The relay took the login. */
  loggedIn?: () => void;
  /** The end of the message is about to go: from now on the relay may have it. */
  ending?: () => void;
  /** Ends the connection at once, whatever step it is at (the hub stops). */
  signal?: AbortSignal;
}

async function open(settings: SmtpSettings, hooks: SmtpHooks = {}): Promise<Connection> {
  const timeoutMs = settings.timeoutMs ?? SMTP_TIMEOUT_MS;
  let password: string;
  try {
    password = settings.password();
  } catch (error) {
    throw new SmtpError('auth', `password_file_${codeOf(error)}`);
  }
  const signal = hooks.signal;
  if (signal?.aborted) throw new SmtpError('connect', 'aborted');
  const socket = settings.tls === 'tls' ? await secureSocket(settings, null, timeoutMs, signal) : await plainSocket(settings, timeoutMs, signal);
  const connection = new Connection(socket, timeoutMs);
  // Ended early: whatever waits for the relay fails at once.
  signal?.addEventListener('abort', () => connection.destroy(), { once: true });
  try {
    const greeting = await connection.reply('greeting');
    if (greeting.code !== 220) throw new SmtpError('greeting', 'refused', greeting);
    const ehlo = `EHLO ${settings.clientName}`;
    let hello = await connection.command('ehlo', ehlo, [250]);
    if (settings.tls === 'starttls') {
      // Never in plain: without STARTTLS there is no login and no message.
      if (!extensions(hello).some((extension) => extension === 'STARTTLS')) throw new SmtpError('starttls', 'no_starttls');
      await connection.command('starttls', 'STARTTLS', [220]);
      // What came after the 220 came before TLS: whoever sent it could also forge what follows.
      if (connection.unread) throw new SmtpError('starttls', 'data_before_tls');
      await connection.upgrade(settings, signal);
      hello = await connection.command('ehlo', ehlo, [250]);
    }
    const methods = authMethods(hello);
    if (methods.has('PLAIN')) {
      await connection.command('auth', `AUTH PLAIN ${Buffer.from(`\0${settings.user}\0${password}`, 'utf8').toString('base64')}`, [235]);
    } else if (methods.has('LOGIN')) {
      await connection.command('auth', 'AUTH LOGIN', [334]);
      await connection.command('auth', Buffer.from(settings.user, 'utf8').toString('base64'), [334]);
      await connection.command('auth', Buffer.from(password, 'utf8').toString('base64'), [235]);
    } else {
      throw new SmtpError('auth', 'no_auth_method');
    }
    hooks.loggedIn?.();
    return connection;
  } catch (error) {
    connection.destroy();
    throw error instanceof SmtpError ? error : new SmtpError('connect', codeOf(error));
  }
}

/** Ends a session politely; a relay that does not answer QUIT changes nothing. */
async function quit(connection: Connection): Promise<void> {
  try {
    connection.write('QUIT\r\n');
    await Promise.race([connection.reply('message').catch(() => null), new Promise((resolve) => setTimeout(resolve, 2000).unref())]);
  } finally {
    await connection.end();
  }
}

/**
 * Connects, starts TLS, checks the certificate and logs in, without
 * sending anything. The relay's answer to the login.
 */
export async function checkRelay(settings: SmtpSettings, hooks: SmtpHooks = {}): Promise<void> {
  const connection = await open(settings, hooks);
  await quit(connection);
}

/**
 * Sends one message: the envelope's sender and one recipient, both plain ASCII addresses, and the
 * message as `buildMessage` makes it. The relay's reply to the message (250 and its queue id).
 */
export async function sendMessage(settings: SmtpSettings, envelope: { from: string; to: string }, message: string, hooks: SmtpHooks = {}): Promise<SmtpReply> {
  if (/[\s<>]/.test(envelope.from) || /[\s<>]/.test(envelope.to)) throw new SmtpError('mail', 'invalid_address');
  const connection = await open(settings, hooks);
  try {
    await connection.command('mail', `MAIL FROM:<${envelope.from}>`, [250]);
    await connection.command('rcpt', `RCPT TO:<${envelope.to}>`, [250, 251]);
    await connection.command('data', 'DATA', [354]);
    // Dot-stuffing (RFC 5321, 4.5.2), then the end of the data.
    const body = message.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
    hooks.ending?.();
    connection.writeBytes(Buffer.from(`${body.endsWith('\r\n') ? body : `${body}\r\n`}.\r\n`, 'latin1'));
    const reply = await connection.reply('message');
    if (reply.code !== 250) throw new SmtpError('message', 'refused', reply);
    await quit(connection);
    return reply;
  } catch (error) {
    connection.destroy();
    throw error;
  }
}

// --- the message ---------------------------------------------------------------------------------

/** A header's words as RFC 2047 encoded words when they are not plain ASCII, folded under 78 characters. */
export function encodeWords(text: string): string {
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  const words: string[] = [];
  let chunk = '';
  for (const char of text) {
    // 45 bytes of UTF-8 make 60 characters of base64, which fit one encoded word of at most 75.
    if (Buffer.byteLength(chunk + char, 'utf8') > 45) {
      words.push(chunk);
      chunk = '';
    }
    chunk += char;
  }
  if (chunk) words.push(chunk);
  return words.map((word) => `=?UTF-8?B?${Buffer.from(word, 'utf8').toString('base64')}?=`).join('\r\n ');
}

/** A display name for From: quoted when it holds special characters, encoded when it is not ASCII. */
function displayName(name: string): string {
  if (!/^[\x20-\x7e]*$/.test(name)) return encodeWords(name);
  return /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~ ]*$/.test(name) ? name : `"${name.replace(/["\\]/g, '\\$&')}"`;
}

/** Quoted-printable (RFC 2045) of UTF-8 text, with soft breaks before 76 characters. */
export function quotedPrintable(text: string): string {
  const out: string[] = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const bytes = Buffer.from(line, 'utf8');
    let encoded = '';
    let width = 0;
    for (let i = 0; i < bytes.length; i++) {
      const byte = bytes[i]!;
      const last = i === bytes.length - 1;
      const plain = (byte >= 33 && byte <= 126 && byte !== 61) || ((byte === 32 || byte === 9) && !last);
      const piece = plain ? String.fromCharCode(byte) : `=${byte.toString(16).toUpperCase().padStart(2, '0')}`;
      if (width + piece.length > 75) {
        encoded += '=\r\n';
        width = 0;
      }
      encoded += piece;
      width += piece.length;
    }
    out.push(encoded);
  }
  return out.join('\r\n');
}

/** RFC 5322's date: `Fri, 27 Nov 2026 10:42:00 +0000`. */
function mailDate(at: Date): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const two = (n: number) => String(n).padStart(2, '0');
  return `${days[at.getUTCDay()]}, ${at.getUTCDate()} ${months[at.getUTCMonth()]} ${at.getUTCFullYear()} ${two(at.getUTCHours())}:${two(at.getUTCMinutes())}:${two(at.getUTCSeconds())} +0000`;
}

interface MessageParts {
  from: { name: string; address: string };
  to: string;
  subject: string;
  /** Plain text; lines end in `\n`. */
  text: string;
  date: Date;
  /** A random part of the Message-ID. */
  id: string;
}

/**
 * The message as the relay gets it: plain UTF-8 text in quoted-printable, from MAIL_FROM, without a
 * reply address, marked as sent by a machine (RFC 3834) so that no
 * mailbox answers it with an absence notice.
 */
export function buildMessage(parts: MessageParts): string {
  const domain = parts.from.address.slice(parts.from.address.lastIndexOf('@') + 1);
  const from = parts.from.name ? `${displayName(parts.from.name)} <${parts.from.address}>` : parts.from.address;
  const headers = [
    `From: ${from}`,
    `To: <${parts.to}>`,
    `Subject: ${encodeWords(parts.subject)}`,
    `Date: ${mailDate(parts.date)}`,
    `Message-ID: <${parts.id}@${domain}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: quoted-printable',
    'Auto-Submitted: auto-generated',
  ];
  return `${headers.join('\r\n')}\r\n\r\n${quotedPrintable(parts.text)}\r\n`;
}
