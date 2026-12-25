// What others changed in a tile since a person last looked, the hub's part (tile-news.ts): what counts
// and what does not, for the owner, somebody who may edit and somebody who may only look; who is named;
// that no answer holds a thing's name, least of all of one that was removed; when looking ends it; a
// share that ended and was given again; contents that are no longer kept; the switch; and what goes with
// a tile and an account. The line itself is in e2e/tests/tile-news.spec.ts.

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runDeleteAccount } from '../src/admin-commands.ts';
import type { DataWriter } from '../src/store.ts';
import type { BoardResponse, PutDataResponse, TileNews, WidgetInfo } from '../src/shared/types.ts';
import { exportAccountArchive, importAccountArchive } from '../src/workspace-archive.ts';
import { boardFiles, idFor, removeTempDirs } from './helpers.ts';
import { createWorld, type World } from './world.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
const TODO = { version: 1, title: 'To-do' };
const PEOPLE = { version: 1, title: 'Chores', people: true };

let world: World;
const server = () => world.hub.context.server!;
/** Time passes, for the hub's clock and the store's alike. */
const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);

async function publish(handle: string, widgets: Record<string, object>, refs: readonly string[] = []): Promise<void> {
  const pinned = [...Object.keys(widgets), ...refs].map((widget, i) => ({ widget, x: 0, y: i * 3, w: 4, h: 3 }));
  const files = boardFiles({
    'board.json': JSON.stringify({ version: 1, title: 'Board', pinned }),
    ...Object.fromEntries(Object.entries(widgets).flatMap(([name, manifest]) => [[`widgets/${name}/widget.json`, JSON.stringify(manifest)], [`widgets/${name}/index.html`, '<!doctype html><p>x</p>']])),
  });
  // The helper's own tile.
  if (!widgets.todo) for (const file of ['widget.json', 'index.html']) delete files[`widgets/todo/${file}`];
  for (const view of ['published', 'draft']) expect((await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: handle, body: { commit: 'abc1234', files } })).status).toBe(200);
}

const give = async (person: string, access: 'view' | 'edit', widget = 'todo') => {
  const res = await world.api('PUT', `/api/shares/${widget}/people/${person}`, { as: 'alice', body: { access } });
  expect(res.status, res.text).toBe(200);
};
const take = (person: string, widget = 'todo') => world.api('DELETE', `/api/shares/${widget}/people/${person}`, { as: 'alice' });

const things = (...names: string[]) => ({ items: names.map((name) => (name.endsWith('!') ? { id: name.slice(0, -1), text: name.slice(0, -1), done: true } : { id: name, text: name, done: false })) });
/** A change in the tile, some minutes after the last, so that it is one of its own. `looked`: as the page of a person says it. */
async function change(as: string, data: unknown, { widget = 'todo', looked = false, after = 3 * MINUTE } = {}): Promise<void> {
  pass(after);
  const at = as === 'alice' ? `/api/data/${widget}` : `/api/shared/alice/${widget}/data`;
  const res = await world.api<PutDataResponse>('PUT', `${at}${looked ? '?looked=1' : ''}`, { as, body: data });
  expect(res.status, res.text).toBe(200);
}
/** A change by something else than a person in a browser. */
async function changeBy(by: string | null, writer: Partial<DataWriter>, data: unknown, widget = 'todo'): Promise<void> {
  pass(3 * MINUTE);
  const written = await world.hub.context.store.write(idFor('alice'), widget, JSON.stringify(data), { by, writer: { kind: 'script', person: by, run: null, dataVersion: 1, ...writer } });
  expect(written.ok).toBe(true);
}

