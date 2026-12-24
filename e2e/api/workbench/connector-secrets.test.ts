// The secrets of the scripts that run at a connector: they go to it alone, encrypted for its key, and are
// kept nowhere else. Those of the workspace are in secrets.test.ts.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { PASSWORD, PLUG, plugFiles, publish, runsPlug, triggers } from '../support/connector-world.ts';
import { fakeEncrypted, runnerKey } from '../support/runner-key.ts';
import type { ConnectorsResponse } from '../support/types.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
beforeEach(async () => {
  world = await createWorld();
  await world.addUser('alice', undefined, { password: PASSWORD });
});
afterEach(closeWorlds);

test("a secret that such a script wants is the connector's, not the workspace's", async () => {
  await runsPlug(world, 'alice');
  await publish(world, 'alice', plugFiles({ ...PLUG, refresh: { ...PLUG.refresh, secrets: ['PLUG_KEY'] } }));
  const workspace = (await world.api('GET', '/api/workspace/secrets', { token: 'alice' })).body;
  expect(JSON.stringify(workspace.wanted)).not.toContain('PLUG_KEY');
  expect(workspace.connectors).toEqual([expect.objectContaining({ name: 'home', wanted: [expect.objectContaining({ name: 'PLUG_KEY' })] })]);
  const { connectors } = (await world.api<ConnectorsResponse>('GET', '/api/connectors', { as: 'alice' })).body;
  expect(connectors[0]!.wanted).toEqual([expect.objectContaining({ name: 'PLUG_KEY' })]);
});

test('it is typed only while the connector is there, which gets it as the page encrypted it', async () => {
  const { connector } = await runsPlug(world, 'alice');
  const value = fakeEncrypted(40);
  const put = () => world.api('PUT', `/api/connectors/${connector.id}/secrets/PLUG_KEY`, { as: 'alice', body: value });
  expect((await put()).body.error.code).toBe('connector_offline');
  const stream = await connector.connect();
  const key = runnerKey().publicJwk;
  expect((await connector.api('PUT', '/api/connector/secrets', { secrets: [], publicKey: key })).status).toBe(200);
  const { connectors } = (await world.api<ConnectorsResponse>('GET', '/api/connectors', { as: 'alice' })).body;
  expect(connectors[0]!.publicKey).toEqual(key);
  expect((await put()).status).toBe(202);
  expect(triggers(stream, 'secret-set')).toEqual([expect.objectContaining({ name: 'PLUG_KEY', ...value })]);
});
