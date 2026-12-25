// The library: the tiles that the server brings itself, listed as entries among those of its people, and
// the ideas for a tile that a builder makes.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { starters as brought } from '../../../gallery/starters.mjs';
import { Library } from '../support/library.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World;
let library: Library;
beforeEach(async () => {
  world = await createWorld({ env: { APP_NAME: 'Example' } });
  await world.addUsers('alice', 'bob');
  library = new Library(world);
});
afterEach(() => world.close());

describe('the starters', () => {
  it('are entries by the server’s own name, each in the language of who asks', async () => {
    const starters = (await library.entries('alice')).filter(({ starter }) => starter);
    expect(starters.map(({ id }) => id)).toEqual(Object.keys(brought()).map((name) => `st_${name}`));
    const weather = (entries: typeof starters) => entries.find(({ id }) => id === 'st_weather')!;
    expect(weather(starters)).toMatchObject({ version: 1, title: 'Weather', by: { name: 'Example' }, hasScript: true, contacts: ['api.open-meteo.com'], wantsSecrets: [], mine: false, starter: true, widget: 'weather', offeredAt: null, taken: 0 });
    expect(weather(starters).preview).toMatch(new RegExp(`^${world.widgetOrigin}/l/[A-Za-z0-9_-]+/$`));
    expect(weather(await library.entries('alice', '?lang=de')).title).toBe('Wetter');
    expect((await world.api('PUT', '/api/me', { as: 'alice', body: { language: 'de' } })).status).toBe(200);
    expect(weather(await library.entries('alice')).title).toBe('Wetter');
  });

  it('are read as what a take writes: with where it is from, the example beside it, and the page in both languages', async () => {
    const { files, example } = await library.entry('alice', 'st_todo');
    const file = (name: string) => files.find(({ path }) => path === name)!.content;
    expect(JSON.parse(file('widget.json')).from).toMatchObject({ entry: 'st_todo', version: 1, by: 'Example' });
    expect(file('index.html')).toContain('<script type="application/json" data-board-strings>');
    expect(example).not.toBeNull();
  });

  it('are hidden by an administrator and brought back, and withdrawn by nobody', async () => {
    const todo = async () => [(await library.ids('alice')).includes('st_todo'), (await library.tryEntry('alice', 'st_todo')).status];
    await world.admin('library', 'remove', 'st_todo');
    expect([...(await todo()), (await library.tryTake('alice', 'st_todo')).status]).toEqual([false, 404, 404]);
    expect((await world.admin('library', 'list')).split('\n').find((line) => line.includes('st_todo'))).toContain('[HIDDEN]');
    await world.admin('library', 'restore', 'st_todo');
    expect([...(await todo()), (await library.tryWithdraw('alice', 'st_todo')).status]).toEqual([true, 200, 404]);
    for (const [args, code] of [[['remove', 'st_nothing'], 1], [['remove', 'nonsense'], 1], [[], 2]] as const) expect((await world.tryAdmin('library', ...args)).code, args.join(' ')).toBe(code);
  });
});

describe('the ideas', () => {
  it('are the same in both languages, and some say what they need', async () => {
    const ideas = async (query = '') => (await world.api('GET', `/api/gallery/ideas${query}`, { as: 'alice' })).body.ideas as { id: string; title: string; needs: string | null }[];
    const [english, german] = [await ideas(), await ideas('?lang=de')];
    expect(english.length).toBeGreaterThanOrEqual(24);
    expect(german.map(({ id }) => id)).toEqual(english.map(({ id }) => id));
    expect(german[0]!.title).not.toBe(english[0]!.title);
    expect(english.some(({ needs }) => needs !== null)).toBe(true);
  });

  it('and the gallery has its name for itself: nobody is called so', async () => {
    expect((await world.tryAdmin('user', 'add', 'gallery', '--name', 'Gallery')).code).not.toBe(0);
  });
});
