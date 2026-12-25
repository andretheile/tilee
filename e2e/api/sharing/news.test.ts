// What others changed in a tile since a person last looked ("Mira added 3 things"): what counts, for the
// owner, somebody who may change the tile and somebody who may only look; who is named; when looking ends
// it; and what is no longer kept. No answer holds the name of a thing, least of all of one that is gone.
// The line itself is in e2e/tests/tile-news.spec.ts.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Agents } from '../support/agents.ts';
import { exported, imported } from '../support/archives.ts';
import { publish } from '../support/board.ts';
import { createDeletingWorld, deleted } from '../support/deletions.ts';
import { PASSWORD } from '../support/mail-world.ts';
import { accessFor, callTool, createMcpWorld } from '../support/mcp-world.ts';
import { idFor } from '../support/numbers.ts';
import { boardWith, Sharing } from '../support/shares.ts';
import type { BoardResponse, TileNews, WidgetInfo } from '../support/types.ts';
import { DAY_MS, type World } from '../support/world.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;

let world: World;
let sharing: Sharing;

/** A board of these tiles and of others' (`@alice/todo`), published; `chores` knows its people. */
const board = (handle: string, tiles: string[], of = world) =>
  publish(of, handle, {
    'board.json': boardWith(...tiles),
    ...Object.fromEntries(tiles.filter((tile) => !tile.startsWith('@')).flatMap((name) => [[`widgets/${name}/widget.json`, JSON.stringify({ version: 1, title: name, people: name === 'chores' })], [`widgets/${name}/index.html`, '<!doctype html><p>x</p>']])),
  });

/** Alice has the tiles, the others have them from her on their boards. */
async function people(of: World): Promise<void> {
  world = of;
  sharing = new Sharing(world);
  for (const handle of ['alice', 'mira', 'theo', 'zoe']) {
    await world.addUser(handle, handle[0]!.toUpperCase() + handle.slice(1), { password: PASSWORD });
    await board(handle, handle === 'alice' ? ['todo', 'chores'] : ['@alice/todo', '@alice/chores']);
  }
  await sharing.put('alice', things('Milk'));
}
beforeEach(async () => people(await createMcpWorld({ at: '2026-12-01T10:00:00.000Z' })));
afterEach(() => world.close());

/** A list of things; one with an exclamation mark is done. */
const things = (...names: string[]) => ({ items: names.map((name) => ({ id: name.replace('!', ''), text: name.replace('!', ''), done: name.endsWith('!') })) });
const give = (person: string, access: 'view' | 'edit', tile = 'todo') => sharing.give('alice', person, access, tile);

/** Changes the tile some minutes after the last change, so that it is one of its own. */
async function change(as: string, data: unknown, { tile = 'todo', looked = false, after = 3 * MINUTE } = {}): Promise<void> {
  await changeWith({ as }, data, { tile, after, query: looked ? '?looked=1' : '', own: as === 'alice' });
}
async function changeWith(init: { as?: string; token?: string }, data: unknown, { tile = 'todo', after = 3 * MINUTE, query = '', own = true } = {}): Promise<void> {
  await world.pass(after);
  const { status, text } = await world.api('PUT', `${own ? '/api/data/' : '/api/shared/alice/'}${tile}${own ? '' : '/data'}${query}`, { ...init, body: data });
  expect(status, text).toBe(200);
}

const nameOf = (as: string, tile = 'todo') => (as === 'alice' ? tile : `@alice/${tile}`);
/** The board, as a page gets it that begins a visit. */
async function visit(as: string, query = '?visit=1'): Promise<BoardResponse> {
  await world.pass(SECOND);
  const { status, body, text } = await world.api<BoardResponse>('GET', `/api/board${query}`, { as });
  expect(status, text).toBe(200);
  return body;
}
const news = async (as: string, tile = 'todo'): Promise<WidgetInfo['news']> => (await visit(as)).widgets[nameOf(as, tile)]!.news;
const line = async (as: string, tile = 'todo'): Promise<TileNews | undefined> => (await news(as, tile))?.line;
/** The person's page says that they looked at these tiles, or at `todo`. */
async function look(as: string, ...tiles: string[]): Promise<void> {
  await world.pass(SECOND);
  expect((await world.api('POST', '/api/tile-news/looked', { as, body: { tiles: tiles.length > 0 ? tiles : [nameOf(as)] } })).status).toBe(204);
}
const turn = (as: string, on: boolean, tile = nameOf(as)) => world.api('PUT', '/api/tile-news/switch', { as, body: { tile, on } });
/** For whom the server keeps when they last looked at a tile. */
const looks = (): string[] =>
  (world.db.prepare('SELECT person_id FROM tile_looks').all() as { person_id: string }[]).map(({ person_id }) => ['alice', 'mira', 'theo', 'zoe'].find((handle) => idFor(handle) === person_id) ?? person_id).sort();