const keyOf = (as: string, widget = 'todo') => (as === 'alice' ? widget : `@alice/${widget}`);
/** The board as a page has it that begins a visit. */
async function visit(as: string, query = '?visit=1'): Promise<BoardResponse> {
  pass(SECOND);
  const res = await world.api<BoardResponse>('GET', `/api/board${query}`, { as });
  expect(res.status, res.text).toBe(200);
  return res.body;
}
const news = async (as: string, widget = 'todo'): Promise<WidgetInfo['news']> => (await visit(as)).widgets[keyOf(as, widget)]!.news;
const line = async (as: string, widget = 'todo'): Promise<TileNews | undefined> => (await news(as, widget))?.line;
const look = async (as: string, ...tiles: string[]) => {
  pass(SECOND);
  expect((await world.api('POST', '/api/tile-news/looked', { as, body: { tiles: tiles.length > 0 ? tiles : [keyOf(as)] } })).status).toBe(204);
};
const turn = (as: string, on: boolean, tile = keyOf(as)) => world.api('PUT', '/api/tile-news/switch', { as, body: { tile, on } });
const looks = () =>
  server().db.prepare('SELECT p.handle AS person, o.handle AS owner, l.widget, l.quiet FROM tile_looks l JOIN users p ON p.id = l.person_id JOIN users o ON o.id = l.owner_id ORDER BY person, l.widget').all() as { person: string; owner: string; widget: string; quiet: number }[];
const GONE: TileNews = { by: [], others: false, did: 'changed', n: null };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  world = await createWorld({ routineTickMs: 0, lineTellTickMs: 0, askTickMs: 0, config: { pages: true }, deletionTimes: { logoutMs: 100, syncMs: 50, keepMs: 0, checkpointMs: 50 } });
  for (const [handle, name] of [['alice', 'Alice'], ['mira', 'Mira'], ['theo', 'Theo'], ['zoe', 'Zoe']] as const) world.addUser(handle, name);
  await publish('alice', { todo: TODO, chores: PEOPLE });
  for (const handle of ['mira', 'theo', 'zoe']) await publish(handle, {}, ['@alice/todo', '@alice/chores']);
  await change('alice', things('Milk'));
});
afterEach(async () => {
  await world.close();
  vi.useRealTimers();
});
afterAll(removeTempDirs);

