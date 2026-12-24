// A hub open to anyone, and a workspace of one's own: who the token paths belong to, what making and
// using a token needs and tells, what open sign-up may send and keep, suspension, handles, and the
// request for a managed workspace.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { parseAddress } from '../src/addresses.ts';
import { runAdmin } from '../src/admin-commands.ts';
import { loadConfig } from '../src/config.ts';
import { boardFiles, idFor, readEvents, tempDir } from './helpers.ts';
import { Browser, codeIn, createMailWorld, PASSWORD, type MailWorld } from './mail-world.ts';
import { BASE } from './world.ts';

let world: MailWorld | null = null;

afterEach(async () => {
  await world?.close();
  world = null;
});

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const json = (token: string) => ({ ...bearer(token), 'content-type': 'application/json' });

async function openSignUp(w: MailWorld, address: string, handle: string, browser: Browser = w.browser()): Promise<Browser> {
  const started = await browser.api('POST', '/api/codes', { purpose: 'signup', address, language: 'en' });
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  const code = codeIn((await w.mailsTo(address)).at(-1));
  expect((await browser.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
  const made = await browser.api('POST', '/api/signup', { handle, name: handle.toUpperCase(), password: PASSWORD, language: 'en' });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return browser;
}

function admin(w: MailWorld, ...args: string[]): { code: number; err: string } {
  const err: string[] = [];
  const code = runAdmin(args, w.hub.config, { out: () => {}, err: (line) => err.push(line) });
  return { code, err: err.join('\n') };
}

async function ownToken(browser: Browser): Promise<string> {
  const made = await browser.api('POST', '/api/me/workspace/token', { password: PASSWORD });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  // The board was on the hub, so its workspace takes it over before its uploads count; these tests
  // are about the limits of an open hub, so the hand-over is taken as done here.
  const me = await browser.api('GET', '/api/me');
  const accounts = world!.hub.context.server!.accounts;
  const account = idFor(me.body.user.handle);
  const mark = accounts.boardHandover(account);
  if (mark) accounts.boardHandedOver(account, mark);
  return made.body.token as string;
}

describe('the workspace token paths are a person’s own', () => {
  it('a session acting for a page account is refused on all four paths, and no place is taken', async () => {
    world = await createMailWorld({ config: { registration: 'invite', workspaceMode: 'hybrid', maxWorkspaces: 8, admins: ['alice'] } });
    await world.person('alice');
    await world.person('bob');
    const server = world.hub.context.server!;
    const before = server.accounts.places(8);
    const bob = await world.signedIn('bob');
    expect((await bob.api('POST', '/api/page-accounts', { handle: 'bobpage', name: 'Page' })).status).toBe(201);
    expect((await bob.api('POST', '/api/session/act-as', { handle: 'bobpage' })).status).toBe(200);
    for (const [method, url] of [
      ['GET', '/api/me/workspace'],
      ['POST', '/api/me/workspace/token'],
      ['DELETE', '/api/me/workspace/token'],
      ['POST', '/api/me/workspace/request-managed'],
    ] as const) {
      const res = await bob.api(method, url, method === 'GET' ? undefined : { password: PASSWORD });
      expect(res.status, `${method} ${url}`).toBe(403);
      expect(res.body.error.code).toBe('acting_for_another');
    }
    expect(server.accounts.workspaceTokenInfo(idFor('bobpage')).hasToken).toBe(false);
    expect(server.accounts.places(8)).toEqual(before);
  });

  it('MAX_ACCOUNTS counts page accounts too', async () => {
    world = await createMailWorld({ config: { registration: 'invite', maxAccounts: 3 } });
    await world.person('alice');
    await world.person('bob');
    const bob = await world.signedIn('bob');
    expect((await bob.api('POST', '/api/page-accounts', { handle: 'bobpage', name: 'Page' })).status).toBe(201);
    const refused = await bob.api('POST', '/api/page-accounts', { handle: 'bobpage2', name: 'Page 2' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('accounts_full');
  });
});

describe('the token paths take only a session of the page itself, with the password', () => {
  it('the four paths refuse a workspace token, a cookie without Origin and a foreign Origin', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const alice = await openSignUp(world, 'alice@example.org', 'alice');
    const token = await ownToken(alice);
    for (const [method, url] of [
      ['GET', '/api/me/workspace'],
      ['POST', '/api/me/workspace/token'],
      ['DELETE', '/api/me/workspace/token'],
      ['POST', '/api/me/workspace/request-managed'],
    ] as const) {
      const res = await world.request(method, url, { headers: json(token), body: method === 'GET' ? undefined : JSON.stringify({ password: PASSWORD }) });
      expect(res.status, `${method} ${url} with bw_`).toBe(403);
    }
    const noOrigin = await world.hub.shellApp.request(`${BASE}/api/me/workspace/token`, {
      method: 'POST',
      headers: { cookie: alice.cookieHeader, 'content-type': 'application/json' },
      body: JSON.stringify({ password: PASSWORD }),
    });
    expect(noOrigin.status).toBe(403);
    expect((await alice.api('POST', '/api/me/workspace/token', { password: PASSWORD }, { origin: 'https://evil.example' })).status).toBe(403);
  });
});

describe('invitations on a byo server, and the administrator’s token', () => {
  it('with WORKSPACE_MODE=byo an invitation makes a board on the hub, which uses no place and may connect a workspace of its own', async () => {
    world = await createMailWorld({ config: { registration: 'invite', workspaceMode: 'byo', maxWorkspaces: 2 } });
    const server = world.hub.context.server!;
    const invitation = server.accounts.createInvite(null);
    const zoe = world.browser();
    expect((await zoe.api('POST', '/api/codes', { purpose: 'signup', invite: invitation, address: 'zoe@example.org' })).status).toBe(202);
    const code = codeIn((await world.mailsTo('zoe@example.org')).at(-1));
    expect((await zoe.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
    expect((await zoe.api('POST', '/api/signup', { handle: 'zoe', name: 'Zoe', password: PASSWORD })).status).toBe(201);
    expect(server.accounts.user(idFor('zoe'))?.workspaceMode).toBe('hub');
    expect(server.accounts.places(2)).toMatchObject({ used: 0, held: 0, left: 2 });
    expect((await zoe.api('GET', '/api/onboarding')).body.workspace.state).toBe('ready');
    await ownToken(zoe);
    expect(server.accounts.user(idFor('zoe'))?.workspaceMode).toBe('byo');
  });

  it('not set, WORKSPACE_MODE is provisioned, with or without a provisioner: an invitation makes a managed account', async () => {
    world = await createMailWorld({ config: { registration: 'invite' } });
    const server = world.hub.context.server!;
    const invitation = server.accounts.createInvite(null);
    const ann = world.browser();
    expect((await ann.api('POST', '/api/codes', { purpose: 'signup', invite: invitation, address: 'ann@example.org' })).status).toBe(202);
    const code = codeIn((await world.mailsTo('ann@example.org')).at(-1));
    expect((await ann.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
    expect((await ann.api('POST', '/api/signup', { handle: 'ann', name: 'Ann', password: PASSWORD })).status).toBe(201);
    expect(server.accounts.user(idFor('ann'))?.workspaceMode).toBe('provisioned');
    expect((await ann.api('GET', '/api/me/workspace')).status).toBe(404);
  });

  it('the administrator’s token makes the account managed and ends the token the person made, and says so', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const alice = await openSignUp(world, 'alice@example.org', 'alice');
    const own = await ownToken(alice);
    const out: string[] = [];
    const err: string[] = [];
    expect(runAdmin(['workspace-token', 'alice'], world.hub.config, { out: (l) => out.push(l), err: (l) => err.push(l) })).toBe(0);
    expect(out[0]).toMatch(/^bw_/);
    expect(err.join('\n')).toContain('It ends the token "alice" made for a workspace of their own');
    expect(err.join('\n')).toContain('it is managed now');
    const server = world.hub.context.server!;
    expect(server.accounts.user(idFor('alice'))?.workspaceMode).toBe('provisioned');
    expect(server.accounts.workspaceTokenInfo(idFor('alice'))).toMatchObject({ hasToken: true, own: false });
    expect((await world.request('GET', '/api/check', { headers: bearer(own) })).status).toBe(401);
    expect((await world.request('GET', '/api/check', { headers: bearer(out[0]!) })).status).toBe(200);
    // Managed now, the account makes no token of its own.
    expect((await alice.api('POST', '/api/me/workspace/token', { password: PASSWORD })).body.error.code).toBe('managed_workspace');
  });
});

describe('a token made here clears the administrator’s mark and the report of secrets', () => {
  it('the separate-users mark and the stored secret report of the account go with a new token', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const alice = await openSignUp(world, 'alice@example.org', 'alice');
    const server = world.hub.context.server!;
    server.secretReports.setMarked(idFor('alice'), true);
    const key = { kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'B'.repeat(43) } as const;
    server.secretReports.report(idFor('alice'), [{ name: 'API_KEY', updatedAt: '2026-12-01T00:00:00.000Z' }], key, true);
    expect(server.secretReports.state(idFor('alice')).available).toBe(true);
    await ownToken(alice);
    expect(server.secretReports.marked(idFor('alice'))).toBe(false);
    expect(server.secretReports.names(idFor('alice'))).toBeNull();
    expect(server.secretReports.state(idFor('alice')).available).toBe(false);
  });
});

describe('an account whose workspace the server made gets no token of its own', () => {
  it('with WORKSPACE_MODE=provisioned the paths do not exist; the provisioner’s token keeps working', async () => {
    const sockDir = await tempDir('open-hub-sock');
    world = await createMailWorld({ config: { registration: 'invite', provisionerSocket: path.join(sockDir, 'hub.sock') } });
    await world.person('dave');
    const provisioners = world.hub.context.server!.accounts.createWorkspaceToken(idFor('dave'));
    const dave = await world.signedIn('dave');
    for (const [method, url] of [
      ['GET', '/api/me/workspace'],
      ['POST', '/api/me/workspace/token'],
      ['DELETE', '/api/me/workspace/token'],
    ] as const) {
      const res = await dave.api(method, url, method === 'GET' ? undefined : { password: PASSWORD });
      expect(res.status, `${method} ${url}`).toBe(404);
      expect(res.body.error.code).toBe('not_offered');
    }
    expect((await world.request('GET', '/api/check', { headers: bearer(provisioners) })).status).toBe(200);
  });

  it('in hybrid, a managed account is answered 409 managed_workspace for making, replacing and removing a token', async () => {
    const sockDir = await tempDir('open-hub-sock');
    world = await createMailWorld({ config: { registration: 'invite', workspaceMode: 'hybrid', provisionerSocket: path.join(sockDir, 'hub.sock') } });
    await world.person('dave');
    const provisioners = world.hub.context.server!.accounts.createWorkspaceToken(idFor('dave'));
    const dave = await world.signedIn('dave');
    expect((await dave.api('GET', '/api/me/workspace')).body).toMatchObject({ mode: 'provisioned', hasToken: true, ownToken: false });
    for (const method of ['POST', 'DELETE'] as const) {
      const res = await dave.api(method, '/api/me/workspace/token', { password: PASSWORD });
      expect(res.status, method).toBe(409);
      expect(res.body.error.code).toBe('managed_workspace');
    }
    expect((await world.request('GET', '/api/check', { headers: bearer(provisioners) })).status).toBe(200);
  });
});

describe('a stolen session alone makes no token, a new password ends one, and the person is told', () => {
  it('the first token needs the password too', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const alice = await openSignUp(world, 'alice@example.org', 'alice');
    const thief = new Browser(world, '192.0.2.66');
    for (const [name, value] of alice.cookies) thief.cookies.set(name, value);
    const minted = await thief.api('POST', '/api/me/workspace/token', {});
    expect(minted.status).toBe(400);
    expect(minted.body.error.code).toBe('password_required');
    expect(world.hub.context.server!.accounts.workspaceTokenInfo(idFor('alice')).hasToken).toBe(false);
  });

  it('a new password set with a code ends the person’s own token, and the board is on the hub again', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const alice = await openSignUp(world, 'alice@example.org', 'alice');
    const token = await ownToken(alice);
    expect((await world.request('GET', '/api/check', { headers: bearer(token) })).status).toBe(200);
    world.clock.advance(11 * 60_000);
    const reset = world.browser();
    expect((await reset.api('POST', '/api/codes', { purpose: 'reset', address: 'alice@example.org' })).status).toBe(202);
    const code = codeIn((await world.mailsTo('alice@example.org')).at(-1));
    expect((await reset.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
    expect((await reset.api('POST', '/api/password-reset', { password: 'another long password 2' })).status).toBe(200);
    expect((await world.request('GET', '/api/check', { headers: bearer(token) })).status).toBe(401);
    expect(world.hub.context.server!.accounts.user(idFor('alice'))?.workspaceMode).toBe('hub');
  });

  it('a new password from the administrator’s link ends it too; a token the server made stays', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const alice = await openSignUp(world, 'alice@example.org', 'alice');
    const token = await ownToken(alice);
    const server = world.hub.context.server!;
    const link = server.accounts.createPasswordReset(idFor('alice'));
    expect((await world.browser().api('POST', `/api/password-resets/${link}`, { password: 'another long password 2' })).status).toBe(200);
    expect((await world.request('GET', '/api/check', { headers: bearer(token) })).status).toBe(401);
    // An account whose token the administrator or the provisioner made keeps it.
    await world.person('carl');
    const made = server.accounts.createWorkspaceToken(idFor('carl'));
    expect((await world.browser().api('POST', `/api/password-resets/${server.accounts.createPasswordReset(idFor('carl'))}`, { password: 'another long password 2' })).status).toBe(200);
    expect((await world.request('GET', '/api/check', { headers: bearer(made) })).status).toBe(200);
  });

  it('the first use of a new token mails the person and says so on the board, once', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const alice = await openSignUp(world, 'alice@example.org', 'alice');
    const mailsBefore = (await world.mailsTo('alice@example.org')).length;
    const token = await ownToken(alice);
    // Making it tells nothing yet; using it does.
    expect((await world.mailsTo('alice@example.org')).length).toBe(mailsBefore);
    expect((await world.request('GET', '/api/check', { headers: bearer(token) })).status).toBe(200);
    expect((await world.request('GET', '/api/check', { headers: bearer(token) })).status).toBe(200);
    const mails = await world.mailsTo('alice@example.org');
    expect(mails.length).toBe(mailsBefore + 1);
    expect(mails.at(-1)?.subject).toContain('A workspace was connected');
    expect(mails.at(-1)?.text).toContain('change your password');
    const chat = await alice.api('GET', '/api/chat?conversation=assistant');
    const notices = (chat.body.messages as { notice?: string; text: string }[]).filter((m) => m.notice === 'workspace');
    expect(notices).toHaveLength(1);
    expect(notices[0]!.text).toContain('A workspace of your own was connected');
  });
});

describe('open sign-up sends no mail to strangers at will', () => {
  it('no second code to an address within 10 minutes, and no resend', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const browser = world.browser();
    expect((await browser.api('POST', '/api/codes', { purpose: 'signup', address: 'victim@victims.example' })).status).toBe(202);
    expect((await browser.api('GET', '/api/codes/current')).body.sendsLeft).toBe(0);
    world.clock.advance(31_000);
    expect((await browser.api('POST', '/api/codes/current/resend')).status).toBe(429);
    const again = await world.browser().api('POST', '/api/codes', { purpose: 'signup', address: 'Victim+x@victims.example' });
    expect(again.status).toBe(429);
    expect(again.body.error.code).toBe('too_many_codes');
    expect((await world.mailsTo('victim@victims.example')).length).toBe(1);
    world.clock.advance(10 * 60_000);
    expect((await world.browser().api('POST', '/api/codes', { purpose: 'signup', address: 'victim@victims.example' })).status).toBe(202);
  });

  it('at most 5 a day from one client address; MAX_SIGNUPS_PER_DAY from everyone, kept in the database', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo', maxSignupsPerDay: 8 } });
    for (let i = 0; i < 5; i++) expect((await new Browser(world, '203.0.113.7').api('POST', '/api/codes', { purpose: 'signup', address: `s${i}@victims.example` })).status).toBe(202);
    const sixth = await new Browser(world, '203.0.113.7').api('POST', '/api/codes', { purpose: 'signup', address: 's5@victims.example' });
    expect(sixth.status).toBe(429);
    expect(sixth.body.error.code).toBe('too_many_attempts');
    for (let i = 0; i < 3; i++) expect((await new Browser(world, `203.0.113.${20 + i}`).api('POST', '/api/codes', { purpose: 'signup', address: `t${i}@victims.example` })).status).toBe(202);
    const full = await new Browser(world, '203.0.113.30').api('POST', '/api/codes', { purpose: 'signup', address: 'u@victims.example' });
    expect(full.status).toBe(429);
    expect(full.body.error.code).toBe('too_many_signups');
    expect(Number(full.headers.get('retry-after'))).toBeGreaterThan(0);
    // The operator sees it in the log, once an hour while it holds.
    expect((await new Browser(world, '203.0.113.31').api('POST', '/api/codes', { purpose: 'signup', address: 'v@victims.example' })).status).toBe(429);
    expect(world.log.filter((l) => l.startsWith('codes.signups-full'))).toHaveLength(1);
    world.clock.advance(60 * 60_000 + 1000);
    expect((await new Browser(world, '203.0.113.32').api('POST', '/api/codes', { purpose: 'signup', address: 'w@victims.example' })).status).toBe(429);
    expect(world.log.filter((l) => l.startsWith('codes.signups-full'))).toHaveLength(2);
    const db = new DatabaseSync(path.join(world.dataDir, 'hub.sqlite'), { readOnly: true });
    const rows = db.prepare('SELECT client, address FROM open_signups').all() as { client: string; address: string }[];
    db.close();
    expect(rows).toHaveLength(8);
    // Never an address or a client address in clear.
    expect(JSON.stringify(rows)).not.toMatch(/victims|203\.0/);
    // A day later, the next one goes.
    world.clock.advance(24 * 60 * 60_000 + 1000);
    expect((await new Browser(world, '203.0.113.30').api('POST', '/api/codes', { purpose: 'signup', address: 'u@victims.example' })).status).toBe(202);
  });

  it('open sign-ups take at most a quarter of MAIL_PER_HOUR: a reset and an invited person still get theirs', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' }, mail: { perHour: 12 } });
    for (let i = 0; i < 3; i++) expect((await world.browser().api('POST', '/api/codes', { purpose: 'signup', address: `s${i}@victims.example` })).status).toBe(202);
    const fourth = await world.browser().api('POST', '/api/codes', { purpose: 'signup', address: 's3@victims.example' });
    expect(fourth.status).toBe(503);
    expect(fourth.body.error.code).toBe('mail_unavailable');
    await world.person('erin', 'erin@example.org');
    expect((await world.browser().api('POST', '/api/codes', { purpose: 'reset', address: 'erin@example.org' })).status).toBe(202);
    const invite = world.hub.context.server!.accounts.createInvite(null);
    expect((await world.browser().api('POST', '/api/codes', { purpose: 'signup', invite, address: 'friend@example.org' })).status).toBe(202);
  });

  it('with open sign-ups, the channels and the resets all at their most, a quarter of the hour is left for an invited person', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' }, mail: { perHour: 60 } });
    for (let c = 0; c < 4; c++) {
      for (let i = 0; i < 5; i++) await new Browser(world, `2001:db8:${(c + 100).toString(16)}:1::${i + 1}`).api('POST', '/api/codes', { purpose: 'signup', address: `x-${c}-${i}@victims.example` });
    }
    const mail = world.hub.context.server!.mail!;
    expect(mail.available('open')).toBe(false);
    for (let i = 0; i < 15; i++) mail.count('told');
    expect(mail.available('told')).toBe(false);
    for (let i = 0; i < 15; i++) mail.count('reset');
    expect(mail.available('reset')).toBe(false);
    const invite = world.hub.context.server!.accounts.createInvite(null);
    expect((await world.browser().api('POST', '/api/codes', { purpose: 'signup', invite, address: 'friend@example.org' })).status).toBe(202);
  });
});

