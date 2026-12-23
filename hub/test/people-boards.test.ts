// A tile that knows its people, on the kinds of board and account: whose page a tile is, recorded
// before the board that holds a taken copy can be seen with the switch offered, on a board the hub
// edits and on a workspace's; a suspended account among a tile's people and as its owner; and a board
// that lives on the hub: the switch offered there, a tile removed and brought back, and a kept state
// restored.

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { seedHubBoard } from '../src/hub-board.ts';
import { idFor, removeTempDirs, waitFor } from './helpers.ts';
import { createWorld, type World } from './world.ts';

const STARTER = 'st_who-does-what';
const NAME = 'who-does-what';

let world: World | null = null;
afterEach(async () => {
  await world?.close();
  world = null;
});
afterAll(removeTempDirs);

const server = (w: World) => w.hub.context.server!;

async function hubAccount(w: World, handle: string): Promise<void> {
  w.addUser(handle);
  server(w).accounts.setWorkspaceMode(idFor(handle), 'hub');
  await seedHubBoard(w.hub.context, idFor(handle), 'en');
}

const starterVersion = async (w: World, handle: string) => (await w.api('GET', `/api/library/${STARTER}?lang=en`, { as: handle })).body.version as number;

/** Alice's list "Family" with Bob and Carol. */
async function family(w: World): Promise<string> {
  const made = await w.api('POST', '/api/lists', { as: 'alice', body: { name: 'Family' } });
  expect(made.status).toBe(201);
  for (const member of ['bob', 'carol']) expect((await w.api('PUT', `/api/lists/${made.body.id}/members/${member}`, { as: 'alice' })).status).toBe(200);
  return made.body.id as string;
}

const share = (w: World, list: string, people?: boolean) =>
  w.api('PUT', `/api/shares/${NAME}`, { as: 'alice', body: { lists: [{ id: list, access: 'edit' }], instance: false, ...(people === undefined ? {} : { people }) } });
const answer = (w: World, person: string, value: 'yes' | 'no') => w.api('PUT', `/api/people/alice/${NAME}/answer`, { as: person, body: { answer: value } });
const tile = (w: World, person: string) => w.api('GET', `/api/people/alice/${NAME}`, { as: person });

describe('the record of whose page it is comes before the switch can be turned on for the copy', () => {
  it('on a board the hub edits, the take writes the record before the board that holds the copy can be seen', async () => {
    world = await createWorld();
    await hubAccount(world, 'alice');
    for (const handle of ['bob', 'carol']) world.addUser(handle);
    // What the record says at the moment each view of the board is swapped in, and so can be seen
    // (a view's new folder is written whole, then swapped in; `beforeSwap` is that moment).
    const seen: (string | null)[] = [];
    const snapshots = server(world).snapshots;
    const patch = snapshots.patch.bind(snapshots);
    vi.spyOn(snapshots, 'patch').mockImplementation((user, view, upload, changes, options = {}) =>
      patch(user, view, upload, changes, {
        ...options,
        beforeSwap: () => {
          options.beforeSwap?.();
          seen.push(server(world!).people.origin(idFor('alice'), NAME)?.ref ?? null);
        },
      }),
    );
    const take = await world.api('POST', `/api/library/${STARTER}/take`, { as: 'alice', body: { version: await starterVersion(world, 'alice'), place: true } });
    expect(take.status).toBe(202);
    expect(take.body.widget).toBe(NAME);
    // Both views that hold the copy were written with the record there already.
    expect(seen).toEqual([STARTER, STARTER]);
    // And so the switch is on for the starter's page at once, and stays.
    const list = await family(world);
    expect((await share(world, list, true)).status).toBe(200);
    expect(server(world).people.switched(idFor('alice'), NAME)?.author).toBe(`starter:${STARTER}`);
  });

  it('on a workspace\'s board, the switch waits while the take waits for the runner, then holds; it does not end by itself', async () => {
    world = await createWorld({ triggerTimeoutMs: 60_000 });
    for (const handle of ['alice', 'bob', 'carol']) world.addUser(handle);
    const runner = await world.runner('alice');
    const list = await family(world);
    const take = await world.api('POST', `/api/library/${STARTER}/take`, { as: 'alice', body: { version: await starterVersion(world, 'alice'), place: true } });
    expect(take.status).toBe(202);
    const trigger = await waitFor(() => runner.events.map((e) => e.data as Record<string, any>).find((t) => t?.type === 'library-take'));
    // The runner commits and sends its board up before it answers: the board shows the copy.
    const files: Record<string, string> = {
      'board.json': JSON.stringify({ version: 1, title: 'Home', pinned: [{ widget: NAME, x: 0, y: 0, w: 4, h: 4 }] }),
      'theme.json': JSON.stringify({ version: 1 }),
    };
    for (const file of trigger.files as { path: string; content: string }[]) files[`widgets/${NAME}/${file.path}`] = file.content;
    const upload = async () => {
      for (const view of ['published', 'draft']) expect((await world!.api('PUT', `/api/workspace/snapshot/${view}`, { token: 'alice', body: { commit: 'abc1234', files } })).status).toBe(200);
    };
    await upload();
    expect((await share(world, list)).status).toBe(200);
    const early = await share(world, list, true);
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('people_wait');
    expect(server(world).people.switched(idFor('alice'), NAME)).toBeNull();
    // The answer lands, and with it the record, in the same turn.
    expect((await world.api('POST', `/api/workspace/triggers/${trigger.id}/result`, { token: 'alice', body: { ok: true, widget: NAME } })).status).toBe(200);
    expect(server(world).people.origin(idFor('alice'), NAME)?.ref).toBe(STARTER);
    expect((await share(world, list, true)).status).toBe(200);
    expect(server(world).people.switched(idFor('alice'), NAME)?.author).toBe(`starter:${STARTER}`);
    // The runner's next upload of the same page keeps it on.
    await upload();
    expect(server(world).people.switched(idFor('alice'), NAME)).not.toBeNull();
  });
});