describe('what counts', () => {
  it('what others did since the person looked, for the owner, an editor and a viewer; never their own', async () => {
    await give('mira', 'edit');
    await give('theo', 'edit');
    await give('zoe', 'view');
    for (const who of ['alice', 'mira', 'theo', 'zoe']) expect(await news(who), who).toEqual({ on: true });

    await change('mira', things('Milk', 'Bread', 'Eggs', 'Salt'));
    const added: TileNews = { by: ['Mira'], others: false, did: 'added', n: 3 };
    for (const who of ['alice', 'theo', 'zoe']) expect(await line(who), who).toEqual(added);
    expect(await line('mira')).toBeUndefined();

    await change('theo', things('Milk!', 'Bread', 'Eggs', 'Salt!'));
    const both: TileNews = { by: ['Mira', 'Theo'], others: false, did: 'changed', n: 5 };
    for (const who of ['alice', 'zoe']) expect(await line(who), who).toEqual(both);
    expect(await line('mira')).toEqual({ by: ['Theo'], others: false, did: 'ticked', n: 2 });
    expect(await line('theo')).toEqual(added);

    await change('alice', things('Milk!', 'Salt!'));
    expect(await line('alice')).toEqual(both);
    expect(await line('mira')).toEqual({ by: ['Theo', 'Alice'], others: false, did: 'changed', n: 4 });
    // More people than are named.
    expect(await line('zoe')).toEqual({ by: ['Mira', 'Theo'], others: true, did: 'changed', n: 7 });
  });

  it('nothing from before the person had the tile, and nothing where nobody else may change it', async () => {
    expect((await visit('alice')).widgets.todo!.news).toBeUndefined();
    await change('alice', things('Milk', 'Bread'));
    await give('zoe', 'view');
    // Zoe may only look, so Alice is alone in changing it; to Zoe, Alice is another.
    expect((await visit('alice')).widgets.todo!.news).toBeUndefined();
    expect(await news('zoe')).toEqual({ on: true });
    await change('alice', things('Milk', 'Bread', 'Eggs'));
    expect(await line('zoe')).toEqual({ by: ['Alice'], others: false, did: 'added', n: 1 });
    // The owner's begins with the share itself, also before their board loads again.
    await give('mira', 'edit');
    await change('mira', things('Bread', 'Eggs'));
    expect(await line('alice')).toEqual({ by: ['Mira'], others: false, did: 'removed', n: 1 });
  });

  it('no script, push, routine or builder; another’s assistant or app does, one’s own does not', async () => {
    await give('mira', 'edit');
    await give('theo', 'edit');
    for (const who of ['alice', 'mira', 'theo']) await visit(who);
    await changeBy(null, { kind: 'script' }, things('1'));
    await changeBy(null, { kind: 'push' }, things('2'));
    await changeBy(null, { kind: 'routine', run: 'run_1', person: idFor('alice') }, things('3'));
    await changeBy(null, { kind: 'builder', run: 'run_2', person: idFor('alice') }, things('4'));
    await changeBy(null, { kind: 'unknown' }, things('5'));
    for (const who of ['alice', 'mira', 'theo']) expect(await news(who), who).toEqual({ on: true });

    await changeBy(idFor('mira'), { kind: 'assistant', run: 'run_3' }, things('5', '6'));
    for (const who of ['alice', 'theo']) expect(await line(who), who).toEqual({ by: ['Mira'], others: false, did: 'added', n: 1 });
    expect(await line('mira')).toBeUndefined();
    await look('theo', '@alice/todo');
    // The owner's own assistant is recorded without a name, as `board.by` has it.
    await changeBy(null, { kind: 'assistant', run: 'run_4', person: idFor('alice') }, things('5', '6', '7'));
    expect(await line('theo')).toEqual({ by: [], others: true, did: 'added', n: 1 });
    expect(await line('alice')).toEqual({ by: ['Mira'], others: false, did: 'added', n: 1 });
    await changeBy(idFor('mira'), { kind: 'app' }, things('5', '6', '7', '8'));
    expect(await line('theo')).toEqual({ by: ['Mira'], others: true, did: 'added', n: 2 });
  });

  it('a change without a number says so, and one that came to nothing says nothing', async () => {
    await give('mira', 'edit');
    await change('alice', things('Milk', 'Rice'));
    await change('alice', things('Milk'));
    await look('alice');
    await change('mira', things('Milk', 'Bread'));
    await change('mira', things('Milk'), { after: SECOND });
    expect(await line('alice')).toBeUndefined();
    await change('mira', { ...things('Milk'), note: 'See the fridge' });
    expect(await line('alice')).toEqual({ by: ['Mira'], others: false, did: 'changed', n: null });
  });

  it('of a change that was half done when the person looked, it says no number', async () => {
    await give('mira', 'edit');
    await visit('alice');
    await change('mira', things('Milk', 'Bread', 'Eggs'));
    await look('alice');
    expect(await line('alice')).toBeUndefined();
    // Within two minutes: still the same change to the store, of three things, two of which Alice saw.
    await change('mira', things('Milk', 'Bread', 'Eggs', 'Salt'), { after: MINUTE });
    expect(await line('alice')).toEqual({ by: ['Mira'], others: false, did: 'changed', n: null });
  });
});

