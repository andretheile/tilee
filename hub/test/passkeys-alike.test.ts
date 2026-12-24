// Passkeys: an unknown credential, a wrong signature, a counter that went back and an account that is
// suspended are answered alike in status, words and time. "Time" is shown by the work: each of them
// runs the library's check of a signature exactly once and to its end (against the stored key, or the
// stand-in key for a credential nobody has), so none of them is answered sooner. The times are printed
// beside it, for a person to compare; a shared machine is too noisy for them to be the test.

import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { idFor, removeTempDirs } from './helpers.ts';
import { createMailWorld, PASSWORD, type Browser, type MailWorld } from './mail-world.ts';
import { makeKey, SoftAuthenticator } from './soft-authenticator.ts';

const calls: { settled: 'verified' | 'not verified' | 'threw' }[] = [];

vi.mock('@simplewebauthn/server', async (importOriginal) => {
  const real = await importOriginal<typeof import('@simplewebauthn/server')>();
  return {
    ...real,
    verifyAuthenticationResponse: async (...args: Parameters<typeof real.verifyAuthenticationResponse>) => {
      try {
        const result = await real.verifyAuthenticationResponse(...args);
        calls.push({ settled: result.verified ? 'verified' : 'not verified' });
        return result;
      } catch (error) {
        calls.push({ settled: 'threw' });
        throw error;
      }
    },
  };
});

let world: MailWorld;
afterEach(() => world.close());
afterAll(removeTempDirs);

describe('alike in time', () => {
  it('every way to fail runs the one check of a signature to its end, as a sign-in that works does', async () => {
    world = await createMailWorld({ config: { passkeys: { algorithms: ['ES256', 'EdDSA'] } } });
    const server = world.hub.context.server!;
    await world.person('anna');
    await world.person('ben');
    const add = async (handle: string) => {
      const browser = await world.signedIn(handle);
      const device = new SoftAuthenticator(world.hub.config.publicOrigin);
      const started = await browser.api('POST', '/api/passkeys/registration', { password: PASSWORD });
      expect((await browser.api('POST', '/api/passkeys', { name: 'Phone', response: device.register(started.body.options, { counter: 10 }) })).status).toBe(201);
      return device;
    };
    const anna = await add('anna');
    const ben = await add('ben');
    // A suspended account fails like the others.
    server.accounts.setSuspended(idFor('ben'), true);
    const stranger = new SoftAuthenticator(world.hub.config.publicOrigin);
    stranger.register({ challenge: 'x', rp: { id: 'localhost' } });

    const once = async (make: (options: Record<string, unknown>) => unknown, browser: Browser = world.browser()) => {
      const asked = await browser.api('POST', '/api/signin/passkey/options');
      calls.length = 0;
      const started = performance.now();
      const res = await browser.api('POST', '/api/signin/passkey', { response: make(asked.body.options) });
      return { ms: performance.now() - started, status: res.status, body: res.body, calls: [...calls] };
    };
    const cases: Record<string, (options: Record<string, unknown>) => unknown> = {
      'unknown credential': (options) => stranger.signIn(options),
      'wrong signature': (options) => anna.signIn(options, undefined, { signWith: makeKey() }),
      'counter went back': (options) => anna.signIn(options, undefined, { counter: 1 }),
      suspended: (options) => ben.signIn(options),
      'another user handle': (options) => anna.signIn(options, undefined, { userHandle: randomBytes(32).toString('base64url') }),
    };
    const times: Record<string, number[]> = { 'signs in': [] };
    for (const name of Object.keys(cases)) times[name] = [];
    for (let round = 0; round < 15; round++) {
      for (const [name, make] of Object.entries(cases)) {
        const result = await once(make);
        expect([name, result.status, result.body.error.code]).toEqual([name, 401, 'bad_passkey']);
        // One check, run to its end: the signature was looked at (a stand-in key for the unknown one).
        expect([name, result.calls]).toEqual([name, [{ settled: name === 'unknown credential' || name === 'wrong signature' ? 'not verified' : 'verified' }]]);
        times[name]!.push(result.ms);
      }
      const works = await once((options) => anna.signIn(options));
      expect(works.status).toBe(200);
      expect(works.calls).toEqual([{ settled: 'verified' }]);
      times['signs in']!.push(works.ms);
    }
    const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]!;
    // eslint-disable-next-line no-console
    console.log('passkey failures, median ms of 15:', Object.fromEntries(Object.entries(times).map(([name, list]) => [name, Number(median(list).toFixed(2))])));
  });
});
