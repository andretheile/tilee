// A world with mail set up: the stand-in relay (smtp-stand-in.ts) as its relay, its password in a file, and
// browsers that keep their cookies and come from an address of their own.

import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from './folders.ts';
import type { HostileRelay } from './hostile-relay.ts';
import { reachOf } from './reach.ts';
import { RELAY_PASSWORD, RELAY_USER, StandInRelay, type ReceivedMail, type StandInRelayOptions } from './smtp-stand-in.ts';
import { createWorld, type Answer, type World, type WorldOptions } from './world.ts';

export const PASSWORD = 'correct horse battery staple';

/** A browser: it keeps the cookies the server sets and sends them back, from its own address. */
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
    const cookie: Record<string, string> = this.cookies.size > 0 && !('cookie' in headers) ? { cookie: this.cookieHeader } : {};
    const res = await this.#world.request(method, url, { body, headers: { ...cookie, ...headers }, from: this.address });
    this.#keep(res);
    return res;
  }

  async api<T = any>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer<T>> {
    const cookie: Record<string, string> = this.cookies.size > 0 && !('cookie' in headers) ? { cookie: this.cookieHeader } : {};
    const answer = await this.#world.api<T>(method, url, { body, headers: { ...cookie, ...headers }, from: this.address });
    this.#keep(answer);
    return answer;
  }

  #keep({ headers }: { headers: Headers }): void {
    for (const raw of headers.getSetCookie()) {
      const [pair = '', ...attributes] = raw.split(';');
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!value || attributes.some((a) => /^\s*max-age=0\s*$/i.test(a))) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
}

export interface MailWorld extends World {
  relay: StandInRelay;
  passwordFile: string;
  /** A new browser with no cookie, from an address of its own. */
  browser(): Browser;
  /** An account with a real password (and an address, if given), as made long ago. */
  person(handle: string, address?: string): Promise<void>;
  /** A browser signed in as `handle` with its password. */
  signedIn(handle: string, login?: string): Promise<Browser>;
  /** Waits until the server has decided and sent what it queued, and returns the relay's mails to `address`. */
  mailsTo(address: string): Promise<ReceivedMail[]>;
  /** The newest of them with this subject. Mails go out side by side, so one that was sent before may have come after it. */
  mailTo(address: string, subject: string): Promise<ReceivedMail>;
  /** The 8 digits of the newest code mail to an address. */
  codeTo(address: string): Promise<string>;
}

export interface MailWorldOptions extends WorldOptions {
  relay?: StandInRelayOptions;
  /** The relay that the server is told to use in place of the stand-in. It ends with the world. */
  through?: HostileRelay;
}

let addresses = 0;

export async function createMailWorld({ relay: how, through, env, reach, ...options }: MailWorldOptions = {}): Promise<MailWorld> {
  const relay = await StandInRelay.start(how);
  const secrets = await tempDir('tilee-mail-secret-');
  const passwordFile = path.join(secrets, 'smtp-password');
  fs.writeFileSync(passwordFile, `${RELAY_PASSWORD}\n`, { mode: 0o600 });
  // Open registration needs a privacy notice.
  const privacyFile = path.join(secrets, 'privacy.md');
  if (env?.REGISTRATION === 'open') fs.writeFileSync(privacyFile, 'What this server keeps of you.\n');
  const trust = reach ?? reachOf('', {});
  const used = through ?? relay;
  let world: World;
  try {
    world = await createWorld({
      ...options,
      reach: { ...trust, authority: `${trust.authority}\n${used.certificate.cert}` },
      env: {
        APP_NAME: 'Example',
        MAIL_FROM: 'Example <no-reply@example.org>',
        SMTP_HOST: used.host,
        SMTP_PORT: String(used.port),
        SMTP_TLS: relay.mode,
        SMTP_USER: RELAY_USER,
        SMTP_PASSWORD_FILE: passwordFile,
        MAIL_PER_HOUR: '1000',
        ...(env?.REGISTRATION === 'open' ? { PRIVACY_FILE: privacyFile } : {}),
        ...env,
      },
    });
  } catch (error) {
    await relay.close();
    await through?.close();
    throw error;
  }
  const close = world.close.bind(world);
  const extended: MailWorld = Object.assign(world, {
    relay,
    passwordFile,
    browser: () => {
      addresses += 1;
      return new Browser(world, `198.51.${(addresses >> 8) & 255}.${addresses & 255}`);
    },
    person: (handle: string, address?: string) => world.addUser(handle, `${handle[0]!.toUpperCase()}${handle.slice(1)}`, { password: PASSWORD, address }),
    async signedIn(handle: string, login = handle) {
      const browser = extended.browser();
      const res = await browser.api('POST', '/api/session', { login, password: PASSWORD });
      if (res.status !== 200) throw new Error(`could not sign ${handle} in: ${res.status} ${res.text}`);
      return browser;
    },
    async mailsTo(address: string) {
      await world.settled();
      return relay.to(address);
    },
    async mailTo(address: string, subject: string) {
      const mails = await extended.mailsTo(address);
      const mail = mails.findLast((mail) => mail.subject === subject);
      if (!mail) throw new Error(`no mail "${subject}" to ${address}, only: ${mails.map((mail) => mail.subject).join(', ')}`);
      return mail;
    },
    codeTo: async (address: string) => codeIn((await extended.mailsTo(address)).findLast(({ subject }) => CODE.test(subject))),
    async close() {
      try {
        for (const { subject, text } of relay.mails) world.noNumberIn(`${subject}\n${text}`, 'a mail');
      } finally {
        await close();
        await relay.close();
        await through?.close();
      }
    },
  });
  return extended;
}

const CODE = /^(\d{4}) (\d{4}) /;
/** The 8 digits of a code mail's subject. */
export function codeIn(mail: ReceivedMail | undefined): string {
  const match = CODE.exec(mail?.subject ?? '');
  if (!match) throw new Error(`not a code mail: ${mail?.subject}`);
  return `${match[1]}${match[2]}`;
}
