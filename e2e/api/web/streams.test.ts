// The streams on which the server tells a page and a workspace what is new: how many a person may hold open,
// and how they end when the server does.

import { afterEach, expect, it } from 'vitest';
import { readEvents } from '../support/wire.ts';
import { closeWorlds, createWorld, type RequestInit, type World } from '../support/world.ts';

afterEach(closeWorlds);

it("a person holds at most twelve of their board's open, in all their browsers: one more ends the oldest", async () => {
  const world = await createWorld();
  await world.addUsers('alice', 'bob');
  await world.api('PUT', '/api/me/page', { as: 'alice', body: { published: true } });
  const browsers = [world.cookieOf('alice'), await world.session('alice')];
  const opens = (browser: number) => world.events('/api/events', { headers: { cookie: browsers[browser]! } });
  let ended: number[] = [];
  const streams = [];
  const watched = async (name: number, stream: Awaited<ReturnType<typeof opens>>) => (void stream.ended.then(() => ended.push(name)), stream);
  const bobs = await watched(100, await world.shell('bob'));
  for (let i = 0; i < 12; i++) streams.push(await watched(i, await opens(i % 2)));
  await world.caughtUp();
  expect(ended).toEqual([]);
  // Whoever is sent away comes back in a minute, so that two that want the same place do not take it from each other.
  streams.push(await watched(12, await opens(0)));
  await streams[0]!.ended;
  expect([ended, streams[0]!.comesBackAfter.at(-1)]).toEqual([[0], 60_000]);
  // One that closed by itself has made room.
  streams[5]!.close();
  await streams[5]!.ended;
  await world.settled();
  ended = [];
  await watched(13, await opens(1));
  await world.caughtUp();
  expect(ended).toEqual([]);
  bobs.close();
});

/** An open stream that is not the world's: the world would close its own before the server ends. */
const holds = async (world: World, path: string, init: RequestInit) => readEvents(await world.request('GET', path, init), new AbortController());

it('when the server ends, each ends whole, and says when to come back', async () => {
  const world = await createWorld();
  await world.addUsers('alice');
  const [page, runner] = [await holds(world, '/api/events', { as: 'alice' }), await holds(world, '/api/workspace/triggers', { token: 'alice' })];
  await world.restart();
  await Promise.all([page.ended, runner.ended]);
  expect(page.comesBackAfter).toEqual([2000, 2000]);
  // The next server is there for them.
  expect(await world.online('alice')).toBe(false);
  await world.runner('alice');
  expect(await world.online('alice')).toBe(true);
});

it('where many are open they come back apart, the later the more of them there are', async () => {
  const world = await createWorld();
  const people = Array.from({ length: 20 }, (_, i) => `person${i}`);
  await world.addUsers(...people);
  // 240 pages, each with a time of its own from two seconds to 25 ms for each of them.
  const pages = [];
  for (let round = 0; round < 12; round++) pages.push(...(await Promise.all(people.map((as) => holds(world, '/api/events', { as })))));
  await world.restart();
  await Promise.all(pages.map((page) => page.ended));
  expect(pages.every((page) => page.comesBackAfter.length === 2)).toBe(true);
  const last = pages.map((page) => page.comesBackAfter[1]!).sort((a, b) => a - b);
  expect([last[0]! >= 2000, last.at(-1)! <= 6000]).toEqual([true, true]);
  // All of them in the first or in the last half of the time: once in 2^239.
  expect([last[0]! < 4000, last.at(-1)! > 4000]).toEqual([true, true]);
});
