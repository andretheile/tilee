// A hub open to anyone: open registration (REGISTRATION=open), Hub-native
// zero-container boards, self-service BYO workspace pairing/rotation/revocation, hybrid managed
// workspace slot requests, and hostile-runner upload rate limits.

import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { codeIn } from './mail-world.ts';
import { createMailWorld, PASSWORD, type Browser, type MailWorld } from './mail-world.ts';
import { idFor, tempDir } from './helpers.ts';

let world: MailWorld | null = null;

afterEach(async () => {
  await world?.close();
  world = null;
});

async function openSignUp(w: MailWorld, { address, handle, name, language = 'en' }: { address: string; handle: string; name: string; language?: 'en' | 'de' }): Promise<Browser> {
  const browser = w.browser();
  const started = await browser.api('POST', '/api/codes', { purpose: 'signup', address, language });
  expect(started.status).toBe(202);
  const mails = await w.mailsTo(address);
  const code = codeIn(mails.at(-1));
  expect(code).toMatch(/^\d{8}$/);
  const verified = await browser.api('POST', '/api/codes/current/verify', { code });
  expect(verified.status).toBe(200);
  const created = await browser.api('POST', '/api/signup', { handle, name, password: PASSWORD, language });
  expect(created.status).toBe(201);
  return browser;
}

describe('config parsing for an open hub', () => {
  it('parses REGISTRATION=open, WORKSPACE_MODE, and MAX_ACCOUNTS', () => {
    // Open registration starts only with mail and a privacy notice (open-hub-further.test.ts).
    const mail = { MAIL_FROM: 'Tilee <no-reply@example.org>', SMTP_HOST: 'smtp.example.org', SMTP_USER: 'hub', SMTP_PASSWORD_FILE: import.meta.filename, PRIVACY_FILE: import.meta.filename };
    expect(loadConfig({ MODE: 'server', REGISTRATION: 'open', WORKSPACE_MODE: 'hybrid', MAX_ACCOUNTS: '500', ...mail }, [])).toMatchObject({
      registration: 'open',
      workspaceMode: 'hybrid',
      maxAccounts: 500,
    });
    // Default WORKSPACE_MODE is 'provisioned', with or without a provisioner.
    expect(loadConfig({ MODE: 'server' }, []).workspaceMode).toBe('provisioned');
    expect(loadConfig({ MODE: 'server', PROVISIONER_SOCKET: '/run/board-provision/hub.sock' }, []).workspaceMode).toBe('provisioned');
    expect(() => loadConfig({ MODE: 'server', WORKSPACE_MODE: 'invalid' }, [])).toThrow(/WORKSPACE_MODE/);
    expect(() => loadConfig({ MODE: 'server', MAX_ACCOUNTS: '0' }, [])).toThrow(/MAX_ACCOUNTS/);
  });
});

