// What an app gets for a code, how it gets more, and how all of that ends.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { AppMaker } from '../support/app-maker.ts';
import { PASSWORD } from '../support/mail-world.ts';
import { APP_REDIRECT, createMcpWorld, pkce } from '../support/mcp-world.ts';
import { closeWorlds, type World } from '../support/world.ts';

let world: World;
let maker: AppMaker;

beforeEach(async () => {
  world = await createMcpWorld({ at: '2026-07-01T10:00:00Z' });
  maker = new AppMaker(world);
  await world.addUser('ann', 'Ann', { password: PASSWORD });
});
afterEach(closeWorlds);

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const basic = (id: string, secret: string) => ({ authorization: `Basic ${btoa(`${id}:${secret}`)}` });

test('a code gives tokens to its app once', async () => {
  const client = await maker.publicApp();
  const code = { grant_type: 'authorization_code', client_id: client, ...(await maker.letIn('ann', client)) };
  // Whoever has only a part of it gets nothing, and the code holds as before.
  const wrong: [Record<string, string>, string][] = [
    [{ code_verifier: pkce().verifier }, 'invalid_grant'],
    [{ code: 'bmc_nothing' }, 'invalid_grant'],
    [{ client_id: await maker.publicApp('Other') }, 'invalid_grant'],
    [{ redirect_uri: 'https://claude.ai/other' }, 'invalid_grant'],
    [{ resource: 'https://other.example/api/mcp' }, 'invalid_target'],
    [{ code: '' }, 'invalid_request'],
    [{ code_verifier: '' }, 'invalid_request'],
  ];
  for (const [part, error] of wrong) {
    const refused = await maker.token({ ...code, ...part });
    expect([refused.status, refused.body], JSON.stringify(part)).toEqual([400, { error, error_description: expect.any(String) }]);
  }
  const issued = await maker.token({ ...code, redirect_uri: APP_REDIRECT, resource: `${world.origin}/api/mcp` });
  expect([issued.status, issued.headers.get('cache-control'), issued.headers.get('pragma')]).toEqual([200, 'no-store', 'no-cache']);
  expect(issued.body).toEqual({
    access_token: expect.stringMatching(/^bma_[\w-]{43}$/),
    token_type: 'Bearer',
    expires_in: 3600,
    refresh_token: expect.stringMatching(/^bmr_[\w-]{43}$/),
    scope: 'board:read board:write board:assistant',
  });
  expect(await maker.opens(issued.body.access_token)).toBe(true);

  // Used again, it is in other hands: what it gave ends.
  const [grant] = await maker.grants('ann');
  expect((await maker.token(code)).body.error).toBe('invalid_grant');
  expect([await maker.opens(issued.body.access_token), await maker.grants('ann')]).toEqual([false, []]);
  expect(world.logged('oauth.reuse')).toEqual([`oauth.reuse grant=${grant!.id} via=code`]);
  // Nothing of it is kept or logged as it is.
  const kept = JSON.stringify(['oauth_clients', 'oauth_grants', 'oauth_codes', 'oauth_tokens'].map((table) => world.db.prepare(`SELECT * FROM ${table}`).all()));
  for (const secret of [code.code, code.code_verifier, issued.body.access_token, issued.body.refresh_token]) expect(kept + world.log.join('\n')).not.toContain(secret.slice(4));
});

test('a code holds for two minutes, and a token for an hour', async () => {
  const client = await maker.publicApp();
  const [first, second] = [await maker.letIn('ann', client), await maker.letIn('ann', client)];
  await world.pass(2 * MINUTE - 1);
  const issued = await maker.token({ grant_type: 'authorization_code', client_id: client, ...first });
  await world.pass(1);
  expect((await maker.token({ grant_type: 'authorization_code', client_id: client, ...second })).body.error).toBe('invalid_grant');
  await world.pass(60 * MINUTE - 2);
  expect(await maker.opens(issued.body.access_token)).toBe(true);
  await world.pass(1);
  expect(await maker.opens(issued.body.access_token)).toBe(false);
});

test('an app shows its secret in a header or in the form', async () => {
  const app = await maker.secretApp();
  const redeems = async () => ({ grant_type: 'authorization_code', ...(await maker.letIn('ann', app.client_id)) });
  expect((await maker.token(await redeems(), basic(encodeURIComponent(app.client_id), encodeURIComponent(app.client_secret)))).status).toBe(200);
  expect((await maker.token({ ...(await redeems()), ...app })).status).toBe(200);

  const refresh = { grant_type: 'refresh_token', refresh_token: 'bmr_nothing' };
  const client = await maker.publicApp();
  const refused: [Record<string, string>, Record<string, string>, number, string][] = [
    [refresh, {}, 401, 'invalid_client'],
    [{ ...refresh, client_id: 'mc_AAAAAAAAAAAAAAAAAAAAAA' }, {}, 401, 'invalid_client'],
    [{ ...refresh, client_id: app.client_id }, {}, 401, 'invalid_client'],
    [{ ...refresh, client_id: app.client_id, client_secret: 'bmk_wrong' }, {}, 401, 'invalid_client'],
    [{ ...refresh, client_id: client, client_secret: 'bmk_x' }, {}, 401, 'invalid_client'],
    [refresh, basic(app.client_id, 'wrong'), 401, 'invalid_client'],
    [refresh, { authorization: 'Basic nonsense' }, 401, 'invalid_client'],
    [{ ...refresh, client_id: client }, basic(app.client_id, app.client_secret), 401, 'invalid_client'],
    [{ ...refresh, client_secret: app.client_secret }, basic(app.client_id, app.client_secret), 400, 'invalid_request'],
    [refresh, basic(app.client_id, app.client_secret), 400, 'invalid_grant'],
  ];
  for (const [params, headers, status, error] of refused) {
    const answer = await maker.token(params, headers);
    expect([answer.status, answer.body.error], JSON.stringify([params, headers])).toEqual([status, error]);
    if (status === 401) expect(answer.headers.get('www-authenticate')).toBe(headers.authorization ? 'Basic realm="apps"' : null);
  }
});

