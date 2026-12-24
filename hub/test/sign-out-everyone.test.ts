// The admin CLI's `sign-out-everyone`, for after a restore of the hub's data from an older backup:
// it ends every way in that a restore brings back and the person makes again (sessions with their
// devices, links for a new password, apps' access, connectors' tokens), and leaves the workspaces'
// tokens, with which runners connect.

import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/admin-commands.ts';
import { idFor, removeTempDirs } from './helpers.ts';
import { accessFor, createMcpWorld, oauthOf } from './mcp-world.ts';
import type { World } from './world.ts';

let world: World | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
});
afterAll(removeTempDirs);

const admin = (w: World, ...args: string[]): { code: number; text: string } => {
  const lines: string[] = [];
  const code = runAdmin(args, w.hub.config, { out: (l) => lines.push(l), err: (l) => lines.push(l) });
  return { code, text: lines.join('\n') };
};

describe('sign-out-everyone', () => {
  it('ends every session, device, link for a new password, app and connector token of every account, and leaves the workspaces\' tokens', async () => {
    const w = (world = await createMcpWorld({ routineTickMs: 0 }));
    const server = w.hub.context.server!;
    w.addUser('alice');
    w.addUser('bob');
    const workspace = w.tokenFor('alice');
    const app = accessFor(w, 'alice', ['board:read']);
    const connector = server.connectors.create(idFor('bob'), 'home');
    if (typeof connector === 'string') throw new Error(connector);
    const reset = server.accounts.createPasswordReset(idFor('bob'));
    server.db
      .prepare('INSERT INTO devices (id, user_id, endpoint, p256dh, auth, label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('dv_one', idFor('alice'), 'https://push.example.org/one', 'key', 'auth', 'Phone', new Date().toISOString());
    expect((await w.api('GET', '/api/me', { as: 'alice' })).status).toBe(200);
    expect((await w.api('GET', '/api/me', { as: 'bob' })).status).toBe(200);

    const done = admin(w, 'sign-out-everyone');
    expect(done.code, done.text).toBe(0);
    expect(done.text).toContain('ended 2 sessions, the notifications of 1 device, 1 link for a new password, the access of 1 app and the tokens of 1 connector');

    for (const who of ['alice', 'bob']) expect((await w.api('GET', '/api/me', { as: who })).status).toBe(401);
    expect(server.db.prepare('SELECT COUNT(*) AS n FROM devices').get()).toEqual({ n: 0 });
    expect(server.accounts.passwordReset(reset)).toBeNull();
    expect(oauthOf(w).access(app.accessToken)).toBeNull();
    expect(oauthOf(w).refresh(app.refreshToken, app.client)).toMatchObject({ ok: false });
    expect(oauthOf(w).grants(idFor('alice'))).toEqual([]);
    // The connector stays, with no token: its person makes a new one in its settings.
    expect(server.connectors.lookup(connector.token)).toBeNull();
    expect(server.connectors.byName(idFor('bob'), 'home')).not.toBeNull();
    // The runner's token stays, and so do the accounts.
    expect(server.accounts.tokenAccount(workspace)).toMatchObject({ account: idFor('alice') });
    expect(server.accounts.suspended(idFor('alice'))).toBe(false);
    // A new session works at once.
    w.session('alice');
    expect((await w.api('GET', '/api/me', { as: 'alice' })).status).toBe(200);
  });

  it('takes no arguments', async () => {
    const w = (world = await createMcpWorld({ routineTickMs: 0 }));
    w.addUser('alice');
    expect(admin(w, 'sign-out-everyone', 'alice').code).toBe(2);
    expect((await w.api('GET', '/api/me', { as: 'alice' })).status).toBe(200);
  });
});
