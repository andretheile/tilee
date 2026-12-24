// How a mail gets to a person: at once, or in one of two more tries, each on a connection of its own; what is in it; and
// what the log and the operator are told of it. What there is to send comes from codes and new passwords.

import { afterEach, describe, expect, it } from 'vitest';
import { HostileRelay } from '../support/hostile-relay.ts';
import { createMailWorld, type MailWorld, type MailWorldOptions } from '../support/mail-world.ts';
import { resetPassword } from '../support/sign-up.ts';
import { closeWorlds } from '../support/world.ts';

afterEach(closeWorlds);

const NOON = '2026-12-10T12:00:00.000Z';
const BEN = 'ben@example.org';

let world: MailWorld;
/** A server at noon, and Ben who has an address. */
async function start(options: MailWorldOptions = {}): Promise<void> {
  world = await createMailWorld({ at: NOON, ...options });
  await world.addUser('ben', 'Ben Example', { address: BEN });
  await world.settled();
}
const forgot = async (address: string, language = 'en') => (await world.browser().api('POST', '/api/codes', { purpose: 'reset', address, language })).status;
/** The clock moves on, and the server looks at what waits. */
async function later(ms: number): Promise<void> {
  await world.pass(ms);
  await world.round('mail');
  await world.settled();
}
/** What the log said since the last time of the mails to one kind of person. */
function said(): string[] {
  const lines = world.log.filter((line) => /^mail\.(sent|failed|refused|dropped|code)\b/.test(line));
  world.log.length = 0;
  return lines;
}
const waiting = () => (world.db.prepare('SELECT COUNT(*) AS n FROM mail_waiting').get() as { n: number }).n;
/** Ben sets a new password; the relay is then as `failure` says to the mail that tells him so. */
async function newPassword(...failure: Parameters<MailWorld['relay']['fail']>): Promise<void> {
  world.relay.fail(null);
  await resetPassword(world, BEN, 'en', () => {
    said();
    world.relay.connections = 0;
    world.relay.fail(...failure);
  });
  await world.settled();
}
const toldBen = () => world.relay.to(BEN).filter(({ subject }) => subject === 'Your Example password was changed').length;

describe('a mail that the relay does not take', () => {
  it('is tried again after 10 seconds and after a minute, with the date of when it was asked for; the log has each try, by a reference', async () => {
    await start();
    await newPassword('message-later', 2);
    expect([toldBen(), waiting()]).toEqual([0, 1]);
    await later(9000);
    expect(world.relay.connections).toBe(1);
    await later(1000);
    expect([toldBen(), world.relay.connections]).toEqual([0, 2]);
    await later(49_000);
    expect(world.relay.connections).toBe(2);
    await later(1000);
    expect([toldBen(), world.relay.connections, waiting()]).toEqual([1, 3, 0]);
    expect(Date.parse(world.relay.to(BEN).at(-1)!.headers.date!)).toBe(Date.parse(NOON));

    const lines = said().filter((line) => !line.startsWith('mail.code'));
    expect(lines).toEqual([
      expect.stringMatching(/^mail\.failed .*password-changed.* ref=\w{8} .*message 451 4\.3\.0.* try=1/),
      expect.stringMatching(/^mail\.failed .*password-changed.* ref=\w{8} .*message 451 4\.3\.0.* try=2/),
      expect.stringMatching(/^mail\.sent .*password-changed.* ref=\w{8} .*250 2\.0\.0/),
    ]);
    expect(new Set(lines.map((line) => /ref=(\w+)/.exec(line)![1])).size).toBe(1);
    expect(world.log.join('\n')).not.toContain('ben@');
  });

  it('is given up after the third try, or five minutes after it was asked for', async () => {
    await start();
    await newPassword('message-later');
    await later(10_000);
    await later(50_000);
    expect(said().at(-1)).toMatch(/^mail\.failed .*try=3.*given up/);
    world.relay.fail(null);
    await later(60_000);
    expect([toldBen(), world.relay.connections, waiting()]).toEqual([0, 3, 0]);

    await newPassword('message-later', 1);
    await later(5 * 60_000);
    expect(said().at(-1)).toMatch(/^mail\.dropped .*password-changed.* ref=\w{8}.*300/);
    expect([toldBen(), world.relay.connections, waiting()]).toEqual([0, 1, 0]);
  });

  it('is not tried again where the relay knows no such mailbox', async () => {
    await start();
    await newPassword('rcpt');
    expect(said().at(-1)).toMatch(/^mail\.failed .*rcpt 550 5\.1\.1.* try=1.*recipient refused/);
    world.relay.fail(null);
    await later(60_000);
    expect([toldBen(), world.relay.connections, waiting()]).toEqual([0, 1, 0]);
  });
});

