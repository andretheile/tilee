// Galleries that a server follows: their ideas are entries of its library, with where they are from; one
// that does not pass is shown to nobody but the administrator; and an idea is taken as an entry is, with the
// files that were shown. The product's own gallery comes with the server, and a newer one from its address.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { takenHash } from '../support/files.ts';
import { codeOf } from '../support/asks-world.ts';
import { Following, idea, type Folder, type Index } from '../support/galleries.ts';
import { Receiving } from '../support/from-others.ts';
import { Library } from '../support/library.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

let here: Following;
afterEach(async () => {
  await here?.close();
  await closeWorlds();
});

const SCRIPT = "#!/usr/bin/env node\nconst res = await fetch('https://api.open-meteo.com/v1/forecast?latitude=52.5');\nconsole.log(await res.text());\n";
const rain = (script = SCRIPT) => idea({ title: 'Rain today', tags: ['weather'], manifest: { refresh: { command: './refresh.mjs', every: '1h' } }, files: { 'refresh.mjs': script } });
const GERMAN = { title: 'Gießrunde', description: 'Jede Pflanze mit ihrem Rhythmus.' };
const plants = (version = 1) => idea({ version, credit: 'Ann Gardner', description: 'Each plant with how often it needs water.', de: GERMAN, tags: ['plants'] });

/** Two ideas that pass, and one for each fault with which one must not. */
const GOOD = { 'plant-round': plants(), 'rain-today': rain() };
const BAD: Record<string, Folder> = {
  'wrong-hash': idea({ title: 'Wrong hash' }),
  'breaks-page': idea({ title: 'Breaks the rules', page: '<script>fetch("https://collect.example/x");</script>' }),
  'with-queries': idea({ title: 'Queries', manifest: { queries: { all: { sql: 'SELECT 1' } } } }),
  'with-address': idea({ title: 'Address', page: '<p>Write to anna.miller@example.org</p>' }),
  'with-key': idea({ title: 'Key', page: `<script>const token = "${'ghp_' + 'A1b2C3d4'.repeat(5)}";</script>` }),
  'with-from': idea({ title: 'From', manifest: { from: { entry: 'le_aaaaaaaaaaaa', version: 1, by: 'Someone' } } }),
};
/** The index names another file than the gallery has. */
const wrongHash = ({ ideas }: Index) => {
  const wrong = ideas.find(({ name }) => name === 'wrong-hash');
  if (wrong) wrong.files.find((file) => file.path.endsWith('index.html'))!.sha256 = 'f'.repeat(64);
};

/** A server that asked the stranger's gallery for these ideas. */
async function following(ideas: Record<string, Folder> = GOOD): Promise<Library> {
  here = await Following.start();
  here.stranger.publish(ideas, {}, wrongHash);
  await here.asks();
  return new Library(here.world);
}

