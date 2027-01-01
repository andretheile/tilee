// Questions to the people who have a tile: one press answers, and can be changed until the question is
// settled; its end, of which the asker is told once; what the first yes enters in the tile; a right that
// was taken away between the question and the answer; and what goes with a tile, a share and an account.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Asking, codeOf, createAsking, DRIVES, RIDES } from '../support/asks-world.ts';
import { createDeletingWorld, deleted } from '../support/deletions.ts';
import { PASSWORD } from '../support/mail-world.ts';
import { bytesWith, SERVERS } from '../support/traces.ts';
import type { EarlierContentsResponse, PeopleState } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { DAY_MS, type World } from '../support/world.ts';

let asking: Asking;
let world: World;

beforeEach(async () => {
  asking = await createAsking({ at: '2027-01-04T11:00:00Z', phones: ['alice'] });
  world = asking.world;
});
afterEach(() => asking.close());

const questions = () => (world.db.prepare('SELECT COUNT(*) AS n FROM asks').get() as { n: number }).n;
/** What the server does by itself when a question's time is up. */
const look = async () => {
  await world.round('asks');
  await world.settled();
};

describe('answering', () => {
  beforeEach(() => asking.rides('bob', 'carol', 'dave'));

  it('is one press, changed until it is settled; then it goes for those who had not answered', async () => {
    const id = await asking.ask('alice', ['bob', 'carol', 'dave'], { answers: ['I can', 'Not me', 'Maybe'] });
    await asking.answer('bob', id, 1);
    expect(await asking.answer('bob', id, 2)).toMatchObject({ counts: [0, 0, 1], mine: { answer: 2 }, ending: null });
    expect((await asking.tryAnswer('bob', id, 3)).status).toBe(400);
    expect(await asking.answer('bob', id, 0)).toMatchObject({ counts: [1, 0, 0], mine: { answer: 0 }, ending: 'settled' });
    for (const [person, answer] of [['bob', 1], ['carol', 0]] as const) expect(codeOf(await asking.tryAnswer(person, id, answer)), person).toBe('ask_ended');
    expect([(await asking.all('carol')).asks, await asking.bell('carol')]).toEqual([[], []]);
    expect((await asking.all('bob')).asks.map((one) => one.id)).toEqual([id]);
  });

  it('of two who say yes at the same moment where one is needed, one is first, and the other hears that it is settled', async () => {
    const id = await asking.ask('alice', ['bob', 'carol'], { change: DRIVES });
    const both = await Promise.all([asking.tryAnswer('bob', id, 0), asking.tryAnswer('carol', id, 0)]);
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(await asking.phone()).toHaveLength(1);
    const first = both[0]!.status === 200 ? 'Bob' : 'Carol';
    expect((await asking.inRides()).data).toEqual({ ...RIDES, days: [{ id: 'thu', name: 'Thursday', who: first }, RIDES.days[1]] });
    expect((await asking.seen('alice', id))!.counts).toEqual([1, 0]);
  });

  it('settles it after so many yes, or once everyone has answered', async () => {
    const two = await asking.ask('alice', ['bob', 'carol', 'dave'], { need: 2 });
    await asking.answer('bob', two, 0);
    expect((await asking.seen('alice', two))!.ending).toBeNull();
    await asking.answer('carol', two, 0);
    expect((await asking.seen('alice', two))!.ending).toBe('settled');
    await world.settled();
    const all = await asking.ask('alice', ['bob', 'carol'], { need: 0 });
    await asking.answer('bob', all, 0);
    await asking.answer('carol', all, 1);
    expect((await asking.seen('alice', all))!.ending).toBe('settled');
    expect(await asking.phone()).toEqual([
      'Tile "Rides": Enough: 2 said yes, 1 hasn’t answered. “Who can drive on Thursday?”',
      'Tile "Rides": Everyone has answered: 1 said yes, 1 said no. “Who can drive on Thursday?”',
    ]);
  });
});

