// A server-mode hub with mail set up, for the browser tests of mail: the
// stand-in relay of the hub's own tests (e2e/api/support/smtp-stand-in.ts) runs in the test's process, the
// hub is told to trust its certificate, and the relay's password is in a file as on
// a server. No test ever reaches a real relay. Each browser comes from an address of its own (the
// hub believes X-Forwarded-For from loopback, support/hub.ts), so that the limits per client address
// count what one test does.

import fs from 'node:fs';
import path from 'node:path';
import type { Browser, BrowserContext } from '@playwright/test';
import { RELAY_PASSWORD, RELAY_USER, StandInRelay, type ReceivedMail } from '../api/support/smtp-stand-in.ts';
import { FakeRunner } from './fake-runner.ts';
import { startServerHub, type ServerHub } from './hub.ts';
import { skipFirstVisit, boardFiles, PASSWORD } from './server.ts';
import { tempFolder } from './temp.ts';

export interface MailHub {
  server: ServerHub;
  relay: StandInRelay;
  stop(): Promise<void>;
}

export const PRIVACY_TEXT = '# Privacy on this board\n\nWe keep your e-mail address to sign you in, and for nothing else.';

/**
 * Starts the stand-in relay and a hub that sends through it; with a privacy notice unless `privacy`
 * is null, and with the providers of `oidc` (startServerHub).
 */
export async function startMailHub(options: { privacy?: string | null; env?: Record<string, string>; oidc?: readonly object[] } = {}): Promise<MailHub> {
  const relay = await StandInRelay.start();
  const dir = tempFolder('pa-e2e-mail-');
  const ca = path.join(dir, 'relay.pem');
  fs.writeFileSync(ca, relay.certificate.cert);
  const password = path.join(dir, 'smtp-password');
  fs.writeFileSync(password, RELAY_PASSWORD, { mode: 0o600 });
  const env: Record<string, string> = {
    APP_NAME: 'Example',
    MAIL_FROM: 'Example <no-reply@example.org>',
    SMTP_HOST: relay.host,
    SMTP_PORT: String(relay.port),
    SMTP_USER: RELAY_USER,
    SMTP_PASSWORD_FILE: password,
    MAIL_PER_HOUR: '10000',
    ...options.env,
  };
  if (options.privacy !== null) {
    const notice = path.join(dir, 'privacy.md');
    fs.writeFileSync(notice, options.privacy ?? PRIVACY_TEXT);
    env.PRIVACY_FILE = notice;
  }
  const { hub, stop } = await startServerHub(env, { oidc: options.oidc, authority: ca });
  return {
    server: hub,
    relay,
    stop: async () => {
      await stop();
      await relay.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

let clients = 0;

/** An address of its own, for X-Forwarded-For. */
function clientAddress(): string {
  clients += 1;
  return `198.19.${(clients >> 8) & 255}.${clients & 255}`;
}

/** A browser of its own, coming from an address of its own; a phone unless `desktop`. */
export function newBrowserContext(browser: Browser, server: ServerHub, options: Parameters<Browser['newContext']>[0] = {}): Promise<BrowserContext> {
  return browser.newContext({
    baseURL: server.url,
    viewport: { width: 390, height: 844 },
    extraHTTPHeaders: { 'x-forwarded-for': clientAddress() },
    ...options,
  });
}

/** The 8 digits of a code mail. */
export function codeOf(mail: ReceivedMail | undefined): string {
  const match = /^(\d{4}) (\d{4}) /.exec(mail?.subject ?? '');
  if (!match) throw new Error(`not a code mail: ${mail?.subject ?? 'none'}`);
  return `${match[1]}${match[2]}`;
}

/** Waits for the `count`-th mail to `address` and returns it. */
export async function nthMail(relay: StandInRelay, address: string, count: number, timeoutMs = 5000): Promise<ReceivedMail> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const mails = relay.to(address);
    if (mails.length >= count) return mails[count - 1]!;
    if (Date.now() > deadline) throw new Error(`${address} got ${mails.length} of ${count} mails`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** A request as a browser of its own would send it, keeping the cookies it gets. */
class Jar {
  readonly cookies = new Map<string, string>();
  readonly forwarded = clientAddress();
  readonly server: ServerHub;

  constructor(server: ServerHub) {
    this.server = server;
  }

  async send(method: string, url: string, body?: unknown): Promise<{ status: number; body: any }> {
    const res = await fetch(`${this.server.url}${url}`, {
      method,
      headers: {
        'content-type': 'application/json',
        origin: this.server.url,
        'x-forwarded-for': this.forwarded,
        cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const raw of res.headers.getSetCookie()) {
      const [pair = ''] = raw.split(';');
      const [name = '', value = ''] = pair.split('=');
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    return { status: res.status, body: await res.json().catch(() => null) };
  }
}

/**
 * An account made with a mail address: an invitation, the address, its code, then name,
 * handle and password. It sees its board at once (no first visit ahead), with a board its fake runner
 * committed. Without `keepAddress`, the administrator then removes the address, as for an account
 * made before mail.
 */
export async function registered(mail: MailHub, handle: string, address: string, options: { keepAddress?: boolean } = {}): Promise<FakeRunner> {
  const { server, relay } = mail;
  const jar = new Jar(server);
  const invite = server.admin('invite').split('/').at(-1);
  const before = relay.to(address).length;
  const started = await jar.send('POST', '/api/codes', { purpose: 'signup', invite, address });
  if (started.status !== 202) throw new Error(`no code for ${address}: ${started.status} ${JSON.stringify(started.body)}`);
  const code = codeOf(await nthMail(relay, address, before + 1));
  if ((await jar.send('POST', '/api/codes/current/verify', { code })).status !== 200) throw new Error('the code was refused');
  for (let attempt = 0; ; attempt++) {
    const made = await jar.send('POST', '/api/signup', { handle, name: handle, password: PASSWORD });
    if (made.status === 201) break;
    // At most two passwords are hashed at once: wait for a turn.
    if (made.status !== 429 || attempt > 20) throw new Error(`could not make ${handle}: ${made.status} ${JSON.stringify(made.body)}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  skipFirstVisit(server, handle);
  if (!options.keepAddress) server.admin('remove-address', handle);
  const runner = new FakeRunner(server.url, server.admin('workspace-token', handle));
  await runner.commit('Initial board', boardFiles(1));
  return runner;
}

/** An account opened by open sign-up, in a browser of its own that is closed again: it takes a place. */
export async function opened(browser: Browser, mail: MailHub, handle: string): Promise<void> {
  const context = await newBrowserContext(browser, mail.server);
  try {
    const address = `${handle}@example.org`;
    const send = async (path: string, data: unknown) => {
      const res = await context.request.post(`${mail.server.url}${path}`, { data, headers: { origin: mail.server.url } });
      return { status: res.status(), body: await res.json().catch(() => null) };
    };
    if ((await send('/api/codes', { purpose: 'signup', address, language: 'en' })).status !== 202) throw new Error(`no code for ${address}`);
    const code = codeOf(await nthMail(mail.relay, address, 1));
    if ((await send('/api/codes/current/verify', { code })).status !== 200) throw new Error('the code was refused');
    for (let attempt = 0; ; attempt++) {
      const made = await send('/api/signup', { handle, name: handle, password: PASSWORD, language: 'en' });
      if (made.status === 201) break;
      // At most two passwords are hashed at once: wait for a turn.
      if (made.status !== 429 || attempt > 20) throw new Error(`could not open ${handle}: ${made.status} ${JSON.stringify(made.body)}`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  } finally {
    await context.close();
  }
}