describe('a suspended account is among nobody\'s people, and nothing of it is deleted', () => {
  async function chores(w: World): Promise<string> {
    for (const handle of ['alice', 'bob', 'carol']) w.addUser(handle);
    const files: Record<string, string> = {
      'board.json': JSON.stringify({ version: 1, title: 'Home', pinned: [{ widget: NAME, x: 0, y: 0, w: 4, h: 4 }] }),
      'theme.json': JSON.stringify({ version: 1 }),
      [`widgets/${NAME}/widget.json`]: JSON.stringify({ version: 1, title: 'Chores', people: true }),
      [`widgets/${NAME}/index.html`]: '<!doctype html><p>chores</p>',
    };
    for (const view of ['published', 'draft']) expect((await w.api('PUT', `/api/workspace/snapshot/${view}`, { token: 'alice', body: { commit: 'abc1234', files } })).status).toBe(200);
    const list = await family(w);
    expect((await share(w, list, true)).status).toBe(200);
    return list;
  }

  it('a suspended member is given to nobody, their marks and writes tell nothing, they are not counted, and all of it comes back with them', async () => {
    world = await createWorld();
    const list = await chores(world);
    for (const person of ['bob', 'carol']) expect((await answer(world, person, 'yes')).status).toBe(200);
    expect((await world.api('PUT', `/api/people/alice/${NAME}/marks`, { as: 'bob', body: { key: 'bins', value: { text: 'Bins' } } })).status).toBe(200);
    expect((await world.api('PUT', `/api/shared/alice/${NAME}/data`, { as: 'bob', body: { items: ['bins'] } })).status).toBe(200);
    const bobId = server(world).people.answers(idFor('alice'), NAME).get(idFor('bob'))!.tileId;
    expect((await tile(world, 'carol')).body.people.map((p: { name: string }) => p.name)).toContain('Bob Example');

    server(world).accounts.setSuspended(idFor('bob'), true);
    const seen = (await tile(world, 'carol')).body;
    expect(seen.people.map((p: { name: string }) => p.name)).toEqual(['Carol Example']);
    expect(seen.marks).toEqual({});
    expect((await world.api('GET', `/api/data/${NAME}`, { as: 'alice' })).body.by).toBeNull();
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.widgets[NAME].people.others).toBe(1);
    // A change of the audience meanwhile deletes nothing of Bob's.
    expect((await share(world, list)).status).toBe(200);
    expect(server(world).people.answer(idFor('alice'), NAME, idFor('bob'))).toBe('yes');
    expect(server(world).people.marks(idFor('alice'), NAME, undefined, idFor('bob'))).toHaveLength(1);

    server(world).accounts.setSuspended(idFor('bob'), false);
    world.session('bob');
    const back = (await tile(world, 'carol')).body;
    expect(back.people.map((p: { id: string; name: string }) => [p.name, p.id])).toContainEqual(['Bob Example', bobId]);
    expect(Object.keys(back.marks)).toEqual(['bins']);
    expect((await world.api('GET', `/api/data/${NAME}`, { as: 'alice' })).body.by).toEqual({ id: bobId, name: 'Bob Example' });
  });

  it('a suspended owner\'s tile asks nobody: no step, no answer, nothing given, nothing in the settings', async () => {
    world = await createWorld();
    await chores(world);
    expect((await answer(world, 'bob', 'yes')).status).toBe(200);
    server(world).accounts.setSuspended(idFor('alice'), true);
    expect((await tile(world, 'bob')).status).toBe(404);
    expect((await answer(world, 'carol', 'yes')).status).toBe(404);
    expect((await world.api('PUT', `/api/people/alice/${NAME}/marks`, { as: 'bob', body: { key: 'k' } })).status).toBe(404);
    expect((await world.api('GET', '/api/me/people', { as: 'bob' })).body.answers).toEqual([]);
    expect(JSON.stringify((await world.api('GET', '/api/shared', { as: 'carol' })).body)).not.toContain(NAME);
    // Nothing deleted: lifted, it is as it was.
    server(world).accounts.setSuspended(idFor('alice'), false);
    expect((await world.api('GET', '/api/me/people', { as: 'bob' })).body.answers).toHaveLength(1);
    expect((await tile(world, 'bob')).body.me).not.toBeNull();
  });
});

