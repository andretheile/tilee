// Ways to learn whether an address has an account, or to make the hub send or stop sending mail,
// each tried as an attack, with what must hold against it: one count per address however spelled,
// limits per invitation and account, tries counted only at live codes, and a log that tells nothing.

import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createInvite, memoryDir, moment, removeTempDirs, waitFor } from './helpers.ts';
import { HostileRelay, type HostileOptions } from './hostile-relay.ts';
import { Browser, codeIn, createMailWorld, PASSWORD, type MailWorld, type MailWorldOptions } from './mail-world.ts';

let world: MailWorld | undefined;
let relay: HostileRelay | undefined;
const w = () => world!;
const server = () => w().hub.context.server!;
afterEach(async () => {
  await world?.close();
  await relay?.close();
  world = undefined;
  relay = undefined;
});
afterAll(removeTempDirs);

async function setUp(options: MailWorldOptions = {}): Promise<MailWorld> {
  // The default of MAIL_PER_HOUR on a server (the tests' world uses 1000) unless a test says otherwise.
  world = await createMailWorld({ ...options, mail: { perHour: 60, ...options.mail } });
  return world;
}

/** A world whose relay misbehaves as it is told. */
async function hostile(options: HostileOptions, world: MailWorldOptions = {}): Promise<MailWorld> {
  relay = await HostileRelay.start(options);
  return setUp({ ...world, mail: { host: relay.host, port: relay.port, tls: 'starttls', ...world.mail }, hub: { mailCa: relay.certificate.cert, ...world.hub } });
}

const from = (client: string) => new Browser(w(), client);

describe('the count of failed sign-ins', () => {
  /** Five wrong sign-ins with `address`, then one with `variant`, all from one client address. */
  async function probe(address: string, variant: string): Promise<number> {
    const browser = w().browser();
    for (let i = 0; i < 5; i++) expect((await browser.api('POST', '/api/session', { login: address, password: `wrong password ${i}` })).status).toBe(401);
    return (await browser.api('POST', '/api/session', { login: variant, password: 'wrong password 5' })).status;
  }

  it('every spelling of one address is one count, with an account or without: a second spelling says nothing', async () => {
    await setUp();
    await w().person('kim', 'kim@example.org');
    for (const variant of ['kim@ｅxample.org', 'kim@example。org', 'kim@exam­ple.org', 'KIM@EXAMPLE.ORG']) {
      const other = variant.replace(/^kim/i, (m) => (m === 'kim' ? 'nobody' : 'NOBODY'));
      expect(await probe('kim@example.org', variant), variant).toBe(429);
      expect(await probe('nobody@example.org', other), other).toBe(429);
    }
  });

  it('so no spelling gives an account more than its five tries; the handle has its own five', async () => {
    await setUp();
    await w().person('kim', 'kim@example.org');
    const browser = w().browser();
    for (const login of ['kim@ｅxample.org', 'kim@example。org', 'Kim@Example.org', 'kim@exam­ple.org', 'kim@example.org']) {
      expect((await browser.api('POST', '/api/session', { login, password: 'wrong' })).status).toBe(401);
    }
    expect((await browser.api('POST', '/api/session', { login: 'kim@ＥＸＡＭＰＬＥ.org', password: PASSWORD })).status).toBe(429);
    expect((await browser.api('POST', '/api/session', { login: 'kim', password: PASSWORD })).status).toBe(200);
  });
});

