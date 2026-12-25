// A tile that knows its people: whose page it is. The owner is told before they switch it on and each person
// before they answer, by the server's own record of what was taken and published, never by what the page says
// of itself; and the switch holds for that page alone. And where the tile lies: on a board that the server
// keeps, whose tiles can be removed, brought back and set back, and in folders.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codeOf } from '../support/asks-world.ts';
import { boardOf, publish } from '../support/board.ts';
import { newSource, Receiving, type Sent } from '../support/from-others.ts';
import { take } from '../support/hub-board.ts';
import { Library, tally } from '../support/library.ts';
import { CHORES, filesOf, Knowing, PLAIN } from '../support/people-world.ts';
import { boardWith } from '../support/shares.ts';
import { createWorld, type World } from '../support/world.ts';

/** A tile that the server brings itself and that knows its people. */
const STARTER = { entry: 'st_who-does-what', name: 'who-does-what' };
const UNKNOWN = { kind: 'unknown' };

let world: World;
let tile: Knowing;

beforeEach(async () => {
  world = await createWorld();
  tile = await Knowing.people(world);
});
afterEach(() => world.close());

/** Whose page the owner is told a tile is, before it is switched on and, once it is, with their own step. */
const told = async (name = tile.name) => {
  const { peopleOffer, people } = (await tile.owners()).widgets[name]!;
  return { offered: peopleOffer, asked: people && people.author };
};
/** The workspace uploads its board with the tile as it was sent, or as `changed` makes it. */
const upload = (files: Record<string, string>, changed: Record<string, unknown> = {}) => {
  const at = `widgets/${tile.name}/widget.json`;
  return publish(world, 'alice', { 'board.json': boardWith(tile.name), ...files, [at]: JSON.stringify({ ...JSON.parse(files[at]!), ...changed }) });
};
const arrives = async (sent: Sent) => {
  await upload(sent.files);
  await sent.has();
};
const ended = async () => [await tile.knows(), (await tile.log('alice'))[0]!.changeSaid!.code];
const ENDED = [false, 'share.people_ended_page'];

describe('whose page it is', () => {
  it('is whoever offered it when it was taken from the library, whatever the page says; and unknown when nobody took it', async () => {
    await world.addUser('mallory', 'Mallory Real');
    const { id: entry } = await new Library(world).offer('mallory', 'chores', tally({}, CHORES));
    const sent = await (await Receiving.of(world, 'alice')).take(entry, 'chores');
    await arrives(sent);
    // The page says of itself that it is a friend's, and a copy of it says that it came from elsewhere.
    const from = { entry, version: 1, by: 'A Friend' };
    const copy = { ...sent.files, ...filesOf({ copied: { ...CHORES, from: { ...from, entry: 'le_BBBBBBBBBBBB' } } }), 'board.json': boardWith('chores', 'copied') };
    await upload(copy, { from });
    const mallory = { kind: 'gallery', name: 'Mallory Real' };
    expect([await told(), await told('copied')]).toEqual([{ offered: { author: mallory } }, { offered: { author: UNKNOWN } }]);
    await tile.switch(true);
    expect(await told()).toMatchObject({ asked: mallory });
    expect((await tile.shownTo('bob'))[0]!.people!.author).toEqual(mallory);
  });

  it('is nobody’s to name for the owner’s own, and for one that the server brings itself', async () => {
    await tile.board({ chores: CHORES });
    expect(await told()).toEqual({ offered: {} });
    tile.name = STARTER.name;
    await arrives(await (await Receiving.of(world, 'alice')).take(STARTER.entry, STARTER.name));
    expect(await told()).toEqual({ offered: {} });
  });

  it('is known before it can be switched on: while the workspace has a tile and did not say so, the switch waits, for one taken and for one published', async () => {
    const workspace = await Receiving.of(world, 'alice');
    const { token } = await newSource(world, 'alice', 'family-repo', 'chores');
    for (const [name, comes] of [[STARTER.name, () => workspace.take(STARTER.entry, STARTER.name)], ['chores', () => workspace.published(token, 'chores', CHORES)]] as const) {
      tile.name = name;
      const sent = await comes();
      await upload(sent.files);
      await tile.switch(false);
      const early = await tile.trySwitch(true);
      expect([early.status, codeOf(early), await tile.knows()], name).toEqual([409, 'people_wait', false]);
      await sent.has();
      await tile.switch(true);
      await upload(sent.files);
      expect(await tile.knows(), name).toBe(true);
    }
  });
});

describe('the switch is for that page', () => {
  it('and stays when the owner’s own builder changes it, and ends, with the answers, when it says that it came from elsewhere or no longer asks', async () => {
    await tile.board({ chores: CHORES, plain: PLAIN });
    for (const page of [{ ...CHORES, from: { entry: 'le_BBBBBBBBBBBB', version: 1, by: 'Mallory' } }, PLAIN]) {
      await tile.board({ chores: CHORES });
      await tile.switch(true);
      await tile.answer('bob', 'yes');
      await tile.board({ chores: { ...CHORES, title: 'Chores, edited' } });
      expect([await tile.knows(), (await tile.state('bob')).me]).toEqual([true, expect.any(String)]);
      await tile.board({ chores: page });
      expect([await ended(), await tile.answers('bob')]).toEqual([ENDED, []]);
    }
  });

  it('and ends when another source publishes the tile, also one of the same name', async () => {
    const workspace = await Receiving.of(world, 'alice');
    const first = await newSource(world, 'alice', 'family-repo', 'chores');
    await arrives(await workspace.published(first.token, 'chores', CHORES));
    await tile.switch(true);
    expect(await told()).toMatchObject({ asked: { kind: 'source', name: 'family-repo' } });
    // Its next version is still its page.
    await arrives(await workspace.published(first.token, 'chores', { ...CHORES, title: 'Chores, better' }, 'v2'));
    expect(await tile.knows()).toBe(true);
    expect((await world.api('DELETE', `/api/sources/${first.id}`, { as: 'alice' })).status).toBe(200);
    const second = await newSource(world, 'alice', 'family-repo', 'chores');
    const sent = await workspace.published(second.token, 'chores', CHORES, 'v3');
    await arrives(sent);
    // From then on it is given nobody, and the switch is off once the board is looked at again.
    expect((await tile.tryState('bob')).status).toBe(404);
    await upload(sent.files);
    expect(await ended()).toEqual(ENDED);
  });
});

