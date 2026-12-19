// The store of apps with access (oauth-store.ts): clients, codes, tokens and grants, against the
// hub's own database, with a clock the tests move. Nothing it keeps holds a code, token or secret in
// clear.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ACCESS_TOKENS_PER_GRANT,
  ACCESS_TTL_MS,
  CLIENTS_MAX,
  CODE_TTL_MS,
  GRANTS_PER_ACCOUNT,
  REFRESH_GRACE_MS,
  REFRESH_TTL_MS,
  type OauthClient,
  type OauthStore,
} from '../src/oauth-store.ts';
import { removeTempDirs } from './helpers.ts';
import { accessFor, APP_REDIRECT, createMcpWorld, oauthOf, pkce } from './mcp-world.ts';
import type { World } from './world.ts';

const START = Date.UTC(2026, 11, 19, 12);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let now = START;
let world: World;
let store: OauthStore;

beforeEach(async () => {
  now = START;
  world = await createMcpWorld({ now: () => now });
  store = oauthOf(world);
  world.addUser('ann');
  world.addUser('bob');
});
afterEach(async () => {
  await world.close();
});
afterAll(removeTempDirs);

const db = () => world.hub.context.server!.db;
const count = (table: string, where = '1', ...args: (string | number)[]) => (db().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...args) as { n: number }).n;

function publicClient(name = 'Claude'): OauthClient {
  const r = store.register({ name, redirectUris: [APP_REDIRECT], authMethod: 'none' });
  if (r === 'full') throw new Error('full');
  return r.client;
}

function code(client: OauthClient, user = 'ann', scope = 'board:read board:write offline_access') {
  const { verifier, challenge } = pkce();
  const made = store.createCode({ client, user, redirectUri: APP_REDIRECT, redirectHost: 'claude.ai', challenge, scope });
  if (made === 'too_many') throw new Error('too many');
  return { code: made, verifier };
}

/** Every text of the four tables, to look for a secret in clear. */
function everything(): string {
  return ['oauth_clients', 'oauth_grants', 'oauth_codes', 'oauth_tokens'].map((t) => JSON.stringify(db().prepare(`SELECT * FROM ${t}`).all())).join('\n');
}