describe('a tile that knows its people on a board that lives on the hub', () => {
  async function takenAndShared(w: World): Promise<string> {
    await hubAccount(w, 'alice');
    for (const handle of ['bob', 'carol']) w.addUser(handle);
    expect((await w.api('POST', `/api/library/${STARTER}/take`, { as: 'alice', body: { version: await starterVersion(w, 'alice'), place: true } })).status).toBe(202);
    const list = await family(w);
    expect((await share(w, list, true)).status).toBe(200);
    expect((await answer(w, 'bob', 'yes')).status).toBe(200);
    expect((await w.api('PUT', `/api/people/alice/${NAME}/marks`, { as: 'bob', body: { key: 'bins' } })).status).toBe(200);
    expect((await w.api('PUT', `/api/shared/alice/${NAME}/data`, { as: 'bob', body: { items: ['bins'] } })).status).toBe(200);
    expect((await w.hub.context.store.get(idFor('alice'), NAME))?.by).toBe(idFor('bob'));
    return list;
  }

  it('the switch is offered for a tile made for it without a workspace: it needs nothing of one', async () => {
    world = await createWorld();
    await takenAndShared(world);
    const board = (await world.api('GET', '/api/board', { as: 'alice' })).body;
    // A starter is the server's own: offered, and naming no author.
    expect(board.widgets[NAME].peopleOffer).toEqual({});
    expect(board.widgets[NAME].people).toMatchObject({ answer: null, others: 2 });
    expect((await tile(world, 'bob')).body.marks.bins).toHaveLength(1);
  });

  it('a tile removed ends its switch and leaves no name; brought back, it has no switch, and its record says whose page it is', async () => {
    world = await createWorld();
    const list = await takenAndShared(world);
    expect((await world.api('DELETE', `/api/widgets/${NAME}`, { as: 'alice' })).status).toBe(202);
    expect(server(world).people.switched(idFor('alice'), NAME)).toBeNull();
    expect(server(world).people.answersOf(idFor('bob'))).toEqual([]);
    // Its data stays 7 days, without Bob's name.
    expect((await world.hub.context.store.get(idFor('alice'), NAME))?.json).toContain('bins');
    expect((await world.hub.context.store.get(idFor('alice'), NAME))?.by).toBeNull();
    const history = (await world.api('GET', '/api/history', { as: 'alice' })).body;
    expect((await world.api('POST', `/api/widgets/${NAME}/history/restore`, { as: 'alice', body: { sha: history.removedWidgets[NAME].removed } })).status).toBe(202);
    expect(server(world).people.switched(idFor('alice'), NAME)).toBeNull();
    expect((await world.api('GET', '/api/board', { as: 'alice' })).body.widgets[NAME].peopleOffer).toEqual({});
    expect((await share(world, list, true)).status).toBe(200);
    expect(server(world).people.switched(idFor('alice'), NAME)?.author).toBe(`starter:${STARTER}`);
  });

  it('a kept state restored: the same page keeps its switch; a state without the tile ends it and leaves no name', async () => {
    world = await createWorld();
    await takenAndShared(world);
    const history = (await world.api('GET', '/api/history', { as: 'alice' })).body;
    const [taken, initial] = history.commits as { sha: string; message: string }[];
    expect(taken!.message).toBe(`Add widgets/${NAME}/ from the library`);
    const theme = { version: 1, mode: 'dark', style: 'soft', accent: '#2f9e44', radius: 16, font: 'rounded', fontSize: 'medium', density: 'comfortable' };
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: theme })).status).toBe(202);
    expect((await world.api('POST', '/api/history/restore', { as: 'alice', body: { sha: taken!.sha } })).status).toBe(202);
    expect(server(world).people.switched(idFor('alice'), NAME)?.author).toBe(`starter:${STARTER}`);
    expect((await world.hub.context.store.get(idFor('alice'), NAME))?.by).toBe(idFor('bob'));
    expect((await world.api('POST', '/api/history/restore', { as: 'alice', body: { sha: initial!.sha } })).status).toBe(202);
    expect(server(world).people.switched(idFor('alice'), NAME)).toBeNull();
    expect((await world.hub.context.store.get(idFor('alice'), NAME))?.by).toBeNull();
  });
});

