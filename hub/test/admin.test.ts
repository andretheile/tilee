// The admin CLI, the server-mode settings, and the small parts behind accounts.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { AccountStore, openHubDb } from '../src/accounts.ts';
import { adminCommandHint, runAdmin } from '../src/admin-commands.ts';
import { loadConfig } from '../src/config.ts';
import { shellDecision } from '../src/hosts.ts';
import { createHub } from './test-hub.ts';
import { FailureLimiter } from '../src/limiter.ts';
import { hashPassword, safeEqual, verifyPassword } from '../src/secrets.ts';
import { cookiesFrom, idFor, removeTempDirs, serverConfig, tempDir } from './helpers.ts';

afterAll(removeTempDirs);

let dataDir: string;
beforeEach(async () => {
  dataDir = await tempDir('hub-admin-');
});

function admin(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = runAdmin(args, serverConfig(dataDir), { out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out, err: err.join('\n') };
}

function withAccounts<T>(fn: (accounts: AccountStore) => T): T {
  const db = openHubDb(dataDir);
  try {
    return fn(new AccountStore(db, Date.now, null, idFor));
  } finally {
    db.close();
  }
}

describe('admin CLI', () => {
  it('invite prints a one-time link and nothing else on stdout', () => {
    const { code, out, err } = admin('invite');
    expect(code).toBe(0);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^http:\/\/localhost:4400\/invite\/[A-Za-z0-9_-]{43}$/);
    expect(err).toMatch(/7 days/);
    const invite = withAccounts((a) => a.invite(out[0]!.split('/').at(-1)!));
    expect(invite).toEqual({ id: expect.stringMatching(/^iv_[A-Za-z0-9_-]{12}$/), handle: null });
  });

  it('invite --handle fixes the handle, and refuses a bad or taken one', async () => {
    const { out } = admin('invite', '--handle', 'Bob');
    expect(withAccounts((a) => a.invite(out[0]!.split('/').at(-1)!))).toMatchObject({ handle: 'bob' });
    expect(admin('invite', '--handle', 'not valid').code).toBe(1);
    expect(admin('invite', '--handle', 'local').code).toBe(1);
    expect(admin('invite', '--handle').code).toBe(2);
    withAccounts((a) => a.acceptInvite(a.createInvite(null), { handle: 'carol', name: 'Carol', password: PLACEHOLDER_HASH }));
    const taken = admin('invite', '--handle', 'carol');
    expect(taken.code).toBe(1);
    expect(taken.err).toMatch(/already taken/);
  });

  it('users lists users, tokens and when the runner was last seen', () => {
    expect(admin('users')).toMatchObject({ code: 0, out: [] });
    withAccounts((a) => {
      a.acceptInvite(a.createInvite(null), { handle: 'alice', name: 'Alice Example', password: PLACEHOLDER_HASH });
      a.acceptInvite(a.createInvite(null), { handle: 'bob', name: 'Bob', password: PLACEHOLDER_HASH });
      a.createWorkspaceToken(idFor('bob'));
    });
    const { code, out } = admin('users');
    expect(code).toBe(0);
    expect(out[0]).toMatch(/^HANDLE\s+NAME\s+TOKEN\s+RUNNER LAST SEEN\s+CREATED\s+NUMBER$/);
    expect(out[1]).toMatch(/^alice\s+Alice Example\s+no\s+never\s+\d{4}-/);
    // The number names the account's folders in the hub's data.
    expect(out[1]).toMatch(new RegExp(`  ${idFor('alice')}$`));
    expect(out[2]).toMatch(/^bob\s+Bob\s+yes\s+never\s+\d{4}-/);
  });

  it('workspace-token prints a new token once and revokes the previous one', () => {
    withAccounts((a) => a.acceptInvite(a.createInvite(null), { handle: 'alice', name: 'Alice', password: PLACEHOLDER_HASH }));
    const first = admin('workspace-token', 'alice');
    expect(first.code).toBe(0);
    expect(first.out).toEqual([expect.stringMatching(/^bw_[A-Za-z0-9_-]{43}$/)]);
    expect(first.err).toMatch(/only this once/);
    const second = admin('workspace-token', 'alice');
    withAccounts((a) => {
      expect(a.tokenUser(first.out[0]!)).toBeNull();
      expect(a.tokenUser(second.out[0]!)).toBe(idFor('alice'));
    });
    expect(admin('workspace-token', 'nobody').code).toBe(1);
    expect(admin('workspace-token').code).toBe(2);
  });

  it('revoke-token revokes the token without a new one, and explains a user without one', () => {
    withAccounts((a) => a.acceptInvite(a.createInvite(null), { handle: 'alice', name: 'Alice', password: PLACEHOLDER_HASH }));
    const token = admin('workspace-token', 'alice').out[0]!;
    const revoked = admin('revoke-token', 'Alice');
    expect(revoked).toMatchObject({ code: 0, out: [] });
    expect(revoked.err).toMatch(/Revoked the workspace token of "alice"/);
    withAccounts((a) => expect(a.tokenUser(token)).toBeNull());
    expect(admin('users').out[1]).toMatch(/^alice\s+Alice\s+no\s/);

    const again = admin('revoke-token', 'alice');
    expect(again).toMatchObject({ code: 0, out: [] });
    expect(again.err).toMatch(/"alice" has no workspace token; nothing to revoke/);

    const unknown = admin('revoke-token', 'nobody');
    expect(unknown.code).toBe(1);
    expect(unknown.err).toMatch(/there is no user "nobody"/);
    expect(admin('revoke-token').code).toBe(2);
  });

  it('reset-password prints a one-time link', () => {
    withAccounts((a) => a.acceptInvite(a.createInvite(null), { handle: 'alice', name: 'Alice', password: PLACEHOLDER_HASH }));
    const { code, out, err } = admin('reset-password', 'alice');
    expect(code).toBe(0);
    expect(out[0]).toMatch(/^http:\/\/localhost:4400\/reset\/[A-Za-z0-9_-]{43}$/);
    expect(err).toMatch(/24 hours/);
    expect(withAccounts((a) => a.passwordReset(out[0]!.split('/').at(-1)!))).toEqual({ userId: idFor('alice') });
    expect(admin('reset-password', 'nobody').code).toBe(1);
  });

  it('explains its usage', () => {
    expect(admin().code).toBe(2);
    expect(admin('frobnicate').code).toBe(2);
    expect(admin('help')).toMatchObject({ code: 0, out: [expect.stringMatching(/^Usage:/)] });
  });

  it('runs as a program, with DATA_DIR and PUBLIC_ORIGIN from the environment', () => {
    const entry = fileURLToPath(new URL('../src/admin.ts', import.meta.url));
    const result = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', entry, 'invite'], {
      env: { ...process.env, DATA_DIR: dataDir, PUBLIC_ORIGIN: 'https://board.example', MODE: 'server' },
      encoding: 'utf8',
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/^https:\/\/board\.example\/invite\/[A-Za-z0-9_-]{43}\n$/);
  });

  it('an invite from the CLI works in a running hub', async () => {
    const link = admin('invite').out[0]!;
    const hub = createHub(serverConfig(dataDir));
    const res = await hub.shellApp.request(`http://localhost:4400/api/invites/${link.split('/').at(-1)}/accept`, {
      method: 'POST',
      headers: { origin: 'http://localhost:4400', 'content-type': 'application/json' },
      body: JSON.stringify({ handle: 'gina', name: 'Gina', password: 'correct horse battery' }),
    });
    expect(res.status).toBe(201);
    expect(cookiesFrom(res).cookie).toMatch(/^board_session=/);
    await hub.close();
  });
});

