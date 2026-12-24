// What a board shows of its tiles that run at a connector: where each stands, and what is wrong with it.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { Connector, PASSWORD, PLUG, plugFiles, publish, runsPlug, SCRIPT, sendFiles } from '../support/connector-world.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
beforeEach(async () => {
  world = await createWorld();
  await world.addUser('alice', undefined, { password: PASSWORD });
});
afterEach(closeWorlds);

const plug = async () => (await world.api('GET', '/api/board', { as: 'alice' })).body.widgets.plug;

test('where a tile stands, from no connector to one that is there and has changed files', async () => {
  await publish(world, 'alice');
  expect((await plug()).runsAt).toEqual({ connector: 'home', connectorId: null, online: false, state: 'no_connector' });
  const connector = await Connector.of(world, 'alice');
  expect((await plug()).runsAt).toMatchObject({ connectorId: connector.id, online: false, state: 'no_files' });
  const { digest } = (await sendFiles(world, 'alice')).body;
  expect((await plug()).runsAt.state).toBe('waits');
  await connector.approve('alice', digest);
  expect((await plug()).runsAt.state).toBe('approved');
  await connector.connect();
  await sendFiles(world, 'alice', `${SCRIPT}// more\n`);
  expect((await plug()).runsAt).toMatchObject({ connectorId: connector.id, online: true, state: 'changed' });
});

test('why a tile is refused', async () => {
  await publish(world, 'alice', plugFiles({ ...PLUG, refresh: { ...PLUG.refresh, database: true } }));
  await Connector.of(world, 'alice');
  const { runsAt, manifest } = await plug();
  expect(runsAt).toMatchObject({ state: 'refused', reason: { message: expect.stringContaining('a connector has no database'), messageSaid: expect.objectContaining({ code: 'problem.runs_at_database' }) } });
  expect(manifest.runsAt.refusedFor).toEqual(['problem.runs_at_database']);
});

test('how the script did there', async () => {
  const { connector } = await runsPlug(world, 'alice');
  const report = { ok: false, lastRun: '2026-12-24T08:00:00.000Z', message: 'the plug did not answer' };
  expect((await connector.api('PUT', '/api/connector/refresh-status', { widgets: { plug: report } })).status).toBe(200);
  expect((await plug()).refresh).toMatchObject(report);
});