describe('a runner’s refresh status is bounded', () => {
  it('only widgets of the draft are kept, those that left go, and 30 reports a minute', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const alice = await openSignUp(world, 'alice@example.org', 'alice');
    const token = await ownToken(alice);
    expect((await world.request('PUT', '/api/workspace/snapshot/draft', { headers: json(token), body: JSON.stringify({ commit: 'abc1234', files: boardFiles() }) })).status).toBe(200);
    const ran = { ok: false, lastRun: null, lastSuccess: null, nextRun: null, message: 'x'.repeat(500) };
    const widgets: Record<string, unknown> = { todo: ran, notes: ran };
    for (let i = 0; i < 198; i++) widgets[`w${i}`] = ran;
    expect((await world.request('PUT', '/api/workspace/refresh-status', { headers: json(token), body: JSON.stringify({ widgets }) })).status).toBe(200);
    const db = new DatabaseSync(path.join(world.dataDir, 'hub.sqlite'), { readOnly: true });
    const count = () => (db.prepare(`SELECT COUNT(*) AS n FROM refresh_status WHERE user_id = '${idFor('alice')}'`).get() as { n: number }).n;
    expect(count()).toBe(2);
    // The draft without notes: its row goes.
    const files = boardFiles();
    delete files['widgets/notes/index.html'];
    delete files['widgets/notes/widget.json'];
    expect((await world.request('PUT', '/api/workspace/snapshot/draft', { headers: json(token), body: JSON.stringify({ commit: 'abc1235', files }) })).status).toBe(200);
    expect(count()).toBe(1);
    db.close();
    for (let i = 1; i < 30; i++) expect((await world.request('PUT', '/api/workspace/refresh-status', { headers: json(token), body: JSON.stringify({ widgets: { todo: ran } }) })).status, `report ${i + 1}`).toBe(200);
    const refused = await world.request('PUT', '/api/workspace/refresh-status', { headers: json(token), body: JSON.stringify({ widgets: { todo: ran } }) });
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBeTruthy();
  });
});

