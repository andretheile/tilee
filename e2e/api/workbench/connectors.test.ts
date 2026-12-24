// A connector: a small box at the person's home that runs the refresh scripts of some tiles. How it is made
// and what its token may reach. What runs there is in connector-tiles.test.ts.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { Connector, PASSWORD, PLUG, plugFiles, publish } from '../support/connector-world.ts';
import type { ConnectorsResponse } from '../support/types.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
beforeEach(async () => {
  world = await createWorld();
  for (const handle of ['alice', 'bob']) await world.addUser(handle, undefined, { password: PASSWORD });
});
afterEach(closeWorlds);

const make = (body: object, as = 'alice') => world.api('POST', '/api/connectors', { as, body });
const list = async (as = 'alice') => (await world.api<ConnectorsResponse>('GET', '/api/connectors', { as })).body;

test('it is made with the password, its token is shown once, and an account has at most one', async () => {
  expect((await make({ name: 'home' })).status).toBe(400);
  expect((await make({ name: 'home', password: 'wrong' })).status).toBe(401);
  expect((await make({ name: 'Home!', password: PASSWORD })).body.error.code).toBe('invalid_name');
  const made = await make({ name: 'home', password: PASSWORD });
  expect([made.status, made.body.name, made.body.hubUrl]).toEqual([201, 'home', world.origin]);
  expect(made.body.token).toMatch(/^bc_/);
  const second = await make({ name: 'cabin', password: PASSWORD });
  expect([second.status, second.body.error.code]).toEqual([409, 'connector_limit']);

  const listed = await list();
  expect(listed).toMatchObject({ max: 1, maxTiles: 4, unavailable: null });
  expect(listed.connectors).toEqual([expect.objectContaining({ id: made.body.id, name: 'home', hasToken: true, firstUsedAt: null, online: false, tiles: [], secrets: [], publicKey: null })]);
  expect(JSON.stringify(listed)).not.toContain(made.body.token);
  expect((await list('bob')).connectors).toEqual([]);
});

test('a new token ends the one before at once, and removing the connector ends it too', async () => {
  const connector = await Connector.of(world, 'alice');
  const reaches = async () => (await connector.api('GET', '/api/connector/tiles')).status;
  const newToken = (as: string) => world.api('POST', `/api/connectors/${connector.id}/token`, { as, body: { password: PASSWORD } });
  const stream = await connector.connect();
  expect(await reaches()).toBe(200);
  expect((await newToken('bob')).status).toBe(404);
  const renewed = await newToken('alice');
  expect(renewed.status).toBe(201);
  expect(await reaches()).toBe(401);
  await stream.ended;
  connector.token = renewed.body.token;
  expect(await reaches()).toBe(200);
  expect((await world.api('DELETE', `/api/connectors/${connector.id}`, { as: 'alice', body: { password: PASSWORD } })).status).toBe(200);
  expect(await reaches()).toBe(401);
  expect((await list()).connectors).toEqual([]);
});

test('an account whose board lives on the server has none', async () => {
  await world.workspace('bob', 'hub');
  const refused = await make({ name: 'home', password: PASSWORD }, 'bob');
  expect([refused.status, refused.body.error.code]).toEqual([409, 'hub_board']);
  expect((await list('bob')).unavailable).toBe('hub_board');
});

test('its token reaches its own routes and no others, and nobody else reaches those', async () => {
  await publish(world, 'alice');
  const connector = await Connector.of(world, 'alice');
  for (const [method, path] of [
    ['GET', '/api/board'],
    ['GET', '/api/connectors'],
    ['GET', '/api/workspace/tile-runs'],
    ['PUT', '/api/workspace/snapshot/draft'],
    ['POST', '/api/workspace/refresh/plug'],
    ['GET', '/api/me'],
    ['GET', '/api/secrets'],
    ['GET', '/api/events'],
  ] as const) {
    const { status } = await connector.api(method, path, method === 'GET' ? undefined : {});
    expect([401, 403], `${method} ${path}`).toContain(status);
  }
  expect((await world.api('GET', '/api/connector/tiles', { token: 'alice' })).status).toBe(403);
  expect([401, 403]).toContain((await world.api('GET', '/api/connector/tiles', { as: 'alice' })).status);
  expect((await world.api('GET', '/api/connector/tiles')).status).toBe(401);
});

test('its first use is told to the pages once, and shown from then on', async () => {
  const connector = await Connector.of(world, 'alice');
  const page = await world.shell('alice');
  const told = () => page.events.filter((event) => event.event === 'connectors').length;
  await connector.tiles();
  const once = told();
  expect((await list()).connectors[0]!.firstUsedAt).not.toBeNull();
  await connector.tiles();
  expect(told()).toBe(once);
});

test('a page shows whether it is connected', async () => {
  const connector = await Connector.of(world, 'alice');
  const page = await world.shell('alice');
  const stream = await connector.connect();
  await page.waitFor((event) => event.event === 'connectors');
  expect((await list()).connectors[0]).toMatchObject({ online: true });
  stream.close();
  await expect.poll(async () => (await list()).connectors[0]!.online).toBe(false);
});

test("its tiles are named in the account's language", async () => {
  await publish(world, 'alice', plugFiles({ ...PLUG, de: { title: 'Steckdose' } }));
  await Connector.of(world, 'alice');
  expect((await list()).connectors[0]!.tiles).toEqual([expect.objectContaining({ widget: 'plug', title: 'Plug' })]);
  world.db.exec("UPDATE users SET language = 'de'");
  expect((await list()).connectors[0]!.tiles).toEqual([expect.objectContaining({ widget: 'plug', title: 'Steckdose' })]);
});