describe('open registration and Hub-native boards', () => {
  it('registers without an invite, seeds a Hub-native board, and does not consume MAX_WORKSPACES', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'hybrid', maxWorkspaces: 2, maxAccounts: 50 } });
    const opts = await world.browser().api('GET', '/api/signin/options');
    expect(opts.status).toBe(200);
    expect(opts.body).toMatchObject({ registration: 'open', workspaceMode: 'hybrid', codes: true });

    const alice = await openSignUp(world, { address: 'alice@example.org', handle: 'alice', name: 'Alice', language: 'en' });
    const me = await alice.api('GET', '/api/me');
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ user: { handle: 'alice', name: 'Alice' }, workspaceMode: 'hub', onboarding: 'done' });

    // Hub-native board is immediately ready, and empty: the person takes the tiles they want.
    const onboarding = await alice.api('GET', '/api/onboarding');
    expect(onboarding.body.workspace.state).toBe('ready');
    const board = await alice.api('GET', '/api/board');
    expect(board.status).toBe(200);
    expect(board.body.widgets).toEqual({});
    expect(board.body.board).toMatchObject({ title: 'My board', pinned: [] });

    // Hub-native accounts do not take a managed workspace slot.
    expect(world.hub.context.server!.accounts.places(2)).toEqual({ total: 2, used: 0, held: 0, left: 2 });

    // Anti-enumeration: asking for a code for an already-registered address still returns 202 and sends
    // the signup-taken notice (once 10 minutes have passed since the last code to it).
    world.clock.advance(11 * 60_000);
    const dup = await world.browser().api('POST', '/api/codes', { purpose: 'signup', address: 'alice@example.org', language: 'en' });
    expect(dup.status).toBe(202);
    const mails = await world.mailsTo('alice@example.org');
    expect(mails.at(-1)?.subject).toContain('About your');
    expect(mails.at(-1)?.text).toContain('already belongs to a board');
  });

  it('enforces MAX_ACCOUNTS on open registration', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo', maxAccounts: 1 } });
    await openSignUp(world, { address: 'first@example.org', handle: 'first', name: 'First' });
    const second = await world.browser().api('POST', '/api/codes', { purpose: 'signup', address: 'second@example.org' });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('accounts_full');
  });

  it('edits theme, rearranges layout, and takes script-free gallery tiles without a runner, while refusing script tiles', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const alice = await openSignUp(world, { address: 'alice@example.org', handle: 'alice', name: 'Alice' });

    // 1. Theme edit applies directly on the Hub to both draft and published.
    const themeRes = await alice.api('PUT', '/api/theme', {
      version: 1,
      mode: 'dark',
      style: 'soft',
      accent: '#2f9e44',
      radius: 16,
      font: 'rounded',
      fontSize: 'medium',
      density: 'comfortable',
      background: { kind: 'gradient', preset: 'aurora' },
      tileOpacity: 0.9,
    });
    expect(themeRes.status).toBe(202);
    expect(themeRes.body.applied).toBe('hub');
    expect(themeRes.body.outcome?.ok).toBe(true);
    const afterTheme = await alice.api('GET', '/api/board');
    expect(afterTheme.body.theme).toMatchObject({ mode: 'dark', style: 'soft', accent: '#2f9e44' });

    // 2. Taking a script-free starter from the gallery installs it directly on the Hub, without its example data.
    const shoppingInfo = await alice.api('GET', '/api/library/st_shopping?lang=en');
    expect(shoppingInfo.status).toBe(200);
    const takeFree = await alice.api('POST', '/api/library/st_shopping/take?lang=en', { version: shoppingInfo.body.version, place: true });
    expect(takeFree.status).toBe(202);
    expect(takeFree.body.applied).toBe('hub');
    expect(takeFree.body.widget).toBe('shopping');
    const afterTake = await alice.api('GET', '/api/board');
    expect(afterTake.body.widgets.shopping).toBeDefined();
    expect(afterTake.body.board.pinned.some((p: { widget: string }) => p.widget === 'shopping')).toBe(true);
    const shoppingData = await alice.api('GET', '/api/data/shopping');
    expect(shoppingData.status).toBe(200);
    expect(shoppingData.body.data).toBeNull();

    // 3. Layout edit applies directly on the Hub without a runner.
    const layoutRes = await alice.api('PUT', '/api/layout', { pinned: [{ widget: 'shopping', x: 2, y: 1, w: 5, h: 4 }] });
    expect(layoutRes.status).toBe(202);
    expect(layoutRes.body.applied).toBe('hub');
    const afterLayout = await alice.api('GET', '/api/board');
    expect(afterLayout.body.board.pinned).toEqual([{ widget: 'shopping', x: 2, y: 1, w: 5, h: 4 }]);

    // 4. Taking a starter WITH a script (weather) is refused on Hub-native boards with 409 needs_workspace.
    const weatherInfo = await alice.api('GET', '/api/library/st_weather?lang=en');
    expect(weatherInfo.status).toBe(200);
    const takeScript = await alice.api('POST', '/api/library/st_weather/take?lang=en', { version: weatherInfo.body.version, place: true });
    expect(takeScript.status).toBe(409);
    expect(takeScript.body.error.code).toBe('needs_workspace');
  });
});

