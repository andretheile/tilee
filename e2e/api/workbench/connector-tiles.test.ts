// What runs at a connector: the tile's published widget.json names it, the workspace sent the tile's files,
// and the person said yes to exactly these files. Until all three hold the tile runs nowhere, and says why.

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Connector, PASSWORD, PLUG, plugFiles, publish, runsPlug, SCRIPT, sendFiles, triggers } from '../support/connector-world.ts';
import type { ConnectorsResponse, NoticesResponse, TileRunResponse } from '../support/types.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
beforeEach(async () => {
  world = await createWorld();
  for (const handle of ['alice', 'bob']) await world.addUser(handle, undefined, { password: PASSWORD });
});
afterEach(closeWorlds);

const shown = async () => (await world.api<ConnectorsResponse>('GET', '/api/connectors', { as: 'alice' })).body.connectors[0]!;
const state = async () => (await shown()).tiles[0]!.state;
const problems = async () => (await world.api('GET', '/api/check', { token: 'alice' })).body.problems as { level: string; file: string; message: string }[];
const look = (connector: Connector, as = 'alice') => world.api<TileRunResponse>('GET', `/api/connectors/${connector.id}/tiles/plug`, { as });
const refresh = async () => (await world.api('POST', '/api/workspace/refresh/plug', { token: 'alice' })).body.error?.code;

test('it runs nowhere, and says why, until there are a connector, its files and the yes', async () => {
  await publish(world, 'alice');
  const runner = await world.runner('alice');
  expect(await problems()).toContainEqual(expect.objectContaining({ level: 'error', file: 'widgets/plug/widget.json', message: expect.stringContaining('Settings') }));
  expect(await refresh()).toBe('connector_missing');

  const connector = await Connector.of(world, 'alice');
  expect(await state()).toBe('no_files');
  const { digest } = (await sendFiles(world, 'alice')).body;
  expect((await world.api('GET', '/api/workspace/tile-runs', { token: 'alice' })).body).toEqual({ tiles: { plug: digest } });
  expect(await state()).toBe('waits');
  expect(await problems()).toContainEqual(expect.objectContaining({ level: 'warning', file: 'widgets/plug/widget.json' }));
  expect(await refresh()).toBe('connector_waits');
  expect(await connector.tiles()).toEqual([]);

  expect((await connector.approve('alice', digest)).body).toEqual({ ok: true, state: 'approved' });
  expect(await state()).toBe('approved');
  expect(await connector.tiles()).toEqual([{ widget: 'plug', digest, reaches: { plug: '192.168.178.59' } }]);
  // It never ran in the workspace meanwhile.
  expect(triggers(runner, 'refresh')).toEqual([]);
});