describe('REGISTRATION=open starts only with what it needs, and never gives a stranger a container', () => {
  const mail = { MAIL_FROM: 'Tilee <no-reply@example.org>', SMTP_HOST: 'smtp.example.org', SMTP_USER: 'hub', SMTP_PASSWORD_FILE: import.meta.filename };
  it('without mail, without a privacy notice, and with a mode that makes containers, the hub refuses to start and says what to set', () => {
    expect(() => loadConfig({ MODE: 'server', REGISTRATION: 'open' }, [])).toThrow(/needs mail: set MAIL_FROM/);
    expect(() => loadConfig({ MODE: 'server', REGISTRATION: 'open', ...mail }, [])).toThrow(/needs a privacy notice: set PRIVACY_FILE/);
    const all = { MODE: 'server', REGISTRATION: 'open', ...mail, PRIVACY_FILE: import.meta.filename };
    expect(() => loadConfig({ ...all, PROVISIONER_SOCKET: '/run/board-provision/hub.sock' }, [])).toThrow(/set WORKSPACE_MODE=hybrid/);
    expect(() => loadConfig({ ...all, WORKSPACE_MODE: 'provisioned' }, [])).toThrow(/WORKSPACE_MODE=byo or WORKSPACE_MODE=hybrid/);
    expect(loadConfig({ ...all, PROVISIONER_SOCKET: '/run/board-provision/hub.sock', WORKSPACE_MODE: 'hybrid', MAX_SIGNUPS_PER_DAY: '3' }, [])).toMatchObject({ registration: 'open', workspaceMode: 'hybrid', maxSignupsPerDay: 3 });
    expect(loadConfig({ MODE: 'server', REGISTRATION: 'invite', PROVISIONER_SOCKET: '/run/board-provision/hub.sock' }, []).registration).toBe('invite');
  });

  it('an open sign-up is a board on the hub, whatever the mode: no create job is queued for it', async () => {
    const sockDir = await tempDir('open-hub-sock');
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'provisioned', provisionerSocket: path.join(sockDir, 'hub.sock') } });
    const stranger = await openSignUp(world, 'stranger@example.org', 'stranger');
    expect((await stranger.api('GET', '/api/me')).body.workspaceMode).toBe('hub');
    const db = new DatabaseSync(path.join(world.dataDir, 'hub.sqlite'), { readOnly: true });
    expect(db.prepare("SELECT COUNT(*) AS n FROM workspace_jobs WHERE handle = 'stranger'").get()).toEqual({ n: 0 });
    db.close();
  });
});

