// The library: who hears of a change of it. Every open page asks for the library again, and those people ask
// for their notices again whose notices are others now: who offered, and who has a tile of the entry.

import { afterEach, beforeEach, expect, it } from 'vitest';
import { publish } from '../support/board.ts';
import { placed } from '../support/from-others.ts';
import { counts, Library, tally } from '../support/library.ts';
import type { EventStream } from '../support/wire.ts';
import { createWorld, type World } from '../support/world.ts';

const PEOPLE = ['alice', 'bob', 'cleo', 'dora', 'finn'];
let world: World;
let library: Library;
const pages = new Map<string, EventStream>();
beforeEach(async () => {
  world = await createWorld();
  await world.addUsers(...PEOPLE);
  library = new Library(world);
  for (const handle of PEOPLE) pages.set(handle, await world.shell(handle));
});
afterEach(() => world.close());

const has = (handle: string, ...from: (Record<string, unknown> | null)[]) =>
  publish(world, handle, Object.assign({ 'board.json': '{"version":1}' }, ...from.map((record, i) => placed(`tile${i}`, tally({}, record ? { from: record } : {})))));
const notices = async (as: string) => (await world.api('GET', '/api/notices', { as })).body.notices.map(({ key }: { key: string }) => key).sort() as string[];

/** Who is told to ask for their notices when this happens. Everybody hears of the library, once. */
async function told(change: () => Promise<unknown>): Promise<string[]> {
  const before = new Map<string, { events: number; notices: string }>();
  for (const [handle, { events }] of pages) before.set(handle, { notices: JSON.stringify(await notices(handle)), events: events.length });
  await world.settled();
  for (const [handle, { events }] of pages) before.get(handle)!.events = events.length;
  await change();
  await world.settled();
  const asked: string[] = [];
  for (const [handle, { events }] of pages) {
    const heard = events.slice(before.get(handle)!.events).map(({ event }) => event);
    expect(heard.filter((event) => event === 'library'), handle).toHaveLength(1);
    if (heard.includes('notices')) asked.push(handle);
  }
  for (const handle of PEOPLE) if (JSON.stringify(await notices(handle)) !== before.get(handle)!.notices) expect(asked, `${handle} has other notices`).toContain(handle);
  return asked;
}

it('those who offered it or took it are told of their notices, and nobody else', async () => {
  const hash = 'e'.repeat(64);
  await has('alice', null);
  await library.upload('alice', 'tile0');
  expect(await notices('alice')).toContainEqual(expect.stringMatching(/^copy:tile0:/));
  const offers = async () => {
    const { shown } = await library.prepared('alice', 'tile0');
    const made = await library.tryOffer('alice', 'tile0', shown);
    expect(made.status, made.text).toBe(201);
    return made.body.id as string;
  };
  let entry = '';
  expect(await told(async () => (entry = await offers()))).toEqual(['alice']);
  expect((await notices('alice')).filter((key) => key.startsWith('copy:'))).toEqual([]);

  await has('bob', { entry, version: 1, by: 'Alice Example', hash });
  // Tiles of her own, of a starter and of another entry, and one that says it is of this entry and has no hash.
  await has('cleo', null, { entry: 'st_todo', version: 1, by: 'Tilee', hash }, { entry: 'le_aaaaaaaaaaaa', version: 1, by: 'Somebody', hash }, { entry, version: 1, by: 'without its hash' });
  await has('dora', { entry: 'gi_product_plants', version: 1, by: 'Tilee', hash });
  await has('finn');
  await library.upload('alice', 'tile0', tally(counts(4)));
  expect(await told(offers)).toEqual(['alice', 'bob']);
  expect(await notices('bob')).toContainEqual(`update:tile0:${entry}:v2`);
  expect(await told(() => library.withdraw('alice', entry))).toEqual(['alice', 'bob']);
  expect((await notices('bob')).filter((key) => key.startsWith('update:tile0'))).toEqual([]);
});