describe('self-service BYO workspace pairing and hybrid managed workspace request', () => {
  it('generates, rotates (with password + immediate disconnect), and revokes workspace tokens, rejecting token auth', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const alice = await openSignUp(world, { address: 'alice@example.org', handle: 'alice', name: 'Alice' });

    const before = await alice.api('GET', '/api/me/workspace');
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({ mode: 'hub', serverMode: 'byo', hasToken: false, online: false, managedAvailable: false, managedSlotsLeft: 0 });

    // The first pairing needs the password too, and flips mode hub -> byo.
    expect((await alice.api('POST', '/api/me/workspace/token', {})).body.error.code).toBe('password_required');
    const first = await alice.api('POST', '/api/me/workspace/token', { password: PASSWORD });
    expect(first.status).toBe(201);
    expect(first.body.token).toMatch(/^bw_[A-Za-z0-9_-]{43}$/);
    expect(first.body.mode).toBe('byo');
    const token1 = first.body.token as string;

    // Token works on runner routes, but is refused on /api/me/workspace (session-only).
    expect((await world.request('GET', '/api/check', { headers: { authorization: `Bearer ${token1}` } })).status).toBe(200);
    expect((await world.request('GET', '/api/me/workspace', { headers: { authorization: `Bearer ${token1}` } })).status).toBe(403);

    // Simulate an active runner connected on triggers stream.
    let disconnected = false;
    world.hub.context.server!.triggers.connect(idFor('alice'), {
      send: () => {},
      close: () => {
        disconnected = true;
      },
    });
    expect(world.hub.context.server!.triggers.isOnline(idFor('alice'))).toBe(true);

    // Rotating requires current password.
    expect((await alice.api('POST', '/api/me/workspace/token', {})).body.error.code).toBe('password_required');
    expect((await alice.api('POST', '/api/me/workspace/token', { password: 'wrong password here' })).status).toBe(401);

    const rotated = await alice.api('POST', '/api/me/workspace/token', { password: PASSWORD });
    expect(rotated.status).toBe(201);
    expect(rotated.body.token).not.toBe(token1);
    expect(disconnected).toBe(true);
    expect(world.hub.context.server!.triggers.isOnline(idFor('alice'))).toBe(false);
    expect((await world.request('GET', '/api/check', { headers: { authorization: `Bearer ${token1}` } })).status).toBe(401);
    expect((await world.request('GET', '/api/check', { headers: { authorization: `Bearer ${rotated.body.token}` } })).status).toBe(200);

    // Revoking requires current password and returns byo -> hub.
    expect((await alice.api('DELETE', '/api/me/workspace/token', {})).body.error.code).toBe('password_required');
    const revoked = await alice.api('DELETE', '/api/me/workspace/token', { password: PASSWORD });
    expect(revoked.status).toBe(200);
    expect(revoked.body).toEqual({ ok: true, mode: 'hub' });
    expect((await world.request('GET', '/api/check', { headers: { authorization: `Bearer ${rotated.body.token}` } })).status).toBe(401);
  });

  it('allows requesting a managed workspace in hybrid mode until MAX_WORKSPACES is full', async () => {
    const sockDir = await tempDir('prov-sock');
    const socket = path.join(sockDir, 'hub.sock');
    world = await createMailWorld({
      config: { registration: 'open', workspaceMode: 'hybrid', maxWorkspaces: 1, provisionerSocket: socket },
    });

    const alice = await openSignUp(world, { address: 'alice@example.org', handle: 'alice', name: 'Alice' });
    const bob = await openSignUp(world, { address: 'bob@example.org', handle: 'bob', name: 'Bob' });

    const info = await alice.api('GET', '/api/me/workspace');
    expect(info.body).toMatchObject({ mode: 'hub', managedAvailable: true, managedSlotsLeft: 1 });

    // Alice claims the 1 managed slot.
    const claimed = await alice.api('POST', '/api/me/workspace/request-managed', {});
    expect(claimed.status).toBe(202);
    expect(claimed.body).toEqual({ ok: true, mode: 'provisioned' });

    // Bob sees 0 managed slots left and gets 409 no_places_left.
    const bobInfo = await bob.api('GET', '/api/me/workspace');
    expect(bobInfo.body).toMatchObject({ mode: 'hub', managedAvailable: true, managedSlotsLeft: 0 });
    const denied = await bob.api('POST', '/api/me/workspace/request-managed', {});
    expect(denied.status).toBe(409);
    expect(denied.body.error.code).toBe('no_places_left');
  });
});

describe('hostile-runner rate limits', () => {
  it('rate-limits PUT /api/workspace/history at 10 requests per minute per account', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const alice = await openSignUp(world, { address: 'alice@example.org', handle: 'alice', name: 'Alice' });
    const { body } = await alice.api('POST', '/api/me/workspace/token', { password: PASSWORD });
    const auth = { authorization: `Bearer ${body.token}`, 'content-type': 'application/json' };
    const payload = JSON.stringify({ head: 'abcd1234', commits: [] });

    for (let i = 0; i < 10; i++) {
      const res = await world.request('PUT', '/api/workspace/history', { headers: auth, body: payload });
      expect(res.status, `request ${i + 1}`).toBe(200);
    }
    const blocked = await world.request('PUT', '/api/workspace/history', { headers: auth, body: payload });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBeTruthy();
    expect(((await blocked.json()) as { error: { code: string } }).error.code).toBe('too_many_requests');
  });

  it('hands the hub board over to the workspace token while the mark is set, and refuses sessions', async () => {
    world = await createMailWorld({ config: { registration: 'open', workspaceMode: 'byo' } });
    const alice = await openSignUp(world, { address: 'alice@example.org', handle: 'alice', name: 'Alice' });
    const todo = await alice.api('GET', '/api/library/st_todo?lang=en');
    expect((await alice.api('POST', '/api/library/st_todo/take?lang=en', { version: todo.body.version, place: true })).status).toBe(202);

    // Session auth is refused on the runner-only /api/workspace/handover.
    expect((await alice.api('GET', '/api/workspace/handover')).status).toBe(403);

    const { body } = await alice.api('POST', '/api/me/workspace/token', { password: PASSWORD });
    const snapRes = await world.request('GET', '/api/workspace/handover', { headers: { authorization: `Bearer ${body.token}` } });
    expect(snapRes.status).toBe(200);
    const snap = (await snapRes.json()) as { handover: { id: string; files: Record<string, string> } | null };
    expect(snap.handover).not.toBeNull();
    expect(snap.handover!.id).toMatch(/^[0-9a-f]{40}$/);
    const files = snap.handover!.files;
    expect(files['board.json']).toContain('"todo"');
    expect(files['theme.json']).toContain('"version"');
    expect(files['widgets/todo/index.html']).toBeTruthy();
    expect(files['widgets/todo/widget.json']).toBeTruthy();
  });
});