describe('the administrator suspends an account', () => {
  it('sign-in refused, sessions ended, page and links gone, runner refused, no mail; unsuspend brings it all back', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo', pages: true } });
    const alice = await openSignUp(world, 'alice@example.org', 'alice');
    const token = await ownToken(alice);
    expect((await world.request('GET', '/api/check', { headers: bearer(token) })).status).toBe(200);
    const server = world.hub.context.server!;
    server.pages.set(idFor('alice'), { ...server.pages.settings(idFor('alice')), enabled: true });
    expect((await world.browser().api('GET', '/api/pages/alice')).status).toBe(200);

    expect(admin(world, 'suspend', 'alice').code).toBe(0);
    expect((await alice.api('GET', '/api/me')).status).toBe(401);
    const signIn = await world.browser().api('POST', '/api/session', { login: 'alice', password: PASSWORD });
    expect(signIn.status).toBe(403);
    expect(signIn.body.error.code).toBe('account_suspended');
    // A wrong password learns nothing of it.
    expect((await world.browser().api('POST', '/api/session', { login: 'alice', password: 'not the password at all' })).status).toBe(401);
    expect((await world.request('GET', '/api/check', { headers: bearer(token) })).status).toBe(401);
    expect((await world.browser().api('GET', '/api/pages/alice')).status).toBe(404);
    // No code mail reaches its address: for a new password it is as if it had none.
    const mailsBefore = (await world.mailsTo('alice@example.org')).length;
    expect((await world.browser().api('POST', '/api/codes', { purpose: 'reset', address: 'alice@example.org' })).status).toBe(202);
    expect((await world.mailsTo('alice@example.org')).length).toBe(mailsBefore);

    expect(admin(world, 'unsuspend', 'alice').code).toBe(0);
    expect((await world.browser().api('POST', '/api/session', { login: 'alice', password: PASSWORD })).status).toBe(200);
    expect((await world.request('GET', '/api/check', { headers: bearer(token) })).status).toBe(200);
    expect((await world.browser().api('GET', '/api/pages/alice')).status).toBe(200);
  });

  it('a page account all of whose managers are suspended answers as a suspended one; with one manager left it stays', async () => {
    world = await createMailWorld({ config: { registration: 'invite', pages: true } });
    await world.person('bob');
    await world.person('carol');
    const bob = await world.signedIn('bob');
    expect((await bob.api('POST', '/api/page-accounts', { handle: 'bobclub', name: 'Club' })).status).toBe(201);
    const server = world.hub.context.server!;
    server.pages.set(idFor('bobclub'), { ...server.pages.settings(idFor('bobclub')), enabled: true });
    const clubToken = server.accounts.createWorkspaceToken(idFor('bobclub'));
    expect(admin(world, 'suspend', 'bob').code).toBe(0);
    expect((await world.browser().api('GET', '/api/pages/bobclub')).status).toBe(404);
    expect((await world.request('GET', '/api/check', { headers: bearer(clubToken) })).status).toBe(401);
    expect(server.accounts.suspended(idFor('bobclub'))).toBe(true);
    // With a manager who is not suspended, the page account is not.
    expect(admin(world, 'unsuspend', 'bob').code).toBe(0);
    expect((await (await world.signedIn('bob')).api('PUT', '/api/page-accounts/bobclub/managers/carol')).status).toBe(200);
    expect(admin(world, 'suspend', 'bob').code).toBe(0);
    expect((await world.browser().api('GET', '/api/pages/bobclub')).status).toBe(200);
    expect(server.accounts.suspended(idFor('bobclub'))).toBe(false);
  });

  it('a connected runner is disconnected within the token check', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' }, hub: { tokenCheckMs: 50 } });
    const alice = await openSignUp(world, 'alice@example.org', 'alice');
    const token = await ownToken(alice);
    const controller = new AbortController();
    const res = await world.hub.shellApp.request(`${BASE}/api/workspace/triggers`, { headers: bearer(token), signal: controller.signal });
    const stream = await readEvents(res, controller);
    expect(world.hub.context.server!.triggers.isOnline(idFor('alice'))).toBe(true);
    admin(world, 'suspend', 'alice');
    const deadline = Date.now() + 3000;
    while (world.hub.context.server!.triggers.isOnline(idFor('alice')) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(world.hub.context.server!.triggers.isOnline(idFor('alice'))).toBe(false);
    stream.close();
  });
});

