// What becomes of a connector with its account: a new password, a suspension, and page accounts, which have none.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { Connector, PASSWORD, publish } from '../support/connector-world.ts';
import type { ConnectorsResponse } from '../support/types.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
beforeEach(async () => {
  world = await createWorld();
  await world.addUser('alice', undefined, { password: PASSWORD });
});
afterEach(closeWorlds);

const reaches = async (connector: Connector) => (await connector.api('GET', '/api/connector/tiles')).status;

test('a new password ends its token, and the connector waits for another one', async () => {
  const connector = await Connector.of(world, 'alice');
  const stream = await connector.connect();
  const code = /[\w-]+$/.exec(await world.admin('reset-password', 'alice'))![0];
  const changed = await world.api('POST', `/api/password-resets/${code}`, { body: { password: 'a new password for alice' } });
  expect(changed.status, changed.text).toBe(200);
  expect(await reaches(connector)).toBe(401);
  await stream.ended;
  await world.session('alice');
  const { connectors } = (await world.api<ConnectorsResponse>('GET', '/api/connectors', { as: 'alice' })).body;
  expect(connectors).toEqual([expect.objectContaining({ id: connector.id, hasToken: false })]);
});

test('its token holds not while its account is suspended', async () => {
  const connector = await Connector.of(world, 'alice');
  await world.admin('suspend', 'alice');
  expect(await reaches(connector)).toBe(401);
  await world.admin('unsuspend', 'alice');
  expect(await reaches(connector)).toBe(200);
});

test('a page account has none, and its tiles that name one say so', async () => {
  expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'club', name: 'Club Example' } })).status).toBe(201);
  const cookie = await world.session('alice');
  const asClub = (method: string, path: string, body?: unknown) => world.api(method, path, { headers: { cookie }, body });
  expect((await asClub('POST', '/api/session/act-as', { handle: 'club' })).status).toBe(200);
  const made = await asClub('POST', '/api/connectors', { name: 'home', password: PASSWORD });
  expect([made.status, made.body.error.code]).toEqual([403, 'connector_not_for_page_account']);

  await world.workspace('club', 'byo');
  await publish(world, 'club');
  const refused = await world.api('POST', '/api/workspace/refresh/plug', { token: 'club' });
  expect(refused.body.error).toMatchObject({ code: 'connector_refused', message: expect.stringContaining('a page account has no connectors') });
  const { problems } = (await world.api('GET', '/api/check', { token: 'club' })).body as { problems: { level: string; file: string; messageSaid?: { code: string } }[] };
  expect(problems.filter((problem) => problem.file === 'widgets/plug/widget.json').map((problem) => [problem.level, problem.messageSaid?.code])).toEqual([['error', 'problem.connector_page_account']]);
  const { widgets } = (await asClub('GET', '/api/board')).body;
  expect(widgets.plug.runsAt).toMatchObject({ connector: 'home', connectorId: null, online: false, state: 'refused', reason: { messageSaid: { code: 'problem.connector_page_account' } } });
});