it('twenty go at once, each on a connection of its own, and the others as soon as one is through', async () => {
  const relay = await HostileRelay.start({ latencyMs: 60 });
  await start({ through: relay });
  const people = Array.from({ length: 25 }, (_, n) => `person${n}`);
  for (const handle of people) await world.addUser(handle, handle, { address: `${handle}@example.org` });
  const statuses = await Promise.all(people.map((handle) => forgot(`${handle}@example.org`)));
  expect(new Set(statuses)).toEqual(new Set([202]));
  await world.settled();
  expect(relay.received.map(({ to }) => to).sort()).toEqual(people.map((handle) => `${handle}@example.org`).sort());
  expect(relay.maxOpen).toBe(20);
  for (const { data } of relay.received) expect(Date.parse(/^Date: (.*)$/m.exec(data)![1]!)).toBe(Date.parse(NOON));
});

describe('a mail to nobody', () => {
  it('is a login at the relay like any other, and the log and the operator are told the same of it', async () => {
    await start();
    /** What there is to see of a code for this address, but for its time and its reference. */
    const seen = async (address: string) => {
      said();
      const { logins } = world.relay;
      expect(await forgot(address)).toBe(202);
      await world.settled();
      const alike = (line = '') => line.replace(/ref=\w{8}/, 'ref=…').replace(/20\d\d-\S+ \S+/, '…');
      const [newest] = (await world.admin('mail-status')).split('\n').slice(4);
      return { logins: world.relay.logins - logins, log: world.log.map(alike), status: alike(newest) };
    };
    const known = await seen(BEN);
    expect(known).toMatchObject({ logins: 1, log: [expect.stringMatching(/^codes\.started\b/), expect.stringMatching(/^mail\.code .*\bok\b/)], status: expect.stringMatching(/ code .*try 1 .*sent/) });
    expect(await seen('nobody@example.org')).toEqual(known);
    expect(world.relay.mails.map(({ to }) => to)).toEqual([[BEN]]);
  });
});

it('the operator sees the last 20 tries, the newest first, and no address', async () => {
  await start();
  for (let n = 0; n < 21; n++) expect(await forgot(`nobody${n}@example.org`)).toBe(202);
  await world.settled();
  await newPassword('message-later');
  const tries = (await world.admin('mail-status')).split('\n').slice(4);
  expect(tries).toHaveLength(20);
  expect(tries[0]).toMatch(/ password-changed +ref=\w{8} +try 1 +failed +message 451 4\.3\.0$/);
  expect(tries[1]).toMatch(/ code +ref=\w{8} +try 1 +sent +ok$/);
  expect(await world.admin('mail-status')).not.toMatch(/nobody|ben@/);
});

it('what is told to people counts among the mails of the hour, as the codes that they ask for do', async () => {
  await start({ env: { MAIL_PER_HOUR: '8' } });
  await world.person('anna', 'anna@example.org');
  await newPassword(null);
  const anna = await world.signedIn('anna');
  const asks = async (n: number) => (await anna.api('POST', '/api/me/address', { address: `anna${n}@example.org`, password: 'correct horse battery staple' })).body.error?.code;
  for (let n = 0; n < 6; n++) expect(await asks(n)).toBeUndefined();
  expect(await asks(6)).toBe('mail_unavailable');
});

it('a mail is in the language of the page that it came from, and says why it came and what to do', async () => {
  await start();
  await resetPassword(world, BEN, 'en');
  await resetPassword(world, BEN, 'de');
  const [, english, , german] = await world.mailsTo(BEN);
  expect([english!.subject, english!.text]).toEqual([
    'Your Example password was changed',
    "The password of the Example board @ben was changed just now, with a code sent to this address. If that wasn't you, ask the person who runs Example for help at once.\n\nThis address doesn't receive replies. Questions? Ask the person who invited you to Example.\n",
  ]);
  expect([german!.subject, german!.text]).toEqual([
    'Dein Passwort für Example wurde geändert',
    'Das Passwort des Boards @ben bei Example wurde gerade geändert, mit einem Code an diese Adresse. Warst du das nicht, dann bitte sofort die Person, die Example betreibt, um Hilfe.\n\nAn diese Adresse kannst du nicht antworten. Fragen? Wende dich an die Person, die dich zu Example eingeladen hat.\n',
  ]);
});
