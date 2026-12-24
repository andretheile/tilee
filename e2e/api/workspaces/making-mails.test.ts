// The mails about a workspace that is being made: its person's page promises one when it takes longer than two
// minutes, and those who run the server hear what could not be made.

import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { tempDir } from '../support/folders.ts';
import { Machine } from '../support/machine.ts';
import { createMailWorld, type MailWorld } from '../support/mail-world.ts';
import { invite, proven, signUp } from '../support/sign-up.ts';
import type { StandInJob, StandInProvisioner } from '../support/stand-in-provisioner.ts';
import { closeWorlds } from '../support/world.ts';

let world: MailWorld;
let provisioner: StandInProvisioner;

beforeEach(async () => {
  world = await createMailWorld({ env: { ADMIN_MAIL: 'ops@example.org', PROVISIONER_SOCKET: path.join(await tempDir('tilee-machine-'), 'hub.sock') } });
  ({ provisioner } = await Machine.connect(world));
});
afterEach(closeWorlds);

/** Pia makes an account in German, and the machine is given their workspace to make. */
async function joined(): Promise<StandInJob> {
  const browser = await proven(world, 'pia@example.org', { code: await invite(world), language: 'de' });
  expect((await signUp(browser, { handle: 'pia' })).status).toBe(201);
  return provisioner.waitForJob();
}
/** The mails to Pia after the one with their code. */
const toPia = async () => (await world.mailsTo('pia@example.org')).slice(1);

test.each([[1, []], [3, ['Dein Board bei Example ist bereit']]])('a workspace that is there after %d min: %j', async (minutes, subjects) => {
  const { id, token } = await joined();
  await provisioner.steps(id);
  expect((await provisioner.done(id, true)).status).toBe(200);
  await world.pass(minutes * 60_000);
  await world.events('/api/workspace/triggers', { headers: { authorization: `Bearer ${token}` } });
  await world.settled();
  const mails = await toPia();
  expect(mails.map(({ subject }) => subject)).toEqual(subjects);
  for (const { text } of mails) expect(text).toContain(`Melde dich unter ${world.origin} an`);
});

test('one that could not be made: why, and what to do, to those who run the server alone', async () => {
  const { id } = await joined();
  expect((await provisioner.done(id, false, 'image_missing', 'board-workspace:latest is not there')).status).toBe(200);
  const [report] = await world.mailsTo('ops@example.org');
  expect(report!.subject).toBe('Example: the workspace of @pia could not be made');
  expect(report!.text).toContain('image_missing\n\nboard-workspace:latest is not there\n\nTry again in Settings, Accounts, or on the server with provision pia.');
  expect(await toPia()).toEqual([]);
});