/** Waits until the wall clock is `ms` milliseconds into a second. */
async function atMs(ms: number): Promise<void> {
  const wait = (ms - (Date.now() % 1000) + 1000) % 1000;
  await new Promise((resolve) => setTimeout(resolve, wait));
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

describe('the arrival and the Date of one’s own mail', () => {
  it('say nothing about another address, with places free and with the other places taken', { timeout: 90_000 }, async () => {
    // A slow relay, 60 ms for each answer: about 0.7 seconds for a session. The hub on the real
    // clock, with its data in memory: every mail is a row written when it is queued, sent and done
    // (19 at once below), and on a busy disk such writes varied the arrivals by more than is judged.
    // An arrival is judged less the time this thread waited for a processor meanwhile (helpers.ts,
    // moment): a busy machine adds that to one trial and not to the next.
    await hostile({ latencyMs: 60 }, { mail: { perHour: 10_000 }, hub: { now: Date.now }, config: { dataDir: await memoryDir('hub-world-') } });
    // An account of its own for each trial that asks for one: the limit per address is 5 an hour.
    for (let i = 0; i < 6; i++) await w().person(`kim${i}`, `kim${i}@example.org`);
    let knownTrial = 0;
    const mail = server().mail!;
    const rows: { full: boolean; target: string; shift: number; arrival: number }[] = [];
    let trial = 0;
    for (const full of [false, true]) {
      for (let round = 0; round < 6; round++) {
        trial += 1;
        const target = round % 2 === 0 ? `kim${knownTrial++}@example.org` : `nobody${trial}@example.org`;
        const own = `me${trial}@attacker.example.org`;
        await atMs(200);
        const asked = Date.now();
        const askedMoment = moment();
        expect((await w().browser().api('POST', '/api/codes', { purpose: 'reset', address: target })).status).toBe(202);
        // The stranger's place first, as it is asked for first.
        await new Promise((resolve) => setTimeout(resolve, 10));
        // The other places taken: 19 mails of other people, each a whole session.
        if (full) for (let i = 0; i < 19; i++) mail.queueNotice('password-changed', { lookup: `filler${trial}-${i}@example.org`, display: `filler${trial}-${i}@example.org` }, 'en', { handle: 'x' });
        const invite = createInvite(server().accounts, null);
        expect((await w().browser().api('POST', '/api/codes', { purpose: 'signup', invite, address: own })).status).toBe(202);
        await waitFor(() => relay!.received.find((m) => m.to === own), 10_000);
        const received = relay!.received.find((m) => m.to === own)!;
        const date = Date.parse(/^Date: (.*)$/m.exec(received.data)![1]!);
        const arrival = received.moment.at - askedMoment.at - (received.moment.waited - askedMoment.waited);
        rows.push({ full, target, shift: Math.floor(date / 1000) - Math.floor(asked / 1000), arrival });
        await w().settle();
      }
    }
    for (const full of [false, true]) {
      const these = rows.filter((r) => r.full === full);
      // The Date is the moment the mail was queued: the second it was asked for, always.
      for (const row of these) expect(row.shift, `${row.target}, places ${full ? 'taken' : 'free'}`).toBe(0);
      const known = median(these.filter((r) => r.target.startsWith('kim')).map((r) => r.arrival));
      const unknown = median(these.filter((r) => !r.target.startsWith('kim')).map((r) => r.arrival));
      // A session takes about 600 ms here: a mail that waited behind another would arrive that much later.
      expect(Math.abs(known - unknown), `places ${full ? 'taken' : 'free'}: known ${known.toFixed(0)} ms, unknown ${unknown.toFixed(0)} ms`).toBeLessThan(150);
    }
    // With the places taken, the own mail did wait: for the stranger's place, whichever it was.
    const waited = median(rows.filter((r) => r.full).map((r) => r.arrival)) - median(rows.filter((r) => !r.full).map((r) => r.arrival));
    expect(waited).toBeGreaterThan(300);
  });
});

describe('what an invitation link and an account can send', () => {
  it('an invitation sends at most 10 code mails a day, to at most 5 addresses; plus tags are one address', { timeout: 60_000 }, async () => {
    await setUp();
    const invite = createInvite(server().accounts, null);
    let accepted = 0;
    const limits = new Set<string>();
    for (let hour = 0; hour < 2; hour++) {
      let n = 0;
      for (let c = 1; c <= 6; c++) {
        for (let i = 0; i < 10; i++) {
          const res = await from(`198.18.${hour}.${c}`).api('POST', '/api/codes', { purpose: 'signup', invite, address: `victim+${hour}-${n++}@example.org` });
          if (res.status === 202) accepted++;
          else {
            expect(res.status).toBe(429);
            expect(res.body.error.code).toBe('too_many_codes');
            limits.add(res.body.limit);
          }
        }
      }
      await w().settle();
      w().clock.advance(60 * 60_000);
    }
    await w().settle();
    const toVictim = w().relay.mails.filter((m) => m.to.some((to) => /^victim\+/.test(to)));
    // One mailbox: five in the first hour, five in the second, then the invitation's day is over.
    expect(accepted).toBe(10);
    expect(toVictim).toHaveLength(10);
    expect([...limits]).toEqual(['address']);
    // Five different addresses in its life: a sixth is refused, a known one still goes.
    const fresh = createInvite(server().accounts, null);
    for (let i = 0; i < 5; i++) expect((await w().browser().api('POST', '/api/codes', { purpose: 'signup', invite: fresh, address: `person${i}@example.com` })).status).toBe(202);
    const sixth = await w().browser().api('POST', '/api/codes', { purpose: 'signup', invite: fresh, address: 'person5@example.com' });
    expect(sixth.status).toBe(429);
    expect(sixth.body).toMatchObject({ error: { code: 'too_many_codes' }, limit: 'invitation' });
    expect((await w().browser().api('POST', '/api/codes', { purpose: 'signup', invite: fresh, address: 'person0@example.com' })).status).toBe(202);
    // Ten code mails in 24 hours: four more go, the next is the invitation's limit.
    for (let i = 1; i <= 4; i++) expect((await w().browser().api('POST', '/api/codes', { purpose: 'signup', invite: fresh, address: `person${i}@example.com` })).status).toBe(202);
    const eleventh = await w().browser().api('POST', '/api/codes', { purpose: 'signup', invite: fresh, address: 'person0@example.com' });
    expect(eleventh.body).toMatchObject({ error: { code: 'too_many_codes' }, limit: 'invitation' });
  });

  it('an account asks for at most 10 code mails a day for its address', async () => {
    await setUp();
    await w().person('sam');
    const signedIn = await w().signedIn('sam');
    // The same session from addresses of its own, so that the limit per client address stays out of the way.
    const session = (i: number) => {
      const b = new Browser(w(), `203.0.113.${i + 1}`);
      for (const [name, value] of signedIn.cookies) b.cookies.set(name, value);
      return b;
    };
    for (let i = 0; i < 10; i++) expect((await session(i).api('POST', '/api/me/address', { address: `sam${i}@example.org`, password: PASSWORD })).status).toBe(202);
    const eleventh = await session(10).api('POST', '/api/me/address', { address: 'sam10@example.org', password: PASSWORD });
    expect(eleventh.status).toBe(429);
    expect(eleventh.body).toMatchObject({ error: { code: 'too_many_codes' }, limit: 'account' });
  });

  it('the same for an address that has an account and one that has not', async () => {
    await setUp();
    await w().person('kim', 'kim@example.org');
    for (const address of ['kim@example.org', 'nobody@example.org']) {
      const invite = createInvite(server().accounts, null);
      const local = address.split('@')[0];
      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) statuses.push((await w().browser().api('POST', '/api/codes', { purpose: 'signup', invite, address: `${local}+${i}@example.org` })).status);
      expect(statuses, address).toEqual([202, 202, 202, 202, 202, 429]);
    }
  });

  it('withdrawing an invitation ends its challenges', async () => {
    await setUp({ config: { admins: ['ruth'] } });
    w().addUser('ruth');
    const made = await w().api('POST', '/api/admin/invitations', { as: 'ruth', body: {} });
    const invite = made.body.link.split('/').at(-1);
    const browser = w().browser();
    expect((await browser.api('POST', '/api/codes', { purpose: 'signup', invite, address: 'late@example.org' })).status).toBe(202);
    expect((await w().api('DELETE', `/api/admin/invitations/${made.body.invitation.id}`, { as: 'ruth' })).status).toBe(200);
    expect((await browser.api('GET', '/api/codes/current')).status).toBe(404);
    expect((await browser.api('POST', '/api/codes/current/resend')).status).toBe(404);
  });
});