describe('clients', () => {
  it('the same public registration gives the same client and no new row; another name another', () => {
    const a = store.register({ name: 'Claude', redirectUris: ['https://claude.ai/b', 'https://claude.ai/a'], authMethod: 'none' });
    now += HOUR;
    const b = store.register({ name: 'Claude', redirectUris: ['https://claude.ai/a', 'https://claude.ai/b'], authMethod: 'none' });
    const c = store.register({ name: 'Claude 2', redirectUris: ['https://claude.ai/a', 'https://claude.ai/b'], authMethod: 'none' });
    if (a === 'full' || b === 'full' || c === 'full') throw new Error('full');
    expect(a.client.id).toMatch(/^mc_[A-Za-z0-9_-]{22}$/);
    expect(b.client.id).toBe(a.client.id);
    expect(c.client.id).not.toBe(a.client.id);
    expect(a.secret).toBeNull();
    expect(count('oauth_clients')).toBe(2);
    expect(store.client(a.client.id)).toEqual({ id: a.client.id, kind: 'registered', name: 'Claude', redirectUris: ['https://claude.ai/b', 'https://claude.ai/a'], authMethod: 'none', fetchedAt: null });
    expect(store.client('mc_unknown')).toBeNull();
  });

  it('asks mayCreate only before a new row, and a no makes nothing', () => {
    let asked = 0;
    const no = () => {
      asked++;
      return false;
    };
    expect(store.register({ name: 'Claude', redirectUris: [APP_REDIRECT], authMethod: 'none' }, no)).toBe('limited');
    expect(store.register({ name: 'Gemini', redirectUris: [APP_REDIRECT], authMethod: 'client_secret_post' }, no)).toBe('limited');
    expect([asked, count('oauth_clients')]).toEqual([2, 0]);
    const made = store.register({ name: 'Claude', redirectUris: [APP_REDIRECT], authMethod: 'none' });
    // The same public registration again makes nothing new, so it does not ask.
    const again = store.register({ name: 'Claude', redirectUris: [APP_REDIRECT], authMethod: 'none' }, no);
    if (made === 'full' || again === 'full' || again === 'limited') throw new Error('not made');
    expect(again.client.id).toBe(made.client.id);
    expect([asked, count('oauth_clients')]).toEqual([2, 1]);
  });

  it('a confidential registration gets a random id and a secret shown once, kept as its hash', () => {
    const a = store.register({ name: 'Gemini', redirectUris: ['https://oauth-redirect.googleusercontent.com/r/x'], authMethod: 'client_secret_post' });
    const b = store.register({ name: 'Gemini', redirectUris: ['https://oauth-redirect.googleusercontent.com/r/x'], authMethod: 'client_secret_post' });
    if (a === 'full' || b === 'full') throw new Error('full');
    expect(a.client.id).not.toBe(b.client.id);
    expect(a.secret).toMatch(/^bmk_[A-Za-z0-9_-]{43}$/);
    expect(store.clientSecretFits(a.client.id, a.secret!)).toBe(true);
    expect(store.clientSecretFits(a.client.id, b.secret!)).toBe(false);
    expect(store.clientSecretFits(a.client.id, `${a.secret!}x`)).toBe(false);
    expect(store.clientSecretFits(a.client.id, '')).toBe(false);
    expect(store.clientSecretFits('mc_unknown', a.secret!)).toBe(false);
    expect(store.clientSecretFits(publicClient().id, '')).toBe(false);
    expect(everything()).not.toContain(a.secret!.slice(4));
  });

  it('a metadata document is kept with the time it was fetched, and kept again', () => {
    const id = 'https://claude.ai/oauth/claude-code-client-metadata';
    const kept = store.keepMetadataClient({ id, name: 'Claude', redirectUris: [APP_REDIRECT] });
    expect(kept).toEqual({ id, kind: 'metadata', name: 'Claude', redirectUris: [APP_REDIRECT], authMethod: 'none', fetchedAt: START });
    now += 2 * HOUR;
    expect(store.keepMetadataClient({ id, name: 'Claude AI', redirectUris: ['https://claude.ai/x'] })).toEqual({ ...kept, name: 'Claude AI', redirectUris: ['https://claude.ai/x'], fetchedAt: now });
    expect(count('oauth_clients')).toBe(1);
  });

  it('at CLIENTS_MAX unused clients are dropped oldest first; with every one in use, full', () => {
    const insert = db().prepare("INSERT INTO oauth_clients (id, kind, name, redirect_uris, auth_method, created_at, last_used_at) VALUES (?, 'registered', 'x', '[]', 'none', ?, ?)");
    for (let i = 0; i < CLIENTS_MAX - 1; i++) insert.run(`mc_filler${i}`, START + i, START + i);
    const granted = publicClient('Granted');
    const access = accessFor(world, 'ann', ['board:read'], { name: 'Granted' });
    expect(access.client).toBe(granted.id);
    expect(count('oauth_clients')).toBe(CLIENTS_MAX);
    const next = store.register({ name: 'Next', redirectUris: [APP_REDIRECT], authMethod: 'none' });
    expect(next).not.toBe('full');
    expect(store.client('mc_filler0')).toBeNull();
    expect(store.client('mc_filler1')).not.toBeNull();
    expect(count('oauth_clients')).toBe(CLIENTS_MAX);
    // Every client named by a grant or a live code: nothing can go.
    db().prepare("DELETE FROM oauth_clients WHERE id LIKE 'mc_filler%'").run();
    for (let i = 0; i < CLIENTS_MAX - 2; i++) {
      insert.run(`mc_filler${i}`, START, START);
      db()
        .prepare("INSERT INTO oauth_codes (hash, user_id, client_id, client_name, redirect_uri, redirect_host, challenge, scope, rotates, expires_at) VALUES (?, 'bob', ?, 'x', 'x', 'x', 'x', 'x', 1, ?)")
        .run(`h${i}`, `mc_filler${i}`, now + CODE_TTL_MS);
    }
    expect(count('oauth_clients')).toBe(CLIENTS_MAX);
    // `Next` is named by nothing, so the first registration drops it; with a code for that one too, the next finds no room.
    const other = store.register({ name: 'Other', redirectUris: [APP_REDIRECT], authMethod: 'none' });
    if (other === 'full') throw new Error('full');
    expect(store.client(next === 'full' ? '' : next.client.id)).toBeNull();
    code(other.client, 'bob');
    expect(store.register({ name: 'Third', redirectUris: [APP_REDIRECT], authMethod: 'none' })).toBe('full');
    expect(store.register({ name: 'Third', redirectUris: [APP_REDIRECT], authMethod: 'client_secret_basic' })).toBe('full');
    // The same public registration again is no new row, so it is never refused.
    expect(store.register({ name: 'Other', redirectUris: [APP_REDIRECT], authMethod: 'none' })).not.toBe('full');
  });
});