// A placeholder hash: these tests never sign in with it.
const PLACEHOLDER_HASH = 'scrypt$1$1$1$AA$AA';

describe('server-mode settings', () => {
  it('reads MODE, ALLOWED_HOSTS and TRUSTED_PROXIES', () => {
    expect(loadConfig({}, []).mode).toBe('local');
    expect(loadConfig({}, []).trustedProxies).toEqual([]);
    const config = loadConfig(
      { MODE: 'server', ALLOWED_HOSTS: ' hub:4400, Board.Internal ', TRUSTED_PROXIES: ' 172.18.0.0/16, 10.0.0.7 , FD00::/8 ', WORKSPACE_DIR: '/x' },
      [],
    );
    expect(config.mode).toBe('server');
    expect(config.extraHosts).toEqual(['hub:4400', 'board.internal']);
    expect(config.trustedProxies).toEqual(['172.18.0.0/16', '10.0.0.7', 'fd00::/8']);
    // Server mode never reads a workspace folder.
    expect(config.workspaces).toEqual({});
    expect(() => loadConfig({ MODE: 'cloud' }, [])).toThrow(/MODE/);
    expect(() => loadConfig({ ALLOWED_HOSTS: 'http://hub:4400' }, [])).toThrow(/ALLOWED_HOSTS/);
    for (const bad of ['proxy.local', '10.0.0.0/33', '10.0.0.1/8/9', 'fd00::/129', '*']) {
      expect(() => loadConfig({ TRUSTED_PROXIES: bad }, []), bad).toThrow(/TRUSTED_PROXIES/);
    }
  });

  it('accepts ALLOWED_HOSTS without redirecting pages on them', () => {
    const config = { ...serverConfig(dataDir), extraHosts: ['hub:4400'] };
    expect(shellDecision(config, 'hub:4400', '/api/check')).toEqual({ kind: 'ok' });
    expect(shellDecision(config, 'hub:4400', '/')).toEqual({ kind: 'ok' });
    expect(shellDecision(config, 'other:4400', '/')).toEqual({ kind: 'unknown-host', host: 'other:4400' });
    expect(shellDecision(config, '127.0.0.1:4400', '/')).toMatchObject({ kind: 'redirect' });
  });
});

