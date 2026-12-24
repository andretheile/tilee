// How an app finds what it needs on the server, and gets known there.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { AppMaker } from '../support/app-maker.ts';
import { accessFor, APP_REDIRECT, createMcpWorld } from '../support/mcp-world.ts';
import { PASSWORD } from '../support/mail-world.ts';
import { closeWorlds, type World } from '../support/world.ts';

let world: World;
let maker: AppMaker;

beforeEach(async () => {
  world = await createMcpWorld();
  maker = new AppMaker(world);
});
afterEach(closeWorlds);

const RIGHTS = ['board:read', 'board:write', 'board:assistant'];
const OPEN = ['/api/oauth/token', '/api/oauth/register', '/api/oauth/revoke'];

test('two documents say all that an app needs', async () => {
  const { origin } = world;
  const server = await maker.document('/.well-known/oauth-authorization-server');
  expect([server.status, server.headers.get('cache-control')]).toEqual([200, 'no-store']);
  expect(server.body).toEqual({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    revocation_endpoint: `${origin}/api/oauth/revoke`,
    scopes_supported: [...RIGHTS, 'offline_access'],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
    revocation_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
    code_challenge_methods_supported: ['S256'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  });
  for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/api/mcp']) {
    const resource = await maker.document(path);
    expect([resource.status, resource.headers.get('cache-control')]).toEqual([200, 'no-store']);
    expect(resource.body).toEqual({ resource: `${origin}/api/mcp`, authorization_servers: [origin], scopes_supported: RIGHTS, bearer_methods_supported: ['header'], resource_name: 'Tilee' });
  }
  for (const path of ['/.well-known/openid-configuration', '/.well-known/oauth-protected-resource/other', '/.well-known/']) {
    const none = await maker.document(path);
    expect([none.status, none.headers.get('cache-control'), none.body.error.code], path).toEqual([404, 'no-store', 'not_found']);
  }
  const posted = await world.api('POST', '/.well-known/oauth-authorization-server', { noOrigin: true });
  expect([posted.status, posted.headers.get('allow')]).toEqual([405, 'GET']);
});

test('no other page, no other address and no token of the board gets anything there', async () => {
  // As a workspace reaches the server, which stands in a network of its own with it.
  const inner = `http://127.0.0.1:${new URL(world.origin).port}`;
  for (const path of ['/.well-known/oauth-authorization-server', ...OPEN]) {
    // That comes first, whatever the method.
    for (const method of ['GET', 'POST']) {
      const foreign = await world.api(method, path, { headers: { origin: 'https://evil.example' } });
      expect([foreign.status, foreign.body.error.code], path).toEqual([403, 'forbidden_origin']);
      const elsewhere = await world.request(method, `${inner}${path}`, { noOrigin: true });
      expect(OPEN.includes(path) ? elsewhere.status === 404 : elsewhere.status !== 200, path).toBe(true);
    }
    expect((await world.widget(path)).status, path).not.toBe(200);
  }
  for (const path of OPEN) {
    const read = await world.api('GET', path);
    expect([read.status, read.headers.get('allow')], path).toEqual([405, 'POST']);
  }
  await world.addUser('ann');
  const refused = await maker.token({ grant_type: 'refresh_token' }, { authorization: `Bearer ${await world.tokenFor('ann')}` });
  expect([refused.status, refused.body.error.code]).toEqual([403, 'token_not_allowed']);
});

