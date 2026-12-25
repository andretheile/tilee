// The two mails about making a workspace, once mail is set up, with the stand-in provisioner: a
// workspace that could not be made is reported to ADMIN_MAIL; "Your Example board is ready" goes to
// the person when a later try succeeds, and when the workspace came later than the 2 minutes after
// which the first visit's page promises a mail.

import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseAddress } from '../src/addresses.ts';
import { runAdmin } from '../src/admin-commands.ts';
import { createInvite, freePort, readEvents, removeTempDirs, tempDir } from './helpers.ts';
import { codeIn, createMailWorld, PASSWORD, type MailWorld } from './mail-world.ts';
import { StandInProvisioner, type StandInJob } from './stand-in-provisioner.ts';
import { BASE } from './world.ts';

let world: MailWorld;
let stand: StandInProvisioner;
const streams: { close(): void }[] = [];

beforeEach(async () => {
  const socket = path.join(await tempDir('hub-mailprov-'), 'hub.sock');
  world = await createMailWorld({
    config: { provisionerSocket: socket, port: await freePort(), widgetPort: await freePort(), admins: ['ruth'] },
    mail: { adminMail: parseAddress('ruth@example.org') },
    hub: { provisionSyncMs: 0, triggerTimeoutMs: 400, tokenCheckMs: 100 },
  });
  await world.hub.start();
  const out: string[] = [];
  expect(runAdmin(['provisioner-token'], world.hub.config, { out: (l) => out.push(l), err: () => {} })).toBe(0);
  stand = new StandInProvisioner(socket, out[0]!);
  expect(await stand.connect()).toBe(200);
});
afterEach(async () => {
  for (const stream of streams.splice(0)) stream.close();
  await stand.disconnect();
  await world.close();
});
afterAll(removeTempDirs);

/** Registers `handle` with `address`, in German; the create job the provisioner gets. */
async function registered(handle: string, address: string): Promise<StandInJob> {
  const browser = world.browser();
  const invite = createInvite(world.hub.context.server!.accounts, null);
  await browser.api('POST', '/api/codes', { purpose: 'signup', invite, address, language: 'de' });
  await browser.api('POST', '/api/codes/current/verify', { code: codeIn((await world.mailsTo(address))[0]) });
  expect((await browser.api('POST', '/api/signup', { handle, name: 'Pia', password: PASSWORD })).status).toBe(201);
  return stand.waitForJob((job) => job.handle === handle);
}

async function runner(token: string): Promise<void> {
  const controller = new AbortController();
  const res = await world.hub.shellApp.request(`${BASE}/api/workspace/triggers`, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal });
  streams.push(await readEvents(res, controller));
}

describe('the mails about making a workspace, with mail set up', () => {
  it('a workspace made within 2 minutes: no mail', async () => {
    const job = await registered('pia', 'pia@example.org');
    await stand.steps(job.id);
    expect((await stand.done(job.id, true)).status).toBe(200);
    world.clock.advance(60_000);
    await runner(stand.copy(job.id)!.token!);
    await world.settle();
    expect((await world.mailsTo('pia@example.org')).map((m) => m.subject)).toEqual([expect.stringMatching(/ist dein Code für Example$/)]);
  });

  it('a workspace that came later than 2 minutes: “Your board is ready”, in the account’s language', async () => {
    const job = await registered('pia', 'pia@example.org');
    await stand.steps(job.id);
    expect((await stand.done(job.id, true)).status).toBe(200);
    world.clock.advance(150_000);
    await runner(stand.copy(job.id)!.token!);
    await world.settle();
    const mails = await world.mailsTo('pia@example.org');
    expect(mails.map((m) => m.subject)).toEqual([expect.stringMatching(/ist dein Code für Example$/), 'Dein Board bei Example ist bereit']);
    expect(mails[1]!.text).toContain(`Melde dich unter ${world.hub.config.publicOrigin} an`);
  });

  it('a workspace that could not be made: the report to ADMIN_MAIL, in English, with the job’s code and message', async () => {
    const job = await registered('pia', 'pia@example.org');
    expect((await stand.done(job.id, false, 'image_missing', 'board-workspace:latest is not there')).status).toBe(200);
    const [report] = await world.mailsTo('ruth@example.org');
    expect(report!.subject).toBe('Example: the workspace of @pia could not be made');
    expect(report!.text).toContain('image_missing\n\nboard-workspace:latest is not there\n\nTry again in Settings, Accounts, or on the server with provision pia.');
    // The person gets nothing about the failure: their page says it.
    expect((await world.mailsTo('pia@example.org')).map((m) => m.subject)).toHaveLength(1);
  });
});
