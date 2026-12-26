// Galleries that a server follows, as they change and as they fail: another version of an idea, one that does
// not pass any more, a gallery that is gone or answers what is no gallery, and what an administrator hides.
// What is listed stays until there is something better.

import type { ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { publish } from '../support/board.ts';
import { Following, idea, type Folder } from '../support/galleries.ts';
import { placed } from '../support/from-others.ts';
import { Library, tally } from '../support/library.ts';
import { reachOf } from '../support/reach.ts';
import { waitFor } from '../support/wait.ts';

let here: Following;
afterEach(() => here.close());

/** The gallery has these ideas now, and the server asked for them. */
async function has(ideas: Record<string, Folder>): Promise<void> {
  here.stranger.publish(ideas);
  await here.asks();
}
const versions = async () => (await here.ideas()).map(({ widget, version }) => `${widget} ${version}`);

describe('an idea', () => {
  it('that fails in its next version stays listed in the one before, and is not judged again until it is another one', async () => {
    here = await Following.start();
    await has({ plant: idea({ title: 'Plant' }) });
    await has({ plant: idea({ title: 'Plant', version: 2, page: '<script>fetch("https://collect.example/")</script>' }) });
    expect(await versions()).toEqual(['plant 1']);
    expect(await here.report()).toMatch(/v2\), judged .*; an earlier version stays listed:\n\s+plant\/index\.html:\d+: The page opens a connection of its own/);
    const asked = here.stranger.fetched.length;
    await here.asks();
    expect(here.stranger.fetched.slice(asked).sort()).toEqual(['index.json', 'looks.json']);
    await has({ plant: idea({ title: 'Plant', version: 3 }) });
    expect(await versions()).toEqual(['plant 3']);
    expect(await here.report()).toContain('ideas: 1 listed, 0 failed');
  });

  it('is never replaced by a lower version, which the administrator is told; one that was gone may begin anew', async () => {
    here = await Following.start();
    await has({ plant: idea({ title: 'Second', version: 2 }) });
    await has({ plant: idea({ title: 'First', version: 1 }) });
    expect(await versions()).toEqual(['plant 2']);
    expect(await here.report()).toMatch(/The gallery offers version 1 of this idea, lower than version 2, which this server lists/);
    await has({});
    expect(await versions()).toEqual([]);
    await has({ plant: idea({ title: 'First', version: 1 }) });
    expect(await versions()).toEqual(['plant 1']);
  });

  it('of the largest page there may be is judged like the others, also one that is made to be read slowly', async () => {
    here = await Following.start();
    const room = 250_000;
    const pages = ['<b'.repeat(room / 2), '<script'.repeat(room / 7), `url(${' '.repeat(room)}data:`, `<a href="${'x'.repeat(room)}`, `<a ${'= '.repeat(room / 2)}`, '<'.repeat(room)];
    await has({ ...Object.fromEntries(pages.map((page, i) => [`slow-${i}`, idea({ title: `Slow ${i}`, files: { 'index.html': `${idea()['index.html']}${page}` } })])), good: idea({ title: 'Good' }) });
    expect(await versions()).toEqual(['good 1', ...pages.map((_, i) => `slow-${i} 1`)]);
  }, 30_000);

  it('loads a script from elsewhere only by its exact version and its hash', async () => {
    here = await Following.start();
    const sha384 = `sha384-${'A'.repeat(64)}`;
    const pinned = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js';
    const loads = (src: string, words = `integrity="${sha384}" crossorigin="anonymous"`) => `<script src="${src}" ${words}></script>`;
    const good = [
      loads(pinned),
      loads('https://cdn.jsdelivr.net/npm/@scope/pkg@1.0.0-beta.2/index.js'),
      loads('https://cdnjs.cloudflare.com/ajax/libs/d3/7.9.0/d3.min.js'),
      loads(`https://cdn.jsdelivr.net/gh/someone/repo@${'a'.repeat(40)}/tile.js`),
      loads(pinned, `integrity="sha512-${'B'.repeat(86)}==" crossorigin`),
    ];
    const bad = [
      ...['npm/some-package@latest', 'npm/chart.js@4/dist/chart.js', 'npm/chart.js@^4.4.1/x.js', 'npm/chart.js', 'gh/someone/repo@main/tile.js', 'gh/someone/repo@v1.2.3/tile.js', 'combine/npm/a@1.0.0'].map((src) => loads(`https://cdn.jsdelivr.net/${src}`)),
      loads(pinned, ''),
      loads(pinned, `integrity="sha256-${'A'.repeat(43)}=" crossorigin="anonymous"`),
      loads(pinned, `integrity="${sha384}"`),
      loads(pinned, `integrity="${sha384}" crossorigin="use-credentials"`),
      '<script type="module">import confetti from "https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.3/+esm";</script>',
    ];
    const ideas = (all: string[], name: string) => Object.fromEntries(all.map((page, i) => [`${name}-${String(i).padStart(2, '0')}`, idea({ title: `${name} ${i}`, page })]));
    await has({ ...ideas(good, 'good'), ...ideas(bad, 'bad') });
    expect(await here.names()).toEqual(Object.keys(ideas(good, 'good')));
    const report = await here.report();
    expect(report).toContain(`${good.length} listed, ${bad.length} failed`);
    // It says what to add, and where.
    expect(report).toMatch(/bad-07\/index\.html:\d+: .*chart\.umd\.min\.js.*integrity="sha384-…" and crossorigin="anonymous"/);
  });
});