describe('mail being down', () => {
  it('while the relay takes the login but refuses to send, mail stays up for every address', async () => {
    const outcome: Record<string, number> = {};
    for (const address of ['kim@example.org', 'nobody@example.org']) {
      await hostile({ mail: () => '550 5.7.1 Sender address rejected: not owned by user' }, { hub: { mailTimes: { tries: [0, 0, 0] } } });
      await w().person('kim', 'kim@example.org');
      expect(await server().mail!.check()).toBe(true);
      expect((await w().browser().api('POST', '/api/codes', { purpose: 'reset', address })).status).toBe(202);
      await w().settle();
      outcome[address] = (await w().browser().api('POST', '/api/codes', { purpose: 'reset', address: 'probe@example.org' })).status;
      await world!.close();
      await relay!.close();
      world = undefined;
      relay = undefined;
    }
    expect(outcome).toEqual({ 'kim@example.org': 202, 'nobody@example.org': 202 });
  });

  it('a code mail that the relay answers 4xx at RCPT TO takes nothing away from anybody', async () => {
    await hostile(
      { rcpt: (to) => (to.endsWith('@blackhole.example.org') ? `450 4.1.2 <${to}>: Recipient address rejected: Domain not found` : '250 2.1.5 Ok') },
      { hub: { mailTimes: { tries: [0, 0, 0] } } },
    );
    await w().person('kim', 'kim@example.org');
    const invite = createInvite(server().accounts, null);
    expect((await w().browser().api('POST', '/api/codes', { purpose: 'signup', invite, address: 'x@blackhole.example.org' })).status).toBe(202);
    await w().settle();
    expect(w().log.filter((l) => l.startsWith('mail.refused code reply=rcpt 450 4.1.2'))).toHaveLength(3);
    expect(w().log.some((l) => l.startsWith('mail.down'))).toBe(false);
    expect((await w().browser().api('POST', '/api/codes', { purpose: 'reset', address: 'kim@example.org' })).status).toBe(202);
  });

  it('a relay that refuses the login takes mail down for every address alike', async () => {
    await hostile({ auth: () => '535 5.7.8 Authentication credentials invalid' }, { hub: { mailTimes: { tries: [0], downMs: 100 } } });
    await w().person('kim', 'kim@example.org');
    expect((await w().browser().api('POST', '/api/codes', { purpose: 'reset', address: 'nobody@example.org' })).status).toBe(202);
    // A turn fails at the login as a mail would: the check follows, and fails.
    await waitFor(() => (w().log.some((l) => l.startsWith('mail.down')) ? true : undefined));
    for (const address of ['kim@example.org', 'nobody@example.org']) expect((await w().browser().api('POST', '/api/codes', { purpose: 'reset', address })).body.error.code).toBe('mail_unavailable');
  });
});

