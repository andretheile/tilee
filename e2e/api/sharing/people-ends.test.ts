// A tile that knows its people: what is left of somebody whom it no longer knows. Nobody's name stands at a
// change of theirs that was made without a yes, or whose yes ended since; and with the share, the list, the
// tile or the account go the answers and the marks. A suspended account is away, and nothing of it is lost.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDeletingWorld, deleted } from '../support/deletions.ts';
import { PASSWORD } from '../support/mail-world.ts';
import { idFor } from '../support/numbers.ts';
import { CHORES, Knowing, PLAIN } from '../support/people-world.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World;
let tile: Knowing;

beforeEach(async () => {
  world = await createWorld();
  tile = await Knowing.shared(world);
});
afterEach(() => world.close());

/**
 * The person whom the disk still names as the tile's last writer. The server takes a name out before it answers anything
 * more from the owner's file, so it is asked for something of it first.
 */
async function kept(): Promise<string | null> {
  await world.api('GET', '/api/data/chores', { as: 'alice' });
  return ['alice', 'bob', 'carol'].find((person) => idFor(person) === world.file('alice').writerOf('chores')) ?? null;
}
/** A page of an entry of a gallery that this server never gave to Alice. */
const FROM_ELSEWHERE = { ...CHORES, from: { entry: 'le_BBBBBBBBBBBB', version: 1, by: 'Mallory' } };
const people = async (as = 'alice') => (await tile.state(as)).people.map(({ name }) => name);

describe('who changed the tile', () => {
  it('is nobody when a person did not say yes: a later yes, the switch off or leaving the list never names them for it', async () => {
    for (const [person, answer] of [['alice', 'yes'], ['carol', 'yes'], ['bob', 'no']] as const) await tile.answer(person, answer);
    const page = await tile.page('carol');
    expect(await tile.writes('bob', { items: ['made while unnamed'] })).toBeNull();
    await world.caughtUp();
    expect(page().find(({ event }) => event === 'shared-data')!.data).toMatchObject({ by: null });
    const nobody = async (when: string) => expect([await tile.by('alice'), await tile.by('carol'), await kept()], when).toEqual([null, null, null]);
    await nobody('at once');
    await tile.answer('bob', 'yes');
    await nobody('after a yes');
    await tile.switch(false);
    await nobody('switched off');
    await tile.switch(true);
    await tile.answer('bob', 'no');
    await tile.writes('bob', { items: ['again unnamed'] });
    await tile.tryTakeOff('bob', tile.family, 'bob');
    expect(await tile.by('alice')).toBeNull();
  });

  it('is told by the tile’s own number for them once they said yes; a tile that does not know its people names its editors by handle', async () => {
    await tile.share('alice', { lists: [[tile.family, 'edit']] }, 'plain');
    await tile.answer('bob', 'yes');
    const bob = { id: await tile.idOf('bob'), name: 'Bob Brother' };
    expect(await tile.writes('bob', { items: [2] })).toEqual(bob);
    expect(await tile.by('carol')).toEqual(bob);
    await tile.writes('carol', { n: 1 }, 'plain');
    expect(await tile.by('bob', 'plain')).toEqual({ id: 'carol', name: 'Carol Cousin' });
  });

  it('is nobody any more after a no, also after a later yes and once the owner switches it off; the contents stay', async () => {
    await tile.answer('bob', 'yes');
    await tile.writes('bob', { items: ['bins'] });
    expect(await kept()).toBe('bob');
    const contents = async () => {
      const { data, updatedAt } = (await world.api('GET', '/api/data/chores', { as: 'alice' })).body;
      return { data, updatedAt };
    };
    const before = await contents();
    await tile.answer('bob', 'no');
    expect([await kept(), await contents(), await tile.by('carol')]).toEqual([null, before, null]);
    await tile.answer('bob', 'yes');
    expect(await tile.by('carol')).toBeNull();
    await tile.switch(false);
    expect([await tile.by('alice'), await tile.by('carol')]).toEqual([null, null]);
  });

  it('is nobody any more once the owner switches it off, the person leaves the list, or the switch ends by itself', async () => {
    const writes = async (person: string) => {
      await tile.answer(person, 'yes');
      await tile.writes(person, { by: person });
      expect(await kept()).toBe(person);
    };
    const nobody = async (when: string) => expect([await kept(), await tile.by('alice')], when).toEqual([null, null]);
    await writes('bob');
    await tile.switch(false);
    await nobody('switched off');
    await tile.switch(true);
    await writes('carol');
    await tile.tryTakeOff('carol', tile.family, 'carol');
    await nobody('off the list');
    await writes('bob');
    await tile.board({ chores: FROM_ELSEWHERE, plain: PLAIN });
    expect(await tile.knows()).toBe(false);
    await nobody('another page');
    // Without the switch, a change is its editor's, by handle.
    expect(await tile.writes('bob', { items: [4] })).toEqual({ id: 'bob', name: 'Bob Brother' });
  });

  it('stays who it was when somebody else’s yes ends', async () => {
    for (const person of ['bob', 'carol']) await tile.answer(person, 'yes');
    await tile.writes('carol', { items: ['carol'] });
    await tile.answer('bob', 'no');
    expect([await kept(), await tile.by('alice')]).toEqual(['carol', { id: await tile.idOf('carol'), name: 'Carol Cousin' }]);
  });
});