describe('the yes', () => {
  test('is asked for with the files as they are, and the places they want to reach', async () => {
    await publish(world, 'alice');
    const { digest } = (await sendFiles(world, 'alice')).body;
    const connector = await Connector.of(world, 'alice');
    const { body } = await look(connector);
    expect(body).toMatchObject({
      ...{ widget: 'plug', title: 'Plug', state: 'waits', digest, commit: 'abc1234', approved: null },
      refresh: { command: './refresh.mjs', every: '5m', secrets: [] },
      reaches: PLUG.reaches,
    });
    expect(body.files.map(({ path, exec }) => [path, exec])).toEqual([['refresh.mjs', true], ['widget.json', false]]);
    expect(body.files[0]!.text).toBe(SCRIPT);
    expect((await look(connector, 'bob')).status).toBe(404);
  });

  test('is to what the sent files say, whatever else the published widget.json says', async () => {
    await publish(world, 'alice');
    const connector = await Connector.of(world, 'alice');
    const own = { ...PLUG, reaches: [{ name: 'router', label: 'The router' }], refresh: { command: './refresh.mjs', every: '1m', secrets: ['BANK_PASSWORD'] } };
    const { digest } = (await sendFiles(world, 'alice', SCRIPT, own)).body;
    expect((await look(connector)).body).toMatchObject({ digest, refresh: own.refresh, reaches: own.reaches });
    expect((await connector.approve('alice', digest, { plug: '192.168.1.2' })).body.error.code).toBe('invalid_reaches');
    expect((await connector.approve('alice', digest, { router: '192.168.1.1' })).status).toBe(200);
    expect(await connector.tiles()).toEqual([{ widget: 'plug', digest, reaches: { router: '192.168.1.1' } }]);
    // Files that do not run their script at this connector show none, and take no yes.
    const { runsAt: _, reaches: __, ...inWorkspace } = PLUG;
    for (const other of [{ ...PLUG, runsAt: 'cabin' }, inWorkspace, { ...PLUG, refresh: { ...PLUG.refresh, database: true } }]) {
      const { digest: another } = (await sendFiles(world, 'alice', SCRIPT, other)).body;
      expect((await look(connector)).body).toMatchObject({ digest: another, refresh: null, reaches: [] });
      const refused = await connector.approve('alice', another, {});
      expect([refused.status, refused.body.error.code]).toEqual([409, 'connector_refused']);
    }
  });

  test('is for the files of now, with one address at home for each place and for no other', async () => {
    await publish(world, 'alice');
    const { digest } = (await sendFiles(world, 'alice')).body;
    const connector = await Connector.of(world, 'alice');
    const refused = async (reaches: unknown, of = digest) => (await connector.approve('alice', of, reaches)).body.error;
    expect((await refused({ plug: '192.168.1.2' }, 'f'.repeat(64))).code).toBe('digest_changed');
    expect((await refused({})).code).toBe('invalid_reaches');
    expect((await refused({ plug: '192.168.1.2', lamp: '192.168.1.3' })).code).toBe('invalid_reaches');
    expect(await refused({ plug: '8.8.8.8' })).toMatchObject({ code: 'invalid_home_address', place: 'plug', message: expect.stringMatching(/^plug: an address of the home network/) });
    expect(await refused({ plug: ['192.168.1.2'] })).toMatchObject({ code: 'invalid_home_address', place: 'plug' });
    for (const outside of ['172.32.0.1', '192.168.0.0/15', '0.0.0.0/0', '127.0.0.1', '::1', '2001:db8::1', 'fc00::/6', 'plug.local', '', '192.168.1.300']) expect((await refused({ plug: outside })).code, outside).toBe('invalid_home_address');
    // Neither another person nor the connector itself says it.
    expect((await connector.approve('bob', digest)).status).toBe(404);
    expect([401, 403]).toContain((await connector.api('POST', `/api/connectors/${connector.id}/tiles/plug/approval`, { digest, reaches: { plug: '192.168.1.2' } })).status);
    expect(await connector.tiles()).toEqual([]);

    // Another address is another yes to the same files.
    for (const plug of ['192.168.178.59', '10.1.0.0/24', 'fd12:3456::/64']) {
      expect((await connector.approve('alice', digest, { plug })).status).toBe(200);
      expect(await connector.tiles()).toEqual([{ widget: 'plug', digest, reaches: { plug } }]);
      expect((await look(connector)).body.approved).toMatchObject({ digest, reaches: { plug } });
    }
  });

  test('is among what waits for the person, until they gave it, and again when the files are others', async () => {
    const waiting = async () => (await world.api<NoticesResponse>('GET', '/api/notices', { as: 'alice' })).body.notices.filter(({ kind }) => kind === 'tile-run');
    await publish(world, 'alice');
    const connector = await Connector.of(world, 'alice');
    expect(await waiting()).toEqual([]);
    const entry = (state: string) => ({ key: `tile-run:plug:${state}`, kind: 'tile-run', group: 'waiting', at: null, dismissable: false, tile: { widget: 'plug', title: 'Plug' }, connector: 'home', state });
    const { digest } = (await sendFiles(world, 'alice')).body;
    expect(await waiting()).toEqual([entry('waits')]);
    expect((await connector.approve('alice', digest)).status).toBe(200);
    expect(await waiting()).toEqual([]);
    await sendFiles(world, 'alice', `${SCRIPT}// Another one.\n`);
    expect(await waiting()).toEqual([entry('changed')]);
  });

  test('ends with the files it was for, and holds again when they come back', async () => {
    const { connector, digest } = await runsPlug(world, 'alice');
    const files = (of: string) => connector.api('GET', `/api/connector/tiles/plug/files?digest=${of}`);
    expect((await files(digest)).body.files).toContainEqual({ path: 'refresh.mjs', exec: true, content: Buffer.from(SCRIPT).toString('base64') });
    expect((await files('0'.repeat(64))).status).toBe(404);
    const stream = await connector.connect();
    // An agent changes the script: the connector hears of it, and has nothing to run.
    await sendFiles(world, 'alice', `${SCRIPT}// more\n`);
    expect(triggers(stream, 'tiles')).toHaveLength(1);
    expect(await connector.tiles()).toEqual([]);
    expect((await files(digest)).status).toBe(404);
    expect(await state()).toBe('changed');
    await sendFiles(world, 'alice');
    expect(triggers(stream, 'tiles')).toHaveLength(2);
    expect(await connector.tiles()).toEqual([expect.objectContaining({ digest })]);
  });
});

