// How much sources may publish, and how much of it the server takes in at a time: they are programs that nobody here
// knows, which may send as slowly, as often and as much as they like.

import { afterEach, describe, expect, test } from 'vitest';
import { boardFiles, publish } from '../support/board.ts';
import { announced, begun, Publisher, publishedBy, refusal, siteBody, Taker, tileBody, waiting } from '../support/publish-world.ts';
import { waitFor } from '../support/wait.ts';
import { heldBody } from '../support/wire.ts';
import { closeWorlds, createWorld, DAY_MS, type Answer, type World, type WorldOptions } from '../support/world.ts';

const MB = 1024 * 1024;
const HOUR = 60 * 60_000;

afterEach(closeWorlds);

async function peopled(options: WorldOptions, ...handles: string[]): Promise<World> {
  const world = await createWorld(options);
  await world.addUsers(...handles);
  return world;
}
const retryAfter = ({ headers }: Answer<any>) => Number(headers.get('retry-after'));

describe('so often', () => {
  test('a source publishes 30 tiles an hour, and what they hold, whatever becomes of it', async () => {
    const world = await peopled({}, 'alice');
    await Taker.of(world, 'alice');
    const repo = await Publisher.of(world, 'alice', { widgets: ['notes'] });
    await publish(world, 'alice');
    for (let i = 0; i < 30; i++) expect((await repo.tile('notes')).status).toBe(409);
    // Not even its body is read.
    const refused = await repo.tile('notes', 'no JSON');
    expect(refusal(refused)).toEqual([429, 'too_many_publishes']);
    expect(retryAfter(refused)).toBeGreaterThan(3000);
    expect(refusal(await repo.holds('notes', '{}'))).toEqual([429, 'too_many_publishes']);
    await world.pass(HOUR + 60_000);
    expect((await repo.tile('notes')).status).toBe(409);
  });

  test('and all of an account 200 a day, those that were ended too', async () => {
    const world = await peopled({}, 'alice');
    await Taker.of(world, 'alice');
    await publish(world, 'alice');
    const sources = await Promise.all(Array.from({ length: 7 }, (_, i) => Publisher.of(world, 'alice', { name: `repo-${i}`, widgets: ['notes'], sites: ['simulator'] })));
    // One client asks so often in a minute, too.
    const publishes = (i: number) => sources[Math.floor(i / 30)]!.tile('notes', '{}', { from: `198.51.100.${Math.floor(i / 100)}` });
    for (let i = 0; i < 200; i++) expect((await publishes(i)).status, `${i}`).toBe(409);
    expect((await world.api('DELETE', `/api/sources/${sources[0]!.source.id}`, { as: 'alice' })).status).toBe(200);
    expect(refusal(await publishes(200))).toEqual([429, 'too_many_publishes']);
    // Sites are counted by themselves.
    expect(refusal(await sources[6]!.site('simulator', 'x'))).toEqual([400, 'invalid_body']);
    await world.pass(DAY_MS);
    expect((await publishes(200)).status).toBe(409);
  });

  test('a source publishes 6 sites an hour, and all of an account 30 a day', async () => {
    const world = await peopled({}, 'alice');
    await Taker.of(world, 'alice');
    const sources = await Promise.all(Array.from({ length: 6 }, (_, i) => Publisher.of(world, 'alice', { name: `repo-${i}` })));
    for (let i = 0; i < 30; i++) expect((await sources[Math.floor(i / 6)]!.site('simulator', 'x')).status, `${i}`).toBe(400);
    for (const source of [sources[0]!, sources[5]!]) expect(refusal(await source.site('simulator', 'x'))).toEqual([429, 'too_many_publishes']);
    await world.pass(HOUR + 60_000);
    expect(refusal(await sources[0]!.site('simulator', 'x'))).toEqual([429, 'too_many_publishes']);
  });
});