test('an app registers, and is told what was taken', async () => {
  const taken = await maker.register({ client_name: 'Claude', redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none', logo_uri: 'https://evil.example/logo.png', grant_types: ['authorization_code', 'x'], response_types: ['code', 'token'] });
  expect([taken.status, taken.body]).toEqual([
    201,
    {
      client_id: expect.stringMatching(/^mc_[\w-]{22}$/),
      client_id_issued_at: expect.any(Number),
      client_name: 'Claude',
      redirect_uris: [APP_REDIRECT],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
  ]);
  // The same app is the same one again. One with a secret is a new one each time.
  expect(await maker.publicApp('Claude')).toBe(taken.body.client_id);
  const register = async () => (await maker.register({ redirect_uris: [APP_REDIRECT], client_name: `A\nB\u202e${'c'.repeat(200)}` })).body;
  const [one, other] = [await register(), await register()];
  expect(one).toMatchObject({ client_name: `A B${'c'.repeat(77)}`, token_endpoint_auth_method: 'client_secret_basic', client_secret: expect.stringMatching(/^bmk_[\w-]{43}$/), client_secret_expires_at: 0, grant_types: ['authorization_code', 'refresh_token'] });
  expect(other.client_id).not.toBe(one.client_id);
  expect(other.client_secret).not.toBe(one.client_secret);
  expect(world.log.join('\n')).not.toContain(one.client_secret);
});

test('a registration that this server cannot take is refused in the words of the protocol', async () => {
  const refused: [unknown, string][] = [
    ['not json', 'invalid_client_metadata'],
    [[], 'invalid_client_metadata'],
    [{}, 'invalid_redirect_uri'],
    [{ redirect_uris: [] }, 'invalid_redirect_uri'],
    [{ redirect_uris: Array.from({ length: 6 }, (_, i) => `https://claude.ai/cb${i}`) }, 'invalid_redirect_uri'],
    [{ redirect_uris: ['http://claude.ai/cb'] }, 'invalid_redirect_uri'],
    [{ redirect_uris: ['https://claude.ai/cb#x'] }, 'invalid_redirect_uri'],
    [{ redirect_uris: ['https://user@claude.ai/cb'] }, 'invalid_redirect_uri'],
    [{ redirect_uris: ['https://claude.ai:8443/cb'] }, 'invalid_redirect_uri'],
    [{ redirect_uris: ['http://localhost:3000/cb'] }, 'invalid_redirect_uri'],
    [{ redirect_uris: ['not an address'] }, 'invalid_redirect_uri'],
    [{ redirect_uris: [42] }, 'invalid_redirect_uri'],
    [{ redirect_uris: ['https://grok.example/callback'] }, 'invalid_redirect_uri'],
    [{ redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'private_key_jwt' }, 'invalid_client_metadata'],
    [{ redirect_uris: [APP_REDIRECT], grant_types: ['implicit'] }, 'invalid_client_metadata'],
    [{ redirect_uris: [APP_REDIRECT], grant_types: 'authorization_code' }, 'invalid_client_metadata'],
    [{ redirect_uris: [APP_REDIRECT], response_types: ['token'] }, 'invalid_client_metadata'],
  ];
  for (const [body, error] of refused) {
    const answer = await maker.register(body);
    expect([answer.status, answer.body], JSON.stringify(body)).toEqual([400, { error, error_description: expect.any(String) }]);
  }
  // The operator reads which address to add.
  expect(world.logged('oauth.redirect-host-refused')).toEqual(['claude.ai:8443', 'localhost:3000', 'grok.example'].map((host) => `oauth.redirect-host-refused host=${host}`));
  expect((await maker.register({ redirect_uris: [APP_REDIRECT] }, { 'content-type': 'text/plain' })).status).toBe(415);
  expect((await maker.register({ redirect_uris: [APP_REDIRECT], client_name: 'x'.repeat(17 * 1024) })).status).toBe(413);
});

test('an address registers thirty apps an hour, however many others do', async () => {
  const register = async (from: string, name: string) => (await maker.register({ client_name: name, redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none' }, {}, from)).status;
  for (let i = 0; i < 30; i++) expect(await register('203.0.113.1', `App ${i}`)).toBe(201);
  expect(await register('203.0.113.1', 'One more')).toBe(429);
  expect(await register('203.0.113.2', 'One more')).toBe(201);
});

test('with a thousand apps, a new one takes the place of one that nobody lets in', async () => {
  await world.addUser('ann', 'Ann', { password: PASSWORD });
  await accessFor(world, 'ann', ['board:read']);
  // The person let all of them in, and one of the grants ends.
  world.db.exec(`
    WITH RECURSIVE n (i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 998)
    INSERT INTO oauth_clients SELECT 'mc_' || i, kind, 'Another', redirect_uris, auth_method, NULL, NULL, NULL, created_at, last_used_at FROM n, oauth_clients;
    INSERT INTO oauth_grants SELECT 'mg_' || c.id, g.user_id, c.id, g.client_name, g.redirect_host, g.scope, g.rotates, g.created_at, NULL FROM oauth_clients c, oauth_grants g WHERE c.id <> g.client_id;
  `);
  const register = () => maker.register({ client_name: 'New', redirect_uris: [APP_REDIRECT] });
  const full = await register();
  expect([full.status, full.body.error.code]).toEqual([429, 'too_many_apps']);
  world.db.exec("DELETE FROM oauth_grants WHERE client_id = 'mc_7'");
  expect((await register()).status).toBe(201);
  expect(world.db.prepare("SELECT COUNT(*) AS apps, SUM(id = 'mc_7') AS gone FROM oauth_clients").get()).toEqual({ apps: 1000, gone: 0 });
});
