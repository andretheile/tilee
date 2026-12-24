// An app that says who it is by a document at an address of its own, as Claude and ChatGPT do.

import type { ServerResponse } from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import { AppMaker, request } from '../support/app-maker.ts';
import { galleryStandIn, type GalleryStandIn } from '../support/gallery-stand-in.ts';
import { APP_REDIRECT, createMcpWorld } from '../support/mcp-world.ts';
import { closeWorlds, idFor, type World } from '../support/world.ts';
import fs from 'node:fs';
import path from 'node:path';

const HOST = 'app.test';
let standIn: GalleryStandIn;
let world: World;
let maker: AppMaker;

beforeAll(async () => {
  standIn = await galleryStandIn([HOST]);
});
afterAll(() => standIn.close());
beforeEach(async () => {
  standIn.answers.clear();
  standIn.requests.length = 0;
  world = await createMcpWorld({ at: '2026-07-01T10:00:00Z', reach: standIn.reach });
  maker = new AppMaker(world);
  await world.addUsers('ann', 'bob');
});
afterEach(closeWorlds);

const at = (name = '/client.json') => `https://${HOST}:${standIn.port}${name}`;
const serve = (document: Record<string, unknown>, name = '/client.json') => standIn.answers.set(name, JSON.stringify({ client_id: at(name), redirect_uris: [APP_REDIRECT], ...document }));
const look = async (as: string, id = at()) => (await maker.look(as, request(id))).body;
const asked = () => standIn.requests.map((one) => one.path);

test('its document is read when somebody looks, and again after an hour', async () => {
  serve({ client_name: 'Claude\n(the app)', logo_uri: at('/logo.png') });
  expect(await look('ann')).toMatchObject({ ok: true, app: { name: 'Claude (the app)', confirmedHost: `${HOST}:${standIn.port}` } });
  expect(standIn.requests).toEqual([{ path: '/client.json', headers: expect.objectContaining({ 'user-agent': 'Tilee-client-metadata/1', accept: 'application/json' }) }]);
  expect(Object.keys(standIn.requests[0]!.headers)).not.toContain('cookie');
  await world.pass(59 * 60_000);
  expect((await look('bob')).ok).toBe(true);
  expect(asked()).toHaveLength(1);

  // What was read then no longer counts when it cannot be read now.
  await world.pass(60_000);
  standIn.answers.set('/client.json', (_, res) => res.writeHead(500).end());
  expect(await look('ann')).toMatchObject({ ok: false, problem: 'app_unreadable', back: null });
  serve({});
  expect((await look('ann')).app.name).toBe(`${HOST}:${standIn.port}`);
  expect(asked()).toHaveLength(3);
});

test('is no app when its document is none', async () => {
  const wrong: [string, Record<string, unknown> | string | ((res: ServerResponse) => void)][] = [
    ['names another address', { client_id: at('/other.json') }],
    ['is somewhere else', (res) => res.writeHead(302, { location: at('/other.json') }).end()],
    ['is too large', { pad: 'x'.repeat(17 * 1024) }],
    ['is no JSON', 'nope'],
    ['names no address to go back to', { redirect_uris: undefined }],
    ['names eleven of them', { redirect_uris: Array.from({ length: 11 }, (_, i) => `${APP_REDIRECT}${i}`) }],
    ['names one that is not https', { redirect_uris: ['http://claude.ai/cb'] }],
    ['wants a secret', { token_endpoint_auth_method: 'client_secret_basic' }],
    ['knows only a key', { token_endpoint_auth_methods_supported: ['private_key_jwt'], token_endpoint_auth_method: 'none' }],
  ];
  for (const [i, [what, answer]] of wrong.entries()) {
    const name = `/${i}.json`;
    if (typeof answer === 'function') standIn.answers.set(name, (_, res) => answer(res));
    else if (typeof answer === 'string') standIn.answers.set(name, answer);
    else serve(answer, name);
    expect(await look(i % 2 ? 'ann' : 'bob', at(name)), what).toMatchObject({ ok: false, problem: 'app_unreadable', back: null });
  }
  expect(asked()).toEqual(wrong.map((_, i) => `/${i}.json`));
});

test('is not looked for inside of the network of the server', async () => {
  const [address] = standIn.reach.names[HOST]!;
  const inside = await createMcpWorld({ reach: { ...standIn.reach, names: { [HOST]: ['10.0.0.7'] }, stands: { [`10.0.0.7:${standIn.port}`]: standIn.reach.stands[`${address}:${standIn.port}`]! } } });
  await inside.addUser('ann');
  serve({});
  const { body } = await new AppMaker(inside).look('ann', request(at()));
  expect(body).toMatchObject({ ok: false, problem: 'app_unreadable', message: expect.stringContaining('not at a public address') });
  expect(asked()).toEqual([]);
});

test("is not at the server's own names, where people publish what they like", async () => {
  fs.writeFileSync(path.join(world.dataDir, 'site-hosts.json'), JSON.stringify({ version: 1, hosts: [{ host: 'notes.example.org:8443', user: idFor('ann'), site: 'notes', since: '' }] }));
  for (const id of ['https://localhost/sites/ann/notes/client.json', 'https://localhost.:9999/client.json', 'https://notes.example.org/client.json', 'https://notes.example.org.:8443/client.json']) {
    expect(await look('ann', id), id).toMatchObject({ ok: false, problem: 'unknown_app', message: expect.stringContaining("this server's own host") });
  }
});

test('is read once for all who look, and one at a time for each of them', async () => {
  const held: (() => void)[] = [];
  const hold = (name: string) => standIn.answers.set(name, (_, res) => held.push(() => res.writeHead(200).end(JSON.stringify({ client_id: at(name), redirect_uris: [APP_REDIRECT] }))));
  hold('/slow.json');
  hold('/other.json');
  // Whoever looks first has it read, so ann is there before bob.
  const first = look('ann', at('/slow.json'));
  await expect.poll(() => held.length).toBe(1);
  const looks = [first, look('bob', at('/slow.json'))];
  expect(await look('ann', at('/other.json'))).toMatchObject({ ok: false, problem: 'app_unreadable', message: expect.stringContaining('another app of yours') });
  held[0]!();
  expect((await Promise.all(looks)).map(({ ok }) => ok)).toEqual([true, true]);
  expect(asked()).toEqual(['/slow.json']);
});