describe('the end', () => {
  beforeEach(() => asking.rides('bob', 'carol', 'dave'));

  it('is told to the asker once: when it is settled, when nobody is left to wait for, and when its time is up', async () => {
    const yes = await asking.ask('alice', ['bob', 'carol']);
    await asking.answer('bob', yes, 1);
    expect(await asking.phone()).toEqual([]);
    await asking.answer('carol', yes, 0);
    const told = ['Tile "Rides": Carol said yes: Who can drive on Thursday?'];
    expect(await asking.phone()).toEqual(told);

    // Its end is later than that of the first, by which the bell puts them in order.
    await world.pass(1000);
    const no = await asking.ask('alice', ['bob']);
    await asking.answer('bob', no, 1);
    told.push('Tile "Rides": Nobody yet: 1 said no. “Who can drive on Thursday?”');
    expect(await asking.phone()).toEqual(told);
    expect((await asking.seen('alice', no))!.ending).toBe('short');

    const timed = await asking.ask('alice', ['bob', 'carol', 'dave'], { until: new Date((await world.now()) + 2 * DAY_MS).toISOString() });
    for (const person of ['bob', 'dave']) await asking.answer(person, timed, 1);
    await world.pass(2 * DAY_MS + 1000);
    // An answer that comes after its time does not count, also before the server looked.
    expect(codeOf(await asking.tryAnswer('carol', timed, 0))).toBe('ask_ended');
    await look();
    told.push('Tile "Rides": Nobody yet: 2 said no, 1 hasn’t answered. “Who can drive on Thursday?”');
    expect(await asking.phone()).toEqual(told);
    expect((await asking.bell('alice', 'ask-ended')).map(({ group, key }) => [group, key])).toEqual([timed, no, yes].map((id) => ['new', `ask-ended:${id}`]));
    expect(await asking.bell('carol')).toEqual([]);
  });

  it('comes after 14 days by itself; one who closes or deletes a question is told nothing', async () => {
    const id = await asking.ask('alice', ['bob']);
    const closed = await asking.ask('alice', ['bob']);
    expect((await asking.press('alice', closed, 'close')).body.ending).toBe('closed');
    expect((await asking.tryDelete('alice', await asking.ask('alice', ['bob']))).status).toBe(200);
    expect((await asking.all('bob')).asks.map((one) => one.id)).toEqual([id]);
    await world.pass(14 * DAY_MS - 60_000);
    await look();
    expect((await asking.seen('alice', id))!.ending).toBeNull();
    await world.pass(61_000);
    await look();
    await world.session('alice');
    expect((await asking.seen('alice', id))!.ending).toBe('time');
    expect(await asking.phone()).toEqual(['Tile "Rides": Nobody yet: 1 hasn’t answered. “Who can drive on Thursday?”']);

    // It is kept for 30 days after its end, then it is gone with its answers.
    await world.pass(30 * DAY_MS - 2000);
    await look();
    await world.session('alice');
    expect(await asking.seen('alice', id)).toBeDefined();
    await world.pass(5000);
    await look();
    expect((await asking.all('alice')).asks).toEqual([]);
    expect(world.db.prepare('SELECT (SELECT COUNT(*) FROM asks) + (SELECT COUNT(*) FROM ask_people) + (SELECT COUNT(*) FROM ask_sent) AS n').get()).toEqual({ n: 0 });
  });

  it('is not yet there when the asker asks again: those who have not answered get a new entry, the others nothing', async () => {
    const id = await asking.ask('alice', ['bob', 'carol'], { need: 0 });
    await asking.answer('bob', id, 0);
    expect((await asking.press('alice', id, 'again')).status).toBe(200);
    expect(await asking.bell('carol')).toMatchObject([{ key: `ask:${id}:2` }]);
    expect(await asking.bell('bob')).toEqual([]);
    await asking.press('alice', id, 'close');
    expect(codeOf(await asking.press('alice', id, 'again'))).toBe('ask_ended');
  });
});

