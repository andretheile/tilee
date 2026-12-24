// A world with a provider of identities (oidc-stand-in.ts), at which people sign in instead of with a
// password. The browsers follow its way back to the server by hand, so that a test can change what they
// send, as a hostile client does.

import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from './folders.ts';
import { createMailWorld, PASSWORD, type Browser, type MailWorld, type MailWorldOptions } from './mail-world.ts';
import { OidcStandIn } from './oidc-stand-in.ts';

/** Where the browser was sent by the way back, and with which cookies. */
export interface Back {
  /** The path that the redirect names; null for anything but a redirect. */
  location: string | null;
  cookies: string[];
}

/** One entry of the operator's file. */
export type Provider = ReturnType<OidcStandIn['provider']>;

export interface OidcWorld extends MailWorld {
  /** The provider `example`, "Example ID". */
  provider: OidcStandIn;
  /** `other`, "Other ID". */
  other: OidcStandIn;
  /** The path of the file that names them, for a restart with others in it. */
  offers(...providers: Provider[]): Promise<string>;
  /** The provider sends the browser back with what the person did there. */
  returns(browser: Browser, back: string): Promise<Back>;
  /** Somebody signs in at the provider as `subject`, in a new browser unless one is given; `body` goes with the start. */
  signsIn(subject: string, options?: { browser?: Browser; body?: Record<string, unknown>; at?: 'example' | 'other' }): Promise<Back & { browser: Browser }>;
  /** A person with a password adds the provider in their settings. */
  adds(browser: Browser, subject: string): Promise<Back>;
}

export interface OidcWorldOptions extends MailWorldOptions {
  /** The operator believes the addresses that `example` reports as verified. */
  mailProven?: boolean;
  /** Without mail. */
  mail?: false;
}

/** The settings that take the mail away. */
const NO_MAIL = Object.fromEntries(['MAIL_FROM', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_TLS', 'SMTP_USER', 'SMTP_PASSWORD_FILE', 'MAIL_PER_HOUR'].map((name) => [name, undefined]));

export async function createOidcWorld({ mailProven = false, mail, env, waits, ...options }: OidcWorldOptions = {}): Promise<OidcWorld> {
  const [provider, other] = [await OidcStandIn.start(), await OidcStandIn.start()];
  const folder = await tempDir('tilee-oidc-');
  let files = 0;
  const offers = async (...providers: Provider[]): Promise<string> => {
    const file = path.join(folder, `oidc-${++files}.json`);
    fs.writeFileSync(file, JSON.stringify({ providers }));
    return file;
  };
  const world = await createMailWorld({
    ...options,
    waits: { oidc: 500, ...waits },
    env: { ...(mail === false ? NO_MAIL : {}), OIDC_FILE: await offers({ ...provider.provider(), mailProven }, other.provider('other', 'Other ID')), ...env },
  });
  // Their clocks go with the server's.
  let ahead = 0;
  const pass = world.pass.bind(world);
  world.pass = async (ms) => {
    const now = await pass(ms);
    ahead = now - Date.now();
    return now;
  };
  await world.now();
  for (const each of [provider, other]) each.now = () => Date.now() + ahead;

  const close = world.close.bind(world);
  const returns = async (browser: Browser, back: string): Promise<Back> => {
    const answer = await browser.request('GET', back);
    await answer.body?.cancel();
    return { location: answer.status === 302 ? answer.headers.get('location') : null, cookies: answer.headers.getSetCookie() };
  };
  const goes = async (standIn: OidcStandIn, subject: string, browser: Browser, start: string, body: Record<string, unknown>): Promise<Back> => {
    standIn.subject = subject;
    const started = await browser.api('POST', start, body);
    if (started.status !== 200) throw new Error(`${start} answered ${started.status} ${started.text}`);
    return returns(browser, await standIn.visit(started.body.url));
  };
  return Object.assign(world, {
    provider,
    other,
    offers,
    returns,
    async signsIn(subject: string, { browser = world.browser(), body = {}, at = 'example' }: { browser?: Browser; body?: Record<string, unknown>; at?: 'example' | 'other' } = {}) {
      return { ...(await goes(at === 'example' ? provider : other, subject, browser, `/api/signin/oidc/${at}`, { purpose: 'signin', ...body })), browser };
    },
    adds: (browser: Browser, subject: string) => goes(provider, subject, browser, '/api/me/identities/example', { password: PASSWORD }),
    async close() {
      await close();
      for (const each of [provider, other]) await each.close();
    },
  });
}

/** From now on the provider says this address of whoever signs in there. */
export function saysAddress(provider: OidcStandIn, email: string, verified: unknown = true): void {
  provider.claims = (claims) => ({ ...claims, email, email_verified: verified });
}

/** Where a sign-in ends that did not succeed. */
export const failed = (code: string): string => `/?signin=${code}`;
