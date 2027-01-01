// A server that is open to anyone: what it needs to be so, what a stranger gets, and that it can neither be
// used to send mails to people who asked for none, nor be filled in a day.

import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from '../support/folders.ts';
import { Browser, createMailWorld, type MailWorld } from '../support/mail-world.ts';
import { invite, proven, signUp } from '../support/sign-up.ts';
import { closeWorlds, createWorld, DAY_MS } from '../support/world.ts';

let world: MailWorld;
const open = async (env: Record<string, string> = {}) => void (world = await createMailWorld({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo', ...env } }));
afterEach(closeWorlds);

const MINUTE = 60_000;
/** A stranger at this address of the internet asks for a code to register with: yes, or the refusal. */
async function asks(address: string, from?: string, more: Record<string, unknown> = {}): Promise<string> {
  const browser = from === undefined ? world.browser() : new Browser(world, from);
  const { status, body } = await browser.api('POST', '/api/codes', { purpose: 'signup', address, language: 'en', ...more });
  return status === 202 ? 'yes' : `${status} ${body.error.code}`;
}
/** A stranger registers. */
async function joins(handle: string): Promise<Browser> {
  const browser = await proven(world, `${handle}@example.org`);
  const { status, text } = await signUp(browser, { handle, name: handle });
  expect(status, text).toBe(201);
  return browser;
}

describe('what it needs', () => {
  it('is mail, a privacy notice, and no workspace that the server makes by itself; else it does not start and says what to set', async () => {
    const starts = (env: Record<string, string | undefined>) => createMailWorld({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo', ...env } });
    await expect(createWorld({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } })).rejects.toThrow(/needs mail.*MAIL_FROM/);
    await expect(starts({ PRIVACY_FILE: undefined })).rejects.toThrow(/needs a privacy notice.*PRIVACY_FILE/);
    await expect(starts({ WORKSPACE_MODE: undefined })).rejects.toThrow(/WORKSPACE_MODE=byo or WORKSPACE_MODE=hybrid/);
    const socket = path.join(await tempDir('tilee-machine-'), 'hub.sock');
    await expect(starts({ WORKSPACE_MODE: 'provisioned', PROVISIONER_SOCKET: socket })).rejects.toThrow(/WORKSPACE_MODE=hybrid/);
    await expect(starts({ WORKSPACE_MODE: 'any' })).rejects.toThrow(/WORKSPACE_MODE/);
    await expect(starts({ MAX_ACCOUNTS: '0' })).rejects.toThrow(/MAX_ACCOUNTS/);
    // A server of invited people needs none of it.
    await createWorld({ env: { REGISTRATION: 'invite', PROVISIONER_SOCKET: socket } });
  });
});

describe('a stranger', () => {
  it('has an empty board on the server at once, and no workspace: that would take a place', async () => {
    await open({ WORKSPACE_MODE: 'hybrid', PROVISIONER_SOCKET: path.join(await tempDir('tilee-machine-'), 'hub.sock'), MAX_WORKSPACES: '2' });
    expect((await world.browser().api('GET', '/api/signin/options')).body).toMatchObject({ registration: 'open', workspaceMode: 'hybrid', codes: true });
    const alice = await joins('alice');
    expect((await alice.api('GET', '/api/me')).body).toMatchObject({ user: { handle: 'alice', name: 'alice' }, workspaceMode: 'hub', onboarding: 'done' });
    expect((await alice.api('GET', '/api/onboarding')).body.workspace.state).toBe('ready');
    expect((await alice.api('GET', '/api/board')).body).toMatchObject({ widgets: {}, board: { title: 'My board', pinned: [] } });
    expect((await alice.api('GET', '/api/me/workspace')).body).toMatchObject({ mode: 'hub', managedSlotsLeft: 2 });
    expect(await world.admin('jobs')).not.toContain('alice');
  });

  it('who has an account already learns that from a mail alone', async () => {
    await open();
    await joins('alice');
    await world.pass(11 * MINUTE);
    expect(await asks('alice@example.org')).toBe('yes');
    const mail = (await world.mailsTo('alice@example.org')).at(-1)!;
    expect([mail.subject, mail.text]).toEqual([expect.stringContaining('About your'), expect.stringContaining('already belongs to an account')]);
  });

  it('starts without the assistant that builds where the administrator set that for new accounts', async () => {
    await open({ ADMINS: 'ruth' });
    await world.person('ruth');
    expect((await joins('alice').then((alice) => alice.api('GET', '/api/me'))).body.noBuilder).toBeUndefined();
    expect((await world.api('PUT', '/api/admin/new-accounts', { as: 'ruth', body: { builder: false } })).status).toBe(200);
    expect((await joins('dave').then((dave) => dave.api('GET', '/api/me'))).body.noBuilder).toBe(true);
  });

  it('cannot have the handle that an invitation keeps for somebody', async () => {
    await open();
    const code = await invite(world, 'zoe');
    const stranger = await proven(world, 'stranger@example.org');
    expect((await stranger.api('GET', '/api/signup/handle?handle=zoe')).body).toMatchObject({ available: false, problem: 'taken' });
    const taken = await signUp(stranger, { handle: 'zoe' });
    expect([taken.status, taken.body.error!.code]).toEqual([409, 'handle_taken']);
    const zoe = await proven(world, 'zoe@example.org', { code });
    expect((await zoe.api('GET', '/api/signup/handle?handle=zoe')).body.available).toBe(true);
    expect((await signUp(zoe, { handle: 'zoe' })).status).toBe(201);
  });

  it('cannot pass for the server, whichever way the account is made', async () => {
    await open();
    const stranger = await proven(world, 'stranger@example.org');
    for (const handle of ['support', 'security', 'abuse', 'postmaster', 'tilee', 'administrator', 'root', 'www', 'status', 'signup', 'admin', 'login']) {
      const { status, body } = await signUp(stranger, { handle });
      expect([handle, status, body.error?.code]).toEqual([handle, 400, 'reserved_handle']);
    }
    await world.person('alice');
    expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'tilee', name: 'Tilee' } })).body.error.code).toBe('reserved_handle');
  });
});