test('at most four tiles run at one connector, and the fifth says so', async () => {
  const more = ['a1', 'a2', 'a3', 'a4'];
  await publish(world, 'alice', plugFiles(PLUG, Object.fromEntries(more.map((title) => [title, { ...PLUG, title }]))));
  await Connector.of(world, 'alice');
  const { tiles } = await shown();
  expect(tiles.map((tile) => [tile.widget, tile.state])).toEqual([...more.map((name) => [name, 'no_files']), ['plug', 'refused']]);
  expect(tiles[4]!.reason).toEqual({ message: 'the connector "home" runs at most 4 tiles, so this one runs nowhere', messageSaid: expect.objectContaining({ code: 'problem.connector_too_many' }) });
  expect(tiles[0]!.reason).toBeUndefined();
  expect(await refresh()).toBe('connector_refused');
});

test('a tile with something that a connector does not run takes no yes', async () => {
  const withDatabase = { ...PLUG, refresh: { ...PLUG.refresh, database: true } };
  await publish(world, 'alice', plugFiles(withDatabase));
  const connector = await Connector.of(world, 'alice');
  const { digest } = (await sendFiles(world, 'alice', SCRIPT, withDatabase)).body;
  const refused = (await connector.approve('alice', digest)).body.error;
  expect(refused).toMatchObject({ code: 'connector_refused', message: expect.stringContaining('a connector has no database') });
  expect(await problems()).toContainEqual(expect.objectContaining({ level: 'error', file: 'widgets/plug/widget.json' }));
});

test('files are taken only of a tile that is published to run there, and never its page', async () => {
  const { runsAt: _, reaches: __, ...inWorkspace } = PLUG;
  await publish(world, 'alice', plugFiles(inWorkspace));
  expect((await sendFiles(world, 'alice')).body.error.code).toBe('not_marked');
  await publish(world, 'alice');
  const file = (path: string) => ({ path, exec: false, content: '' });
  const withPage = await world.api('PUT', '/api/workspace/tile-runs/plug', { token: 'alice', body: { commit: 'abc1234', files: [file('widget.json'), file('index.html')] } });
  expect(withPage.status).toBe(400);
});

test('it reads and writes the contents of the tiles it runs, and of no others', async () => {
  const { connector } = await runsPlug(world, 'alice');
  await publish(world, 'alice', plugFiles(PLUG, { notes: { version: 1, title: 'Notes' } }));
  const both = async (tile: string) => [await connector.api('PUT', `/api/data/${tile}`, { on: true }), await connector.api('GET', `/api/data/${tile}`)];
  const [written, read] = await both('plug');
  expect([written!.status, read!.status, read!.body.data]).toEqual([200, 200, { on: true }]);
  expect((await both('notes')).map((answer) => answer.status)).toEqual([403, 403]);
  // Without the yes it is no better than anybody else.
  expect((await world.api('DELETE', `/api/connectors/${connector.id}/tiles/plug/approval`, { as: 'alice' })).status).toBe(200);
  expect((await both('plug')).map((answer) => answer.status)).toEqual([403, 403]);
});

test('nothing runs there for an account whose board moved to the server', async () => {
  const { connector } = await runsPlug(world, 'alice');
  await world.workspace('alice', 'hub');
  expect(await connector.tiles()).toEqual([]);
  expect((await connector.api('PUT', '/api/data/plug', { on: true })).status).toBe(403);
});
