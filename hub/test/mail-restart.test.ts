// Mail that waits survives a restart. What waits to be sent is kept in
// the hub's database (mail_waiting) until it is sent or given up, with no more of a mail than is
// needed to send it, and deleted then. A hub with mails waiting is closed and a new one started on
// the same data: each is sent once, none twice, none lost; the log and `mail-status` say of them
// what they say of any mail.

import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { parseAddress } from '../src/addresses.ts';
import { runAdmin } from '../src/admin-commands.ts';
import type { Hub } from '../src/hub.ts';
import { Database } from '../src/sqlite-db.ts';
import { createHub } from './test-hub.ts';
import { readMailStatus, type MailHub, type MailTimes } from '../src/mail.ts';
import { createInvite, removeTempDirs, waitFor } from './helpers.ts';
import { createMailWorld, type MailWorld } from './mail-world.ts';

const worlds: MailWorld[] = [];
const hubs: Hub[] = [];
afterEach(async () => {
  for (const hub of hubs.splice(0)) await hub.close();
  for (const w of worlds.splice(0)) await w.close();
});
afterAll(removeTempDirs);

/** Tries at once, after 10 and after 60 seconds of the tests' clock, as on a server; dropped after 5 minutes. */
const TIMES: Partial<MailTimes> = { closeMs: 300 };

async function world(times: Partial<MailTimes> = TIMES): Promise<MailWorld> {
  const w = await createMailWorld({ hub: { mailTimes: times } });
  worlds.push(w);
  return w;
}

/** A new hub on the same data and the same relay, as after a restart. */
function restart(w: MailWorld, log: string[], times: Partial<MailTimes> = TIMES): Hub {
  const hub = createHub(w.hub.config, { log: (line) => log.push(line), now: () => w.clock.now, mailCa: w.relay.certificate.cert, mailTimes: times, routineTickMs: 0 });
  hubs.push(hub);
  return hub;
}

interface Row {
  id: number;
  kind: string;
  code: number;
  recipient: string | null;
  ref: string;
  subject: string;
  body: string;
  queued_at: number;
  tries: number;
  delivering: number;
}

function rows(w: MailWorld): Row[] {
  const db = new Database(path.join(w.dataDir, 'hub.sqlite'), { readOnly: true });
  try {
    return db.prepare('SELECT * FROM mail_waiting ORDER BY id').all() as unknown as Row[];
  } finally {
    db.close();
  }
}

const mailOf = (hub: Hub): MailHub => hub.context.server!.mail!;
/** The log's lines about mails (not the start's line about the privacy notice). */
const mailLines = (log: string[]) => log.filter((l) => l.startsWith('mail.') && !l.startsWith('mail.no-privacy-notice'));
const ann = parseAddress('Ann@Example.org')!;
const ben = parseAddress('ben@example.org')!;
const cat = parseAddress('cat@example.org')!;
const dan = parseAddress('dan@example.org')!;
const eve = parseAddress('nobody@example.org')!;