describe('what a runner’s uploads keep and bring at once', () => {
  it('30 snapshots a minute', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const alice = await openSignUp(world, 'alice@example.org', 'alice');
    const token = await ownToken(alice);
    const body = JSON.stringify({ commit: 'abc1234', files: boardFiles() });
    for (let i = 0; i < 30; i++) expect((await world.request('PUT', '/api/workspace/snapshot/draft', { headers: json(token), body })).status, `snapshot ${i + 1}`).toBe(200);
    expect((await world.request('PUT', '/api/workspace/snapshot/draft', { headers: json(token), body })).status).toBe(429);
  });

  it('UPLOADS_LIMIT_MB: a snapshot that would keep more is refused, and what it replaces does not count', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo', uploadsLimitBytes: 200 * 1024 } });
    const alice = await openSignUp(world, 'alice@example.org', 'alice');
    const token = await ownToken(alice);
    const small = boardFiles({ 'widgets/notes/index.html': `<p>${'n'.repeat(60 * 1024)}</p>` });
    expect((await world.request('PUT', '/api/workspace/snapshot/draft', { headers: json(token), body: JSON.stringify({ commit: 'abc1234', files: small }) })).status).toBe(200);
    // Replacing the draft with one of the same size fits; the published view beside it does not.
    expect((await world.request('PUT', '/api/workspace/snapshot/draft', { headers: json(token), body: JSON.stringify({ commit: 'abc1235', files: small }) })).status).toBe(200);
    const big = await world.request('PUT', '/api/workspace/snapshot/published', { headers: json(token), body: JSON.stringify({ commit: 'abc1235', files: boardFiles({ 'widgets/notes/index.html': `<p>${'n'.repeat(150 * 1024)}</p>` }) }) });
    expect(big.status).toBe(413);
    expect(((await big.json()) as { error: { code: string } }).error.code).toBe('workspace_uploads_full');
  });
});