const said = (did: TileNews['did'], n: number | null, by: string[], others = false): TileNews => ({ by, others, did, n });
/** Something changed, and nothing is kept any more that says what. */
const SOMETHING = said('changed', null, []);

describe('what counts', () => {
  it('is what others did since the person looked, for the owner, an editor and a viewer; never their own', async () => {
    await give('mira', 'edit');
    await give('theo', 'edit');
    await give('zoe', 'view');
    for (const who of ['alice', 'mira', 'theo', 'zoe']) expect(await news(who), who).toEqual({ on: true });

    await change('mira', things('Milk', 'Bread', 'Eggs', 'Salt'));
    const added = said('added', 3, ['Mira']);
    for (const who of ['alice', 'theo', 'zoe']) expect(await line(who), who).toEqual(added);
    expect(await line('mira')).toBeUndefined();

    await change('theo', things('Milk!', 'Bread', 'Eggs', 'Salt!'));
    const both = said('changed', 5, ['Mira', 'Theo']);
    for (const who of ['alice', 'zoe']) expect(await line(who), who).toEqual(both);
    expect(await line('mira')).toEqual(said('ticked', 2, ['Theo']));
    expect(await line('theo')).toEqual(added);

    await change('alice', things('Milk!', 'Salt!'));
    expect(await line('alice')).toEqual(both);
    expect(await line('mira')).toEqual(said('changed', 4, ['Theo', 'Alice']));
    // Two are named, however many they were.
    expect(await line('zoe')).toEqual(said('changed', 7, ['Mira', 'Theo'], true));
  });

  it('is nothing from before the person had the tile, and nothing where nobody else may change it', async () => {
    expect(await news('alice')).toBeUndefined();
    await change('alice', things('Milk', 'Bread'));
    await give('zoe', 'view');
    // Zoe may only look, so that Alice is alone in changing it; to Zoe, Alice is another.
    expect(await news('alice')).toBeUndefined();
    expect(await news('zoe')).toEqual({ on: true });
    await change('alice', things('Milk', 'Bread', 'Eggs'));
    expect(await line('zoe')).toEqual(said('added', 1, ['Alice']));
    // The owner's begins with the share itself, also before their board loads again.
    await give('mira', 'edit');
    await change('mira', things('Bread', 'Eggs'));
    expect(await line('alice')).toEqual(said('removed', 1, ['Mira']));
  });

  it('is nothing that a script, a push address, a routine or the builder did; the assistant or an app of another counts, one’s own does not', async () => {
    const agents = await Agents.of(world, 'alice', 'mira');
    await give('mira', 'edit');
    await give('theo', 'edit');
    for (const who of ['alice', 'mira', 'theo']) await visit(who);
    await changeWith({ token: 'alice' }, things('1'));
    const address = (await world.api('POST', '/api/widgets/todo/push-address', { as: 'alice' })).body.url as string;
    await world.pass(3 * MINUTE);
    expect((await world.api('POST', new URL(address).pathname, { body: things('2') })).status).toBe(204);
    const routine = await agents.routine('alice', { writes: ['todo'] });
    await changeWith({ token: routine.token }, things('3'));
    await agents.end('alice', routine);
    await changeWith({ token: (await agents.chat('alice', 'builder')).token }, things('4'));
    for (const who of ['alice', 'mira', 'theo']) expect(await news(who), who).toEqual({ on: true });

    await changeWith({ token: (await agents.chat('mira')).token }, things('4', '5'), { own: false });
    for (const who of ['alice', 'theo']) expect(await line(who), who).toEqual(said('added', 1, ['Mira']));
    expect(await line('mira')).toBeUndefined();
    await look('theo');
    // What the owner's assistant did is told as somebody's.
    await changeWith({ token: (await agents.chat('alice')).token }, things('4', '5', '6'));
    expect(await line('theo')).toEqual(said('added', 1, [], true));
    expect(await line('alice')).toEqual(said('added', 1, ['Mira']));

    const { accessToken } = await accessFor(world, 'mira', ['board:read', 'board:write']);
    const { updated_at } = (await callTool(world, accessToken, 'read_tile_data', { tile: '@alice/todo' })).structuredContent;
    await world.pass(3 * MINUTE);
    expect((await callTool(world, accessToken, 'write_tile_data', { tile: '@alice/todo', data: things('4', '5', '6', '7'), base: updated_at })).isError).toBeUndefined();
    expect(await line('theo')).toEqual(said('added', 2, ['Mira'], true));
  });

  it('says no number of a change that has none, and nothing of one that came to nothing', async () => {
    await give('mira', 'edit');
    await change('alice', things('Milk', 'Rice'));
    await change('alice', things('Milk'));
    await look('alice');
    await change('mira', things('Milk', 'Bread'));
    await change('mira', things('Milk'), { after: SECOND });
    expect(await line('alice')).toBeUndefined();
    await change('mira', { ...things('Milk'), note: 'See the fridge' });
    expect(await line('alice')).toEqual(said('changed', null, ['Mira']));
  });

  it('says no number of a change that was half done when the person looked', async () => {
    await give('mira', 'edit');
    await visit('alice');
    await change('mira', things('Milk', 'Bread', 'Eggs'));
    await look('alice');
    expect(await line('alice')).toBeUndefined();
    // Within two minutes it is still the same change, of three things, two of which Alice saw.
    await change('mira', things('Milk', 'Bread', 'Eggs', 'Salt'), { after: MINUTE });
    expect(await line('alice')).toEqual(said('changed', null, ['Mira']));
  });

  it('has no gap where a script wrote between two people', async () => {
    await give('mira', 'edit');
    await visit('alice');
    await changeWith({ token: 'alice' }, things('Milk', 'Rain'));
    await changeWith({ token: 'alice' }, things('Milk', 'Sun'));
    await change('mira', things('Milk', 'Sun', 'Bread'));
    expect(await line('alice')).toEqual(said('added', 1, ['Mira']));
  });
});