describe('the hour’s allowance', () => {
  it('codes for a new password spend at most a quarter of it; registrations keep the rest', async () => {
    await setUp();
    let n = 0;
    let accepted = 0;
    for (let c = 1; c <= 6; c++) {
      for (let i = 0; i < 10; i++) {
        const res = await from(`2001:db8:0:${c}::1`).api('POST', '/api/codes', { purpose: 'reset', address: `nobody${n++}@example.org` });
        if (res.status === 202) accepted++;
        else expect(res.body.error.code).toBe('mail_unavailable');
      }
    }
    expect(accepted).toBe(15);
    await w().settle();
    expect(w().relay.mails).toHaveLength(0);
    const signup = await w().browser().api('POST', '/api/codes', { purpose: 'signup', invite: createInvite(server().accounts, null), address: 'new@example.org' });
    expect(signup.status).toBe(202);
  });
});

describe('tries at codes', () => {
  it('a try counts against its client address only when it reaches a live code: an ended challenge fills nothing', { timeout: 120_000 }, async () => {
    await setUp({ mail: { perHour: 1000 } });
    await w().person('kim', 'kim@example.org');
    const attacker = w().browser();
    expect((await attacker.api('POST', '/api/codes', { purpose: 'reset', address: 'nobody@example.org' })).status).toBe(202);
    for (let i = 0; i < 10_000; i++) {
      const b = new Browser(w(), `2001:db8:aa:${i.toString(16)}::1`);
      for (const [name, value] of attacker.cookies) b.cookies.set(name, value);
      const res = await b.api('POST', '/api/codes/current/verify', { code: '00000000' });
      expect([400, 410]).toContain(res.status);
    }
    const kim = w().browser();
    expect((await kim.api('POST', '/api/codes', { purpose: 'reset', address: 'kim@example.org' })).status).toBe(202);
    const code = codeIn((await w().mailsTo('kim@example.org')).at(-1));
    expect((await kim.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
  });

  it('a try at a verified or ended code is not counted either', async () => {
    await setUp();
    const browser = w().browser();
    expect((await browser.api('POST', '/api/codes', { purpose: 'reset', address: 'nobody@example.org' })).status).toBe(202);
    for (let i = 0; i < 5; i++) await browser.api('POST', '/api/codes/current/verify', { code: '1' });
    for (let i = 0; i < 40; i++) expect((await browser.api('POST', '/api/codes/current/verify', { code: '1' })).status).toBe(410);
    // 5 tries counted of 30: a new challenge still takes 25 more.
    expect((await browser.api('POST', '/api/codes', { purpose: 'reset', address: 'nobody2@example.org' })).status).toBe(202);
    expect((await browser.api('POST', '/api/codes/current/verify', { code: '1' })).status).toBe(400);
  });
});

describe('sending again checks the invitation and REGISTRATION', () => {
  it('a used invitation, and registration closed since', async () => {
    await setUp();
    const invite = createInvite(server().accounts, null);
    const browser = w().browser();
    expect((await browser.api('POST', '/api/codes', { purpose: 'signup', invite, address: 'again@example.org' })).status).toBe(202);
    w().clock.advance(30_000);
    w().hub.config.registration = 'closed';
    expect((await browser.api('POST', '/api/codes/current/resend')).body.error.code).toBe('registration_closed');
    w().hub.config.registration = 'invite';
    server().accounts.acceptInvite(invite, { handle: 'someone', name: 'Someone', password: 'x' });
    const used = await browser.api('POST', '/api/codes/current/resend');
    expect(used.status).toBe(404);
    expect(used.body.error.code).toBe('invalid_invite');
    await w().settle();
    expect(w().relay.to('again@example.org')).toHaveLength(1);
  });
});

describe('the notes', () => {
  it('a verified challenge for a new password stays usable 10 minutes, its cookie as long', async () => {
    await setUp();
    await w().person('kim', 'kim@example.org');
    const browser = w().browser();
    await browser.api('POST', '/api/codes', { purpose: 'reset', address: 'kim@example.org' });
    const verified = await browser.api('POST', '/api/codes/current/verify', { code: codeIn((await w().mailsTo('kim@example.org'))[0]) });
    expect(verified.headers.getSetCookie()[0]).toMatch(/Max-Age=600;/);
    w().clock.advance(10 * 60_000 - 1000);
    expect((await browser.api('GET', '/api/codes/current')).body.state).toBe('verified');
    w().clock.advance(1000);
    expect((await browser.api('GET', '/api/codes/current')).status).toBe(404);
    expect((await browser.api('POST', '/api/password-reset', { password: 'a brand new password' })).body.error.code).toBe('no_challenge');
  });

  it('the log says the same for a code whose address has an account and one whose has not', async () => {
    await setUp();
    await w().person('kim', 'kim@example.org');
    const linesFor = async (address: string) => {
      const from = w().log.length;
      const browser = w().browser();
      await browser.api('POST', '/api/codes', { purpose: 'reset', address });
      await w().settle();
      await browser.api('POST', '/api/codes/current/verify', { code: '1' });
      w().clock.advance(30_000);
      await browser.api('POST', '/api/codes/current/resend');
      await w().settle();
      const ref = server().codes!.ref({ lookup: address, display: address });
      return w().log.slice(from).map((line) => line.split(ref).join('<ref>'));
    };
    const known = await linesFor('kim@example.org');
    const unknown = await linesFor('nobody@example.org');
    expect(known).toEqual(unknown);
    expect(known).toEqual(['codes.started reset ref=<ref>', 'mail.code ref=<ref> ok', 'codes.wrong reset ref=<ref> left=4', 'codes.resent reset ref=<ref>', 'mail.code ref=<ref> ok']);
    // And mail-status alike.
    const status = server().mail!.status().sends.slice(0, 4).map((send) => ({ ...send, at: '', ref: '' }));
    expect(status[0]).toEqual(status[2]);
  });
});