describe('codes', () => {
  it('a code is redeemed once, by its client, with its return address and verifier', () => {
    const client = publicClient();
    const { code: c, verifier } = code(client);
    expect(c).toMatch(/^bmc_[A-Za-z0-9_-]{43}$/);
    expect(everything()).not.toContain(c.slice(4));
    const other = publicClient('Other');
    expect(store.redeemCode(c, { client: other.id, redirectUri: APP_REDIRECT, verifier })).toEqual({ ok: false, reason: 'invalid' });
    expect(store.redeemCode(c, { client: client.id, redirectUri: 'https://claude.ai/other', verifier })).toEqual({ ok: false, reason: 'invalid' });
    expect(store.redeemCode(c, { client: client.id, redirectUri: APP_REDIRECT, verifier: pkce().verifier })).toEqual({ ok: false, reason: 'invalid' });
    expect(store.redeemCode(c, { client: client.id, redirectUri: APP_REDIRECT, verifier: 'short' })).toEqual({ ok: false, reason: 'invalid' });
    expect(store.redeemCode('bmc_unknown', { client: client.id, redirectUri: APP_REDIRECT, verifier })).toEqual({ ok: false, reason: 'invalid' });
    // The refusals left it as it was; without a return address it is the one it was made with.
    const redeemed = store.redeemCode(c, { client: client.id, redirectUri: null, verifier });
    if (!redeemed.ok) throw new Error(redeemed.reason);
    expect(redeemed.issued).toEqual({ accessToken: expect.stringMatching(/^bma_[A-Za-z0-9_-]{43}$/), refreshToken: expect.stringMatching(/^bmr_[A-Za-z0-9_-]{43}$/), expiresIn: 3600, scope: 'board:read board:write offline_access' });
    const info = store.access(redeemed.issued.accessToken)!;
    expect(info).toMatchObject({ user: 'ann', client: client.id, clientName: 'Claude', scopes: ['board:read', 'board:write'] });
    expect(info.grant).toMatch(/^mg_[A-Za-z0-9_-]{12}$/);
    expect(store.grants('ann')).toEqual([{ id: info.grant, user: 'ann', clientId: client.id, clientName: 'Claude', redirectHost: 'claude.ai', scopes: ['board:read', 'board:write'], createdAt: START, lastUsedAt: null }]);
    const text = everything();
    expect(text).not.toContain(redeemed.issued.accessToken.slice(4));
    expect(text).not.toContain(redeemed.issued.refreshToken.slice(4));
    // A second use ends the grant it made, with its tokens.
    expect(store.redeemCode(c, { client: client.id, redirectUri: APP_REDIRECT, verifier })).toEqual({ ok: false, reason: 'reused', grant: info.grant });
    expect(store.access(redeemed.issued.accessToken)).toBeNull();
    expect(store.grants('ann')).toEqual([]);
    expect(count('oauth_tokens')).toBe(0);
  });

  it('a code expires after CODE_TTL_MS', () => {
    const client = publicClient();
    const { code: c, verifier } = code(client);
    now += CODE_TTL_MS;
    expect(store.redeemCode(c, { client: client.id, redirectUri: APP_REDIRECT, verifier })).toEqual({ ok: false, reason: 'invalid' });
    store.sweep();
    expect(count('oauth_codes')).toBe(0);
  });

  it('an account has at most GRANTS_PER_ACCOUNT grants; one more code, or a code made before, is refused', () => {
    const client = publicClient();
    const early = code(client);
    for (let i = 0; i < GRANTS_PER_ACCOUNT; i++) accessFor(world, 'ann', ['board:read'], { name: `App ${i}` });
    expect(store.grantCount('ann')).toBe(GRANTS_PER_ACCOUNT);
    expect(store.createCode({ client, user: 'ann', redirectUri: APP_REDIRECT, redirectHost: 'claude.ai', challenge: pkce().challenge, scope: 'board:read' })).toBe('too_many');
    expect(store.redeemCode(early.code, { client: client.id, redirectUri: APP_REDIRECT, verifier: early.verifier })).toEqual({ ok: false, reason: 'invalid' });
    expect(store.grantCount('bob')).toBe(0);
    accessFor(world, 'bob', ['board:read']);
  });

  it('letting the same app in again replaces its earlier grant, with its tokens, and is never refused for the limit', () => {
    const first = accessFor(world, 'ann', ['board:read'], { name: 'Claude' });
    const pending = code(store.client(first.client)!);
    for (let i = 1; i < GRANTS_PER_ACCOUNT; i++) accessFor(world, 'ann', ['board:read'], { name: `App ${i}` });
    const bobs = accessFor(world, 'bob', ['board:read'], { name: 'Claude' });
    expect(store.grantCount('ann')).toBe(GRANTS_PER_ACCOUNT);
    // At the limit, the same app gets a code and its redemption ends the grant it had.
    const again = accessFor(world, 'ann', ['board:read', 'board:write'], { name: 'Claude' });
    expect(again.client).toBe(first.client);
    expect(store.grantCount('ann')).toBe(GRANTS_PER_ACCOUNT);
    expect(store.grants('ann').filter((g) => g.clientId === first.client).map((g) => [g.id, g.scopes])).toEqual([[again.grant, ['board:read', 'board:write']]]);
    expect(store.access(first.accessToken)).toBeNull();
    expect(store.refresh(first.refreshToken, first.client)).toEqual({ ok: false, reason: 'invalid' });
    expect(count('oauth_tokens', 'grant_id = ?', first.grant)).toBe(0);
    // A code made before replaces the newer grant in turn; another person's grant of the app stays.
    const redeemed = store.redeemCode(pending.code, { client: first.client, redirectUri: APP_REDIRECT, verifier: pending.verifier });
    expect(redeemed.ok).toBe(true);
    expect(store.access(again.accessToken)).toBeNull();
    expect(store.grantCount('ann')).toBe(GRANTS_PER_ACCOUNT);
    expect(store.access(bobs.accessToken)?.user).toBe('bob');
    // An app that registers anew with a secret is another client each time: a separate grant.
    const secret1 = accessFor(world, 'bob', ['board:read'], { name: 'Gemini', rotates: false });
    const secret2 = accessFor(world, 'bob', ['board:read'], { name: 'Gemini', rotates: false });
    expect(secret1.client).not.toBe(secret2.client);
    expect(store.access(secret1.accessToken)?.grant).toBe(secret1.grant);
    expect(store.grantCount('bob')).toBe(3);
  });

  it('a suspended account\'s code is refused', () => {
    const client = publicClient();
    const { code: c, verifier } = code(client);
    world.hub.context.server!.accounts.setSuspended('ann', true);
    expect(store.redeemCode(c, { client: client.id, redirectUri: APP_REDIRECT, verifier })).toEqual({ ok: false, reason: 'invalid' });
  });
});