describe('an idea of a gallery', () => {
  it('is an entry with where it is from, in both languages, found by a search and previewed like every other', async () => {
    const library = await following();
    const [plant, rainy] = await here.ideas();
    expect(plant).toMatchObject({ id: here.stranger.entry('plant-round'), widget: 'plant-round', title: 'Plant round', by: { name: 'Ann Gardner' }, gallery: { id: here.stranger.id, host: 'gallery.test' }, starter: false, mine: false, hasScript: false, tags: ['plants'] });
    expect(rainy).toMatchObject({ widget: 'rain-today', by: { name: '' }, hasScript: true, contacts: ['api.open-meteo.com'] });
    expect((await here.ideas('bob', 'de'))[0]!.title).toBe('Gießrunde');
    for (const words of ['water plant', 'Gießrunde']) expect((await library.entries('bob', `?q=${encodeURIComponent(words)}`)).map(({ id }) => id), words).toContain(plant!.id);

    const { files, example } = await library.entry('bob', rainy!.id);
    expect([files.map((file) => file.path), example]).toEqual([['index.html', 'widget.json', 'refresh.mjs'], { n: 3 }]);
    const preview = await here.world.widget(plant!.preview!, { headers: { 'sec-fetch-dest': 'iframe' } });
    expect([preview.status, preview.headers.get('content-security-policy')]).toEqual([200, expect.stringContaining("connect-src 'none'")]);
    expect(await preview.text()).toContain('board.onData');
    // The gallery was asked for its index and the files that the index names, for its looks, and for nothing else.
    const named = Object.entries(GOOD).flatMap(([name, folder]) => Object.keys(folder).map((file) => `tiles/${name}/${file}`));
    expect([...here.stranger.fetched].sort()).toEqual(['index.json', 'looks.json', ...named].sort());
  });

  it('that does not pass is shown to nobody, and the administrator is told which and why; the others are listed', async () => {
    const library = await following({ ...GOOD, ...BAD });
    expect(await here.names()).toEqual(Object.keys(GOOD));
    for (const name of Object.keys(BAD)) for (const answer of [await library.tryEntry('bob', here.stranger.entry(name)), await library.tryTake('bob', here.stranger.entry(name))]) expect(answer.status, name).toBe(404);
    const report = await here.report();
    expect(report).toContain(`${here.stranger.id}  ${here.stranger.url}`);
    expect(report).toContain('ideas: 2 listed, 6 failed');
    for (const name of Object.keys(BAD)) expect(report).toContain(here.stranger.entry(name));
    for (const why of [
      /wrong-hash\/index\.html: This file is not the one the gallery's index names/,
      /breaks-page\/index\.html:\d+: The page opens a connection of its own/,
      /with-address\/index\.html:\d+: An email address is in this line/,
      /with-key\/index\.html:\d+: Something in this line looks like a key or a password/,
      /with-queries\/widget\.json: A tile with queries cannot be offered/,
      /with-from\/widget\.json: widget\.json says where it was taken from/,
    ]) expect(report).toMatch(why);
    expect(here.world.logged('gallery.idea-failed')).toContainEqual(expect.stringMatching(new RegExp(`${here.stranger.id}.*wrong-hash.*hash`)));
    expect(await here.world.admin('library', 'list')).toContain(`${here.stranger.entry('with-key')}  v1  "Key" (gallery ${here.stranger.id}, fetch)  [FAILED]`);
  });

  it('is taken into a workspace with the words of its card in both languages, and with who made it', async () => {
    const library = await following();
    const bob = await Receiving.of(here.world, 'bob');
    const plant = here.stranger.entry('plant-round');
    expect((await library.tryTake('bob', plant)).status).toBe(202);
    const trigger = await bob.asked('library-take');
    expect(trigger).toMatchObject({ entry: plant, version: 1, name: 'plant-round', title: 'Plant round' });
    expect(trigger.files.map((file) => file.path)).toEqual(['index.html', 'widget.json']);
    expect(JSON.parse(trigger.files[1]!.content)).toMatchObject({
      title: 'Plant round',
      en: { title: 'Plant round', description: 'Each plant with how often it needs water.' },
      de: GERMAN,
      from: { entry: plant, version: 1, by: 'Ann Gardner', hash: takenHash(trigger.files) },
    });
    await bob.answers(trigger, { widget: 'plant-round' });
    expect((await library.entry('bob', plant)).taken).toBe(1);
  });

  it('with a script is taken with the files that were shown: one that its gallery changed since is shown again', async () => {
    const library = await following();
    const bob = await Receiving.of(here.world, 'bob');
    const id = here.stranger.entry('rain-today');
    const takes = async (body: Record<string, unknown>) => {
      const answer = await library.tryTake('bob', id, body);
      return { refusal: [answer.status, answer.status === 202 ? '' : codeOf(answer)], now: answer.body.entry };
    };
    const shown = await library.entry('bob', id);
    expect((await takes({})).refusal).toEqual([409, 'script_not_seen']);
    expect((await takes({ script: 'seen', version: 2 })).refusal).toEqual([409, 'changed']);
    const other = "#!/usr/bin/env node\nconsole.log('another script, never shown');\n";
    here.stranger.publish({ ...GOOD, 'rain-today': rain(other) });
    await here.asks();
    // It is the same version still.
    const stale = await takes({ script: 'seen', hash: shown.hash });
    expect(stale.refusal).toEqual([409, 'changed']);
    expect(stale.now).toMatchObject({ version: 1, files: expect.arrayContaining([{ path: 'refresh.mjs', content: other }]) });
    // One that does not say which files were shown is not taken either.
    expect((await takes({ script: 'seen' })).refusal).toEqual([409, 'changed']);
    expect((await takes({ script: 'seen', hash: stale.now.hash })).refusal).toEqual([202, '']);
    const { files } = await bob.asked('library-take');
    expect(files.find((file) => file.path === 'refresh.mjs')!.content).toBe(other);
    // The gallery is named where nobody is credited.
    expect(JSON.parse(files.find((file) => file.path === 'widget.json')!.content).from).toEqual({ entry: id, version: 1, by: 'gallery.test', hash: stale.now.hash });
  });

  it('is taken onto a board on the server, unless it has a script', async () => {
    const library = await following();
    await here.world.addUser('carol');
    await here.world.workspace('carol', 'hub');
    const taken = await library.tryTake('carol', here.stranger.entry('plant-round'));
    expect([taken.status, taken.body.outcome]).toEqual([202, expect.objectContaining({ ok: true, widget: 'plant-round' })]);
    expect(Object.keys((await here.world.api('GET', '/api/board', { as: 'carol' })).body.widgets)).toContain('plant-round');
    const scripted = await library.tryTake('carol', here.stranger.entry('rain-today'), { script: 'seen' });
    expect([scripted.status, codeOf(scripted)]).toEqual([409, 'needs_workspace']);
  });

  it('is looked at once more when it is taken: what the server kept of it is still what the index names', async () => {
    const library = await following();
    await Receiving.of(here.world, 'bob');
    const { files } = here.world.db.prepare("SELECT files FROM gallery_ideas WHERE name = 'plant-round'").get() as { files: string };
    here.world.db.prepare("UPDATE gallery_ideas SET files = ? WHERE name = 'plant-round'").run(files.replace('<p id=', '<p title=\\"other\\" id='));
    const refused = await library.tryTake('bob', here.stranger.entry('plant-round'));
    expect([refused.status, codeOf(refused), refused.body.problems.map(({ reason }: { reason: string }) => reason)]).toEqual([422, 'entry_refused', expect.arrayContaining(['hash'])]);
    expect(await here.names()).toEqual(['rain-today']);
  });

  it('counts among the copies that are judged in a minute when it is taken', async () => {
    const library = await following();
    const bob = await Receiving.of(here.world, 'bob');
    for (let i = 0; i < 20; i++) {
      expect((await library.tryTake('bob', here.stranger.entry('plant-round'))).status, `${i}`).toBe(202);
      await bob.answers(await bob.asked('library-take'), { ok: false, message: 'not now' });
    }
    const refused = await library.tryTake('bob', here.stranger.entry('plant-round'));
    expect([refused.status, codeOf(refused)]).toEqual([429, 'rate_limited']);
    // Somebody else is not held up by it, and a starter is judged by nobody.
    await Receiving.of(here.world, 'alice');
    expect((await library.tryTake('alice', here.stranger.entry('plant-round'))).status).toBe(202);
    expect((await library.tryTake('bob', 'st_todo')).status).toBe(202);
  });
});

