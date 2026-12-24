// A person looks at what an app asks for, lets it in or not, and later takes its access away.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { AppMaker, paramsOf, request } from '../support/app-maker.ts';
import { PASSWORD } from '../support/mail-world.ts';
import { accessFor, APP_REDIRECT, createMcpWorld, pkce } from '../support/mcp-world.ts';
import { closeWorlds, type World } from '../support/world.ts';

let world: World;
let maker: AppMaker;

beforeEach(async () => {
  world = await createMcpWorld();
  maker = new AppMaker(world);
  for (const handle of ['ann', 'bob']) await world.addUser(handle, handle, { password: PASSWORD });
});
afterEach(closeWorlds);

const codes = () => world.db.prepare('SELECT COUNT(*) AS n FROM oauth_codes').get()!.n;

describe('what an app asks for', () => {
  test('is shown and sent nowhere while the app or its address cannot be trusted', async () => {
    const client = await maker.publicApp();
    const asked = request(client);
    const without = new URLSearchParams(asked);
    without.delete('client_id');
    const shown: [string, string][] = [
      [String(without), 'unknown_app'],
      [request('mc_AAAAAAAAAAAAAAAAAAAAAA'), 'unknown_app'],
      [request('http://app.example/client.json'), 'unknown_app'],
      [request('https://app.example/'), 'unknown_app'],
      [request('https://app.example/a/../client.json'), 'unknown_app'],
      [`${asked}&client_id=${client}`, 'unknown_app'],
      [request(client, undefined, { redirect_uri: 'https://claude.ai/api/mcp/other' }), 'return_address'],
      [`${asked}&redirect_uri=${encodeURIComponent(APP_REDIRECT)}`, 'return_address'],
      // Something else is wrong too, and is not told to an address that is not the app's.
      [request(client, undefined, { redirect_uri: 'https://evil.example/cb', response_type: 'token' }), 'return_address'],
    ];
    for (const [query, problem] of shown) {
      const looked = await maker.look('ann', query);
      expect([looked.status, looked.body], query).toEqual([200, { ok: false, problem, message: expect.any(String), back: null }]);
      const denied = await maker.decide('bob', { query, allow: false });
      expect([denied.status, denied.body.error?.code], query).toEqual([400, problem]);
    }
  });

  test('is refused at an address that the operator no longer allows', async () => {
    const client = await maker.publicApp();
    await world.restart(undefined, { MCP_REDIRECT_HOSTS: 'chatgpt.com' });
    await world.session('ann');
    expect((await maker.look('ann', request(client))).body).toMatchObject({ ok: false, problem: 'return_address', back: null });
    expect(world.logged('oauth.redirect-host-refused')).toEqual(['oauth.redirect-host-refused host=claude.ai']);
  });

  test('goes back to the app with what is wrong with it', async () => {
    const client = await maker.publicApp();
    const wrong: [Record<string, string>, string][] = [
      [{ response_type: 'token' }, 'unsupported_response_type'],
      [{ code_challenge: 'short' }, 'invalid_request'],
      [{ code_challenge_method: 'plain' }, 'invalid_request'],
      [{ resource: 'https://other.example/api/mcp' }, 'invalid_target'],
      [{ resource: `${world.origin}/api/mcp?x=1` }, 'invalid_target'],
      [{ state: 's'.repeat(2001) }, 'invalid_request'],
    ];
    for (const [extra, error] of wrong) {
      const query = request(client, undefined, extra);
      const { body } = await maker.look('ann', query);
      expect(body, query).toMatchObject({ ok: false, problem: 'request' });
      expect(body.back.startsWith(`${APP_REDIRECT}?`)).toBe(true);
      const state = extra.state ? {} : { state: 'st-1' };
      expect(paramsOf(body.back), query).toEqual({ error, error_description: body.message, ...state, iss: world.origin });
      const allowed = await maker.decide('bob', { query, allow: true, password: PASSWORD });
      expect([allowed.status, allowed.body.error.code]).toEqual([400, 'invalid_request']);
      expect(paramsOf((await maker.decide('bob', { query, allow: false })).body.back)).toMatchObject({ error: 'access_denied', iss: world.origin });
    }
    const twice = await maker.look('ann', `${request(client)}&code_challenge_method=S256`);
    expect(paramsOf(twice.body.back)).toMatchObject({ error: 'invalid_request', state: 'st-1' });
  });

  test('is read as an app may write it', async () => {
    const client = await maker.publicApp();
    const named = await maker.look('ann', request(client, undefined, { resource: `${world.origin.toUpperCase()}/api/mcp/`, scope: 'openid board:write offline_access' }));
    expect(named.body).toEqual({ ok: true, app: { name: 'Test app', confirmedHost: null }, returnsTo: { host: 'claude.ai', loopback: false }, asked: ['board:read', 'board:write'] });
    // An app with one address need not name it, and one that names no right asks for all.
    const short = new URLSearchParams(request(client, undefined, { scope: 'profile' }));
    short.delete('redirect_uri');
    expect((await maker.look('ann', String(short))).body).toMatchObject({ ok: true, asked: ['board:read', 'board:write', 'board:assistant'] });
  });

  test('is looked at twenty times a minute', async () => {
    const query = request(await maker.publicApp());
    for (let i = 0; i < 20; i++) expect((await maker.look('ann', query)).status).toBe(200);
    expect((await maker.look('ann', query)).status).toBe(429);
    expect((await maker.decide('ann', { query, allow: false })).status).toBe(429);
    expect((await maker.look('bob', query)).status).toBe(200);
  });
});