describe('access', () => {
  it('an access token works for ACCESS_TTL_MS, and holds says the same', () => {
    const a = accessFor(world, 'ann', ['board:read', 'board:assistant']);
    const info = store.access(a.accessToken)!;
    expect(info.scopes).toEqual(['board:read', 'board:assistant']);
    expect(store.holds(a.grant, info.tokenHash)).toBe(true);
    expect(store.holds('mg_other', info.tokenHash)).toBe(false);
    expect(store.access(a.refreshToken)).toBeNull();
    expect(store.access('bma_unknown')).toBeNull();
    now += ACCESS_TTL_MS - 1;
    expect(store.access(a.accessToken)).not.toBeNull();
    now += 1;
    expect(store.access(a.accessToken)).toBeNull();
    expect(store.holds(a.grant, info.tokenHash)).toBe(false);
  });

  it('a suspended account\'s tokens do not work, and work again when it is lifted; a refresh works meanwhile', () => {
    const a = accessFor(world, 'ann', ['board:read']);
    const accounts = world.hub.context.server!.accounts;
    const tokenHash = store.access(a.accessToken)!.tokenHash;
    accounts.setSuspended('ann', true);
    expect(store.access(a.accessToken)).toBeNull();
    expect(store.holds(a.grant, tokenHash)).toBe(false);
    const refreshed = store.refresh(a.refreshToken, a.client);
    if (!refreshed.ok) throw new Error(refreshed.reason);
    expect(store.access(refreshed.issued.accessToken)).toBeNull();
    accounts.setSuspended('ann', false);
    expect(store.access(a.accessToken)).not.toBeNull();
    expect(store.access(refreshed.issued.accessToken)).not.toBeNull();
  });

  it('the newest ACCESS_TOKENS_PER_GRANT access tokens of a grant work', () => {
    const a = accessFor(world, 'ann', ['board:read'], { rotates: false });
    const tokens = [a.accessToken];
    for (let i = 0; i < ACCESS_TOKENS_PER_GRANT; i++) {
      now += 1000;
      const r = store.refresh(a.refreshToken, a.client);
      if (!r.ok) throw new Error(r.reason);
      tokens.push(r.issued.accessToken);
    }
    expect(store.access(tokens[0]!)).toBeNull();
    for (const token of tokens.slice(1)) expect(store.access(token)).not.toBeNull();
    expect(count('oauth_tokens', "kind = 'access'")).toBe(ACCESS_TOKENS_PER_GRANT);
  });

  it('touch notes the use at most once a minute', () => {
    const a = accessFor(world, 'ann', ['board:read']);
    const lastUsed = () => store.grants('ann')[0]!.lastUsedAt;
    store.touch(a.grant);
    expect(lastUsed()).toBe(START);
    now += 59_999;
    store.touch(a.grant);
    expect(lastUsed()).toBe(START);
    now += 1;
    store.touch(a.grant);
    expect(lastUsed()).toBe(START + 60_000);
  });
});

