// One small change to a tile, as its author describes it (rules/item-change.ts): refusals first, since a
// tile of somebody else may be the one that says what is written. What the server makes of one, for the
// person who presses "Done", is in e2e/api/day/now-done.test.ts.

import { describe, expect, it,  } from 'vitest';
import { canBeSeen, itemChangeOf, itemPlace, itemState, makeItemChange, takeBackItemChange, type ItemChange } from '../../rules/item-change.ts';

const change = (value: unknown, words: Parameters<typeof itemChangeOf>[1] = ['$today', '$name']): ItemChange => {
  const checked = itemChangeOf(value, words);
  if ('error' in checked) throw new Error(checked.error);
  return checked.change;
};
const TICK = change({ list: 'milestones', id: 'a1', set: { done: true } });
const TURN = change({ list: 'chores', id: 'c1', add: { done: { period: '2026-12-21', by: 'alex', at: '$today' } }, once: 'period' });

describe('the form of a change', () => {
  it('refuses everything but one item of one list and a few plain values', () => {
    const set = { done: true };
    const many = Object.fromEntries('abcdef'.split('').map((key) => [key, 1]));
    for (const value of [
      null, 'x', [], {},
      { list: 'items', set },
      { id: 'a', set },
      { list: 'items', id: 'a' },
      { list: 'items', id: 'a', set, add: { done: { a: 1 } } },
      { list: 'items', id: 'a', set, tile: '@alice/todo' },
      { list: 'items', id: 'a', set, widget: 'todo' },
      { list: 'a.b', id: 'a', set },
      { list: '../x', id: 'a', set },
      { list: 'x'.repeat(41), id: 'a', set },
      { list: ['items'], id: 'a', set },
      { list: 'items', id: '', set },
      { list: 'items', id: { a: 1 }, set },
      { list: 'items', id: 'x'.repeat(101), set },
      { list: 'items', id: Number.NaN, set },
      { list: 'items', id: 'a', set: {} },
      { list: 'items', id: 'a', set: many },
      { list: 'items', id: 'a', set: [true] },
      { list: 'items', id: 'a', set: { done: { deep: true } } },
      { list: 'items', id: 'a', set: { done: [1] } },
      { list: 'items', id: 'a', set: { done: Number.POSITIVE_INFINITY } },
      { list: 'items', id: 'a', set: { text: 'x'.repeat(201) } },
      { list: 'items', id: 'a', set: { text: 'one\ntwo' } },
      { list: 'items', id: 'a', set: { text: 'a\u202eb' } },
      { list: 'items', id: 'a', set: { id: 'b' } },
      { list: 'items', id: 'a', set, once: 'done' },
      { list: 'items', id: 'a', add: {} },
      { list: 'items', id: 'a', add: { done: { a: 1 }, more: { a: 1 } } },
      { list: 'items', id: 'a', add: { id: { a: 1 } } },
      { list: 'items', id: 'a', add: { done: [1] } },
      { list: 'items', id: 'a', add: { done: { a: 1 } }, once: 'b' },
      { list: 'items', id: 'a', add: { done: { a: '$today' } }, once: 'a' },
      { list: 'items', id: 'a', set: { who: '$person' } },
      { list: 'items', id: 'a', set: { who: '$secret' } },
    ]) {
      expect(itemChangeOf(value, ['$today', '$name']), JSON.stringify(value)).toHaveProperty('error');
    }
  });

  it('refuses names that objects have by themselves, wherever a name stands', () => {
    for (const name of ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', '__defineGetter__', 'valueOf']) {
      const values = JSON.parse(`{ ${JSON.stringify(name)}: true }`) as unknown;
      const entry = JSON.parse(`{ ${JSON.stringify(name)}: { "a": 1 } }`) as unknown;
      for (const value of [{ list: name, id: 'a', set: { done: true } }, { list: 'items', id: 'a', set: values }, { list: 'items', id: 'a', add: entry }, { list: 'items', id: 'a', add: { done: values } }]) {
        expect(itemChangeOf(value), `${name} ${JSON.stringify(value)}`).toHaveProperty('error');
      }
    }
    expect(({} as Record<string, unknown>).done).toBeUndefined();
  });

  it('takes a value named "error" like any other', () => {
    const set = { list: 'devices', id: 'a', set: { error: 'none' } };
    const add = { list: 'devices', id: 'a', add: { log: { error: 'none' } } };
    expect([itemChangeOf(set), itemChangeOf(add)]).toEqual([{ change: set }, { change: add }]);
  });

  it('takes a number as an id, words of any script as names, and only the words allowed', () => {
    expect(change({ list: 'aufgaben', id: 7, set: { erledigt: true, fällig: null, preis: 2.5, wort: '$5' } })).toEqual({ list: 'aufgaben', id: '7', set: { erledigt: true, fällig: null, preis: 2.5, wort: '$5' } });
    expect(itemChangeOf({ list: 'a', id: 'b', set: { on: '$today' } }, [])).toHaveProperty('error');
    expect(canBeSeen(TURN)).toBe(true);
    expect(canBeSeen(change({ list: 'days', id: 'thu', set: { who: '$name' } }))).toBe(false);
  });
});