describe('the first yes entered in the tile', () => {
  beforeEach(async () => {
    await asking.give('alice', 'bob', 'edit', 'rides');
    await asking.rides('carol');
  });
  /** Carol says yes, and what that enters is entered. */
  const yes = async (id: string, person = 'carol') => {
    await asking.answer(person, id, 0);
    await world.settled();
    return (await asking.all('alice')).asks.concat((await asking.all('bob')).asks).find((one) => one.id === id && one.entered)?.entered;
  };

  it('is the asker’s own change, said before the press and undone like any other', async () => {
    const id = await asking.ask('alice', ['bob', 'carol'], { change: DRIVES });
    expect((await asking.seen('carol', id))!.change).toEqual({ list: 'days', id: 'thu', item: 'Thursday', values: [['who', '$name']] });
    expect(await yes(id)).toBe('made');
    expect(await asking.inRides()).toEqual({ data: { ...RIDES, days: [{ id: 'thu', name: 'Thursday', who: 'Carol' }, RIDES.days[1]] }, by: { id: 'alice', name: 'Alice' } });
    expect(await asking.phone()).toEqual(['Tile "Rides": Carol said yes: Who can drive on Thursday? Entered in the tile.']);
    const { earlier, updatedAt } = (await world.api<EarlierContentsResponse>('GET', '/api/widgets/rides/contents', { as: 'alice' })).body;
    expect(earlier[0]!.change.changes).toMatchObject({ lists: [{ list: 'days', changed: { count: 1, names: ['Thursday'] } }] });
    expect((await world.api('POST', `/api/widgets/rides/contents/${earlier[0]!.id}/restore`, { as: 'alice', body: { base: updatedAt } })).status).toBe(200);
    expect((await asking.inRides()).data).toEqual(RIDES);
  });

  it('stays with the question when somebody filled the place meanwhile, and what else changed does not matter', async () => {
    const id = await asking.ask('alice', ['carol'], { change: DRIVES });
    await asking.write('bob', 'alice/rides', { ...RIDES, other: 2, days: [{ ...RIDES.days[0], who: 'Bob' }, RIDES.days[1]] });
    expect(await yes(id)).toBe('changed');
    expect((await asking.inRides()).data).toMatchObject({ days: [{ who: 'Bob' }, {}] });
    expect(await asking.phone()).toEqual(['Tile "Rides": Carol said yes: Who can drive on Thursday? Not in the tile: somebody changed the place for it meanwhile.']);

    await asking.put('alice', RIDES, 'rides');
    const again = await asking.ask('alice', ['carol'], { change: DRIVES });
    await asking.write('bob', 'alice/rides', { ...RIDES, other: 3 });
    expect(await yes(again)).toBe('made');
    expect((await asking.inRides()).data).toMatchObject({ other: 3, days: [{ who: 'Carol' }, {}] });
  });

  it('is entered with the right that the asker has at that moment', async () => {
    const id = await asking.ask('bob', ['alice'], { change: DRIVES });
    await asking.give('alice', 'bob', 'view', 'rides');
    await asking.pair('bob');
    expect(await yes(id, 'alice')).toBe('no_right');
    expect(await asking.phone('bob')).toEqual(['Tile "Rides" of Alice: Alice said yes: Who can drive on Thursday? Not in the tile: you may no longer change the tile.']);
    expect((await asking.inRides()).data).toEqual(RIDES);
  });

  it('is not entered where the place is gone; and a question cannot name a place that is not there, nor a change that is none', async () => {
    const id = await asking.ask('alice', ['carol'], { change: DRIVES });
    await asking.put('alice', { days: [] }, 'rides');
    expect(await yes(id)).toBe('gone');
    expect(codeOf(await asking.tryAsk('alice', ['carol'], { change: DRIVES }))).toBe('ask_place');
    await asking.put('alice', RIDES, 'rides');
    for (const change of [{ list: 'days' }, { list: '__proto__', id: 'thu', set: { who: 'x' } }, { list: 'days', id: 'thu', set: { who: '$somebody' } }, { ...DRIVES, run: 'rm' }, 'text']) {
      expect(codeOf(await asking.tryAsk('alice', ['carol'], { change })), JSON.stringify(change)).toBe('ask_change');
    }
  });

  it('holds the tile’s own number of the person only where it knows its people, and never a name it was not given', async () => {
    const byNumber = { ...DRIVES, set: { who: '$person' } };
    expect(codeOf(await asking.tryAsk('alice', ['carol'], { change: byNumber }))).toBe('ask_change');
    await asking.share('alice', { people: true }, 'rides');
    expect(await yes(await asking.ask('alice', ['carol', 'bob'], { change: DRIVES }))).toBe('unnamed');
    expect((await asking.inRides()).data).toEqual(RIDES);
    await asking.named('carol', 'yes');
    expect(await yes(await asking.ask('alice', ['carol'], { change: byNumber }))).toBe('made');
    const { people } = (await world.api<PeopleState>('GET', '/api/people/alice/rides', { as: 'alice' })).body;
    expect((await asking.inRides()).data).toMatchObject({ days: [{ who: people.find(({ name }) => name === 'Carol')!.id }, {}] });
  });

  it('is entered after a restart that came in between, and the asker is told once', async () => {
    const id = await asking.ask('alice', ['carol'], { change: DRIVES });
    // As a server leaves it that is stopped after Carol's yes and before it was entered.
    await world.restart(() => {
      world.db.prepare("UPDATE ask_people SET answer = 0, answered_at = '2027-01-04T11:01:00.000Z' WHERE ask_id = ?").run(id);
      world.db.prepare("UPDATE asks SET ending = 'settled', ended_at = '2027-01-04T11:01:00.000Z' WHERE id = ?").run(id);
    });
    await look();
    await look();
    // The board is read from the disk first, which the server that started again has not read yet.
    await waitFor(async () => (await asking.seen('alice', id))!.entered !== undefined);
    await world.settled();
    expect((await asking.seen('alice', id))!.entered).toBe('made');
    expect((await asking.inRides()).data).toMatchObject({ days: [{ who: 'Carol' }, {}] });
    expect(await asking.phone()).toHaveLength(1);
  });
});