describe('refresh', () => {
  it('rotating: a new pair; the same token within the grace another; after it, reuse ends the grant', () => {
    const a = accessFor(world, 'ann', ['board:read']);
    expect(store.refresh(a.refreshToken, publicClient('Other').id)).toEqual({ ok: false, reason: 'invalid' });
    const first = store.refresh(a.refreshToken, a.client);
    if (!first.ok) throw new Error(first.reason);
    expect(first.issued.refreshToken).not.toBe(a.refreshToken);
    expect(first.issued.accessToken).not.toBe(a.accessToken);
    expect(first.issued.scope).toBe('board:read');
    now += REFRESH_GRACE_MS;
    const retry = store.refresh(a.refreshToken, a.client);
    if (!retry.ok) throw new Error(retry.reason);
    expect(retry.issued.refreshToken).not.toBe(first.issued.refreshToken);
    // Both successors work.
    const second = store.refresh(first.issued.refreshToken, a.client);
    expect(second.ok).toBe(true);
    now += 1;
    expect(store.refresh(a.refreshToken, a.client)).toEqual({ ok: false, reason: 'reused', grant: a.grant });
    expect(store.grants('ann')).toEqual([]);
    expect(store.access(first.issued.accessToken)).toBeNull();
    expect(count('oauth_tokens')).toBe(0);
    expect(store.refresh(retry.issued.refreshToken, a.client)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('not rotating: the same refresh token comes back, and its expiry moves ahead', () => {
    const a = accessFor(world, 'ann', ['board:read', 'board:write'], { rotates: false });
    for (let i = 0; i < 3; i++) {
      now += REFRESH_TTL_MS - DAY;
      const r = store.refresh(a.refreshToken, a.client);
      if (!r.ok) throw new Error(r.reason);
      expect(r.issued.refreshToken).toBe(a.refreshToken);
      expect(store.access(r.issued.accessToken)).not.toBeNull();
      store.sweep();
    }
    expect(store.grants('ann')).toHaveLength(1);
    now += REFRESH_TTL_MS;
    expect(store.refresh(a.refreshToken, a.client)).toEqual({ ok: false, reason: 'invalid' });
    store.sweep();
    expect(store.grants('ann')).toEqual([]);
  });

  it('an expired refresh token is refused, and the sweep ends its grant', () => {
    const a = accessFor(world, 'ann', ['board:read']);
    now += REFRESH_TTL_MS;
    expect(store.refresh(a.refreshToken, a.client)).toEqual({ ok: false, reason: 'invalid' });
    store.sweep();
    expect(store.grants('ann')).toEqual([]);
    expect(count('oauth_tokens')).toBe(0);
  });
});

describe('ending', () => {
  it('revoking either token ends the whole grant; another client\'s or an unknown token ends nothing', () => {
    const a = accessFor(world, 'ann', ['board:read']);
    const b = accessFor(world, 'ann', ['board:read'], { name: 'Other' });
    expect(store.revokeToken('bma_unknown', null)).toBe(false);
    expect(store.revokeToken(a.accessToken, b.client)).toBe(false);
    expect(store.revokeToken(a.refreshToken, a.client)).toBe(true);
    expect(store.access(a.accessToken)).toBeNull();
    expect(store.revokeToken(b.accessToken, null)).toBe(true);
    expect(store.refresh(b.refreshToken, b.client)).toEqual({ ok: false, reason: 'invalid' });
    expect(store.grants('ann')).toEqual([]);
    expect(count('oauth_tokens')).toBe(0);
  });

  it('the person removes a grant of their own only', () => {
    const a = accessFor(world, 'ann', ['board:read']);
    expect(store.removeGrant('bob', a.grant)).toBe(false);
    expect(store.removeGrant('ann', a.grant)).toBe(true);
    expect(store.removeGrant('ann', a.grant)).toBe(false);
    expect(store.access(a.accessToken)).toBeNull();
  });

  it('a new password, and a reset, leave nothing of the account\'s apps', () => {
    const accounts = world.hub.context.server!.accounts;
    accessFor(world, 'ann', ['board:read']);
    code(publicClient('Pending'));
    accessFor(world, 'bob', ['board:read']);
    accounts.setPassword('ann', 'a hash');
    expect(count('oauth_grants', "user_id = 'ann'")).toBe(0);
    expect(count('oauth_codes', "user_id = 'ann'")).toBe(0);
    expect(count('oauth_grants', "user_id = 'bob'")).toBe(1);
    expect(count('oauth_tokens')).toBe(2);
  });

  it('an account\'s deletion leaves nothing of its apps', async () => {
    const server = world.hub.context.server!;
    const a = accessFor(world, 'ann', ['board:read']);
    code(publicClient('Pending'));
    const begun = server.deletions.begin('ann', { by: 'admin', pageAccounts: [] });
    expect(begun.ok).toBe(true);
    // At once: the account is being deleted, and its tokens answer nothing.
    expect(store.access(a.accessToken)).toBeNull();
    await server.deletions.settled();
    // Its database step took the account's row, and the grants, codes and tokens with it.
    expect(count('users', "id = 'ann'")).toBe(0);
    expect(count('oauth_grants')).toBe(0);
    expect(count('oauth_codes')).toBe(0);
    expect(count('oauth_tokens')).toBe(0);
  });
});

describe('sweep', () => {
  it('takes away expired tokens and codes, and clients nobody uses', () => {
    const unused = publicClient('Unused');
    const a = accessFor(world, 'ann', ['board:read']);
    const ended = accessFor(world, 'bob', ['board:read'], { name: 'Ended' });
    code(publicClient('Pending'), 'bob');
    now += HOUR;
    store.sweep();
    // The first access tokens expired; refresh tokens and every client stay.
    expect(count('oauth_tokens', "kind = 'access'")).toBe(0);
    expect(count('oauth_tokens', "kind = 'refresh'")).toBe(2);
    expect(count('oauth_codes')).toBe(0);
    expect(count('oauth_clients')).toBe(4);
    store.removeGrant('bob', ended.grant);
    now += DAY;
    store.sweep();
    // A client that never got a grant goes after 24 hours; one whose grant ended stays 30 days.
    expect(store.client(unused.id)).toBeNull();
    expect(count('oauth_clients', "name = 'Pending'")).toBe(0);
    expect(store.client(ended.client)).not.toBeNull();
    expect(store.client(a.client)).not.toBeNull();
    now += 29 * DAY;
    store.sweep();
    expect(store.client(ended.client)).not.toBeNull();
    now += 1;
    store.sweep();
    expect(store.client(ended.client)).toBeNull();
    // One with a grant stays as long as the grant.
    expect(store.client(a.client)).not.toBeNull();
    expect(store.grants('ann')).toHaveLength(1);
  });
});