describe('on a board that the server keeps', () => {
  /** Alice took the starter; it is shared and knows its people, and Bob said yes, marked and changed it. */
  beforeEach(async () => {
    await world.workspace('alice', 'hub');
    tile.name = await take(world, 'alice', STARTER.entry);
    await tile.switch(true);
    await tile.answer('bob', 'yes');
    await tile.mark('bob', 'bins');
    await tile.writes('bob', { items: ['bins'] });
  });
  const history = async () => (await world.api('GET', '/api/history', { as: 'alice' })).body;
  const restores = async (path: string, sha: string) => expect((await world.api('POST', path, { as: 'alice', body: { sha } })).status).toBe(202);
  const contents = async () => (await world.api('GET', `/api/data/${tile.name}`, { as: 'alice' })).body;
  /** The person whom the disk still names as the tile's last writer. */
  const writer = async () => {
    await world.settled();
    return world.file('alice').writerOf(tile.name);
  };

  it('a tile taken from the server’s own knows its people at once, and needs no workspace for it', async () => {
    expect((await tile.owners()).widgets[tile.name]).toMatchObject({ peopleOffer: {}, people: { answer: null, others: 2 } });
    expect((await tile.state('carol')).marks.bins).toHaveLength(1);
  });

  it('one that is removed leaves no name; brought back with its contents, it is as one that never knew its people, and may again', async () => {
    expect((await world.api('DELETE', `/api/widgets/${tile.name}`, { as: 'alice' })).status).toBe(202);
    expect([await tile.answers('bob'), await writer()]).toEqual([[], null]);
    await restores(`/api/widgets/${tile.name}/history/restore`, (await history()).removedWidgets[tile.name].removed);
    expect([await contents(), await tile.knows(), await told()]).toEqual([expect.objectContaining({ data: { items: ['bins'] }, by: null }), false, { offered: {} }]);
    await tile.switch(true);
    expect(await tile.state('bob')).toEqual({ people: [], me: null, marks: {} });
  });

  it('the board set back keeps the switch of a tile that is the same page there, and ends it where the tile is not on it', async () => {
    const [taken, initial] = (await history()).commits as { sha: string; message: string }[];
    expect(taken!.message).toBe(`Add widgets/${tile.name}/ from the library`);
    const dark = { version: 1, mode: 'dark', style: 'soft', accent: '#2f9e44', radius: 16, font: 'rounded', fontSize: 'medium', density: 'comfortable' };
    expect((await world.api('PUT', '/api/theme', { as: 'alice', body: dark })).status).toBe(202);
    await restores('/api/history/restore', taken!.sha);
    expect([await tile.knows(), (await contents()).by]).toEqual([true, { id: await tile.idOf('bob'), name: 'Bob Brother' }]);
    await restores('/api/history/restore', initial!.sha);
    expect([await tile.knows(), await writer()]).toEqual([false, null]);
  });
});

describe('in a folder', () => {
  const at = (widget: string, x: number) => ({ widget, x, y: 0, w: 4, h: 4 });
  const folder = (...tiles: string[]) => ({ folder: 'home', groupTitle: 'Home', x: 0, y: 0, w: 4, h: 4, subTiles: tiles.map((name, i) => at(name, i * 4)) });
  const board = (...pinned: unknown[]) => JSON.stringify({ version: 1, title: 'Board', pinned });
  const uploads = (boardJson: string) => publish(world, 'alice', { ...filesOf({ chores: CHORES, plain: PLAIN }), 'board.json': boardJson });

  it('a tile knows its people as on the board, and still does when it moves between folders and the board', async () => {
    const led = board({ ...folder('plain', 'chores'), cover: 'plain' });
    await uploads(led);
    expect((await tile.owners()).problems.filter(({ level }) => level === 'error')).toEqual([]);
    await tile.switch(true);
    expect((await tile.owners()).widgets.chores).toMatchObject({ peopleOffer: {}, people: { answer: null, others: 2 } });
    for (const person of ['alice', 'bob']) await tile.answer(person, 'yes');
    await tile.mark('bob', 'bins');
    for (const boardJson of [board(folder('plain', 'chores')), board(at('plain', 0), at('chores', 4)), led]) {
      await uploads(boardJson);
      expect([(await tile.owners()).widgets.chores!.people, Object.keys((await tile.state('carol')).marks)], boardJson).toEqual([{ answer: 'yes', others: 2 }, ['bins']]);
    }
  });

  it('of the person’s own, somebody else’s tile asks them as on the board, and its owner learns nothing of the folder', async () => {
    await uploads(boardWith('chores', 'plain'));
    await tile.switch(true);
    const files = { ...filesOf({ mine: PLAIN }), 'board.json': board({ ...folder('mine', '@alice/chores'), groupTitle: 'Secret folder' }) };
    await publish(world, 'bob', files);
    expect((await boardOf(world, 'bob', files)).widgets['@alice/chores']!.people).toMatchObject({ answer: null, others: 2 });
    await tile.answer('bob', 'yes');
    expect(JSON.stringify([await tile.owners(), await tile.state('alice')])).not.toContain('Secret folder');
  });
});
