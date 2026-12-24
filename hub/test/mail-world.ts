// A server-mode hub with mail set up, for the tests of mail and codes:
// the stand-in relay (smtp-stand-in.ts) as its relay, its password in a file, a clock the tests move,
// and browsers that keep their cookies and come from an address of their own.

import fs from 'node:fs';
import path from 'node:path';
import { parseAddress, parseMailbox } from '../src/addresses.ts';
import type { HubConfig } from '../src/config.ts';
import type { HubOptions } from '../src/hub.ts';
import type { MailSettings } from '../src/mail.ts';
import { hashPassword } from '../src/secrets.ts';
import { createInvite, idFor, tempDir } from './helpers.ts';
import { RELAY_PASSWORD, RELAY_USER, StandInRelay, type ReceivedMail, type StandInRelayOptions } from './smtp-stand-in.ts';
import { noNumberIn } from './numbers.ts';
import { BASE, createWorld, type World } from './world.ts';

export const PASSWORD = 'correct horse battery staple';

/** A clock the tests move; it starts at the real time. */
export interface Clock {
  now: number;
  advance(ms: number): void;
}

/** A browser: it keeps the cookies the hub sets and sends them back, from its own client address. */
export class Browser {
  readonly cookies = new Map<string, string>();
  readonly #world: World;
  readonly address: string;

  constructor(world: World, address: string) {
    this.#world = world;
    this.address = address;
  }

  get cookieHeader(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  async request(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    const sent = new Headers(headers);
    if (body !== undefined) sent.set('content-type', 'application/json');
    if (this.cookies.size > 0 && !sent.has('cookie')) sent.set('cookie', this.cookieHeader);
    if (method !== 'GET' && !sent.has('origin')) sent.set('origin', this.#world.hub.config.publicOrigin);
    const res = await this.#world.hub.shellApp.request(
      `${BASE}${url}`,
      { method, headers: sent, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) },
      { incoming: { socket: { remoteAddress: this.address } } },
    );
    for (const raw of res.headers.getSetCookie()) {
      const [pair = '', ...attributes] = raw.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!value || attributes.some((a) => /^\s*max-age=0\s*$/i.test(a))) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return res;
  }

  async api<T = any>(method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; body: T; headers: Headers }> {
    const res = await this.request(method, url, body, headers);
    const text = await res.text();
    noNumberIn(this.#world.hub, text, `the answer to ${method} ${url}`);
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON.
    }
    return { status: res.status, body: parsed as T, headers: res.headers };
  }
}

export interface MailWorld extends World {
  relay: StandInRelay;
  clock: Clock;
  passwordFile: string;
  /** A new browser with no cookie, from an address of its own. */
  browser(): Browser;
  /** An account with a real password (and an address, if given), as made long ago. */
  person(handle: string, address?: string): Promise<void>;
  /** A browser signed in as `handle` with its password. */
  signedIn(handle: string, login?: string): Promise<Browser>;
  /** Waits until the hub has decided and sent what it queued, and returns the relay's mails to `address`. */
  mailsTo(address: string): Promise<ReceivedMail[]>;
  /** Lets every lookup after an answer run, and the queue empty. */
  settle(): Promise<void>;
}

export interface MailWorldOptions {
  config?: Partial<HubConfig>;
  mail?: Partial<MailSettings>;
  relay?: StandInRelayOptions;
  hub?: HubOptions;
  /** The privacy notice's text: a file is made for it. */
  privacy?: string | null;
}

let addresses = 0;

export async function createMailWorld(options: MailWorldOptions = {}): Promise<MailWorld> {
  const relay = await StandInRelay.start(options.relay);
  const secrets = await tempDir('hub-mail-secret-');
  const passwordFile = path.join(secrets, 'smtp-password');
  fs.writeFileSync(passwordFile, `${RELAY_PASSWORD}\n`, { mode: 0o600 });
  let privacyFile: string | null = null;
  if (options.privacy) {
    privacyFile = path.join(secrets, 'privacy.md');
    fs.writeFileSync(privacyFile, options.privacy);
  }
  const clock: Clock = {
    now: Date.now(),
    advance(ms) {
      this.now += ms;
    },
  };
  const mail: MailSettings = {
    from: parseMailbox('Example <no-reply@example.org>')!,
    host: relay.host,
    port: relay.port,
    tls: relay.mode,
    user: RELAY_USER,
    passwordFile,
    perHour: 1000,
    adminMail: null,
    ...options.mail,
  };
  const world = await createWorld({
    routineTickMs: 0,
    now: () => clock.now,
    mailCa: relay.certificate.cert,
    ...options.hub,
    config: { appName: 'Example', mail, privacyFile, ...options.config },
  });
  const server = () => world.hub.context.server!;
  const settle = async () => {
    // The lookups after an answer run on a timer of 0; then the queue sends.
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    await server().mail?.idle();
  };
  const close = world.close.bind(world);
  const extended: MailWorld = Object.assign(world, {
    relay,
    clock,
    passwordFile,
    browser: () => {
      addresses += 1;
      return new Browser(world, `198.51.${(addresses >> 8) & 255}.${addresses & 255}`);
    },
    async person(handle: string, address?: string) {
      const accounts = server().accounts;
      const made = accounts.acceptInvite(createInvite(accounts, null), { handle, name: `${handle[0]!.toUpperCase()}${handle.slice(1)}`, password: await hashPassword(PASSWORD) });
      if (!made.ok) throw new Error(`could not make ${handle}: ${made.reason}`);
      if (address) {
        const stored = accounts.setAddress(idFor(handle), parseAddress(address)!);
        if (!stored.ok) throw new Error(`could not give ${handle} ${address}: ${stored.reason}`);
      }
    },
    async signedIn(handle: string, login = handle) {
      const browser = extended.browser();
      const res = await browser.api('POST', '/api/session', { login, password: PASSWORD });
      if (res.status !== 200) throw new Error(`could not sign ${handle} in: ${res.status} ${JSON.stringify(res.body)}`);
      return browser;
    },
    async mailsTo(address: string) {
      await settle();
      return relay.to(address);
    },
    settle,
    async close() {
      try {
        for (const { subject, text } of relay.mails) noNumberIn(world.hub, `${subject}\n${text}`, 'a mail');
      } finally {
        await close();
        await relay.close();
      }
    },
  });
  return extended;
}

/** The 8 digits of a code mail's subject. */
export function codeIn(mail: ReceivedMail | undefined): string {
  const match = /^(\d{4}) (\d{4}) /.exec(mail?.subject ?? '');
  if (!match) throw new Error(`not a code mail: ${mail?.subject}`);
  return `${match[1]}${match[2]}`;
}