describe('looking', () => {
  it('ends it for that person, in every browser of theirs, and for nobody else', async () => {
    await give('mira', 'edit');
    await give('zoe', 'view');
    for (const who of ['alice', 'zoe']) await visit(who);
    await change('mira', things('Milk', 'Bread'));
    const session = await line('zoe');
    expect(session).toBeDefined();
    // Loading the board alone is no look, and only a page that begins a visit is told.
    expect(await line('zoe')).toEqual(session);
    expect((await visit('zoe', '')).widgets['@alice/todo']!.news).toEqual({ on: true });
    await look('zoe');
    expect(await line('zoe')).toBeUndefined();
    expect(await line('alice')).toEqual(session);
  });

  it('a change made in the tile is a look, as its page says; one from elsewhere is not', async () => {
    await give('mira', 'edit');
    await visit('alice');
    await change('mira', things('Milk', 'Bread'));
    await change('alice', things('Milk!', 'Bread'));
    expect(await line('alice')).toEqual({ by: ['Mira'], others: false, did: 'added', n: 1 });
    await change('alice', things('Milk', 'Bread'), { looked: true });
    expect(await line('alice')).toBeUndefined();
    // The word of a script's token counts for nothing.
    await change('mira', things('Milk', 'Bread', 'Eggs'));
    expect((await world.api('PUT', '/api/data/todo?looked=1', { token: 'alice', body: things('Milk') })).status).toBe(200);
    expect(await line('alice')).toEqual({ by: ['Mira'], others: false, did: 'added', n: 1 });
  });

  it('a tile that is not theirs is passed over without a word; no token and nobody signed out gets there', async () => {
    await look('zoe', '@alice/todo', '@alice/ghost', '@nobody/todo', 'mine');
    expect(looks()).toEqual([]);
    for (const [method, url, body] of [['POST', '/api/tile-news/looked', { tiles: ['todo'] }], ['PUT', '/api/tile-news/switch', { tile: 'todo', on: false }]] as const) {
      expect((await world.api(method, url, { body })).status, url).toBe(401);
      expect((await world.api(method, url, { token: 'alice', body })).status, url).toBe(403);
    }
    for (const body of [{ tiles: 'todo' }, { tiles: ['../todo'] }, { tiles: Array.from({ length: 101 }, () => 'todo') }, {}]) {
      expect((await world.api('POST', '/api/tile-news/looked', { as: 'alice', body })).status).toBe(400);
    }
  });
});

describe('what it tells', () => {
  it('no answer holds a thing’s name, neither to a viewer nor to the owner', async () => {
    await give('mira', 'edit');
    await give('zoe', 'view');
    for (const who of ['alice', 'zoe']) await visit(who);
    await change('mira', things('Milk', 'marmalade', 'Bread'));
    await change('mira', things('Milk', 'Bread'));
    for (const who of ['alice', 'zoe']) {
      const board = await visit(who);
      expect(board.widgets[keyOf(who)]!.news!.line).toEqual({ by: ['Mira'], others: false, did: 'changed', n: 3 });
      for (const name of ['marmalade', 'Bread', 'Milk']) expect(JSON.stringify(board), name).not.toContain(name);
    }
  });

  it('a tile that knows its people names only who said yes to it', async () => {
    await change('alice', things('Sweep'), { widget: 'chores' });
    for (const who of ['mira', 'theo', 'zoe']) await give(who, who === 'zoe' ? 'view' : 'edit', 'chores');
    expect((await world.api('PUT', '/api/shares/chores', { as: 'alice', body: { lists: [], instance: false, people: true } })).status).toBe(200);
    expect((await world.api('PUT', '/api/people/alice/chores/answer', { as: 'mira', body: { answer: 'yes' } })).status).toBe(200);
    expect((await world.api('PUT', '/api/people/alice/chores/answer', { as: 'theo', body: { answer: 'no' } })).status).toBe(200);
    for (const who of ['alice', 'theo', 'zoe']) await visit(who);
    await change('theo', things('Sweep', 'Cook'), { widget: 'chores' });
    for (const who of ['alice', 'zoe']) {
      const board = await visit(who);
      expect(board.widgets[keyOf(who, 'chores')]!.news!.line).toEqual({ by: [], others: true, did: 'added', n: 1 });
      expect(JSON.stringify(board.widgets[keyOf(who, 'chores')]!.news)).not.toMatch(/theo/i);
    }
    // Theo's own, which the hub keeps without his name, is not told to him as somebody's.
    expect(await line('theo', 'chores')).toBeUndefined();
    await changeBy(null, { kind: 'assistant', run: 'run_9', person: idFor('theo') }, things('Sweep', 'Cook', 'Iron'), 'chores');
    expect(await line('theo', 'chores')).toBeUndefined();
    await change('mira', things('Sweep'), { widget: 'chores' });
    expect(await line('theo', 'chores')).toEqual({ by: ['Mira'], others: false, did: 'removed', n: 2 });
    expect(await line('alice', 'chores')).toEqual({ by: ['Mira'], others: true, did: 'changed', n: 4 });
  });

  it('whoever has a tile from its owner’s page alone is told no name', async () => {
    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } })).status).toBe(200);
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [], instance: false, page: true } })).status).toBe(200);
    await visit('zoe');
    await change('alice', things('Milk', 'Bread'));
    expect(await line('zoe')).toEqual({ by: [], others: true, did: 'added', n: 1 });
    // With the page goes what was kept of when Zoe looked.
    expect((await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: false } })).status).toBe(200);
    expect(looks()).toEqual([]);
  });

  it('an owner acting for a page account is told nothing there and looks at nothing', async () => {
    expect((await world.api('POST', '/api/page-accounts', { as: 'alice', body: { handle: 'club', name: 'The Club' } })).status).toBeLessThan(300);
    expect((await world.api('PUT', '/api/shares/todo/people/club', { as: 'alice', body: { access: 'edit' } })).status).toBe(200);
    expect((await world.api('POST', '/api/session/act-as', { as: 'alice', body: { handle: 'club' } })).status).toBeLessThan(300);
    expect((await visit('alice')).widgets['@alice/todo']?.news).toBeUndefined();
    expect((await world.api('POST', '/api/tile-news/looked', { as: 'alice', body: { tiles: ['@alice/todo'] } })).status).toBe(409);
  });
});

