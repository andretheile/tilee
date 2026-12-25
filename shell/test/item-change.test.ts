// One small change to a tile, as its author describes it (rules/item-change.ts): refusals first, since a
// tile of somebody else may be the one that says what is written. What the server makes of one
// is in crates/rules/src/item_change.rs and, for the person who presses "Done", in e2e/api/day/now-done.test.ts.

import { describe, expect, it } from 'vitest';
import { canBeSeen, itemChangeOf, type ItemChange } from '../src/rules/item-change.ts';

const change = (value: unknown, words: Parameters<typeof itemChangeOf>[1] = ['$today', '$name']): ItemChange => {
  const checked = itemChangeOf(value, words);
  if ('error' in checked) throw new Error(checked.error);
  return checked.change;
};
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