describe('an account above UPLOADS_LIMIT_MB can shrink, and a refusal is told', () => {
  it('an upload that does not raise what the account holds is taken; the first refusal is on the board, once until one is taken again', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo', uploadsLimitBytes: 200 * 1024 } });
    const alice = await openSignUp(world, 'alice@example.org', 'alice');
    const token = await ownToken(alice);
    const files = (kb: number) => JSON.stringify({ commit: 'abc1234', files: boardFiles({ 'widgets/notes/index.html': `<p>${'n'.repeat(kb * 1024)}</p>` }) });
    const put = async (kb: number) => (await world!.request('PUT', '/api/workspace/snapshot/published', { headers: json(token), body: files(kb) })).status;
    expect(await put(150)).toBe(200);
    // What it holds beyond the limit already: an old site of 150 KB beside it, 300 KB in all.
    const site = path.join(world.dataDir, 'users', idFor('alice'), 'sites', 'published', 'old');
    fs.mkdirSync(path.join(site, 'files'), { recursive: true });
    fs.writeFileSync(path.join(site, 'files', 'index.html'), 'x'.repeat(150 * 1024));
    const told = async () =>
      ((await alice.api('GET', '/api/chat?conversation=assistant')).body.messages as { notice?: string; textSaid?: { code: string }; text: string }[]).filter((m) => m.textSaid?.code === 'workspace.uploads_full');
    // Smaller than what it replaces: taken, though the account is above the limit.
    expect(await put(75)).toBe(200);
    // Larger again: refused, and the board says so once.
    expect(await put(100)).toBe(413);
    expect(await put(120)).toBe(413);
    expect(await told()).toHaveLength(1);
    expect((await told())[0]!.text).toMatch(/would keep \d+ MB on the hub, and at most 1 MB may be kept/);
    // One that is taken, then a refusal: told again.
    expect(await put(60)).toBe(200);
    expect(await put(100)).toBe(413);
    expect(await told()).toHaveLength(2);
  });
});

describe('a runner path’s limit: widget data a workspace writes', () => {
  it('120 writes a minute with the workspace token; a person’s own writes are not counted', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const alice = await openSignUp(world, 'alice@example.org', 'alice');
    // A new board is empty: alice takes the gallery's to-do list, whose data the workspace then writes.
    const todo = await alice.api('GET', '/api/library/st_todo?lang=en');
    expect((await alice.api('POST', '/api/library/st_todo/take?lang=en', { version: todo.body.version, place: true })).status).toBe(202);
    const token = await ownToken(alice);
    for (let i = 0; i < 120; i++) expect((await world.request('PUT', '/api/data/todo', { headers: json(token), body: JSON.stringify({ n: i }) })).status, `write ${i + 1}`).toBe(200);
    const refused = await world.request('PUT', '/api/data/todo', { headers: json(token), body: '{"n":121}' });
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBeTruthy();
    expect((await alice.api('PUT', '/api/data/todo', { n: 'mine' })).status).toBe(200);
  });
});

describe('a runner path’s limit: what the channels send by mail', () => {
  it('takes at most a quarter of MAIL_PER_HOUR, so that codes keep theirs', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' }, mail: { perHour: 20 } });
    const mail = world.hub.context.server!.mail!;
    for (let i = 0; i < 5; i++) {
      expect(mail.available('told')).toBe(true);
      mail.queueTold(parseAddress('me@example.org')!, 'en', null, `note ${i}`);
    }
    expect(mail.available('told')).toBe(false);
    expect(mail.available('reset')).toBe(true);
    expect(mail.available()).toBe(true);
  });
});