describe('making a change and taking it back', () => {
  const data = { title: 'Lisbon', milestones: [{ id: 'a1', text: 'Insurance', done: false, note: { by: 'x' } }, { id: 2, text: 'Pack' }] };

  it('writes only its values into its item, and leaves what it was given as it was', () => {
    const before = structuredClone(data);
    const out = makeItemChange(data, TICK);
    expect(out).toEqual({
      data: { title: 'Lisbon', milestones: [{ id: 'a1', text: 'Insurance', done: true, note: { by: 'x' } }, { id: 2, text: 'Pack' }] },
      made: { list: 'milestones', id: 'a1', set: { done: { is: true, was: false } } },
    });
    expect(data).toEqual(before);
    if (typeof out === 'string') return;
    expect(itemState(out.data, TICK)).toBe('made');
    expect(makeItemChange(out.data, TICK)).toBe('made');
    expect(takeBackItemChange(out.data, out.made)).toEqual({ data: before });
  });

  it('finds an item whose id is a number, and takes away again what was not there before', () => {
    const out = makeItemChange(data, change({ list: 'milestones', id: '2', set: { done: true } }));
    if (typeof out === 'string') throw new Error(out);
    expect((out.data as typeof data).milestones[1]).toEqual({ id: 2, text: 'Pack', done: true });
    expect(takeBackItemChange(out.data, out.made)).toEqual({ data });
  });

  it('takes back its own values alone: what others changed since stays, and what they changed there refuses it', () => {
    const out = makeItemChange(data, TICK);
    if (typeof out === 'string') throw new Error(out);
    const since = structuredClone(out.data) as any;
    since.milestones[0].text = 'Travel insurance';
    since.milestones.push({ id: 'new', text: 'Maps' });
    const back = takeBackItemChange(since, out.made) as any;
    expect(back.data.milestones).toEqual([{ id: 'a1', text: 'Travel insurance', done: false, note: { by: 'x' } }, { id: 2, text: 'Pack' }, { id: 'new', text: 'Maps' }]);
    since.milestones[0].done = 'later';
    expect(takeBackItemChange(since, out.made)).toBe('gone');
  });

  it('adds an entry once, whoever it names, with the day filled in', () => {
    const chores = { chores: [{ id: 'c1', name: 'Bathroom' }] };
    const out = makeItemChange(chores, TURN, { $today: '2026-12-23' });
    if (typeof out === 'string') throw new Error(out);
    expect(out.data).toEqual({ chores: [{ id: 'c1', name: 'Bathroom', done: [{ period: '2026-12-21', by: 'alex', at: '2026-12-23' }] }] });
    expect(itemState({ chores: [{ id: 'c1', done: [{ period: '2026-12-21', by: 'sam', at: '2026-12-21' }] }] }, TURN)).toBe('made');
    expect(itemState({ chores: [{ id: 'c1', done: [{ period: '2026-12-14', by: 'alex', at: '2026-12-21' }] }] }, TURN)).toBe('open');
    expect(takeBackItemChange(out.data, out.made)).toEqual({ data: chores });
    const more = { chores: [{ id: 'c1', done: [...(out.data as any).chores[0].done, { period: '2026-12-28', by: 'sam', at: '2026-12-28' }] }] };
    expect(takeBackItemChange(more, out.made)).toEqual({ data: { chores: [{ id: 'c1', done: [{ period: '2026-12-28', by: 'sam', at: '2026-12-28' }] }] } });
    expect(() => makeItemChange(chores, TURN)).toThrow();
  });

  it('is gone where the item is not, is there twice, or holds something of another form', () => {
    for (const one of [null, [], 'x', {}, { milestones: 'x' }, { milestones: [] }, { milestones: [{ id: 'b' }] }, { milestones: [{ id: 'a1' }, { id: 'a1' }] }, { milestones: [{ id: 'a1', done: [{ at: 1 }] }] }, { milestones: [null, ['a1']] }]) {
      expect(itemState(one, TICK), JSON.stringify(one)).toBe('gone');
      expect(makeItemChange(one, TICK)).toBe('gone');
      expect(itemPlace(one, TICK)).toBeNull();
    }
    expect(itemState({ chores: [{ id: 'c1', done: true }] }, TURN)).toBe('gone');
    // A key that only the prototype has is no key of the contents.
    expect(itemState(Object.create({ milestones: [{ id: 'a1' }] }), TICK)).toBe('gone');
  });

  it('says what stands where it would write', () => {
    const who = change({ list: 'days', id: 'thu', set: { who: '$name', note: 'by car' } });
    expect(itemPlace({ days: [{ id: 'thu', who: '' }] }, who)).toEqual({ who: '' });
    expect(itemPlace({ chores: [{ id: 'c1' }] }, TURN)).toEqual({});
  });
});
