// A server that stops while mails wait or are on their way: what waits is kept, and nothing arrives twice.

import { afterEach, beforeEach, expect, it } from 'vitest';
import { codeIn, createMailWorld, type MailWorld } from '../support/mail-world.ts';
import { resetPassword } from '../support/sign-up.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds } from '../support/world.ts';

afterEach(closeWorlds);

const NOON = '2026-12-10T12:00:00.000Z';

let world: MailWorld;
beforeEach(async () => {
  world = await createMailWorld({ at: NOON });
  for (const handle of ['ann', 'ben', 'dan']) await world.addUser(handle, handle, { address: `${handle}@example.org` });
  await world.settled();
});

/** What waits, in the form that every version of the server reads. */
interface Row {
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
const rows = () => world.db.prepare('SELECT * FROM mail_waiting ORDER BY id').all() as unknown as Row[];
const forgot = async (handle: string, language = 'en') =>
  expect((await world.browser().api('POST', '/api/codes', { purpose: 'reset', address: `${handle}@example.org`, language })).status).toBe(202);
const arrived = () => world.relay.mails.map(({ to }) => to[0]);
const said = () => world.log.filter((line) => /^mail\.(sent|failed|refused|dropped|code)\b/.test(line));

it('mails that wait, and those that the relay was only greeted for, go out once when the server is there again', async () => {
  await resetPassword(world, 'ben@example.org', 'de', () => world.relay.fail('message-later', 2));
  await forgot('ann');
  await world.settled();
  // The relay says nothing at all: these are on their way when the server stops.
  world.relay.fail('hang');
  const { connections } = world.relay;
  await forgot('dan', 'de');
  await forgot('nobody');
  await waitFor(() => world.relay.connections === connections + 2);
  const kept = rows();
  expect(kept.map(({ kind, code, recipient, tries, delivering }) => [kind, code, recipient, tries, delivering])).toEqual([
    ['password-changed', 0, 'ben@example.org', 1, 0],
    ['code', 1, 'ann@example.org', 1, 0],
    ['code', 1, 'dan@example.org', 0, 0],
    ['code', 1, null, 0, 0],
  ]);
  expect(kept.at(-1)).toMatchObject({ subject: '', body: '', ref: expect.stringMatching(/^\w{8}$/) });
  world.log.length = 0;
  world.relay.mails.length = 0;

  const stops = performance.now();
  await world.restart(async () => {
    expect(performance.now() - stops).toBeLessThan(2500);
    world.relay.fail(null);
    await world.pass(10_000);
  });
  await waitFor(() => rows().length === 0);
  await world.settled();
  expect(arrived().sort()).toEqual(['ann@example.org', 'ben@example.org', 'dan@example.org']);
  // The same mails: the code that was asked for, and the date of when it was.
  const [ann, dan] = ['ann', 'dan'].map((handle) => world.relay.to(`${handle}@example.org`)[0]!);
  expect([codeIn(ann), codeIn(dan)]).toEqual([codeIn(kept[1] as never), codeIn(kept[2] as never)]);
  expect(Date.parse(dan!.headers.date!)).toBe(Date.parse(NOON));
  expect(said().map((line) => line.split(/[\s:]/, 1)[0]).sort()).toEqual(['mail.code', 'mail.code', 'mail.code', 'mail.sent']);
  // The tries go on where they were.
  const tries = (await world.admin('mail-status')).split('\n').slice(4);
  for (const [kind, ref, number] of [[kept[0]!.kind, kept[0]!.ref, 2], ['code', kept[1]!.ref, 2], ['code', kept[2]!.ref, 1], ['code', kept[3]!.ref, 1]]) {
    expect(tries.filter((line) => line.includes(` ${kind} `) && line.includes(`ref=${ref}  try ${number}  sent`)), `${kind} ${ref}`).toHaveLength(1);
  }

  await world.restart();
  await world.settled();
  expect(world.relay.mails).toHaveLength(3);
});

it('one that the relay may have had when the server stopped is given up, since it could arrive twice', async () => {
  await resetPassword(world, 'ben@example.org', 'en', () => world.relay.fail('message-silent'));
  await forgot('ann');
  await waitFor(() => rows().length === 2 && rows().every(({ delivering }) => delivering === 1));
  const [ofBen, ofAnn] = rows();
  await waitFor(() => world.relay.to('ann@example.org').length === 1 && world.relay.to('ben@example.org').length === 2);
  world.log.length = 0;
  await world.restart(() => world.relay.fail(null));
  await waitFor(() => rows().length === 0);
  await world.settled();
  expect(arrived().sort()).toEqual(['ann@example.org', 'ben@example.org', 'ben@example.org']);
  // Nobody can say whether they came. The code's is told without its reference, since only a mail can meet this.
  expect(said().sort()).toEqual([
    expect.stringMatching(new RegExp(`^mail\\.failed .*password-changed.* ref=${ofBen!.ref} .*message unknown.* try=1.*given up`)),
    expect.stringMatching(/^mail\.refused .*code.*message unknown.* try=1.*given up/),
  ]);
  expect(said().join('\n')).not.toContain(ofAnn!.ref);
  expect(await world.admin('mail-status')).toContain('message unknown');
});

it('one whose five minutes went by meanwhile is dropped', async () => {
  await resetPassword(world, 'ben@example.org', 'en', () => world.relay.fail('message-later', 1));
  await world.settled();
  expect(rows()).toHaveLength(1);
  world.log.length = 0;
  await world.restart(async () => void (await world.pass(5 * 60_000)));
  await waitFor(() => rows().length === 0);
  await world.settled();
  expect(said()).toEqual([expect.stringMatching(/^mail\.dropped .*password-changed/)]);
  expect(world.relay.to('ben@example.org')).toHaveLength(1);
});
