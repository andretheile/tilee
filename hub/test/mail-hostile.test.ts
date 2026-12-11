// The SMTP client (hub/src/smtp.ts) against a relay, or someone on the path, that misbehaves: it
// never logs in or reads a reply in plain text, and ends replies without end within its limits. An
// error event nobody listens for would end the hub's process; vitest reports it as an unhandled
// error and fails the run.

import { afterEach, describe, expect, it } from 'vitest';
import { buildMessage, checkRelay, sendMessage, SmtpError, type SmtpSettings } from '../src/smtp.ts';
import { HostileRelay, type HostileOptions } from './hostile-relay.ts';

let relay: HostileRelay | undefined;
afterEach(async () => {
  await relay?.close();
  relay = undefined;
});

const uncaught: unknown[] = [];
process.on('uncaughtException', (error) => uncaught.push(error));

async function attempt(options: HostileOptions, timeoutMs = 1000): Promise<{ error: SmtpError | null; ms: number }> {
  relay = await HostileRelay.start(options);
  const settings: SmtpSettings = { host: relay.host, port: relay.port, tls: 'starttls', user: 'u', password: () => 'p', clientName: 'board.example.org', ca: relay.certificate.cert, timeoutMs };
  const message = buildMessage({ from: { name: 'Tilee', address: 'no-reply@example.org' }, to: 'kim@example.org', subject: '1234 5678 is your Tilee code', text: 'Hello\n', date: new Date(), id: 'x' });
  const began = Date.now();
  try {
    await sendMessage(settings, { from: 'no-reply@example.org', to: 'kim@example.org' }, message);
    return { error: null, ms: Date.now() - began };
  } catch (error) {
    expect(error).toBeInstanceOf(SmtpError);
    return { error: error as SmtpError, ms: Date.now() - began };
  } finally {
    // Whatever the socket still does after the promise settled.
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

describe('the SMTP client and a hostile relay', () => {
  it('a relay that behaves: sent', async () => {
    const { error } = await attempt({});
    expect(error).toBeNull();
    expect(relay!.received).toHaveLength(1);
  });

  it('a TCP reset once TLS is up, and one during the data: an SmtpError, nothing thrown elsewhere', async () => {
    for (const reset of ['ehlo', 'data'] as const) {
      const { error } = await attempt({ reset });
      expect(error).not.toBeNull();
      await relay!.close();
      relay = undefined;
    }
    expect(uncaught).toEqual([]);
  });

  it('plain text after the 220 to STARTTLS, in a later segment, is never read as a reply', async () => {
    const { error } = await attempt({ injectAfter220: { text: '250-injected\r\n250 AUTH PLAIN\r\n', delayMs: 30 } });
    expect(error?.stage).toBe('tls');
    expect(relay!.received).toHaveLength(0);
  });

  it('a reply without end, a line without end, and a greeting dripped byte by byte end within the limits', async () => {
    for (const options of [{ endlessEhlo: true }, { hugeLine: 300_000 }, { dripGreetingMs: 50 }] satisfies HostileOptions[]) {
      const { error, ms } = await attempt(options, 1000);
      expect(error).not.toBeNull();
      expect(ms).toBeLessThan(3000);
      await relay!.close();
      relay = undefined;
    }
  });

  it('checkRelay against the same: no login is tried in plain', async () => {
    relay = await HostileRelay.start({ injectAfter220: { text: '250 AUTH PLAIN\r\n', delayMs: 0 } });
    await expect(checkRelay({ host: relay.host, port: relay.port, tls: 'starttls', user: 'u', password: () => 'p', clientName: 'b', ca: relay.certificate.cert, timeoutMs: 1000 })).rejects.toBeInstanceOf(SmtpError);
  });
});