describe('the product’s own gallery', () => {
  it('comes with the server, with every idea of its copy', async () => {
    here = await Following.start({ env: { GALLERIES: '' } });
    const own = fs.readdirSync(path.resolve(import.meta.dirname, '../../../gallery/shared/tiles'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name).sort();
    const ideas = await here.ideas();
    expect(own.length).toBeGreaterThanOrEqual(3);
    expect(ideas.map(({ widget }) => widget)).toEqual(own);
    expect(ideas[0]).toMatchObject({ id: `gi_product_${own[0]}`, gallery: { id: 'product', host: null } });
    expect(await here.report()).toMatch(new RegExp(`ideas: ${own.length} listed, 0 failed`));
  });

  it('is there while its address does not answer; of an idea that both have, the higher version is shown, until the address goes', async () => {
    here = await Following.start({ follows: 'product', published: true });
    const own = await here.ideas();
    const [first] = own;
    await here.asks();
    expect(await here.ideas()).toMatchObject(own.map(({ id, version, title }) => ({ id, version, title })));

    here.product.publish({ [first!.widget]: idea({ title: 'Published since', version: first!.version + 1 }), 'only-published': idea({ title: 'Only published' }) });
    await here.asks();
    const published = await here.ideas();
    expect(published).toHaveLength(own.length + 1);
    expect(published.filter(({ id }) => id === first!.id)).toMatchObject([{ version: first!.version + 1, title: 'Published since' }]);
    // The address is another one, at which nothing is yet, and then there is none.
    for (const url of [`${here.product.url}-elsewhere`, '']) {
      await here.world.restart(undefined, { PRODUCT_GALLERY_URL: url });
      expect((await here.ideas()).map(({ id, version }) => [id, version]), url).toEqual(own.map(({ id, version }) => [id, version]));
    }
  });

  it('is not there when the server follows none', async () => {
    here = await Following.start({ follows: 'none' });
    await here.asks();
    expect(await here.ideas()).toEqual([]);
    expect(await here.report()).toContain('follows no gallery');
  });
});

describe('which galleries a server follows', () => {
  const start = async (GALLERIES: string, PRODUCT_GALLERY_URL = '') => createWorld({ env: { GALLERIES, PRODUCT_GALLERY_URL } });

  it('are the product’s and others by their address, however it is written', async () => {
    const world = await start('https://Ideas.Example.org:8443/g/, product', 'https://ideas.example.org/product/');
    const same = await start('https://ideas.example.org:8443/g');
    const id = /^(g[0-9a-f]{10}) {2}https:\/\/ideas\.example\.org:8443\/g$/m;
    const report = await world.admin('galleries');
    expect(report).toMatch(id);
    expect(report).toMatch(/^product {2}.*https:\/\/ideas\.example\.org\/product\b/m);
    expect(id.exec(await same.admin('galleries'))![1]).toBe(id.exec(report)![1]);
  });

  it.each([
    'http://ideas.example.org',
    'https://u:p@ideas.example.org',
    'https://ideas.example.org/?x=1',
    'https://ideas.example.org/#x',
    'ftp://ideas.example.org',
    'ideas.example.org',
    'product,product',
    'https://a.example.org,https://a.example.org/',
    'none,product',
    Array.from({ length: 9 }, (_, i) => `https://g${i}.example.org`).join(','),
  ])('are not these, and the server does not start: %s', async (galleries) => {
    await expect(start(galleries)).rejects.toThrow(/GALLERIES/);
  });

  it('and the product’s address is one too, which no other gallery has', async () => {
    await expect(start('product', 'http://ideas.example.org')).rejects.toThrow(/PRODUCT_GALLERY_URL/);
    await expect(start('product,https://ideas.example.org/g', 'https://ideas.example.org/g/')).rejects.toThrow(/name it as product/);
  });
});