describe('a person', () => {
  test('allows it with the password, as much of it as they like', async () => {
    const query = request(await maker.publicApp(), undefined, { scope: 'board:read board:write' });
    const refused: [Record<string, unknown>, number, string][] = [
      [{}, 400, 'password_required'],
      [{ password: 'wrong' }, 401, 'bad_credentials'],
      [{ password: PASSWORD, scopes: ['board:write'] }, 400, 'invalid_body'],
      [{ password: PASSWORD, scopes: ['board:read', 'board:assistant'] }, 400, 'invalid_body'],
      [{ password: PASSWORD, scopes: ['board:all'] }, 400, 'invalid_body'],
      [{ password: PASSWORD, extra: 1 }, 400, 'invalid_body'],
    ];
    for (const [more, status, code] of refused) {
      const answer = await maker.decide('ann', { query, allow: true, ...more });
      expect([answer.status, answer.body.error.code], JSON.stringify(more)).toEqual([status, code]);
    }
    expect(codes()).toBe(0);
    const { status, body } = await maker.decide('ann', { query: `?${query}`, allow: true, password: PASSWORD, scopes: ['board:read'] });
    expect(status).toBe(200);
    expect(body.back.startsWith(`${APP_REDIRECT}?`)).toBe(true);
    const back = paramsOf(body.back);
    expect(back).toEqual({ code: expect.stringMatching(/^bmc_[\w-]{43}$/), state: 'st-1', iss: world.origin });
    expect(world.log.join('\n')).not.toContain(back.code);
  });

  test('does not allow it, without a password', async () => {
    const denied = await maker.decide('ann', { query: request(await maker.publicApp()), allow: false });
    expect(paramsOf(denied.body.back)).toEqual({ error: 'access_denied', error_description: 'the person did not allow this app', state: 'st-1', iss: world.origin });
    expect(codes()).toBe(0);
  });

  test('has a few tries with the password', async () => {
    const query = request(await maker.publicApp());
    for (let i = 0; i < 5; i++) expect((await maker.decide('ann', { query, allow: true, password: 'wrong' })).status).toBe(401);
    expect((await maker.decide('ann', { query, allow: true, password: PASSWORD })).status).toBe(429);
  });

  test('without a password confirms it where they sign in', async () => {
    await world.addUser('cleo');
    world.db.exec("UPDATE users SET password = '' WHERE handle = 'cleo'");
    const query = request(await maker.publicApp());
    for (const password of [undefined, 'anything']) {
      const refused = await maker.decide('cleo', { query, allow: true, password });
      expect([refused.status, refused.body.error.code]).toEqual([401, 'confirmation_required']);
    }
    expect(paramsOf((await maker.decide('cleo', { query, allow: false })).body.back).error).toBe('access_denied');
  });

  test('decides on the page of the board alone', async () => {
    const query = request(await maker.publicApp());
    for (const allow of [true, false]) {
      const body = { query, allow, password: PASSWORD };
      for (const elsewhere of [{ noOrigin: true }, { headers: { origin: 'https://evil.example' } }]) {
        const refused = await world.api('POST', '/api/oauth/authorization', { as: 'ann', body, ...elsewhere });
        expect([refused.status, refused.body.error.code]).toEqual([403, 'forbidden_origin']);
      }
    }
    expect(codes()).toBe(0);
  });

  test('lets no app in for a page account', async () => {
    const query = request(await maker.publicApp());
    expect((await world.api('POST', '/api/page-accounts', { as: 'ann', body: { handle: 'annclub', name: 'Ann Club' } })).status).toBe(201);
    expect((await world.api('POST', '/api/session/act-as', { as: 'ann', body: { handle: 'annclub' } })).status).toBe(200);
    const { body } = await maker.look('ann', query);
    expect(body).toMatchObject({ ok: false, problem: 'page_account' });
    expect(paramsOf(body.back)).toMatchObject({ error: 'access_denied', state: 'st-1', iss: world.origin });
    const allowed = await maker.decide('ann', { query, allow: true, password: PASSWORD });
    expect([allowed.status, allowed.body.error.code]).toEqual([403, 'page_account']);
  });
});

