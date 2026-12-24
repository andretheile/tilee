// Who hears of a change of the library (src/library-events.ts): every open page that it changed, and only
// those whose notices it may have changed that they ask for them again. The test looks at everybody's
// notices before and after each change: whoever has others now was told.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ADMIN_STREAM } from '../src/invitations.ts';
import { libraryChanged } from '../src/library-events.ts';
import { LIBRARY_CONSENT_VERSION, type HubEvent, type LibraryEntryFull, type NoticesResponse, type PreparedOffer } from '../src/shared/types.ts';
import { boardFiles, idFor, removeTempDirs } from './helpers.ts';
import { createWorld, type World } from './world.ts';

/**
 * Alice offers; bob has a tile taken from her entry, dora one from a gallery's idea, cleo tiles from a
 * starter, from another entry and of her own, finn no board yet; the hub does not hold eve's in memory.
 * The administrators hear on a bus of their own.
 */
const PEOPLE = ['alice', 'bob', 'cleo', 'dora', 'finn'];
let world: World;
const heard = new Map<string, string[]>();
const server = () => world.hub.context.server!;

beforeEach(async () => {
  world = await createWorld({ routineTickMs: 0 });
  heard.clear();
  for (const handle of [...PEOPLE, 'eve']) {
    world.addUser(handle);
    heard.set(handle, []);
    world.hub.context.bus.subscribe(idFor(handle), (event: HubEvent) => heard.get(handle)!.push(event.event));
  }
  heard.set('administrators', []);
  server().adminBus.subscribe(ADMIN_STREAM, (event) => heard.get('administrators')!.push(event.event));
  await server().snapshots.get(idFor('finn'), 'draft');
});
afterEach(async () => {
  await world.close();
});
afterAll(removeTempDirs);

const MANIFEST = { version: 1, title: 'Tally', size: { w: 3, h: 2 }, dataVersion: 1 };
const hash = 'e'.repeat(64);

async function board(handle: string, ...from: (Record<string, unknown> | undefined)[]): Promise<void> {
  const files = boardFiles(
    Object.fromEntries(from.flatMap((record, i) => [
      [`widgets/tile${i}/index.html`, '<!doctype html><p>a tile</p>'],
      [`widgets/tile${i}/widget.json`, JSON.stringify({ ...MANIFEST, ...(record ? { from: record } : {}) })],
    ])),
  );
  const res = await world.api('PUT', '/api/workspace/snapshot/draft', { token: handle, body: { commit: 'abc1234', files } });
  expect(res.status, res.text).toBe(200);
}

/** Alice's builder prepares a copy of her tile. */
async function prepare(title: string): Promise<void> {
  const files = [{ path: 'index.html', content: '<!doctype html><html><head><meta charset="utf-8"></head><body><p>–</p></body></html>\n' }, { path: 'widget.json', content: `${JSON.stringify({ ...MANIFEST, title }, null, 2)}\n` }, { path: 'example.json', content: '{ "count": 3 }\n' }];
  expect((await world.api('PUT', '/api/workspace/offers/todo', { token: 'alice', body: { commit: 'abc1234', files, problems: [], hash: 'a'.repeat(64) } })).status).toBe(200);
}

async function offer(): Promise<LibraryEntryFull> {
  const shown = await world.api<PreparedOffer>('GET', '/api/library/prepared/todo', { as: 'alice' });
  const made = await world.api<LibraryEntryFull>('POST', '/api/library', { as: 'alice', body: { widget: 'todo', consent: LIBRARY_CONSENT_VERSION, shown: shown.body.shown } });
  expect(made.status, made.text).toBe(201);
  return made.body;
}

const notices = async (as: string) => (await world.api<NoticesResponse>('GET', '/api/notices', { as })).body.notices.map((n) => n.key).sort();

/** Runs `change`; answers who was told to ask for their notices, and holds that it was everybody who has others now. */
async function told(change: () => unknown): Promise<string[]> {
  const before = new Map<string, string[]>();
  for (const handle of PEOPLE) before.set(handle, await notices(handle));
  for (const events of heard.values()) events.length = 0;
  await change();
  const asked: string[] = [];
  for (const [handle, events] of heard) {
    expect(events.filter((event) => event === 'library'), handle).toHaveLength(handle === 'administrators' ? 0 : 1);
    if (events.includes('notices')) asked.push(handle);
  }
  for (const handle of PEOPLE) if (JSON.stringify(await notices(handle)) !== JSON.stringify(before.get(handle))) expect(asked, `${handle} has other notices`).toContain(handle);
  return asked.sort();
}

describe('a change of the library', () => {
  it('has the notices asked for by who took a tile of the entry, by its owner and the administrators, and by whose board is not at hand', async () => {
    await board('alice');
    await prepare('Tally');
    expect(await notices('alice')).toContainEqual(expect.stringMatching(/^copy:todo:/));
    let entry = '';
    expect(await told(async () => (entry = (await offer()).id))).toEqual(['administrators', 'alice', 'eve']);
    expect((await notices('alice')).filter((key) => key.startsWith('copy:'))).toEqual([]);

    await board('bob', { entry, version: 1, by: 'Alice Example', hash });
    await board('cleo', undefined, { entry: 'st_todo', version: 1, by: 'Tilee', hash }, { entry: 'le_aaaaaaaaaaaa', version: 1, by: 'Somebody', hash }, { entry, version: 1, by: 'without its hash' });
    await board('dora', { entry: 'gi_product_plants', version: 1, by: 'Tilee', hash });
    await prepare('Tally 2');
    expect(await told(offer)).toEqual(['administrators', 'alice', 'bob', 'eve']);
    expect(await notices('bob')).toContainEqual(`update:tile0:${entry}:v2`);
    // Withdrawn, it is no news to bob any more.
    expect(await told(async () => expect((await world.api('DELETE', `/api/library/${entry}`, { as: 'alice' })).status).toBe(200))).toEqual(['administrators', 'alice', 'bob', 'eve']);
    expect((await notices('bob')).filter((key) => key.startsWith('update:tile0'))).toEqual([]);
  });

  it('of the galleries has them asked for by who took one of their ideas', async () => {
    await board('alice');
    await board('bob', { entry: 'le_aaaaaaaaaaaa', version: 1, by: 'Somebody', hash });
    await board('cleo', { entry: 'st_todo', version: 1, by: 'Tilee', hash });
    await board('dora', { entry: 'gi_product_plants', version: 1, by: 'Tilee', hash });
    expect(await told(() => libraryChanged(world.hub.context.bus, server(), 'ideas'))).toEqual(['dora', 'eve']);
  });
});
