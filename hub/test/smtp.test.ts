// The hub's own SMTP client against the stand-in relay: STARTTLS and TLS from
// the first byte, the certificate's checks, AUTH PLAIN and LOGIN, the envelope and the message, and
// every way a relay fails. Plain connections are never used.

import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { buildMessage, checkRelay, encodeWords, quotedPrintable, sendMessage, SmtpError, type SmtpSettings } from '../src/smtp.ts';
import { makeCertificate, RELAY_PASSWORD, RELAY_USER, StandInRelay, type StandInRelayOptions } from './smtp-stand-in.ts';

const relays: StandInRelay[] = [];
afterEach(async () => {
  for (const relay of relays.splice(0)) await relay.close();
});

async function relay(options: StandInRelayOptions = {}): Promise<StandInRelay> {
  const started = await StandInRelay.start(options);
  relays.push(started);
  return started;
}

function settingsFor(r: StandInRelay, overrides: Partial<SmtpSettings> = {}): SmtpSettings {
  return {
    host: r.host,
    port: r.port,
    tls: r.mode,
    user: RELAY_USER,
    password: () => RELAY_PASSWORD,
    clientName: 'board.example.org',
    ca: r.certificate.cert,
    timeoutMs: 2000,
    ...overrides,
  };
}

const MESSAGE = () =>
  buildMessage({
    from: { name: 'Tilee', address: 'no-reply@example.org' },
    to: 'Anna@example.org',
    subject: '1234 5678 ist dein Code für Tilee',
    text: 'Hallo,\n\n.a line that starts with a dot\nÜmlaute und ein sehr langer Satz, der weit über sechsundsiebzig Zeichen hinausgeht, damit er umgebrochen werden muss.\n',
    date: new Date('2026-11-27T10:42:00Z'),
    id: 'abc123',
  });

async function failure(promise: Promise<unknown>): Promise<SmtpError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SmtpError) return error;
    throw error;
  }
  throw new Error('it did not fail');
}

describe('sending', () => {
  it('starts TLS on port 587, logs in with PLAIN, and hands over the envelope and the message', async () => {
    const r = await relay();
    const reply = await sendMessage(settingsFor(r), { from: 'no-reply@example.org', to: 'Anna@example.org' }, MESSAGE());
    expect(reply.code).toBe(250);
    expect(reply.enhanced).toBe('2.0.0');
    const [mail] = await r.waitForMails(1);
    expect(mail).toMatchObject({ from: 'no-reply@example.org', to: ['Anna@example.org'], user: RELAY_USER, method: 'PLAIN', ehlo: 'board.example.org' });
    expect(mail!.subject).toBe('1234 5678 ist dein Code für Tilee');
    expect(mail!.text).toContain('\n.a line that starts with a dot\n');
    expect(mail!.text).toContain('Ümlaute und ein sehr langer Satz, der weit über sechsundsiebzig Zeichen hinausgeht, damit er umgebrochen werden muss.');
    expect(mail!.headers).toMatchObject({
      from: 'Tilee <no-reply@example.org>',
      to: '<Anna@example.org>',
      'content-type': 'text/plain; charset=utf-8',
      'content-transfer-encoding': 'quoted-printable',
      'auto-submitted': 'auto-generated',
      'message-id': '<abc123@example.org>',
      date: 'Fri, 27 Nov 2026 10:42:00 +0000',
    });
    // No reply address, and no login before TLS.
    expect(mail!.headers['reply-to']).toBeUndefined();
    expect(r.plainLogins).toBe(0);
  });

  it('speaks TLS from the first byte on port 465', async () => {
    const r = await relay({ mode: 'tls' });
    expect((await sendMessage(settingsFor(r), { from: 'no-reply@example.org', to: 'ben@example.com' }, MESSAGE())).code).toBe(250);
    expect((await r.waitForMails(1))[0]!.to).toEqual(['ben@example.com']);
  });

  it('logs in with LOGIN where PLAIN is not offered, and refuses a relay that offers neither', async () => {
    const login = await relay({ auth: ['LOGIN'] });
    await sendMessage(settingsFor(login), { from: 'no-reply@example.org', to: 'ben@example.com' }, MESSAGE());
    expect((await login.waitForMails(1))[0]!.method).toBe('LOGIN');
    const neither = await relay();
    neither.fail('no-auth');
    expect((await failure(sendMessage(settingsFor(neither), { from: 'no-reply@example.org', to: 'ben@example.com' }, MESSAGE()))).short).toBe('auth no_auth_method');
    expect(neither.mails).toEqual([]);
  });

  it('checks the relay without sending anything: it connects, starts TLS and logs in', async () => {
    const r = await relay();
    await checkRelay(settingsFor(r));
    expect(r.logins).toBe(1);
    expect(r.mails).toEqual([]);
  });

  it('reads the password at every connection', async () => {
    const r = await relay();
    let reads = 0;
    const settings = settingsFor(r, { password: () => (reads++, RELAY_PASSWORD) });
    await checkRelay(settings);
    await checkRelay(settings);
    expect(reads).toBe(2);
    const unreadable = settingsFor(r, {
      password: () => {
        throw Object.assign(new Error('nope'), { code: 'EACCES' });
      },
    });
    expect((await failure(checkRelay(unreadable))).short).toBe('auth password_file_EACCES');
    expect(r.connections).toBe(2);
  });
});

