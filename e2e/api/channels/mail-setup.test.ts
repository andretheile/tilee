// Mail as whoever runs the server has it: the settings, the look at the relay when the server starts, and the two
// commands, one that sends a test mail and one that says how mail does.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from '../support/folders.ts';
import { createLocalWorld } from '../support/local-world.ts';
import { createMailWorld, type MailWorld, type MailWorldOptions } from '../support/mail-world.ts';
import { makeCertificate, RELAY_PASSWORD, RELAY_USER } from '../support/smtp-stand-in.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

afterEach(closeWorlds);

/** A file for the relay's password. */
async function passwordFile(text: string): Promise<string> {
  const file = path.join(await tempDir('tilee-mail-setup-'), 'smtp-password');
  fs.writeFileSync(file, text);
  return file;
}
/** What the server said when it had looked at the relay. */
const checked = (world: MailWorld) => waitFor(async () => (await world.caughtUp(), world.log.find((line) => /^mail\.(ready|unreachable)\b/.test(line))));

describe('the settings', () => {
  it('are four that belong together: some of them, or one that is wrong, stop the start and are named', async () => {
    const full = { MAIL_FROM: 'Example <no-reply@example.org>', SMTP_HOST: 'smtp.example.org', SMTP_USER: 'someone', SMTP_PASSWORD_FILE: await passwordFile('secret') };
    const start = (env: Record<string, string>) => createWorld({ env });
    for (const name of Object.keys(full)) await expect(start({ ...full, [name]: '' }), name).rejects.toThrow(new RegExp(`${name} is not set`));
    const missing = path.join(await tempDir('tilee-mail-setup-'), 'none');
    const wrong: [string, string, RegExp][] = [
      ['SMTP_PASSWORD_FILE', missing, /SMTP_PASSWORD_FILE .* cannot be read by the hub's user/],
      ['SMTP_PASSWORD_FILE', await passwordFile('\n'), /SMTP_PASSWORD_FILE .* cannot be read/],
      ['SMTP_TLS', 'none', /SMTP_TLS .*plain connections are never used/],
      ['MAIL_FROM', 'Example', /MAIL_FROM/],
      ['SMTP_HOST', 'smtp example', /SMTP_HOST/],
      ['SMTP_PORT', '0', /SMTP_PORT/],
      ['MAIL_PER_HOUR', '0', /MAIL_PER_HOUR/],
      ['ADMIN_MAIL', 'root', /ADMIN_MAIL/],
    ];
    for (const [name, value, why] of wrong) await expect(start({ ...full, [name]: value }), `${name}=${value}`).rejects.toThrow(why);
  });

  it('are none where none is given, or all are empty as compose passes them; a hub on one’s own machine never reads them', async () => {
    const none = Object.fromEntries(['MAIL_FROM', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD_FILE', 'SMTP_PORT', 'SMTP_TLS', 'MAIL_PER_HOUR', 'ADMIN_MAIL'].map((name) => [name, '']));
    const world = await createWorld({ env: none });
    expect((await world.tryAdmin('mail-status')).out[0]).toMatch(/^Mail is not set up on this hub/);
    const { code, err } = await world.tryAdmin('mail-test', 'me@example.org');
    expect([code, err.join('\n')]).toEqual([1, expect.stringContaining('MAIL_FROM, SMTP_HOST, SMTP_USER and SMTP_PASSWORD_FILE must all be set')]);
    await createLocalWorld({ env: { SMTP_HOST: 'smtp example' } });
  });

  it('the password is the text of the file without one line end', async () => {
    for (const [text, says] of [[RELAY_PASSWORD, 'ready'], [`${RELAY_PASSWORD}\r\n`, 'ready'], [`${RELAY_PASSWORD}\n\n`, 'unreachable']] as const) {
      expect(await checked(await createMailWorld({ env: { SMTP_PASSWORD_FILE: await passwordFile(text) } })), JSON.stringify(text)).toContain(`mail.${says}`);
    }
  });
});

describe('when the server starts', () => {
  it.each(['starttls', 'tls'] as const)('it logs in to the relay with %s, sends nothing, and says that mail is ready', async (mode) => {
    const world = await createMailWorld({ relay: { mode } });
    expect(await checked(world)).toMatch(new RegExp(`^mail\\.ready .*127\\.0\\.0\\.1:${world.relay.port} ${mode}`));
    expect([world.relay.logins, world.relay.plainLogins, world.relay.mails]).toEqual([1, 0, []]);
    await world.settled();
    expect(await world.admin('mail-status')).toMatch(/^Last check: .*, ready$/m);
    expect(fs.statSync(path.join(world.dataDir, 'mail-status.json')).mode & 0o777).toBe(0o600);
  });

  it('a relay whose certificate is for another name or over is told no password', async () => {
    const certificates: [string, MailWorldOptions][] = [
      ['of another name', { relay: { certificate: makeCertificate(['smtp.example.org']) } }],
      ['that is over', { relay: { certificate: makeCertificate(['localhost', '127.0.0.1'], { expired: true }) } }],
    ];
    for (const [what, options] of certificates) {
      const world = await createMailWorld(options);
      expect(await checked(world), what).toMatch(/^mail\.unreachable .*\btls\b/);
      expect([world.relay.logins, world.relay.plainLogins], what).toEqual([0, 0]);
    }
  });
});

describe('the commands', () => {
  it('mail-test sends one mail and says what the relay answered, or which step failed', async () => {
    const world = await createMailWorld();
    await checked(world);
    expect((await world.admin('mail-test', 'me@example.org')).split('\n').at(-1)).toMatch(/^Sent\. The relay answered: 250 2\.0\.0 Ok: queued as [0-9A-F]+$/);
    expect(world.relay.mails).toEqual([expect.objectContaining({ from: 'no-reply@example.org', to: ['me@example.org'], user: RELAY_USER, subject: 'Example: a test mail' })]);
    const [mail] = world.relay.mails;
    expect(mail!.text).toContain("This is a test mail from Example's hub, sent with the admin command mail-test.");
    expect(mail!.headers.from).toMatch(/^"?Example"? <no-reply@example\.org>$/);
    // For whoever typed the address, the whole answer of the relay.
    const fails = async (...words: string[]) => {
      const { code, out } = await world.tryAdmin('mail-test', ...words);
      return [code, out.at(-1)];
    };
    world.relay.fail('rcpt');
    expect(await fails('me@example.org')).toEqual([1, 'Not sent: the rcpt step failed. The relay answered: 550 5.1.1 <me@example.org>: Recipient address rejected']);
    world.relay.fail('no-starttls');
    expect(await fails('me@example.org')).toEqual([1, expect.stringMatching(/^Not sent: the \w+ step failed\. /)]);
    expect((await fails('not an address'))[0]).toBe(2);
    expect((await fails())[0]).toBe(2);
    expect((await fails('me@example.org', 'you@example.org'))[0]).toBe(2);
    expect(world.relay.mails).toHaveLength(1);
  });

  it('mail-status says how the relay is, and while it is away until when mail counts as down', async () => {
    const world = await createMailWorld({ env: { MAIL_PER_HOUR: '90' } });
    await checked(world);
    await world.settled();
    const status = async () => (await world.admin('mail-status')).split('\n');
    expect(await status()).toEqual([
      expect.stringMatching(new RegExp(`^Relay 127\\.0\\.0\\.1:${world.relay.port} \\(starttls\\),? as ${RELAY_USER}, from no-reply@example\\.org; at most 90 mails an hour\\.$`)),
      expect.stringMatching(/^Last check: .*, ready$/),
      'Mail is up.',
      'No mail sent yet.',
    ]);
    world.log.length = 0;
    await world.restart(() => world.relay.fail('auth'));
    expect(await checked(world)).toMatch(/^mail\.unreachable .*535/);
    await world.settled();
    expect(await status()).toEqual([expect.any(String), expect.stringMatching(/^Last check: .*, unreachable \(auth 535 5\.7\.8\)$/), expect.stringMatching(/^Mail counts as down until .*: codes are refused with mail_unavailable\.$/), 'No mail sent yet.']);
  });
});
