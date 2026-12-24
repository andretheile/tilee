// What whoever runs the server can watch of it: its numbers, what happens on it, and its load.

import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { freePort, tempDir } from '../support/folders.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

afterEach(closeWorlds);

const TOKEN = { numbers: 'm'.repeat(40), events: 'e'.repeat(40) };

/** A server with a port for monitoring programs, and how one asks there. */
async function monitored() {
  const [folder, port] = [await tempDir(), await freePort()];
  const [numbers, events] = [path.join(folder, 'metrics-token'), path.join(folder, 'events-token')];
  await fs.writeFile(numbers, `${TOKEN.numbers}\n`);
  await fs.writeFile(events, `${TOKEN.events}\n`);
  const world = await createWorld({ env: { METRICS_PORT: String(port), METRICS_TOKEN_FILE: numbers, EVENTS_TOKEN_FILE: events } });
  const get = async (where: string, token: string | null, method = 'GET') => {
    const answer = await fetch(`http://127.0.0.1:${port}${where}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: answer.status, type: answer.headers.get('content-type'), text: await answer.text() };
  };
  return { world, get };
}

/** The events that are there after `last`, once there are `count` of them. */
async function eventsAfter(get: Awaited<ReturnType<typeof monitored>>['get'], last: string, count: number) {
  await expect.poll(async () => JSON.parse((await get(`/events?after=${last}`, TOKEN.events)).text).events.length, { timeout: 5000 }).toBe(count);
  return JSON.parse((await get(`/events?after=${last}`, TOKEN.events)).text);
}

test('the numbers and the events are at a port of their own, each for its own token', async () => {
  const { world, get } = await monitored();
  for (const where of ['/metrics', '/events', '/', '/api/health']) {
    for (const token of [null, 'x'.repeat(40), where === '/events' ? TOKEN.numbers : TOKEN.events]) expect(await get(where, token), where).toMatchObject({ status: 401, text: '' });
  }
  expect(await get('/metrics', TOKEN.numbers)).toMatchObject({ status: 200, type: 'text/plain; version=0.0.4; charset=utf-8' });
  expect(await get('/metrics', TOKEN.numbers, 'HEAD')).toMatchObject({ status: 200, text: '' });
  expect((await get('/metrics', TOKEN.numbers, 'POST')).status).toBe(405);
  expect((await get('/events', TOKEN.events, 'POST')).status).toBe(405);
  expect((await get('/api/health', TOKEN.numbers)).status).toBe(404);
  for (const where of ['/metrics', '/events']) {
    const answer = await world.request('GET', where, { headers: { authorization: `Bearer ${TOKEN.numbers}` } });
    expect(await answer.text()).not.toMatch(/tilee_|"events"/);
  }
});

test('the numbers say how much there is now and name nobody', async () => {
  const { world, get } = await monitored();
  await world.addUser('waldemar', 'Waldemar Example');
  await world.shell('waldemar');
  await world.api('GET', '/api/not-there-waldemar', { as: 'waldemar' });
  const { text } = await get('/metrics', TOKEN.numbers);
  expect(text).toContain('tilee_sse_streams_open{bus="board"} 1\n');
  expect(text).toMatch(/\ntilee_http_requests_total\{origin="shell",status_class="4xx"\} [1-9]/);
  expect(text).toMatch(/\ntilee_rate_limit_refusals_total\{origin="shell"\} 0\n/);
  expect(text).toMatch(/\ntilee_process_resident_memory_bytes \d{7,}\n/);
  expect(text).not.toMatch(/waldemar|example/i);
  // Every number is explained once, and all its values follow.
  const names = [...text.matchAll(/^# TYPE (\S+) (gauge|counter|histogram)$/gm)].map(([, name]) => name);
  expect(new Set(names).size).toBe(names.length);
  for (const line of text.trimEnd().split('\n')) expect(line).toMatch(/^(# (HELP|TYPE) tilee_\w+ .+|tilee_\w+(\{\w+="[\w+-]+"(,\w+="[\w+-]+")*\})? \d+(\.\d+)?)$/);
});

test('a program reads what happened from where it was, and only the server knows whose name is whose', async () => {
  const { world, get } = await monitored();
  expect(JSON.parse((await get('/events', TOKEN.events)).text)).toEqual({ events: [], next: '0', missed: false });
  await world.addUser('anna', 'Anna', { password: 'correct horse battery' });
  await world.api('POST', '/api/session', { body: { login: 'anna', password: 'correct horse battery' } });
  const { events, next } = await eventsAfter(get, '0', 1);
  expect(events).toEqual([{ id: next, at: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/), kind: 'signin.done', account: expect.stringMatching(/^acc_[\w-]{16}$/), how: 'password' }]);
  expect((await eventsAfter(get, next, 0)).next).toBe(next);
  for (const after of ['', 'last', '-1', '+1', '9'.repeat(19)]) expect((await get(`/events?after=${encodeURIComponent(after)}`, TOKEN.events)).status, after).toBe(400);

  const { account } = events[0];
  expect(await world.admin('event-account', 'anna')).toBe(account);
  expect(await world.admin('event-account', account)).toBe('anna');
  expect((await world.tryAdmin('event-account', 'acc_0000000000000000')).code).toBe(1);
});

async function load(world: World): Promise<{ code: number; text: string }> {
  const { code, out } = await world.tryAdmin('load');
  return { code, text: out.join('\n') };
}

test('the load of a hub that runs is there from the start, in words and without a name', async () => {
  const world = await createWorld();
  await world.addUser('waldemar');
  await expect.poll(async () => (await load(world)).code, { timeout: 5000 }).toBe(0);
  const { text } = await load(world);
  expect(text).toMatch(/^The hub's load, \d+ seconds ago:\n/);
  expect(text).not.toContain('waldemar');
  // A hub that stopped writes nothing.
  await world.pass(31_000);
  const old = await load(world);
  expect(old.code).toBe(1);
  expect(old.text).toMatch(/^The hub's last load is 3\d seconds old: /);
});
