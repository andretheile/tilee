// The one reminder of a question to whoever has not answered it: when it comes on each person's own clock,
// by day only and never a second one, also over a restart. A reminder is a new entry in the bell, by which
// a device is told too (its key ends with an r). In Telegram it is in asks-telegram.test.ts.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Asking, codeOf, createAsking } from '../support/asks-world.ts';
import { DAY_MS, type World } from '../support/world.ts';

let asking: Asking;
let world: World;

beforeEach(async () => {
  asking = await createAsking({ at: '2027-01-04T11:00:00Z' });
  world = asking.world;
  await asking.rides('bob', 'carol', 'dave');
});
afterEach(() => asking.close());

const livesIn = async (person: string, timezone: string) => expect((await world.api('PUT', '/api/me', { as: person, body: { timezone } })).status).toBe(200);
/** The server looks at this time whom to remind. */
const at = async (time: string) => {
  await world.setClock(time);
  await world.round('asks');
};
/** The keys of the questions in somebody's bell, who signs in anew, as weeks may have gone by. */
const keys = async (person: string) => {
  await world.session(person);
  return (await asking.bell(person)).map(({ key }) => key);
};

describe('it comes', () => {
  // The zone, when it was asked, until when, and when the reminder comes.
  it.each([
    ['without a time the next day at 18:00', 'Europe/Berlin', '2027-01-04T09:00:00Z', null, '2027-01-05T17:00:00Z'],
    ['the next day where they are, on a clock that is ahead', 'Asia/Tokyo', '2027-01-31T16:00:00Z', null, '2027-02-02T09:00:00Z'],
    ['the next day where they are, on a clock that is behind', 'America/New_York', '2027-01-04T02:00:00Z', null, '2027-01-04T23:00:00Z'],
    ['with a time halfway to it', 'Europe/Berlin', '2027-01-04T09:00:00Z', '2027-01-06T13:00:00Z', '2027-01-05T11:00:00Z'],
    ['not sooner than three hours after the question', 'Europe/Berlin', '2027-01-04T09:00:00Z', '2027-01-04T13:00:00Z', '2027-01-04T12:00:00Z'],
    ['at eight in the morning where halfway is in the night', 'Europe/Berlin', '2027-01-04T19:00:00Z', '2027-01-05T10:00:00Z', '2027-01-05T07:00:00Z'],
    ['by the clock on the wall on the day the clocks go forward', 'Europe/Berlin', '2027-03-27T12:00:00Z', null, '2027-03-28T16:00:00Z'],
    ['by the clock on the wall on the day they go back', 'Europe/Berlin', '2027-10-30T12:00:00Z', null, '2027-10-31T17:00:00Z'],
  ])('%s', async (_, zone, asked, until, comes) => {
    await livesIn('bob', zone);
    await world.setClock(asked);
    for (const person of ['alice', 'bob']) await world.session(person);
    const id = await asking.ask('alice', ['bob', 'carol'], { need: 0, until });
    await at(new Date(Date.parse(comes) - 30_000).toISOString());
    expect(await keys('bob')).toEqual([`ask:${id}:1`]);
    await at(new Date(Date.parse(comes) + 30_000).toISOString());
    expect(await keys('bob')).toEqual([`ask:${id}:1r`]);
  });

  // Asked at the first time, over at the second: nobody is reminded in between.
  it.each([
    ['less than three hours are left', '2027-01-04T09:00:00Z', '2027-01-04T12:00:00Z'],
    ['it is over when the day begins', '2027-01-04T19:00:00Z', '2027-01-05T07:00:00Z'],
  ])('not where %s', async (_, asked, until) => {
    await livesIn('bob', 'Europe/Berlin');
    await world.setClock(asked);
    const id = await asking.ask('alice', ['bob', 'carol'], { need: 0, until });
    for (let time = Date.parse(asked); time < Date.parse(until); time += 30 * 60_000) await at(new Date(time).toISOString());
    expect(await keys('bob')).toEqual([`ask:${id}:1`]);
  });
});