describe('what is no longer kept', () => {
  it('says that something changed and no number: the first contents, contents deleted by the owner, more changes than are kept, and after 30 days', async () => {
    await give('mira', 'edit');
    await give('mira', 'edit', 'chores');
    for (const who of ['alice', 'mira']) await visit(who);
    await change('mira', things('Sweep'), { widget: 'chores' });
    expect(await line('alice', 'chores')).toEqual(GONE);

    await change('mira', things('Milk', 'Bread'));
    expect(await line('alice')).toEqual({ by: ['Mira'], others: false, did: 'added', n: 1 });
    expect((await world.api('DELETE', '/api/widgets/todo/contents', { as: 'alice' })).status).toBe(200);
    expect(await line('alice')).toEqual(GONE);
    await change('mira', things('Milk', 'Bread', 'Eggs'));
    expect(await line('alice')).toEqual(GONE);

    await look('alice');
    for (let i = 0; i < 20; i++) await change('mira', things('Milk', `n${i}`));
    expect((await line('alice'))!.n).toBe(41);
    await change('mira', things('Milk'));
    expect(await line('alice')).toEqual(GONE);

    await look('alice');
    await change('mira', things('Milk', 'Bread'));
    pass(31 * DAY);
    for (const who of ['alice', 'mira']) world.session(who);
    await change('mira', things('Milk', 'Bread', 'Eggs'));
    expect(await line('alice')).toEqual(GONE);
  });

  it('a script between two people hides nothing and is no gap', async () => {
    await give('mira', 'edit');
    await visit('alice');
    await changeBy(null, { kind: 'script' }, things('Milk', 'Rain'));
    await changeBy(null, { kind: 'script' }, things('Milk', 'Sun'));
    await change('mira', things('Milk', 'Sun', 'Bread'));
    expect(await line('alice')).toEqual({ by: ['Mira'], others: false, did: 'added', n: 1 });
  });
});