describe('looking', () => {
  it('ends it for that person, in every browser of theirs, and for nobody else', async () => {
    await give('mira', 'edit');
    await give('zoe', 'view');
    for (const who of ['alice', 'zoe']) await visit(who);
    await change('mira', things('Milk', 'Bread'));
    const told = said('added', 1, ['Mira']);
    // To load the board is no look, and only a page that begins a visit is told.
    for (const time of ['first', 'second']) expect(await line('zoe'), time).toEqual(told);
    expect((await visit('zoe', '')).widgets['@alice/todo']!.news).toEqual({ on: true });
    await look('zoe');
    await world.session('zoe');
    expect(await line('zoe')).toBeUndefined();
    expect(await line('alice')).toEqual(told);
  });

  it('is also a change made in the tile, as its page says; one from elsewhere is not', async () => {
    await give('mira', 'edit');
    await visit('alice');
    await change('mira', things('Milk', 'Bread'));
    await change('alice', things('Milk!', 'Bread'));
    expect(await line('alice')).toEqual(said('added', 1, ['Mira']));
    await change('alice', things('Milk', 'Bread'), { looked: true });
    expect(await line('alice')).toBeUndefined();
    // Nobody believes a script that says so.
    await change('mira', things('Milk', 'Bread', 'Eggs'));
    await changeWith({ token: 'alice' }, things('Milk'), { query: '?looked=1' });
    expect(await line('alice')).toEqual(said('added', 1, ['Mira']));
  });

  it('at a tile that is not theirs is passed over without a word; no workspace and nobody signed out gets there', async () => {
    await look('zoe', '@alice/todo', '@alice/ghost', '@nobody/todo', 'mine');
    expect(looks()).toEqual([]);
    for (const [method, url, body] of [['POST', '/api/tile-news/looked', { tiles: ['todo'] }], ['PUT', '/api/tile-news/switch', { tile: 'todo', on: false }]] as const) {
      expect((await world.api(method, url, { body })).status, url).toBe(401);
      expect((await world.api(method, url, { token: 'alice', body })).status, url).toBe(403);
    }
    for (const body of [{ tiles: 'todo' }, { tiles: ['../todo'] }, { tiles: Array(101).fill('todo') }, {}]) expect((await world.api('POST', '/api/tile-news/looked', { as: 'alice', body })).status).toBe(400);
  });
});

