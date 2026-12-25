// A mail relay, or somebody between it and the server, that does not keep to the rules: the server gives no password and
// believes no answer outside of TLS, and whatever comes without an end is ended in time. It works on after each.

import { afterEach, expect, it } from 'vitest';
import { HostileRelay, type HostileOptions } from '../support/hostile-relay.ts';
import { createMailWorld, type MailWorld } from '../support/mail-world.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds } from '../support/world.ts';

afterEach(closeWorlds);

const PATIENCE_MS = 1000;
let relay: HostileRelay;

/** A server that found this relay when it started, and what a test mail through it ends with. */
async function meets(options: HostileOptions): Promise<{ world: MailWorld; check: string; code: number; said: string; ms: number }> {
  relay = await HostileRelay.start(options);
  const world = await createMailWorld({ through: relay, waits: { patience: PATIENCE_MS } });
  const check = await waitFor(async () => (await world.caughtUp(), world.log.find((line) => /^mail\.(ready|unreachable)\b/.test(line))), 10_000);
  const began = performance.now();
  const { code, out } = await world.tryAdmin('mail-test', 'kim@example.org');
  return { world, check, code, said: out.at(-1) ?? '', ms: performance.now() - began };
}

it('one that keeps to them takes the mail', async () => {
  const { check, code, said } = await meets({});
  expect([check, code, said]).toEqual([expect.stringMatching(/^mail\.ready/), 0, 'Sent. The relay answered: 250 2.0.0 Ok: queued']);
  expect(relay.received).toEqual([expect.objectContaining({ from: 'no-reply@example.org', to: 'kim@example.org' })]);
});

it.each<[string, HostileOptions, RegExp]>([
  ['cuts the connection once TLS is there', { reset: 'ehlo' }, /^mail\.unreachable/],
  ['cuts it in the middle of the message', { reset: 'data' }, /^mail\.ready/],
])('one that %s is a mail that was not sent, and nothing else', async (_, options, check) => {
  const met = await meets(options);
  expect([met.check, met.code, met.said]).toEqual([expect.stringMatching(check), 1, expect.stringMatching(/^Not sent: the \w+ step failed\. /)]);
  expect((await met.world.api('GET', '/api/health')).status).toBe(200);
});

it.each([0, 30])('what comes in plain %i ms after the yes to TLS is never read as an answer, and no password is said', async (delayMs) => {
  const { check, code, said } = await meets({ injectAfter220: { text: '250-injected\r\n250 AUTH PLAIN\r\n', delayMs } });
  expect([check, code, said]).toEqual([expect.stringMatching(/^mail\.unreachable/), 1, expect.stringMatching(/^Not sent: the (start)?tls step failed\. /)]);
  expect([relay.logins, relay.received]).toEqual([0, []]);
});

it.each<[string, HostileOptions]>([
  ['an answer without end', { endlessEhlo: true }],
  ['a line without end', { hugeLine: 300_000 }],
  ['a greeting that comes byte by byte', { dripGreetingMs: 50 }],
])('%s is ended in the time that an answer has', async (_, options) => {
  const { world, check, code, said, ms } = await meets(options);
  expect([check, code, said]).toEqual([expect.stringMatching(/^mail\.unreachable/), 1, expect.stringMatching(/^Not sent: the \w+ step failed\. /)]);
  expect(ms).toBeLessThan(3 * PATIENCE_MS);
  expect((await world.api('GET', '/api/health')).status).toBe(200);
});