describe('the switch', () => {
  it('is each person’s own; switched on again it begins anew', async () => {
    await give('mira', 'edit');
    await give('zoe', 'view');
    for (const who of ['alice', 'zoe']) await visit(who);
    expect((await turn('zoe', false)).body).toEqual({ on: false });
    await change('mira', things('Milk', 'Bread'));
    expect(await news('zoe')).toEqual({ on: false });
    expect(await line('alice')).toBeDefined();
    expect((await turn('zoe', true)).body).toEqual({ on: true });
    expect(await news('zoe')).toEqual({ on: true });
    await change('mira', things('Milk', 'Bread', 'Eggs'));
    expect((await turn('zoe', true)).status).toBe(200);
    expect(await line('zoe')).toEqual({ by: ['Mira'], others: false, did: 'added', n: 1 });
  });

  it('a tile without it, one that is not shared and one that does not exist answer alike', async () => {
    const answers = [await turn('alice', false), await turn('zoe', false), await turn('zoe', false, '@alice/ghost'), await turn('zoe', false, '@nobody/todo'), await turn('zoe', false, 'ghost')];
    for (const res of answers) expect([res.status, res.text]).toEqual([404, answers[0]!.text]);
    expect(looks()).toEqual([]);
  });
});

describe('what goes with it', () => {
  it('a share that ended and was given again begins anew, its switch too; the owner’s goes with the last editor', async () => {
    await give('mira', 'edit');
    await give('zoe', 'view');
    for (const who of ['alice', 'mira', 'zoe']) await visit(who);
    await turn('zoe', false);
    expect(looks().map((row) => row.person)).toEqual(['alice', 'mira', 'zoe']);
    await take('zoe');
    expect(looks().map((row) => row.person)).toEqual(['alice', 'mira']);
    await change('mira', things('Milk', 'Bread'));
    await give('zoe', 'view');
    expect(await news('zoe')).toEqual({ on: true });
    await give('mira', 'view');
    expect(looks().map((row) => row.person)).toEqual(['mira', 'zoe']);
    expect((await visit('alice')).widgets.todo!.news).toBeUndefined();
  });

  it('a member taken off a list, one who left, and a tile that left the board', async () => {
    const { id } = (await world.api<{ id: string }>('POST', '/api/lists', { as: 'alice', body: { name: 'Family' } })).body;
    for (const who of ['mira', 'theo', 'zoe']) await world.api('PUT', `/api/lists/${id}/members/${who}`, { as: 'alice' });
    expect((await world.api('PUT', '/api/shares/todo', { as: 'alice', body: { lists: [{ id, access: 'edit' }], instance: false } })).status).toBe(200);
    for (const who of ['mira', 'theo', 'zoe']) await visit(who);
    expect(looks()).toHaveLength(4);
    expect((await world.api('DELETE', `/api/lists/${id}/members/mira`, { as: 'alice' })).status).toBe(200);
    expect((await world.api('DELETE', `/api/lists/${id}/members/theo`, { as: 'theo' })).status).toBe(200);
    expect(looks().map((row) => row.person)).toEqual(['alice', 'zoe']);
    await publish('alice', { chores: PEOPLE });
    expect(looks()).toEqual([]);
  });

  it('an account that is deleted, whoever’s it was, and an archive that replaces the owner’s board', async () => {
    await give('mira', 'edit');
    await give('zoe', 'view');
    for (const who of ['alice', 'mira', 'zoe']) await visit(who);
    await change('mira', things('Milk', 'Bread'));
    const remove = async (handle: string) => {
      expect(await runDeleteAccount([handle], world.hub.config, { out: () => {}, err: () => {}, in: () => `${handle}\n` }, { waitMs: 5_000, pollMs: 20 })).toBe(0);
      await server().deletions.settled();
    };
    await remove('zoe');
    expect(looks().map((row) => row.person)).toEqual(['alice', 'mira']);
    const { archive } = await exportAccountArchive(server().db, world.hub.context.accountFiles, world.dataDir, idFor('alice'), { withTokens: true, withLogins: true });
    expect(JSON.stringify(archive)).not.toContain('looked_at');
    await importAccountArchive(server().db, world.hub.context.accountFiles, world.dataDir, idFor('alice'), archive, { replace: true });
    expect(looks()).toEqual([]);
    await publish('alice', { todo: TODO });
    await give('mira', 'edit');
    for (const who of ['alice', 'mira']) await visit(who);
    expect(looks()).toHaveLength(2);
    await remove('alice');
    expect(looks()).toEqual([]);
  });
});