describe('what it tells', () => {
  it('is never the name of a thing, neither to a viewer nor to the owner', async () => {
    await give('mira', 'edit');
    await give('zoe', 'view');
    for (const who of ['alice', 'zoe']) await visit(who);
    await change('mira', things('Milk', 'marmalade', 'Bread'));
    await change('mira', things('Milk', 'Bread'));
    for (const who of ['alice', 'zoe']) {
      const shown = await visit(who);
      expect(shown.widgets[nameOf(who)]!.news!.line, who).toEqual(said('changed', 3, ['Mira']));
      expect(JSON.stringify(shown), who).not.toMatch(/marmalade|Bread|Milk/);
    }
  });

  it('is only the names of those who said yes to a tile that knows its people', async () => {
    const agents = await Agents.of(world, 'theo');
    await change('alice', things('Sweep'), { tile: 'chores' });
    for (const who of ['mira', 'theo', 'zoe']) await give(who, who === 'zoe' ? 'view' : 'edit', 'chores');
    await sharing.share('alice', { people: true }, 'chores');
    for (const [who, answer] of [['mira', 'yes'], ['theo', 'no']] as const) expect((await world.api('PUT', '/api/people/alice/chores/answer', { as: who, body: { answer } })).status).toBe(200);
    for (const who of ['alice', 'theo', 'zoe']) await visit(who);
    await change('theo', things('Sweep', 'Cook'), { tile: 'chores' });
    for (const who of ['alice', 'zoe']) {
      const { news: told } = (await visit(who)).widgets[nameOf(who, 'chores')]!;
      expect(told, who).toEqual({ on: true, line: said('added', 1, [], true) });
      expect(JSON.stringify(told), who).not.toMatch(/theo/i);
    }
    // His own change, which is kept without his name, is not told to him as somebody's; nor his assistant's.
    expect(await line('theo', 'chores')).toBeUndefined();
    await changeWith({ token: (await agents.chat('theo')).token }, things('Sweep', 'Cook', 'Iron'), { tile: 'chores', own: false });
    expect(await line('theo', 'chores')).toBeUndefined();
    await change('mira', things('Sweep'), { tile: 'chores' });
    expect(await line('theo', 'chores')).toEqual(said('removed', 2, ['Mira']));
    expect(await line('alice', 'chores')).toEqual(said('changed', 4, ['Mira'], true));
  });

  it('is no name at all to somebody who has the tile from its owner’s page alone', async () => {
    const page = async (enabled: boolean) => expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled } })).status).toBe(200);
    await page(true);
    await sharing.share('alice', { page: true });
    await visit('zoe');
    await change('alice', things('Milk', 'Bread'));
    expect(await line('zoe')).toEqual(said('added', 1, [], true));
    // With the page goes what was kept of when Zoe looked.
    await page(false);
    expect(looks()).toEqual([]);
  });

  it('is nothing to an owner who acts for a page account, and they look at nothing there', async () => {
    expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'club', name: 'The Club' } })).status).toBe(201);
    await give('club', 'edit');
    expect((await world.api('POST', '/api/session/act-as', { as: 'alice', body: { handle: 'club' } })).status).toBe(200);
    expect((await visit('alice')).widgets['@alice/todo']?.news).toBeUndefined();
    expect((await world.api('POST', '/api/tile-news/looked', { as: 'alice', body: { tiles: ['@alice/todo'] } })).status).toBe(409);
  });
});

it('of what is no longer kept it says that something changed: the first contents, contents the owner deleted, more changes than are kept, and after 30 days', async () => {
  await give('mira', 'edit');
  await give('mira', 'edit', 'chores');
  for (const who of ['alice', 'mira']) await visit(who);
  await change('mira', things('Sweep'), { tile: 'chores' });
  expect(await line('alice', 'chores')).toEqual(SOMETHING);

  await change('mira', things('Milk', 'Bread'));
  expect(await line('alice')).toEqual(said('added', 1, ['Mira']));
  expect((await world.api('DELETE', '/api/widgets/todo/contents', { as: 'alice' })).status).toBe(200);
  expect(await line('alice')).toEqual(SOMETHING);
  await change('mira', things('Milk', 'Bread', 'Eggs'));
  expect(await line('alice')).toEqual(SOMETHING);

  await look('alice');
  for (let i = 0; i < 20; i++) await change('mira', things('Milk', `n${i}`));
  expect((await line('alice'))!.n).toBe(41);
  await change('mira', things('Milk'));
  expect(await line('alice')).toEqual(SOMETHING);

  await look('alice');
  await change('mira', things('Milk', 'Bread'));
  await world.pass(31 * DAY_MS);
  for (const who of ['alice', 'mira']) await world.session(who);
  await change('mira', things('Milk', 'Bread', 'Eggs'));
  expect(await line('alice')).toEqual(SOMETHING);
});

