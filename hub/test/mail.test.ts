// Mail itself: the settings and when mail counts as set up, the check at start, the queue with its
// tries and when it drops a mail, mail being down and checked again, MAIL_PER_HOUR, the status the
// admin CLI reads, `mail-test`, the two notices about making a workspace, and the texts in both
// languages.

import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { parseAddress, parseMailbox } from '../src/addresses.ts';
import { runAdmin, runMailTest } from '../src/admin-commands.ts';
import { openHubDb } from '../src/accounts.ts';
import { loadConfig, type HubConfig } from '../src/config.ts';
import { createHub } from './test-hub.ts';
import { MAIL_STATUS_FILE, MailHub, mailNotices, workspaceFailedNotice, workspaceReadyNotice, type MailSettings, type MailTimes } from '../src/mail.ts';
import { ADMIN_MAILS, CODE_MAIL, FOOTER, NOTICE_MAILS } from '../src/mail-texts.ts';
import { freePort, idFor, memoryDir, moment, removeTempDirs, serverConfig, tempDir, waitFor, type Moment } from './helpers.ts';
import { createMailWorld, type MailWorld } from './mail-world.ts';
import { RELAY_PASSWORD, RELAY_USER, StandInRelay } from './smtp-stand-in.ts';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});
afterAll(removeTempDirs);

async function relayAndFile(): Promise<{ relay: StandInRelay; file: string }> {
  const relay = await StandInRelay.start();
  cleanups.push(() => relay.close());
  const dir = await tempDir('hub-mail-');
  const file = path.join(dir, 'smtp-password');
  fs.writeFileSync(file, RELAY_PASSWORD, { mode: 0o600 });
  return { relay, file };
}

/**
 * A database of the hub's of its own, for a MailHub's queue, in a
 * folder in memory: the queue writes a mail's row when it is queued, when its end goes to the
 * relay and when it is done, and on a busy disk one such write could take longer than the
 * differences the queue's tests judge (memoryDir).
 */
async function hubDb() {
  const db = openHubDb(await memoryDir('hub-mail-db-'));
  cleanups.push(() => db.close());
  return db;
}

/** A MailHub of its own on the stand-in relay, with short times. */
async function mailHub(times: Partial<MailTimes> = {}, settings: Partial<MailSettings> = {}) {
  const { relay, file } = await relayAndFile();
  const log: string[] = [];
  const dir = await tempDir('hub-mail-status-');
  const statusFile = path.join(dir, MAIL_STATUS_FILE);
  const db = await hubDb();
  const hub = new MailHub({
    db,
    settings: { from: parseMailbox('Example <no-reply@example.org>')!, host: relay.host, port: relay.port, tls: 'starttls', user: RELAY_USER, passwordFile: file, perHour: 60, adminMail: null, ...settings },
    appName: 'Example',
    publicOrigin: 'https://board.example.org',
    refKey: Buffer.alloc(32, 7),
    log: (line) => log.push(line),
    times: { tries: [0, 40, 80], dropMs: 2000, downMs: 200, ...times },
    ca: relay.certificate.cert,
    statusFile,
  });
  cleanups.push(() => hub.close());
  return { hub, relay, log, statusFile };
}

const anna = parseAddress('Anna@example.org')!;