describe('a right that was taken away', () => {
  it('takes the person along: they see nothing, answer nothing, and are named no more', async () => {
    const family = await asking.list('alice', 'Family', 'bob', 'carol');
    await asking.share('alice', { lists: [family] }, 'rides');
    const id = await asking.ask('alice', ['bob', 'carol'], { need: 0 });
    await asking.answer('bob', id, 0);
    await asking.tryTakeOff('alice', family, 'bob');
    expect((await asking.all('bob')).asks).toEqual([]);
    expect((await asking.tryAnswer('bob', id, 1)).status).toBe(404);
    expect(await asking.seen('alice', id)).toMatchObject({ asked: 1, counts: [0, 0], people: [{ id: 'carol' }], gone: 1 });
    // The last one who has not answered goes too: there is nobody left to wait for.
    await asking.rides('dave');
    await asking.tryTakeOff('alice', family, 'carol');
    expect(await asking.phone()).toEqual(['Tile "Rides": Time is up: 2 can’t be asked. “Who can drive on Thursday?”']);
    expect(await asking.seen('alice', id)).toMatchObject({ ending: 'short', asked: 0, gone: 2 });
  });

  it('takes the question along with the last share of the tile, with the tile, and when its asker loses the tile', async () => {
    await asking.give('alice', 'bob', 'edit', 'rides');
    await asking.rides('carol');
    await asking.ask('bob', ['alice']);
    expect(await asking.bell('alice')).toHaveLength(1);
    await asking.stop('alice', 'bob', 'rides');
    expect([questions(), await asking.bell('alice')]).toEqual([0, []]);
    await asking.ask('alice', ['carol']);
    await asking.stop('alice', 'carol', 'rides');
    expect(questions()).toBe(0);
    await asking.rides('carol');
    const id = await asking.ask('alice', ['carol']);
    await asking.publish('plain');
    expect(questions()).toBe(0);
    expect((await asking.tryAnswer('carol', id, 0)).status).toBe(404);
    // Alice was told of Bob's question to her, and of the end of none.
    expect(await asking.phone()).toEqual([expect.stringMatching(/^Bob asks: /)]);
  });

  it('ends asking for somebody who may only look by then, also asking once more', async () => {
    await asking.give('alice', 'bob', 'edit', 'rides');
    const id = await asking.ask('bob', ['alice']);
    await asking.give('alice', 'bob', 'view', 'rides');
    expect(codeOf(await asking.tryAsk('bob', ['alice']))).toBe('may_not_ask');
    expect(codeOf(await asking.press('bob', id, 'again'))).toBe('may_not_ask');
  });

  it('hides what an owner asks while they are suspended; it is there again once that is lifted', async () => {
    await asking.rides('bob');
    const id = await asking.ask('alice', ['bob']);
    await world.admin('suspend', 'alice');
    expect((await asking.all('bob')).asks).toEqual([]);
    expect((await asking.tryAnswer('bob', id, 0)).status).toBe(404);
    await world.admin('unsuspend', 'alice');
    expect((await asking.all('bob')).asks.map((one) => one.id)).toEqual([id]);
  });
});

it('an account that is deleted takes its questions, its answers and what it stopped with it, and its name is in no byte of the server’s database', async () => {
  await asking.close();
  const deleting = await createDeletingWorld();
  asking = await Asking.on((world = deleting), PASSWORD);
  await asking.person('zach', 'Zacharias Quillfeather', PASSWORD);
  for (const person of ['bob', 'zach']) await asking.give('alice', person, 'edit', 'rides');
  const theirs = await asking.ask('alice', ['bob', 'zach'], { need: 0 });
  await asking.answer('zach', theirs, 0);
  await asking.answer('bob', theirs, 0);
  const open = await asking.ask('alice', ['zach', 'bob'], { need: 0 });
  await asking.answer('bob', open, 1);
  const own = await asking.ask('zach', ['alice'], { text: 'Quillfeather wants to know' });
  await asking.stopAsking('alice', own, 'person');
  await world.settled();
  await deleted(deleting, 'zach');
  expect((await asking.all('alice')).asks.map(({ id }) => id).sort()).toEqual([theirs, open].sort());
  // Nobody is left who has not answered: the question ended.
  expect(await asking.seen('alice', open)).toMatchObject({ ending: 'settled', asked: 1, gone: 1, people: [{ id: 'bob' }] });
  // The server's database writes its log back in its own time.
  await waitFor(() => bytesWith(world, ['Quillfeather'], SERVERS).length === 0, 20_000);
});