describe('so much', () => {
  test('goes into an account in a day, of tiles and of sites, whether it was taken or not', async () => {
    const world = await peopled({ env: { PUBLISH_MB_PER_DAY: '1' } }, 'alice');
    const [alice, repo] = [await Taker.of(world, 'alice'), await Publisher.of(world, 'alice')];
    const big = siteBody({ 'index.html': '<p>x</p>', 'a.js': new Uint8Array(400 * 1024).fill(0x41) });
    const site = (body: Uint8Array = big) => repo.site('simulator', body as Uint8Array<ArrayBuffer>);
    const taken = site();
    await alice.takesSite();
    expect((await taken).status).toBe(200);
    // One whose sender went away counts as far as it came.
    const held = heldBody(big, 300 * 1024);
    const cut = repo.site('simulator', held.body).catch(() => null);
    await begun(world, 2);
    await waitFor(() => waiting(world).length === 1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    held.cut();
    await cut;
    await waitFor(() => waiting(world).length === 0);
    const tile = await repo.tile('budget', tileBody({ page: `<!doctype html><p>${'a b '.repeat(100 * 1024)}</p>` }));
    expect(refusal(tile)).toEqual([429, 'day_full']);
    expect(alice.told).toHaveLength(1);
    // What a tile holds is no part of it: that goes into the account's storage.
    await publish(world, 'alice', boardFiles(publishedBy('budget-repo')));
    expect((await repo.holds('budget', '{"n":1}')).status).toBe(204);
    expect(waiting(world)).toEqual([]);
    await world.pass(DAY_MS);
    const next = site();
    await alice.takesSite();
    expect((await next).status).toBe(200);
  });

  test('and once it is full, nothing is read before it opens again', async () => {
    const world = await peopled({ env: { PUBLISH_MB_PER_DAY: '1' } }, 'alice');
    const [alice, repo] = [await Taker.of(world, 'alice'), await Publisher.of(world, 'alice')];
    const large = tileBody({ page: `<!doctype html><p>${'a b '.repeat(150 * 1024)}</p>` });
    const taken = repo.tile('budget', large);
    await alice.takesTile();
    expect((await taken).status).toBe(200);
    for (const again of [await repo.tile('budget', large), await repo.site('simulator', siteBody({ 'index.html': '<p>x</p>' }) as Uint8Array<ArrayBuffer>)]) expect(refusal(again)).toEqual([429, 'day_full']);
    const refused = await repo.tile('budget', large);
    expect([...refusal(refused), retryAfter(refused) > 60 * 60]).toEqual([429, 'day_full', true]);
    expect(alice.told).toHaveLength(1);
  });
});

describe('so much at a time', () => {
  test('arrives of an account: a third is refused before it is read, and another account is not held up', async () => {
    const world = await peopled({}, 'alice', 'bob');
    const [alice, bob] = [await Publisher.of(world, 'alice', { widgets: ['budget', 'other'] }), await Publisher.of(world, 'bob')];
    const [, bobs] = [await Taker.of(world, 'alice'), await Taker.of(world, 'bob')];
    const [first, second, third] = [heldBody(tileBody()), heldBody(siteBody()), heldBody(tileBody())];
    const on = [alice.tile('budget', first.body, announced(1000)), alice.site('simulator', second.body, announced(1000))];
    await begun(world, 2);
    const refused = await alice.tile('other', third.body, announced(1000));
    expect([...refusal(refused), retryAfter(refused)]).toEqual([503, 'busy', 10]);
    const published = bob.tile();
    await bobs.takesTile();
    expect((await published).status).toBe(200);
    for (const held of [first, second, third]) held.cut();
    await Promise.allSettled(on);
  });

  test('arrives of all, as much as each says that it is', async () => {
    const world = await peopled({ env: { PUBLISH_ARRIVING_MB: '12' } }, 'alice', 'bob');
    const [alice, bob] = [await Publisher.of(world, 'alice'), await Publisher.of(world, 'bob')];
    const [, bobs] = [await Taker.of(world, 'alice'), await Taker.of(world, 'bob')];
    const held = heldBody(siteBody());
    const first = alice.site('simulator', held.body, announced(10 * MB)).catch(() => null);
    await begun(world, 1);
    const large = siteBody({ 'index.html': '<p>x</p>', ...Object.fromEntries(['a.js', 'b.js', 'c.js'].map((name) => [name, new Uint8Array(MB)])) }) as Uint8Array<ArrayBuffer>;
    expect(refusal(await bob.site('simulator', large))).toEqual([503, 'busy']);
    held.cut();
    await first;
    // There is room again.
    const published = waitFor(async () => {
      const answer = await bob.site('simulator', large);
      return refusal(answer)[1] !== 'busy' && answer;
    });
    await bobs.takesSite();
    expect((await published).status).toBe(200);
  });

  test('and one that does not say it counts as the largest that there may be', async () => {
    const world = await peopled({ env: { PUBLISH_ARRIVING_MB: '10' } }, 'alice', 'bob');
    const [alice, bob] = [await Publisher.of(world, 'alice'), await Publisher.of(world, 'bob')];
    const [, bobs] = [await Taker.of(world, 'alice'), await Taker.of(world, 'bob')];
    const [held, other] = [heldBody(tileBody()), heldBody(tileBody())];
    const first = alice.tile('budget', held.body).catch(() => null);
    await begun(world, 1);
    expect(refusal(await bob.tile('budget', other.body))).toEqual([503, 'busy']);
    const published = bob.tile();
    await bobs.takesTile();
    expect((await published).status).toBe(200);
    held.cut();
    await first;
  });

  test('is an account\'s, that there is room for others: a quarter of all, and always one of the largest', async () => {
    const world = await peopled({}, 'alice', 'bob');
    const [alice, bob] = [await Publisher.of(world, 'alice', { sites: ['simulator', 'other'] }), await Publisher.of(world, 'bob')];
    const [, bobs] = [await Taker.of(world, 'alice'), await Taker.of(world, 'bob')];
    const [first, second, third] = [heldBody(siteBody()), heldBody(siteBody()), heldBody(tileBody())];
    const largest = alice.site('simulator', first.body, announced(16 * MB + 256 * 1024 + 1)).catch(() => null);
    await begun(world, 1);
    expect(refusal(await alice.site('other', second.body, announced(16 * MB)))).toEqual([503, 'busy']);
    expect(refusal(await alice.tile('budget', third.body, announced(1000)))).toEqual([503, 'busy']);
    const published = bob.tile();
    await bobs.takesTile();
    expect((await published).status).toBe(200);
    first.cut();
    await largest;
  });

  test('is more where there is more room', async () => {
    const world = await peopled({ env: { PUBLISH_ARRIVING_MB: '80' } }, 'alice');
    const repo = await Publisher.of(world, 'alice');
    await Taker.of(world, 'alice');
    const [site, five, three] = [heldBody(siteBody()), heldBody(tileBody()), heldBody(tileBody())];
    const first = repo.site('simulator', site.body, announced(16 * MB)).catch(() => null);
    await begun(world, 1);
    expect(refusal(await repo.tile('budget', five.body, announced(5 * MB)))).toEqual([503, 'busy']);
    const second = repo.tile('budget', three.body, announced(3 * MB)).catch(() => null);
    await begun(world, 2);
    for (const held of [site, three]) held.cut();
    await Promise.all([first, second]);
  });
});

test('what does not come in its time is dropped, and its name is free again', async () => {
  const world = await peopled({ waits: { 'publish-widget-body': 300, 'publish-data-body': 300, 'publish-site-body': 300 } }, 'alice');
  const [alice, repo] = [await Taker.of(world, 'alice'), await Publisher.of(world, 'alice')];
  const line = siteBody().indexOf('\n');
  const [site, tile, data] = [heldBody(siteBody(), line + 3), heldBody(tileBody()), heldBody('{"a longer body than that":"of which only this much comes"}')];
  const slow = await Promise.all([repo.site('simulator', site.body, announced(1000)), repo.tile('budget', tile.body, announced(1000))]);
  expect(slow.map(refusal)).toEqual([[408, 'too_slow'], [408, 'too_slow']]);
  await waitFor(() => waiting(world).length === 0);
  const published = repo.tile();
  await alice.takesTile();
  expect((await published).status).toBe(200);
  expect(refusal(await repo.holds('budget', data.body, announced(1000)))).toEqual([408, 'too_slow']);
});