describe('mails to people who asked for none', () => {
  it('an address has one code in ten minutes, however it is written, and none is sent again', async () => {
    await open();
    const browser = world.browser();
    expect((await browser.api('POST', '/api/codes', { purpose: 'signup', address: 'victim@victims.example' })).status).toBe(202);
    expect((await browser.api('GET', '/api/codes/current')).body.sendsLeft).toBe(0);
    await world.pass(31_000);
    expect((await browser.api('POST', '/api/codes/current/resend')).status).toBe(429);
    expect(await asks('Victim+x@victims.example')).toBe('429 too_many_codes');
    expect(await world.mailsTo('victim@victims.example')).toHaveLength(1);
    await world.pass(10 * MINUTE);
    expect(await asks('victim@victims.example')).toBe('yes');
  });

  it('five a day from one place and MAX_SIGNUPS_PER_DAY from everywhere, which the operator hears; the server keeps no address of them', async () => {
    await open({ MAX_SIGNUPS_PER_DAY: '8' });
    for (let i = 0; i < 5; i++) expect(await asks(`s${i}@victims.example`, '203.0.113.7')).toBe('yes');
    expect(await asks('s5@victims.example', '203.0.113.7')).toBe('429 too_many_attempts');
    for (let i = 0; i < 3; i++) expect(await asks(`t${i}@victims.example`, `203.0.113.${20 + i}`)).toBe('yes');
    const full = await new Browser(world, '203.0.113.30').api('POST', '/api/codes', { purpose: 'signup', address: 'u@victims.example' });
    expect([full.status, full.body.error.code, Number(full.headers.get('retry-after')) > 0]).toEqual([429, 'too_many_signups', true]);
    // Said once an hour, as long as it is so.
    expect(await asks('v@victims.example', '203.0.113.31')).toBe('429 too_many_signups');
    expect(world.logged('codes.signups-full')).toHaveLength(1);
    await world.pass(61 * MINUTE);
    await world.restart();
    expect(await asks('w@victims.example', '203.0.113.32')).toBe('429 too_many_signups');
    expect(world.logged('codes.signups-full').length).toBeGreaterThan(1);
    const kept = world.db.prepare('SELECT * FROM open_signups').all();
    expect(kept).toHaveLength(8);
    expect(JSON.stringify(kept)).not.toMatch(/victims|203\.0/);
    await world.pass(DAY_MS);
    expect(await asks('u@victims.example', '203.0.113.30')).toBe('yes');
  });

  it('they are at most a quarter of what the server sends in an hour, so that others still have theirs', async () => {
    await open({ MAIL_PER_HOUR: '12' });
    for (let i = 0; i < 3; i++) expect(await asks(`s${i}@victims.example`)).toBe('yes');
    const full = await world.browser().api('POST', '/api/codes', { purpose: 'signup', address: 's3@victims.example' });
    expect([full.status, full.body.error.code, full.body.minutes, Number(full.headers.get('retry-after')) > 59 * 60]).toEqual([429, 'too_many_mails', 60, true]);
    // The operator hears it, as nobody else can do something about it.
    expect(world.logged('mail.hour-full')).toEqual([expect.stringMatching(/for=sign-ups MAIL_PER_HOUR=12 minutes=60/)]);
    await world.person('erin', 'erin@example.org');
    expect((await world.browser().api('POST', '/api/codes', { purpose: 'reset', address: 'erin@example.org' })).status).toBe(202);
    expect(await asks('friend@example.org', undefined, { invite: await invite(world) })).toBe('yes');
  });
});