describe('handles', () => {
  it('an open sign-up cannot take the handle of an open invitation; the invited person can', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const invitation = world.hub.context.server!.accounts.createInvite('zoe');
    const squatter = world.browser();
    expect((await squatter.api('POST', '/api/codes', { purpose: 'signup', address: 'squatter@example.org' })).status).toBe(202);
    const code = codeIn((await world.mailsTo('squatter@example.org')).at(-1));
    expect((await squatter.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
    expect((await squatter.api('GET', '/api/signup/handle?handle=zoe')).body).toMatchObject({ available: false, problem: 'taken' });
    const taken = await squatter.api('POST', '/api/signup', { handle: 'zoe', name: 'Zoe', password: PASSWORD });
    expect(taken.status).toBe(409);
    expect(taken.body.error.code).toBe('handle_taken');
    const zoe = world.browser();
    expect((await zoe.api('POST', '/api/codes', { purpose: 'signup', invite: invitation, address: 'zoe@example.org' })).status).toBe(202);
    const zoeCode = codeIn((await world.mailsTo('zoe@example.org')).at(-1));
    expect((await zoe.api('POST', '/api/codes/current/verify', { code: zoeCode })).status).toBe(200);
    expect((await zoe.api('GET', '/api/signup/handle?handle=zoe')).body).toMatchObject({ available: true });
    expect((await zoe.api('POST', '/api/signup', { handle: 'zoe', name: 'Zoe', password: PASSWORD })).status).toBe(201);
  });

  it('names that pass for the server are refused by every way an account is made', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const browser = world.browser();
    expect((await browser.api('POST', '/api/codes', { purpose: 'signup', address: 'someone@example.org' })).status).toBe(202);
    const code = codeIn((await world.mailsTo('someone@example.org')).at(-1));
    expect((await browser.api('POST', '/api/codes/current/verify', { code })).status).toBe(200);
    for (const handle of ['support', 'security', 'abuse', 'postmaster', 'tilee', 'administrator', 'root', 'www', 'status', 'signup', 'admin', 'login']) {
      const res = await browser.api('POST', '/api/signup', { handle, name: 'X', password: PASSWORD });
      expect(res.status, handle).toBe(400);
      expect(res.body.error.code).toBe('reserved_handle');
    }
    await world.person('alice');
    const alice = await world.signedIn('alice');
    expect((await alice.api('POST', '/api/page-accounts', { handle: 'tilee', name: 'Tilee' })).body.error.code).toBe('reserved_handle');
  });
});