describe('FailureLimiter', () => {
  it('blocks after 5 failures within 15 minutes and forgets old ones', () => {
    let now = 0;
    const limiter = new FailureLimiter(5, 15 * 60_000, () => now);
    for (let i = 0; i < 4; i++) limiter.fail('k');
    expect(limiter.blocked('k')).toBe(false);
    now += 60_000;
    limiter.fail('k');
    expect(limiter.blocked('k')).toBe(true);
    expect(limiter.blocked('other')).toBe(false);
    now += 14 * 60_000 + 1;
    // The first four are now older than 15 minutes.
    expect(limiter.blocked('k')).toBe(false);
    limiter.clear('k');
    expect(limiter.blocked('k')).toBe(false);
  });
});

describe('passwords and secrets', () => {
  it('hashes with scrypt and a fresh salt per password', async () => {
    const a = await hashPassword('correct horse battery');
    const b = await hashPassword('correct horse battery');
    expect(a).not.toBe(b);
    expect(await verifyPassword('correct horse battery', a)).toBe(true);
    expect(await verifyPassword('correct horse batterY', a)).toBe(false);
    expect(await verifyPassword('x', 'not a hash')).toBe(false);
  });

  it('compares secrets of any length', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('', '')).toBe(true);
  });
});

describe('the admin command the start lines name', () => {
  const only = (...files: string[]) => (file: string) => files.includes(file);

  it('is the repository script where the hub runs from its sources, also built or in a container', () => {
    // This checkout: the hub's sources are here, so `pnpm hub:admin` works (pnpm dev and pnpm start).
    expect(adminCommandHint('invite', { hubDir: path.resolve(import.meta.dirname, '..') })).toBe('pnpm hub:admin invite');
    expect(adminCommandHint('invite', { hubDir: '/w/hub', cwd: '/w', exists: only('/w/hub/src/admin.ts', '/w/hub/dist/admin.js', '/.dockerenv') })).toBe('pnpm hub:admin invite');
  });

  it('is the built CLI inside the hub container where the hub runs from the image, which has neither sources nor pnpm', () => {
    expect(adminCommandHint('invite', { hubDir: '/app/hub', cwd: '/app', exists: only('/app/hub/dist/admin.js', '/.dockerenv') })).toBe('docker exec board-hub node hub/dist/admin.js invite');
  });

  it('is the built CLI by its path where a built hub runs outside a container', () => {
    expect(adminCommandHint('invite', { hubDir: '/srv/board/hub', cwd: '/home/ann', exists: only('/srv/board/hub/dist/admin.js') })).toBe('node /srv/board/hub/dist/admin.js invite');
    expect(adminCommandHint('invite', { hubDir: '/srv/board/hub', cwd: '/srv/board', exists: only('/srv/board/hub/dist/admin.js') })).toBe('node hub/dist/admin.js invite');
  });

  it('matches how the image runs: the built hub alone, from /app, in the container compose names board-hub', () => {
    const root = path.resolve(import.meta.dirname, '../..');
    const dockerfile = fs.readFileSync(path.join(root, 'docker/hub.Dockerfile'), 'utf8');
    const image = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
    expect(image).toMatch(/^WORKDIR \/app$/m);
    expect(image).toMatch(/^COPY --from=build \/src\/hub\/dist hub\/dist$/m);
    expect(image).not.toMatch(/hub\/src/);
    expect(image).toMatch(/^CMD \[.*"hub\/dist\/main\.js"\]$/m);
    expect(fs.readFileSync(path.join(root, 'compose.yaml'), 'utf8')).toMatch(/^\s+container_name: board-hub$/m);
  });
});