describe('the switch', () => {
  it('is each person’s own; switched on again it begins anew', async () => {
    await give('mira', 'edit');
    await give('zoe', 'view');
    for (const who of ['alice', 'zoe']) await visit(who);
    expect((await turn('zoe', false)).body).toEqual({ on: false });
    await change('mira', things('Milk', 'Bread'));
    expect(await news('zoe')).toEqual({ on: false });
    expect(await line('alice')).toEqual(said('added', 1, ['Mira']));
    expect((await turn('zoe', true)).body).toEqual({ on: true });
    expect(await news('zoe')).toEqual({ on: true });
    await change('mira', things('Milk', 'Bread', 'Eggs'));
    // To switch on what is on is no beginning.
    expect((await turn('zoe', true)).status).toBe(200);
    expect(await line('zoe')).toEqual(said('added', 1, ['Mira']));
  });

  it('answers alike for a tile that has none, one that is not shared and one that is not there', async () => {
    const answers = [await turn('alice', false), await turn('zoe', false), await turn('zoe', false, '@alice/ghost'), await turn('zoe', false, '@nobody/todo'), await turn('zoe', false, 'ghost')];
    for (const { status, text } of answers) expect([status, text]).toEqual([404, answers[0]!.text]);
    expect(looks()).toEqual([]);
  });
});

describe('when somebody looked is kept no longer than they see the tile', () => {
  it('a share that ended and was given again begins anew, its switch too; the owner’s goes with the last who may change it', async () => {
    await give('mira', 'edit');
    await give('zoe', 'view');
    for (const who of ['alice', 'mira', 'zoe']) await visit(who);
    await turn('zoe', false);
    expect(looks()).toEqual(['alice', 'mira', 'zoe']);
    await sharing.stop('alice', 'zoe');
    expect(looks()).toEqual(['alice', 'mira']);
    await change('mira', things('Milk', 'Bread'));
    await give('zoe', 'view');
    expect(await news('zoe')).toEqual({ on: true });
    await give('mira', 'view');
    expect(looks()).toEqual(['mira', 'zoe']);
    expect(await news('alice')).toBeUndefined();
  });

  it('somebody taken off a list, somebody who left it, and a tile that left the board', async () => {
    const family = await sharing.list('alice', 'Family', 'mira', 'theo', 'zoe');
    await sharing.share('alice', { lists: [[family, 'edit']] });
    for (const who of ['mira', 'theo', 'zoe']) await visit(who);
    expect(looks()).toEqual(['alice', 'mira', 'theo', 'zoe']);
    expect((await sharing.tryTakeOff('alice', family, 'mira')).status).toBe(200);
    expect((await sharing.tryTakeOff('theo', family, 'theo')).status).toBe(200);
    expect(looks()).toEqual(['alice', 'zoe']);
    await board('alice', ['chores']);
    expect(looks()).toEqual([]);
  });

  it('an archive says nothing of it, and one that replaces the owner’s board ends it', async () => {
    await give('mira', 'edit');
    for (const who of ['alice', 'mira']) await visit(who);
    const { file, text } = await exported(world, 'alice', { encrypted: true });
    expect(text).not.toMatch(/looked/);
    await imported(world, 'alice', file, { signs: world, encrypted: true, how: ['--replace'] });
    expect(looks()).toEqual([]);
  });

  it('an account that is deleted, whoever’s the tile was', async () => {
    await world.close();
    const deleting = await createDeletingWorld();
    await people(deleting);
    await give('mira', 'edit');
    await give('zoe', 'view');
    for (const who of ['alice', 'mira', 'zoe']) await visit(who);
    await deleted(deleting, 'zoe');
    expect(looks()).toEqual(['alice', 'mira']);
    await deleted(deleting, 'alice');
    expect(looks()).toEqual([]);
  });
});