describe('a request for a managed workspace ends, and never leaves an account stuck', () => {
  async function hybrid(): Promise<{ alice: Browser; jobs: { id: string; type: string; handle: string; token?: string }[] }> {
    const sockDir = await tempDir('open-hub-sock');
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'hybrid', maxWorkspaces: 1, provisionerSocket: path.join(sockDir, 'hub.sock') } });
    const alice = await openSignUp(world, 'alice@example.org', 'alice');
    const jobs: { id: string; type: string; handle: string; token?: string }[] = [];
    // The test's clock starts at the real time when the world is made, and the account store keeps the
    // real time: a few seconds on, as on a server, the request comes after the account was made.
    world.clock.advance(10_000);
    expect((await alice.api('POST', '/api/me/workspace/request-managed', {})).status).toBe(202);
    return { alice, jobs };
  }

  it('a create that fails for good: the account is a board on the hub again, its place is free, and the board says so', async () => {
    const { alice, jobs } = await hybrid();
    const server = world!.hub.context.server!;
    expect(server.accounts.places(1).left).toBe(0);
    server.provisioning!.connect('main', { send: (job) => jobs.push(job), close: () => {} });
    expect(jobs).toHaveLength(1);
    expect(server.provisioning!.report('main', jobs[0]!.id, { kind: 'done', ok: false, code: 'full', message: 'the machine is full', image: null })).toBe('ok');
    expect(server.accounts.user(idFor('alice'))?.workspaceMode).toBe('hub');
    expect(server.accounts.places(1).left).toBe(1);
    expect((await alice.api('GET', '/api/me/workspace')).body).toMatchObject({ mode: 'hub', request: null });
    const chat = await alice.api('GET', '/api/chat?conversation=assistant');
    expect((chat.body.messages as { notice?: string; text: string }[]).some((m) => m.notice === 'workspace' && m.text.includes("couldn't be made"))).toBe(true);
    // It can ask again, or connect a workspace of its own.
    expect((await alice.api('POST', '/api/me/workspace/request-managed', {})).status).toBe(202);
  });

  it('a create the provisioner has accepted runs to its end; the workspace that comes is the account’s, and its place stays used', async () => {
    const { alice, jobs } = await hybrid();
    const server = world!.hub.context.server!;
    world!.clock.advance(24 * 60 * 60_000 - 60_000);
    server.provisioning!.connect('main', { send: (job) => jobs.push(job), close: () => {} });
    const job = jobs.at(-1)! as { id: string; token: string };
    const tokenRef = createHash('sha256').update(job.token).digest('hex').slice(0, 16);
    expect(server.provisioning!.report('main', job.id, { kind: 'step', step: 'accepted', token: tokenRef })).toBe('ok');
    expect(server.provisioning!.report('main', job.id, { kind: 'done', ok: true, code: null, message: '', image: 'board-workspace:1' })).toBe('ok');
    world!.clock.advance(90_000);
    server.provisioning!.tick();
    // The day is over, but the create is done and waits for its runner: the request does not end.
    expect(server.accounts.user(idFor('alice'))?.workspaceMode).toBe('provisioned');
    const controller = new AbortController();
    const res = await world!.hub.shellApp.request(`${BASE}/api/workspace/triggers`, { headers: bearer(job.token), signal: controller.signal });
    const stream = await readEvents(res, controller);
    expect(server.triggers.isOnline(idFor('alice'))).toBe(true);
    // Ready: the request is over and the account is managed, with its place.
    expect(server.accounts.managedRequest(idFor('alice'))).toBeNull();
    expect(server.accounts.user(idFor('alice'))?.workspaceMode).toBe('provisioned');
    expect(server.accounts.places(1).left).toBe(0);
    const bob = await openSignUp(world!, 'bob@example.org', 'bob');
    expect((await bob.api('POST', '/api/me/workspace/request-managed', {})).body.error.code).toBe('no_places_left');
    expect((await alice.api('GET', '/api/me/workspace')).body).toMatchObject({ mode: 'provisioned', request: null });
    stream.close();
  });

  it('when the runner does not come, no create is ever queued for an account that is not managed', async () => {
    const { jobs } = await hybrid();
    const server = world!.hub.context.server!;
    world!.clock.advance(24 * 60 * 60_000 - 60_000);
    server.provisioning!.connect('main', { send: (job) => jobs.push(job), close: () => {} });
    const job = jobs.at(-1)! as { id: string; token: string };
    const tokenRef = createHash('sha256').update(job.token).digest('hex').slice(0, 16);
    server.provisioning!.report('main', job.id, { kind: 'step', step: 'accepted', token: tokenRef });
    server.provisioning!.report('main', job.id, { kind: 'done', ok: true, code: null, message: '', image: 'board-workspace:1' });
    world!.clock.advance(90_000);
    server.provisioning!.tick();
    world!.clock.advance(4 * 60_000);
    server.provisioning!.tick();
    // The runner did not connect: the create was tried again for the managed account, and the request,
    // whose time is over, took that waiting create back. Nothing waits now, and the account is on the hub.
    const open = (handle: string) => {
      const db = new DatabaseSync(path.join(world!.dataDir, 'hub.sqlite'), { readOnly: true });
      try {
        return db.prepare("SELECT state, code FROM workspace_jobs WHERE handle = ? AND state NOT IN ('done', 'failed')").all(handle);
      } finally {
        db.close();
      }
    };
    expect(open('alice')).toEqual([]);
    expect(server.accounts.user(idFor('alice'))?.workspaceMode).toBe('hub');
    expect(server.accounts.places(1).left).toBe(1);
    // And directly: a create of an account that is no longer managed is neither tried again nor written.
    const bob = await openSignUp(world!, 'bob@example.org', 'bob');
    world!.clock.advance(10_000);
    expect((await bob.api('POST', '/api/me/workspace/request-managed', {})).status).toBe(202);
    const bobs = jobs.at(-1)! as { id: string; token: string; handle: string };
    expect(bobs.handle).toBe('bob');
    server.provisioning!.report('main', bobs.id, { kind: 'step', step: 'accepted', token: createHash('sha256').update(bobs.token).digest('hex').slice(0, 16) });
    server.provisioning!.report('main', bobs.id, { kind: 'done', ok: true, code: null, message: '', image: 'board-workspace:1' });
    server.accounts.setWorkspaceMode(idFor('bob'), 'hub');
    world!.clock.advance(4 * 60_000);
    server.provisioning!.tick();
    expect(open('bob')).toEqual([]);
    const sent = jobs.length;
    server.db.prepare("INSERT INTO workspace_jobs (id, handle, type, state, created_at, updated_at) VALUES ('pj_aaaaaaaaaaaaaaaaaaaaaa', 'bob', 'create', 'queued', ?, ?)").run(new Date(world!.clock.now).toISOString(), new Date(world!.clock.now).toISOString());
    server.provisioning!.connect('main', { send: (j) => jobs.push(j), close: () => {} });
    expect(jobs.length).toBe(sent);
    expect(server.provisioning!.job('pj_aaaaaaaaaaaaaaaaaaaaaa')).toMatchObject({ state: 'failed', code: 'not_needed' });
  });

  it('a request whose create still waits after a day ends: the create is taken back and the account is on the hub again', async () => {
    const { alice } = await hybrid();
    const server = world!.hub.context.server!;
    expect((await alice.api('GET', '/api/me/workspace')).body).toMatchObject({ mode: 'provisioned', request: { endsAt: expect.any(String) } });
    world!.clock.advance(24 * 60 * 60_000 + 1000);
    server.provisioning!.tick();
    expect(server.accounts.user(idFor('alice'))?.workspaceMode).toBe('hub');
    const db = new DatabaseSync(path.join(world!.dataDir, 'hub.sqlite'), { readOnly: true });
    expect(db.prepare("SELECT state, code FROM workspace_jobs WHERE handle = 'alice'").get()).toEqual({ state: 'failed', code: 'expired' });
    db.close();
    expect(server.accounts.places(1).left).toBe(1);
    // The administrator's retry does not make a workspace for a board on the hub.
    expect(server.provisioning!.retry(idFor('alice'))).toEqual({ ok: false, reason: 'not_failed' });
  });
});

describe('the page puts no token on a command line or in an environment', () => {
  it('the Workspace tab’s start: the token in a file only the person can read, then the compose command, Docker only', () => {
    const source = fs.readFileSync(path.resolve(import.meta.dirname, '../../shell/src/components/WorkspaceSettings.tsx'), 'utf8');
    expect(source).not.toMatch(/--token/);
    expect(source).not.toMatch(/BOARD_TOKEN/);
    expect(source).not.toMatch(/:latest/);
    // Docker only: a workspace of one's own runs in a container, never on the bare machine.
    expect(source).not.toMatch(/tilee-runner/);
    expect(source).toContain('umask 077; cat > workspace-token');
    expect(source).toContain('BOARD_HUB_URL=${created.hubUrl} docker compose -f compose.workspace.yaml up -d --build');
  });
});