describe('the apps that a person let in', () => {
  test('are ten at the most, each of them once', async () => {
    const claude = await maker.publicApp('Claude');
    const first = await maker.access('bob', claude);
    for (let i = 1; i < 10; i++) await accessFor(world, 'bob', ['board:read'], { name: `App ${i}` });
    const again = await maker.access('bob', claude);
    const apps = (await maker.grants('bob')).map(({ app }) => app);
    expect([apps.length, apps.filter((app) => app === 'Claude').length]).toEqual([10, 1]);
    expect([await maker.opens(first.access_token), await maker.opens(again.access_token)]).toEqual([false, true]);

    const query = request(await maker.publicApp('One more'));
    expect((await maker.look('bob', query)).body).toMatchObject({ ok: false, problem: 'too_many' });
    const refused = await maker.decide('bob', { query, allow: true, password: PASSWORD });
    expect([refused.status, refused.body.error.code]).toEqual([409, 'too_many_apps']);
  });

  test('are listed, and lose their access when the person says so', async () => {
    const { access_token: token, refresh_token: refresh } = await maker.access('ann', await maker.publicApp('Listed'), { scope: 'board:read board:write' });
    const listed = await world.api('GET', '/api/oauth/grants', { as: 'ann' });
    const grant = { id: expect.stringMatching(/^mg_[\w-]{12}$/), app: 'Listed', returnsTo: 'claude.ai', scopes: ['board:read', 'board:write'], createdAt: expect.stringMatching(/Z$/), lastUsedAt: null };
    expect(listed.body).toEqual({ address: `${world.origin}/api/mcp`, grants: [grant] });
    expect(await maker.opens(token)).toBe(true);
    expect((await world.api('GET', '/api/oauth/grants', { as: 'ann' })).body.grants[0].lastUsedAt).toMatch(/Z$/);

    const at = `/api/oauth/grants/${listed.body.grants[0].id}`;
    expect([await maker.grants('bob'), (await world.api('DELETE', at, { as: 'bob' })).status, (await world.api('GET', '/api/oauth/grants')).status]).toEqual([[], 404, 401]);
    const removed = await world.api('DELETE', at, { as: 'ann' });
    expect([removed.status, removed.body, await maker.grants('ann')]).toEqual([200, { ok: true }, []]);
    expect(await maker.opens(token)).toBe(false);
    expect((await maker.refresh(refresh, (await maker.publicApp('Listed')))).body.error).toBe('invalid_grant');
  });

  test('lose it with a new password', async () => {
    const { access_token: token } = await maker.access('ann', await maker.publicApp());
    const pending = await maker.letIn('ann', await maker.publicApp('Pending'));
    const bobs = await maker.access('bob', await maker.publicApp());
    const link = (await world.admin('reset-password', 'ann')).split('/').at(-1);
    expect((await world.api('POST', `/api/password-resets/${link}`, { body: { password: 'a brand new password' } })).status).toBe(200);
    expect([await maker.opens(token), await maker.opens(bobs.access_token)]).toEqual([false, true]);
    expect((await maker.token({ grant_type: 'authorization_code', ...pending, client_id: await maker.publicApp('Pending') })).body.error).toBe('invalid_grant');
  });

  test('stand still while the account is suspended', async () => {
    const client = await maker.publicApp();
    const { access_token: token, refresh_token: refresh } = await maker.access('ann', client);
    await world.admin('suspend', 'ann');
    expect(await maker.opens(token)).toBe(false);
    const meanwhile = (await maker.refresh(refresh, client)).body.access_token;
    expect(await maker.opens(meanwhile)).toBe(false);
    await world.admin('unsuspend', 'ann');
    expect([await maker.opens(token), await maker.opens(meanwhile)]).toEqual([true, true]);
  });
});