describe('a tile in a folder knows its people as any tile does', () => {
  const CHORES = { version: 1, title: 'Chores', people: true };
  const page = '<!doctype html><p>x</p>';
  /** Alice's board with chores in a folder (led by `plain`, or made by the page), or chores on the board itself. */
  async function upload(w: World, mode: 'cover' | 'page-made' | 'board'): Promise<void> {
    const pinned =
      mode === 'board'
        ? [
            { widget: 'plain', x: 0, y: 0, w: 4, h: 4 },
            { widget: NAME, x: 4, y: 0, w: 4, h: 4 },
          ]
        : [{ folder: 'home', groupTitle: 'Home', ...(mode === 'cover' ? { cover: 'plain' } : {}), x: 0, y: 0, w: 4, h: 4, subTiles: [{ widget: 'plain', x: 0, y: 0, w: 4, h: 4 }, { widget: NAME, x: 4, y: 0, w: 4, h: 4 }] }];
    const files: Record<string, string> = {
      'board.json': JSON.stringify({ version: 1, title: 'Home', pinned }),
      'theme.json': JSON.stringify({ version: 1 }),
      [`widgets/${NAME}/widget.json`]: JSON.stringify(CHORES),
      [`widgets/${NAME}/index.html`]: page,
      'widgets/plain/widget.json': JSON.stringify({ version: 1, title: 'Plain' }),
      'widgets/plain/index.html': page,
    };
    for (const view of ['published', 'draft']) expect((await w.api('PUT', `/api/workspace/snapshot/${view}`, { token: 'alice', body: { commit: 'abc1234', files } })).status).toBe(200);
  }

  it('the switch, the step and the marks hold for a tile in a folder, and stay when it moves between folders and the board', async () => {
    world = await createWorld();
    for (const handle of ['alice', 'bob', 'carol']) world.addUser(handle);
    await upload(world, 'cover');
    const list = await family(world);
    const board = async () => (await world!.api('GET', '/api/board', { as: 'alice' })).body;
    expect((await board()).problems.filter((p: { level: string }) => p.level === 'error')).toEqual([]);
    expect((await board()).widgets[NAME].peopleOffer).toEqual({});
    expect((await share(world, list, true)).status).toBe(200);
    // The owner's step, for the tile in a folder as for any tile.
    expect((await board()).widgets[NAME].people).toEqual({ answer: null, others: 2 });
    expect((await answer(world, 'alice', 'yes')).status).toBe(200);
    expect((await answer(world, 'bob', 'yes')).status).toBe(200);
    expect((await world.api('PUT', `/api/people/alice/${NAME}/marks`, { as: 'bob', body: { key: 'bins' } })).status).toBe(200);
    for (const mode of ['page-made', 'board', 'cover'] as const) {
      await upload(world, mode);
      expect(server(world).people.switched(idFor('alice'), NAME), mode).not.toBeNull();
      expect((await board()).widgets[NAME].people, mode).toMatchObject({ answer: 'yes', others: 2 });
      expect(Object.keys((await tile(world, 'carol')).body.marks), mode).toEqual(['bins']);
    }
  });

  it('someone else\'s tile that knows its people, in a folder of the person\'s own board, gives them the step', async () => {
    world = await createWorld();
    for (const handle of ['alice', 'bob', 'carol']) world.addUser(handle);
    await upload(world, 'board');
    const list = await family(world);
    expect((await share(world, list, true)).status).toBe(200);
    const files: Record<string, string> = {
      'board.json': JSON.stringify({
        version: 1,
        title: 'Bob',
        pinned: [{ folder: 'mine', groupTitle: 'Mine', cover: 'mine', x: 0, y: 0, w: 4, h: 4, subTiles: [{ widget: 'mine', x: 0, y: 0, w: 4, h: 4 }, { widget: `@alice/${NAME}`, x: 4, y: 0, w: 4, h: 4 }] }],
      }),
      'theme.json': JSON.stringify({ version: 1 }),
      'widgets/mine/widget.json': JSON.stringify({ version: 1, title: 'Mine' }),
      'widgets/mine/index.html': page,
    };
    for (const view of ['published', 'draft']) expect((await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: 'bob', body: { commit: 'abc1234', files } })).status).toBe(200);
    const bobs = (await world.api('GET', '/api/board', { as: 'bob' })).body;
    expect(bobs.widgets[`@alice/${NAME}`].people).toMatchObject({ answer: null, others: 2 });
    // Nothing of Bob's folder reaches Alice or her tile.
    expect(JSON.stringify((await world.api('GET', '/api/board', { as: 'alice' })).body)).not.toContain('Mine');
  });
});
