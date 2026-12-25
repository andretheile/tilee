// A world where people sign in with passkeys, with a software authenticator in place of a browser
// (soft-authenticator.ts), which sends whatever a test makes it send, as a hostile client does.

import { expect } from 'vitest';
import { createMailWorld, PASSWORD, type Browser, type MailWorld, type MailWorldOptions } from './mail-world.ts';
import { SoftAuthenticator, type RegisterOverrides, type SignInOverrides, type SoftCredential } from './soft-authenticator.ts';
import type { Answer } from './world.ts';

export interface PasskeyWorld extends MailWorld {
  /** Somebody with a password, signed in in a browser of their own, and the device that will keep their passkeys. */
  owner(handle: string, address?: string): Promise<{ browser: Browser; device: SoftAuthenticator }>;
  /** The first step of adding one: the options for the device. Without `body`, with the right password. */
  startsAdding(browser: Browser, body?: Record<string, unknown>): Promise<Answer<any>>;
  /** Adds one as the page does: the password, the device, the name. `sent` changes what the device says. */
  adds(browser: Browser, device: SoftAuthenticator, sent?: RegisterOverrides, name?: string): Promise<Answer<any>>;
  /** Signs in in `browser`, a new one unless one is given, with the device's last passkey unless one is named. */
  signsIn(device: SoftAuthenticator, sent?: SignInOverrides, how?: { browser?: Browser; credential?: SoftCredential }): Promise<Answer<any>>;
  /** The passkeys of the person who is signed in there, as their settings list them. */
  passkeysOf(browser: Browser): Promise<{ id: string; name: string; [more: string]: unknown }[]>;
}

export async function createPasskeyWorld({ env, ...options }: MailWorldOptions = {}): Promise<PasskeyWorld> {
  const world = await createMailWorld({ ...options, env: { PASSKEYS: 'on', ...env } });
  const fine = (answer: Answer<any>) => {
    if (answer.status !== 200) throw new Error(`${answer.status} ${answer.text}`);
    return answer.body;
  };
  const extended: PasskeyWorld = Object.assign(world, {
    async owner(handle: string, address?: string) {
      await world.person(handle, address);
      return { browser: await world.signedIn(handle), device: new SoftAuthenticator(world.origin) };
    },
    startsAdding: (browser: Browser, body: Record<string, unknown> = { password: PASSWORD }) => browser.api('POST', '/api/passkeys/registration', body),
    async adds(browser: Browser, device: SoftAuthenticator, sent: RegisterOverrides = {}, name = 'My phone') {
      const { options: asked } = fine(await extended.startsAdding(browser));
      const answer = await browser.api('POST', '/api/passkeys', { name, response: device.register(asked, sent) });
      // Its mail has gone: many go at once, and so a later one could arrive before it.
      await world.settled();
      return answer;
    },
    async signsIn(device: SoftAuthenticator, sent: SignInOverrides = {}, { browser = world.browser(), credential }: { browser?: Browser; credential?: SoftCredential } = {}) {
      const { options: asked } = fine(await browser.api('POST', '/api/signin/passkey/options'));
      return browser.api('POST', '/api/signin/passkey', { response: device.signIn(asked, credential, sent) });
    },
    passkeysOf: async (browser: Browser) => fine(await browser.api('GET', '/api/passkeys')).passkeys,
  });
  return extended;
}

/** What an answer says. */
export const said = ({ status, body }: Answer<any>): [number, any] => [status, body];

/** The one answer to every passkey that does not sign in, as `said` gives it. It says nothing beside the code. */
export const NOT_SIGNED_IN = [401, { error: { code: 'bad_passkey', message: expect.any(String) } }];
