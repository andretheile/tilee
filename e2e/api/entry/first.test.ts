// What everything else begins with: a server that is up, a person who signs in, and their workspace.

import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { tempDir } from '../support/folders.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

afterEach(closeWorlds);

test('a server says that it is up, and which build it is', async () => {
  const revision = 'a1'.repeat(20);
  const [plain, built] = [await createWorld(), await createWorld({ env: { REVISION: revision } })];
  expect((await plain.api('GET', '/api/health')).body).toEqual({ ok: true });
  const { body, headers } = await built.api('GET', '/api/health');
  expect(body).toEqual({ ok: true, revision });
  expect(headers.get('cache-control')).toBe('no-store');
  await expect(createWorld({ env: { REVISION: 'main' } })).rejects.toThrow('REVISION must be the whole id of a commit');
});

test('a person signs in with their password or address, and nobody else does', async () => {
  const world = await createWorld();
  const password = 'correct horse battery';
  await world.addUser('alice', 'Alice Example', { password, address: 'alice@example.org' });
  for (const login of ['alice', 'Alice@Example.org']) {
    const answer = await world.request('POST', '/api/session', { body: { login, password } });
    expect(answer.status).toBe(200);
    const cookie = answer.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect((await world.api('GET', '/api/me', { headers: { cookie } })).body.user).toMatchObject({ handle: 'alice', name: 'Alice Example' });
  }
  expect((await world.api('POST', '/api/session', { body: { login: 'alice', password: 'wrong horse battery' } })).body.error.code).toBe('bad_credentials');
  expect((await world.api('GET', '/api/me')).status).toBe(401);
});

test('a workspace connects with its token until it gets another one', async () => {
  const world = await createWorld({ waits: { 'token-check': 50 } });
  await world.addUser('alice');
  const runner = await world.runner('alice');
  await world.newToken('alice');
  await runner.ended;
  await world.runner('alice');
  await world.admin('revoke-token', 'alice');
  expect((await world.api('GET', '/api/workspace/triggers', { token: 'alice' })).body.error.code).toBe('invalid_token');
});

test("the page has an address for everything that is no file, and only under the server's own name", async () => {
  const world = await createWorld();
  // Nothing is built for the tests.
  expect((await world.request('GET', '/alice')).status).toBe(503);
  const missing = await world.request('GET', '/assets/index-a1b2.js');
  expect([missing.status, missing.headers.get('x-content-type-options')]).toEqual([404, 'nosniff']);
  expect(missing.headers.get('content-security-policy')).toContain(`frame-src ${world.widgetOrigin};`);
  const manifest = await world.api('GET', '/manifest.webmanifest');
  expect(manifest.body).toMatchObject({ name: 'Tilee', start_url: '/', display: 'standalone' });
  const elsewhere = await world.request('GET', '/api/health', { headers: { host: 'elsewhere.example' } });
  expect(elsewhere.status).toBe(421);
});

test('a page that connects hears which build is served, and the document it came with names the same', async () => {
  const folder = await tempDir();
  await fs.writeFile(path.join(folder, 'index.html'), '<head><title>Tilee</title></head>');
  const world = await createWorld({ env: { SHELL_DIST_DIR: folder } });
  await world.addUser('alice');
  const page = await world.shell('alice');
  const { data } = await page.waitFor((event) => event.event === 'build');
  expect(await (await world.request('GET', '/alice')).text()).toContain(`<meta name="page-build" content="${(data as { id: string }).id}" />`);
});