describe('mail that waits survives a restart', () => {
  it('a hub with mails waiting and mails being tried is closed; a new one on the same data sends each once', async () => {
    const w = await world();
    const mail = mailOf(w.hub);
    // Three mails that the relay refuses for now (451): they wait for their second try, 10 seconds on.
    w.relay.fail('message-later', 3);
    mail.queueCode(ann, 'en', 'signup', '12345678');
    mail.queueNotice('password-changed', ben, 'de', { handle: 'ben' });
    mail.queueText('workspace-failed', cat, { subject: 'Example: the workspace of @cat could not be made', text: 'It failed.\n' });
    await waitFor(() => (w.log.filter((l) => / try=1$/.test(l)).length === 3 ? true : undefined));
    // Two more while the relay says nothing at all: they are being tried when the hub stops.
    w.relay.fail('hang');
    mail.queueCode(dan, 'de', 'reset', '87654321');
    mail.queueTurn(eve);
    await waitFor(() => (w.relay.connections === 5 ? true : undefined));

    // What waits is in the database: as much as sending takes, and nothing else.
    const waiting = rows(w);
    expect(waiting.map((r) => [r.kind, r.code, r.recipient, r.tries, r.delivering])).toEqual([
      ['code', 1, 'Ann@example.org', 1, 0],
      ['password-changed', 0, 'ben@example.org', 1, 0],
      ['workspace-failed', 0, 'cat@example.org', 1, 0],
      ['code', 1, 'dan@example.org', 0, 0],
      ['code', 1, null, 0, 0],
    ]);
    expect(waiting[0]!.subject).toBe('1234 5678 is your Example code');
    expect(waiting[0]!.body).toContain('1234 5678');
    expect(waiting[4]).toMatchObject({ subject: '', body: '', ref: mail.ref(eve) });
    for (const row of waiting) expect(row.queued_at).toBe(w.clock.now);

    // The hub stops: the two being tried are ended at once, before their message.
    const stopped = Date.now();
    await w.hub.close();
    expect(Date.now() - stopped).toBeLessThan(2000);
    expect(rows(w).map((r) => [r.recipient, r.tries, r.delivering])).toEqual(waiting.map((r) => [r.recipient, r.tries, 0]));
    const before = w.relay.mails.length;
    expect(before).toBe(0);

    // A new hub on the same data, 10 seconds later, with the relay working again.
    w.relay.fail(null);
    w.clock.advance(10_000);
    const log: string[] = [];
    const hub = restart(w, log);
    await waitFor(() => (rows(w).length === 0 && w.relay.mails.length === 4 ? true : undefined));
    await mailOf(hub).idle();
    // Each sent once; the turn logged in and sent nothing.
    expect(w.relay.mails.map((m) => m.to[0]).sort()).toEqual(['Ann@example.org', 'ben@example.org', 'cat@example.org', 'dan@example.org']);
    expect(codeOf(w.relay.to('Ann@example.org')[0]!.subject)).toBe('12345678');
    expect(codeOf(w.relay.to('dan@example.org')[0]!.subject)).toBe('87654321');
    // Its Date is still the moment it was queued.
    expect(Date.parse(w.relay.to('ben@example.org')[0]!.headers.date!) / 1000).toBe(Math.floor(waiting[1]!.queued_at / 1000));
    // The log says what it says of every mail sent: the code mails and the turn alike, by their reference.
    const ref = (a: typeof ann) => mail.ref(a);
    expect(mailLines(log).sort()).toEqual(
      [
        `mail.code ref=${ref(ann)} ok`,
        `mail.code ref=${ref(dan)} ok`,
        `mail.code ref=${ref(eve)} ok`,
        `mail.sent password-changed ref=${ref(ben)} reply=250 2.0.0`,
        `mail.sent workspace-failed ref=${ref(cat)} reply=250 2.0.0`,
      ].sort(),
    );
    // mail-status: the tries go on where they were (a second try for the three that had one).
    const status = readMailStatus(w.dataDir)!;
    expect(status.sends.map((s) => [s.kind, s.ref, s.try, s.ok]).sort()).toEqual(
      [
        ['code', ref(ann), 2, true],
        ['code', ref(dan), 1, true],
        ['code', ref(eve), 1, true],
        ['password-changed', ref(ben), 2, true],
        ['workspace-failed', ref(cat), 2, true],
      ].sort(),
    );
    expect(JSON.stringify(status)).not.toMatch(/@example\.org|1234 ?5678|8765 ?4321/i);
    // Closed and started once more: nothing is sent again.
    await hub.close();
    hubs.length = 0;
    const third = restart(w, []);
    await mailOf(third).idle();
    expect(w.relay.mails.length).toBe(4);
  });

  it('a mail whose message the relay may have had when the hub ended is given up, not sent twice', async () => {
    const w = await world();
    const mail = mailOf(w.hub);
    // The relay takes the message and never answers it: the hub stops while it waits.
    w.relay.fail('message-silent');
    mail.queueNotice('password-changed', ben, 'en', { handle: 'ben' });
    mail.queueCode(ann, 'en', 'address', '11112222');
    await w.relay.waitForMails(2);
    await waitFor(() => (rows(w).every((r) => r.delivering === 1) ? true : undefined));
    const stopped = Date.now();
    await w.hub.close();
    // It waited a moment for the relay's answer (closeMs), then ended the tries.
    expect(Date.now() - stopped).toBeGreaterThanOrEqual(250);
    expect(rows(w).map((r) => [r.kind, r.delivering, r.tries])).toEqual([
      ['password-changed', 1, 0],
      ['code', 1, 0],
    ]);

    w.relay.fail(null);
    const log: string[] = [];
    const hub = restart(w, log);
    // Given up at once, as a try that failed after its message: a code mail without its reference.
    expect(mailLines(log)).toEqual([
      `mail.failed password-changed ref=${mail.ref(ben)} reply=message unknown try=1, given up`,
      'mail.refused code reply=message unknown try=1, given up',
    ]);
    expect(rows(w)).toEqual([]);
    await mailOf(hub).idle();
    expect(w.relay.mails).toHaveLength(2);
    const status = readMailStatus(w.dataDir)!;
    expect(status.sends.slice(0, 2)).toEqual([
      { at: expect.any(String), kind: 'code', ref: '', try: 1, ok: false, result: 'message unknown' },
      { at: expect.any(String), kind: 'password-changed', ref: mail.ref(ben), try: 1, ok: false, result: 'message unknown' },
    ]);
    // `mail-status` prints it as any other try.
    const out: string[] = [];
    expect(runAdmin(['mail-status'], w.hub.config, { out: (line) => out.push(line), err: (line) => out.push(line) })).toBe(0);
    expect(out.join('\n')).toContain('message unknown');
    expect(out.join('\n')).not.toMatch(/ben@|ann@|1111 ?2222/i);
  });

  it('a row never outlives its mail: sent, given up, refused or dropped, it goes', async () => {
    const w = await world({ ...TIMES, tries: [0, 10, 20] });
    const mail = mailOf(w.hub);
    // Sent.
    mail.queueNotice('password-changed', ann, 'en', { handle: 'ann' });
    await mail.idle();
    expect(rows(w)).toEqual([]);
    // Given up after its third try; and a recipient refused at once. While it waits, one row.
    w.relay.fail('message-later', 2);
    mail.queueNotice('password-changed', ben, 'en', { handle: 'ben' });
    await waitFor(() => (w.log.some((l) => l.endsWith('try=1')) ? true : undefined));
    expect(rows(w).map((r) => [r.recipient, r.tries])).toEqual([['ben@example.org', 1]]);
    w.clock.advance(10);
    mail.tick();
    await waitFor(() => (w.log.some((l) => l.endsWith('try=2')) ? true : undefined));
    w.relay.fail('message-later');
    w.clock.advance(10);
    mail.tick();
    await waitFor(() => (w.log.some((l) => l.endsWith('try=3, given up')) ? true : undefined));
    expect(rows(w)).toEqual([]);
    w.relay.fail('rcpt');
    mail.queueNotice('password-changed', cat, 'en', { handle: 'cat' });
    await mail.idle();
    expect(w.log.at(-1)).toMatch(/try=1, recipient refused$/);
    expect(rows(w)).toEqual([]);
    // Dropped 5 minutes after it was queued, also by a hub that starts after that.
    w.relay.fail('message-later', 1);
    mail.queueNotice('password-changed', dan, 'en', { handle: 'dan' });
    await waitFor(() => (rows(w)[0]?.tries === 1 ? true : undefined));
    await w.hub.close();
    w.relay.fail(null);
    w.clock.advance(5 * 60_000);
    const log: string[] = [];
    const hub = restart(w, log, { ...TIMES, tries: [0, 10, 20] });
    await waitFor(() => (log.some((l) => l.startsWith('mail.dropped')) ? true : undefined));
    expect(log).toContain(`mail.dropped password-changed ref=${mail.ref(dan)}: not sent within 300 seconds`);
    expect(rows(w)).toEqual([]);
    await mailOf(hub).idle();
    expect(w.relay.to('dan@example.org')).toEqual([]);
  });

  it('a code asked for through the path waits in the database as the mail, and goes with it', async () => {
    const w = await world();
    w.relay.fail('hang');
    const invite = createInvite(w.hub.context.server!.accounts, null);
    const browser = w.browser();
    const res = await browser.api('POST', '/api/codes', { purpose: 'signup', invite, address: 'fred@example.org' });
    expect(res.status).toBe(202);
    await waitFor(() => (rows(w).length === 1 ? true : undefined));
    const [row] = rows(w);
    expect(row).toMatchObject({ kind: 'code', code: 1, recipient: 'fred@example.org', tries: 0, delivering: 0 });
    const code = codeOf(row!.subject);
    expect(row!.body).toContain(`${code.slice(0, 4)} ${code.slice(4)}`);
    w.relay.fail(null);
    await w.hub.close();
    // The new hub sends the code; the challenge itself lived in the old hub's memory and ended with it.
    const hub = restart(w, []);
    await waitFor(() => (w.relay.to('fred@example.org').length === 1 ? true : undefined));
    await mailOf(hub).idle();
    expect(codeOf(w.relay.to('fred@example.org')[0]!.subject)).toBe(code);
    expect(rows(w)).toEqual([]);
  });
});

/** The 8 digits of a code mail's subject. */
function codeOf(subject: string): string {
  const match = /^(\d{4}) (\d{4}) /.exec(subject);
  if (!match) throw new Error(`not a code mail: ${subject}`);
  return `${match[1]}${match[2]}`;
}