test('what is no request for a token is refused as the protocol says', async () => {
  const client_id = await maker.publicApp();
  const errors = async (...asked: (Record<string, string> | string)[]) => Promise.all(asked.map(async (params) => (await maker.token(params)).body.error));
  expect(await errors({ client_id }, { client_id, grant_type: 'password' }, { client_id, grant_type: 'refresh_token' }, { client_id, grant_type: 'authorization_code' })).toEqual([
    'invalid_request',
    'unsupported_grant_type',
    'invalid_request',
    'invalid_request',
  ]);
  expect(await errors(`client_id=${client_id}&grant_type=refresh_token&grant_type=refresh_token`)).toEqual(['invalid_request']);
  expect((await world.api('POST', '/api/oauth/token', { noOrigin: true, body: { client_id } })).status).toBe(415);
  expect((await maker.token({ client_id, pad: 'x'.repeat(17 * 1024) })).status).toBe(413);
});

test('an app without a secret gets a new token for refreshing each time, and the old one is used up', async () => {
  const client = await maker.publicApp();
  const first = await maker.access('ann', client, { scope: 'board:read offline_access' });
  const second = (await maker.refresh(first.refresh_token, client)).body;
  expect(second).toMatchObject({ scope: 'board:read offline_access', expires_in: 3600 });
  // The answer may get lost, so the app may ask again within a minute.
  await world.pass(MINUTE);
  const again = (await maker.refresh(first.refresh_token, client)).body;
  expect(new Set([first, second, again].flatMap((tokens) => [tokens.access_token, tokens.refresh_token])).size).toBe(6);
  expect((await maker.refresh(second.refresh_token, client)).status).toBe(200);

  await world.pass(1);
  const [grant] = await maker.grants('ann');
  expect((await maker.refresh(first.refresh_token, client)).body.error).toBe('invalid_grant');
  expect(world.logged('oauth.reuse')).toEqual([`oauth.reuse grant=${grant!.id} via=refresh_token`]);
  expect((await maker.refresh(again.refresh_token, client)).body.error).toBe('invalid_grant');
  expect([await maker.opens(again.access_token), await maker.grants('ann')]).toEqual([false, []]);
});

test('an app with a secret keeps its token for refreshing as long as it comes', async () => {
  const app = await maker.secretApp();
  const { refresh_token: token } = await maker.access('ann', app);
  for (let i = 0; i < 3; i++) {
    await world.pass(89 * DAY);
    await world.round('oauth');
    const next = await maker.refresh(token, app);
    expect([next.status, next.body.refresh_token, await maker.opens(next.body.access_token)]).toEqual([200, token, true]);
  }
  await world.session('ann');
  expect(await maker.grants('ann')).toHaveLength(1);
  await world.pass(90 * DAY);
  expect((await maker.refresh(token, app)).body.error).toBe('invalid_grant');
  await world.round('oauth');
  await world.session('ann');
  expect(await maker.grants('ann')).toEqual([]);
});

test('an app gives its access back with either token, and nobody else does', async () => {
  const [client, other, secret] = [await maker.publicApp(), await maker.publicApp('Other'), await maker.secretApp()];
  for (const kind of ['refresh_token', 'access_token'] as const) {
    const issued = await maker.access('ann', client);
    expect((await maker.revoke({ token: issued[kind], client_id: other })).status).toBe(200);
    expect(await maker.opens(issued.access_token)).toBe(true);
    const revoked = await maker.revoke({ token: issued[kind], client_id: client, token_type_hint: kind });
    expect([revoked.status, revoked.text]).toEqual([200, '']);
    expect([await maker.opens(issued.access_token), await maker.grants('ann')]).toEqual([false, []]);
  }
  expect((await maker.revoke({ token: 'bmr_unknown', client_id: client })).status).toBe(200);
  expect((await maker.revoke({ client_id: client })).body.error).toBe('invalid_request');
  expect((await maker.revoke({ token: 'x', client_id: 'mc_AAAAAAAAAAAAAAAAAAAAAA' })).status).toBe(401);
  expect((await maker.revoke({ token: 'x' }, basic(secret.client_id, 'wrong'))).status).toBe(401);
});
