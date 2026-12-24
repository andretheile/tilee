// How many archives of tiles somebody takes along, and how long one may take: whoever is slow, or never answers, keeps
// nobody else from theirs.

import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, test } from 'vitest';
import { publish } from '../support/board.ts';
import { file, filesBody, Giver, large, takeAlong, tryAlong, unpacked } from '../support/export-world.ts';
import { refusal } from '../support/publish-world.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, createWorld, type World, type WorldOptions } from '../support/world.ts';

const HOUR = 60 * 60_000;
const MB = 1024 * 1024;

afterEach(closeWorlds);

/** People with a small board each. */
async function peopled(handles: string[], options: WorldOptions = {}): Promise<World> {
  const world = await createWorld(options);
  await world.addUsers(...handles);
  for (const handle of handles) await publish(world, handle);
  return world;
}

/** Takes what the server has of a board, whole. */
const whole = async (world: World, as: string) => expect((await unpacked(await takeAlong(world, as, 'hub'))).files.has('widgets/todo/index.html')).toBe(true);

/** Waits until the account's download is over, which makes room for the next one. */
const isOver = (world: World, as: string) => waitFor(async () => (await tryAlong(world, as, 'hub')).status !== 503, 5000);

test('a person has six an hour; those that nobody was asked for do not count', async () => {
  const world = await peopled(['alice', 'bob']);
  for (let i = 0; i < 7; i++) expect((await tryAlong(world, 'alice')).body.reason).toBe('offline');
  const alice = await Giver.of(world, 'alice');
  // Whatever comes of it, it counts: a file, a word, nothing that can be read.
  for (const body of [filesBody([file('board.json')]), '{"version":1,"error":"no"}\n', 'no']) await (await alice.answers(body)).res.arrayBuffer();
  for (let i = 0; i < 3; i++) await whole(world, 'alice');
  for (const from of ['hub', undefined] as const) {
    const seventh = await tryAlong(world, 'alice', from);
    expect(refusal(seventh)).toEqual([429, 'too_many_exports']);
    expect(Number(seventh.headers.get('retry-after'))).toBeGreaterThan(3000);
  }
  await whole(world, 'bob');
  await world.pass(HOUR + 1000);
  await whole(world, 'alice');
});

test('an account has one at a time, and one that waits for its workspace keeps nobody else', async () => {
  const world = await peopled(['alice', 'bob', 'carol']);
  const givers = [await Giver.of(world, 'alice'), await Giver.of(world, 'bob')] as const;
  const waits = [takeAlong(world, 'alice'), takeAlong(world, 'bob')];
  const ids = [await givers[0].asked(), await givers[1].asked()];
  const again = await tryAlong(world, 'alice', 'hub');
  expect([...refusal(again), again.headers.get('retry-after')]).toEqual([503, 'busy', '10']);
  await whole(world, 'carol');
  for (const [i, giver] of givers.entries()) {
    expect((await giver.gives(ids[i]!, filesBody([]))).status).toBe(200);
    await unpacked(await waits[i]!);
  }
  // The one that was refused did not count.
  for (let i = 0; i < 5; i++) await whole(world, 'alice');
  expect((await tryAlong(world, 'alice', 'hub')).status).toBe(429);
});

test('a workspace that never answers is not asked again and again', async () => {
  const world = await peopled(['mallory', 'carol'], { waits: { export: 100 } });
  await world.runner('mallory');
  for (let i = 0; i < 6; i++) expect(await tryAlong(world, 'mallory')).toMatchObject({ status: 409, body: { error: { code: 'workspace_unreachable' }, reason: 'timeout' } });
  expect((await tryAlong(world, 'mallory')).status).toBe(429);
  await whole(world, 'carol');
});

test('one that its reader breaks off makes room for the next', async () => {
  const world = await peopled(['alice']);
  await (await (await Giver.of(world, 'alice')).answers(large())).res.body!.cancel();
  await isOver(world, 'alice');
});

test('one that nobody reads is cut', async () => {
  const world = await peopled(['mallory', 'carol'], { waits: { 'export-grace': 300, 'export-look': 50 }, most: { 'export-least-rate': 40 * MB } });
  const { res } = await (await Giver.of(world, 'mallory')).answers(large());
  expect(res.status).toBe(200);
  expect((await tryAlong(world, 'mallory', 'hub')).status).toBe(503);
  await whole(world, 'carol');
  await isOver(world, 'mallory');
  await expect(res.arrayBuffer()).rejects.toThrow();
});

test('one that takes too long in all is cut, for which a large one has longer', async () => {
  const settings: WorldOptions = { waits: { 'export-send': 300 }, most: { 'export-least-rate': 1 } };
  const short = await peopled(['alice'], { ...settings, most: { ...settings.most, 'export-whole-rate': 1000 * MB } });
  const cut = (await (await Giver.of(short, 'alice')).answers(large())).res;
  await isOver(short, 'alice');
  await expect(cut.arrayBuffer()).rejects.toThrow();

  // 30 MB at 5 MB a second.
  const long = await peopled(['alice'], { ...settings, most: { ...settings.most, 'export-whole-rate': 5 * MB } });
  const { res } = await (await Giver.of(long, 'alice')).answers(large());
  await sleep(1500);
  expect((await unpacked(res)).files.size).toBe(7);
});

test('all that are on their way have a room together; one that does not fit in is not counted', async () => {
  // For one of 30 MB with the parts on its way, and for some small ones.
  const world = await peopled(['alice', 'bob', 'carol'], { most: { 'export-held-bytes': 50 * MB } });
  const { res } = await (await Giver.of(world, 'alice')).answers(large());
  const bob = await Giver.of(world, 'bob');
  for (let i = 0; i < 2; i++) {
    const refused = (await bob.answers(large())).res;
    expect([refused.status, refused.headers.get('retry-after')]).toEqual([503, '10']);
    expect(await refused.json()).toMatchObject({ error: { code: 'busy' } });
  }
  await whole(world, 'carol');
  expect((await unpacked(res)).files.size).toBe(7);
  expect((await unpacked((await bob.answers(large())).res)).files.size).toBe(7);
  for (let i = 0; i < 5; i++) await whole(world, 'bob');
  expect((await tryAlong(world, 'bob', 'hub')).status).toBe(429);
});