describe('a gallery', () => {
  it('that is gone or answers something else changes nothing; the administrator is told what came', async () => {
    here = await Following.start();
    await has({ plant: idea({ title: 'Plant' }) });
    const answers: [string, string | ((request: unknown, response: ServerResponse) => void)][] = [
      ['status', (_, response) => void response.writeHead(404).end()],
      ['redirect', (_, response) => void response.writeHead(301, { location: 'https://127.0.0.1:1/' }).end()],
      ['(too_large|index\\.json is larger than 1 MB)', (_, response) => void response.writeHead(200, { 'content-type': 'application/json' }).end(Buffer.alloc(1024 * 1024 + 10, 0x20))],
      ['index\\.json is not', '{"format":2,"ideas":[]}'],
      ['', (_, response) => void response.destroy()],
    ];
    for (const [why, answer] of answers) {
      here.stranger.answersIndex(answer);
      await here.asks();
      expect(await versions(), why).toEqual(['plant 1']);
      expect(await here.report(), why).toMatch(new RegExp(`failed .*${why}`));
    }
    await here.galleriesGo();
    await here.asks();
    expect(await versions()).toEqual(['plant 1']);
    expect(await here.report()).toMatch(/failed .*connect/);
  });

  it('that does not answer holds nobody up', async () => {
    here = await Following.start();
    let waits: ServerResponse | undefined;
    here.stranger.answersIndex((_, response) => (waits = response));
    const round = here.world.round('galleries');
    await waitFor(() => waits);
    expect((await here.world.api('GET', '/api/library', { as: 'bob' })).status).toBe(200);
    waits!.destroy();
    await round;
    expect(await here.report()).toMatch(/failed /);
  });

  it('at an address of a network of one’s own is not asked at all', async () => {
    here = await Following.start({ reach: { ...reachOf('', {}), names: { 'gallery.test': ['10.0.0.7'] } } });
    await has({ plant: idea() });
    expect([await versions(), here.stranger.fetched]).toEqual([[], []]);
    expect(await here.report()).toMatch(/failed .*not_public: gallery\.test is not at a public address/);
  });
});

describe('an administrator', () => {
  it('hides an idea or a whole gallery, and it stays so through every newer version, until they show it again', async () => {
    here = await Following.start({ follows: 'product,stranger' });
    const { stranger, world } = here;
    const library = new Library(world);
    await has({ plant: idea({ title: 'Plant' }), rain: idea({ title: 'Rain' }) });
    const plant = stranger.entry('plant');
    const shown = async () => (await here.ideas()).filter(({ gallery }) => gallery!.id === stranger.id).map(({ widget, version }) => `${widget} ${version}`);
    await world.admin('library', 'remove', plant);
    expect([await shown(), (await library.tryEntry('bob', plant)).status, (await library.tryTake('bob', plant)).status]).toEqual([['rain 1'], 404, 404]);
    await has({ plant: idea({ title: 'Plant', version: 2 }), rain: idea({ title: 'Rain' }) });
    expect(await shown()).toEqual(['rain 1']);
    await world.admin('library', 'restore', plant);
    expect(await shown()).toEqual(['plant 2', 'rain 1']);

    await world.admin('galleries', 'hide', stranger.id);
    await here.asks();
    expect(new Set((await here.ideas()).map(({ gallery }) => gallery!.id))).toEqual(new Set(['product']));
    expect(await here.report()).toContain(`${stranger.id}  ${stranger.url}  [HIDDEN]`);
    await world.admin('galleries', 'show', stranger.id);
    expect(await shown()).toEqual(['plant 2', 'rain 1']);
    expect((await world.tryAdmin('galleries', 'hide', 'g0000000000')).code).not.toBe(0);
  });

  it('has the server ask the galleries now', async () => {
    here = await Following.start({ every: { galleries: 50 } });
    here.stranger.publish({ plant: idea({ title: 'Plant' }) });
    await here.world.admin('galleries', 'fetch');
    await waitFor(async () => (await here.names()).includes('plant'));
  });
});

describe('who hears of it', () => {
  it('everybody asks for the library again, and who has a tile from a gallery for their notices too', async () => {
    here = await Following.start({ follows: 'product', published: true });
    const { world } = here;
    const [first] = await here.ideas();
    const from = (entry: string) => ({ from: { entry, version: 1, by: 'Tilee', hash: 'e'.repeat(64) } });
    await publish(world, 'alice', { 'board.json': '{"version":1}', ...placed('one', tally({}, from(first!.id))) });
    await publish(world, 'bob', { 'board.json': '{"version":1}', ...placed('one', tally({}, from('st_todo'))) });
    const [alice, bob] = [await world.shell('alice'), await world.shell('bob')];
    for (const as of ['alice', 'bob']) expect((await world.api('GET', '/api/notices', { as })).status).toBe(200);
    await world.settled();
    const before = [alice.events.length, bob.events.length];
    here.product.publish({ [first!.widget]: idea({ title: 'Published since', version: first!.version + 1 }) });
    await here.asks();
    const heard = [alice, bob].map(({ events }, i) => events.slice(before[i]).map(({ event }) => event));
    expect(heard).toEqual([expect.arrayContaining(['library', 'notices']), ['library']]);
    const { notices } = (await world.api('GET', '/api/notices', { as: 'alice' })).body;
    expect(notices.map(({ key }: { key: string }) => key)).toContain(`update:one:${first!.id}:v${first!.version + 1}`);
  });
});