describe('never in plain, and the certificate is checked', () => {
  it('a relay that offers no STARTTLS gets no login and no message', async () => {
    const r = await relay();
    r.fail('no-starttls');
    expect((await failure(sendMessage(settingsFor(r), { from: 'no-reply@example.org', to: 'ben@example.com' }, MESSAGE()))).short).toBe('starttls no_starttls');
    expect(r.plainLogins).toBe(0);
    expect(r.logins).toBe(0);
    expect(r.mails).toEqual([]);
  });

  it('a relay that refuses STARTTLS, or sends something before TLS begins, is left', async () => {
    const r = await relay();
    r.fail('starttls');
    expect((await failure(checkRelay(settingsFor(r)))).short).toBe('starttls 454 4.7.0');
    r.fail('inject');
    // Seen with the 220 it is refused at once; arriving after it, it breaks the TLS handshake. Either
    // way no login is ever sent.
    expect((await failure(checkRelay(settingsFor(r)))).short).toMatch(/^(starttls data_before_tls|tls ERR_SSL_)/);
    expect(r.plainLogins).toBe(0);
    expect(r.logins).toBe(0);
  });

  it('refuses a certificate it has no authority for, one that ran out, and one for another name', async () => {
    const r = await relay();
    // The system's authorities alone: the stand-in's certificate is its own.
    const untrusted = await failure(checkRelay(settingsFor(r, { ca: undefined })));
    expect(untrusted.stage).toBe('tls');
    expect(untrusted.reason).toMatch(/SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET/);
    const expiredCert = makeCertificate(['127.0.0.1'], { expired: true });
    const expired = await relay({ certificate: expiredCert });
    expect((await failure(checkRelay(settingsFor(expired)))).reason).toBe('CERT_HAS_EXPIRED');
    const otherCert = makeCertificate(['relay.example.net']);
    const other = await relay({ certificate: otherCert, mode: 'tls' });
    const wrongName = await failure(checkRelay(settingsFor(other)));
    expect(wrongName.stage).toBe('connect');
    expect(wrongName.reason).toBe('ERR_TLS_CERT_ALTNAME_INVALID');
    for (const x of [r, expired, other]) expect(x.logins).toBe(0);
  });
});

describe('every way a relay fails', () => {
  const send = (r: StandInRelay, overrides: Partial<SmtpSettings> = {}) => sendMessage(settingsFor(r, overrides), { from: 'no-reply@example.org', to: 'anna@example.org' }, MESSAGE());

  it('says the step and the reply code, never the relay’s text', async () => {
    const r = await relay();
    const cases: [Parameters<StandInRelay['fail']>[0], string][] = [
      ['greeting', 'greeting 554 5.3.2'],
      ['auth', 'auth 535 5.7.8'],
      ['mail', 'mail 550 5.7.1'],
      ['rcpt', 'rcpt 550 5.1.1'],
      ['rcpt-later', 'rcpt 450 4.2.1'],
      ['message', 'message 554 5.7.1'],
      ['message-later', 'message 451 4.3.0'],
    ];
    for (const [mode, short] of cases) {
      r.fail(mode);
      const error = await failure(send(r));
      expect(error.short, String(mode)).toBe(short);
      // The relay's 550 names the address; the error's message does not.
      expect(error.message).not.toContain('anna@example.org');
    }
    expect(r.mails).toEqual([]);
  });

  it('a relay that closes, says nothing, or is not there', async () => {
    const r = await relay();
    r.fail('close');
    expect((await failure(send(r))).stage).toBe('ehlo');
    r.fail('hang');
    const hung = await failure(send(r, { timeoutMs: 200 }));
    expect(hung.short).toBe('greeting ETIMEDOUT');
    const port = await new Promise<number>((resolve) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const p = (s.address() as net.AddressInfo).port;
        s.close(() => resolve(p));
      });
    });
    expect((await failure(send(r, { port }))).short).toBe('connect ECONNREFUSED');
  });
});

describe('the message', () => {
  it('encodes words that are not ASCII, and keeps every line of the text short', () => {
    expect(encodeWords('About your Tilee invitation')).toBe('About your Tilee invitation');
    const subject = encodeWords('Deine Anmeldeadresse bei Tilee wurde geändert, und das ist ein langer Betreff');
    for (const line of subject.split('\r\n')) expect(line.trim().length).toBeLessThanOrEqual(75);
    const text = quotedPrintable(`${'ä'.repeat(80)}\nend with a space \n=`);
    for (const line of text.split('\r\n')) expect(line.length).toBeLessThanOrEqual(76);
    expect(text).toContain('end with a space=20');
    expect(text.endsWith('=3D')).toBe(true);
  });
});