describe('the settings', () => {
  const env = async (extra: Record<string, string> = {}) => {
    const { relay, file } = await relayAndFile();
    return { MODE: 'server', MAIL_FROM: 'Example <no-reply@example.org>', SMTP_HOST: relay.host, SMTP_USER: RELAY_USER, SMTP_PASSWORD_FILE: file, ...extra };
  };

  it('mail is set up with the four together, with the defaults of the others', async () => {
    const config = loadConfig(await env(), []);
    expect(config.mail).toMatchObject({ from: { name: 'Example', address: { display: 'no-reply@example.org' } }, port: 587, tls: 'starttls', perHour: 60, adminMail: null });
    expect(loadConfig(await env({ SMTP_TLS: 'TLS' }), []).mail).toMatchObject({ port: 465, tls: 'tls' });
    expect(loadConfig(await env({ SMTP_TLS: 'tls', SMTP_PORT: '2465', MAIL_PER_HOUR: '5', ADMIN_MAIL: 'Ruth@Example.org' }), []).mail).toMatchObject({ port: 2465, perHour: 5, adminMail: { display: 'Ruth@example.org' } });
    // Not set up: none of the four, or all of them empty, as compose passes what .env does not have.
    expect(loadConfig({ MODE: 'server' }, []).mail).toBeNull();
    expect(loadConfig({ MODE: 'server', MAIL_FROM: '', SMTP_HOST: '', SMTP_USER: '', SMTP_PASSWORD_FILE: '', SMTP_PORT: '', SMTP_TLS: '', MAIL_PER_HOUR: '', ADMIN_MAIL: '' }, []).mail).toBeNull();
    // A local hub never reads them.
    expect(loadConfig({ ...(await env()), MODE: 'local' }, []).mail).toBeNull();
  });

  it('refuses to start with only some of the four, a password file it cannot read, or a wrong value', async () => {
    const full = await env();
    for (const name of ['MAIL_FROM', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD_FILE'] as const) {
      expect(() => loadConfig({ ...full, [name]: '' }, []), name).toThrow(new RegExp(`${name} is not set`));
    }
    expect(() => loadConfig({ ...full, SMTP_PASSWORD_FILE: '/nonexistent/smtp-password' }, [])).toThrow(/cannot be read by the hub's user \(ENOENT\)/);
    const unreadable = path.join(await tempDir('hub-mail-unreadable-'), 'smtp-password');
    fs.writeFileSync(unreadable, 'x', { mode: 0o000 });
    if (process.getuid?.() !== 0) expect(() => loadConfig({ ...full, SMTP_PASSWORD_FILE: unreadable }, [])).toThrow(/EACCES/);
    const empty = path.join(await tempDir('hub-mail-empty-'), 'smtp-password');
    fs.writeFileSync(empty, '\n');
    expect(() => loadConfig({ ...full, SMTP_PASSWORD_FILE: empty }, [])).toThrow(/cannot be read/);
    expect(() => loadConfig({ ...full, SMTP_TLS: 'none' }, [])).toThrow(/plain connections are never used/);
    expect(() => loadConfig({ ...full, MAIL_FROM: 'Example' }, [])).toThrow(/MAIL_FROM/);
    expect(() => loadConfig({ ...full, SMTP_PORT: '0' }, [])).toThrow(/SMTP_PORT/);
    expect(() => loadConfig({ ...full, MAIL_PER_HOUR: '0' }, [])).toThrow(/MAIL_PER_HOUR/);
    expect(() => loadConfig({ ...full, ADMIN_MAIL: 'root' }, [])).toThrow(/ADMIN_MAIL/);
    expect(() => loadConfig({ ...full, SMTP_HOST: 'smtp example' }, [])).toThrow(/SMTP_HOST/);
  });

  it('the password is the file’s text without one line end; a privacy notice must be a file the hub can read', async () => {
    const full = await env();
    expect(loadConfig({ ...full, PRIVACY_FILE: '' }, []).privacyFile).toBeNull();
    expect(() => loadConfig({ ...full, PRIVACY_FILE: '/nonexistent/privacy.md' }, [])).toThrow(/PRIVACY_FILE/);
    const dir = await tempDir('hub-privacy-');
    expect(() => loadConfig({ ...full, PRIVACY_FILE: dir }, [])).toThrow(/PRIVACY_FILE/);
    fs.writeFileSync(path.join(dir, 'privacy.md'), '# Privacy');
    expect(loadConfig({ ...full, PRIVACY_FILE: path.join(dir, 'privacy.md') }, []).privacyFile).toBe(path.join(dir, 'privacy.md'));
  });
});

describe('the check at start', () => {
  it('logs mail.ready after logging in, without sending anything', async () => {
    const { relay, file } = await relayAndFile();
    const dataDir = await tempDir('hub-mail-start-');
    const [port, widgetPort] = [await freePort(), await freePort()];
    const mail: MailSettings = { from: parseMailbox('Example <no-reply@example.org>')!, host: relay.host, port: relay.port, tls: 'starttls', user: RELAY_USER, passwordFile: file, perHour: 60, adminMail: null };
    const log: string[] = [];
    const config: HubConfig = { ...serverConfig(dataDir, { port, widgetPort }), mail };
    const hub = createHub(config, { log: (l) => log.push(l), mailCa: relay.certificate.cert, routineTickMs: 0 });
    cleanups.push(() => hub.close());
    await hub.start();
    await waitFor(() => (log.some((l) => l.startsWith('mail.ready') || l.startsWith('mail.unreachable')) ? true : undefined));
    expect(log).toContain(`mail.ready 127.0.0.1:${relay.port} starttls`);
    expect(relay.logins).toBe(1);
    expect(relay.mails).toEqual([]);
    const status = JSON.parse(fs.readFileSync(path.join(dataDir, MAIL_STATUS_FILE), 'utf8'));
    expect(status.check).toMatchObject({ ok: true, result: 'ready' });
    expect(fs.statSync(path.join(dataDir, MAIL_STATUS_FILE)).mode & 0o777).toBe(0o600);
  });
});

describe('the queue', () => {
  it('tries a mail at once and twice more, and logs each try with the reference and the reply code', async () => {
    const { hub, relay, log } = await mailHub();
    relay.fail('message-later', 2);
    hub.queueNotice('password-changed', anna, 'en', { handle: 'anna' });
    await relay.waitForMails(1);
    await hub.idle();
    const ref = hub.ref(anna);
    expect(log).toEqual([
      `mail.failed password-changed ref=${ref} reply=message 451 4.3.0 try=1`,
      `mail.failed password-changed ref=${ref} reply=message 451 4.3.0 try=2`,
      `mail.sent password-changed ref=${ref} reply=250 2.0.0`,
    ]);
    expect(log.join('\n')).not.toMatch(/anna@example\.org/i);
  });

  it('gives a mail up after its third try, and drops one not sent within its minutes', async () => {
    const { hub, relay, log } = await mailHub();
    relay.fail('message-later');
    hub.queueNotice('password-changed', anna, 'en', { handle: 'anna' });
    await waitFor(() => (hub.waiting === 0 ? true : undefined));
    expect(log.at(-1)).toMatch(/try=3, given up$/);
    expect(relay.connections).toBe(3);

    const slow = await mailHub({ tries: [0, 500], dropMs: 100 });
    slow.relay.fail('message-later');
    slow.hub.queueNotice('password-changed', anna, 'en', { handle: 'anna' });
    await waitFor(() => (slow.log.some((l) => l.startsWith('mail.dropped')) ? true : undefined));
    expect(slow.log.at(-1)).toBe(`mail.dropped password-changed ref=${slow.hub.ref(anna)}: not sent within 0 seconds`);
    expect(slow.relay.connections).toBe(1);
  });

  it('a relay that refuses a message or a recipient never takes mail down: a 5xx to RCPT TO is not tried again, the rest is', async () => {
    const { hub, relay, log } = await mailHub();
    relay.fail('rcpt');
    for (const local of ['a', 'b', 'c']) hub.queueNotice('password-changed', parseAddress(`${local}@example.org`)!, 'en', { handle: 'x' });
    await hub.idle();
    expect(relay.connections).toBe(3);
    expect(log.every((l) => l.endsWith('try=1, recipient refused'))).toBe(true);
    for (const failure of ['rcpt-later', 'mail', 'message', 'message-later'] as const) {
      relay.fail(failure);
      for (const local of ['d', 'e']) hub.queueNotice('password-changed', parseAddress(`${local}@example.org`)!, 'en', { handle: 'x' });
      await waitFor(() => (hub.waiting === 0 ? true : undefined));
      expect(hub.down, failure).toBe(false);
      expect(hub.available(), failure).toBe(true);
    }
    // Each of those tried three times; no check of the relay was made for them.
    expect(relay.connections).toBe(3 + 4 * 2 * 3);
    expect(log.some((l) => l.startsWith('mail.unreachable') || l.startsWith('mail.ready') || l.startsWith('mail.down'))).toBe(false);
  });

  it('a try that fails before its message makes the hub check the relay; only a failed check takes mail down, until a check passes', async () => {
    const { hub, relay, log } = await mailHub({ tries: [0], downMs: 150 });
    relay.fail('auth');
    hub.queueNotice('password-changed', anna, 'en', { handle: 'x' });
    await waitFor(() => (log.some((l) => l.startsWith('mail.unreachable')) ? true : undefined));
    expect(log[0]).toMatch(/^mail\.failed password-changed ref=\w+ reply=auth 535 5\.7\.8 try=1, given up$/);
    expect(hub.down).toBe(true);
    expect(hub.available()).toBe(false);
    expect(log.filter((l) => l.startsWith('mail.down'))).toHaveLength(1);
    // Checked again every while it is down; still refused, still down, and said once.
    await waitFor(() => (log.filter((l) => l.startsWith('mail.unreachable')).length >= 2 ? true : undefined));
    expect(hub.down).toBe(true);
    expect(log.filter((l) => l.startsWith('mail.down'))).toHaveLength(1);
    relay.fail(null);
    await waitFor(() => (log.some((l) => l.startsWith('mail.ready')) ? true : undefined), 2000);
    expect(hub.down).toBe(false);
    expect(hub.status().downUntil).toBeNull();
    // A try that fails before its message while the relay is fine again: the check passes, mail stays up.
    relay.fail('greeting', 1);
    hub.queueNotice('password-changed', anna, 'en', { handle: 'x' });
    await waitFor(() => (log.filter((l) => l.startsWith('mail.ready')).length >= 2 ? true : undefined));
    expect(hub.down).toBe(false);
  });

  it('each try has a connection of its own, at most 20 at once, and a mail’s Date is when it was queued', async () => {
    const { HostileRelay } = await import('./hostile-relay.ts');
    const slow = await HostileRelay.start({ latencyMs: 40 });
    cleanups.push(() => slow.close());
    const { file } = await relayAndFile();
    const log: string[] = [];
    const hub = new MailHub({
      db: await hubDb(),
      settings: { from: parseMailbox('Example <no-reply@example.org>')!, host: slow.host, port: slow.port, tls: 'starttls', user: RELAY_USER, passwordFile: file, perHour: 1000, adminMail: null },
      appName: 'Example',
      publicOrigin: 'https://board.example.org',
      refKey: Buffer.alloc(32, 7),
      log: (line) => log.push(line),
      ca: slow.certificate.cert,
      statusFile: null,
    });
    cleanups.push(() => hub.close());
    const queued = Date.now();
    for (let i = 0; i < 25; i++) hub.queueNotice('password-changed', parseAddress(`p${i}@example.org`)!, 'en', { handle: 'x' });
    const allQueued = Date.now();
    await hub.idle();
    expect(slow.received).toHaveLength(25);
    expect(slow.maxOpen).toBe(20);
    // A Date has whole seconds: the second of its queueing, which may be the next one when a second
    // ended while the 25 were queued; never one of later, when a place was free.
    for (const mail of slow.received) {
      const date = Date.parse(/^Date: (.*)$/m.exec(mail.data)![1]!);
      expect(date).toBeGreaterThanOrEqual(Math.floor(queued / 1000) * 1000);
      expect(date).toBeLessThanOrEqual(allQueued);
    }
    // The first 20 went together; the last 5 after a place was free, not one after the other.
    const times = slow.received.map((m) => m.at - queued).sort((a, b) => a - b);
    expect(times[19]! - times[0]!).toBeLessThan(times[0]!);
  });

  it('a turn takes a place as a message would: a login, no message, held as long as a message takes after the login', async () => {
    // The turn logs in as a message does (counted below), and holds its place until as long after
    // its login as the message took after its own.
    // So what is timed is the part after the login, from the relay's 235 to the try's end (its log
    // line), for both alike; two whole tries, each with its own login, differed by more than the
    // hold could on a busy machine. A busy machine also lengthens these parts by the time this
    // thread waits for a processor, and the turn's hold copies the message's time with whatever the
    // machine added to it then: so the turn's part is judged less its own waiting, against the
    // message's with and without its own. (The database is in memory: hubDb.)
    const { HostileRelay } = await import('./hostile-relay.ts');
    const logins: Moment[] = [];
    const ends: Moment[] = [];
    const slow = await HostileRelay.start({ latencyMs: 40, loggedIn: () => logins.push(moment()) });
    cleanups.push(() => slow.close());
    const { file } = await relayAndFile();
    const log: string[] = [];
    const hub = new MailHub({
      db: await hubDb(),
      settings: { from: parseMailbox('Example <no-reply@example.org>')!, host: slow.host, port: slow.port, tls: 'starttls', user: RELAY_USER, passwordFile: file, perHour: 1000, adminMail: null },
      appName: 'Example',
      publicOrigin: 'https://board.example.org',
      refKey: Buffer.alloc(32, 7),
      log: (line) => {
        ends.push(moment());
        log.push(line);
      },
      ca: slow.certificate.cert,
      statusFile: null,
    });
    cleanups.push(() => hub.close());
    const afterLogin = async (queue: () => void) => {
      queue();
      await hub.idle();
      const [login, end] = [logins.at(-1)!, ends.at(-1)!];
      return { ms: end.at - login.at, waitedMs: end.waited - login.waited };
    };
    const message = await afterLogin(() => hub.queueCode(anna, 'en', 'reset', '12345678'));
    const turn = await afterLogin(() => hub.queueTurn(parseAddress('nobody@example.org')!));
    expect(slow.logins).toBe(2);
    expect(slow.received).toHaveLength(1);
    const said = `after the login: the message ${message.ms.toFixed(1)} ms (waited for a processor ${message.waitedMs.toFixed(1)}), the turn ${turn.ms.toFixed(1)} ms (waited ${turn.waitedMs.toFixed(1)})`;
    console.log(`mail: ${said}`);
    // The message's part is its five answers (MAIL FROM, RCPT TO, DATA, the data, QUIT), each 40 ms
    // later; a turn that held its place no longer than its own QUIT would be far below it.
    expect(message.ms, said).toBeGreaterThanOrEqual(5 * 40);
    // Never shorter than the message's part (a timer is never early), and not much longer: what a
    // virtual machine's host takes from it is in no count of its own (up to 28 ms in 300 tries
    // beside two disk-bound loops), so a quarter more, of the part the hold copies.
    expect(turn.ms, said).toBeGreaterThanOrEqual(message.ms - message.waitedMs - 5);
    expect(turn.ms - turn.waitedMs, said).toBeLessThanOrEqual(1.25 * message.ms);
    // Logged alike, by the reference alone.
    expect(log.map((l) => l.replace(/ref=\w+/, 'ref=…'))).toEqual(['mail.code ref=… ok', 'mail.code ref=… ok']);
  });

  it('MAIL_PER_HOUR: the paths count what they ask for; notices count when they are queued; a new password has a quarter', async () => {
    const { hub } = await mailHub({}, { perHour: 8 });
    expect(hub.available()).toBe(true);
    hub.count('reset');
    expect(hub.available('reset')).toBe(true);
    hub.count('reset');
    expect(hub.available('reset')).toBe(false);
    expect(hub.available('other')).toBe(true);
    for (let i = 0; i < 5; i++) hub.count();
    hub.queueNotice('workspace-ready', anna, 'en');
    expect(hub.available()).toBe(false);
  });

  it('writes the last check and the last 20 tries for mail-status, without addresses', async () => {
    const { hub, relay, statusFile, log } = await mailHub();
    for (let i = 0; i < 22; i++) hub.queueNotice('password-changed', parseAddress(`p${i}@example.org`)!, 'en', { handle: 'x' });
    await relay.waitForMails(22);
    await hub.idle();
    const status = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
    // The newest first, in the order the tries ended, which is their log lines' order (the last two
    // mails start each as a place frees, nearly together, and either may end last).
    const ended = log.filter((line) => line.startsWith('mail.sent ')).map((line) => /ref=(\w+)/.exec(line)![1]);
    expect(ended).toHaveLength(22);
    expect(status.sends).toHaveLength(20);
    expect(status.sends.map((send: { ref: string }) => send.ref)).toEqual(ended.slice(-20).reverse());
    expect(status.sends[0]).toEqual({ at: expect.any(String), kind: 'password-changed', ref: ended.at(-1), try: 1, ok: true, result: '250 2.0.0' });
    expect(fs.readFileSync(statusFile, 'utf8')).not.toMatch(/@example\.org/);
  });
});

describe('the admin CLI', () => {
  let world: MailWorld;
  afterEach(() => world?.close());

  it('mail-test sends one mail and prints what the relay answered; mail-status prints what the hub wrote', async () => {
    world = await createMailWorld();
    const out: string[] = [];
    const err: string[] = [];
    const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
    expect(await runMailTest(['me@example.org'], world.hub.config, io, { ca: world.relay.certificate.cert })).toBe(0);
    expect(out.at(-1)).toMatch(/^Sent\. The relay answered: 250 2\.0\.0 Ok: queued as [0-9A-F]+$/);
    const [mail] = await world.relay.waitForMails(1);
    expect(mail).toMatchObject({ to: ['me@example.org'], subject: 'Example: a test mail' });
    expect(mail!.text).toContain("This is a test mail from Example's hub, sent with the admin command mail-test.");
    // A relay that refuses: the step and its whole answer, for the administrator who typed the address.
    world.relay.fail('rcpt');
    expect(await runMailTest(['me@example.org'], world.hub.config, io, { ca: world.relay.certificate.cert })).toBe(1);
    expect(out.at(-1)).toBe('Not sent: the rcpt step failed. The relay answered: 550 5.1.1 <me@example.org>: Recipient address rejected');
    expect(await runMailTest(['not an address'], world.hub.config, io)).toBe(2);
    expect(await runMailTest([], world.hub.config, io)).toBe(2);
    // The real authorities only: the stand-in's certificate is refused.
    world.relay.fail(null);
    expect(await runMailTest(['me@example.org'], world.hub.config, io)).toBe(1);
    expect(out.at(-1)).toMatch(/^Not sent: the tls step failed\. Reason: /);

    await world.hub.context.server!.mail!.check();
    out.length = 0;
    expect(runAdmin(['mail-status'], world.hub.config, io)).toBe(0);
    expect(out[0]).toMatch(/^Relay 127\.0\.0\.1:\d+ \(starttls\), as relay-user@example\.org, from no-reply@example\.org; at most 1000 mails an hour\.$/);
    expect(out[1]).toMatch(/^Last check: .*, ready$/);
    expect(out[2]).toBe('Mail is up.');
    expect(runAdmin(['mail-test', 'x@example.org'], world.hub.config, io)).toBe(2);
  });

  it('mail-test without mail set up says what is missing', async () => {
    world = await createMailWorld();
    const out: string[] = [];
    const err: string[] = [];
    expect(await runMailTest(['me@example.org'], { ...world.hub.config, mail: null }, { out: (l) => out.push(l), err: (l) => err.push(l) })).toBe(1);
    expect(err.at(-1)).toMatch(/MAIL_FROM, SMTP_HOST, SMTP_USER and SMTP_PASSWORD_FILE/);
  });
});

describe('the notices about making a workspace', () => {
  let world: MailWorld;
  afterEach(() => world?.close());

  it('a workspace that could not be made goes to ADMIN_MAIL in English; without ADMIN_MAIL the log says so', async () => {
    world = await createMailWorld({ mail: { adminMail: parseAddress('ruth@example.org') } });
    const server = world.hub.context.server!;
    const notify = mailNotices(() => {}, server.mail, server.accounts);
    notify(workspaceFailedNotice('Example', 'pia', 'image_missing', 'board-workspace:latest is not there'));
    const [mail] = await world.mailsTo('ruth@example.org');
    expect(mail!.subject).toBe('Example: the workspace of @pia could not be made');
    expect(mail!.text).toBe(
      "image_missing\n\nboard-workspace:latest is not there\n\nTry again in Settings, Accounts, or on the server with provision pia.\n\nThis address doesn't receive replies. Questions? Ask the person who invited you to Example.\n",
    );
    const log: string[] = [];
    const withoutAdmin = { ...server.mail!, settings: { ...server.mail!.settings, adminMail: null } } as unknown as MailHub;
    mailNotices((l) => log.push(l), withoutAdmin, server.accounts)(workspaceFailedNotice('Example', 'pia', 'x', ''));
    expect(log).toEqual(['mail.no-admin-mail workspace-failed @pia']);
  });

  it('“Your board is ready” goes to the account’s address in its language; without one the log says so', async () => {
    world = await createMailWorld();
    const server = world.hub.context.server!;
    await world.person('pia', 'pia@example.org');
    server.accounts.setLanguage(idFor('pia'), 'de');
    const log: string[] = [];
    const notify = mailNotices((l) => log.push(l), server.mail, server.accounts);
    notify(workspaceReadyNotice('Example', 'pia', 'https://board.example.org'));
    const [mail] = await world.mailsTo('pia@example.org');
    expect(mail!.subject).toBe('Dein Board bei Example ist bereit');
    expect(mail!.text).toContain(`Melde dich unter ${world.hub.config.publicOrigin} an, um deine KI zu verbinden und loszulegen.`);
    await world.person('olaf');
    notify(workspaceReadyNotice('Example', 'olaf', 'https://board.example.org'));
    expect(log).toEqual(['mail.no-address workspace-ready @olaf']);
    // While mail is not set up: only the log.
    const quiet: string[] = [];
    mailNotices((l) => quiet.push(l))(workspaceReadyNotice('Example', 'pia', 'https://board.example.org'));
    expect(quiet).toEqual(['mail.not-set-up workspace-ready @pia']);
  });
});

describe('the texts', () => {
  const places = (text: string) => [...text.matchAll(/\{([a-zA-Z]+)\}/g)].map((m) => m[1]).sort();

  it('every mail has both languages with the same places, and every one ends with the footer', () => {
    expect(places(FOOTER.de)).toEqual(places(FOOTER.en));
    for (const [kind, texts] of Object.entries(NOTICE_MAILS)) {
      const en = texts.en as { subject: string; lines: readonly string[] };
      const de = texts.de as { subject: string; lines: readonly string[] };
      expect(places(de.subject), kind).toEqual(places(en.subject));
      expect(places(de.lines.join(' ')), kind).toEqual(places(en.lines.join(' ')));
    }
    for (const key of ['subject', 'enter', 'ignore', 'resetKept', 'never'] as const) expect(places(CODE_MAIL.de[key]), key).toEqual(places(CODE_MAIL.en[key]));
    for (const purpose of ['signup', 'reset', 'address'] as const) expect(places(CODE_MAIL.de.purpose[purpose])).toEqual(places(CODE_MAIL.en.purpose[purpose]));
    // The administrator hears when passkeys were made for another address.
    expect(Object.keys(ADMIN_MAILS).sort()).toEqual(['passkeys-address', 'test', 'workspace-failed', 'workspace-removal', 'workspace-wake-failed']);
  });

  it('no mail carries a link that signs anyone in, or the code anywhere but where it belongs', () => {
    const all = JSON.stringify({ FOOTER, CODE_MAIL, NOTICE_MAILS, ADMIN_MAILS });
    expect(all).not.toMatch(/https?:\/\//);
    // The board's address appears only in "Your board is ready", as the place to sign in.
    expect(all.match(/\{origin\}/g)).toHaveLength(2);
  });
});
