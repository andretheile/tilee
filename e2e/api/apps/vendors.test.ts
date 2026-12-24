// The apps of the three vendors as their documentation describes them, played without a browser. None of the
// vendors is reached: the documents of Claude and ChatGPT come from a stand-in at their names.

import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import { AppMaker, paramsOf } from '../support/app-maker.ts';
import { galleryStandIn, type GalleryStandIn } from '../support/gallery-stand-in.ts';
import { PASSWORD } from '../support/mail-world.ts';
import { createMcpWorld, pkce } from '../support/mcp-world.ts';
import { closeWorlds, type World } from '../support/world.ts';

/** The operator adds Google's relay for Gemini with the path of their own project. */
const HOSTS = 'claude.ai,claude.com,chatgpt.com,oauth-redirect.googleusercontent.com/r/tilee-project,oauth-redirect.googleusercontent.com/a/tilee-project';
const ALL = ['board:read', 'board:write', 'board:assistant'];
const MINUTE = 60_000;

let standIn: GalleryStandIn;
let world: World;
let maker: AppMaker;

beforeAll(async () => {
  standIn = await galleryStandIn(['claude.ai', 'chatgpt.com']);
});
afterAll(() => standIn.close());
beforeEach(async () => {
  world = await createMcpWorld({ at: '2026-07-01T10:00:00Z', reach: standIn.reach }, HOSTS);
  maker = new AppMaker(world);
  await world.addUser('ann', 'Ann', { password: PASSWORD });
});
afterEach(closeWorlds);

/** The person's browser comes with what the app asks for, and goes back with what the person says to it. */
async function browser(asks: Record<string, string>, decision: { allow: boolean; scopes?: string[] }): Promise<{ view: any; back: Record<string, string> }> {
  const { authorization_endpoint: page } = (await maker.document('/.well-known/oauth-authorization-server')).body;
  const query = new URL(`${page}?${new URLSearchParams(asks)}`).search;
  const view = (await maker.look('ann', query.slice(1))).body;
  expect(view, query).toMatchObject({ ok: true });
  const decided = await maker.decide('ann', { query, ...decision, ...(decision.allow && { password: PASSWORD }) });
  expect(decided.status, decided.text).toBe(200);
  const back = new URL(decided.body.back);
  expect([`${back.origin}${back.pathname}`, back.host]).toEqual([asks.redirect_uri, view.returnsTo.host]);
  return { view, back: paramsOf(decided.body.back) };
}

test('Claude has a document, asks to come while the person is away, and refreshes before its token ends', async () => {
  const resource = (await maker.document('/.well-known/oauth-protected-resource/api/mcp')).body;
  const client_id = `https://claude.ai:${standIn.port}/oauth/claude-client-metadata`;
  const redirect_uri = 'https://claude.ai/api/mcp/auth_callback';
  standIn.answers.set('/oauth/claude-client-metadata', JSON.stringify({ client_id, client_name: 'Claude', redirect_uris: [redirect_uri], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }));
  const { verifier, challenge } = pkce();
  const { view, back } = await browser(
    { response_type: 'code', client_id, redirect_uri, code_challenge: challenge, code_challenge_method: 'S256', state: 'claude-state', scope: [...resource.scopes_supported, 'offline_access'].join(' '), resource: resource.resource },
    { allow: true, scopes: ALL },
  );
  expect(view.app).toEqual({ name: 'Claude', confirmedHost: `claude.ai:${standIn.port}` });
  expect(back).toEqual({ code: expect.stringMatching(/^bmc_/), state: 'claude-state', iss: resource.authorization_servers[0] });

  const first = await maker.token({ grant_type: 'authorization_code', code: back.code!, code_verifier: verifier, client_id, redirect_uri, resource: resource.resource });
  expect(first.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'board:read board:write board:assistant offline_access' });
  await world.pass(55 * MINUTE);
  const second = await maker.token({ grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id, resource: resource.resource });
  expect([second.status, await maker.opens(second.body.access_token)]).toEqual([200, true]);
});

