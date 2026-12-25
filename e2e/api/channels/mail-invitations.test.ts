// What somebody can do with the link of an invitation, which anybody may have got hold of: how much mail it sends to
// people who want none, and that it tells nothing of whether they have an account.

import { afterEach, expect, it } from 'vitest';
import { codeIn, createMailWorld, PASSWORD, type Browser, type MailWorld } from '../support/mail-world.ts';
import { codeOf, invite } from '../support/sign-up.ts';
import { closeWorlds } from '../support/world.ts';

afterEach(closeWorlds);

const HOUR_MS = 60 * 60_000;

let world: MailWorld;
const asks = (browser: Browser, address: string, invitation: string) => browser.api('POST', '/api/codes', { purpose: 'signup', address, invite: invitation });

it('an invitation sends ten codes a day to five addresses at most; what stands after a plus makes no other one', async () => {
  world = await createMailWorld();
  const [annoying, spread] = [await invite(world), await invite(world)];
  const statuses = async (invitation: string, addresses: string[]) => {
    const answers = [];
    for (const address of addresses) answers.push(await asks(world.browser(), address, invitation));
    return answers.map(({ status, body }) => (status === 202 ? 'sent' : `${status} ${body.error.code} ${body.limit}`));
  };
  const plus = (from: number, count: number) => Array.from({ length: count }, (_, n) => `victim+${from + n}@example.org`);
  const sent = (count: number) => Array.from({ length: count }, () => 'sent');
  expect(await statuses(annoying, plus(0, 7))).toEqual([...sent(5), ...Array(2).fill('429 too_many_codes address')]);
  await world.pass(HOUR_MS);
  expect(await statuses(annoying, plus(10, 6))).toEqual([...sent(5), '429 too_many_codes address']);
  await world.settled();
  expect(world.relay.mails).toHaveLength(10);

  const five = Array.from({ length: 5 }, (_, n) => `person${n}@example.com`);
  expect(await statuses(spread, [...five, 'person5@example.com'])).toEqual([...sent(5), '429 too_many_codes invitation']);
  expect(await statuses(spread, [...five, five[0]!])).toEqual([...sent(5), '429 too_many_codes invitation']);
});

it('the limit of an address is the same whether it has an account or not', async () => {
  world = await createMailWorld();
  await world.person('kim', 'kim@example.org');
  for (const who of ['kim', 'nobody']) {
    const invitation = await invite(world);
    const statuses = [];
    for (let n = 0; n < 6; n++) statuses.push((await asks(world.browser(), `${who}+${n}@example.org`, invitation)).status);
    expect(statuses, who).toEqual([202, 202, 202, 202, 202, 429]);
  }
});

it('an invitation that was withdrawn or used meanwhile sends nothing again', async () => {
  world = await createMailWorld({ env: { ADMINS: 'ruth' } });
  await world.addUser('ruth');
  const made = await world.api('POST', '/api/admin/invitations', { as: 'ruth', body: {} });
  const withdrawn = world.browser();
  expect((await asks(withdrawn, 'late@example.org', codeOf(made.body.link))).status).toBe(202);
  expect((await world.api('DELETE', `/api/admin/invitations/${made.body.invitation.id}`, { as: 'ruth' })).status).toBe(200);
  await world.pass(30_000);
  expect((await withdrawn.api('GET', '/api/codes/current')).status).toBe(404);
  expect((await withdrawn.api('POST', '/api/codes/current/resend')).status).toBe(404);

  const invitation = await invite(world);
  const [slow, fast] = [world.browser(), world.browser()];
  for (const [browser, address] of [[slow, 'slow@example.org'], [fast, 'fast@example.org']] as const) expect((await asks(browser, address, invitation)).status).toBe(202);
  expect((await fast.api('POST', '/api/codes/current/verify', { code: codeIn((await world.mailsTo('fast@example.org'))[0]) })).status).toBe(200);
  expect((await fast.api('POST', '/api/signup', { handle: 'fast', name: 'Fast', password: PASSWORD })).status).toBe(201);
  await world.pass(30_000);
  const again = await slow.api('POST', '/api/codes/current/resend');
  expect([again.status, again.body.error.code]).toEqual([404, 'invalid_invite']);
  expect(await world.mailsTo('slow@example.org')).toHaveLength(1);
});