it('comes to each one on their own clock, once, and not to who has answered', async () => {
  await livesIn('bob', 'Europe/Berlin');
  await livesIn('carol', 'America/New_York');
  const id = await asking.ask('alice', ['bob', 'carol', 'dave'], { need: 0 });
  await asking.answer('dave', id, 1);
  await at('2027-01-05T17:00:30Z');
  expect([await keys('bob'), await keys('carol')]).toEqual([[`ask:${id}:1r`], [`ask:${id}:1`]]);
  const reminded = (await asking.bell('bob'))[0].at;
  await at('2027-01-05T23:00:30Z');
  expect(await keys('carol')).toEqual([`ask:${id}:1r`]);
  for (let day = 6; day < 18; day++) await at(`2027-01-${String(day).padStart(2, '0')}T17:01:00Z`);
  await world.session('bob');
  expect(await asking.bell('bob')).toMatchObject([{ key: `ask:${id}:1r`, at: reminded }]);
  expect(await keys('dave')).toEqual([]);
});

it('comes at no night, not even to somebody who moved meanwhile, and not once the question is over', async () => {
  for (const person of ['bob', 'carol']) await livesIn(person, 'Europe/Berlin');
  const id = await asking.ask('alice', ['bob', 'carol'], { need: 0, until: '2027-01-05T11:00:00Z' });
  // Halfway is midnight in Berlin; at eight Bob is in New York, where it is two in the morning.
  await at('2027-01-05T00:30:00Z');
  expect(await keys('bob')).toEqual([`ask:${id}:1`]);
  await livesIn('bob', 'America/New_York');
  await at('2027-01-05T07:00:30Z');
  expect([await keys('bob'), await keys('carol')]).toEqual([[`ask:${id}:1`], [`ask:${id}:1r`]]);
  // Eight in New York is after its end.
  await at('2027-01-05T10:59:00Z');
  expect(await keys('bob')).toEqual([`ask:${id}:1`]);
  await at('2027-01-05T13:00:30Z');
  expect(await keys('bob')).toEqual([]);
});

it('is neither lost nor repeated by a restart of the server', async () => {
  for (const person of ['bob', 'carol']) await livesIn(person, 'Europe/Berlin');
  const id = await asking.ask('alice', ['bob', 'carol'], { need: 0 });
  // The server is away when it is due, and comes back in the night, and then the morning after.
  await world.setClock('2027-01-06T02:00:00Z');
  await world.restart();
  await world.round('asks');
  expect(await keys('bob')).toEqual([`ask:${id}:1`]);
  await at('2027-01-06T09:00:00Z');
  const [reminded] = await asking.bell('bob');
  expect(reminded).toMatchObject({ key: `ask:${id}:1r` });
  await world.restart();
  await at('2027-01-06T10:00:00Z');
  expect(await asking.bell('bob')).toEqual([reminded]);
});

it('gives way to “Ask again”, which the asker may press once a day', async () => {
  await livesIn('bob', 'Europe/Berlin');
  const id = await asking.ask('alice', ['bob', 'carol'], { need: 0 });
  const first = await asking.press('alice', id, 'again');
  expect(first.body.againFrom).toBe(new Date((await world.now()) + DAY_MS).toISOString());
  expect(codeOf(await asking.press('alice', id, 'again'))).toBe('asked_again');
  // Those who are asked do not learn when it can be.
  expect(await asking.seen('bob', id)).not.toHaveProperty('againFrom');
  await at('2027-01-05T17:00:30Z');
  expect(await keys('bob')).toEqual([`ask:${id}:2`]);
  expect(await asking.seen('alice', id)).not.toHaveProperty('againFrom');
  expect((await asking.press('alice', id, 'again')).status).toBe(200);
  expect(await keys('bob')).toEqual([`ask:${id}:3`]);
});