test('ChatGPT likes a key better but does without, compares who answers, and may only read', async () => {
  const resource = (await maker.document('/.well-known/oauth-protected-resource')).body;
  const issuer = resource.authorization_servers[0];
  const client_id = `https://chatgpt.com:${standIn.port}/oauth/client.json`;
  const redirect_uri = 'https://chatgpt.com/connector_platform_oauth_redirect';
  standIn.answers.set('/oauth/client.json', JSON.stringify({ client_id, client_name: 'ChatGPT', redirect_uris: [redirect_uri], token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'], token_endpoint_auth_method: 'private_key_jwt' }));
  const { verifier, challenge } = pkce();
  const asks = { response_type: 'code', client_id, redirect_uri, code_challenge: challenge, code_challenge_method: 'S256', state: 'its-state', scope: resource.scopes_supported.join(' '), resource: resource.resource };

  expect((await browser(asks, { allow: false })).back).toMatchObject({ error: 'access_denied', state: 'its-state', iss: issuer });
  const { view, back } = await browser(asks, { allow: true, scopes: ['board:read'] });
  expect(view.app.confirmedHost).toBe(`chatgpt.com:${standIn.port}`);
  expect(back).toEqual({ code: expect.any(String), state: 'its-state', iss: issuer });
  const redeems = { grant_type: 'authorization_code', code: back.code!, code_verifier: verifier, client_id, redirect_uri };
  expect((await maker.token({ ...redeems, resource: 'https://chatgpt.com/api/mcp' })).body.error).toBe('invalid_target');
  expect((await maker.token({ ...redeems, resource: resource.resource })).body.scope).toBe('board:read');
  expect((await maker.grants('ann'))[0]).toMatchObject({ app: 'ChatGPT', scopes: ['board:read'] });
});

test('Gemini registers for a secret, comes through the relay of the operator’s project, and says when it goes', async () => {
  // It takes the first document that answers; there is none for signing people in.
  expect((await maker.document('/.well-known/openid-configuration')).status).toBe(404);
  const relay = 'https://oauth-redirect.googleusercontent.com';
  const foreign = await maker.register({ client_name: 'Gemini', redirect_uris: [`${relay}/r/someone-elses-project`] });
  expect([foreign.status, foreign.body.error]).toEqual([400, 'invalid_redirect_uri']);
  expect(world.logged('oauth.redirect-host-refused')).toEqual(['oauth.redirect-host-refused host=oauth-redirect.googleusercontent.com path=/r/someone-elses-project']);

  const redirect_uri = `${relay}/r/tilee-project`;
  const registered = await maker.register({ client_name: 'Gemini', redirect_uris: [redirect_uri, `${relay}/a/tilee-project`], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] });
  expect([registered.status, registered.body.token_endpoint_auth_method]).toEqual([201, 'client_secret_basic']);
  const app = { client_id: registered.body.client_id, client_secret: registered.body.client_secret };

  const { verifier, challenge } = pkce();
  const { view, back } = await browser({ response_type: 'code', client_id: app.client_id, redirect_uri, code_challenge: challenge, code_challenge_method: 'S256', state: 'g-state' }, { allow: true, scopes: ALL });
  expect(view).toMatchObject({ app: { name: 'Gemini', confirmedHost: null }, returnsTo: { loopback: false }, asked: ALL });
  const first = await maker.token({ grant_type: 'authorization_code', code: back.code!, code_verifier: verifier, redirect_uri, ...app });
  expect([first.status, first.body.scope]).toEqual([200, ALL.join(' ')]);
  await world.pass(61 * MINUTE);
  const next = await maker.refresh(first.body.refresh_token, app);
  expect([next.body.refresh_token, await maker.opens(next.body.access_token)]).toEqual([first.body.refresh_token, true]);

  expect((await maker.revoke({ token: first.body.refresh_token, token_type_hint: 'refresh_token', ...app })).status).toBe(200);
  expect((await maker.refresh(first.body.refresh_token, app)).body.error).toBe('invalid_grant');
  expect(await maker.opens(next.body.access_token)).toBe(false);
});