describe('answers and marks go', () => {
  it('with a person who leaves or is taken off, a list that is taken off the tile, and one that is deleted', async () => {
    for (const person of ['alice', 'bob', 'carol']) await tile.answer(person, 'yes');
    for (const person of ['bob', 'carol']) await tile.mark(person, 'bins');
    const page = await tile.page('bob');
    await tile.tryTakeOff('bob', tile.family, 'bob');
    await world.caughtUp();
    expect(page().some(({ event }) => event === 'people')).toBe(true);
    expect((await tile.tryState('bob')).status).toBe(404);
    expect(await tile.answers('bob')).toEqual([]);
    expect([await people(), (await tile.state('alice')).marks.bins!.map(({ by }) => by.name)]).toEqual([['Alice Owner', 'Carol Cousin'], ['Carol Cousin']]);
    await tile.tryTakeOff('alice', tile.family, 'carol');
    expect(await tile.state('alice')).toMatchObject({ people: [{ name: 'Alice Owner' }], marks: {} });

    const cousins = await tile.list('alice', 'Cousins', 'carol');
    await tile.share('alice', { lists: [[tile.family, 'edit'], cousins] }, 'chores');
    await tile.answer('carol', 'yes');
    const ends = (list: string) => world.api('DELETE', `/api/lists/${list}`, { as: 'alice' });
    expect((await ends(cousins)).status).toBe(200);
    expect([await tile.answers('carol'), await tile.knows()]).toEqual([[], true]);
    // With the last list goes the switch itself.
    expect((await ends(tile.family)).status).toBe(200);
    expect(await tile.knows()).toBe(false);
    expect((await tile.log('alice'))[0]!.changeSaid!.code).toBe('share.people_ended_lists');
  });

  it('with the share, the switch and the tile: what comes back under that name is asked anew', async () => {
    const answered = async () => {
      await tile.switch(true);
      await tile.answer('bob', 'yes');
      await tile.mark('bob', 'bins');
    };
    for (const [how, ends] of Object.entries({
      share: () => tile.share('alice', {}, 'chores'),
      switch: () => tile.switch(false),
      tile: async () => {
        await tile.board({ plain: PLAIN });
        await tile.board({ chores: CHORES, plain: PLAIN });
      },
    })) {
      await answered();
      await ends();
      expect([await tile.knows(), await tile.answers('bob')], how).toEqual([false, []]);
      await tile.switch(true);
      expect(await tile.state('bob'), how).toEqual({ people: [], me: null, marks: {} });
    }
  });

  it('with a deleted account; somebody new with its handle is asked anew', async () => {
    await world.close();
    const deleting = await createDeletingWorld();
    tile = await Knowing.shared((world = deleting), PASSWORD);
    await tile.answer('bob', 'yes');
    await tile.mark('bob', 'bins');
    await deleted(deleting, 'bob');
    expect(await tile.state('carol')).toEqual({ people: [], me: null, marks: {} });
    // As a year later: until then nobody gets the handle.
    world.db.exec('DELETE FROM retired_handles');
    await world.addUser('bob', 'Another Bob');
    await tile.tryAdd('alice', tile.family, 'bob');
    expect((await tile.shownTo('bob')).find(({ name }) => name === 'chores')!.people).toEqual({ answer: null, others: 2 });
  });
});

describe('while an account is suspended', () => {
  it('that is among a tile’s people, nobody is given it, its marks and changes tell nothing, it is not counted, and all of it comes back', async () => {
    for (const person of ['bob', 'carol']) await tile.answer(person, 'yes');
    await tile.mark('bob', 'bins', { text: 'Bins' });
    await tile.writes('bob', { items: ['bins'] });
    const bob = { id: await tile.idOf('bob'), name: 'Bob Brother' };
    expect(await people('carol')).toEqual(expect.arrayContaining(['Bob Brother', 'Carol Cousin']));

    await world.admin('suspend', 'bob');
    expect(await tile.state('carol')).toMatchObject({ people: [{ name: 'Carol Cousin' }], marks: {} });
    expect([await tile.by('alice'), (await tile.owners()).widgets.chores!.people!.others]).toEqual([null, 1]);
    // A change of the audience meanwhile deletes nothing of his.
    await tile.switch(true, { lists: [tile.family] });

    await world.admin('unsuspend', 'bob');
    const back = await tile.state('carol');
    expect(back.people).toContainEqual(bob);
    expect(Object.keys(back.marks)).toEqual(['bins']);
    expect(await tile.by('alice')).toEqual(bob);
  });

  it('whose tile it is, the tile asks nobody: no step, no answer, nothing given and nothing in the settings', async () => {
    await tile.answer('bob', 'yes');
    await world.admin('suspend', 'alice');
    for (const { status } of [await tile.tryState('bob'), await tile.tryAnswer('carol', 'yes'), await tile.tryMark('bob', 'k')]) expect(status).toBe(404);
    expect([await tile.answers('bob'), await tile.shownTo('carol')]).toEqual([[], []]);
    await world.admin('unsuspend', 'alice');
    expect(await tile.answers('bob')).toHaveLength(1);
    expect(await tile.idOf('bob')).not.toBeNull();
  });
});
